// S 按需同步（docs/superpowers/specs/2026-10-25-s-design.md）：把来源类型按需同步进 Kumi——回填、增量更新、出错处理、回填完接着回答。
//
// - 状态：onto_sync_states 一个同步的类型一行（source = 类型全名；cursor 是 shared/ontology/sync.ts 的 SyncCursor JSON；
//   status：backfilling / ready / paused / error；syncUserId = 用谁的连接取数（确认同步的人））；每一段写一行 onto_sync_runs（source = sync:<类型>）。
// - 任务：定时任务 onto_sync（server/engine/scheduler.ts），每个类型一个，key = 类型全名；一次只做一段（planSlice），
//   回填中马上接着下一段，回填完按 nextDueAt 醒。
// - 取数：fetchLive（引擎模式，按日期块；凭据、OAuth 刷新、限流、拆小都沿用实时取数）→ upsertSynced（server/ontology/sync-store.ts）。
// - 出错（设计 §7）：没连接 / 授权失效 / 缺集成 / 同步账号离开 → 出错并停任务，给下一步；平台超时、5xx、限流 → 1 分钟后再试，连续 3 次 → 出错；
//   容量到上限 → 暂停（已同步的照常能算）。
// - 回填完：通知确认的人；确认时带了原问题的，同一组（一次确认的几个类型）都回填完时在原对话里接着回答一次。
// 给 P 流（Ptengine 联合口径）的接口见设计 §8：syncable / startSync / syncCoverage / readSynced（sync-store.ts）/ listSyncs 与几个控制函数。
import { randomUUID } from "node:crypto";
import { LessThan } from "typeorm";
import { repo } from "../db/data-source.ts";
import { OntoSyncRuns, OntoSyncStates, Sessions, Users, type OntoSyncStateRow } from "../db/entities.ts";
import { ApiError, audit, authorize, type Context } from "../store";
import { log } from "../log";
import { msg, normalizeLocale, translate, type Locale, type Params } from "../../shared/i18n/index.ts";
import { dateInZone } from "../../shared/ontology/expr.ts";
import { platformLabel } from "../../shared/ontology/labels.ts";
import { sourcePlatform } from "../../shared/ontology/standard-actions.ts";
import { rangeDays } from "../../shared/ontology/time.ts";
import type { ObjectTypeDef } from "../../shared/ontology/types.ts";
import {
  advance,
  backfilled,
  etaSeconds,
  newCursor,
  nextDueAt,
  planSlice,
  progressOf,
  windowFromOf,
  type SyncCursor,
  type SyncErrorView,
  type SyncKind,
  type SyncStatus,
  type SyncView,
} from "../../shared/ontology/sync.ts";
import { ensureJob, getJob, registerJobKind, removeJob, schedulerNow } from "../engine/scheduler.ts";
import { fetchLive, type LiveSourceReport } from "./live.ts";
import { loadRuntime, type OntologyRuntime } from "./runtime.ts";
import { countSynced, deleteSynced, upsertSynced } from "./sync-store.ts";

export const SYNC_JOB = "onto_sync";
/** 连续失败几次标成出错 */
export const SYNC_MAX_FAILURES = 3;
const RETRY_MS = 60_000;
/** 回填中两段之间隔多久（让别的任务也能认领） */
const BACKFILL_GAP_MS = 200;
/** 一段取数最多多久：默认 2 分钟，ONTOLOGY_SYNC_TIMEOUT_MS 可调 */
export const syncFetchTimeoutMs = () => Math.max(1000, Number(process.env.ONTOLOGY_SYNC_TIMEOUT_MS) || 120_000);

// ---------------------------------------------------------------- 钩子（测试换掉通知与接着回答）

type ContinueFn = (ctx: Context, sessionId: string, text: string) => Promise<void>;
type NotifyFn = (n: { workspaceId: string; userId: string; actorId: string; assetId: string; data: Record<string, unknown> }) => Promise<void>;
let continuer: ContinueFn = defaultContinue;
let notifier: NotifyFn = defaultNotify;
export function _setSyncHooks(o: { continue?: ContinueFn; notify?: NotifyFn } = {}): void {
  continuer = o.continue ?? defaultContinue;
  notifier = o.notify ?? defaultNotify;
}

