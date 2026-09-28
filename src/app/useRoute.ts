import { useEffect, useState } from "react";
import { fromLegacy, parseHash, toHash, type Route } from "./routes";

/** 读取当前路由；如果地址不是规范形式（旧链接、多余的斜杠等），用 replaceState 就地改写，不留下历史记录。 */
function readRoute(): Route {
  const route = parseHash(location.hash);
  const canonical = toHash(route);
  if (location.hash !== canonical) history.replaceState(null, "", canonical);
  return route;
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(readRoute);
  useEffect(() => {
    const onChange = () => setRoute(readRoute());
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}

export function go(route: Route) {
  const hash = toHash(route);
  if (location.hash === hash) return;
  location.hash = hash;
}

/** 给旧页面的 navigate(view, id) 用的适配器（M1–M3 页面迁移完成后删除）。 */
export function legacyNavigate(view: string, id = "") {
  go(fromLegacy(view, id));
}
