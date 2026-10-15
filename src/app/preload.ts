/**
 * 预先下载并执行会话页的分块（界面扫描 M14：首页发送后约 345ms 用户消息才上屏，大头是第一次打开会话页时下载、执行这个分块）。
 * 首页空闲时调用：之后发第一条消息，跳到会话页时分块已经在内存里，消息几十毫秒内上屏。RouteView 的 lazy 用的是同一个 import，模块只执行一次。
 */
let started = false;
export function preloadConversationPage(): void {
  if (started) return;
  started = true;
  void import("@/features/conversation/ConversationPage").catch(() => {
    started = false; // 下载失败（离线、发布了新版本）：真正打开时由 RouteView 处理
  });
}

/** 浏览器空闲时再做（不和首页首屏抢）；没有 requestIdleCallback 的浏览器延后 1 秒 */
export function whenIdle(fn: () => void): () => void {
  const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void };
  if (w.requestIdleCallback) {
    const id = w.requestIdleCallback(fn, { timeout: 2000 });
    return () => w.cancelIdleCallback?.(id);
  }
  const id = window.setTimeout(fn, 1000);
  return () => window.clearTimeout(id);
}