async function defaultNotify(n: Parameters<NotifyFn>[0]): Promise<void> {
  const { notify } = await import("../assets/notifications.ts");
  await notify({ ...n, kind: "ontology_sync" });
}

/** 在原对话里接着说一句（同评审结论回到会话：空闲就发起一次运行，正在运行就排到这次运行之后） */
async function defaultContinue(ctx: Context, sessionId: string, text: string): Promise<void> {
  const s = await repo(Sessions).findOne({ where: { id: sessionId, workspaceId: ctx.workspaceId }, select: { id: true, agentId: true, activeRun: true } });
  if (!s) return;
  const { runWithHarness, steerKumiRun } = await import("../engine/wiring.ts");
  if (s.activeRun && !s.activeRun.startsWith("nav:")) {
    try {
      await steerKumiRun(ctx, s.activeRun, text, "nextRun");
      return;
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 409)) throw e;
    }
  }
  await runWithHarness(ctx, s.agentId, sessionId, { kind: "prompt", text }, { queue: true });
}

// ---------------------------------------------------------------- 能不能同步、读状态

/** 能同步：来源类型、有来源绑定 */
export const syncable = (t: Pick<ObjectTypeDef, "origin" | "sources">): boolean => t.origin === "source" && (t.sources?.length ?? 0) > 0;

export const syncKindOf = (t: Pick<ObjectTypeDef, "kind" | "timeProperty">): SyncKind => (!t.timeProperty ? "snapshot" : t.kind === "event" ? "event" : "entity");

const parseCursor = (s: string | null): SyncCursor | null => {
  if (!s) return null;
  try {
    return JSON.parse(s) as SyncCursor;
  } catch {
    return null;
  }
};
const parseError = (s: string | null): SyncErrorView | undefined => {
  if (!s) return undefined;
  try {
    return JSON.parse(s) as SyncErrorView;
  } catch {
    return { code: "unknown", message: s };
  }
};

async function stateOf(ws: string, type: string): Promise<OntoSyncStateRow | null> {
  return repo(OntoSyncStates).findOne({ where: { workspaceId: ws, source: type } });
}

export type SyncCoverage = { status: SyncStatus; coveredFrom: string | null; coveredTo: string | null; asOf: number | null; windowFrom: string; etaSeconds: number | null; backfilled: boolean; partialDays: string[] };

/** 一个类型的覆盖：没在同步返回 null（指标计算看它决定读同步数据还是实时取） */
export async function syncCoverage(ws: string, type: string, now = schedulerNow()): Promise<SyncCoverage | null> {
  const st = await stateOf(ws, type);
  const c = st ? parseCursor(st.cursor) : null;
  if (!st || !c) return null;
  const today = dateInZone(now, c.timezone);
  return { status: st.status as SyncStatus, coveredFrom: c.coveredFrom, coveredTo: c.coveredTo, asOf: c.asOf, windowFrom: c.windowFrom, etaSeconds: etaSeconds(c, today), backfilled: backfilled(c), partialDays: c.partialDays ?? [] };
}

/** 看的人就是同步账号：连接失效的说明写「你的连接」，不写自己的名字 */
function ownError(e: SyncErrorView | undefined, mine: boolean): SyncErrorView | undefined {
  if (!e || !mine || e.code !== "not_connected") return e;
  const { name: _n, ...params } = e.params ?? {};
  return { ...e, message: T.notConnectedMine, params };
}

async function userName(id: string | null): Promise<string> {
  if (!id) return "";
  const u = await repo(Users).findOne({ where: { id }, select: { id: true, name: true, email: true } });
  return u?.name || u?.email || "";
}

export const platformsOf = (t: Pick<ObjectTypeDef, "sources">): string[] => [...new Set((t.sources ?? []).map((s) => platformLabel(sourcePlatform(s), s.integration)))];

