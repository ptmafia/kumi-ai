import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { api } from "@/api";
import { mergePage } from "./pagedList";

/** 追加下一页的状态：idle 可以继续加载；error 显示原因和重试，已加载的内容保留 */
export type AppendState = { status: "idle" } | { status: "loading" } | { status: "error"; message: string };
export type PagedState<T> =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; items: T[]; nextCursor: string | null; total: number | null; append: AppendState };
type Page<T> = { items: T[]; nextCursor: string | null; total?: number };

/**
 * 服务端游标分页列表（与资产库同一套做法）：path(cursor) 给出请求地址，换了筛选（path 变了）就从第一页重取。
 * 只采用最后一次请求的结果——慢的旧请求回来时不能盖掉新的列表；追加下一页期间换了筛选就丢掉这一页。
 * sentinel 挂在列表末尾：进入滚动容器（root）的可见区就自动加载下一页；出错后不自动重试，等用户点「重试」。
 */
export function usePagedList<T extends { id: string }>(path: ((cursor: string | null) => string) | null, deps: unknown[], root?: RefObject<HTMLElement | null>) {
  const [state, setState] = useState<PagedState<T>>({ status: "loading" });
  const seq = useRef(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 由调用方给出筛选条件
  const pathOf = useCallback(path ?? (() => ""), deps);
  const enabled = !!path;
  const load = useCallback(async () => {
    const mine = ++seq.current;
    if (!enabled) return;
    try {
      const r = await api<Page<T>>(pathOf(null));
      if (mine === seq.current) setState({ status: "ready", items: r.items, nextCursor: r.nextCursor, total: r.total ?? null, append: { status: "idle" } });
    } catch (e) {
      if (mine === seq.current) setState({ status: "error", message: (e as Error).message });
    }
  }, [pathOf, enabled]);
  useEffect(() => {
    setState({ status: "loading" });
    void load();
  }, [load]);

  const cursor = state.status === "ready" ? state.nextCursor : null;
  const appendStatus = state.status === "ready" ? state.append.status : "idle";
  const loadMore = useCallback(async () => {
    if (!cursor || appendStatus === "loading") return;
    const mine = seq.current;
    const setAppend = (append: AppendState) => setState((s) => (s.status === "ready" ? { ...s, append } : s));
    setAppend({ status: "loading" });
    try {
      const r = await api<Page<T>>(pathOf(cursor));
      if (mine !== seq.current) return;
      setState((s) => (s.status === "ready" && s.nextCursor === cursor ? { ...s, items: mergePage(s.items, r.items), nextCursor: r.nextCursor, append: { status: "idle" } } : s));
    } catch (e) {
      if (mine === seq.current) setAppend({ status: "error", message: (e as Error).message });
    }
  }, [cursor, appendStatus, pathOf]);

  const sentinel = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !cursor || appendStatus !== "idle" || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && void loadMore(), { root: root?.current ?? null, rootMargin: "200px" });
    io.observe(el);
    return () => io.disconnect();
  }, [cursor, appendStatus, loadMore, root]);

  /** 就地改一条（改名、归档之后），不重取 */
  const update = useCallback((id: string, fn: (item: T) => T | null) => {
    setState((s) => (s.status === "ready" ? { ...s, items: s.items.flatMap((i) => (i.id === id ? (fn(i) ?? []) : [i])) } : s));
  }, []);

  return { state, reload: load, loadMore, sentinel, update };
}
