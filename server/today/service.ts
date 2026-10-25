/**
 * 首页「今天」的后台检测、缓存与反馈（shared/today.ts 是排序、降频、句子；server/today/detect.ts 是检测）。
 *
 * 性能与成本：
 *   - 检测在后台定时任务里跑（通用定时任务 kind = home_today，每个工作空间一个），结果存在 home_today 表；打开首页只读这一行，不现算、不阻塞；
 *   - 节奏：每天一次全量（工作空间时区 08:00 起的第一次；含取平台数据的异常、目标、主推库存）+ 整点增量（只读库：规则提醒、等你处理、连接）。
 *     整点按工作空间错开 0–9 分钟；只给最近 14 天打开过首页的人算；每次最多 25 人，其余 30 秒后接着算；
 *   - 全量每人每天一次、每个工作空间每天最多 HOME_TODAY_FULL_PER_DAY（默认 100）人次，用完了只做增量；
 *     取数走 compute_metric 与实时缓存、平台限流与退避（server/ontology/live-cache.ts），每人最多 45 秒，超时这次算「部分」；
 *   - 第一次打开（还没有这一行）：建行、把任务排到现在，界面先显示「正在看」，几秒后再取。
 * 权限：每个人以自己的身份检测、只存给自己；读的时候再按现在的权限滤一遍（本体看不到了的不给）。查看者没有首页输入框，不检测。
 * 句子里的数字：存之前按中英日三种语言各写一遍，用 todayUnbacked 核对，找不到出处的那一条不存。
 */
import { LessThan, MoreThanOrEqual } from "typeorm";
import { repo } from "../db/data-source.ts";
import { HomeToday, type HomeTodayRow } from "../db/entities.ts";
import { authorize, fail, type Context } from "../store";
import { log } from "../log";
import { todayBySections } from "../../shared/ui-config.ts";
import { envNonNegativeInt } from "../env-number.ts";
import { consumeDailyQuota, ensureJob, kickScheduler, registerJobKind, schedulerNow } from "../engine/scheduler.ts";
import { registerMemberRemoved } from "../ontology/owners.ts";
import { onPublished } from "../ontology/publish.ts";
import type { OntologyDef } from "../../shared/ontology/types.ts";
import { listAssets } from "../assets/repo";
import { translate, LOCALES, type Locale } from "../../shared/i18n/index.ts";
import { zonedTime, ymdInZone } from "../../shared/automations.ts";
import {
  mergeTodayGaps,
  todayGapOf,
  emptyTodayPrefs,
  isTodayKind,
  pickToday,
  rankToday,
  todayFeedback,
  todayItem,
  todayPrefsView,
  todaySeen,
  todayUnbacked,
  type TodayData,
  type TodayFeedback,
  type TodayGap,
  type TodayItem,
  type TodayKind,
  type TodayPrefs,
  type TodayPrefsView,
  type TodayResponse,
  type TodayPulse,
  type Tr,
} from "../../shared/today.ts";
import { detectConnections, detectData, detectPending, detectRules } from "./detect.ts";

export const TODAY_JOB = "home_today";
const JOB_KEY = "ws";
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** 多久没打开首页就不再算 */
export const TODAY_ACTIVE_MS = 14 * DAY;
/** 每天全量的时刻（工作空间时区） */
export const TODAY_FULL_HOUR = 8;
/** 一次任务最多算几个人 */
export const TODAY_USERS_PER_RUN = 25;
/** 每个人一次全量最多多久 */
export const TODAY_USER_BUDGET_MS = 45_000;
/** 结果多旧就不给（当作还没看过）：超过一天多，说的已经不是「今天」 */
export const TODAY_STALE_MS = 26 * HOUR;
/** 打开首页时 seenAt 最多多久写一次 */
const SEEN_WRITE_MS = 10 * MIN;
/** 每个工作空间每天最多几人次全量（平台调用的上限） */
export const todayFullPerDay = () => envNonNegativeInt("HOME_TODAY_FULL_PER_DAY", 100);
/** 检测类：只读库的（整点增量）与要取平台数据的（每天全量） */
const DB_KINDS: TodayKind[] = ["rule", "pending", "connection"];