async function viewOf(st: OntoSyncStateRow, t: ObjectTypeDef | undefined, now: number, viewer?: string): Promise<SyncView | null> {
  const mine = !!viewer && st.syncUserId === viewer;
  const c = parseCursor(st.cursor);
  if (!c) return null;
  const today = dateInZone(now, c.timezone);
  const job = await getJob(st.workspaceId, SYNC_JOB, st.source);
  return {
    type: st.source,
    title: t?.title || st.source,
    platforms: t ? platformsOf(t) : [],
    kind: c.kind,
    status: st.status as SyncStatus,
    windowFrom: c.windowFrom,
    coveredFrom: c.coveredFrom,
    coveredTo: c.coveredTo,
    rows: await countSynced(st.workspaceId, st.source),
    asOf: c.asOf,
    nextAt: st.status === "ready" || st.status === "backfilling" ? (job?.nextRunAt ?? null) : null,
    etaSeconds: st.status === "backfilling" ? etaSeconds(c, today) : null,
    progress: progressOf(c, today),
    ...(c.pausedReason && st.status === "paused" ? { pausedReason: c.pausedReason } : {}),
    ...(st.status === "error" ? { error: ownError(parseError(st.lastError), mine) } : {}),
    ...(st.syncUserId ? { syncUser: { id: st.syncUserId, name: await userName(st.syncUserId), ...(mine ? { me: true } : {}) } } : {}),
  };
}

export async function coreRuntime(ctx: Context): Promise<{ rt: OntologyRuntime; coreId: string }> {
  const { getOntology } = await import("./defs.ts");
  const a = await getOntology(ctx, "core");
  return { rt: await loadRuntime({ ...ctx, trusted: false }, { ids: [a.id] }), coreId: a.id };
}

/** 工作空间里全部同步的类型（本体页「同步到 Kumi 的数据」）；能看本体的人都能看 */
export async function listSyncs(ctx: Context, now = schedulerNow()): Promise<SyncView[]> {
  const rows = await repo(OntoSyncStates).find({ where: { workspaceId: ctx.workspaceId }, order: { updatedAt: "ASC" } });
  const states = rows.filter((r) => !r.source.includes(":"));
  if (!states.length) return [];
  let rt: OntologyRuntime | null = null;
  try {
    rt = (await coreRuntime(ctx)).rt;
  } catch {
    rt = null;
  }
  const out: SyncView[] = [];
  for (const st of states) {
    const v = await viewOf(st, rt?.types.get(st.source), now, ctx.userId);
    if (v) out.push(v);
  }
  return out;
}

// ---------------------------------------------------------------- 开始、控制

const canManage = (ctx: Context) => ctx.role === "owner" || ctx.role === "editor";
function assertManage(ctx: Context): void {
  if (!canManage(ctx) || ctx.apiKeyId) throw new ApiError(403, msg("同步要工作空间所有者或编辑者确认"), { code: "sync_forbidden" });
}

export type StartSyncInput = { types: string[]; since?: string | null; question?: { sessionId: string; text: string } | null };

/**
 * 开始同步（幂等）：没在同步的类型建状态与任务；已在同步的不重复——since 更早时把回填窗口往前扩，暂停 / 出错的接着同步。
 * 带了原问题时，这一组类型都回填完后在原对话里接着回答一次。只有所有者、编辑者能开始；用开始的人的连接取数。
 */
