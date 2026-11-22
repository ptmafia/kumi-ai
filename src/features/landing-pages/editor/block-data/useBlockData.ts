import { useCallback, useEffect, useRef, useState } from "react";
import type { AnalysisState, BlockMetricsResult } from "../../../../../shared/landing-pages/block-metrics.ts";
import { api } from "@/api";
import { readStorage, removeStorage, writeStorage } from "@/lib/storage";
import { landingAnalysis, landingBlockMetrics, profileGoals } from "../../api";
import { defaultGoal } from "../../publish/ptengineModel";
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

/** 与发布页「Ptengine 分析」同一个键（publish/PtengineSection.tsx）：两处选的转化目标是同一个 */
const goalKey = (pageId: string) => `kumi.lp.ptengineGoal.${pageId}`;

/**
 * 转化率按哪个转化目标算：数据层打开时先取一次分析状态（只读库，便宜），能取到数就经只读代理取档案的转化目标；
 * 默认 = 这页上次选过的（与发布页共用）→ Kumi 表单提交 → 不看转化率。ready 之前不取区块数据（免得先按没有目标取一次再重取）。
 */
export function useDataGoal(pageId: string, on: boolean) {
  const [g, setG] = useState<{ ready: boolean; goals: { id: string; name: string }[]; unavailable: boolean; goal: string | null; profile: AnalysisState["profile"] }>({ ready: false, goals: [], unavailable: false, goal: null, profile: null });
  useEffect(() => {
    if (!on || g.ready) return;
    let live = true;
    void (async () => {
      const done = (patch: Partial<typeof g>) => live && setG((cur) => ({ ...cur, ready: true, ...patch }));
      try {
        const s = await landingAnalysis(pageId);
        if (s.level === "none" || !s.profile) return done({ profile: s.profile });
        try {
          const goals = await profileGoals(s.profile.id, s.profile.sid);
          done({ profile: s.profile, goals, goal: defaultGoal(goals, readStorage(goalKey(pageId))) });
        } catch {
          done({ profile: s.profile, unavailable: true });
        }
      } catch {
        // 状态都取不到：照常去取区块数据，错误由那边显示（带重试）
        done({});
      }
    })();
    return () => {
      live = false;
    };
  }, [pageId, on, g.ready]);
  const setGoal = useCallback(
    (goal: string | null) => {
      setG((cur) => ({ ...cur, goal }));
      if (goal) writeStorage(goalKey(pageId), goal);
      else removeStorage(goalKey(pageId));
    },
    [pageId],
  );
  return { ...g, setGoal };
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