const json = <T>(s: string | null | undefined, fallback: T): T => {
  try {
    return s ? (JSON.parse(s) as T) : fallback;
  } catch {
    return fallback;
  }
};
const prefsOf = (row: Pick<HomeTodayRow, "prefs"> | null): TodayPrefs => ({ ...emptyTodayPrefs(), ...json<Partial<TodayPrefs>>(row?.prefs, {}) });
const gapsOf = (row: Pick<HomeTodayRow, "gaps"> | null): TodayGap[] => json<TodayGap[]>(row?.gaps, []).filter((x) => x && isTodayKind(x.check));
const pulseOf = (row: Pick<HomeTodayRow, "pulse"> | null): TodayPulse[] => json<TodayPulse[]>(row?.pulse, []).filter((x) => x && typeof x.metric === "string" && typeof x.value === "number");
const itemsOf = (row: Pick<HomeTodayRow, "items"> | null): TodayItem[] => json<TodayItem[]>(row?.items, []).filter((x) => x && isTodayKind(x.kind));

/** 工作空间的整点错开（0–9 分钟，按 id 定） */
function offsetOf(ws: string): number {
  let h = 0;
  for (const c of ws) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return (h % 10) * MIN;
}
/** 下一个整点（加上错开） */
export function nextTick(ws: string, now: number): number {
  const off = offsetOf(ws);
  const t = Math.floor((now - off) / HOUR) * HOUR + HOUR + off;
  return t;
}
/** 最近一次（不晚于 now）的全量时刻：今天 08:00，还没到就是昨天 08:00 */
export function lastFullSlot(now: number, tz: string): number {
  const today = ymdInZone(now, tz);
  const t = zonedTime(today, TODAY_FULL_HOUR, 0, tz);
  // 还没到：昨天 08:00（往前 24 小时的那个日子，夏令时差的一小时不跨天）
  return t <= now ? t : zonedTime(ymdInZone(t - DAY, tz), TODAY_FULL_HOUR, 0, tz);
}

/** 存之前核对句子里的数字（中英日都写一遍）；对不上的那一条不要，记日志。trOf 只给测试换翻译 */
export function verifiedItems(data: TodayData[], now: number, trOf: (locale: Locale) => Tr = (locale) => (s, p) => translate(locale, s, p)): TodayItem[] {
  const out: TodayItem[] = [];
  for (const d of data) {
    const it = todayItem(d);
    const bad = LOCALES.flatMap((locale) => todayUnbacked(it, { tr: trOf(locale), locale, now }));
    if (bad.length) {
      log.warn("[today] 句子里有找不到出处的数字，这一条不显示", { key: it.key, numbers: [...new Set(bad)] });
      continue;
    }
    out.push(it);
  }
  return out;
}

/** 规则提醒里已经带了「去确认」的会话，「等你处理」里不再重复 */
function dedupe(data: TodayData[]): TodayData[] {
  const ruleSessions = new Set(data.flatMap((d) => (d.kind === "rule" && d.prepared && d.sessionId ? [d.sessionId] : [])));
  return data.flatMap((d) => {
    if (d.kind !== "pending" || !ruleSessions.size) return [d];
    const prepared = d.prepared.filter((p) => !ruleSessions.has(p.sessionId));
    const next = { ...d, prepared };
    return next.reviews.length || next.prepared.length || next.paused.length ? [next] : [];
  });
}

/**
 * 算一个人：增量只重算只读库的三类，上一次全量的结果（异常、目标、库存）照留；全量全部重算。
 * 返回写进表里的东西（测试直接调）
 */
