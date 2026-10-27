// 新工作空间「沿用」创建者别的空间正在用的模型（乔布斯评审 P0-2）：与执行服务的「所有工作空间只读继承」同一个思路——
// 新空间里只放一条只读引用（protocol = "inherit" 的模型连接），不复制 API Key、不要人确认、不弹「复制」对话框。
//
// 安全边界：
// - 只引用「创建者自己是所有者」的工作空间里的连接（与复制模型连接 server/provider-copy.ts 同一条规则）；
//   成员、编辑者、别人的空间一律不算——请求头里的当前空间只是「优先选它」的提示，不是授权。
// - 引用里只记来源空间、来源连接与授权人（grantedBy），新空间的库里没有密钥；Key 只在服务端用到时按来源现取（resourceSecret）。
// - 每次用都重新核对：授权人还是来源空间的所有者、还在这个新空间里、来源连接还在且是自带 Key 的普通连接。任何一条不满足就当作不可用
//   （模型连接页写明，Kumi 回到「还没有模型」的引导），不会悄悄换成别的连接。
// - 租户不能经通用接口新建、修改这种连接（store.ts validateResource、api.ts PUT），只能删除（不想再沿用时）。
// - 新空间的脱敏清单里带上被沿用的 Key（server/redact.ts collectWorkspaceSecrets），万一出现在输出里照样遮住。
import { In } from "typeorm";
import { repo } from "./db/data-source.ts";
import { Assets, Memberships, Workspaces } from "./db/entities.ts";
import { msg, translate, type Locale } from "../shared/i18n/index.ts";
import { pickDefaultProvider } from "../shared/default-model.ts";
import type { Resource } from "../shared/types.ts";
import { audit, transaction, type Context } from "./store.ts";

export const INHERIT_PROTOCOL = "inherit";
/** 沿用来的连接名（人话，不写服务商与模型名）：「「演示 · Meta 投放盯盘」在用的模型」 */
export const INHERIT_NAME = msg("「{workspace}」在用的模型");

/** 库里存的引用（只有 id，没有地址、没有 Key） */
/** model：沿用的那条连接上 Kumi 用的模型（来源空间「Kumi 助手」里选的；空 = 连接自己的模型），由来源空间的所有者定，新空间改不了 */
export type InheritRef = { protocol: typeof INHERIT_PROTOCOL; model: string; source: { workspaceId: string; providerId: string }; grantedBy: string };
/** 给运行时与界面的说明（resolveInheritedProviders 把它放在 data.inherited 上） */
/** 不可用时不写来源空间名（安全复核 3）；来源 id、授权人一律不往外给 */
export type InheritedInfo = { workspaceName?: string; available: boolean };

export const isInheritRef = (d: unknown): d is InheritRef => {
  const x = d as Partial<InheritRef> | null | undefined;
  return x?.protocol === INHERIT_PROTOCOL && typeof x.source?.workspaceId === "string" && typeof x.source?.providerId === "string" && typeof x.grantedBy === "string";
};
/** 已解析过的资源（data.inherited 有值）或库里的原始引用 */
export const isInheritedProvider = (r: { kind?: string; data?: unknown } | null | undefined): boolean =>
  !!r && (r.kind === undefined || r.kind === "provider") && (!!(r.data as { inherited?: unknown } | undefined)?.inherited || (r.data as { protocol?: unknown } | undefined)?.protocol === INHERIT_PROTOCOL);

const sysCtx = (workspaceId: string): Context => ({ workspaceId, userId: "", role: "owner", system: true });
const isOwnerOf = async (userId: string, workspaceId: string) => !!userId && (await repo(Memberships).existsBy({ userId, workspaceId, role: "owner" }));
const workspaceName = async (id: string) => (await repo(Workspaces).findOne({ where: { id }, select: { id: true, name: true } }))?.name ?? "";

/** 能被沿用的连接：自带 Key 的普通连接（平台托管的「Kumi 模型」每个空间各有一条，不用沿用；沿用来的不再转手） */
const usable = (p: Resource | null | undefined): p is Resource => {
  const proto = (p?.data as { protocol?: unknown } | undefined)?.protocol;
  return !!p && p.kind === "provider" && proto !== "kumi" && proto !== INHERIT_PROTOCOL && !(p.data as { inherited?: unknown }).inherited && !!p.hasSecret;
};

