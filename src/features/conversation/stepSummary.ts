/**
 * 工具步骤的人话摘要（feat/sidebar 第 6 条）：展开步骤先看到一句「谁 · 做什么：结果」，原始参数与返回折叠在「查看原始数据」里。
 * HTTP 错误（系统集成、HTTP 工具返回非 2xx）把常见状态码翻成人话，平台自己的错误说明（error.message 之类）单独一行。
 * 认得的错误文本来自 server/engine/tools.ts（落库的是简体中文原文）：
 *   - 系统集成：「{name}」返回了 HTTP {status}：{detail}
 *   - HTTP 工具：工具请求失败（HTTP {status}）：{detail}
 * 这个文件要在 node 测试里加载，不能 import @/api。
 */
import { t } from "@/lib/i18n";
import type { Step } from "./types";
import { referenceStepSummary } from "./references";
import { isOntologyActionTool, isOntologyStepTool } from "../../../shared/ontology/labels.ts";
import { httpReasonView, toolFailure, toolFailureView } from "../../../shared/tool-error.ts";
import { buildKindsOfTool } from "../../../shared/build-tools.ts";

/** 第一句、HTTP 失败：shared/tool-error.ts（解包 <harness> 后再认；「data.user」里的点不断句，稳定性反馈 C1 / I4） */
export { firstSentence, parseHttpFailure, type HttpFailure } from "../../../shared/tool-error.ts";

/** 状态码 → 人话（带状态码，方便对照平台文档） */
export function httpReason(status: number): string {
  const v = httpReasonView(status);
  return t("{reason}（{status}）", { reason: t(v.key), status });
}

export function stepSummary(step: Pick<Step, "name" | "status" | "result"> & { toolName?: string; reused?: number }): string {
  // 运行保护：与第 N 步完全相同的调用，没有再执行
  if (step.status === "done" && step.reused !== undefined) return t("{name}：与第 {n} 步完全相同，没有再执行，直接复用了那一步的结果", { name: step.name, n: step.reused });
  // 本体工具：步骤名已经写明查了什么、得到什么（「计算了 ROAS（平台口径 v1）· 按渠道」）
  if (step.status === "done" && step.toolName && (isOntologyStepTool(step.toolName) || isOntologyActionTool(step.toolName))) return step.name;
  // 引用工具（会话里 @ 的资产）：写读到了什么、搜到了什么
  if (step.status === "done" && step.toolName) {
    const ref = referenceStepSummary(step.toolName, step.result);
    if (ref) return ref;
  }
  switch (step.status) {
    case "error": {
      // 失败原因（shared/tool-error.ts）：调到没有的工具、参数不对、太长被截断、HTTP 失败、英文 / JSON 原文都写成人话；原文在「查看原始数据」
      const f = toolFailure(step.result);
      // 调到这次对话里没有的工具（搭建结束后接着调搭建工具等）：没有执行，写清为什么（3008 走查 2026-10-14）
      if (f.kind === "unavailable")
        return buildKindsOfTool(step.toolName ?? f.tool).length
          ? t("{name}没有执行：这个对话现在不在搭建里（或搭建已经结束）", { name: step.name })
          : t("{name}没有执行：这次对话里用不了这个工具", { name: step.name });
      // 参数校验失败（harness 的英文清单）：Kumi 会按清单改好再调
      if (f.kind === "invalid_args") return t("{name}失败：参数不对，Kumi 会改好再试", { name: step.name });
      if (f.kind === "http") return t("{name}：{state}", { name: step.name, state: httpReason(f.status) });
      const v = toolFailureView(f);
      const reason = f.kind === "message" ? f.text : t(v.key, v.params);
      return reason ? t("{name}失败：{reason}", { name: step.name, reason }) : t("{name}：{state}", { name: step.name, state: t("失败") });
    }
    case "done":
      return t("{name}：{state}", { name: step.name, state: t("成功") });
    case "running":
      return t("{name}：{state}", { name: step.name, state: t("进行中…") });
    case "awaiting":
      return t("{name}：{state}", { name: step.name, state: t("等待你确认") });
    case "stopped":
      return t("{name}：{state}", { name: step.name, state: t("未完成") });
  }
}
