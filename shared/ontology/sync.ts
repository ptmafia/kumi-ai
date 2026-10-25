/**
 * S 按需同步（docs/superpowers/specs/2026-10-25-s-design.md）：前后端共用的状态形状与纯函数。
 * 游标（onto_sync_states.cursor 的 JSON）怎么推进、下一段取哪几天、还要多久，都在这里算；服务端（server/ontology/sync.ts）只管取数与落库。
 *
 * 节奏（设计 §2）：
 * - 回填：从今天往前，一段 chunkDays 天，取到 windowFrom（默认 13 个月前，最多 25 个月）为止；
 * - 事件类：每小时重取最近 3 天（recent），每天重取最近 35 天（full：退款、取消、平台回补）；
 * - 有时间属性的实体（客户）：每小时重取最近 3 天，每天把整个窗口按段重走一遍（客户的累计订单数会变）；
 * - 没有时间属性的实体（广告活动）：每天整体取一次（snapshot）。
 */
import type { Params } from "../i18n/index.ts";
import { addDays, rangeDays, type DateRange } from "./time.ts";
import { dateInZone } from "./expr.ts";

export const SYNC_DEFAULT_MONTHS = 13;
export const SYNC_MAX_MONTHS = 25;
export const SYNC_RECENT_DAYS = 3;
export const SYNC_FULL_DAYS = 35;
export const SYNC_RECENT_MS = 3_600_000;
export const SYNC_FULL_MS = 86_400_000;
export const SYNC_CHUNK_DEFAULT = 7;
export const SYNC_CHUNK_MAX = 31;
/** 期间超过这么多天、类型已同步覆盖：能实时算的指标也读同步数据（快、全） */
export const LONG_PERIOD_DAYS = 31;

export type SyncStatus = "backfilling" | "ready" | "paused" | "error";
export type SyncKind = "event" | "entity" | "snapshot";
export type SyncPhase = "backfill" | "recent" | "full";

export type SyncCursor = {
  kind: SyncKind;
  timezone: string;
  windowFrom: string;
  /** 回填到哪天了（含）；还没开始是 null */
  coveredFrom: string | null;
  /** 最近一次取到哪天（含） */
  coveredTo: string | null;
  chunkDays: number;
  /** 回填已取的天数与用时（算预计完成时间） */
  doneDays: number;
  backfillMs: number;
  recentAt: number | null;
  fullAt: number | null;
  /** 实体的每日整体重取正在走到哪天（往前走；null = 没在重取） */
  refreshFrom: string | null;
  /** 最近一次成功写入的时刻（结果里的「数据截至」） */
  asOf: number | null;
  /**
   * 回填完要接着回答的原问题（可以有几个：不同的人、不同的对话各确认过一次）。group：同一次确认的几个类型共用，都好了才接着回答一次；
   * userId：问的人（以他的身份接着回答、通知他）；waitingUntil：确认后对话那一步还在等回填的截止时刻（这之前回填完由那一步自己答，不另外接着回答）
   */
  questions?: SyncQuestion[];
  /** 谁暂停的（暂停时） */
  pausedBy?: string;
  requestedBy: string;
  /** 类型的显示名（通知里写；开始同步时记下） */
  title?: string;
  /** 那一天数据太多取不全（拆到单日仍被截断）的日子 */
  partialDays?: string[];
  pausedReason?: "user" | "quota" | "error";
};

export type SyncQuestion = { sessionId: string; text: string; group: string; userId: string; sent?: boolean; waitingUntil?: number };

export type SyncErrorView = { code: string; message: string; params?: Params; next?: { kind: string; [k: string]: unknown } };

export type SyncView = {
  type: string;
  title: string;
  platforms: string[];
  kind: SyncKind;
  status: SyncStatus;
  windowFrom: string;
  coveredFrom: string | null;
  coveredTo: string | null;
  rows: number;
  asOf: number | null;
  nextAt: number | null;
  etaSeconds: number | null;
  progress: { done: number; total: number };
  pausedReason?: "user" | "quota" | "error";
  /** 还在等回填完接着回答的问题（组，= 对话里 sync_data 那一步的调用编号） */
  pending?: string[];
  /** 已同步、点了「立即更新」（或到了更新时间）这次还没跑完 */
  updating?: true;
  /** 谁、什么时候暂停的（用户暂停时） */
  paused?: { by: string; at: number };
  error?: SyncErrorView;
  /** 用谁的连接取数；me = 看的人就是他 */
  syncUser?: { id: string; name: string; me?: boolean };
};