/** 来源连接（按授权人的权限读：授权人看不到的连接不算）；不满足任何一条时返回 null */
async function sourceFor(ref: InheritRef, targetWorkspaceId: string): Promise<Resource | null> {
  if (ref.source.workspaceId === targetWorkspaceId) return null;
  if (!(await isOwnerOf(ref.grantedBy, ref.source.workspaceId))) return null;
  // 安全复核 2：授权人还得是新空间的所有者——转让所有权、被降成编辑者后，别人不能继续用他另一个空间的 Key
  if (!(await isOwnerOf(ref.grantedBy, targetWorkspaceId))) return null;
  const { getAsset } = await import("./assets/repo.ts");
  const { toResource } = await import("./store.ts");
  const a = await getAsset({ workspaceId: ref.source.workspaceId, userId: ref.grantedBy, role: "owner" }, ref.source.providerId, { kinds: ["provider"] }).catch(() => null);
  const src = a ? toResource(a) : null;
  return usable(src) ? src : null;
}

/**
 * 沿用连接锁定来源连接的模型（安全复核 2）：Agent、「Kumi 助手」里填的别的模型一律忽略——否则编辑者可以借别人的 Key 用更贵的模型。
 * 普通连接照旧用调用方给的（空 = 连接自己的模型）。server/runtime.ts modelFor 与 kumi-run 的 ensureAgentModel 都经过它。
 */
export function lockedModelId(provider: { data?: unknown }, wanted: string | undefined): string {
  const d = provider.data as { inherited?: unknown; model?: unknown } | undefined;
  if (d?.inherited) return String(d.model ?? "");
  return wanted || String(d?.model ?? "");
}

/** 一键沿用的候选按「用户 + 空间」缓存 60 秒（安全复核 5：bootstrap 不每次扫一遍他管着的空间）；沿用 / 建空间后失效 */
const CANDIDATE_TTL_MS = 60_000;
const candidateCache = new Map<string, { at: number; value: Promise<InheritCandidate | null> }>();
export function inheritCandidateCached(userId: string, targetWorkspaceId: string): Promise<InheritCandidate | null> {
  const k = userId + "|" + targetWorkspaceId;
  const hit = candidateCache.get(k);
  if (hit && Date.now() - hit.at < CANDIDATE_TTL_MS) return hit.value;
  if (candidateCache.size > 1000) for (const [key, v] of candidateCache) if (Date.now() - v.at >= CANDIDATE_TTL_MS) candidateCache.delete(key);
  const value = inheritCandidate(userId, targetWorkspaceId, null).catch(() => null);
  candidateCache.set(k, { at: Date.now(), value });
  return value;
}
/** 这个用户（不传 = 全部）的候选缓存作废 */
export function forgetInheritCandidates(userId?: string): void {
  for (const k of [...candidateCache.keys()]) if (!userId || k.startsWith(userId + "|")) candidateCache.delete(k);
}

/** 原始引用（读库，不看权限）：这个资产不是沿用来的连接时返回 null */
async function refOf(workspaceId: string, assetId: string): Promise<InheritRef | null> {
  const { getAsset } = await import("./assets/repo.ts");
  const a = await getAsset(sysCtx(workspaceId), assetId, { kinds: ["provider"] }).catch(() => null);
  return a && isInheritRef(a.data) ? (a.data as InheritRef) : null;
}

/** 运行时用的 Key：引用还有效时取来源连接的 Key，否则空串（= 没有 Key） */
export async function inheritedSecret(workspaceId: string, assetId: string): Promise<string> {
  const ref = await refOf(workspaceId, assetId);
  if (!ref) return "";
  const src = await sourceFor(ref, workspaceId);
  if (!src) return "";
  const { assetSecret } = await import("./assets/repo.ts");
  return assetSecret(sysCtx(ref.source.workspaceId), src.id).catch(() => "");
}

/** 脱敏用：这个工作空间沿用的全部 Key（不看引用是否还有效——多遮不漏遮） */
export async function inheritedSecretsOf(workspaceId: string): Promise<string[]> {
  return (await inheritedSecretSources(workspaceId)).map((x) => x.key);
}

/** 同上，带来源空间（server/redact.ts 记下「谁沿用了谁」：来源换 Key 时一起刷新沿用它的空间，安全复核 4） */
export async function inheritedSecretSources(workspaceId: string): Promise<{ key: string; sourceWorkspaceId: string }[]> {
  const rows = await repo(Assets).find({ where: { workspaceId, kind: "provider" }, select: { id: true, summary: true } });
  const out: { key: string; sourceWorkspaceId: string }[] = [];
  const { getAsset, assetSecret } = await import("./assets/repo.ts");
  for (const r of rows) {
    if (!String(r.summary ?? "").includes(`"protocol":"${INHERIT_PROTOCOL}"`)) continue;
    const a = await getAsset(sysCtx(workspaceId), r.id, { kinds: ["provider"] }).catch(() => null);
    if (!a || !isInheritRef(a.data)) continue;
    const ref = a.data as InheritRef;
    const key = await assetSecret(sysCtx(ref.source.workspaceId), ref.source.providerId).catch(() => "");
    if (key) out.push({ key, sourceWorkspaceId: ref.source.workspaceId });
  }
  return out;
}

