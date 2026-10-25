// 长时间取数的分步进度（只给界面，不进模型上下文）：运行事件 tool_progress 的形状与校验。
// 服务端 server/ontology/live-progress.ts 产出（实时取数 live.ts 在分段取完、限流等待、拆小再取、按商品读库存时通知），
// 前端 src/features/conversation/toolProgress.ts 拼成人话（三语），工作卡片上这一步的说明实时更新。
// 只放用户看得懂的东西：平台名、已取几段、等几秒、第几次拆小、几件商品。不放参数、日期范围、报错原文。

/** 运行事件名：{ callId, items } */
export const TOOL_PROGRESS_EVENT = "tool_progress";

/**
 * 一个平台当前在做什么：
 * fetch 正在取数（done / total：已取几段 / 共几段，只有一段时不写段数）· wait 平台限流，等 seconds 秒后继续 ·
 * split 数据量大，拆小了再取（第 attempt 次）· read 按商品直接读库存（count 件商品）
 */
export type LiveProgressItem =
  | { platform: string; kind: "fetch"; done: number; total: number }
  | { platform: string; kind: "wait"; seconds: number }
  | { platform: string; kind: "split"; attempt: number }
  | { platform: string; kind: "read"; count: number }
  /** 同步到 Kumi 的回填（S 按需同步）：platform 是类型的显示名（订单），done / total 天，seconds 预计还要多久 */
  | { platform: string; kind: "sync"; done: number; total: number; seconds?: number };

export type ToolProgress = { callId: string; items: LiveProgressItem[] };

/** 最多几个平台（并行取数的来源）；平台名最长多少字 */
const MAX_ITEMS = 4;
const MAX_NAME = 40;

const count = (v: unknown, max = 100_000): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.min(max, Math.floor(v)) : null);

/** 事件数据 → 进度（字段不对的条目丢掉；一条都不剩时 null）。前端 reducer 与测试共用 */
export function parseToolProgress(d: unknown): ToolProgress | null {
  if (!d || typeof d !== "object") return null;
  const { callId, items } = d as { callId?: unknown; items?: unknown };
  if (typeof callId !== "string" || !callId || !Array.isArray(items)) return null;
  const out: LiveProgressItem[] = [];
  for (const x of items.slice(0, MAX_ITEMS * 4)) {
    if (out.length >= MAX_ITEMS) break;
    if (!x || typeof x !== "object") continue;
    const it = x as Record<string, unknown>;
    const platform = typeof it.platform === "string" ? it.platform.trim().slice(0, MAX_NAME) : "";
    if (!platform) continue;
    if (it.kind === "fetch") {
      const done = count(it.done);
      const total = count(it.total);
      if (done !== null && total !== null) out.push({ platform, kind: "fetch", done: Math.min(done, total), total });
    } else if (it.kind === "wait") {
      const seconds = count(it.seconds, 3600);
      if (seconds !== null) out.push({ platform, kind: "wait", seconds: Math.max(1, seconds) });
    } else if (it.kind === "split") {
      const attempt = count(it.attempt, 1000);
      if (attempt) out.push({ platform, kind: "split", attempt });
    } else if (it.kind === "sync") {
      const done = count(it.done);
      const total = count(it.total);
      const seconds = count(it.seconds, 30 * 86_400);
      if (done !== null && total !== null) out.push({ platform, kind: "sync", done: Math.min(done, total), total, ...(seconds ? { seconds } : {}) });
    } else if (it.kind === "read") {
      const n = count(it.count, 1000);
      if (n) out.push({ platform, kind: "read", count: n });
    }
  }
  return out.length ? { callId, items: out } : null;
}