export async function startSync(ctx: Context, input: StartSyncInput, now = schedulerNow()): Promise<SyncView[]> {
  assertManage(ctx);
  const { rt, coreId } = await coreRuntime(ctx);
  const tz = rt.settings.timezone || "UTC";
  const today = dateInZone(now, tz);
  const types: ObjectTypeDef[] = [];
  for (const name of [...new Set(input.types)]) {
    const t = rt.types.get(name);
    if (!t || !syncable(t)) throw new ApiError(400, msg("「{type}」不是来自平台的数据，不用同步"), { params: { type: String(t?.title ?? name).slice(0, 80) }, code: "not_syncable" });
    types.push(t);
  }
  const group = randomUUID();
  const question = input.question?.sessionId && input.question.text.trim() ? { sessionId: input.question.sessionId, text: input.question.text.trim().slice(0, 2000), group } : null;
  for (const t of types) {
    const st = await stateOf(ctx.workspaceId, t.name);
    const c0 = st ? parseCursor(st.cursor) : null;
    if (st && c0) {
      const c: SyncCursor = { ...c0 };
      const from = windowFromOf(today, input.since);
      if (input.since && from < c.windowFrom) c.windowFrom = from;
      if (question) c.question = question;
      delete c.pausedReason;
      const status: SyncStatus = backfilled(c) ? "ready" : "backfilling";
      await repo(OntoSyncStates).update({ id: st.id }, { cursor: JSON.stringify(c), status, failures: 0, lastError: null, pausedAt: null, nextRunAt: now, updatedAt: now });
    } else {
      const c = newCursor({ kind: syncKindOf(t), timezone: tz, today, since: input.since, requestedBy: ctx.userId, question, title: t.title });
      await repo(OntoSyncStates).insert({
        id: `sync_${randomUUID().replaceAll("-", "")}`,
        workspaceId: ctx.workspaceId,
        ontologyId: coreId,
        source: t.name,
        cursor: JSON.stringify(c),
        status: "backfilling",
        syncUserId: ctx.userId,
        failures: 0,
        lastRunAt: null,
        nextRunAt: now,
        pausedAt: null,
        lastError: null,
        updatedAt: now,
      });
    }
    await ensureJob(ctx.workspaceId, SYNC_JOB, t.name, now);
  }
  await audit(ctx, "ontology.sync.start", coreId, { types: types.map((t) => t.name), since: input.since ?? null });
  const all = await listSyncs(ctx, now);
  return all.filter((v) => types.some((t) => t.name === v.type));
}

async function controlled(ctx: Context, type: string): Promise<OntoSyncStateRow> {
  assertManage(ctx);
  const st = await stateOf(ctx.workspaceId, type);
  if (!st) throw new ApiError(404, msg("「{type}」没有在同步"), { params: { type: type.slice(0, 80) }, code: "sync_not_found" });
  return st;
}

async function patchCursor(st: OntoSyncStateRow, fn: (c: SyncCursor) => void, extra: Partial<OntoSyncStateRow>): Promise<void> {
  const c = parseCursor(st.cursor)!;
  fn(c);
  await repo(OntoSyncStates).update({ id: st.id }, { cursor: JSON.stringify(c), updatedAt: schedulerNow(), ...extra });
}

/** 暂停：任务停掉，已同步的数据照常能算 */
export async function pauseSync(ctx: Context, type: string): Promise<SyncView[]> {
  const st = await controlled(ctx, type);
  await patchCursor(st, (c) => (c.pausedReason = "user"), { status: "paused", pausedAt: schedulerNow() });
  await removeJob(ctx.workspaceId, SYNC_JOB, type);
  await audit(ctx, "ontology.sync.pause", st.ontologyId, { type });
  return listSyncs(ctx);
}

/** 恢复 / 重试（暂停、出错的接着同步） */
export async function resumeSync(ctx: Context, type: string): Promise<SyncView[]> {
  const st = await controlled(ctx, type);
  const now = schedulerNow();
  let status: SyncStatus = "backfilling";
  await patchCursor(
    st,
    (c) => {
      delete c.pausedReason;
      status = backfilled(c) ? "ready" : "backfilling";
    },
    { pausedAt: null, failures: 0, lastError: null, nextRunAt: now },
  );
  await repo(OntoSyncStates).update({ id: st.id }, { status });
  await ensureJob(ctx.workspaceId, SYNC_JOB, type, now);
  await audit(ctx, "ontology.sync.resume", st.ontologyId, { type });
  return listSyncs(ctx);
}

/** 立即更新：马上重取最近几天（回填中的照常回填） */
export async function refreshSync(ctx: Context, type: string): Promise<SyncView[]> {
  const st = await controlled(ctx, type);
  if (st.status === "paused" || st.status === "error") return resumeSync(ctx, type);
  const now = schedulerNow();
  await patchCursor(st, (c) => (c.recentAt = null), { nextRunAt: now });
  await ensureJob(ctx.workspaceId, SYNC_JOB, type, now);
  return listSyncs(ctx);
}

/** 换成用我的连接同步（同步账号离开、连接失效时），并接着同步 */
export async function takeoverSync(ctx: Context, type: string): Promise<SyncView[]> {
  const st = await controlled(ctx, type);
  await repo(OntoSyncStates).update({ id: st.id }, { syncUserId: ctx.userId });
  await audit(ctx, "ontology.sync.takeover", st.ontologyId, { type, from: st.syncUserId });
  return resumeSync(ctx, type);
}

