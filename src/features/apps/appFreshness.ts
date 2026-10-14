/**
 * 应用页跟上新版本（3008 2026-10-14 21:01，Ontology Atlas 会话）：应用页只在打开时取一次详情，
 * 在会话里发布了新版本后，已经开着的应用页仍是上一版。应用页回到前台（窗口获得焦点 / 页面重新可见）时重新取一次详情，
 * 版本变新就通知（AppPage 换上新详情，AppFrame 的 key 带版本号，会重新加载）。短时间内多次触发只取一次；取失败不影响下次。
 */
export function watchNewerVersion<D extends { version: number }>(o: {
  fetch: () => Promise<D | null>;
  current: () => number;
  onNewer: (d: D) => void;
  win: EventTarget;
  doc: EventTarget & { visibilityState?: string };
  now?: () => number;
  minIntervalMs?: number;
}): () => void {
  const now = o.now ?? Date.now;
  const gap = o.minIntervalMs ?? 5000;
  let last = -Infinity;
  let stopped = false;
  const check = () => {
    if (stopped || o.doc.visibilityState === "hidden") return;
    const at = now();
    if (at - last < gap) return;
    last = at;
    void o
      .fetch()
      .then((d) => {
        if (!stopped && d && d.version > o.current()) o.onNewer(d);
      })
      .catch(() => {});
  };
  o.win.addEventListener("focus", check);
  o.doc.addEventListener("visibilitychange", check);
  return () => {
    stopped = true;
    o.win.removeEventListener("focus", check);
    o.doc.removeEventListener("visibilitychange", check);
  };
}
