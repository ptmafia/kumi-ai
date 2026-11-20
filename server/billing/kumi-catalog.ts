// Kumi 模型（平台托管模型）的目录与上游调用（计划 B1；设计 9.1）。纯函数 + 环境变量，不碰数据库：
// store.ts（资源返回时补全 data.models）与 runtime.ts（modelFor / streamFor）都从这里取，避免与 store 循环依赖。
//
// 硬约束 2（catalog.ts：「凭据只来自工作空间密钥」）唯一的、显式的例外，只对 protocol = "kumi" 生效：
//   - 上游 Key 只从平台环境变量 KUMI_MODEL_KEY_<UPSTREAM> 读，只在发请求的那一刻（kumiStream 闭包里）现取现用；
//   - 不进资源、不进 Model 对象、不进 pi-ai 的认证结果（Models.getAuth 拿到的只是占位串），也就不会被序列化或写进日志；
//   - 出站照旧走 llmFetch（受控网络出口），外层照旧包 withMandatoryReasoningRetry。
import type { Api, ClassifierApi, ClassifierContext, ClassifierModel, ClassifierOptions, ClassifierResult, Model } from "@earendil-works/pi-ai";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import { stream as openaiStream, streamSimple as openaiStreamSimple } from "@earendil-works/pi-ai/api/openai-completions";
import { stream as anthropicStream, streamSimple as anthropicStreamSimple } from "@earendil-works/pi-ai/api/anthropic-messages";
import { stream as responsesStream, streamSimple as responsesStreamSimple } from "@earendil-works/pi-ai/api/openai-responses";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { MANAGED_MODELS, UPSTREAM_BASE_URL, UPSTREAM_KEY_ENV, managedModel, tierEstimate, type KumiModelOption, type ManagedModel, type Upstream } from "../../shared/billing/models.ts";
import { withMandatoryReasoningRetry } from "../engine/model-retry.ts";
import { withSamplingGuard } from "../engine/sampling.ts";
import { llmFetch } from "../network.ts";

/** Models.getAuth 返回的占位凭据：真正的 Key 在 kumiStream 里按模型的上游现取，这个值本身不能用来调用任何上游 */
export const KUMI_AUTH_PLACEHOLDER = "kumi-platform-managed";

/** 平台 Key（空白等于没配）。只有这里和 kumiStream 读它 */
function upstreamKey(u: Upstream): string {
  return String(process.env[UPSTREAM_KEY_ENV[u]] ?? "").trim();
}

/** 已配置的全部平台模型 Key 明文（日志、展示脱敏用：server/log.ts、server/redact.ts、runtime.ts 的 redactSecrets） */
export function platformModelKeys(): string[] {
  return (Object.keys(UPSTREAM_KEY_ENV) as Upstream[]).map(upstreamKey).filter((k) => k.length >= 8);
}

const baseUrlOverride: Partial<Record<Upstream, string>> = {};
/** 测试用：把某个上游换成本地假服务（不调真实模型） */
export function _setUpstreamBaseUrlForTests(u: Upstream, url: string | undefined): void {
  if (url) baseUrlOverride[u] = url;
  else delete baseUrlOverride[u];
}
const upstreamBaseUrl = (u: Upstream) => baseUrlOverride[u] ?? UPSTREAM_BASE_URL[u];

/**
 * 平台托管出图（server/engine/images-gen.ts，设计 2026-11-19 §6）：与托管分类器同一条例外——Key 只在这里现取 KUMI_MODEL_KEY_OPENROUTER，
 * 地址同 OpenRouter 上游（测试可经 _setUpstreamBaseUrlForTests 换成假服务）。没配 Key 时空串
 */
export const hostedImageKey = (): string => upstreamKey("openrouter");
export const hostedImageBaseUrl = (): string => upstreamBaseUrl("openrouter");

/** 已配 Key 的上游的模型（目录顺序） */
export function availableManagedModels(): ManagedModel[] {
  return MANAGED_MODELS.filter((m) => !!upstreamKey(m.upstream));
}

/** 默认模型；它的上游没配 Key 时退到第一个可用的；一个都没有返回 undefined */
export function defaultManagedModel(): ManagedModel | undefined {
  const list = availableManagedModels();
  return list.find((m) => m.default) ?? list[0];
}

/** 推荐的模型（目录里标了 recommended、上游配了 Key）；没配时 undefined */
export function recommendedManagedModel(): ManagedModel | undefined {
  return availableManagedModels().find((m) => m.recommended);
}