/** 停止并删除：删掉这个类型的全部同步数据、状态与任务（之后要用时再同步） */
export async function stopSync(ctx: Context, type: string): Promise<SyncView[]> {
  const st = await controlled(ctx, type);
  const n = await stopInternal(ctx.workspaceId, type);
  await audit(ctx, "ontology.sync.stop", st.ontologyId, { type, deleted: n });
  return listSyncs(ctx);
}

async function stopInternal(ws: string, type: string): Promise<number> {
  await removeJob(ws, SYNC_JOB, type);
  await repo(OntoSyncStates).delete({ workspaceId: ws, source: type });
  return deleteSynced(ws, type);
}

// ---------------------------------------------------------------- 一段

const T = {
  notConnected: msg("{platform} 的连接失效或还没连接（同步用的是 {name} 的连接）"),
  notConnectedMine: msg("{platform} 的连接失效或还没连接（同步用的是你的连接）"),
  missing: msg("还没有接入 {platform}"),
  memberLeft: msg("同步用的成员已离开工作空间，或没有权限了"),
  platform: msg("平台连续 {n} 次没响应，同步已暂停"),
  quota: msg("本体对象数到了套餐上限（{limit}），同步已暂停；已同步的数据照常能算"),
  done: msg("数据同步完成了（{types}），按完整数据接着回答：「{question}」"),
};

type SliceError = { error: SyncErrorView; fatal: boolean };

/** 取数失败 → 给人的说明与下一步；fatal = 重试也没用（要人处理） */
function classify(e: unknown, t: ObjectTypeDef, userName: string): SliceError {
  const platform = platformsOf(t).join("、") || t.title;
  const reports = ((e instanceof ApiError ? (e.details as { sources?: LiveSourceReport[] } | undefined)?.sources : undefined) ?? []).filter((s) => s.error);
  const nextOf = (x: unknown) => (x && typeof x === "object" ? (x as SyncErrorView["next"]) : undefined);
  if (e instanceof ApiError && e.code === "integration_not_connected") return { fatal: true, error: { code: "not_connected", message: T.notConnected, params: { platform, name: userName }, next: nextOf((e.details as { next?: unknown })?.next) } };
  if (e instanceof ApiError && e.code === "integration_missing") return { fatal: true, error: { code: "integration_missing", message: T.missing, params: { platform }, next: nextOf((e.details as { next?: unknown })?.next) } };
  const auth = reports.find((s) => s.error?.code === "auth_failed" || s.error?.code === "not_connected");
  if (auth) return { fatal: true, error: { code: "not_connected", message: T.notConnected, params: { platform: auth.label || platform, name: userName }, next: nextOf(auth.error?.next) } };
  const first = reports[0]?.error;
  if (first && (first.code === "integration_missing" || first.code === "action_missing" || first.code === "input"))
    return { fatal: true, error: { code: first.code, message: first.message, params: first.params, next: nextOf(first.next) } };
  return { fatal: false, error: { code: "platform", message: first?.message ?? msg("平台这次没响应"), params: first?.params } };
}

async function recordRun(st: OntoSyncStateRow, o: { status: string; phase: string; range: unknown; counts: Record<string, unknown>; calls: number; error?: SyncErrorView; startedAt: number; finishedAt: number }): Promise<void> {
  await repo(OntoSyncRuns).insert({
    id: `syncrun_${randomUUID().replaceAll("-", "")}`,
    workspaceId: st.workspaceId,
    ontologyId: st.ontologyId,
    source: `sync:${st.source}`,
    status: o.status,
    counts: JSON.stringify({ phase: o.phase, range: o.range, ...o.counts }),
    calls: o.calls,
    cursorBefore: null,
    cursorAfter: null,
    error: o.error ? JSON.stringify(o.error) : null,
    startedAt: o.startedAt,
    finishedAt: o.finishedAt,
  });
  // 只留最近 30 天的记录
  await repo(OntoSyncRuns).delete({ workspaceId: st.workspaceId, source: `sync:${st.source}`, startedAt: LessThan(o.startedAt - 30 * 86_400_000) });
}

