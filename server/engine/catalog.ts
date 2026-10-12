// pi-ai 内置 provider 目录接入（spec §4 Phase 6，protocol: "builtin"）。
//
// 之前模型层只认 openai-completions / anthropic-messages 两个协议，用户要手填 baseUrl、
// contextWindow、价格。pi-ai 自带 39 个 provider 的目录（`providers/all`）：每个模型的
// api / baseUrl / contextWindow / maxTokens / cost / input / reasoning 都是现成的。
//
// 三条硬约束（与 server/engine/models.ts 顶部的三条同源）：
//   1. Models 以 model.provider 为查找主键——包装后 provider.id 与每个模型的 provider 字段
//      都换成 provider **资源 id**，同一内置 provider 可以在一个工作空间里配多份（不同 key）。
//   2. 凭据只来自工作空间密钥。内置 provider 自带的 resolve 会回落到进程环境变量
//      （ANTHROPIC_API_KEY 等）——SaaS 下那是运营方的 key，绝不能给租户用，所以整个
//      auth 换掉，不调用原 resolve。
//   3. 所有出站请求走 safeFetch（受控网络出口）：stream / streamSimple / fetchDeferred 都
//      包一层把 fetch 塞进 options。
import {
  builtinProviders,
  getBuiltinProviders,
} from "@earendil-works/pi-ai/providers/all";
import type { Api, Model, Provider } from "@earendil-works/pi-ai";
import { withMandatoryReasoningRetry } from "./model-retry";
import { withSamplingGuard } from "./sampling";
import { withProviderLayer, type GenerationParamsRegistry } from "./durable/generation-params";
import { resourceSecret, type Context } from "../store";
import { llmFetch, safeFetch } from "../network";
import type { Resource } from "../../shared/types";

export type CatalogModel = {
  id: string;
  name: string;
  api: string;
  contextWindow: number;
  maxTokens: number;
  reasoning: boolean;
  input: string[];
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
};
export type CatalogProvider = { id: string; name: string; models: CatalogModel[] };

/**
 * 终审 C4：只放行"实现真的用 options.fetch、且只需要一把 API Key"的 API 家族。pi-ai 0.85.1 里：
 *   - google-generative-ai / google-vertex 注入自定义 fetch 会直接抛 "Custom fetch is not supported"；
 *   - bedrock-converse-stream 走 AWS SDK，完全不用 options.fetch，且从进程环境读 region / profile；
 *   - azure-openai-responses 的 endpoint 来自运营方的 AZURE_OPENAI_* 环境变量；
 *   - openai-codex-responses 是 OAuth 订阅。
 * 不在白名单的模型不进目录，租户也就配不出一条绕过 safeFetch 或用到运营方环境变量的连接。
 */
export const ALLOWED_BUILTIN_APIS: ReadonlySet<string> = new Set([
  "anthropic-messages",
  "openai-completions",
  "openai-responses",
  "mistral-conversations",
]);
/** 即便 api 在白名单也要整体排除的 provider：需要 OAuth 令牌交换、或从进程环境变量取账号 / 端点。 */
export const EXCLUDED_BUILTIN_PROVIDERS: ReadonlySet<string> = new Set([
  "github-copilot", // OAuth 设备流换 token，API Key 用不了
  "cloudflare-ai-gateway", // account id / gateway 从 CLOUDFLARE_* 环境变量来
  "cloudflare-workers-ai",
  "radius", // 目录里没有模型
  // pi-ai 1.0.3 起 azure-openai-responses 改名 azure，并且也提供 openai-completions 模型（会通过上面的 api 白名单），
  // 但 endpoint / 部署名来自运营方的 AZURE_OPENAI_* 环境变量——租户不能用，整体排除（pi 1.x 迁移，原型批）
  "azure",
]);

let cache: { providers: Provider[]; catalog: CatalogProvider[] } | undefined;
function loaded() {
  if (!cache) {
    const providers = builtinProviders()
      .filter((p) => !EXCLUDED_BUILTIN_PROVIDERS.has(p.id))
      .filter((p) => p.getModels().some((m) => ALLOWED_BUILTIN_APIS.has(m.api)));
    const catalog = providers.map((p) => ({
      id: p.id,
      name: p.name,
      models: p.getModels().filter((m) => ALLOWED_BUILTIN_APIS.has(m.api)).map((m) => ({
        id: m.id,
        name: m.name,
        api: m.api,
        contextWindow: m.contextWindow,
        maxTokens: m.maxTokens,
        reasoning: !!m.reasoning,
        input: [...m.input],
        cost: { ...m.cost },
      })),
    }));
    cache = { providers, catalog };
  }
  return cache;
}

