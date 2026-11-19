/**
 * 一次性模型调用（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §10）：用工作空间里 Kumi 的模型回答一次，
 * 不起运行、不写会话。评审参考（server/decisions/review-reference.ts）、上手孵化声明（server/onboarding/describe.ts）、
 * 表单的 AI 翻译 / AI 报告共用。
 *   - 模型：Kumi 助手设置 / 工作空间默认（kumiModelFor）；读模型连接用系统身份（调用人可能是查看者）；
 *   - 计量与积分按调用人（canStartWithProvider 先过积分闸，meteredStream 记用量）；
 *   - 超时（默认 30 秒）、不重试、温度默认 0；
 *   - 演示模型 / 没有模型：抛 { skip: true }（调用方静默跳过）；模型出错抛 Error。
 */
import type { UsageSource } from "../../shared/billing/types.ts";
import type { Context } from "../store.ts";

export type CompleteOnceOptions = {
  source: UsageSource;
  /** 计量的来源引用（例如 review:<id>、会话 id）；没有时 null */
  sourceRef: string | null;
  /** 输出上限（含思考），默认 2000 */
  maxTokens?: number;
  /** 最长等多久（毫秒），默认 30 秒 */
  timeoutMs?: number;
  temperature?: number;
  /** 调用方自己的中止信号（与超时一起生效） */
  signal?: AbortSignal;
};
export type CompleteOnce = (ctx: Context, p: { system: string; user: string }, o: CompleteOnceOptions) => Promise<string>;

export const COMPLETE_DEFAULT_MAX_TOKENS = 2000;
export const COMPLETE_DEFAULT_TIMEOUT_MS = 30_000;

let testDouble: CompleteOnce | null = null;
/** 测试用：换掉模型调用（null 恢复） */
export function _setCompleteOnceForTests(fn: CompleteOnce | null): void {
  testDouble = fn;
}

export async function completeOnce(ctx: Context, p: { system: string; user: string }, o: CompleteOnceOptions): Promise<string> {
  if (testDouble) return testDouble(ctx, p, o);
  const { kumiAgentId, kumiModelFor } = await import("./kumi.ts");
  const { resource, resourceSecret, now } = await import("../store.ts");
  const { modelFor, streamOptionsFor } = await import("../runtime.ts");
  const { meteredStream } = await import("../billing/meter.ts");
  const { canStartWithProvider } = await import("../billing/credits.ts");
  const { safeFetch } = await import("../network.ts");
  const sys: Context = { workspaceId: ctx.workspaceId, userId: ctx.userId, role: "owner", system: true };
  const row = await resource(sys, await kumiAgentId(sys), "agent");
  const choice = await kumiModelFor(ctx.workspaceId, row.data as { providerId: string; model: string });
  if (!choice.providerId || choice.providerId === "demo") throw Object.assign(new Error("demo model"), { skip: true });
  const provider = await resource(sys, choice.providerId, "provider");
  const apiKey = await resourceSecret(sys, provider.id);
  if (!apiKey && (provider.data as { protocol?: string })?.protocol !== "kumi") throw new Error("模型连接没有 API Key");
  await canStartWithProvider(ctx, provider, choice.model);
  const maxTokens = o.maxTokens ?? COMPLETE_DEFAULT_MAX_TOKENS;
  const timeout = AbortSignal.timeout(o.timeoutMs ?? COMPLETE_DEFAULT_TIMEOUT_MS);
  const signal = o.signal ? AbortSignal.any([o.signal, timeout]) : timeout;
  const model = modelFor(provider, choice.model || "", maxTokens);
  const result = await meteredStream(provider, { workspaceId: ctx.workspaceId, userId: ctx.userId, source: o.source, sourceRef: o.sourceRef, agentId: row.id })(
    model as never,
    { systemPrompt: p.system, messages: [{ role: "user", content: p.user, timestamp: now() }] },
    { apiKey, maxTokens, temperature: o.temperature ?? 0, signal, fetch: safeFetch as typeof fetch, ...streamOptionsFor(provider, {}), maxRetries: 0 } as never,
  ).result();
  if (["error", "aborted"].includes(result.stopReason)) throw new Error(result.errorMessage || "模型调用失败");
  return result.content
    .filter((c: { type: string }) => c.type === "text")
    .map((c: { type: string; text?: string }) => c.text ?? "")
    .join("");
}
