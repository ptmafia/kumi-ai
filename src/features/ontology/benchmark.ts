/**
 * 基准问题（计划 M2-6，GET /ontology/:id/benchmark）：总览「可以问的问题」优先用能回答的基准问题；发布确认框写可答率。
 */
import { useEffect, useState } from "react";
import { api, post } from "@/api";
import { t } from "@/lib/i18n";
import { BENCHMARK_GATE, ratePct, type Answerability } from "../../../shared/ontology/answerability.ts";

export type BenchmarkStatus = {
  setId: string | null;
  visible: boolean;
  questions: { id: string; input: string; needsStored: boolean }[];
  answerability: Answerability;
  lastRun: { id: string; status: string; draft: boolean; total: number; done: number; passed: number; failed: number; passRate: number | null; createdAt: number; finishedAt: number | null } | null;
};

const enc = encodeURIComponent;
export const loadBenchmark = (ref: string, draft: boolean) => api<BenchmarkStatus>(`/ontology/${enc(ref)}/benchmark${draft ? "?draft=1" : ""}`);
export const runBenchmark = (ref: string, draft: boolean) => post<{ evalRunId: string; answerability: Answerability }>(`/ontology/${enc(ref)}/benchmark/run`, { draft });

/** 能回答的基准问题（按评估集里的顺序）：总览「可以问的问题」用 */
export function answerableQuestions(s: BenchmarkStatus | null | undefined): string[] {
  if (!s?.visible) return [];
  const ok = new Set(s.answerability.cases.filter((c) => c.status === "answerable").map((c) => c.caseId));
  return s.questions.filter((q) => ok.has(q.id)).map((q) => q.input);
}

/** 发布确认框里的一行：「基准问题：11 / 12 道能回答（92%）· 另有 1 道同步数据后可答」；没有题时 null */
export function benchmarkLine(s: BenchmarkStatus | null | undefined): { text: string; low: boolean } | null {
  const a = s?.answerability;
  if (!a || a.rate === null) return null;
  const p = { answerable: a.answerable, total: a.total, rate: ratePct(a.rate) };
  // 有题只等平台接入时，分母不算它们：开头写明「已接入的平台上」，和概览「12 道里能回答 4 道」对得上
  const head = a.awaitingPlatform ? t("基准问题：已接入的平台上 {answerable} / {total} 道能回答（{rate}）", p) : t("基准问题：{answerable} / {total} 道能回答（{rate}）", p);
  const tail = a.excluded ? t(" · 另有 {n} 道同步数据后可答", { n: a.excluded }) : "";
  // 只是平台还没接入的题：不计入分母，写清接入哪个平台后可答（主会话裁定 2026-10-11）
  const platforms = (a.byPlatform ?? []).map((x) => t(" · 另有 {n} 道接入 {platform} 后可答", { n: x.n, platform: x.platform })).join("");
  return { text: head + tail + platforms, low: a.rate < BENCHMARK_GATE };
}

/** 数据接入清单上面的一句：「另有 2 道接入 GA4 后可答，发布时不算进可答率」；没有平台能多回答题时 null */
export function platformWaitLine(items: { kind: string; label: string; questions: string[] }[]): string | null {
  const list = items.filter((x) => x.kind === "platform" && x.questions.length);
  if (!list.length) return null;
  return list.map((x) => t("另有 {n} 道接入 {platform} 后可答，发布时不算进可答率", { n: x.questions.length, platform: x.label })).join(t("；"));
}

/** 概览主行动区用：基准问题与可答率（已发布且没有修改时看已发布定义，否则看草稿）；读不到时 null */
export function useBenchmarkStatus(ref: string | null | undefined, draft: boolean, refreshKey?: unknown): BenchmarkStatus | null {
  const [s, setS] = useState<BenchmarkStatus | null>(null);
  useEffect(() => {
    if (!ref) return;
    let live = true;
    loadBenchmark(ref, draft).then(
      (x) => live && setS(x),
      () => live && setS(null),
    );
    return () => {
      live = false;
    };
  }, [ref, draft, refreshKey]);
  return s;
}

/** 总览用：这个本体能回答的基准问题（已发布的看已发布定义，没发布过看草稿）；读不到时是 undefined（退回按定义举例） */
export function useBenchmarkQuestions(ref: string | null | undefined, published: boolean): string[] | undefined {
  const [list, setList] = useState<string[] | undefined>(undefined);
  useEffect(() => {
    if (!ref) return;
    let live = true;
    loadBenchmark(ref, !published).then(
      (s) => live && setList(answerableQuestions(s)),
      () => live && setList(undefined),
    );
    return () => {
      live = false;
    };
  }, [ref, published]);
  return list;
}