/** 这个模型现在能不能用（上游配了 Key） */
export function availableManagedModel(id: string): ManagedModel | undefined {
  return availableManagedModels().find((m) => m.id === id);
}

/** 连接能不能看图片：Kumi 模型按 Agent 选的模型（空 = 默认模型）判断，其他连接看连接上的设置（server/engine/wiring.ts 用） */
export function providerSupportsImages(p: { data?: any }, model?: string): boolean {
  if (p.data?.protocol !== "kumi") return !!p.data?.supportsImages;
  return !!((model && availableManagedModel(model)) || defaultManagedModel())?.images;
}

/** 资源里存的 data（只有 protocol 与可能过期的 model）→ 返回给前端与运行时的完整 data：现算默认模型与可选模型 */
export function kumiResourceData(stored: Record<string, unknown> | null | undefined): Record<string, unknown> {
  const list = availableManagedModels();
  const def = defaultManagedModel();
  const models: KumiModelOption[] = list.map((m) => ({ id: m.id, label: m.label, tier: m.tier, estimate: tierEstimate(m.tier), allowed: true, images: !!m.images, ...(m.recommended ? { recommended: true } : {}) }));
  return {
    ...(stored ?? {}),
    protocol: "kumi",
    baseUrl: "",
    model: def?.id ?? "",
    contextWindow: def?.contextWindow ?? 128000,
    inputCost: 0,
    outputCost: 0,
    cacheRetention: "short",
    supportsReasoning: !!def?.reasoning,
    supportsImages: !!def?.images,
    maxRetries: 2,
    models,
  };
}

/** 上游在 pi-ai 内置目录里的服务商 id：取目录里的 compat / headers（DeepSeek 的推理字段等） */
const PI_PROVIDER: Record<Upstream, string> = { deepseek: "deepseek", openrouter: "openrouter", anthropic: "anthropic", openai: "openai" };
let piModels: Map<string, Model<Api>> | undefined;
function piModel(u: Upstream, upstreamModel: string): Model<Api> | undefined {
  if (!piModels) {
    piModels = new Map();
    const wanted = new Set(Object.values(PI_PROVIDER));
    for (const p of builtinProviders()) if (wanted.has(p.id)) for (const m of p.getModels()) piModels.set(`${p.id}/${m.id}`, m as Model<Api>);
  }
  const pid = PI_PROVIDER[u];
  return piModels.get(`${pid}/${upstreamModel}`) ?? piModels.get(`${pid}/${PI_MODEL_ALIAS[`${pid}/${upstreamModel}`] ?? ""}`);
}
/**
 * pi-ai 目录改过名、但上游 API 仍接受旧名的模型：请求照旧发旧名，compat / 推理字段从目录的新条目取。
 * pi-ai 0.86 把 DeepSeek 目录里的 deepseek-v4-flash 换成了 deepseek-flash（同一个 V4.1 Flash，compat 与思考档位一致）。
 */
const PI_MODEL_ALIAS: Record<string, string> = { "deepseek/deepseek-v4-flash": "deepseek-flash" };

/**
 * 托管模型 → pi-ai Model（查找与计价用的元数据）。id 是 Kumi 的模型 id（agent.model、runs.model、计量都用它），
 * 发请求时 kumiStream 再换成上游模型名。单价从微美元 / 百万 tokens 换成 pi-ai 的美元 / 百万 tokens，runs.cost 因此有意义。
 * 上游没配 Key 时返回 undefined（调用方报错）。
 */
export function kumiModel(id: string, maxTokens: number): Model<Api> | undefined {
  const m = id ? availableManagedModel(id) : defaultManagedModel();
  if (!m) return undefined;
  const base = piModel(m.upstream, m.upstreamModel);
  return {
    ...(base ?? {}),
    id: m.id,
    name: m.label,
    api: m.api,
    provider: "kumi",
    baseUrl: upstreamBaseUrl(m.upstream),
    reasoning: !!m.reasoning,
    input: m.images ? ["text", "image"] : ["text"],
    cost: { input: m.prices.input / 1e6, output: m.prices.output / 1e6, cacheRead: m.prices.cacheRead / 1e6, cacheWrite: m.prices.cacheWrite / 1e6 },
    contextWindow: m.contextWindow,
    maxTokens,
    ...(base?.compat ? {} : m.api === "openai-completions" ? { compat: { supportsStore: false, supportsDeveloperRole: false, maxTokensField: "max_tokens" } } : {}),
  } as Model<Api>;
}

