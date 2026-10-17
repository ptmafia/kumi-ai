// 复制模型连接到调用者管理的另一个工作空间（与系统集成的复制 server/integrations/copy.ts 同一套规则）。
// 新工作空间没接模型时 Kumi 只能回示例话术；同一个人管着几个空间时，用它把已经在用的模型连接连同 API Key 复制过去，不用再找一遍 Key。
// - 源和目标都必须是调用者为所有者的工作空间，而且不是同一个；只接受登录用户（API Key 不行）；不在目标里与不是所有者同一句话。
// - 平台托管的「Kumi 模型」不能复制：每个工作空间按平台配置自动生成一条。
// - 定义与新建 / 修改同一套校验（validateResource + validateUrl：地址私网保护等），不能借复制绕过；不过就 400，什么都不建。
// - API Key 可能是别的所有者填的：带走前要调用者明确确认（confirmCredentials），复制后给源空间的其他所有者发站内通知（不含 Key）。
// - Key 只在服务端内存里解密，写目标时由 createAsset 用主密钥重新加密（新的随机 IV、独立的行）；绝不进响应、日志、审计、错误；返回文案再过一遍脱敏。
// - 新建在一个事务里：锁目标工作空间后再算名称（重名换成「名称 (2)」），并发复制不会撞名。
// - 事务之后在目标里用存好的那一份做一次连接测试（与「测试」同一条路径），结果用人话返回。
// - 「复制后设为默认」（makeDefault）：只有连接测试通过才设——目标的默认模型与「Kumi 助手」用的模型都换成它（一个事务）；没通过就不动，免得 Kumi 用不了。
// - 审计：源 provider.copy_out；目标 resource.create（copiedFrom）与 provider.copy_in；设为默认时目标另有 settings.defaultModel 与 assistant.settings.update。
import { repo } from "./db/data-source.ts";
import { Assets, Memberships, Workspaces } from "./db/entities.ts";
import { msg, translate, type Locale, type Params } from "../shared/i18n/index.ts";
import { addResource, ApiError, audit, fail, requireInteractive, requireOwner, resource, resourceSecret, transaction, validateResource, type Context } from "./store";
import { lockTree } from "./assets/paths";
import { invalidateWorkspaceSecrets, workspaceRedactor } from "./redact";
import { redactSecrets } from "./runtime";
import { validateUrl } from "./network";
import { checkTarget, nameCandidate } from "./integrations/copy";
import type { Resource } from "../shared/types";

export type ProviderCopyTest = {
  /** true：模型回复了；false：试了但没成功；null：没有 API Key，没测 */
  ok: boolean | null;
  message: string;
};
export type CopyProviderResult = {
  id: string;
  name: string;
  workspaceId: string;
  workspaceName: string;
  /** 目标里已有同名连接，换了一个名称 */
  renamed: boolean;
  /** 带走了 API Key */
  credentials: { apiKey: boolean };
  /** 已设为目标的默认模型、Kumi 也改用它 */
  madeDefault: boolean;
  test: ProviderCopyTest;
  /** 需要用户知道的提醒（已按语言翻译） */
  notes: string[];
};
/** 复制对话框打开时列给用户看的：会带走哪几类凭据（只有类别） */
export type ProviderCopyPreview = { credentials: { kinds: "api_key"[] } };
/**
 * 「从其他工作空间复制」的候选：调用者是所有者的其他工作空间里可以复制的模型连接。
 * 只有名称、是不是那边正在用的（inUse）、有没有 Key——没有地址、没有 Key，也不给服务商 / 模型名（界面不露供应商名，乔布斯评审 P0-2）。
 */
export type ProviderCopySource = { workspaceId: string; workspaceName: string; providers: { id: string; name: string; inUse: boolean; hasSecret: boolean }[] };

const isManaged = (p: Resource) => (p.data as { protocol?: string } | undefined)?.protocol === "kumi";

/** 源连接：要能看到、是模型连接、不是平台托管的 */
async function sourceOf(ctx: Context, sourceId: string): Promise<Resource> {
  const src = await resource(ctx, sourceId, "provider");
  if (isManaged(src)) fail(400, "Kumi 模型由平台提供，每个工作空间都有，不用复制");
  // 沿用来的模型（server/provider-inherit.ts）不能转手复制：Key 属于来源空间
  if ((src.data as { inherited?: unknown } | undefined)?.inherited) fail(400, "这个模型是沿用别的工作空间的，不能再复制；请到来源工作空间里复制");
  return src;
}

/** 复制对话框的预览：只有凭据类别，没有值（源空间所有者、登录用户） */
export async function providerCopyPreview(ctx: Context, sourceId: string): Promise<ProviderCopyPreview> {
  requireInteractive(ctx);
  requireOwner(ctx);
  const src = await sourceOf(ctx, sourceId);
  return { credentials: { kinds: src.hasSecret ? ["api_key"] : [] } };
}

/**
 * 「从其他工作空间复制」（在目标里发起）：调用者在当前工作空间是所有者时，列出他是所有者的其他工作空间里能复制的模型连接。
 * 只有名称、模型名、有没有 Key——没有地址、没有 Key；平台托管的不列。
 */
