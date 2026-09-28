/**
 * 首页 → 会话页之间传递"待发送的第一条输入"。首页先建会话、放进 outbox、再跳转；
 * 会话页加载后取出并发送——第一次运行失败时，错误与重试都在会话页原地显示（spec §6）。
 * 只在内存里，刷新页面即丢失（此时会话已存在，用户在会话页重新输入即可）。
 */
const box = new Map<string, string>();
export const setOutbox = (sessionId: string, input: string) => void box.set(sessionId, input);
export function takeOutbox(sessionId: string): string | null {
  const v = box.get(sessionId) ?? null;
  box.delete(sessionId);
  return v;
}
