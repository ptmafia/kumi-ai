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
import { isUniqueViolation, repo } from "../db/data-source.ts";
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
  type SyncQuestion,
  type SyncStatus,
  type SyncView,
} from "../../shared/ontology/sync.ts";
import { ensureJob, getJob, registerJobKind, removeJob, schedulerNow } from "../engine/scheduler.ts";
import { fetchLive, type LiveSourceReport } from "./live.ts";
import { loadRuntime, type OntologyRuntime } from "./runtime.ts";
import { countSynced, deleteSynced, upsertSynced } from "./sync-store.ts";
import { buildSyncDoneMessage } from "../../shared/sync-done.ts";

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

/**
 * covered：有同步数据可读（有时间的类型回填过至少一段；没有时间属性的类型整体取过一次）；snapshot：没有时间属性（不按日期判断覆盖）
 */
export type SyncCoverage = { status: SyncStatus; kind: SyncKind; covered: boolean; coveredFrom: string | null; coveredTo: string | null; asOf: number | null; windowFrom: string; etaSeconds: number | null; backfilled: boolean; partialDays: string[]; retryable?: boolean };

/** 一个类型的覆盖：没在同步返回 null（指标计算看它决定读同步数据还是实时取） */
export async function syncCoverage(ws: string, type: string, now = schedulerNow()): Promise<SyncCoverage | null> {
  const st = await stateOf(ws, type);
  const c = st ? parseCursor(st.cursor) : null;
  if (!st || !c) return null;
  const today = dateInZone(now, c.timezone);
  return {
    status: st.status as SyncStatus,
    kind: c.kind,
    covered: c.kind === "snapshot" ? backfilled(c) : c.coveredFrom !== null,
    coveredFrom: c.coveredFrom,
    coveredTo: c.coveredTo,
    asOf: c.asOf,
    windowFrom: c.windowFrom,
    etaSeconds: etaSeconds(c, today),
    backfilled: backfilled(c),
    partialDays: c.partialDays ?? [],
    retryable: retryable(st),
  };
}

