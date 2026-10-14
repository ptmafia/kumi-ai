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
import { isInvalidArgumentsResult, unavailableToolName, unwrapHarness } from "../../../shared/harness-result.ts";
import { buildKindsOfTool } from "../../../shared/build-tools.ts";

/** 第一句（最多 120 字）：收起的步骤组、发布失败卡片写失败原因用。工具报错的诊断包装（<harness>…）先去掉 */
export function firstSentence(text: string | undefined): string {
  const s = unwrapHarness((text ?? "").trim()).split("\n")[0];
  const m = /^.*?[。！？.!?](?=\s|$|[^\d])/.exec(s);
  const one = (m ? m[0] : s).trim();
  return one.length > 120 ? one.slice(0, 119) + "…" : one;
}

export type HttpFailure = { status: number; platformMessage: string | null };

const HTTP_PATTERNS = [
  // i18n-ignore：匹配服务端系统集成调用失败的固定句式
  /^「[^」]*」返回了 HTTP (?<status>\d{3})：(?<detail>[\s\S]*)$/,
  // i18n-ignore：匹配服务端 HTTP 工具调用失败的固定句式
  /^工具请求失败（HTTP (?<status>\d{3})）：(?<detail>[\s\S]*)$/,
];

/** 平台返回里常见的说明字段：{error:{message}}、{message}、{error_description}、{error:"..."}、{errors:[{message}]} */
function platformMessage(detail: string): string | null {
  let v: unknown;
  try {
    v = JSON.parse(detail.replace(/ …$/, ""));
  } catch {
    return null;
  }
  const o = (v ?? {}) as Record<string, any>;
  const pick = [o.error?.message, o.message, o.error_description, typeof o.error === "string" ? o.error : undefined, Array.isArray(o.errors) ? o.errors[0]?.message : undefined];
  const hit = pick.find((x) => typeof x === "string" && x.trim());
  return hit ? String(hit).trim().slice(0, 300) : null;
}

export function parseHttpFailure(result: string | undefined): HttpFailure | null {
  if (!result) return null;
  for (const re of HTTP_PATTERNS) {
    const m = re.exec(result.trim());
    if (m?.groups) return { status: Number(m.groups.status), platformMessage: platformMessage(m.groups.detail.trim()) };
  }
  return null;
}

/** 状态码 → 人话（带状态码，方便对照平台文档） */
export function httpReason(status: number): string {
  const reason =
    status === 400
      ? t("请求的参数不对")
      : status === 401
        ? t("凭据无效或已过期")
        : status === 403
          ? t("没有权限")
          : status === 404
            ? t("找不到这个对象")
            : status === 429
              ? t("请求太频繁，请稍后重试")
              : status >= 500
                ? t("平台出错，请稍后重试")
                : t("请求失败");
  return t("{reason}（{status}）", { reason, status });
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
      // 调到这次对话里没有的工具（搭建结束后接着调搭建工具等）：没有执行，写清为什么（3008 走查 2026-10-14）
      const missing = unavailableToolName(step.result);
      if (missing)
        return buildKindsOfTool(step.toolName ?? missing).length
          ? t("{name}没有执行：这个对话现在不在搭建里（或搭建已经结束）", { name: step.name })
          : t("{name}没有执行：这次对话里用不了这个工具", { name: step.name });
      // 参数校验失败（harness 的英文清单）：Kumi 会按清单改好再调
      if (isInvalidArgumentsResult(step.result)) return t("{name}失败：参数不对，Kumi 会改好再试", { name: step.name });
      const http = parseHttpFailure(step.result);
      if (http) return t("{name}：{state}", { name: step.name, state: httpReason(http.status) });
      const reason = firstSentence(step.result);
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
