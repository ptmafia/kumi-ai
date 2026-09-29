import { useEffect, useState } from "react";
import { isLeaveBlocked, requestLeave } from "./leaveGuard";
import { fromLegacy, parseHash, toHash, type Route } from "./routes";

/** 读取当前路由；如果地址不是规范形式（旧链接、多余的斜杠等），用 replaceState 就地改写，不留下历史记录。 */
function readRoute(): Route {
  const route = parseHash(location.hash);
  const canonical = toHash(route);
  if (location.hash !== canonical) history.replaceState(null, "", canonical);
  return route;
}

export type HashGuardDeps = {
  /** 读当前 hash。 */
  read: () => string;
  /** 取消：把地址改回原来的，不能触发 hashchange（history.replaceState，m2-facts §8.2 实测）。 */
  cancel: (hash: string) => void;
  /** 确认离开：换到目标地址，不留历史记录（location.replace；修复 F1——用 location.hash 赋值会多推一条历史，
   * 用户确认离开后再按后退会退回刚离开的那一页，而不是继续往前面走）。 */
  replace: (hash: string) => void;
  isBlocked: () => boolean;
  request: (leave: () => void) => boolean;
  /** 放行：把当前 hash 同步成路由状态（React 的 setRoute(readRoute())）。 */
  onRoute: () => void;
};

/**
 * hashchange 拦截的纯逻辑（spec §9.4），抽成工厂方便脱离 window/history 做行为测试（修复 F3）：
 * - bypass：replaceRoute() 换页前会设置，命中的这一次 hashchange 直接放行、不经过 isBlocked（修复 F2——
 *   之前靠页面手动清 blockingRef 绕过拦截，页面一旦在这之间重渲染，blockingRef 又会被算回 true，拦截就回来了）；
 * - 没拦下：正常放行，记下新的 shown；
 * - 拦下：先用 cancel 把地址改回原来显示的那个，再交给页面确认；确认后用 replace 跳到目标地址；
 * - dispose 之后到达的 hashchange 一律放行，不再摸 isBlocked / bypass（配合 useRoute 卸载时的兜底）。
 */
export function createHashGuard({ read, cancel, replace, isBlocked, request, onRoute }: HashGuardDeps) {
  let shown = read();
  let bypass: string | null = null;
  let disposed = false;
  return {
    /** replaceRoute() 用：紧接着的下一次 hashchange 如果变成这个值，直接放行。 */
    setBypass(hash: string) {
      bypass = hash;
    },
    onChange() {
      const hash = read();
      // bypass 只管紧接着的那一次：不论命中与否都作废，免得没被消费的 bypass 残留下来，
      // 放行以后某次恰好落在同一个 hash 上的真实离开（复审 F2 残留）
      const pass = bypass;
      bypass = null;
      if (disposed) {
        onRoute();
        shown = hash;
        return;
      }
      if (pass !== null && hash === pass) {
        onRoute();
        shown = hash;
        return;
      }
      if (hash === shown) return;
      if (isBlocked()) {
        cancel(shown);
        request(() => replace(hash));
        return;
      }
      onRoute();
      shown = hash;
    },
    dispose() {
      disposed = true;
    },
  };
}

/** useRoute() 的 effect 里创建；replaceRoute() 通过它设置 bypass。整个 App 只挂载一次 useRoute()，效果上是单例。 */
let activeGuard: ReturnType<typeof createHashGuard> | null = null;

/**
 * 当前路由。所有跳转最后都表现为 hashchange（go()、链接、浏览器前进后退、手动改地址、replaceRoute()），
 * 这里是离开拦截的总入口，拦截逻辑见 createHashGuard。
 */
export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(readRoute);
  useEffect(() => {
    const guard = createHashGuard({
      read: () => location.hash,
      cancel: (hash) => history.replaceState(null, "", hash),
      replace: (hash) => location.replace(hash),
      isBlocked: isLeaveBlocked,
      request: requestLeave,
      onRoute: () => setRoute(readRoute()),
    });
    activeGuard = guard;
    window.addEventListener("hashchange", guard.onChange);
    return () => {
      window.removeEventListener("hashchange", guard.onChange);
      guard.dispose();
      if (activeGuard === guard) activeGuard = null;
    };
  }, []);
  return route;
}

export function go(route: Route) {
  const hash = toHash(route);
  if (location.hash === hash) return;
  requestLeave(() => {
    location.hash = hash;
  });
}

/**
 * 就地换成另一个路由，不留历史记录（新建 Agent 保存后，#/agents/new 换成 #/agents/<id>；
 * 工作空间切换/新建确认之后回首页，见 WorkspaceMenu.tsx 修复 F5）。
 * 只改 hash 的 location.replace 会触发 hashchange（m2-facts §8.2 实测），所以要先在 hash 守卫上登记
 * bypass，命中的这一次才不会被当成新的未确认跳转再问一遍（修复 F2）。
 */
export function replaceRoute(route: Route) {
  const hash = toHash(route);
  // 目标就是当前地址：location.replace 不会派发 hashchange，也就不需要（不能）登记 bypass
  if (location.hash === hash) return;
  activeGuard?.setBypass(hash);
  location.replace(hash);
}

/** 给旧页面的 navigate(view, id) 用的适配器（M1–M3 页面迁移完成后删除）。 */
export function legacyNavigate(view: string, id = "") {
  go(fromLegacy(view, id));
}