export async function refreshUser(ctx: Context, o: { now: number; full: boolean; signal?: AbortSignal }): Promise<{ items: TodayItem[]; partial: boolean; gaps: TodayGap[]; pulse: TodayPulse[] }> {
  const row = await repo(HomeToday).findOneBy({ workspaceId: ctx.workspaceId, userId: ctx.userId });
  const errors: string[] = [];
  let gaps: TodayGap[] = [];
  const cheap: TodayData[] = [];
  for (const [name, fn] of [
    ["rule", detectRules],
    ["pending", detectPending],
    ["connection", detectConnections],
  ] as const)
    try {
      cheap.push(...(await fn(ctx, o.now)));
    } catch (e) {
      errors.push(`${name}: ${e instanceof Error ? e.message : String(e)}`);
      // 只读库的一类出错：这一类整个没有
      gaps.push(todayGapOf(name, e, { whole: true }));
    }
  let data: TodayData[];
  let partial = errors.length > 0;
  // 昨天的数：全量重算；增量照留上一次（全量整个失败时也留着上一次的，比空着好——它写明是哪天的）
  let pulse: TodayPulse[] = pulseOf(row);
  if (o.full) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(new Error("今天的检测超时")), TODAY_USER_BUDGET_MS);
    const onAbort = () => ac.abort(o.signal?.reason);
    o.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const got = await detectData(ctx, o.now, { signal: ac.signal });
      data = [...cheap, ...got.items];
      pulse = got.pulse ?? [];
      partial ||= got.partial;
      gaps.push(...got.gaps);
      if (got.errors.length) log.info("[today] 部分检测没取到数据", { workspaceId: ctx.workspaceId, errors: got.errors.slice(0, 5) });
    } catch (e) {
      // 运行时都装不起来（本体被删、定义坏了）：只保留只读库的
      data = cheap;
      partial = true;
      for (const k of ["goal", "anomaly", "stock", "site"] as const) gaps.push(todayGapOf(k, e, { whole: true }));
      log.warn("[today] 全量检测失败", { workspaceId: ctx.workspaceId, err: e });
    } finally {
      clearTimeout(timer);
      o.signal?.removeEventListener("abort", onAbort);
    }
  } else {
    // 增量：上一次全量的那几类照留
    data = [...cheap, ...itemsOf(row).filter((x) => !DB_KINDS.includes(x.kind)).map((x) => x.data)];
    // 全量那几类没取到的照留（下一次全量再重新算）
    gaps.push(...gapsOf(row).filter((x) => !DB_KINDS.includes(x.check)));
  }
  gaps = mergeTodayGaps(gaps);
  partial ||= gaps.length > 0;
  const items = rankToday(verifiedItems(dedupe(data), o.now));
  const patch = { items: JSON.stringify(items), partial: partial ? 1 : 0, gaps: gaps.length ? JSON.stringify(gaps) : null, pulse: pulse.length ? JSON.stringify(pulse) : null, computedAt: o.now, ...(o.full ? { fullAt: o.now } : {}) };
  if (row) await repo(HomeToday).update({ workspaceId: ctx.workspaceId, userId: ctx.userId }, patch);
  else await repo(HomeToday).insert({ workspaceId: ctx.workspaceId, userId: ctx.userId, prefs: "{}", seenAt: o.now, createdAt: o.now, fullAt: null, ...patch });
  return { items, partial, gaps, pulse };
}