/**
 * 列出 / 读取资源时把沿用来的连接解析成可用的样子（store.ts withKumiAccess 里调用，resource()、resources()、bootstrap 都经过它）：
 * data = 来源连接的协议、模型与参数 + inherited（来源空间名、是否可用）；hasSecret = 引用有效。原始引用里的 id 不往外给。
 */
export async function resolveInheritedProviders(list: Resource[]): Promise<Resource[]> {
  if (!list.some((r) => r.kind === "provider" && isInheritRef(r.data))) return list;
  const out: Resource[] = [];
  for (const r of list) {
    if (r.kind !== "provider" || !isInheritRef(r.data)) {
      out.push(r);
      continue;
    }
    const ref = r.data as InheritRef;
    const src = await sourceFor(ref, r.workspaceId);
    const inherited: InheritedInfo = src ? { workspaceName: await workspaceName(ref.source.workspaceId), available: true } : { available: false };
    out.push({ ...r, data: src ? { ...(src.data as object), ...(ref.model ? { model: ref.model } : {}), inherited } : { protocol: INHERIT_PROTOCOL, model: "", inherited }, hasSecret: !!src });
  }
  return out;
}

/** 资产接口（GET /assets/:id）给的明细：原始引用换成和列表一样的人话形状（安全复核 3） */
export async function publicInheritData(workspaceId: string, raw: unknown): Promise<unknown> {
  if (!isInheritRef(raw)) return raw;
  const src = await sourceFor(raw, workspaceId);
  const inherited: InheritedInfo = src ? { workspaceName: await workspaceName(raw.source.workspaceId), available: true } : { available: false };
  return { protocol: INHERIT_PROTOCOL, model: "", inherited };
}

export type InheritCandidate = { workspaceId: string; workspaceName: string; providerId: string; /** 锁定的模型（空 = 连接自己的模型） */ model?: string };

/**
 * 能沿用的模型（userId 是所有者的其他工作空间里的自带 Key 连接）。prefer（发起请求时所在的空间）排第一，其余按工作空间创建时间从新到旧。
 * prefer 不是 userId 当所有者的空间时直接忽略。挑哪一条（fix/sp-speed-model：本体实测里新空间悄悄沿用了 gemini-2.5-flash，
 * 而创建者自己的 Kumi 用的是 Claude Sonnet 5.5——沿用的是那个空间的「工作空间默认」，不是 Kumi 在用的）：
 *   1. 够 Kumi 推荐水平的（shared/billing/models.ts meetsRecommended）：先看那个空间 Kumi 在用的，再看那个空间别的连接；
 *   2. 都没有时：那个空间 Kumi 正在用的（「Kumi 助手」里选的连接与模型；没选就是工作空间默认）。
 */
export async function inheritCandidate(userId: string, targetWorkspaceId: string, prefer?: string | null): Promise<InheritCandidate | null> {
  if (!userId) return null;
  const owned = (await repo(Memberships).find({ where: { userId, role: "owner" }, select: { workspaceId: true } })).map((m) => m.workspaceId).filter((id) => id !== targetWorkspaceId);
  if (!owned.length) return null;
  // 只看最近建的 50 个（安全复核 5：管着很多空间的人不至于每次扫几百个）；发起时所在的空间总在里面
  const scan = [...new Set([...(prefer && owned.includes(prefer) ? [prefer] : []), ...owned])];
  const rows = (await repo(Workspaces).find({ where: { id: In(scan.slice(0, 500)) }, select: { id: true, name: true, createdAt: true } }))
    .sort((a, b) => Number(b.createdAt) - Number(a.createdAt))
    .filter((w, i) => w.id === prefer || i < 50);
  const ws = rows.sort((a, b) => (a.id === prefer ? -1 : b.id === prefer ? 1 : Number(b.createdAt) - Number(a.createdAt)));
  const { resources } = await import("./store.ts");
  const { storedDefaultProviderId } = await import("./default-model.ts");
  const { assistantSettings } = await import("./engine/kumi.ts");
  const { meetsRecommended } = await import("../shared/billing/models.ts");
  /** 一条连接加上模型（空 = 连接自己的）→ 候选；那个空间自己也是沿用来的：直接引用最初那一条（授权同样要求 userId 是那里的所有者） */
  const toCandidate = async (w: { id: string; name: string }, p: Resource, model: string): Promise<InheritCandidate | null> => {
    if (isInheritedProvider(p)) {
      if (!p.hasSecret) return null;
      const ref = await refOf(w.id, p.id);
      if (!ref || ref.source.workspaceId === targetWorkspaceId || !(await isOwnerOf(userId, ref.source.workspaceId))) return null;
      const m = model || ref.model;
      return { workspaceId: ref.source.workspaceId, workspaceName: await workspaceName(ref.source.workspaceId), providerId: ref.source.providerId, ...(m ? { model: m } : {}) };
    }
    return usable(p) ? { workspaceId: w.id, workspaceName: w.name, providerId: p.id, ...(model ? { model } : {}) } : null;
  };
  const modelOf = (p: Resource, model: string) => model || String((p.data as { model?: unknown } | undefined)?.model ?? "");
  const looked: { w: (typeof ws)[number]; kumi: { p: Resource; model: string } | null; providers: Resource[] }[] = [];
  for (const w of ws) {
    const providers = await resources({ workspaceId: w.id, userId, role: "owner" }, "provider").catch(() => [] as Resource[]);
    const set = await assistantSettings(w.id).catch(() => null);
    const chosen = set?.providerId ? providers.find((p) => p.id === set.providerId) : undefined;
    const def = chosen ?? pickDefaultProvider(providers, await storedDefaultProviderId(w.id));
    looked.push({ w, kumi: def ? { p: def, model: chosen ? (set?.model ?? "") : "" } : null, providers });
  }
  // 1. 够推荐水平的：那个空间 Kumi 在用的优先，其次别的连接
  for (const { w, kumi, providers } of looked) {
    const list = [...(kumi ? [kumi] : []), ...providers.filter((p) => p.id !== kumi?.p.id).map((p) => ({ p, model: "" }))];
    for (const x of list) {
      if (meetsRecommended(modelOf(x.p, x.model)) !== true) continue;
      const c = await toCandidate(w, x.p, x.model);
      if (c) return c;
    }
  }
  // 2. Kumi 在那个空间正在用的
  for (const { w, kumi } of looked) {
    if (!kumi) continue;
    const c = await toCandidate(w, kumi.p, kumi.model);
    if (c) return c;
  }
  return null;
}