export async function providerCopySources(ctx: Context): Promise<ProviderCopySource[]> {
  requireInteractive(ctx);
  requireOwner(ctx);
  const owned = await repo(Memberships).find({ where: { userId: ctx.userId, role: "owner" }, select: { workspaceId: true } });
  const all: (ProviderCopySource & { keys: string[]; created: number[] })[] = [];
  const { resources } = await import("./store");
  const { storedDefaultProviderId } = await import("./default-model.ts");
  const { pickDefaultProvider } = await import("../shared/default-model.ts");
  for (const m of owned) {
    if (m.workspaceId === ctx.workspaceId) continue;
    const ws = await repo(Workspaces).findOne({ where: { id: m.workspaceId }, select: { id: true, name: true } });
    if (!ws) continue;
    const src: Context = { workspaceId: ws.id, userId: ctx.userId, role: "owner" };
    const list = await resources(src, "provider");
    const def = pickDefaultProvider(list, await storedDefaultProviderId(ws.id));
    const kept = list.filter((p) => !isManaged(p) && !(p.data as { inherited?: unknown } | undefined)?.inherited);
    // 去重用：名称 + 协议 + 地址 + 模型一样的（复制出去的副本）只列一次
    const keys = kept.map((p) => JSON.stringify([p.name, (p.data as any)?.protocol, (p.data as any)?.baseUrl, (p.data as any)?.model]));
    const providers = kept.map((p) => ({ id: p.id, name: p.name, inUse: def?.id === p.id, hasSecret: !!p.hasSecret }));
    if (providers.length) all.push({ workspaceId: ws.id, workspaceName: ws.name, providers, keys, created: kept.map((p) => p.createdAt) });
  }
  // 一样的几条留哪一条：那边在用的优先，其次最早建的（原件，而不是复制出去的副本）
  const keep = new Map<string, { id: string; inUse: boolean; at: number }>();
  for (const w of all)
    w.providers.forEach((p, i) => {
      const k = w.keys[i]!;
      const cur = keep.get(k);
      const at = w.created[i]!;
      if (!cur || (p.inUse && !cur.inUse) || (p.inUse === cur.inUse && at < cur.at)) keep.set(k, { id: p.id, inUse: p.inUse, at });
    });
  const ids = new Set([...keep.values()].map((x) => x.id));
  return all
    .map((w) => ({ workspaceId: w.workspaceId, workspaceName: w.workspaceName, providers: w.providers.filter((p) => ids.has(p.id)) }))
    .filter((w) => w.providers.length)
    .sort((a, b) => a.workspaceName.localeCompare(b.workspaceName));
}

/** 上游的错误像是 Key 不对 / 没权限 */
const AUTH_ERROR = /\b40[13]\b|unauthori[sz]ed|forbidden|invalid[^\n]{0,24}(api.?key|token|credential)|incorrect api key|authentication|permission/i;

async function testCopied(target: Context, id: string, hasKey: boolean, locale: Locale, workspaceName: string): Promise<ProviderCopyTest> {
  const say = (s: string, p?: Params) => translate(locale, s, p);
  if (!hasKey) return { ok: null, message: say(msg("这个连接没有 API Key，没做连接测试：请在「{workspace}」的模型连接里补上后再测试。"), { workspace: workspaceName }) };
  const { testProvider } = await import("./runtime");
  try {
    await testProvider(target, id);
    return { ok: true, message: say(msg("连接正常：模型回复了测试消息，可以直接用了。")) };
  } catch (e) {
    // 测试失败时 testProvider 已把上游原文换成人话（稳定性反馈 I7），类别在 details.kind；没有类别（Kumi 自己的提示）时按文字认
    const raw = e instanceof ApiError ? e.localized(locale) : "";
    const kind = e instanceof ApiError ? e.details?.kind : undefined;
    if (raw && (kind === "auth" || (kind === undefined && AUTH_ERROR.test(raw)))) return { ok: false, message: say(msg("模型服务拒绝了这个 API Key（可能已过期或权限不够）：请在「{workspace}」的模型连接里重新填写。"), { workspace: workspaceName }) };
    if (raw) return { ok: false, message: say(msg("连接测试没通过：{error}。可以稍后在「{workspace}」的模型连接里点「测试」再试一次。"), { error: raw, workspace: workspaceName }) };
    return { ok: false, message: say(msg("连接测试没通过：暂时连不上模型服务，可以稍后在「{workspace}」的模型连接里点「测试」再试一次。"), { workspace: workspaceName }) };
  }
}

/** 目标工作空间已有的模型连接名称（不看权限，锁内调用） */
async function namesIn(workspaceId: string): Promise<Set<string>> {
  const rows = await repo(Assets).find({ where: { workspaceId, kind: "provider" }, select: { id: true, name: true } });
  return new Set(rows.map((r) => r.name));
}

