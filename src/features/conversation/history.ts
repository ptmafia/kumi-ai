// 长会话分段（规模化审查 S-11）：首屏只取最近 HISTORY_TURNS 轮，往上滚到顶再取更早的；服务端见 server/engine/session-read.ts historyWindow。
// 这个文件要在 node 测试里加载，不能 import @/api。

/** 一次取几轮（一条用户提问算一轮）；一轮里工具调用多时按消息条数也停（在一轮的开头停） */
export const HISTORY_TURNS = 100;
export const HISTORY_MESSAGES = 200;

/**
 * 会话详情的请求：first = 当前窗口第一条消息的 id（还没加载过时 null）。
 * - 首次：最近 HISTORY_TURNS 轮（消息够 HISTORY_MESSAGES 条也停）；
 * - 之后重拉（运行结束、断线、发送后同步）：从窗口第一条起到最后——已经加载的更早部分不会丢；
 * - older：窗口第一条之前的一段（往上滚）。
 */
export function detailPath(sessionId: string, first: string | null, mode: "window" | "older" = "window"): string {
  const p = new URLSearchParams({ turns: String(HISTORY_TURNS), limit: String(HISTORY_MESSAGES) });
  if (first) p.set(mode === "older" ? "before" : "from", first);
  return `/sessions/${sessionId}?${p.toString().replace(/\+/g, "%20")}`;
}

/** 在上方拼进更早的消息后，scrollTop 要加上内容增高的部分，看到的那一屏才不动 */
export const keepScrollAfterPrepend = (before: { top: number; height: number }, newHeight: number): number => before.top + (newHeight - before.height);
