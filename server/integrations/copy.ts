// 复制系统集成到调用者管理的另一个工作空间（集成与凭据按工作空间隔离；同一个人管着几个空间时不用在每个空间重填一遍）。
// 规则：
// - 源和目标都必须是调用者为所有者的工作空间，而且不是同一个；只接受登录用户（API Key 不行）。
// - 带走：定义（地址、认证方式、动作、设置、图标）、全空间凭据（token / API Key / Client Secret / 共享请求头）、
//   调用者本人的个人凭据（credentialScope=user 的集成；别人的个人凭据一律不带）。客户端凭据换来的 token 是缓存，不带。
// - 凭据只在服务端内存里解密，写目标时用 encrypt 重新加密（新的随机 IV，各自独立的行）；绝不进响应、日志、审计、错误。
// - 源是「已发布」：目标里先建草稿、写好凭据，再按同一套发布前检查发布；没过检查就留在草稿，告诉调用者原因。
// - 标识（slug）或名称在目标里被占用：自动换成 slug-2 / 「名称 (2)」这样的下一个空位。
// - 复制完在目标里用第一个不需要参数的读取动作做一次连接测试（记一条 integration.call 审计，与「试调用」同一口径），结果用人话返回。
// - 两边各记一条审计：源 integration.copy_out，目标 integration.copy_in（只有 id、名称、带了哪几类凭据，没有凭据内容）。
import { repo } from "../db/data-source.ts";
import { Assets, Workspaces } from "../db/entities.ts";
import { msg, translate, type Locale, type Params } from "../../shared/i18n/index.ts";
import { addResource, ApiError, audit, authorize, fail, requireInteractive, requireOwner, resource, updateResource, type Context } from "../store";
import type { Resource } from "../../shared/types";
import { credentialsForCopy, writeCopiedUserCredential } from "./credentials";
import type { IntegrationAction, IntegrationConfig } from "./schema";

export type CopyTestResult = {
  /** true：调通了；false：调了但没成功；null：没有测（没有能直接调的读取动作） */
  ok: boolean | null;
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
  /** 源是已发布、但目标没过发布前检查：原因（已按语言翻译） */
  publishProblem?: string;
  credentials: { workspace: boolean; user: boolean };
  test: CopyTestResult;
  /** 需要用户知道的提醒（已按语言翻译） */
  notes: string[];
};

const SLUG_MAX = 40;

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