/** ymd 往前 n 个月的同一天（没有这一天时取那个月最后一天） */
export function monthsAgo(ymd: string, n: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const total = y * 12 + (m - 1) - n;
  const yy = Math.floor(total / 12);
  const mm = (total % 12) + 1;
  const last = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
  return `${yy}-${String(mm).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

/** 回填起点：给了 since 用它（不早于 25 个月前、不晚于今天），否则 13 个月前 */
export function windowFromOf(today: string, since?: string | null): string {
  const floor = monthsAgo(today, SYNC_MAX_MONTHS);
  if (!since || !/^\d{4}-\d{2}-\d{2}$/.test(since)) return monthsAgo(today, SYNC_DEFAULT_MONTHS);
  return since < floor ? floor : since > today ? today : since;
}

export function newCursor(o: { kind: SyncKind; timezone: string; today: string; since?: string | null; requestedBy: string; question?: SyncQuestion | null; title?: string }): SyncCursor {
  return {
    ...(o.title ? { title: o.title } : {}),
    kind: o.kind,
    timezone: o.timezone,
    windowFrom: windowFromOf(o.today, o.since),
    coveredFrom: null,
    coveredTo: null,
    chunkDays: SYNC_CHUNK_DEFAULT,
    doneDays: 0,
    backfillMs: 0,
    recentAt: null,
    fullAt: null,
    refreshFrom: null,
    asOf: null,
    questions: o.question ? [o.question] : [],
    requestedBy: o.requestedBy,
  };
}

/** 回填做完了没有 */
export const backfilled = (c: SyncCursor): boolean => (c.kind === "snapshot" ? c.fullAt !== null : c.coveredFrom !== null && c.coveredFrom <= c.windowFrom);

const maxYmd = (a: string, b: string) => (a > b ? a : b);

/** 每天整体重对的下界：事件只重对最近 35 天，有时间属性的实体重走整个窗口 */
const refreshLower = (c: SyncCursor, today: string) => (c.kind === "event" ? maxYmd(c.windowFrom, addDays(today, -(SYNC_FULL_DAYS - 1))) : c.windowFrom);

/** 下一段做什么；现在什么都不用做返回 null（到 nextDueAt 再来） */
export function planSlice(c: SyncCursor, today: string, now: number): { phase: SyncPhase; range: DateRange | null } | null {
  if (c.kind === "snapshot") return c.fullAt === null || now - c.fullAt >= SYNC_FULL_MS ? { phase: "full", range: null } : null;
  if (!backfilled(c)) {
    const to = c.coveredFrom === null ? today : addDays(c.coveredFrom, -1);
    return { phase: "backfill", range: { from: maxYmd(c.windowFrom, addDays(to, -(c.chunkDays - 1))), to } };
  }
  const lower = refreshLower(c, today);
  // 每天的整体重对按段长分段、从今天往前走（refreshFrom 是走到的位置），和回填一样能缩小段长，不会一段取不完就原地打转
  if (c.refreshFrom !== null && c.refreshFrom > lower) {
    const to = addDays(c.refreshFrom, -1);
    return { phase: "full", range: { from: maxYmd(lower, addDays(to, -(c.chunkDays - 1))), to } };
  }
  if (c.fullAt === null || now - c.fullAt >= SYNC_FULL_MS) return { phase: "full", range: { from: maxYmd(lower, addDays(today, -(c.chunkDays - 1))), to: today } };
  if (c.recentAt === null || now - c.recentAt >= SYNC_RECENT_MS) return { phase: "recent", range: { from: maxYmd(c.windowFrom, addDays(today, -(SYNC_RECENT_DAYS - 1))), to: today } };
  return null;
}

/** 回填完以后下一次要做事的时刻（整体重对走到一半时马上接着走） */
export function nextDueAt(c: SyncCursor, now: number): number {
  if (c.kind === "snapshot") return (c.fullAt ?? now) + SYNC_FULL_MS;
  if (c.refreshFrom !== null && c.refreshFrom > refreshLower(c, dateInZone(now, c.timezone))) return now;
  return Math.min((c.recentAt ?? now) + SYNC_RECENT_MS, (c.fullAt ?? now) + SYNC_FULL_MS);
}

/**
 * 一段取完、写好以后推进游标（取数失败不调这个）。ms = 这一段用时；today：重取最近几天时把 coveredTo 推到今天。
 * truncated：这一段被截断——回填和整体重对多于 1 天时缩小段长、不推进（下次重取同一段的后半）；只有 1 天时照样推进并记下这一天不全；
 * 每小时的最近几天被截断时照样算做过（下一小时再来），不原地重试。
 */
export function advance(c: SyncCursor, slice: { phase: SyncPhase; range: DateRange | null }, o: { now: number; ms: number; today: string; truncated?: boolean }): SyncCursor {
  const n: SyncCursor = { ...c, asOf: o.now };
  const r = slice.range;
  if (o.truncated && r && rangeDays(r) > 1 && slice.phase !== "recent") {
    n.chunkDays = Math.max(1, Math.floor(rangeDays(r) / 2));
    n.asOf = c.asOf;
    // 白取的这一段也是回填花掉的时间（预计完成时间按实际速度算）
    if (slice.phase === "backfill") n.backfillMs = c.backfillMs + o.ms;
    return n;
  }
  if (o.truncated && r) n.partialDays = [...new Set([...(c.partialDays ?? []), r.from])].sort().slice(-60);
  if (slice.phase === "backfill" && r) {
    n.coveredFrom = r.from;
    n.coveredTo = c.coveredTo ?? r.to;
    n.doneDays = c.doneDays + rangeDays(r);
    n.backfillMs = c.backfillMs + o.ms;
    // 一段很快（< 10 秒）且没被截断：下一段放大一倍，回填更快
    if (!o.truncated && o.ms < 10_000) n.chunkDays = Math.min(SYNC_CHUNK_MAX, c.chunkDays * 2);
    if (backfilled(n)) {
      n.recentAt = o.now;
      n.fullAt = o.now;
    }
    return n;
  }
  if (slice.phase === "recent") {
    n.recentAt = o.now;
    n.coveredTo = o.today;
    return n;
  }
  // full
  if (c.kind === "snapshot") {
    n.fullAt = o.now;
    return n;
  }
  const first = c.refreshFrom === null;
  if (first) n.coveredTo = o.today;
  n.refreshFrom = r && r.from > refreshLower(c, o.today) ? r.from : null;
  if (n.refreshFrom === null) {
    n.fullAt = o.now;
    n.recentAt = o.now;
  } else if (first) n.recentAt = o.now;
  if (!o.truncated && o.ms < 10_000) n.chunkDays = Math.min(SYNC_CHUNK_MAX, c.chunkDays * 2);
  return n;
}

/** 回填进度：已回填几天 / 共几天 */
export function progressOf(c: SyncCursor, today: string): { done: number; total: number } {
  if (c.kind === "snapshot") return { done: c.fullAt === null ? 0 : 1, total: 1 };
  const total = rangeDays({ from: c.windowFrom, to: c.coveredTo ?? today });
  const done = c.coveredFrom === null ? 0 : rangeDays({ from: c.coveredFrom, to: c.coveredTo ?? today });
  return { done: Math.min(done, total), total };
}

/** 回填还要多久（秒）：按已回填的速度推算；还没取过一段、或已经回填完返回 null */
export function etaSeconds(c: SyncCursor, today: string): number | null {
  if (backfilled(c) || !c.doneDays || !c.backfillMs) return null;
  const p = progressOf(c, today);
  const left = p.total - p.done;
  if (left <= 0) return null;
  return Math.max(5, Math.round((left * c.backfillMs) / c.doneDays / 1000));
}