async function userLocale(userId: string): Promise<Locale> {
  const u = await repo(Users).findOne({ where: { id: userId }, select: { id: true, locale: true } });
  return normalizeLocale(String(u?.locale ?? "")) ?? "zh";
}

async function notifyPeople(st: OntoSyncStateRow, c: SyncCursor, data: Record<string, unknown>): Promise<void> {
  const to = [...new Set([c.requestedBy, st.syncUserId].filter((x): x is string => !!x))];
  for (const userId of to) await notifier({ workspaceId: st.workspaceId, userId, actorId: "system", assetId: st.ontologyId, data: { title: c.title ?? st.source, ...data } }).catch((e) => log.warn("同步通知没发出去", { err: e }));
}

/** 这一组（同一次确认的几个类型）都回填完了：在原对话里接着回答一次（标记 sent，不重复） */
async function maybeContinue(st: OntoSyncStateRow, c: SyncCursor, rt: OntologyRuntime): Promise<void> {
  const q = c.question;
  if (!q || q.sent) return;
  const peers = (await repo(OntoSyncStates).find({ where: { workspaceId: st.workspaceId } })).map((r) => ({ r, c: parseCursor(r.cursor) })).filter((x) => x.c?.question?.group === q.group);
  if (peers.some((x) => x.r.id !== st.id && (x.r.status !== "ready" || !backfilled(x.c!)))) return;
  for (const x of peers) await repo(OntoSyncStates).update({ id: x.r.id }, { cursor: JSON.stringify({ ...(x.r.id === st.id ? c : x.c!), question: { ...q, sent: true } }) });
  c.question = { ...q, sent: true };
  const by = c.requestedBy;
  const ctx = await authorize(by, st.workspaceId).catch(() => null);
  if (!ctx) return;
  const locale = await userLocale(by);
  const titles = peers.map((x) => rt.types.get(x.r.source)?.title || x.r.source).join(locale === "en" ? ", " : "、");
  await continuer(ctx, q.sessionId, translate(locale, T.done, { types: titles, question: q.text })).catch((e) => log.warn("同步完成后接着回答没发出去", { err: e }));
}

async function setError(st: OntoSyncStateRow, c: SyncCursor, err: SyncErrorView, now: number): Promise<{ nextRunAt: null }> {
  await repo(OntoSyncStates).update({ id: st.id }, { status: "error", lastError: JSON.stringify(err), lastRunAt: now, nextRunAt: null, updatedAt: now, cursor: JSON.stringify(c) });
  await removeJob(st.workspaceId, SYNC_JOB, st.source);
  await notifyPeople(st, c, { status: "failed", type: st.source, note: { message: err.message, params: err.params } });
  return { nextRunAt: null };
}

/**
 * 做一段（定时任务 onto_sync 的处理函数）：按游标取一段、写进存储、推进游标。返回下一次什么时候再来（null = 停任务：暂停、出错、类型没了）。
 */
