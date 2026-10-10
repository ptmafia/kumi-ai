/**
 * 本体构建会话页头的进度（计划 M2-4）：从这次会话里最近一次 update_build_progress / get_ontology 的结果读出
 * 「第 6 步 · 口径 · 已决定 12 / 约 22」与「还有 N 项按推荐暂定，之后再看」。句子是服务端按运行语言写好的（shared/ontology/build/progress.ts）。
 * 纯函数，node 测试直接加载。
 */
import type { Step, Turn } from "./types";

export type BuildProgressView = { line: string; pending?: string };

const PROGRESS_TOOLS = new Set(["update_build_progress", "get_ontology"]);

function parse(result: string): unknown {
  const body = result.replace(/^\s*\[step:[^\]]+\]\s*/, "").trim();
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

/** 一步工具结果里的进度（没有时 null）。get_ontology 的结果可能很长，解析不了时只认 build 里的 line */
export function progressOfStep(step: Pick<Step, "toolName" | "result" | "status">): BuildProgressView | null {
  if (!PROGRESS_TOOLS.has(step.toolName) || step.status !== "done" || !step.result) return null;
  const v = parse(step.result) as Record<string, unknown> | null;
  if (v) {
    const src = (step.toolName === "get_ontology" ? v.build : v) as Record<string, unknown> | undefined;
    const line = str(src?.line);
    if (!line) return null;
    const pending = str(src?.pendingLine);
    return { line, ...(pending ? { pending } : {}) };
  }
  if (step.toolName !== "get_ontology") return null;
  const m = /"build":\{"line":"((?:[^"\\]|\\.)*)"/.exec(step.result);
  if (!m) return null;
  try {
    return { line: JSON.parse(`"${m[1]}"`) };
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