async function testConnection(ctx: Context, integration: Resource<IntegrationConfig>, locale: Locale): Promise<CopyTestResult> {
  const say = (s: string, p?: Params) => translate(locale, s, p);
  const action = probeAction(integration.data);
  if (!action) return { ok: null, message: say(msg("没有不需要参数的读取动作，没做连接测试；可以在目标工作空间的「试调用」里试一次。")) };
  const title = action.title || action.name;
  const { callIntegration } = await import("./engine");
  try {
    const out = await callIntegration(ctx, integration, action.name, {});
    await audit(ctx, "integration.call", integration.id, { action: action.name, status: out.status });
    if (out.ok) return { ok: true, status: out.status, action: action.name, message: say(msg("连接正常：用「{action}」试调用成功，可以直接用了。"), { action: title }) };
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

/**
 * 把 ctx 工作空间里的集成 sourceId 复制到调用者管理的 targetWorkspaceId。
 * ctx 是源工作空间的上下文（来自请求）；目标的上下文按调用者在目标里的成员身份另算。
 */
export async function copyIntegration(ctx: Context, sourceId: string, targetWorkspaceId: string, locale: Locale): Promise<CopyIntegrationResult> {
  requireInteractive(ctx);
  requireOwner(ctx);
  if (!targetWorkspaceId || targetWorkspaceId === ctx.workspaceId) fail(400, "请选另一个工作空间");
  let dst: Context;
  try {
    dst = await authorize(ctx.userId, targetWorkspaceId);
  } catch {
    // 不在目标里：与「不是所有者」同一句话，不透露那个工作空间存在与否
    fail(403, "只能复制到你是所有者的工作空间");
  }
  if (dst!.role !== "owner") fail(403, "只能复制到你是所有者的工作空间");
  const target = dst!;
  const src = (await resource(ctx, sourceId, "integration")) as Resource<IntegrationConfig>;
  const ws = await repo(Workspaces).findOne({ where: { id: targetWorkspaceId }, select: { id: true, name: true } });
  if (!ws) fail(403, "只能复制到你是所有者的工作空间");

  const creds = await credentialsForCopy(ctx, src);
  const { slugs, names } = await takenIn(targetWorkspaceId);
  let n = 1;
  while (slugs.has(slugCandidate(src.data.slug, n)) && n < 100) n++;
  if (slugs.has(slugCandidate(src.data.slug, n))) fail(409, "目标工作空间里同名的系统集成太多了，请先整理一下再复制");
  const slug = slugCandidate(src.data.slug, n);
  let m = 1;
  while (names.has(nameCandidate(src.name, m)) && m < 100) m++;
  const name = nameCandidate(src.name, m);
  const renamed = slug !== src.data.slug || name !== src.name;

  // 先建草稿（全空间凭据随明细行写入，createAsset 里重新加密）；再写个人凭据；最后按源的状态发布
  const data: IntegrationConfig = { ...src.data, slug, status: "draft" };
  const created = (await addResource(target, "integration", name, data, creds.workspace ? JSON.stringify(creds.workspace) : "")) as Resource<IntegrationConfig>;
  // 个人凭据没写进去：撤掉刚建的副本（不留一个半成品），再把错误交给调用方
  if (creds.user)
    try {
      await writeCopiedUserCredential(target, created.id, creds.user);
    } catch (e) {
      const { purgeAsset } = await import("../assets/repo");
      await purgeAsset(target, created.id).catch(() => {});
      throw e;
    }

  let status: "draft" | "ready" = "draft";
  let publishProblem: string | undefined;
  if (src.data.status === "ready") {
    try {
      await updateResource(target, created.id, name, { ...data, status: "ready" });
      status = "ready";
    } catch (e) {
      publishProblem = e instanceof ApiError ? e.localized(locale) : translate(locale, msg("发布前检查没通过"));
    }
  }
  const latest = (await resource(target, created.id, "integration")) as Resource<IntegrationConfig>;
  const credentials = { workspace: !!creds.workspace, user: !!creds.user };
  await audit(ctx, "integration.copy_out", src.id, { targetWorkspaceId, targetId: created.id, name, credentials });
  await audit(target, "integration.copy_in", created.id, { sourceWorkspaceId: ctx.workspaceId, sourceId: src.id, name, credentials, status });

  const test = await testConnection(target, latest, locale);
  const notes: string[] = [];
  if (renamed) notes.push(translate(locale, msg("目标工作空间里已经有同名或同标识的集成，这份副本叫「{name}」（标识 {slug}）。"), { name, slug }));
  const oauthCode = src.data.auth?.type === "oauth2" && src.data.auth.oauth?.grantType !== "client_credentials";
  if (oauthCode && (creds.workspace?.oauth?.refreshToken || creds.user?.oauth?.refreshToken))
    notes.push(translate(locale, msg("两个工作空间现在共用同一份 OAuth 授权：如果平台每次续期都会换新令牌，其中一边之后可能要重新授权。想彻底分开，可以在目标工作空间重新授权一次。")));
  if (src.data.credentialScope === "user")
    notes.push(translate(locale, msg("这个集成是每个人连自己的账号：只带过去了你自己的连接，其他成员要在目标工作空间里各自连接。")));
  return { id: created.id, name, slug, workspaceId: targetWorkspaceId, workspaceName: ws!.name, renamed, status, ...(publishProblem ? { publishProblem } : {}), credentials, test, notes };
}
