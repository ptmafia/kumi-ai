// 复制系统集成到调用者管理的另一个工作空间（集成与凭据按工作空间隔离；同一个人管着几个空间时不用在每个空间重填一遍）。
// 规则（含 2026-10-14 安全复核）：
// - 源和目标都必须是调用者为所有者的工作空间，而且不是同一个；只接受登录用户（API Key 不行）。
// - 带走：定义（与新建 / PUT 同一套 validateIntegration 校验，不过就 400）、全空间的静态凭据（API Key / token / 用户名密码 / AWS /
//   Client Secret / 额外请求头）、调用者本人的个人凭据（别人的不带）。
// - OAuth 令牌一律不带：授权码模式两边共用 refresh token 时一边续期会让另一边失效、开了重用检测的平台会两边一起吊销，源断开后副本也撤不回——
//   目标里是「还没授权」，要在目标空间授权一次；客户端凭据的 token 只是缓存，目标用自己的 Client Secret 按需换。
// - 全空间凭据可能是别的所有者填的：带走前要调用者明确确认（confirmCredentials），复制后给源空间的其他所有者发站内通知（不含凭据）。
// - 凭据只在服务端内存里解密，写目标时重新加密（新的随机 IV，各自独立的行）；绝不进响应、日志、审计、错误；返回的文案再过一遍脱敏。
// - 「建草稿、写个人凭据、发布」在同一个事务里：任何一步出错整份撤销，不留半成品；源是已发布时按同一套发布前检查发布，没过就留草稿并说明。
//   标识或名称被占用时换成 slug-2 / 「名称 (2)」；并发新建撞了标识（409）就重算再试，最多 3 次。
// - 审计与试连在事务之外：源 integration.copy_out；目标 integration.copy_in 与 resource.create（审计页「谁建了什么」看得到）；
//   试连用第一个不需要参数的读取动作，记 integration.call（与「试调用」同一口径），结果用人话返回。
import { repo } from "../db/data-source.ts";
import { Assets, Memberships, Workspaces } from "../db/entities.ts";
import { msg, translate, type Locale, type Params } from "../../shared/i18n/index.ts";
import { addResource, ApiError, audit, authorize, fail, requireInteractive, requireOwner, resource, transaction, updateResource, validateResource, type Context } from "../store";
import { invalidateWorkspaceSecrets, workspaceRedactor } from "../redact";
import { redactSecrets } from "../runtime";
import type { Resource } from "../../shared/types";
import { credentialKinds, credentialsForCopy, writeCopiedUserCredential, type CredentialKind } from "./credentials";
import type { IntegrationAction, IntegrationConfig } from "./schema";

export type CopyTestResult = {
  /** true：调通了；false：调了但没成功，或者还要先授权；null：没有测（没有能直接调的读取动作） */
  ok: boolean | null;
  /** 调通了，但列不出要选的东西（例如广告账户列表是空的）：问数前还要人填 */
  empty?: true;
  /** 授权码 OAuth：令牌没有复制，要在目标空间授权一次 */
  needsAuthorization?: boolean;
  status?: number;
  action?: string;
  message: string;
};
export type CopyIntegrationResult = {
  id: string;
  name: string;
  slug: string;
  workspaceId: string;
  workspaceName: string;
  /** 目标里同名 / 同标识已占用，换了一个 */
  renamed: boolean;
  status: "draft" | "ready";
  /** 源是已发布、但目标没过发布前检查：原因（已按语言翻译、已脱敏） */
  publishProblem?: string;
  credentials: { workspace: boolean; user: boolean };
  test: CopyTestResult;
  /** 需要用户知道的提醒（已按语言翻译） */
  notes: string[];
};
/** 复制对话框打开时要列给用户看的：会带走哪几类全空间凭据（只有类别）、带不带个人连接、要不要在目标授权 */
export type CopyPreview = { workspace: { kinds: CredentialKind[]; headers: number }; user: boolean; needsAuthorization: boolean };

const SLUG_MAX = 40;
const SLUG_TAKEN = "已有标识为「{slug}」的系统集成，请换一个标识";

