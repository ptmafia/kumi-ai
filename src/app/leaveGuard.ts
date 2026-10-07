/**
 * 离开页面前的拦截（spec §9.4）。只有一个注册位置，后注册的覆盖先注册的（裁定 M3-24）：Agent 编辑器挂载期间常驻注册
 * （useLeaveConfirm）；连接页、设置页、资产详情里的 useDiscardGuard 只在有未保存的内容时注册，关掉就注销。两者不会同时出现在一个页面上。
 * - 路由跳转：go() 与 hashchange（链接、浏览器前进后退、手动改地址）都经过 requestLeave（useRoute.ts）；
 * - 切换 / 新建工作空间、退出登录：调用方用 requestLeave 包住真正的动作，并把动作的 Promise 交回来；
 * - 关闭或刷新标签页：页面自己挂 beforeunload，这里不管。
 * 页面在 ask 里弹确认框；用户确认后，页面用 createLeavePass 放行这一次离开，不先丢草稿（终审 Minor 4）：
 * 离开的动作可能失败（切换工作空间、退出登录的请求出错），用户会留在原页，草稿要还在；页面卸载时草稿自然就没了。
 */
/** 被拦下的那次离开。返回 Promise 的（切换工作空间、退出登录），页面据此知道它什么时候结束 */
export type Leave = () => unknown;
export type LeaveGuard = { isBlocking: () => boolean; ask: (leave: Leave) => void };

/**
 * onOverride：覆盖一个还没注销的守卫时调用（终审建议 4）。单例只在开发构建里传 console.warn——以后有人把带 useDiscardGuard 的
 * 组件放进 Agent 编辑器，开发时就能看到；生产构建和 node 测试里不传。
 */
export function createLeaveGuards(onOverride?: (message: string) => void) {
  let current: LeaveGuard | null = null;
  return {
    set(g: LeaveGuard): () => void {
      // i18n-ignore：开发构建里的 console 警告，不是界面文案
      if (current && current !== g) onOverride?.("leaveGuard：上一个离开拦截还没注销就又注册了一个，前一个会失效（裁定 M3-24：同一时间只能有一个注册位置）");
      current = g;
      return () => {
        if (current === g) current = null;
      };
    },
    isBlocked: (): boolean => !!current && current.isBlocking(),
    /** 没被拦就立刻 leave() 并返回 true；被拦下返回 false，由页面确认后再调用 leave()。 */
    request(leave: Leave): boolean {
      if (current && current.isBlocking()) {
        current.ask(leave);
        return false;
      }
      void leave();
      return true;
    },
  };
}

/**
 * 确认离开后的一次性放行（终审 Minor 4）。页面的 isBlocking 先问 consume()：
 * - 路由跳转的 leave() 只是改地址，紧接着那次 hashchange 的检查会 consume 掉放行；
 * - leave() 返回 Promise（切换工作空间、退出登录）时，它结束就作废——成功时页面已经卸载，失败时用户留在原页、
 *   草稿还在，下一次离开照样要确认。
 */
export function createLeavePass() {
  let armed = false;
  return {
    leave(leave: Leave) {
      armed = true;
      let r: unknown;
      try {
        r = leave();
      } catch (e) {
        // 同步抛错：这次离开没发生，放行不能留给下一次（复审遗留）
        armed = false;
        throw e;
      }
      if (r instanceof Promise) void r.finally(() => (armed = false)).catch(() => {});
    },
    consume(): boolean {
      const was = armed;
      armed = false;
      return was;
    },
  };
}

// import.meta.env 由 Vite 注入；node 测试里是 undefined，用 ?. 读，不能报错
const guards = createLeaveGuards(import.meta.env?.DEV ? (m) => console.warn(m) : undefined);
export const setLeaveGuard = guards.set;
export const isLeaveBlocked = guards.isBlocked;
export const requestLeave = guards.request;
