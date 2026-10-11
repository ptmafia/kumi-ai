/**
 * 本体构建会话页头的进度（计划 M2-4 / M2-12）：从这次会话里最近一次 update_build_progress / get_ontology 的结果读出
 * 结构化进度（步骤号、步骤键、已决定、预计、暂定数与暂定题目）。句子由页头按界面语言渲染（shared/ontology/build/progress.ts 的 buildProgressText），
 * 不用服务端按运行语言写好的 line——否则英文界面里会显示中文。
 * 纯函数，node 测试直接加载。
 */
import type { BuildProgressData } from "../../../shared/ontology/build/progress.ts";
import type { Step, Turn } from "./types";

export type BuildProgressView = BuildProgressData & { pendingTitles: string[] };

const PROGRESS_TOOLS = new Set(["update_build_progress", "get_ontology"]);

function parse(result: string): unknown {
  const body = result.replace(/^\s*\[step:[^\]]+\]\s*/, "").trim();
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

const int = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null);

function dataOf(raw: unknown): BuildProgressData | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const step = int(o.step);
  const decided = int(o.decided);
  const total = int(o.total);
  const pending = int(o.pending);
  if (step === null || decided === null || total === null || pending === null || typeof o.stepKey !== "string") return null;
  return { step, stepKey: o.stepKey, decided, total, pending };
}

const titlesOf = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim()) : []);

/** 一步工具结果里的进度（没有时 null）。get_ontology 的结果可能很长，解析不了时只认 build 开头的 progress */
export function progressOfStep(step: Pick<Step, "toolName" | "result" | "status">): BuildProgressView | null {
  if (!PROGRESS_TOOLS.has(step.toolName) || step.status !== "done" || !step.result) return null;
  const v = parse(step.result) as Record<string, unknown> | null;
  if (v) {
    const src = (step.toolName === "get_ontology" ? v.build : v) as Record<string, unknown> | undefined;
    const data = dataOf(src?.progress);
    if (!data) return null;
    // update_build_progress 的暂定题目在结果顶层；get_ontology 的在 build.decisions 里
    const titles =
      src?.pendingTitles !== undefined
        ? titlesOf(src.pendingTitles)
        : Array.isArray(src?.decisions)
          ? titlesOf((src.decisions as { pending?: boolean; title?: unknown }[]).filter((d) => d?.pending).map((d) => d.title))
          : [];
    return { ...data, pendingTitles: titles };
  }
  if (step.toolName !== "get_ontology") return null;
  const m = /"build":\{"progress":(\{[^{}]*\})/.exec(step.result);
  if (!m) return null;
  try {
    const data = dataOf(JSON.parse(m[1]));
    return data ? { ...data, pendingTitles: [] } : null;
  } catch {
    return null;
  }
}

/** 会话里最近的进度（从后往前找） */
export function latestBuildProgress(turns: Turn[]): BuildProgressView | null {
  for (let i = turns.length - 1; i >= 0; i--) {
    const items = turns[i].items;
    for (let j = items.length - 1; j >= 0; j--) {
      const it = items[j];
      if (it.type !== "steps") continue;
      for (let k = it.steps.length - 1; k >= 0; k--) {
        const p = progressOfStep(it.steps[k]);
        if (p) return p;
      }
    }
  }
  return null;
}