/** 一次任务：最近 14 天打开过首页的人，这个整点还没算过的（按上次算的时间先后），最多 25 人 */
export async function runWorkspace(ws: string, now: number, signal?: AbortSignal): Promise<{ done: number; more: boolean; active: number }> {
  const { workspaceTimezone } = await import("../workspace-timezone.ts");
  const tz = await workspaceTimezone(ws);
  const rows = await repo(HomeToday).find({ where: { workspaceId: ws, seenAt: MoreThanOrEqual(now - TODAY_ACTIVE_MS) }, select: { workspaceId: true, userId: true, computedAt: true, fullAt: true } });
  const slot = nextTick(ws, now) - HOUR;
  const full = lastFullSlot(now, tz);
  const due = rows.filter((r) => r.computedAt === null || r.computedAt < slot || r.fullAt === null || r.fullAt < full).sort((a, b) => (a.computedAt ?? 0) - (b.computedAt ?? 0));
  let done = 0;
  for (const r of due.slice(0, TODAY_USERS_PER_RUN)) {
    if (signal?.aborted) break;
    let ctx: Context;
    try {
      ctx = await authorize(r.userId, ws);
    } catch {
      // 已经不是成员：删掉他的这一行
      await repo(HomeToday).delete({ workspaceId: ws, userId: r.userId });
      continue;
    }
    if (ctx.role === "viewer") continue;
    const wantFull = r.fullAt === null || r.fullAt < full;
    const fullOk = wantFull && (await consumeDailyQuota(ws, "home_today_full", todayFullPerDay(), now, tz));
    try {
      await refreshUser(ctx, { now, full: fullOk, signal });
    } catch (e) {
      log.warn("[today] 检测失败", { workspaceId: ws, userId: r.userId, err: e });
      // 记下这次算过（避免同一个整点里反复重试同一个人）；下一个整点再试
      await repo(HomeToday).update({ workspaceId: ws, userId: r.userId }, { computedAt: now, partial: 1 });
    }
    done++;
  }
  return { done, more: due.length > TODAY_USERS_PER_RUN, active: rows.length };
}

registerJobKind(TODAY_JOB, {
  timeoutMs: 20 * MIN,
  async handler(ctx, _job, { now, signal }) {
    const r = await runWorkspace(ctx.workspaceId, now, signal);
    // 没有人在用就删掉任务（有人打开首页时再建）
    if (!r.active) return { nextRunAt: null };
    return { nextRunAt: r.more ? now + 30_000 : nextTick(ctx.workspaceId, now) };
  },
});

/**
 * 接上新平台后马上重算（P 流）：这个工作空间所有人的「今天」标成要全量、任务排到现在——刚接上 Ptengine 的人不用等到第二天 08:00
 * 才看到第一条联合发现。全量额度照旧（HOME_TODAY_FULL_PER_DAY）。
 */
export async function markTodayStale(workspaceId: string, now: number): Promise<void> {
  await repo(HomeToday).update({ workspaceId }, { fullAt: null });
  await ensureJob(workspaceId, TODAY_JOB, JOB_KEY, now);
}

/** 一份定义里用到的平台（来源绑定的数据包平台） */
const platformsOf = (def: OntologyDef | null): Set<string> => new Set((def?.types ?? []).flatMap((t) => (t.sources ?? []).map((x) => x.pack?.platform ?? "")).filter(Boolean));
/** 公共本体这次发布多了平台（例如默认本体补上了刚接的 Ptengine）；平时改口径、场景发布不算（代码复核 I5） */
export const gainedPlatform = (published: OntologyDef | null, next: OntologyDef, layer: string): boolean => {
  if (layer !== "core") return false;
  const before = platformsOf(published);
  return [...platformsOf(next)].some((p) => !before.has(p));
};
onPublished(async (input) => {
  if (!gainedPlatform(input.published, input.next, input.ontology.layer)) return;
  await markTodayStale(input.ctx.workspaceId, schedulerNow());
  // 发布事务提交后再叫醒一次定时任务（pg 下事务里排的任务提交前看不到，不然要等下一轮空闲轮询）
  setTimeout(() => kickScheduler(), 1000).unref?.();
});

// 成员离开：删掉他的这一行
registerMemberRemoved(async (ctx, userId) => {
  await repo(HomeToday).delete({ workspaceId: ctx.workspaceId, userId });
});

// ---------------------------------------------------------------- 接口

function requireUser(ctx: Context) {
  if (ctx.apiKeyId || !ctx.userId) fail(403, "这个接口只对登录用户开放");
}

