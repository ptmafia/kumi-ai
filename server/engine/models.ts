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
  MutableModels,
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
import { ApiError, resources, resourceSecret, type Context } from "../store";
import { GenerationParamsRegistry, withProviderLayer, type CreditGate, type MeterSink } from "./durable/generation-params";
import { log } from "../log";
import { translate, type Locale } from "../../shared/i18n/index.ts";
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

function buildProvider(ctx: Context, providerResource: Resource, params?: GenerationParamsRegistry): Provider {
  // Phase 6：内置目录 provider 整体由 catalog.ts 包装（目录模型 + 工作空间密钥 + safeFetch）。
  if (providerResource.data.protocol === "builtin") return buildBuiltinProvider(ctx, providerResource, params);
  // 计费 B1：Kumi 模型（平台托管）。硬约束 2 唯一的例外：上游 Key 来自平台环境变量，只在 kumiStream 里现取（server/billing/kumi-catalog.ts）
  if (providerResource.data.protocol === "kumi") return buildKumiProvider(ctx, providerResource, params);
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
    // pi-durable 迁移：生成参数 / 计量（server/engine/durable/generation-params.ts）再包在采样守卫外面——先并参数、再按能力表去掉。
    // params 为空（旧 harness 的 createKumiModels）时不包，行为与以前相同。
    api: isAnthropic
      ? {
          "anthropic-messages": {
            stream: withProviderLayer(params, withSamplingGuard(
              withMandatoryReasoningRetry((m, c, opts) => anthropicStream(m as any, c, { ...opts, fetch: safeFetch as any })),
            )),
            streamSimple: withProviderLayer(params, withSamplingGuard(
              withMandatoryReasoningRetry((m, c, opts) => anthropicStreamSimple(m as any, c, { ...opts, fetch: safeFetch as any })),
            )),
          },
        }
      : {
          "openai-completions": {
            stream: withProviderLayer(params, withSamplingGuard(
              withMandatoryReasoningRetry((m, c, opts) => openaiStream(m as any, c, { ...opts, fetch: safeFetch as any })),
            )),
            streamSimple: withProviderLayer(params, withSamplingGuard(
              withMandatoryReasoningRetry((m, c, opts) => openaiStreamSimple(m as any, c, { ...opts, fetch: safeFetch as any })),
            )),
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

// ---------------- 工作空间 Models（pi-durable：Harness 是长期对象，Models 也是） ----------------
//
// 每个工作空间一份长期 Models + 一份生成参数登记表（GenerationParamsRegistry）。provider 资源以系统身份读取（全部连接都注册；
// 谁能用哪条连接在选 Agent 模型时按发起人权限判断，与旧路径 resource(ctx, providerId) 一致），密钥仍在每次请求时现取，
// 所以换密钥不用重建。连接增删改（名字、协议、地址、模型、单价……）与平台托管模型清单变化靠「指纹」发现：
// workspaceModels() 每次调用都重读一次连接列表，与上次的指纹比，变了的 setProvider 热替换、没了的 deleteProvider——
// 同一份 Models 对象上就地生效，已打开的 Harness 下一次请求就用新配置。多实例下别的实例改的连接同样在下一次调用时发现。
// invalidateWorkspaceModels() 让下一次调用把全部 provider 重建一遍（例如资产写路径或平台配置变更后主动通知）。

export type WorkspaceModels = {
  readonly workspaceId: string;
  readonly models: MutableModels;
  readonly params: GenerationParamsRegistry;
};

type Entry = WorkspaceModels & { fingerprints: Map<string, string>; syncing?: Promise<void>; dirty: boolean };
const byWorkspace = new Map<string, Entry>();

const systemCtx = (workspaceId: string): Context => ({ workspaceId, userId: "", role: "owner", system: true });
const fingerprint = (r: Resource) => JSON.stringify([r.name, r.updatedAt, r.data]);

/** 工作空间 Models 的计量：写 usage_events（server/billing/meter.ts，与 meteredStream 同一函数） */
const meterSink: MeterSink = async (m) => {
  const { meterModelUsage } = await import("../billing/meter.ts");
  return meterModelUsage({ ...m.meter, providerId: m.providerId, model: m.model, managed: m.managed, usage: m.usage, at: m.at, ...(m.meterKey ? { meterKey: m.meterKey } : {}) });
};

/** 工作空间 Models 的积分闸（Kumi 模型）：canStart（套餐档位、暂停、逾期、余额）不许时返回按语言翻译好的文案 */
function creditGate(workspaceId: string): CreditGate {
  return async (q) => {
    const [{ canStart }, { managedModel }] = await Promise.all([import("../billing/credits.ts"), import("../../shared/billing/models.ts")]);
    const tier = managedModel(q.model)?.tier;
    try {
      await canStart(systemCtx(workspaceId), { managed: true, ...(tier ? { tier } : {}) });
      return undefined;
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      const locale = q.locale ?? "zh";
      const localized = (e as { localized?: (l: Locale) => string }).localized;
      return localized ? localized(locale) : translate(locale, e.source, e.params);
    }
  };
}

async function sync(entry: Entry): Promise<void> {
  const ctx = systemCtx(entry.workspaceId);
  const list = await resources(ctx, "provider");
  const seen = new Set<string>();
  const rebuildAll = entry.dirty;
  entry.dirty = false;
  for (const r of list) {
    seen.add(r.id);
    const fp = fingerprint(r);
    if (!rebuildAll && entry.fingerprints.get(r.id) === fp) continue;
    try {
      entry.models.setProvider(buildProvider(ctx, r, entry.params));
      entry.fingerprints.set(r.id, fp);
    } catch (e) {
      // 一条连接坏了（内置目录里已没有这个 provider 等）不拖垮整个工作空间：去掉它，用到时 model_unavailable
      log.warn("模型连接注册失败", { workspaceId: entry.workspaceId, providerId: r.id, err: e });
      entry.models.deleteProvider(r.id);
      entry.fingerprints.delete(r.id);
    }
  }
  for (const id of [...entry.fingerprints.keys()])
    if (!seen.has(id)) {
      entry.models.deleteProvider(id);
      entry.fingerprints.delete(id);
    }
}

/**
 * 这个工作空间的长期 Models（没有就建），并与当前的连接配置同步（见上）。返回的始终是同一个对象。
 * 并发调用共用同一次同步。
 */
export async function workspaceModels(workspaceId: string): Promise<WorkspaceModels> {
  let entry = byWorkspace.get(workspaceId);
  if (!entry) {
    entry = {
      workspaceId,
      models: createModels(),
      params: new GenerationParamsRegistry({ meter: meterSink, gate: creditGate(workspaceId) }),
      fingerprints: new Map(),
      dirty: false,
    };
    byWorkspace.set(workspaceId, entry);
  }
  const e = entry;
  if (!e.syncing)
    e.syncing = sync(e).finally(() => {
      e.syncing = undefined;
    });
  await e.syncing;
  return { workspaceId: e.workspaceId, models: e.models, params: e.params };
}

/** 下一次 workspaceModels() 把这个工作空间（不传 = 全部）的 provider 全部重建（平台托管模型配置变化等） */
export function invalidateWorkspaceModels(workspaceId?: string): void {
  for (const [id, e] of byWorkspace) if (!workspaceId || id === workspaceId) e.dirty = true;
}

/** 丢掉这个工作空间的 Models（工作空间删除、测试清理）。已经拿到它的 Harness 仍能用旧对象，但不会再同步 */
export function dropWorkspaceModels(workspaceId?: string): void {
  if (workspaceId) byWorkspace.delete(workspaceId);
  else byWorkspace.clear();
}
