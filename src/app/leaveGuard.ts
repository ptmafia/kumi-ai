/**
 * 离开页面前的拦截（spec §9.4）。同一时间只有一个页面注册（Agent 编辑器）。
 * - 路由跳转：go() 与 hashchange（链接、浏览器前进后退、手动改地址）都经过 requestLeave（useRoute.ts）；
 * - 切换 / 新建工作空间、退出登录：调用方用 requestLeave 包住真正的动作；
 * - 关闭或刷新标签页：页面自己挂 beforeunload，这里不管。
 * 页面在 ask 里弹确认框；用户确认后，页面先放弃更改（让 isBlocking() 变成 false），再调用 leave()。
 */
export type LeaveGuard = { isBlocking: () => boolean; ask: (leave: () => void) => void };

export function createLeaveGuards() {
  let current: LeaveGuard | null = null;
  return {
    set(g: LeaveGuard): () => void {
      current = g;
      return () => {
        if (current === g) current = null;
      };
    },
    isBlocked: (): boolean => !!current && current.isBlocking(),
    /** 没被拦就立刻 leave() 并返回 true；被拦下返回 false，由页面确认后再调用 leave()。 */
    request(leave: () => void): boolean {
      if (current && current.isBlocking()) {
        current.ask(leave);
        return false;
      }
      leave();
      return true;
    },
  };
}

const guards = createLeaveGuards();
export const setLeaveGuard = guards.set;
export const isLeaveBlocked = guards.isBlocked;
export const requestLeave = guards.request;