/** 他现在看得到的本体（读的时候再滤一遍：权限变了、本体删了的不给） */
async function visibleOntologies(ctx: Context): Promise<{ all: Set<string>; published: number }> {
  const list = await listAssets({ ...ctx, trusted: false, system: false }, { kinds: ["ontology"], withData: false });
  return { all: new Set(list.map((a) => a.id)), published: list.filter((a) => Number((a.summary as { v?: unknown } | undefined)?.v) > 0).length };
}
const ontologyOf = (d: TodayData): string | null => ("ontologyId" in d && d.ontologyId ? d.ontologyId : null);

/** GET /home/today：只读缓存。第一次打开建行并把检测排到现在；很久没算（任务停过）也排到现在 */
export async function todayFor(ctx: Context, o: { now?: number } = {}): Promise<TodayResponse> {
  requireUser(ctx);
  const now = o.now ?? schedulerNow();
  if (ctx.role === "viewer") return { status: "ready", items: [], computedAt: null, partial: false, gaps: [], hasData: false };
  let row = await repo(HomeToday).findOneBy({ workspaceId: ctx.workspaceId, userId: ctx.userId });
  if (!row) {
    await repo(HomeToday)
      .createQueryBuilder()
      .insert()
      .values({ workspaceId: ctx.workspaceId, userId: ctx.userId, items: "[]", prefs: "{}", partial: 0, computedAt: null, fullAt: null, seenAt: now, createdAt: now })
      .orIgnore()
      .execute();
    row = await repo(HomeToday).findOneBy({ workspaceId: ctx.workspaceId, userId: ctx.userId });
  } else if (now - Number(row.seenAt) > SEEN_WRITE_MS) await repo(HomeToday).update({ workspaceId: ctx.workspaceId, userId: ctx.userId }, { seenAt: now });
  const stale = !row?.computedAt || now - Number(row.computedAt) > 2 * HOUR;
  if (stale) await ensureJob(ctx.workspaceId, TODAY_JOB, JOB_KEY, now);
  else await ensureJob(ctx.workspaceId, TODAY_JOB, JOB_KEY, nextTick(ctx.workspaceId, now));
  const vis = await visibleOntologies(ctx);
  // 界面配置（shared/ui-config.ts）：只看显示的板块，按板块顺序排（没改过时照旧按重要性）；一个板块都不显示时整块不出现
  const ui = await (await import("../ui-config/service.ts")).effectiveUiConfig(ctx);
  // 还没算过，或上次算是一天多以前（很久没打开首页、不在检测名单里）：旧结果不给，按「正在看」等这次的
  if (!row?.computedAt || now - Number(row.computedAt) > TODAY_STALE_MS) return { status: "pending", items: [], computedAt: null, partial: false, gaps: [], hasData: ui.today.sections.length > 0 && vis.published > 0, noData: vis.published === 0 };
  const { workspaceTimezone } = await import("../workspace-timezone.ts");
  const day = ymdInZone(now, await workspaceTimezone(ctx.workspaceId));
  const items = itemsOf(row).filter((x) => {
    const id = ontologyOf(x.data);
    return !id || vis.all.has(id);
  });
  const shown = items.filter((x) => ui.today.sections.includes(x.kind));
  // 角色（个人记忆里的 role，对话式上手里选的）：同等重要时先放这个角色关心的板块；最后照这个人的板块顺序排（ui_config）
  const role = await (await import("../onboarding/service.ts")).roleOf(ctx);
  const { ROLE_TODAY_KINDS } = await import("../../shared/onboarding.ts");
  // 昨天的数：本体还看得到的才给
  // 已经不是「昨天」的那一份（过了一天、当天的全量还没跑）不给，免得把前天写成昨天
  const { addDays } = await import("../../shared/ontology/time.ts");
  const pulse = pulseOf(row).filter((p) => vis.all.has(p.ontologyId) && p.day >= addDays(day, -1));
  return { status: "ready", items: todayBySections(pickToday(shown, prefsOf(row), day, undefined, role ? ROLE_TODAY_KINDS[role] : []), ui), computedAt: Number(row.computedAt), partial: !!row.partial, gaps: gapsOf(row), hasData: ui.today.sections.length > 0 && (vis.published > 0 || items.length > 0), noData: vis.published === 0 && items.length === 0, pulse };
}

