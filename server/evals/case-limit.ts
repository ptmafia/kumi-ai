// 评估集任务里每条用例的时限（shared/types.ts 的 EVAL_CASE_LIMIT_MINUTES）：存在工作空间设置 settings.eval.caseTimeoutMinutes。
// 单独成文件、只依赖数据层：运行驱动（server/engine/wiring.ts）给评估会话的运行定时间上限时要读它，不能引用整个评估服务。
import { repo } from "../db/data-source.ts";
import { EvalResults, EvalRuns, Workspaces } from "../db/entities.ts";
import { EVAL_CASE_LIMIT_MINUTES } from "../../shared/types";

/** 工作空间设置里的 eval 一节（评判模型、每条用例时限）；读不到或坏了是空对象 */
export async function workspaceEvalSection(workspaceId: string): Promise<Record<string, unknown>> {
  const row = await repo(Workspaces).findOne({ where: { id: workspaceId }, select: { id: true, settings: true } });
  try {
    const e = JSON.parse(row?.settings || "{}").eval;
    return e && typeof e === "object" ? e : {};
  } catch {
    return {};
  }
}

/** 每条用例时限（分钟）。接口只收 1–120 的整数（写入时校验）；读的时候只要是正数就用（测试会直接写更短的） */
export function caseTimeoutMinutesOf(section: Record<string, unknown>): number {
  const n = Number(section.caseTimeoutMinutes);
  return Number.isFinite(n) && n > 0 ? n : EVAL_CASE_LIMIT_MINUTES.default;
}

/** 评估会话里这次运行的时间上限（秒） */
export async function evalCaseTimeoutSeconds(workspaceId: string): Promise<number> {
  return caseTimeoutMinutesOf(await workspaceEvalSection(workspaceId)) * 60;
}

/**
 * 评估会话属于本体的基准问题评估时（计划 M2-6，评估任务 config.ontology），返回要用的本体；否则 null。
 * 运行驱动按会话找：评估结果行记着会话，任务行记着配置（崩溃恢复后在别的实例上重跑也找得到）。
 */
export async function evalOntologyFor(workspaceId: string, sessionId: string): Promise<{ id: string; draft: boolean } | null> {
  const row = await repo(EvalResults).findOne({ where: { workspaceId, sessionId }, select: { id: true, evalRunId: true } });
  if (!row) return null;
  const run = await repo(EvalRuns).findOne({ where: { id: row.evalRunId }, select: { id: true, config: true } });
  try {
    const o = JSON.parse(run?.config || "{}").ontology;
    return o && typeof o.id === "string" ? { id: o.id, draft: o.draft === true } : null;
  } catch {
    return null;
  }
}