/** 给前端选择用的目录（不含流函数等运行时对象）。 */
export function builtinCatalog(): CatalogProvider[] {
  return loaded().catalog;
}

export function isBuiltinProvider(id: unknown): id is string {
  return typeof id === "string" && (getBuiltinProviders() as string[]).includes(id) && loaded().providers.some((p) => p.id === id);
}

/** 目录里的原始 Model 对象（含 baseUrl / compat 等运行时字段）。 */
export function builtinModel(providerId: string, modelId: string): Model<Api> | undefined {
  const p = loaded().providers.find((x) => x.id === providerId);
  return p?.getModels().find((m) => m.id === modelId && ALLOWED_BUILTIN_APIS.has(m.api)) as Model<Api> | undefined;
}

function baseProvider(providerId: string): Provider {
  const p = loaded().providers.find((x) => x.id === providerId);
  if (!p) throw Object.assign(new Error(`内置目录里没有 provider「${providerId}」`), { status: 400 });
  return p;
}

type StreamImpl = (model: any, context: any, options?: any) => any;
/** 出站 fetch：生产恒为 llmFetch（safeFetch 的流式模式：无总时限 + 空闲时限）；测试用 _setOutboundFetchForTests 换成记录用的假 fetch 验证"每个 provider 都经它出站"。 */
let outboundFetch: typeof safeFetch = llmFetch;
export function _setOutboundFetchForTests(f: typeof safeFetch | undefined) {
  outboundFetch = f ?? llmFetch;
}
const withSafeFetch = (impl: StreamImpl): StreamImpl => (model, context, options) =>
  impl(model, context, { ...options, fetch: (input: any, init?: any) => outboundFetch(input, init) });

/** 连接测试用：这个内置 provider 的 streamSimple（已注入 safeFetch 与强制推理重试）。 */
export function builtinStreamSimple(providerId: string): StreamImpl {
  const base = baseProvider(providerId);
  return withSamplingGuard(withMandatoryReasoningRetry(withSafeFetch((m, c, o) => base.streamSimple.call(base, m, c, o))));
}

/** 把 protocol=builtin 的 provider 资源包装成 pi-ai Provider，供 createKumiModels 注册。 */
export function buildBuiltinProvider(ctx: Context, providerResource: Resource, params?: GenerationParamsRegistry): Provider {
  const base = baseProvider(providerResource.data.builtinProvider);
  const resourceId = providerResource.id;
  // 采样参数自愈层（server/engine/sampling.ts）：重试经过同一个带 safeFetch 的闭包。
  // 工作空间 Models（pi-durable）再在外面包生成参数 / 计量（server/engine/durable/generation-params.ts）
  const stream = withProviderLayer(params, withSamplingGuard(withMandatoryReasoningRetry(withSafeFetch((m, c, o) => base.stream.call(base, m, c, o)))));
  const streamSimple = withProviderLayer(
    params,
    withSamplingGuard(withMandatoryReasoningRetry(withSafeFetch((m, c, o) => base.streamSimple.call(base, m, c, o)))),
  );
  const wrapped: Provider = {
    ...base,
    id: resourceId,
    name: providerResource.name,
    auth: {
      apiKey: {
        name: providerResource.name,
        // 硬约束 2：只看工作空间密钥；没有就是"未配置"（Models.getAuth 返回 undefined）。
        async resolve() {
          const key = await resourceSecret(ctx, resourceId);
          return key ? { auth: { apiKey: key }, source: "resource-secret" } : undefined;
        },
      },
    },
    getModels: () => base.getModels().filter((m) => ALLOWED_BUILTIN_APIS.has(m.api)).map((m) => ({ ...m, provider: resourceId })),
    stream: stream as Provider["stream"],
    streamSimple: streamSimple as Provider["streamSimple"],
    ...(base.fetchDeferred
      ? {
          fetchDeferred: ((m: any, h: any, o: any) =>
            base.fetchDeferred!.call(base, m, h, { ...o, fetch: (i: any, init?: any) => outboundFetch(i, init) })) as Provider["fetchDeferred"],
        }
      : {}),
    ...(base.cancelDeferred
      ? { cancelDeferred: ((m: any, h: any, o: any) => base.cancelDeferred!.call(base, m, h, { ...o, fetch: (i: any, init?: any) => outboundFetch(i, init) })) as Provider["cancelDeferred"] }
      : {}),
  };
  // 动态 provider 的 refreshModels/filterModels 若引用 this，用 call 绑回原对象
  if (base.refreshModels) wrapped.refreshModels = (c) => base.refreshModels!.call(base, c);
  if (base.filterModels) wrapped.filterModels = (ms, cred) => base.filterModels!.call(base, ms, cred);
  return wrapped;
}
