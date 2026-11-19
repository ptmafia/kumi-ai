/**
 * 一次性模型调用（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §10）：用工作空间里 Kumi 的模型回答一次，
 * 不起运行、不写会话。评审参考（server/decisions/review-reference.ts）、上手孵化声明（server/onboarding/describe.ts）、
 * 表单的 AI 翻译 / AI 报告共用。
 *   - 模型：Kumi 助手设置 / 工作空间默认（kumiModelFor）；读模型连接用系统身份（调用人可能是查看者）；
 *   - 计量与积分按调用人（canStartWithProvider 先过积分闸，meteredStream 记用量）；
 *   - 超时（默认 30 秒）、不重试、温度默认 0；
 *   - 演示模型 / 没有模型：抛 { skip: true }（调用方静默跳过）；模型出错抛 Error。
 *   - 图片输入（设计 2026-11-19 §1「识图」）：user 可以是 ContentPart[]（文字 + 图片），这时返回 { text, imagesDropped }——
 *     模型不收图片时去掉图片只按文字回答、imagesDropped 为 true，调用方决定要不要用（图片替代文字就不写）。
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
  /** 带图片的调用：模型不收图片时不调用模型（不计量），直接回 { text: "", imagesDropped: true } */
  requireImages?: boolean;
};
/** 用户消息的一段：文字，或图片（base64 正文 + mime；识图写替代文字、解析设计规范截图用） */
export type ContentPart = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
export type CompletePrompt = { system: string; user: string | ContentPart[] };
/** 带图片的调用结果：模型不支持图片输入时图片被去掉（imagesDropped），只按文字回答 */
export type CompleteResult = { text: string; imagesDropped: boolean };
/** 测试替身：可以只回文字（当作图片没被去掉） */
export type CompleteOnce = (ctx: Context, p: CompletePrompt, o: CompleteOnceOptions) => Promise<string | CompleteResult>;

export const COMPLETE_DEFAULT_MAX_TOKENS = 2000;
export const COMPLETE_DEFAULT_TIMEOUT_MS = 30_000;

let testDouble: CompleteOnce | null = null;
/** 测试用：换掉模型调用（null 恢复） */
export function _setCompleteOnceForTests(fn: CompleteOnce | null): void {
  testDouble = fn;
}

export function completeOnce(ctx: Context, p: { system: string; user: string }, o: CompleteOnceOptions): Promise<string>;
export function completeOnce(ctx: Context, p: { system: string; user: ContentPart[] }, o: CompleteOnceOptions): Promise<CompleteResult>;
export async function completeOnce(ctx: Context, p: CompletePrompt, o: CompleteOnceOptions): Promise<string | CompleteResult> {
  const parts = typeof p.user === "string" ? null : p.user;
  if (testDouble) {
    const r = await testDouble(ctx, p, o);
    if (!parts) return typeof r === "string" ? r : r.text;
    return typeof r === "string" ? { text: r, imagesDropped: false } : r;
  }
  const r = await callModel(ctx, p, o);
  return parts ? r : r.text;
}

async function callModel(ctx: Context, p: CompletePrompt, o: CompleteOnceOptions): Promise<CompleteResult> {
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
  const maxTokens = o.maxTokens ?? COMPLETE_DEFAULT_MAX_TOKENS;
  const model = modelFor(provider, choice.model || "", maxTokens);
  // 模型不收图片：去掉图片部分，只按文字回答，并在结果里标出来（调用方决定要不要用这个回答）
  const seesImages = (model as { input?: string[] }).input?.includes("image") ?? false;
  const all = typeof p.user === "string" ? null : p.user;
  const kept = all && !seesImages ? all.filter((c) => c.type !== "image") : all;
  const imagesDropped = !!all && kept!.length !== all.length;
  // 调用方要求必须看图、或去掉图片后没有文字可答：不调用模型（不花积分）
  if (imagesDropped && (o.requireImages || !kept!.some((c) => c.type === "text" && c.text.trim()))) return { text: "", imagesDropped: true };
  await canStartWithProvider(ctx, provider, choice.model);
  const timeout = AbortSignal.timeout(o.timeoutMs ?? COMPLETE_DEFAULT_TIMEOUT_MS);
  const signal = o.signal ? AbortSignal.any([o.signal, timeout]) : timeout;
  const content = kept ?? (p.user as string);
  const result = await meteredStream(provider, { workspaceId: ctx.workspaceId, userId: ctx.userId, source: o.source, sourceRef: o.sourceRef, agentId: row.id })(
    model as never,
    { systemPrompt: p.system, messages: [{ role: "user", content, timestamp: now() }] },
    { apiKey, maxTokens, temperature: o.temperature ?? 0, signal, fetch: safeFetch as typeof fetch, ...streamOptionsFor(provider, {}), maxRetries: 0 } as never,
  ).result();
  if (["error", "aborted"].includes(result.stopReason)) throw new Error(result.errorMessage || "模型调用失败");
  const text = result.content
    .filter((c: { type: string }) => c.type === "text")
    .map((c: { type: string; text?: string }) => c.text ?? "")
    .join("");
  return { text, imagesDropped };
}