async function updatePrefs(ctx: Context, fn: (p: TodayPrefs, day: string, items: TodayItem[]) => TodayPrefs): Promise<TodayPrefs> {
  requireUser(ctx);
  const now = schedulerNow();
  const { workspaceTimezone } = await import("../workspace-timezone.ts");
  const day = ymdInZone(now, await workspaceTimezone(ctx.workspaceId));
  const row = await repo(HomeToday).findOneBy({ workspaceId: ctx.workspaceId, userId: ctx.userId });
  const next = fn(prefsOf(row), day, itemsOf(row));
  if (row) await repo(HomeToday).update({ workspaceId: ctx.workspaceId, userId: ctx.userId }, { prefs: JSON.stringify(next) });
  else await repo(HomeToday).insert({ workspaceId: ctx.workspaceId, userId: ctx.userId, items: "[]", prefs: JSON.stringify(next), partial: 0, computedAt: null, fullAt: null, seenAt: now, createdAt: now });
  return next;
}

/** POST /home/today/seen { keys }：首页把这几条显示出来了（每类每天第一次显示时结算降频） */
export async function todayShown(ctx: Context, keys: unknown): Promise<{ ok: true }> {
  if (!Array.isArray(keys) || keys.length > 20 || !keys.every((k) => typeof k === "string" && k.length <= 400)) fail(400, "参数不对：keys 是最多 20 个字符串");
  await updatePrefs(ctx, (p, day, items) => todaySeen(p, items.filter((x) => (keys as string[]).includes(x.key)).map((x) => x.kind), day));
  return { ok: true };
}

/** POST /home/today/feedback { action, kind, key? }：open / dismiss / mute（撤回 = unmute） */
export async function todayFeedbackFor(ctx: Context, b: { action?: unknown; kind?: unknown; key?: unknown }): Promise<TodayPrefsView> {
  const actions: TodayFeedback[] = ["open", "dismiss", "mute", "unmute", "reset"];
  if (!actions.includes(b.action as TodayFeedback) || !isTodayKind(b.kind) || (b.key !== undefined && (typeof b.key !== "string" || b.key.length > 400))) fail(400, "参数不对：action 是 open / dismiss / mute / unmute / reset，kind 是「今天」的一类");
  return todayPrefsView(await updatePrefs(ctx, (p, day) => todayFeedback(p, b.action as TodayFeedback, b.kind as TodayKind, { day, ...(typeof b.key === "string" ? { key: b.key } : {}) })));
}

/** GET /home/today/prefs：每一类关没关、多久出现一次（「个性化」里的「首页「今天」」） */
export async function todayPrefsFor(ctx: Context): Promise<TodayPrefsView> {
  requireUser(ctx);
  return todayPrefsView(prefsOf(await repo(HomeToday).findOneBy({ workspaceId: ctx.workspaceId, userId: ctx.userId })));
}

/** 测试与运维：某个工作空间里最近打开过首页的人数 */
export async function activeTodayUsers(ws: string, now = schedulerNow()): Promise<number> {
  return repo(HomeToday).countBy({ workspaceId: ws, seenAt: MoreThanOrEqual(now - TODAY_ACTIVE_MS) });
}

/** 保留期：90 天没打开首页的行删掉（偏好跟着没了：回来时从头开始） */
export async function pruneToday(now = Date.now()): Promise<number> {
  return Number((await repo(HomeToday).delete({ seenAt: LessThan(now - 90 * DAY) })).affected ?? 0);
}
