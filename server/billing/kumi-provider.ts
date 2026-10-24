// 「Kumi 模型」连接（计划 B1、§0.2 第 4、5 条；设计 9.1）：每个工作空间一条 protocol = "kumi" 的 provider 资产。
// 平台至少配了一个托管模型时，新建工作空间（server/seed.ts）与服务启动（ensureKumiConnections）给缺的工作空间建；
// 平台一个都没配（本地开发、测试）时什么都不做，行为与以前一样（演示模型）。迁移里拿不到平台配置，所以不在迁移里建。
//
// 租户不能新建、修改、删除、设密钥这条连接（store.ts 的 validateResource、assets/repo.ts 的写路径守卫）；
// 资源里只存 { protocol: "kumi" }，可选模型、默认模型在读的时候按当前平台配置现算（kumi-catalog.ts 的 kumiResourceData）。
import { createProvider, type Model, type Provider } from "@earendil-works/pi-ai";
import { repo } from "../db/data-source.ts";
import { Assets, Memberships, Users, Workspaces } from "../db/entities.ts";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { createAsset } from "../assets/repo.ts";
import { lockTree } from "../assets/paths.ts";
import { pickDefaultProvider } from "../../shared/default-model.ts";
import { resources, transaction, type Context } from "../store.ts";
import type { Resource } from "../../shared/types.ts";
import { KUMI_AUTH_PLACEHOLDER, availableManagedModels, kumiModel, kumiStream } from "./kumi-catalog.ts";
import { log } from "../log.ts";
import { withProviderLayer, type GenerationParamsRegistry } from "../engine/durable/generation-params.ts";

export { availableManagedModels, defaultManagedModel, kumiModel, kumiStream, platformModelKeys } from "./kumi-catalog.ts";

/** 连接名（§D）：Kumi models / Kumi モデル */
export const KUMI_CONNECTION_NAME = msg("Kumi 模型");
const CATALOG_MAX_TOKENS = 4096;

export const isKumiProvider = (p: { data?: unknown } | null | undefined): boolean => (p?.data as { protocol?: string } | undefined)?.protocol === "kumi";

/**
 * protocol = kumi 的资源 → pi-ai Provider（server/engine/models.ts 的 buildProvider 调用）。
 * getModels：可选的托管模型（上游配了 Key 的），provider 字段 = 资源 id（硬约束 1）；
 * auth：只返回占位串（resolve 拿不到「这次请求是哪个模型」，真正的 Key 由 kumiStream 按模型的上游现取），平台一个都没配时为未配置；
 * stream / streamSimple：三种上游 API 都注册同一个 kumiStream（内含 llmFetch、强制推理重试与采样守卫）。
 * params（工作空间 Models，pi-durable）：外面再包生成参数、积分闸与计量（managed，server/engine/durable/generation-params.ts）。
 */
export function buildKumiProvider(_ctx: Context, resource: Resource, params?: GenerationParamsRegistry): Provider {
  const models = availableManagedModels()
    .map((m) => kumiModel(m.id, CATALOG_MAX_TOKENS))
    .filter((m): m is Model<any> => !!m)
    .map((m) => ({ ...m, provider: resource.id }));
  const fns = {
    stream: withProviderLayer(params, kumiStream("stream"), { managed: true }),
    streamSimple: withProviderLayer(params, kumiStream("streamSimple"), { managed: true }),
  };
  return createProvider({
    id: resource.id,
    name: resource.name,
    auth: {
      apiKey: {
        name: resource.name,
        async resolve() {
          return availableManagedModels().length ? { auth: { apiKey: KUMI_AUTH_PLACEHOLDER }, source: "kumi-platform" } : undefined;
        },
      },
    },
    models,
    api: { "openai-completions": fns, "anthropic-messages": fns, "openai-responses": fns } as any,
  });
}