/** 第 n 个候选标识：fake、fake-2、fake-3…（不超过 40 个字符） */
export function slugCandidate(base: string, n: number): string {
  if (n <= 1) return base;
  const suffix = `-${n}`;
  return base.slice(0, SLUG_MAX - suffix.length).replace(/-+$/, "") + suffix;
}
export function nameCandidate(base: string, n: number): string {
  if (n <= 1) return base;
  const suffix = ` (${n})`;
  return base.slice(0, 80 - suffix.length) + suffix;
}
/** 授权码 OAuth：令牌不复制，目标要自己授权 */
export const needsAuthorization = (cfg: IntegrationConfig) => cfg.auth?.type === "oauth2" && cfg.auth.oauth?.grantType !== "client_credentials";

/** 目标工作空间已有的集成标识与名称（不看权限：别人私有目录里的同名集成同样算占用，与 assertSlugFree 一致） */
async function takenIn(workspaceId: string): Promise<{ slugs: Set<string>; names: Set<string> }> {
  const rows = await repo(Assets).find({ where: { workspaceId, kind: "integration" }, select: { id: true, name: true, summary: true } });
  const slugs = new Set<string>();
  const names = new Set<string>();
  for (const r of rows) {
    names.add(r.name);
    try {
      const s = JSON.parse(r.summary || "{}")?.slug;
      if (typeof s === "string") slugs.add(s);
    } catch {
      /* 摘要坏了就只算名称 */
    }
  }
  return { slugs, names };
}

/** 连接测试用的动作：读取、路径里没有参数、没有必填参数（不用猜输入就能调） */
export function probeAction(cfg: IntegrationConfig): IntegrationAction | null {
  for (const a of cfg.actions ?? []) {
    if (a.effect !== "read") continue;
    if (/\{[^}]+\}/.test(a.path)) continue;
    const required = (a.input as { required?: unknown } | undefined)?.required;
    if (Array.isArray(required) && required.length) continue;
    return a;
  }
  return null;
}

/**
 * 试调用的动作正是数据包里「从平台里选设置」用的列表（Meta 的广告账户列表），而返回的列表是空的：返回那个设置的标题（msg 源文案），否则 null
 */
async function emptyListSetting(cfg: IntegrationConfig, actionName: string, data: unknown): Promise<string | null> {
  const { detectPlatform, packOf } = await import("../ontology/packs/index.ts");
  const { getPointer } = await import("../../shared/ontology/map-expr.ts");
  const d = detectPlatform(cfg);
  if (d.platform === "unknown") return null;
  const s = packOf(d.platform).settings.find((x) => x.required && x.from?.action === actionName);
  if (!s?.from) return null;
  const items = data && typeof data === "object" ? getPointer(data, s.from.items) : undefined;
  return Array.isArray(items) && items.length === 0 ? s.title : null;
}

async function testConnection(ctx: Context, integration: Resource<IntegrationConfig>, locale: Locale, workspaceName: string): Promise<CopyTestResult> {
  const say = (s: string, p?: Params) => translate(locale, s, p);
  if (needsAuthorization(integration.data))
    return { ok: false, needsAuthorization: true, message: say(msg("还要在「{workspace}」里授权一次：授权令牌不会复制（两边共用会互相顶掉），授权后就能用。"), { workspace: workspaceName }) };
  const action = probeAction(integration.data);
  if (!action) return { ok: null, message: say(msg("没有不需要参数的读取动作，没做连接测试；可以在目标工作空间的「试调用」里试一次。")) };
  const title = action.title || action.name;
  const { callIntegration } = await import("./engine");
  try {
    const out = await callIntegration(ctx, integration, action.name, {});
    await audit(ctx, "integration.call", integration.id, { action: action.name, status: out.status });
    if (out.ok) {
      // 试调用成功、但列表是空的（例如 Meta 的系统用户令牌没分配广告账户）：照实写出来，不说「可以直接用了」
      const empty = await emptyListSetting(integration.data, action.name, out.data);
      if (empty)
        return { ok: true, empty: true, status: out.status, action: action.name, message: say(msg("连接正常，但用「{action}」列不出任何 {setting}（返回的是空列表）：这个令牌可能还没分配 {setting}。问数前要填「{setting}」——首页或本体设置里会请你填，填好验证通过就能问。"), { action: title, setting: say(empty) }) };
      return { ok: true, status: out.status, action: action.name, message: say(msg("连接正常：用「{action}」试调用成功，可以直接用了。"), { action: title }) };
    }
    if (out.status === 401 || out.status === 403)
      return { ok: false, status: out.status, action: action.name, message: say(msg("平台拒绝了这份凭据（{status}）：令牌可能已过期或权限不够，请在目标工作空间重新填写或授权。"), { status: out.status }) };
    return { ok: false, status: out.status, action: action.name, message: say(msg("平台返回了 {status}，连接还没确认：可以稍后在「试调用」里再试一次。"), { status: out.status }) };
  } catch (e) {
    // 引擎的错误信息不带凭据（已脱敏）；未知错误只给一句通用的话
    if (e instanceof ApiError) {
      await audit(ctx, "integration.call", integration.id, { action: action.name, status: e.status });
      if (e.code === "integration_not_connected") return { ok: false, action: action.name, message: say(msg("目标工作空间里这个集成还没有可用的凭据：请在那里填写或授权。")) };
      return { ok: false, action: action.name, message: say(msg("连接测试没通过：{error}"), { error: e.localized(locale) }) };
    }
    return { ok: false, action: action.name, message: say(msg("连接测试没通过：暂时连不上平台，请稍后在「试调用」里再试一次。")) };
  }
}

