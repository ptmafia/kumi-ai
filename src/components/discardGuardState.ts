import type { Leave } from "@/app/leaveGuard";

/** 被拦下的这一次离开：路由跳转要走 leaveGuard 的一次性放行；抽屉自己的关闭直接就是 onDiscard。 */
export type Pending = { kind: "route"; leave: Leave } | { kind: "close" };

/**
 * `useDiscardGuard.requestClose()` 的判断（抽屉自己的关闭：✕、Esc、点遮罩、「取消」）：
 * active 时要先弹确认框，不 active 时没有内容可丢，直接完成关闭。
 */
export function requestCloseAction(active: boolean): Pending | "discard-now" {
  return active ? { kind: "close" } : "discard-now";
}

/**
 * useDiscardGuard 注册给 leaveGuard 的 isBlocking（终审 I2 抽成纯函数，测试直接 import 这一个，不再手写替身）：
 * 先问一次性放行 `pass.consume()`——确认离开后紧接着的那一次检查放行，而且不论拦不拦都要把放行用掉，
 * 免得它留给下一次真正该拦的离开；再看 active（有未保存的内容，且没有 release）。
 */
export function leaveBlocked(pass: { consume(): boolean }, active: boolean): boolean {
  return !pass.consume() && active;
}

/**
 * 用户在确认框里点了确认之后要做的事（修复第 1 轮 F2）：
 * - `route`：这次离开是路由跳转拦下来的，用一次性放行 `pass.leave` 把它放行，不调用 `onDiscard`——
 *   路由跳转会让页面卸载，草稿自然就没了；
 * - `close`：这次是抽屉自己的关闭，调用 `onDiscard()`，这就是关闭动作本身，不碰 `pass`/`leaveGuard`。
 */
export function resolveConfirm(pending: Pending, { pass, onDiscard }: { pass: { leave(leave: Leave): void }; onDiscard: () => void }): void {
  if (pending.kind === "route") pass.leave(pending.leave);
  else onDiscard();
}