export async function runSyncSlice(ws: string, type: string, now = schedulerNow(), signal?: AbortSignal): Promise<{ nextRunAt: number | null }> {
  const st = await stateOf(ws, type);
  const c0 = st ? parseCursor(st.cursor) : null;
  if (!st || !c0) return { nextRunAt: null };
  if (st.status === "paused" || st.status === "error") return { nextRunAt: null };
  const ctx = st.syncUserId ? await authorize(st.syncUserId, ws).catch(() => null) : null;
  if (!ctx || ctx.role === "viewer") return setError(st, c0, { code: "member_left", message: T.memberLeft, next: { kind: "takeover" } }, now);
  const rt = await loadRuntime({ ...ctx, trusted: false }, { ids: [st.ontologyId] });
  const t = rt.types.get(type);
  if (!t || !syncable(t)) {
    await stopInternal(ws, type);
    return { nextRunAt: null };
  }
  const today = dateInZone(now, c0.timezone);
  const slice = planSlice(c0, today, now);
  if (!slice) return { nextRunAt: nextDueAt(c0, now) };
  const started = Date.now();
  const name = await userName(st.syncUserId);
  const fail = async (e: unknown): Promise<{ nextRunAt: number | null }> => {
    const x = classify(e, t, name);
    const failures = st.failures + 1;
    await recordRun(st, { status: "failed", phase: slice.phase, range: slice.range, counts: {}, calls: 0, error: x.error, startedAt: now, finishedAt: Date.now() });
    if (x.fatal) return setError(st, c0, x.error, now);
    if (failures >= SYNC_MAX_FAILURES) return setError(st, c0, { code: "platform", message: T.platform, params: { n: failures }, next: { kind: "retry" } }, now);
    log.warn("同步一段失败，稍后重试", { type, failures, err: e });
    await repo(OntoSyncStates).update({ id: st.id }, { failures, lastRunAt: now, updatedAt: now });
    return { nextRunAt: now + RETRY_MS };
  };
  let r;
  try {
    r = await fetchLive(ctx, rt, type, { ...(slice.range ? { range: slice.range } : {}), engine: true, timeoutMs: syncFetchTimeoutMs(), timezone: c0.timezone, ...(signal ? { signal } : {}) });
  } catch (e) {
    return fail(e);
  }
  const sourceFailed = r.sources.find((s) => s.error);
  const oneDay = !slice.range || rangeDays(slice.range) === 1;
  // 有来源这次没取到、或单日也到了时限（平台慢）：不推进，下次重取这一段
  if (sourceFailed || r.coverage.failed?.length || (r.truncated && r.coverage.reason === "deadline" && oneDay)) return fail(new ApiError(502, sourceFailed?.error?.message ?? msg("平台这次没响应"), { code: "live_failed", details: { sources: r.sources } }));
  const up = await upsertSynced(ws, st.ontologyId, t, r.rows, { at: now, source: (t.sources ?? []).map((s) => s.id).join(",") });
  const wasDone = backfilled(c0);
  const c = advance(c0, slice, { now, ms: Date.now() - started, today, truncated: r.truncated });
  const calls = r.sources.reduce((a, s) => a + s.calls, 0);
  await recordRun(st, { status: "done", phase: slice.phase, range: slice.range, counts: { fetched: r.rows.length, written: up.written, unchanged: up.unchanged, skipped: up.skipped, truncated: r.truncated }, calls, startedAt: now, finishedAt: Date.now() });
  if (up.quota) {
    c.pausedReason = "quota";
    const { maxObjects } = await import("./quota.ts");
    const limit = await maxObjects(ws);
    await repo(OntoSyncStates).update({ id: st.id }, { status: "paused", pausedAt: now, cursor: JSON.stringify(c), failures: 0, lastError: JSON.stringify({ code: "quota", message: T.quota, params: { limit: limit.toLocaleString("en-US") }, next: { kind: "plan" } }), lastRunAt: now, nextRunAt: null, updatedAt: now });
    await removeJob(ws, SYNC_JOB, type);
    await notifyPeople(st, c, { status: "paused", type, note: { message: T.quota, params: { limit: limit.toLocaleString("en-US") } } });
    return { nextRunAt: null };
  }
  const done = backfilled(c);
  const status: SyncStatus = done ? "ready" : "backfilling";
  const nextRunAt = done ? nextDueAt(c, now) : now + BACKFILL_GAP_MS;
  await repo(OntoSyncStates).update({ id: st.id }, { status, cursor: JSON.stringify(c), failures: 0, lastError: null, lastRunAt: now, nextRunAt, updatedAt: now });
  if (done && !wasDone) {
    await notifyPeople(st, c, { status: "done", type });
    await maybeContinue({ ...st, status, cursor: JSON.stringify(c) }, c, rt);
  }
  return { nextRunAt };
}

registerJobKind(SYNC_JOB, {
  timeoutMs: 5 * 60_000,
  async handler(_ctx, job, o) {
    return runSyncSlice(job.workspaceId, job.key, o.now, o.signal);
  },
});

/** 测试与走查：把一个类型一直同步到这一刻没事可做为止（回填完或出错 / 暂停），最多 n 段 */
export async function runSyncUntilIdle(ws: string, type: string, now = schedulerNow(), n = 200): Promise<number> {
  let i = 0;
  for (; i < n; i++) {
    const r = await runSyncSlice(ws, type, now);
    if (r.nextRunAt === null || r.nextRunAt > now + BACKFILL_GAP_MS) break;
  }
  return i + 1;
}


