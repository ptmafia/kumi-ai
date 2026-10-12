// pi-durable 原型：before_payload 的替代——在 provider 层注入生成参数。不接入任何现有运行路径。
//
// 旧 harness 用 before_payload 钩子按 model.api 改写请求体（server/engine/generation.ts）。pi-durable 没有这个钩子，
// ConversationStreamOptions 也没有 temperature / maxTokens（settings.stream 是全局的，不按会话）。但 pi-ai 1.x 的
// StreamOptions 本身就有 temperature、maxTokens、toolChoice、onPayload，各 API 实现自己负责落到请求体里的正确字段
// （openai-completions 的 max_tokens / max_completion_tokens、anthropic 的 thinking 与 temperature 互斥等），
// 所以只要在 Kumi 自己构造 Provider 的那层闭包（createKumiModels → buildProvider，safeFetch 也绑在这层）
// 包一层，按会话把参数并进 options 即可。
//
// "按会话"靠 options.sessionId：pi-durable 每个 conversation 有持久的 pi.provider 文档（UUIDv7），每次请求
// 作为 sessionId 传给 pi-ai，跨重启、重试、压缩不变。Kumi 在运行开始时读出（或建出）这个 ID，登记
// sessionId → Agent 的生成参数；恢复时同样重新登记。轮数上限不走这里（afterTools / onYield 计数）。
export type GenerationParams = {
  /** null / undefined = 不设，用模型默认值 */
  temperature?: number | null;
  /** ≤0 / undefined = 不设，用模型目录的 maxTokens */
  maxTokens?: number;
  /** 收尾轮禁用工具等（loop-guard 的 tool_choice none） */
  toolChoice?: unknown;
  /** 仍需改写请求体时的出口（例如 Anthropic 历史里有工具块但本轮无工具时补占位工具） */
  onPayload?: (payload: unknown, model: unknown) => unknown;
  /**
   * 不发请求、直接以这条错误结束本次生成（积分不足等请求前拦截）。原型 F 实测：pi-durable 的钩子抛错一律被
   * 报告后吞掉（scheduler hooks.each，fail-open），beforeRequest 抛错拦不住请求，所以拦截必须放在 provider 层。
   * 错误文字不能命中 pi-ai 的可重试模式（retry.ts RETRYABLE_PROVIDER_ERROR_PATTERN），否则会被当成临时错误重试。
   */
  deny?: string;
};

type StreamOptionsLike = {
  sessionId?: string;
  temperature?: number;
  maxTokens?: number;
  toolChoice?: unknown;
  onPayload?: (payload: unknown, model: any) => unknown;
};

import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";

export type GenerationParamsLookup = (sessionId: string | undefined) => GenerationParams | undefined;

/** sessionId → 生成参数的进程内登记表。 */
export class GenerationParamsRegistry {
  private readonly bySession = new Map<string, GenerationParams>();
  set(sessionId: string, params: GenerationParams): void {
    this.bySession.set(sessionId, params);
  }
  delete(sessionId: string): void {
    this.bySession.delete(sessionId);
  }
  readonly lookup: GenerationParamsLookup = (sessionId) => (sessionId ? this.bySession.get(sessionId) : undefined);
}

/** 把查到的参数并进 options；调用方显式给的 options 字段优先（例如压缩请求自己算好的 maxTokens）。 */
export function mergeGenerationParams<O extends StreamOptionsLike>(options: O | undefined, params: GenerationParams | undefined): O | undefined {
  if (!params) return options;
  const out: StreamOptionsLike = { ...(options ?? {}) };
  if (out.temperature === undefined && typeof params.temperature === "number") out.temperature = params.temperature;
  if (out.maxTokens === undefined && typeof params.maxTokens === "number" && params.maxTokens > 0) out.maxTokens = params.maxTokens;
  if (out.toolChoice === undefined && params.toolChoice !== undefined) out.toolChoice = params.toolChoice;
  if (params.onPayload) {
    const inner = out.onPayload;
    const extra = params.onPayload;
    out.onPayload = async (payload, model) => {
      const first = inner ? ((await inner(payload, model)) ?? payload) : payload;
      return (await extra(first, model)) ?? first;
    };
  }
  return out as O;
}

/** 包一层 provider 的 stream / streamSimple。与 withSamplingGuard、withMandatoryReasoningRetry 同一层叠法。 */
export function withGenerationParams<M, C, O extends StreamOptionsLike, R>(
  fn: (model: M, context: C, options?: O) => R,
  lookup: GenerationParamsLookup,
): (model: M, context: C, options?: O) => R {
  return (model, context, options) => {
    const params = lookup(options?.sessionId);
    if (params?.deny) return deniedStream(model as { api?: string; provider?: string; id?: string }, params.deny) as R;
    return fn(model, context, mergeGenerationParams(options, params));
  };
}

/** 不发请求的错误结束：stopReason error、没有用量，pi-durable 把它记成本轮回答并以 model_error 结束运行。 */
function deniedStream(model: { api?: string; provider?: string; id?: string }, reason: string) {
  const stream = createAssistantMessageEventStream();
  const error = {
    role: "assistant" as const,
    content: [],
    api: model.api ?? "",
    provider: model.provider ?? "",
    model: model.id ?? "",
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "error" as const,
    errorMessage: reason,
    timestamp: Date.now(),
  };
  queueMicrotask(() => stream.push({ type: "error", reason: "error", error }));
  return stream;
}