type StreamImpl = (model: any, context: any, options?: any) => any;
/**
 * 上游流函数都包一层采样参数守卫（走查 11 X1，server/engine/sampling.ts）：守卫按传进来的 model.id 查能力表，
 * 这里传的已经是上游模型名（claude-opus-5-5 等），所以包在换名之后、而不是 Kumi 的模型 id 外面。
 * 计量：守卫把首个事件就是 400 的那次吞掉、去掉参数重试，被吞的那次不往外交事件，usage 也全是 0（上游 400 不收费），
 * 所以 harness 的 usage 事件与 meteredStream 都只记成功的那次，不会多记（docs/ARCHITECTURE.md「计费 · 计量」）。
 */
const guard = (impl: StreamImpl): StreamImpl => withSamplingGuard(impl);
const IMPL: Record<ManagedModel["api"], { stream: StreamImpl; streamSimple: StreamImpl }> = {
  "openai-completions": { stream: guard(openaiStream), streamSimple: guard(openaiStreamSimple) },
  "anthropic-messages": { stream: guard(anthropicStream), streamSimple: guard(anthropicStreamSimple) },
  "openai-responses": { stream: guard(responsesStream), streamSimple: guard(responsesStreamSimple) },
};

function errorStream(model: any, message: string) {
  const out = new AssistantMessageEventStream();
  out.push({
    type: "error",
    reason: "error",
    error: {
      role: "assistant",
      content: [],
      api: model?.api,
      provider: model?.provider,
      model: model?.id,
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: "error",
      errorMessage: message,
      timestamp: Date.now(),
    },
  } as any);
  out.end();
  return out;
}

/**
 * Kumi 模型的流函数（harness 的 Provider 与不经 harness 的 streamFor 共用）：按 model.id 找托管模型与上游，
 * 换成上游模型名与地址，Key 现取平台环境变量（调用方传的 apiKey 一律不用），fetch 固定 llmFetch。
 */
export function kumiStream(kind: "stream" | "streamSimple"): StreamImpl {
  return withMandatoryReasoningRetry((model: any, context: any, options?: any) => {
    const m = availableManagedModel(String(model?.id ?? ""));
    if (!m) return errorStream(model, `Kumi 模型「${String(model?.id ?? "")}」暂时不可用`);
    const upstream = { ...model, id: m.upstreamModel, api: m.api, baseUrl: upstreamBaseUrl(m.upstream) };
    const { apiKey: _ignored, ...rest } = options ?? {};
    return IMPL[m.api][kind](upstream, context, { ...rest, apiKey: upstreamKey(m.upstream) || undefined, fetch: llmFetch as typeof fetch });
  });
}

// ---------------------------------------------------------------- 意图判断分类器（平台托管）

/**
 * 平台托管的意图判断分类器（Jev，经 OpenRouter；server/engine/intent-classifier.ts）能不能用：配了 OpenRouter 的平台 Key。
 * 与 Kumi 模型同一条硬约束 2 例外：Key 只在 kumiClassify 里现取，不进 Model 对象、不进日志。
 */
export function managedClassifierAvailable(): boolean {
  return !!upstreamKey("openrouter");
}

/** 平台托管分类器的地址（OpenRouter；测试里可换成本地假服务） */
export const managedClassifierBaseUrl = (): string => upstreamBaseUrl("openrouter");

/** 平台托管分类器的调用：OpenRouter 的 System One 协议，Key 现取 KUMI_MODEL_KEY_OPENROUTER，出站走 llmFetch；调用方传的 apiKey / fetch 一律不用 */
export async function kumiClassify(model: ClassifierModel<ClassifierApi>, context: ClassifierContext, options: ClassifierOptions = {}): Promise<ClassifierResult> {
  const { classify } = await import("@earendil-works/pi-ai/api/typesafe-system-one");
  const key = upstreamKey("openrouter");
  const { apiKey: _ignored, fetch: _fetch, ...rest } = options;
  const { intentAgent } = await import("../engine/intent-classifier.ts");
  const f = ((u: string, init: RequestInit) => llmFetch(u, { ...(init as object), agent: intentAgent })) as typeof fetch;
  const r = await classify({ ...model, api: "typesafe-system-one", baseUrl: upstreamBaseUrl("openrouter") }, context, { ...rest, apiKey: key || undefined, fetch: f });
  if (r.errorMessage && key) r.errorMessage = r.errorMessage.split(key).join("[redacted]");
  return r;
}