/** 这个工作空间已有的 Kumi 模型连接（按资产摘要里的 protocol 找，不看权限） */
async function kumiAssetIds(workspaceIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!workspaceIds.length) return out;
  for (let i = 0; i < workspaceIds.length; i += 500) {
    const rows = await repo(Assets)
      .createQueryBuilder("a")
      .select(["a.id", "a.workspaceId"])
      .where("a.workspaceId IN (:...ws)", { ws: workspaceIds.slice(i, i + 500) })
      .andWhere("a.kind = 'provider'")
      .andWhere("a.summary LIKE :p", { p: '%"protocol":"kumi"%' })
      .getMany();
    for (const r of rows) out.set(r.workspaceId, r.id);
  }
  return out;
}

async function ownerLocale(workspaceId: string): Promise<Locale> {
  const m = await repo(Memberships).findOne({ where: { workspaceId, role: "owner" }, select: { userId: true } });
  const u = m ? await repo(Users).findOne({ where: { id: m.userId }, select: { id: true, locale: true } }) : null;
  return u?.locale === "en" || u?.locale === "ja" ? u.locale : "zh";
}

/**
 * 给这个工作空间建「Kumi 模型」连接（已有就返回已有的）；工作空间还没有可用的默认模型（没设、也没有有密钥的连接）时设成默认。
 * 平台一个托管模型都没配时返回 null。同一工作空间并发调用只建一条（锁工作空间行 + 锁内再查）。
 */
export async function ensureKumiConnection(ctx: Context, o: { locale?: Locale } = {}): Promise<Resource | null> {
  return (await ensureOne(ctx.workspaceId, o.locale)).resource;
}

async function ensureOne(workspaceId: string, locale?: Locale): Promise<{ resource: Resource | null; created: boolean }> {
  if (!availableManagedModels().length) return { resource: null, created: false };
  const sys: Context = { workspaceId, userId: "", role: "owner", system: true };
  const name = translate(locale ?? (await ownerLocale(workspaceId)), KUMI_CONNECTION_NAME);
  const { assetId, created } = await transaction(async () => {
    await lockTree(workspaceId);
    const existing = (await kumiAssetIds([workspaceId])).get(workspaceId);
    if (existing) return { assetId: existing, created: false };
    const a = await createAsset(sys, "provider", name, { protocol: "kumi", model: "" });
    return { assetId: a.id, created: true };
  });
  const list = await resources(sys, "provider");
  const mine = list.find((p) => p.id === assetId) ?? null;
  if (created && mine) {
    const { storedDefaultProviderId, setDefaultProviderId } = await import("../default-model.ts");
    const stored = await storedDefaultProviderId(workspaceId);
    const others = list.filter((p) => p.id !== assetId);
    // 「没有默认模型」= 没设过（或设的已删）且没有别的有密钥的连接（否则今天的默认是那一条，不替用户换）
    if (!pickDefaultProvider(others, stored)) await setDefaultProviderId(workspaceId, assetId);
  }
  return { resource: mine, created };
}

/** 服务启动时：给缺「Kumi 模型」连接的工作空间补建（幂等；平台一个托管模型都没配时什么都不做）。返回新建的条数 */
export async function ensureKumiConnections(): Promise<number> {
  if (!availableManagedModels().length) return 0;
  const all = (await repo(Workspaces).find({ select: { id: true } })).map((w) => w.id);
  const have = await kumiAssetIds(all);
  let n = 0;
  for (const id of all.filter((w) => !have.has(w))) {
    // 还没有成员的工作空间（建到一半）跳过：连接的所有者是工作空间所有者
    if (!(await repo(Memberships).existsBy({ workspaceId: id, role: "owner" }))) continue;
    try {
      if ((await ensureOne(id)).created) n++;
    } catch (e) {
      log.warn("补建 Kumi 模型连接失败", { workspaceId: id, err: e });
    }
  }
  if (n) log.info("已补建 Kumi 模型连接", { count: n });
  return n;
}

