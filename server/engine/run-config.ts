// 一次运行的请求选项与审批上下文（原 harness.ts 里与运行时无关、durable 仍要用的部分；收尾批 E3 删除旧 harness 时迁来）。
//   - runStreamConfig：按「这次运行的 Agent」与它的模型连接算请求选项（缓存保留、重试次数、请求头）与整轮重试策略，
//     server/engine/durable/kumi-run.ts 写进会话设置（settings.stream / settings.retry）；
//   - approvalInfoFromRegistry：审批钩子（approval.ts createApprovalHook）按运行号从运行登记（run-context.ts）取 ctx / Agent / 判定；
//   - autoEffortLevel：Kumi 思考等级「自动」时，按决策服务的 route 结论定这次运行升不升档（WP21）。
import type { RetryPolicy } from "@earendil-works/pi-ai";
import type { Decision } from "./decide/index.ts";
import type { Route } from "./decide/kinds/route.ts";
import { streamOptionsFor } from "../runtime";
import type { ApprovalRunInfo } from "./approval";
import { runOf } from "./run-context";
import { toolNeedsApproval } from "./tools";
import { buildGrantOffer, personalGrantSuspended } from "./build-modes";
import { isKumiConfig } from "../../shared/assistant.ts";
import type { AgentConfig, Resource } from "../../shared/types";

/** 会话级请求选项（durable 的 settings.stream 认的那几项） */
export type RunStreamOptions = {
  cacheRetention?: ReturnType<typeof streamOptionsFor>["cacheRetention"];
  maxRetries?: number;
  headers?: Record<string, string>;
};

/** 审批钩子的运行上下文来源：运行登记。每次调用都现读 rec.tc 的 approvalPolicy / labels / idempotent，与 compileTools 登记的判定一致。 */
export function approvalInfoFromRegistry(runId: string): ApprovalRunInfo | undefined {
  const rec = runOf(runId);
  if (!rec) return undefined;
  return {
    ctx: rec.ctx,
    agent: rec.agent,
    needsApproval: (name, args) => toolNeedsApproval(rec.tc, name, args),
    labelFor: (name) => rec.tc.labels.get(name) ?? name,
    previewFor: (name, args, context) => rec.tc.previews?.get(name)?.(args, context) ?? Promise.resolve(undefined),
    forcedFor: (name, args) => rec.tc.forced?.get(name)?.(args) ?? Promise.resolve(null),
    noticeFor: (name, args) => rec.tc.approvalNotices?.get(name)?.(args) ?? Promise.resolve(null),
    // 只在 Kumi 会话的应用搭建里（会话标记 build.kind = app）；发起人自己的运行（子 Agent 的运行挂在同一会话下也一样）
    buildScopeFor: (name, args) => (rec.tc.effectiveCfg && isKumiConfig(rec.tc.effectiveCfg) ? buildGrantOffer(rec.ctx.workspaceId, rec.sessionId, name, args) : Promise.resolve(false)),
    // 应用搭建里沙箱构建类工具不认个人「以后自动执行」，只认这次搭建里的授权（复测 P1-6）
    personalGrantSuspendedFor: (name) => (rec.tc.effectiveCfg && isKumiConfig(rec.tc.effectiveCfg) ? personalGrantSuspended(rec.ctx.workspaceId, rec.sessionId, name) : Promise.resolve(false)),
    retryGuard: {
      sessionId: rec.sessionId,
      isIdempotent: (name) => rec.tc.idempotent?.get(name) ?? false,
    },
  };
}

/**
 * 整轮重试策略（B7）：pi-ai 内层已按连接的 maxRetries 重试建连失败（尊重 Retry-After、带抖动），这一层只为「流中途断开」
 * 再整轮重来最多 1 次——两层相乘原先最多会有 (2+1)×(2+1)=9 次计费请求。baseDelayMs 随机抖动到 [1000, 2000)，
 * 避免多会话 / 多实例在同一时刻齐刷刷重试。
 */
export function runRetryPolicy(providerMaxRetries: number | undefined, random: () => number = Math.random): RetryPolicy {
  return {
    enabled: true,
    maxRetries: Math.min(providerMaxRetries ?? 2, 1),
    baseDelayMs: 1000 + Math.floor(random() * 1000),
  };
}

/**
 * 一个 Agent 的请求选项：@ 点名的 Agent 可能是另一个服务商（OpenRouter 归属 header、缓存保留、重试次数都跟连接走），
 * 所以每次运行按「这次运行的 Agent」重新算。streamOptionsFor 的 headers 值允许 null（表示删除），这里只挑会话设置认识的几项。
 */
export function runStreamConfig(
  providerResource: Resource | null,
  cfg: AgentConfig,
): { streamOptions: RunStreamOptions; thinkingLevel: ReturnType<typeof streamOptionsFor>["reasoning"]; retry: RetryPolicy } {
  // demo 从不发起真实网络请求，重试没有意义
  if (!providerResource || cfg.providerId === "demo") return { streamOptions: {}, thinkingLevel: undefined, retry: { enabled: true, maxRetries: 0, baseDelayMs: 1000 } };
  const raw = streamOptionsFor(providerResource, cfg);
  return {
    streamOptions: {
      ...(raw.cacheRetention !== undefined ? { cacheRetention: raw.cacheRetention } : {}),
      ...(raw.maxRetries !== undefined ? { maxRetries: raw.maxRetries } : {}),
      ...(raw.headers ? { headers: raw.headers as Record<string, string> } : {}),
    },
    thinkingLevel: raw.reasoning,
    retry: runRetryPolicy(providerResource.data.maxRetries),
  };
}

/**
 * 自动升档（计划 WP21，A/B 见 docs/product-review/stability-lang-wp21/report.md）：Kumi 的思考等级是「自动」时，
 * 决策服务的 route 题判成 deep（≥ 0.6）的运行升到这一档，其余照旧不思考。用 low：deepseek-flash 没有 medium（会被抬成 high），
 * A/B 里 deep 类问题 low 与 high 的成功率相近、都明显高于不思考，low 的首字等待短得多。
 */
export const AUTO_DEEP_LEVEL = "low" as const;

/** route 的结论 → 这次运行要不要升档：只有开关 on、判出来（decided）、而且是 deep 才升；shadow / off / 超时 / 拿不准 / 出错都按原档（null） */
export function autoEffortLevel(d: Decision<Route> | undefined): typeof AUTO_DEEP_LEVEL | null {
  return d?.mode === "on" && d.status === "decided" && d.value === "deep" ? AUTO_DEEP_LEVEL : null;
}
