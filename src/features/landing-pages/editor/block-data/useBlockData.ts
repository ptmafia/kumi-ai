import { useCallback, useEffect, useRef, useState } from "react";
import type { AnalysisState, BlockMetricsResult } from "../../../../../shared/landing-pages/block-metrics.ts";
import { api } from "@/api";
import { landingAnalysis, landingBlockMetrics } from "../../api";
import type { DataQuery } from "./model";

/**
 * 数据层取数（GET /landing-pages/:id/block-metrics）：参数变了就重取（晚回来的旧请求丢掉），保留参数对应的结果；
 * 「刷新」带 fresh=1（服务端让所有节点丢掉这页的缓存）。采集中到了预计时间、区块配置正在后台写时，自己再取一次。
 */
export function useBlockData(pageId: string, on: boolean, q: DataQuery) {
  const key = JSON.stringify(q);
  const [state, setState] = useState<{ key: string; result: BlockMetricsResult | null; error: unknown; loading: boolean }>({ key: "", result: null, error: null, loading: false });
  const [nonce, setNonce] = useState(0);
  const fresh = useRef(false);
  useEffect(() => {
    if (!on) return;
    let live = true;
    const wantFresh = fresh.current;
    fresh.current = false;
    setState((s) => ({ key, result: s.key === key ? s.result : null, error: null, loading: true }));
    const range = q.version === null ? q.range : null;
    landingBlockMetrics(pageId, {
      device: q.device,
      ...(range ? { range: range.kind, ...(range.kind === "custom" ? { from: range.from, to: range.to } : {}) } : {}),
      ...(q.version !== null ? { version: q.version } : {}),
      goal: q.goal,
      fresh: wantFresh,
    }).then(
      (result) => live && setState({ key, result, error: null, loading: false }),
      (error) => live && setState({ key, result: null, error, loading: false }),
    );
    return () => {
      live = false;
    };
  }, [pageId, on, key, nonce]); // eslint-disable-line react-hooks/exhaustive-deps
  const refresh = useCallback((withFresh = true) => {
    fresh.current = withFresh;
    setNonce((n) => n + 1);
  }, []);

  // 采集中：到了预计有数的时间再取一次；区块配置正在后台写：每分钟看一次
  const result = state.key === key ? state.result : null;
  useEffect(() => {
    if (!on || !result) return;
    const s = result.state;
    const wait = s.state === "collecting" && s.readyAt ? Math.max(5_000, s.readyAt - Date.now() + 5_000) : s.state === "blocks_pending" && s.pending ? 60_000 : null;
    if (wait === null || wait > 2 ** 31 - 1) return;
    const timer = setTimeout(() => refresh(false), wait);
    return () => clearTimeout(timer);
  }, [on, result, refresh]);

  return { result, error: state.key === key ? state.error : null, loading: state.key !== key || state.loading, refresh };
}

/**
 * 数据层打开时先取一次分析状态（只读库，便宜），拿到页面所在的档案——转化目标列表要按档案取（usePageGoal）。
 * 关掉数据层就清掉，下次打开重新取（档案可能换了、重新连接了）。
 */
export function useAnalysisProfile(pageId: string, on: boolean) {
  const [s, setS] = useState<{ ready: boolean; profile: AnalysisState["profile"] }>({ ready: false, profile: null });
  useEffect(() => {
    if (!on) return setS({ ready: false, profile: null });
    let live = true;
    landingAnalysis(pageId).then(
      (a) => live && setS({ ready: true, profile: a.level === "none" ? null : a.profile }),
      // 状态都取不到：照常去取区块数据，错误由那边显示（带重试）
      () => live && setS({ ready: true, profile: null }),
    );
    return () => {
      live = false;
    };
  }, [pageId, on]);
  return s;
}

/** 线上那一版的源（只取一次；比对画布上改过哪几块用） */
export function useLiveSource(pageId: string, version: number | null) {
  const [src, setSrc] = useState<{ version: number; doc: Document } | null>(null);
  useEffect(() => {
    if (version === null || src?.version === version) return;
    let live = true;
    api<{ source: string }>(`/landing-pages/${encodeURIComponent(pageId)}/versions/${version}/source`).then(
      (r) => live && setSrc({ version, doc: new DOMParser().parseFromString(r.source, "text/html") }),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [pageId, version, src?.version]);
  return src && src.version === version ? src.doc : null;
}