/**
 * 把 ctx 工作空间里的模型连接 sourceId 复制到调用者管理的 targetWorkspaceId。
 * ctx 是源工作空间的上下文（来自请求）；目标的上下文按调用者在目标里的成员身份另算。
 * confirmCredentials：带走 API Key 时必须为 true（界面上勾选确认）。makeDefault：测试通过后设为目标的默认模型、Kumi 也改用它。
 */
export async function copyProvider(ctx: Context, sourceId: string, targetWorkspaceId: string, locale: Locale, o: { confirmCredentials?: boolean; makeDefault?: boolean } = {}): Promise<CopyProviderResult> {
  const { target, name: workspaceName } = await checkTarget(ctx, targetWorkspaceId);
  const src = await sourceOf(ctx, sourceId);
  if (src.hasSecret && o.confirmCredentials !== true) fail(400, "复制会带走这个模型连接的 API Key，请先确认", undefined, { code: "confirm_credentials", details: { kinds: ["api_key"] } });
  // 与新建 / 修改同一套校验：协议、模型、地址（含私网保护）；在事务之前做（地址检查要解析域名）
  const data = await validateResource(target, "provider", src.data);
  await validateUrl(data.baseUrl);
  const apiKey = src.hasSecret ? await resourceSecret(ctx, src.id) : "";

  const { created, name } = await transaction(async () => {
    // 锁目标工作空间再算名称：并发复制到同一个空间时第二个看得到第一个
    await lockTree(targetWorkspaceId);
    const names = await namesIn(targetWorkspaceId);
    let n = 1;
    while (names.has(nameCandidate(src.name, n)) && n < 100) n++;
    if (names.has(nameCandidate(src.name, n))) fail(409, "目标工作空间里同名的模型连接太多了，请先整理一下再复制");
    const name = nameCandidate(src.name, n);
    const created = await addResource(target, "provider", name, data, apiKey);
    return { created, name };
  });
  // 事务提交之后再让脱敏清单重载
  invalidateWorkspaceSecrets(targetWorkspaceId);
  const credentials = { apiKey: !!apiKey };
  const renamed = name !== src.name;
  await audit(ctx, "provider.copy_out", src.id, { targetWorkspaceId, targetId: created.id, name, credentials });
  await audit(target, "resource.create", created.id, { kind: "provider", name, copiedFrom: { workspaceId: ctx.workspaceId, id: src.id } });
  await audit(target, "provider.copy_in", created.id, { sourceWorkspaceId: ctx.workspaceId, sourceId: src.id, name, credentials });
  // 源空间的其他所有者：谁把哪个模型连接复制到了自己的哪个空间（不含 Key；notify 跳过操作者本人）
  const { notify } = await import("./assets/notifications");
  const owners = await repo(Memberships).find({ where: { workspaceId: ctx.workspaceId, role: "owner" }, select: { userId: true } });
  for (const ow of owners)
    await notify({ workspaceId: ctx.workspaceId, userId: ow.userId, actorId: ctx.userId, kind: "provider_copied", assetId: src.id, data: { name: src.name, assetKind: "provider", wsName: workspaceName, credentials: credentials.apiKey } });

  const test = await testCopied(target, created.id, !!apiKey, locale, workspaceName);
  const notes: string[] = [];
  if (renamed) notes.push(translate(locale, msg("「{workspace}」里已经有同名的模型连接，这份副本叫「{name}」。"), { workspace: workspaceName, name }));
  let madeDefault = false;
  if (o.makeDefault) {
    if (test.ok === true) {
      try {
        await makeTargetDefault(target, created.id);
        madeDefault = true;
      } catch (e) {
        console.warn("[provider-copy] 设为默认模型失败：" + redactSecrets(e instanceof Error ? e.message : String(e)));
        notes.push(translate(locale, msg("没能设为默认模型，请在「{workspace}」的模型连接里点「设为默认模型」。"), { workspace: workspaceName }));
      }
    } else notes.push(translate(locale, msg("连接测试没通过，所以没有设为默认模型（免得 Kumi 用不了）；修好后在「{workspace}」的模型连接里点「设为默认模型」。"), { workspace: workspaceName }));
  }
  // 返回的文案再过一遍脱敏：目标空间的已知密钥（与源相同）精确替换，再按模式遮
  const hide = await workspaceRedactor(targetWorkspaceId);
  const clean = (s: string) => redactSecrets(String(hide(s)));
  test.message = clean(test.message);
  return { id: created.id, name, workspaceId: targetWorkspaceId, workspaceName, renamed, credentials, madeDefault, test, notes: notes.map(clean) };
}

/** 设为目标的默认模型，「Kumi 助手」用的模型也换成它（同一个事务；各记一条审计） */
async function makeTargetDefault(target: Context, providerId: string): Promise<void> {
  const { setDefaultProviderId } = await import("./default-model");
  const { updateAssistantSettings } = await import("./engine/kumi.ts");
  await transaction(async () => {
    await setDefaultProviderId(target.workspaceId, providerId);
    // model: null = 用这个连接自己的模型（它自己记 assistant.settings.update）
    await updateAssistantSettings(target, { providerId, model: null });
  });
  await audit(target, "settings.defaultModel", providerId, { providerId });
}
