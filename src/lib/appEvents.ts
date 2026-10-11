/**
 * 应用级的小事件总线（不依赖 React）：请求层发现的情况要让外壳知道，但外壳不能被请求层 import。
 * - unauthorized：某个接口返回 401（登录过期）→ App 弹出重新登录对话框，不卸载当前页面；
 * - reauthenticated：重新登录成功 → 页面各自重试（例如会话页重新连接运行事件）；
 * - newVersion：服务端已经是新版本（x-app-version 与本页面的构建不同）→ 提示刷新；
 * - billingRequired：写操作被计费 402 拦下（错误对象）→ 外壳的升级对话框兜底（调用方没交给 useUpgradePrompt 时，计费 B7）。
 */
type AppEvents = { unauthorized: void; reauthenticated: void; newVersion: string; billingRequired: unknown };
type Listener<K extends keyof AppEvents> = (payload: AppEvents[K]) => void;

const listeners = new Map<keyof AppEvents, Set<(payload: unknown) => void>>();

/** 订阅；返回取消订阅函数（可以直接当 useEffect 的清理函数） */
export function onAppEvent<K extends keyof AppEvents>(type: K, fn: Listener<K>): () => void {
  let set = listeners.get(type);
  if (!set) listeners.set(type, (set = new Set()));
  const f = fn as (payload: unknown) => void;
  set.add(f);
  return () => void set.delete(f);
}

export function emitAppEvent<K extends keyof AppEvents>(type: K, ...payload: AppEvents[K] extends void ? [] : [AppEvents[K]]): void {
  for (const fn of [...(listeners.get(type) ?? [])]) {
    try {
      fn(payload[0]);
    } catch (e) {
      console.error(e);
    }
  }
}