/** 源与目标的权限：两边都是所有者、不是同一个空间、只接受登录用户。返回目标的上下文与名称（模型连接的复制 server/provider-copy.ts 共用） */
export async function checkTarget(ctx: Context, targetWorkspaceId: string): Promise<{ target: Context; name: string }> {
  requireInteractive(ctx);
  requireOwner(ctx);
  if (!targetWorkspaceId || targetWorkspaceId === ctx.workspaceId) fail(400, "请选另一个工作空间");
  let dst: Context | null = null;
  try {
    dst = await authorize(ctx.userId, targetWorkspaceId);
  } catch {
    /* 不在目标里：与「不是所有者」同一句话，不透露那个工作空间存在与否 */
  }
  if (!dst || dst.role !== "owner") fail(403, "只能复制到你是所有者的工作空间");
  const ws = await repo(Workspaces).findOne({ where: { id: targetWorkspaceId }, select: { id: true, name: true } });
  if (!ws) fail(403, "只能复制到你是所有者的工作空间");
  return { target: dst!, name: ws!.name };
}

/** 复制对话框的预览：只有凭据类别，没有值（源空间所有者、登录用户） */
export async function copyPreview(ctx: Context, sourceId: string): Promise<CopyPreview> {
  requireInteractive(ctx);
  requireOwner(ctx);
  const src = (await resource(ctx, sourceId, "integration")) as Resource<IntegrationConfig>;
  const creds = await credentialsForCopy(ctx, src);
  return { workspace: credentialKinds(creds.workspace), user: !!creds.user, needsAuthorization: needsAuthorization(src.data) };
}

/**
 * 把 ctx 工作空间里的集成 sourceId 复制到调用者管理的 targetWorkspaceId。
 * ctx 是源工作空间的上下文（来自请求）；目标的上下文按调用者在目标里的成员身份另算。
 * confirmCredentials：要带走全空间凭据时必须为 true（界面上勾选确认）。
 */
