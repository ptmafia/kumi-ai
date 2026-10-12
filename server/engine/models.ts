// KumiModels：把工作空间下保存的 provider 资源适配成 pi-ai 的 Models 集合，供 AgentHarness 使用。
//
// 三条来自 spike 实测（见 .superpowers/sdd/2026-09-22-harness-migration-phase1-3/spike-findings.md）
// 的硬约束，任何一条被破坏都会在运行时报错（且未必被单测抓到）：
//   1. Models/Harness 以 `model.provider` 作为查找主键，必须覆盖成 provider 资源的
//      `id`，不能沿用 modelFor() 默认填的协议名——否则会 model_unavailable，且两个
//      同协议的 provider（比如都用 openai-completions 协议的 OpenRouter 与自建
//      vLLM）会用同一个协议名互相覆盖。
//   2. AgentHarnessStreamOptions 没有 fetch 字段，没法从 Harness 一路透传下来，
//      safeFetch 必须在这里、构造 Provider 的 api.stream/streamSimple 闭包时就
//      绑死，不能指望调用方传进来。
//   3. apiKey 只在 ApiKeyAuth.resolve() 闭包里现取现用，绝不写进 Model 对象——
//      Model 会被序列化/日志化，密钥不能进去。
import { createModels, createProvider } from "@earendil-works/pi-ai";
import type {
  ApiKeyAuth,
  Model,
  Models,
  Provider,
} from "@earendil-works/pi-ai";
import {
  stream as openaiStream,
  streamSimple as openaiStreamSimple,
} from "@earendil-works/pi-ai/api/openai-completions";
import {
  stream as anthropicStream,
  streamSimple as anthropicStreamSimple,
} from "@earendil-works/pi-ai/api/anthropic-messages";
import { modelFor } from "../runtime";
import { withMandatoryReasoningRetry } from "./model-retry";
import { withSamplingGuard } from "./sampling";
import { buildBuiltinProvider } from "./catalog";
import { buildKumiProvider } from "../billing/kumi-provider";
import { resources, resourceSecret, type Context } from "../store";
import { llmFetch } from "../network";

// LLM 生成走 safeFetch 的流式模式（llmFetch）：只限连接与空闲，不设总时限，正文上限 32MB——
// 否则超过 60s 的生成会被拦腰截断再整轮重试。
const safeFetch = llmFetch;
import type { Resource } from "../../shared/types";

// Models 里的静态目录条目只是查找用的元数据（contextWindow/cost/baseUrl 等）；
// 单次请求真正用的 maxTokens 由调用方在 streamOptions 里按 agent 配置传入并覆盖
// （参见 server/runtime.ts 里 modelFor() 的调用方式），这里给一个和 agent 默认
// maxTokens 一致的兜底值，不影响实际生成时的用量上限。
const CATALOG_MAX_TOKENS = 4096;

function buildProvider(ctx: Context, providerResource: Resource): Provider {
  // Phase 6：内置目录 provider 整体由 catalog.ts 包装（目录模型 + 工作空间密钥 + safeFetch）。
  if (providerResource.data.protocol === "builtin") return buildBuiltinProvider(ctx, providerResource);
  // 计费 B1：Kumi 模型（平台托管）。硬约束 2 唯一的例外：上游 Key 来自平台环境变量，只在 kumiStream 里现取（server/billing/kumi-catalog.ts）
  if (providerResource.data.protocol === "kumi") return buildKumiProvider(ctx, providerResource);
  const model: Model<any> = {
    ...modelFor(
      providerResource,
      providerResource.data.model,
      CATALOG_MAX_TOKENS,
    ),
    // 硬约束 1：覆盖协议名，改用 provider 资源 id 作为查找主键。
    provider: providerResource.id,
  };
  const apiKeyAuth: ApiKeyAuth = {
    name: providerResource.name,
    // 硬约束 3：apiKey 只在这里现取现用，不落进 model/provider 对象。
    async resolve() {
      const key = await resourceSecret(ctx, providerResource.id);
      return key
        ? { auth: { apiKey: key }, source: "resource-secret" }
        : undefined;
    },
  };
  const isAnthropic = providerResource.data.protocol === "anthropic";
  return createProvider({
    id: providerResource.id,
    name: providerResource.name,
    auth: { apiKey: apiKeyAuth },
    models: [model],
    // 硬约束 2：safeFetch 烘焙进闭包，而不是等 Harness/Models 透传 fetch 选项。
    //
    // withMandatoryReasoningRetry 必须包在最外层（而不是只包 openaiStream）：它要
    // 能用同样的 options 重新走一遍这个带 safeFetch 的闭包，否则重试就绕过了受控
    // 网络出口。旧运行时在 server/runtime.ts 的 streamFor() 里接同一层，两条路径
    // 对强制推理端点的行为因此保持一致。
    // 采样参数自愈层（server/engine/sampling.ts）再包在最外面：新一代模型不接受自定义温度，
    // 能力表里的直接不带，其他模型回 400 后去掉重试一次——重试同样经过带 safeFetch 的闭包。
    api: isAnthropic
      ? {
          "anthropic-messages": {
            stream: withSamplingGuard(
              withMandatoryReasoningRetry((m, c, opts) => anthropicStream(m as any, c, { ...opts, fetch: safeFetch as any })),
            ),
            streamSimple: withSamplingGuard(
              withMandatoryReasoningRetry((m, c, opts) => anthropicStreamSimple(m as any, c, { ...opts, fetch: safeFetch as any })),
            ),
          },
        }
      : {
          "openai-completions": {
            stream: withSamplingGuard(
              withMandatoryReasoningRetry((m, c, opts) => openaiStream(m as any, c, { ...opts, fetch: safeFetch as any })),
            ),
            streamSimple: withSamplingGuard(
              withMandatoryReasoningRetry((m, c, opts) => openaiStreamSimple(m as any, c, { ...opts, fetch: safeFetch as any })),
            ),
          },
        },
  });
}

/** 把当前工作空间下的全部 provider 资源注册成一份 pi-ai Models 集合。 */
export async function createKumiModels(ctx: Context): Promise<Models> {
  const models = createModels();
  for (const providerResource of await resources(ctx, "provider"))
    models.setProvider(buildProvider(ctx, providerResource));
  return models;
}
