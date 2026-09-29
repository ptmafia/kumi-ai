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

/**
 * 当前路由。所有跳转最后都表现为 hashchange（go()、链接、浏览器前进后退、手动改地址），这里是离开拦截的总入口：
 * 页面有未保存的更改时，先把地址栏改回当前页（replaceState 不会再触发 hashchange，m2-facts §8.2 实测），
 * 再交给页面确认；页面放弃更改后再真正跳过去（spec §9.4）。
 */
export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(readRoute);
  useEffect(() => {
    let shown = location.hash;
    const onChange = () => {
      if (location.hash === shown) return;
      if (isLeaveBlocked()) {
        const target = location.hash;
        history.replaceState(null, "", shown);
        requestLeave(() => {
          location.hash = target;
        });
        return;
      }
      setRoute(readRoute());
      shown = location.hash;
    };
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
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
 * 就地换成另一个路由，不留历史记录（新建 Agent 保存后，#/agents/new 换成 #/agents/<id>）。
 * 只改 hash 的 location.replace 会触发 hashchange（m2-facts §8.2 实测）。不经过离开拦截：只在刚保存成功后调用。
 */
export function replaceRoute(route: Route) {
  location.replace(toHash(route));
}

/** 给旧页面的 navigate(view, id) 用的适配器（M1–M3 页面迁移完成后删除）。 */
export function legacyNavigate(view: string, id = "") {
  go(fromLegacy(view, id));
}