/**
 * 给 ctx 的工作空间沿用一条模型（新建工作空间时自动调用；「还没有模型」提示里的一键沿用也走这里）。
 * ctx 必须是这个空间的所有者、登录用户。已经有沿用来的连接时直接返回它；找不到能沿用的返回 null。
 * 这个空间还没有可用的默认模型时设为默认（与「Kumi 模型」连接同一条规则，不替用户换掉已有的默认）。
 */
export async function inheritModel(ctx: Context, locale: Locale, prefer?: string | null): Promise<Resource | null> {
  if (ctx.role !== "owner" || ctx.apiKeyId || ctx.system || !ctx.userId) return null;
  const cand = await inheritCandidate(ctx.userId, ctx.workspaceId, prefer);
  if (!cand) return null;
  const { createAsset } = await import("./assets/repo.ts");
  const { lockTree } = await import("./assets/paths.ts");
  const { resources } = await import("./store.ts");
  const name = translate(locale, INHERIT_NAME, { workspace: cand.workspaceName });
  const { id, created } = await transaction(async () => {
    await lockTree(ctx.workspaceId);
    const rows = await repo(Assets).find({ where: { workspaceId: ctx.workspaceId, kind: "provider" }, select: { id: true, summary: true, deletedAt: true } });
    const existing = rows.find((r) => !r.deletedAt && String(r.summary ?? "").includes(`"protocol":"${INHERIT_PROTOCOL}"`));
    if (existing) return { id: existing.id, created: false };
    const ref: InheritRef = { protocol: INHERIT_PROTOCOL, model: cand.model ?? "", source: { workspaceId: cand.workspaceId, providerId: cand.providerId }, grantedBy: ctx.userId };
    // 工作空间成员都能用（与「Kumi 模型」连接一样全员可见）；所有者是授权人
    const a = await createAsset(ctx, "provider", name, ref, { visibility: "view" });
    return { id: a.id, created: true };
  });
  const list = await resources(ctx, "provider");
  const mine = list.find((p) => p.id === id) ?? null;
  if (created && mine) {
    const { storedDefaultProviderId, setDefaultProviderId } = await import("./default-model.ts");
    if (!pickDefaultProvider(list.filter((p) => p.id !== id && p.hasSecret), await storedDefaultProviderId(ctx.workspaceId))) await setDefaultProviderId(ctx.workspaceId, id);
    forgetInheritCandidates(ctx.userId);
    await audit(ctx, "provider.inherit", id, { sourceWorkspaceId: cand.workspaceId, sourceId: cand.providerId });
    await audit({ ...ctx, workspaceId: cand.workspaceId }, "provider.inherited_by", cand.providerId, { targetWorkspaceId: ctx.workspaceId, targetId: id });
    const { invalidateWorkspaceSecrets } = await import("./redact.ts");
    invalidateWorkspaceSecrets(ctx.workspaceId);
  }
  return mine;
}