export async function copyIntegration(ctx: Context, sourceId: string, targetWorkspaceId: string, locale: Locale, o: { confirmCredentials?: boolean } = {}): Promise<CopyIntegrationResult> {
  const { target, name: workspaceName } = await checkTarget(ctx, targetWorkspaceId);
  const src = (await resource(ctx, sourceId, "integration")) as Resource<IntegrationConfig>;
  const creds = await credentialsForCopy(ctx, src);
  if (creds.workspace && o.confirmCredentials !== true)
    fail(400, "复制会带走这个集成的工作空间凭据，请先确认", undefined, { code: "confirm_credentials", details: credentialKinds(creds.workspace) });

  let created: Resource<IntegrationConfig> | null = null;
  let slug = "";
  let name = "";
  let status: "draft" | "ready" = "draft";
  let publishProblem: string | undefined;
  for (let attempt = 1; ; attempt++) {
    const { slugs, names } = await takenIn(targetWorkspaceId);
    let n = 1;
    while (slugs.has(slugCandidate(src.data.slug, n)) && n < 100) n++;
    if (slugs.has(slugCandidate(src.data.slug, n))) fail(409, "目标工作空间里同名的系统集成太多了，请先整理一下再复制");
    slug = slugCandidate(src.data.slug, n);
    let m = 1;
    while (names.has(nameCandidate(src.name, m)) && m < 100) m++;
    name = nameCandidate(src.name, m);
    // 与新建 / PUT 同一套校验（地址、认证、动作、请求头规则）：不过就 400
    const data = (await validateResource(target, "integration", { ...src.data, slug, status: "draft" })) as IntegrationConfig;
    status = "draft";
    publishProblem = undefined;
    try {
      created = await transaction(async () => {
        const c = (await addResource(target, "integration", name, data, creds.workspace ? JSON.stringify(creds.workspace) : "")) as Resource<IntegrationConfig>;
        if (creds.user) await writeCopiedUserCredential(target, c.id, creds.user);
        if (src.data.status === "ready") {
          try {
            await updateResource(target, c.id, name, { ...data, status: "ready" });
            status = "ready";
          } catch (e) {
            // 发布前检查没过（409）：留在草稿；别的错误整份撤销
            if (!(e instanceof ApiError) || e.status !== 409) throw e;
            publishProblem = e.localized(locale);
          }
        }
        return c;
      });
      break;
    } catch (e) {
      // 并发新建撞了标识：重算候选再试
      if (attempt < 3 && e instanceof ApiError && e.status === 409 && e.source === SLUG_TAKEN) continue;
      throw e;
    }
  }
  // 事务提交之后再让脱敏清单重载
  invalidateWorkspaceSecrets(targetWorkspaceId);
  const latest = (await resource(target, created!.id, "integration")) as Resource<IntegrationConfig>;
  const credentials = { workspace: !!creds.workspace, user: !!creds.user };
  const renamed = slug !== src.data.slug || name !== src.name;
  await audit(ctx, "integration.copy_out", src.id, { targetWorkspaceId, targetId: latest.id, name, credentials });
  await audit(target, "resource.create", latest.id, { kind: "integration", name, copiedFrom: { workspaceId: ctx.workspaceId, id: src.id } });
  await audit(target, "integration.copy_in", latest.id, { sourceWorkspaceId: ctx.workspaceId, sourceId: src.id, name, credentials, status });
  // 源空间的其他所有者：谁把哪个集成复制到了自己的哪个空间（不含凭据；notify 跳过操作者本人）
  const { notify } = await import("../assets/notifications");
  const owners = await repo(Memberships).find({ where: { workspaceId: ctx.workspaceId, role: "owner" }, select: { userId: true } });
  for (const ow of owners)
    await notify({ workspaceId: ctx.workspaceId, userId: ow.userId, actorId: ctx.userId, kind: "integration_copied", assetId: src.id, data: { name: src.name, assetKind: "integration", wsName: workspaceName, credentials: credentials.workspace } });

  const test = await testConnection(target, latest, locale, workspaceName);
  // 返回的文案再过一遍脱敏：目标空间的已知密钥（与源相同）精确替换，再按模式遮
  const hide = await workspaceRedactor(targetWorkspaceId);
  const clean = (s: string) => redactSecrets(String(hide(s)));
  test.message = clean(test.message);
  if (publishProblem) publishProblem = clean(publishProblem);
  const notes: string[] = [];
  if (renamed) notes.push(translate(locale, msg("目标工作空间里已经有同名或同标识的集成，这份副本叫「{name}」（标识 {slug}）。"), { name, slug }));
  if (src.data.credentialScope === "user")
    notes.push(translate(locale, msg("这个集成是每个人连自己的账号：只带过去了你自己的连接，其他成员要在目标工作空间里各自连接。")));
  return { id: latest.id, name, slug, workspaceId: targetWorkspaceId, workspaceName, renamed, status, ...(publishProblem ? { publishProblem } : {}), credentials, test, notes };
}