/** 有同步数据可读的类型（覆盖规则同 syncCoverage 的 covered）：运行时据此判断要先同步的口径现在能不能算（server/ontology/runtime.ts） */
export async function syncedTypes(ws: string): Promise<Set<string>> {
  const rows = await repo(OntoSyncStates).find({ where: { workspaceId: ws }, select: { id: true, source: true, cursor: true } });
  const out = new Set<string>();
  for (const st of rows) {
    const c = parseCursor(st.cursor);
    if (c && (c.kind === "snapshot" ? backfilled(c) : c.coveredFrom !== null)) out.add(st.source);
  }
  return out;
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
    // 状态行上记的下一次（每一段跑完写回；点「立即更新」时写成现在）
    ...((c.questions ?? []).some((q) => !q.sent) ? { pending: [...new Set((c.questions ?? []).filter((q) => !q.sent).map((q) => q.group))] } : {}),
    ...(st.status === "ready" && st.nextRunAt != null && Number(st.nextRunAt) <= now + 5000 ? { updating: true as const } : {}),
    ...(c.pausedReason && st.status === "paused" ? { pausedReason: c.pausedReason } : {}),
    ...(st.status === "paused" && c.pausedReason === "user" && c.pausedBy && st.pausedAt ? { paused: { by: (await userName(c.pausedBy)) || "", at: Number(st.pausedAt) } } : {}),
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

/** question.group：同一次确认的几个类型共用（对话那一步传进来，等回填时按它认）；waitingUntil：那一步还在等回填的截止时刻 */
export type StartSyncInput = { types: string[]; since?: string | null; question?: { sessionId: string; text: string; group?: string; waitingUntil?: number } | null };

/**
 * 开始同步（幂等）：没在同步的类型建状态与任务；已在同步的不重复——since 更早时把回填窗口往前扩，暂停 / 出错的接着同步。
 * 带了原问题时，这一组类型都回填完后在原对话里（以问的人的身份）接着回答一次；几个人、几个对话各自的问题都留着。
 * 只有所有者、编辑者能开始；新建的同步用开始的人的连接取数。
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
  const q = input.question;
  const question: SyncQuestion | null =
    q?.sessionId && q.text.trim() ? { sessionId: q.sessionId, text: q.text.trim().slice(0, 2000), group: q.group || randomUUID(), userId: ctx.userId, ...(q.waitingUntil ? { waitingUntil: q.waitingUntil } : {}) } : null;
  const extend = async (st: OntoSyncStateRow) => {
    await writeCursor(st.id, (c) => {
      const from = windowFromOf(today, input.since);
      if (input.since && from < c.windowFrom) c.windowFrom = from;
      // 已经接着回答过的问题不留；别人、别的对话还在等的问题保留
      c.questions = [...(c.questions ?? []).filter((x) => !x.sent && x.group !== question?.group), ...(question ? [question] : [])];
      delete c.pausedReason;
      delete c.pausedBy;
      return { status: backfilled(c) ? "ready" : "backfilling", failures: 0, lastError: null, pausedAt: null, nextRunAt: now };
    });
  };
  for (const t of types) {
    const st = await stateOf(ctx.workspaceId, t.name);
    if (st && parseCursor(st.cursor)) await extend(st);
    else {
      const c = newCursor({ kind: syncKindOf(t), timezone: tz, today, since: input.since, requestedBy: ctx.userId, question, title: t.title });
      try {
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
      } catch (e) {
        // 两个人同时确认：另一边刚建好了，按已在同步处理
        if (!isUniqueViolation(e)) throw e;
        const again = await stateOf(ctx.workspaceId, t.name);
        if (!again) throw e;
        await extend(again);
      }
    }
    await ensureJob(ctx.workspaceId, SYNC_JOB, t.name, now);
  }
  await audit(ctx, "ontology.sync.start", coreId, { types: types.map((t) => t.name), since: input.since ?? null });
  const all = await listSyncs(ctx, now);
  return all.filter((v) => types.some((t) => t.name === v.type));
}

/**
 * 对话那一步等完了（sync-tools.ts）：这一组都回填完了 → 那一步自己接着答，标成已答（不再另外接着回答）；
 * 还没完 → 去掉等待标记，回填完时照常在对话里接着回答。返回这一组是不是都回填完了
 */
export async function settleQuestion(ws: string, group: string): Promise<boolean> {
  const rows = (await repo(OntoSyncStates).find({ where: { workspaceId: ws } })).filter((r) => parseCursor(r.cursor)?.questions?.some((x) => x.group === group));
  const done = rows.length > 0 && rows.every((r) => r.status === "ready" && backfilled(parseCursor(r.cursor)!));
  for (const r of rows)
    await writeCursor(r.id, (c) => {
      c.questions = (c.questions ?? []).map((x) => (x.group !== group ? x : done ? { ...x, sent: true } : (({ waitingUntil: _w, ...rest }) => rest)(x)));
    });
  return done;
}

/**
 * 改一行的游标（读最新的、改、按 updatedAt 条件写回；被别人先改了就重来）：控制操作、接着回答、同步一段都走它，互相不覆盖
 * fn 返回要一起写的其他列（状态等）；返回 null = 这一行已经没了
 */
async function writeCursor(id: string, fn: (c: SyncCursor, row: OntoSyncStateRow) => Partial<OntoSyncStateRow> | void): Promise<OntoSyncStateRow | null> {
  for (let i = 0; i < 5; i++) {
    const row = await repo(OntoSyncStates).findOne({ where: { id } });
    const c = row ? parseCursor(row.cursor) : null;
    if (!row || !c) return null;
    const extra = fn(c, row) ?? {};
    const updatedAt = Math.max(schedulerNow(), Number(row.updatedAt) + 1);
    const r = await repo(OntoSyncStates).update({ id, updatedAt: row.updatedAt }, { cursor: JSON.stringify(c), ...extra, updatedAt });
    if (r.affected) return { ...row, ...extra, cursor: JSON.stringify(c), updatedAt };
  }
  throw new Error("同步状态写不进去（一直被并发修改）");
}

async function controlled(ctx: Context, type: string): Promise<OntoSyncStateRow> {
  assertManage(ctx);
  const st = await stateOf(ctx.workspaceId, type);
  if (!st) throw new ApiError(404, msg("「{type}」没有在同步"), { params: { type: type.slice(0, 80) }, code: "sync_not_found" });
  return st;
}

/** 暂停：任务停掉，已同步的数据照常能算 */
export async function pauseSync(ctx: Context, type: string): Promise<SyncView[]> {
  const st = await controlled(ctx, type);
  const now = schedulerNow();
  await writeCursor(st.id, (c) => {
    c.pausedReason = "user";
    c.pausedBy = ctx.userId;
    return { status: "paused", pausedAt: now };
  });
  await removeJob(ctx.workspaceId, SYNC_JOB, type);
  await audit(ctx, "ontology.sync.pause", st.ontologyId, { type });
  return listSyncs(ctx);
}

/** 恢复 / 重试（暂停、出错的接着同步） */
export async function resumeSync(ctx: Context, type: string): Promise<SyncView[]> {
  const st = await controlled(ctx, type);
  const now = schedulerNow();
  await writeCursor(st.id, (c) => {
    delete c.pausedReason;
    delete c.pausedBy;
    return { status: backfilled(c) ? "ready" : "backfilling", pausedAt: null, failures: 0, lastError: null, nextRunAt: now };
  });
  await ensureJob(ctx.workspaceId, SYNC_JOB, type, now);
  await audit(ctx, "ontology.sync.resume", st.ontologyId, { type });
  return listSyncs(ctx);
}

/** 立即更新：马上重取最近几天（回填中的照常回填） */
export async function refreshSync(ctx: Context, type: string): Promise<SyncView[]> {
  const st = await controlled(ctx, type);
  if (st.status === "paused" || st.status === "error") return resumeSync(ctx, type);
  const now = schedulerNow();
  await writeCursor(st.id, (c) => {
    c.recentAt = null;
    return { nextRunAt: now };
  });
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
  platform: msg("平台连续 {n} 次没响应，稍后自动再试；也可以现在重试"),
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
  // 连接是好的、缺权限或平台那边没开通（live.ts 的 setup_required）：照平台说的写缺什么，下一步去补
  const setup = reports.find((s) => s.error?.code === "setup_required");
  if (setup?.error) return { fatal: true, error: { code: "setup_required", message: setup.error.message, params: setup.error.params, next: nextOf(setup.error.next) } };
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

async function notifyPeople(st: OntoSyncStateRow, c: SyncCursor, data: Record<string, unknown>, to: string[] = [c.requestedBy, st.syncUserId ?? ""]): Promise<void> {
  for (const userId of [...new Set(to.filter(Boolean))]) await notifier({ workspaceId: st.workspaceId, userId, actorId: "system", assetId: st.ontologyId, data: { title: c.title ?? st.source, ...data } }).catch((e) => log.warn("同步通知没发出去", { err: e }));
}

/**
 * 回填完时：每个还在等的问题，如果它那一组的类型都回填完了，就在原对话里以问的人的身份接着回答一次，并发一条通知（点开去那个对话）；
 * 对话那一步还在等（waitingUntil 没到）的不接——那一步自己会答。没有人在等时按类型发「已同步完」的通知
 */
async function maybeContinue(st: OntoSyncStateRow, c: SyncCursor, rt: OntologyRuntime, now: number): Promise<void> {
  const pending = (c.questions ?? []).filter((x) => !x.sent);
  if (!pending.length) {
    await notifyPeople(st, c, { status: "done", type: st.source });
    return;
  }
  const rows = await repo(OntoSyncStates).find({ where: { workspaceId: st.workspaceId } });
  for (const q of pending) {
    if (q.waitingUntil && q.waitingUntil > now) continue;
    const peers = rows.filter((r) => parseCursor(r.cursor)?.questions?.some((x) => x.group === q.group));
    if (peers.some((r) => r.id !== st.id && (r.status !== "ready" || !backfilled(parseCursor(r.cursor)!)))) continue;
    // 先标成已答（每一行只改这个问题，不动别的进度），再接着回答：重复触发时第二次看到的是已答
    let mine = true;
    for (const r of peers)
      await writeCursor(r.id, (x) => {
        const hit = x.questions?.find((y) => y.group === q.group);
        if (r.id === st.id && hit?.sent) mine = false;
        x.questions = (x.questions ?? []).map((y) => (y.group === q.group ? { ...y, sent: true } : y));
      });
    if (!mine) continue;
    const ctx = await authorize(q.userId, st.workspaceId).catch(() => null);
    if (!ctx) continue;
    const locale = await userLocale(q.userId);
    const titles = peers.map((r) => rt.types.get(r.source)?.title || r.source).join(locale === "en" ? ", " : "、");
    await notifyPeople(st, c, { status: "done", type: st.source, title: titles, sessionId: q.sessionId, continued: true }, [q.userId]);
    const text = buildSyncDoneMessage(translate(locale, T.done, { types: titles, question: q.text }), { types: peers.map((r) => rt.types.get(r.source)?.title || r.source), question: q.text });
    await continuer(ctx, q.sessionId, text).catch((e) => log.warn("同步完成后接着回答没发出去", { err: e }));
  }
}

async function setError(st: OntoSyncStateRow, err: SyncErrorView, now: number, o: { retryAt?: number; notify?: boolean } = {}): Promise<{ nextRunAt: number | null }> {
  const row = await writeCursor(st.id, () => ({ status: "error", lastError: JSON.stringify(err), lastRunAt: now, nextRunAt: o.retryAt ?? null }));
  if (!row) return { nextRunAt: null };
  // 要人处理的错误停任务；平台暂时不响应的留着任务，按退避时间自动再试
  if (!o.retryAt) await removeJob(st.workspaceId, SYNC_JOB, st.source);
  if (o.notify !== false) await notifyPeople(st, parseCursor(row.cursor)!, { status: "failed", type: st.source, note: { message: err.message, params: err.params } });
  return { nextRunAt: o.retryAt ?? null };
}

/** 平台连续不响应时多久再试：第 3 次起 1 小时，之后 6 小时 */
const backoffMs = (failures: number) => (failures <= SYNC_MAX_FAILURES ? 3_600_000 : 6 * 3_600_000);
/** 出错但能自动再试（平台暂时不响应）的状态照常跑 */
/** 连接失效后自己再看一次的间隔：5 分钟起，每次翻倍，最多 6 小时 */
const reconnectBackoffMs = (n: number) => Math.min(6 * 3_600_000, 5 * 60_000 * 2 ** Math.max(0, n - 1));
/** 出错后任务还留着、到点自己再试的：平台不响应、连接失效（重新连好后自己接着同步） */
/** 人在别处修好（重新连接、补权限）后自己就好的出错：任务留着隔一阵再试 */
const SELF_HEALING = new Set(["not_connected", "setup_required"]);
const retryable = (st: OntoSyncStateRow) => st.status === "error" && (parseError(st.lastError)?.code === "platform" || SELF_HEALING.has(parseError(st.lastError)?.code ?? ""));

/** 一段做完后要合进最新游标的字段（进度；别的——问题、窗口、暂停——以最新的为准） */
const PROGRESS_KEYS = ["coveredFrom", "coveredTo", "chunkDays", "doneDays", "backfillMs", "fullAt", "refreshFrom", "asOf", "partialDays"] as const;

/**
 * 做一段（定时任务 onto_sync 的处理函数）：按游标取一段、写进存储、推进游标。返回下一次什么时候再来（null = 停任务：暂停、出错、类型没了）。
 * 取数期间别人可能暂停、停止、改窗口、加问题：写回时只合进度（writeCursor），停止了就把这一段写进来的数据删掉
 */
export async function runSyncSlice(ws: string, type: string, now = schedulerNow(), signal?: AbortSignal): Promise<{ nextRunAt: number | null }> {
  const st = await stateOf(ws, type);
  const c0 = st ? parseCursor(st.cursor) : null;
  if (!st || !c0) return { nextRunAt: null };
  if (st.status === "paused" || (st.status === "error" && !retryable(st))) return { nextRunAt: null };
  const ctx = st.syncUserId ? await authorize(st.syncUserId, ws).catch(() => null) : null;
  if (!ctx || ctx.role === "viewer") return setError(st, { code: "member_left", message: T.memberLeft, next: { kind: "takeover" } }, now);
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
    // 连接失效：任务留着，隔一阵（5 分钟起、每次翻倍、最多 6 小时）自己再试——重新连好以后不用点「重试」就接着同步；只在第一次出错时通知
    if (x.fatal && SELF_HEALING.has(x.error.code)) {
      const again = st.status === "error" && parseError(st.lastError)?.code === x.error.code;
      const n = again ? failures : 1;
      await repo(OntoSyncStates).update({ id: st.id }, { failures: n });
      return setError(st, x.error, now, { retryAt: now + reconnectBackoffMs(n), notify: !again });
    }
    if (x.fatal) return setError(st, x.error, now);
    log.warn("同步一段失败，稍后重试", { type, failures, err: e });
    if (failures >= SYNC_MAX_FAILURES) {
      await repo(OntoSyncStates).update({ id: st.id }, { failures });
      // 连续不响应：标出错（界面给「重试」），任务留着按退避自动再试；只在第一次标出错时通知
      return setError(st, { code: "platform", message: T.platform, params: { n: failures }, next: { kind: "retry" } }, now, { retryAt: now + backoffMs(failures), notify: failures === SYNC_MAX_FAILURES });
    }
    await repo(OntoSyncStates).update({ id: st.id }, { failures, lastRunAt: now });
    return { nextRunAt: now + RETRY_MS };
  };
  let r;
  try {
    r = await fetchLive(ctx, rt, type, { ...(slice.range ? { range: slice.range } : {}), engine: true, timeoutMs: syncFetchTimeoutMs(), timezone: c0.timezone, ...(signal ? { signal } : {}) });
  } catch (e) {
    if (signal?.aborted) throw e;
    return fail(e);
  }
  const sourceFailed = r.sources.find((s) => s.error);
  const oneDay = !slice.range || rangeDays(slice.range) === 1;
  // 有来源这次没取到、或单日也到了时限（平台慢）：不推进，下次重取这一段
  if (sourceFailed || r.coverage.failed?.length || (r.truncated && r.coverage.reason === "deadline" && oneDay)) return fail(new ApiError(502, sourceFailed?.error?.message ?? msg("平台这次没响应"), { code: "live_failed", details: { sources: r.sources } }));
  const up = await upsertSynced(ws, st.ontologyId, t, r.rows, { at: now, source: (t.sources ?? []).map((s) => s.id).join(","), ...(signal ? { signal } : {}) });
  const wasDone = backfilled(c0);
  // 容量满了：这一段没写全，游标不推进（升级或腾出空间后恢复，重取这一段，不留缺口）
  const c = up.quota ? c0 : advance(c0, slice, { now, ms: Date.now() - started, today, truncated: r.truncated });
  const calls = r.sources.reduce((a, s) => a + s.calls, 0);
  await recordRun(st, { status: "done", phase: slice.phase, range: slice.range, counts: { fetched: r.rows.length, written: up.written, unchanged: up.unchanged, skipped: up.skipped, truncated: r.truncated }, calls, startedAt: now, finishedAt: Date.now() });
  let status: SyncStatus = backfilled(c) ? "ready" : "backfilling";
  let stopped = false;
  let paused = false;
  const { maxObjects } = await import("./quota.ts");
  const limit = up.quota ? (await maxObjects(ws)).toLocaleString("en-US") : "";
  const row = await writeCursor(st.id, (cur, fresh) => {
    // 取数期间被暂停、停止或要人处理的出错：进度照合，状态不动
    paused = fresh.status === "paused" || (fresh.status === "error" && !retryable(fresh));
    for (const k of PROGRESS_KEYS) (cur as Record<string, unknown>)[k] = (c as Record<string, unknown>)[k];
    // 「立即更新」在这期间点过（recentAt 被清掉）就留着，下一段马上重取最近几天
    if (cur.recentAt !== null) cur.recentAt = c.recentAt;
    if (paused) return { lastRunAt: now };
    if (up.quota) {
      cur.pausedReason = "quota";
      status = "paused";
      return { status, pausedAt: now, failures: 0, lastError: JSON.stringify({ code: "quota", message: T.quota, params: { limit }, next: { kind: "plan" } }), lastRunAt: now, nextRunAt: null };
    }
    status = backfilled(cur) ? "ready" : "backfilling";
    return { status, failures: 0, lastError: null, lastRunAt: now };
  });
  if (!row) {
    // 取数期间被停止并删除了：这一段写进来的也删掉
    stopped = true;
    await deleteSynced(ws, type);
  }
  if (stopped || paused) return { nextRunAt: null };
  const cur = parseCursor(row!.cursor)!;
  if (up.quota) {
    await removeJob(ws, SYNC_JOB, type);
    await notifyPeople(st, cur, { status: "paused", type, note: { message: T.quota, params: { limit } } });
    return { nextRunAt: null };
  }
  const nextRunAt = status === "ready" ? nextDueAt(cur, now) : now + BACKFILL_GAP_MS;
  await repo(OntoSyncStates).update({ id: st.id }, { nextRunAt });
  if (status === "ready" && !wasDone) await maybeContinue(row!, cur, rt, now);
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


