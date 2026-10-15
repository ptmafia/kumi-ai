/**
 * 发布后等多久再加载新版本。依据：走查 P2-4 发布后约 10 秒加载的那次拿到旧页面、约 25 秒的两次都是新的；
 * 下线（墓碑版本）实测 1–2 分钟才在全部路径上生效（server/engine/cloudflare-publish.ts unpublishScript）。
 */
export const APP_SETTLE_MS = 30_000;

/**
 * 应用页跟上新版本（3008 2026-10-14 21:01，Ontology Atlas 会话）：应用页只在打开时取一次详情，
 * 在会话里发布了新版本后，已经开着的应用页仍是上一版。应用页回到前台（窗口获得焦点 / 页面重新可见）时重新取一次详情，
 * 版本变新就通知（AppPage 换上新详情，AppFrame 的 key 带版本号，会重新加载）。
 *
 * 稳定性走查 P2-4（2026-10-15）：回前台 3 次里 1 次没换。
 * - 线上生效要时间：应用发布在 Cloudflare 上，刚发布的几秒到几十秒里线上地址可能还返回上一版（边缘缓存，带查询参数也一样命中，
 *   缓存破坏参数没用）。iframe 只在换版本时加载一次，赶在这段时间里加载就停在旧页面。所以发布时间（publishedAt）距今不到
 *   settleMs 的新版本先 onPending（界面提示「正在上线」），到「发布时间 + settleMs」再换。
 * - 回前台检查不能被吞掉：取失败不算查过（下次触发照样取）；正在取时的重复触发（focus 与 visibilitychange 一起到）只取一次；
 *   节流只合并几乎同时到的触发（默认 1 秒），不再是 5 秒——否则「刚查过旧版本 → 发布 → 马上回来」这次会被跳过。
 */
export function watchNewerVersion<D extends { version: number; publishedAt?: number }>(o: {
  fetch: () => Promise<D | null>;
  current: () => number;
  onNewer: (d: D) => void;
  /** 新版本刚发布、还在等线上生效：waitMs 后会 onNewer */
  onPending?: (d: D, waitMs: number) => void;
  /** 等完时已经是这一版或更新的了（别处已经换过）：不再 onNewer，界面收起「正在上线」的提示 */
  onSkip?: (d: D) => void;
  win: EventTarget;
  doc: EventTarget & { visibilityState?: string };
  now?: () => number;
  minIntervalMs?: number;
  /** 发布后等多久再加载新版本（线上生效的余量） */
  settleMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}): () => void {
  const now = o.now ?? Date.now;
  const gap = o.minIntervalMs ?? 1000;
  const settle = o.settleMs ?? 0;
  const setTimer = o.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = o.clearTimer ?? ((id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>));
  let last = -Infinity;
  let inFlight = false;
  let stopped = false;
  let pending: { version: number; timer: unknown } | null = null;
  const cancelPending = () => {
    if (pending) clearTimer(pending.timer);
    pending = null;
  };
  const newer = (d: D) => {
    if (pending?.version === d.version) return;
    cancelPending();
    // 客户端时钟比服务端慢时最多多等 settleMs；快时少等（不会比以前更差）
    const wait = d.publishedAt ? Math.min(settle, Math.max(0, d.publishedAt + settle - now())) : 0;
    if (wait <= 0) return o.onNewer(d);
    pending = {
      version: d.version,
      timer: setTimer(() => {
        pending = null;
        if (stopped) return;
        if (d.version > o.current()) o.onNewer(d);
        else o.onSkip?.(d);
      }, wait),
    };
    o.onPending?.(d, wait);
  };
  const check = () => {
    if (stopped || inFlight || o.doc.visibilityState === "hidden") return;
    const at = now();
    if (at - last < gap) return;
    inFlight = true;
    void o
      .fetch()
      .then((d) => {
        last = at;
        if (!stopped && d && d.version > o.current()) newer(d);
      })
      .catch(() => {})
      .finally(() => {
        inFlight = false;
      });
  };
  o.win.addEventListener("focus", check);
  o.doc.addEventListener("visibilitychange", check);
  return () => {
    stopped = true;
    cancelPending();
    o.win.removeEventListener("focus", check);
    o.doc.removeEventListener("visibilitychange", check);
  };
}
