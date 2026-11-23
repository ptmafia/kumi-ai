import { msg, NEW_SESSION_NAME, NEW_SESSION_NAMES, translate, type Locale } from "../shared/i18n/index.ts";
import { inflateRows } from "./blobs/payload.ts";
import { CONFIG_LIST_KINDS, agentRefIds, sessionArtifacts, useOntologyApi, withHiddenRefs, withKumiAccess } from "./store";
import { requestLocale, requestTimeZone } from "./locale.ts";
import { timingSafeEqual } from "node:crypto";
import { claimHomeUploads, deleteHomeUpload, deletePendingUpload, listHomeUploads, peekHomeUploads, readHomeUpload, readUpload, saveHomeUpload, saveUpload, prefetchUploadPii, FILE_MAX_BYTES } from "./engine/uploads";
import { removeFromScope, scopeView } from "./engine/references";
import { REFERENCE_MAX_COUNT } from "../shared/references";
import { editorContextSchema } from "../shared/editor-context.ts";
import { hiddenAgentIdsOf, assistantSettingsOf, isKumiConfig, kumiApprovalFlags, kumiPermissionsOf, parseSessionBuild, SESSION_BUILD_KINDS, userAutoApproveOf } from "../shared/assistant.ts";
import { destroySessionSandbox, platformSandbox } from "./engine/sandbox";
import { helpBase } from "./engine/read-help";
import { readAssetFile } from "./engine/assets";
import { assetPreviewStatus, startAssetPreview } from "./engine/preview";
import { publishAsset, unpublishApp } from "./engine/cloudflare-publish";
import { followRunEvents, sseHeartbeatMs } from "./engine/run-follow";
import { handleAppsApi } from "./engine/apps/routes";
import { pinnedApps, refOf, removeAppEverywhere } from "./engine/apps/installs";
import { isPlatformAdmin } from "./engine/apps/store";
import { platformAdminStatus } from "./platform-admin.ts";
import { changeEmail, resendEmailVerification, sendEmailVerification, verifyEmailToken } from "./email-verify.ts";
import { resolveAppToken } from "./engine/apps/tokens";
import { createSession } from "./engine/sessions";
import { platformPublishConfig, platformTrustedHosts } from "./engine/cloudflare-platform";
import type { IncomingMessage, ServerResponse } from "node:http";
import { COMPRESS_MIN_BYTES, compress, requestEncoding } from "./compress";
import { z } from "zod";
import { THEME_PREFS } from "../shared/theme.ts";
import { IsNull, LessThan, Not, MoreThan } from "typeorm";
import { subagentUsageByRoot } from "../shared/run-usage.ts";
import { laneConversation } from "./engine/durable/lanes.ts";
import { repo, isUniqueViolation, getDataSource } from "./db/data-source.ts";
import {
  Actions,
  AssetLinks,
  Assets,
  Events,
  Idempotency,
  Memberships,
  Messages,
  Runs,
  Sessions,
  Users,
  Workspaces,
  type SessionRow,
} from "./db/entities.ts";
import {
  id,
  now,
  resources,
  resource,
  addResource,
  updateResource,
  validateResource,
  parse,
  fail,
  ApiError,
  requireEdit,
  requireRun,
  requireOwner,
  authorize,
  ownSession,
  apiKeys,
  createApiKey,
  revokeApiKey,
  requireAgentScope,
  requireInteractive,
  audit,
  auditEntries,
  resourceVersions,
  rollbackResource,
  ownRun,
  workspaces,

  transaction,
  type Context,
} from "./store";
import {
  getUser,
  requireUser,
  bearerToken,
  requestContext,
  signUp,
  signIn,
  setLogin,
  logout,
  limitLogin,
  checkRateLimit,
  clientIp,
  updateProfile,
  changePassword,
} from "./auth";
import { createWorkspace, exampleSkill } from "./seed";
import { auditCsv, auditFilterFrom, describeAuditEntries } from "./audit-view";
import {
  importSkill,
  skillFile,
  skillArchive,
  removeSkillFiles,
} from "./skills";
import {
  testProvider,
  openrouterModels,
  redactSecrets,
} from "./runtime";
import {
  runWithHarness,
  decideKumiAction,
  cancelKumiRun,
  steerKumiRun,
  cancelQueuedKumiRun,
  runRequestSummary,
  type RunRequest,
} from "./engine/wiring";
import { readSessionDetail, readEntryImage, historyWindow, subRunsFor } from "./engine/session-read";
import { shareDurableReader } from "./engine/durable/read.ts";
import { cardActionInput } from "./engine/cards/actions";
import { appMessageInput, appMessageSourceSchema } from "./engine/ui/messages";
import { registerAppBuildOnSend, registerBuild } from "./engine/apps/builds";
import { log } from "./log";
import { getAsset, patchAsset, purgeAsset, trashAsset } from "./assets/repo";
import { clientFileData } from "./assets/blobs";
import "./assets/hooks";
// 个人记忆：整理任务、运行结束排整理、删会话时删摘要（server/memory/index.ts）
import "./memory/index.ts";
// 对话式上手：运行结束往下走、记第一次提问，成员离开删行（server/onboarding/index.ts）
import "./onboarding/index.ts";
import { handoverSummary, removeMember } from "./assets/ownership";
import { unreadCount } from "./assets/notifications";
import { openPublicLink, openWorkspaceLink } from "./assets/links";
import { assertUnreferenced, handleAssetsApi } from "./assets/api";
import { parseCredentialEnvelope } from "./integrations/schema";
import { handleEvalsApi } from "./evals/routes";
import { handleOntologyApi } from "./ontology/routes";
import { handleBillingApi, isBillingPath } from "./billing/routes";
import { noteBillingDenied, rememberRequestContext } from "./billing/upgrade-requests";
import { handleStripeWebhookRequest } from "./billing/payment-routes";
import { registerGauge } from "./metrics";
import { changeMemberRole, transferOwnership } from "./members";
import { sendInviteMail } from "./mail";
import { acceptInvite, createInvite, inviteInfo, listInvites, reissueInvite, revokeInvite } from "./invites";
import { type SessionTree, sessionTree, navigateSession, resendFrom, labelEntry, otherBranchUserMessages } from "./engine/branches";
import { builtinCatalog } from "./engine/catalog";
import { readSpans } from "./engine/telemetry";
import { closeDurableSession } from "./engine/durable/kumi-run.ts";
import { maybeGenerateTitle, provisionalTitle } from "./engine/session-title";
import { appBuildTitle } from "../shared/session-title.ts";
import { discoverMcp } from "./mcp";
import { connectionSecretOnSave } from "../shared/connection-secret.ts";
import { maskEvent, memoryMaskFor, type MemoryMask } from "./engine/private-memory.ts";
import { hostedPlatforms } from "./integrations/hosted.ts";
import { completeMcpAuthorization, hasOauthStateCookie, mcpAuthorizedAccount, oauthStateCookie, publicBaseUrl, startMcpAuthorization, takePendingAuth, type PendingAuth } from "./oauth";
import { mcpCapabilities, platformErrorReason, safeReturnHash, sendOAuthPage, type OAuthKind, type OAuthPageInput } from "./oauth-page";
import { validateUrl, safeHeaders } from "./network";
import { OAuthIssuerMismatchError } from "@earendil-works/pi-mcp/oauth";
import { workspaceRedactor } from "./redact";
import type { AgentConfig, IntegrationConfig, Kind, Resource, SessionBuildKind } from "../shared/types";
import { APPROVAL_MODES, APPROVAL_RANK, capApprovalMode, effectiveApprovalMode, type ApprovalMode } from "../shared/approval-mode.ts";

/** API Key 不传有效期时的默认天数（界面上推荐的也是 90 天） */
export const API_KEY_DEFAULT_DAYS = 90;

/** 应用资产（format:"app"）只有作者能改、删、下线；分享到空间只是让别人能用 */
function requireAppAuthor(ctx: Context, r: { kind: string; data: any }) {
  if (r.kind === "artifact" && r.data?.format === "app" && r.data.ownerId !== ctx.userId) fail(403, "只有应用作者可以修改、停用或删除这个应用");
}
/**
 * JSON 响应。≥ 1KB 且浏览器支持时按 br / gzip 压缩（server/compress.ts，规模化审查 S-80）：bootstrap 这类几百 KB 的响应
 * 传输量降到十分之一左右。压缩在线程池里做，失败时退回不压缩。
 */
const send = (res: ServerResponse, data: any, status = 200) => {
  const body = Buffer.from(JSON.stringify(data) ?? "null");
  const headers: Record<string, string> = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", Vary: "Accept-Encoding" };
  const enc = body.length >= COMPRESS_MIN_BYTES ? requestEncoding(res.req) : null;
  if (!enc) {
    res.writeHead(status, headers);
    return void res.end(body);
  }
  compress(body, enc).then(
    (out) => {
      if (res.headersSent || res.destroyed) return;
      res.writeHead(status, { ...headers, "Content-Encoding": enc, "Content-Length": String(out.length) });
      res.end(out);
    },
    () => {
      if (res.headersSent || res.destroyed) return;
      res.writeHead(status, headers);
      res.end(body);
    },
  );
};
async function json(req: IncomingMessage, max = 6 * 1024 * 1024) {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) fail(413, "请求内容过大");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString() || "{}");
  } catch {
    fail(400, "请求必须是有效 JSON");
  }
}
function ensureOrigin(req: IncomingMessage) {
  const origin = req.headers.origin;
  if (origin) {
    let u: URL;
    try {
      u = new URL(origin);
    } catch {
      fail(403, "无效 Origin");
    }
    if (u!.host !== req.headers.host) fail(403, "拒绝跨站请求");
  }
  if (req.headers["sec-fetch-site"] === "cross-site") fail(403, "拒绝跨站请求");
}
/**
 * OAuth 回调页要的连接信息（server/oauth-page.ts）：以发起人身份读出连接名与图标，回跳地址取发起时存下的。
 * 读不到（被移出工作空间、连接已删）就只给回跳地址：页面显示通用图形、不出「重新连接」。不抛错。
 */
async function oauthLanding(lang: Locale, kind: OAuthKind, entry: PendingAuth): Promise<OAuthPageInput & { state: "error"; resource?: Resource }> {
  const returnTo = safeReturnHash(entry.data?.returnTo);
  const base = { lang, kind, state: "error" as const, ...(returnTo ? { returnTo } : {}) };
  try {
    const ctx = await authorize(entry.userId, entry.workspaceId);
    const r = await resource(ctx, entry.resourceId, kind);
    const icon = kind === "integration" ? (r.data as { icon?: string } | undefined)?.icon : undefined;
    return { ...base, service: { id: r.id, name: r.name, workspaceId: entry.workspaceId, ...(icon ? { icon } : {}) }, resource: r };
  } catch {
    return base;
  }
}
/** 回调页里给人看的出错原因：Kumi 自己的错误按语言给出；其余（授权库、网络）脱敏截断，去掉这次的授权码；都记日志 */
function oauthFailure(lang: Locale, e: unknown, code: string): { status: number; reason: string } {
  if (e instanceof ApiError) return { status: e.status, reason: redactSecrets(e.localized(lang)) };
  log.warn("OAuth 回调失败", { err: e });
  const raw = e instanceof Error ? e.message : String(e);
  const text = redactSecrets(code ? raw.split(code).join("[redacted]") : raw).slice(0, 300);
  return { status: 502, reason: translate(lang, "授权服务器返回：{detail}", { detail: text }) };
}
/** 表单请求体（回调页「重新连接」）：只收很小的 urlencoded 正文 */
async function formBody(req: IncomingMessage, max = 4096): Promise<URLSearchParams> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) fail(413, "请求内容过大");
    chunks.push(chunk);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString());
}
/** MCP 授权请求的中止信号：浏览器断开就不再等授权服务器，整体最多 60 秒 */
function oauthSignal(res: ServerResponse): AbortSignal {
  const gone = new AbortController();
  res.on("close", () => !res.writableEnded && gone.abort());
  return AbortSignal.any([gone.signal, AbortSignal.timeout(60_000)]);
}
const INLINE_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
/** 附件预上传的请求体：文件原始字节，文件名在 ?name=，类型在 Content-Type；超过单个上限立即 413 */
async function uploadBody(req: IncomingMessage, url: URL): Promise<{ name: string; mimeType: string; bytes: Buffer }> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > FILE_MAX_BYTES) fail(413, "单个文件不能超过 {mb} MB（{name}）", { mb: FILE_MAX_BYTES / 1024 / 1024, name: url.searchParams.get("name") ?? "" });
    chunks.push(chunk);
  }
  const mimeType = String(req.headers["content-type"] || "application/octet-stream").split(";")[0].trim().toLowerCase();
  return { name: url.searchParams.get("name") ?? "", mimeType, bytes: Buffer.concat(chunks) };
}
/** 附件缩略图 / 大图：只把位图内联给浏览器（svg、html 等可执行内容一律 404，走下载），并加 CSP 沙箱 */
function sendUploadPreview(res: ServerResponse, meta: { mimeType: string }, bytes: Buffer) {
  if (!INLINE_IMAGE_TYPES.has(meta.mimeType)) fail(404, "附件不存在");
  res.writeHead(200, {
    "Content-Type": meta.mimeType,
    "Content-Length": bytes.byteLength,
    "Cache-Control": "private, max-age=3600",
    "Content-Security-Policy": "sandbox; default-src 'none'",
  });
  res.end(bytes);
}
/** 首次初始化是否需要口令：生产环境一律需要（新部署谁先访问谁成为所有者，安全审查 C6）；设了 SETUP_TOKEN 也需要 */
const setupTokenRequired = () => process.env.NODE_ENV === "production" || !!process.env.SETUP_TOKEN;
function checkSetupToken(given: unknown) {
  if (!setupTokenRequired()) return;
  const expected = String(process.env.SETUP_TOKEN || "");
  if (!expected) fail(403, "生产环境初始化前需要先设置环境变量 SETUP_TOKEN，并在初始化时填写它");
  const a = Buffer.from(String(given ?? ""));
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) fail(403, "初始化口令不正确");
}
/** 打开着的运行事件流：停机前逐个发 {type:"reconnect"} 并结束，前端立即从游标续传到别的实例（事件在 events 表里）。 */
const openRunStreams = new Set<() => void>();
registerGauge("sse_streams_open", () => openRunStreams.size);
export function closeAllRunStreams(): number {
  const n = openRunStreams.size;
  for (const close of [...openRunStreams]) close();
  return n;
}
function streamRunEvents(
  ctx: Context,
  res: ServerResponse,
  runId: string,
  after = 0,
  /** 不是会话主人时遮住个人记忆（server/engine/private-memory.ts） */
  mask: MemoryMask | null = null,
) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();
  const ac = new AbortController();
  const closeForRestart = () => {
    if (!res.writableEnded && !res.destroyed) res.write(`data: ${JSON.stringify({ type: "reconnect" })}\n\n`);
    ac.abort();
  };
  openRunStreams.add(closeForRestart);
  res.on("close", () => ac.abort());
  const heartbeat = setInterval(() => !res.writableEnded && !res.destroyed && res.write(": ping\n\n"), sseHeartbeatMs());
  void followRunEvents(ctx, runId, (e) => res.write(`id: ${e.id}\ndata: ${JSON.stringify(mask ? maskEvent(e, mask) : e)}\n\n`), { after, signal: ac.signal })
    .catch(() => {})
    .finally(() => {
      openRunStreams.delete(closeForRestart);
      clearInterval(heartbeat);
      res.end();
    });
}
/**
 * sessions 行对外的线上形状保持不变：archived / needsResume 在实体里是 boolean
 * （TypeORM 按 Boolean 列读回），改造前 `SELECT *` 读出的是 sqlite 的 0/1 整数，
 * shared/types.ts 的 Session.archived 也声明为 number。这里转回 0/1。
 */
function wireSession<T extends Partial<SessionRow>>(s: T) {
  // 会话来源（迁移 1758000070000）：只有外部 AI 客户端发起的会话带 source = "mcp"；其余会话对外形状与以前一致（不多出 source: null）
  const { source, ...rest } = s;
  return {
    ...rest,
    ...(source ? { source } : {}),
    // 搭建模式标记（server/engine/build-modes.ts）：列里是 JSON 文本，对外是对象（没有 = null）
    ...(s.build !== undefined ? { build: parseSessionBuild(s.build) } : {}),
    ...(s.archived !== undefined ? { archived: s.archived ? 1 : 0 } : {}),
    ...(s.needsResume !== undefined ? { needsResume: s.needsResume ? 1 : 0 } : {}),
  };
}
/** 会话对外形状 + 确认方式：approvalMode（会话自己的设置，null = 跟随 Agent）与 effectiveApprovalMode（实际生效的） */
async function wireSessionWithMode<T extends Partial<SessionRow> & { agentId: string }>(ctx: Context, s: T, agentCfg?: Partial<AgentConfig>) {
  // 只读 Solo / 沙箱确认两个开关：用运行内部的只读免检读取（看得到会话但看不到 Agent 的人也要知道实际怎么确认）
  let cfg = agentCfg ?? (((await resource({ ...ctx, trusted: true }, s.agentId, "agent").catch(() => null))?.data ?? {}) as Partial<AgentConfig>);
  // Kumi：行上的开关不算数，没设确认方式的会话跟「权限与执行」的默认确认方式（server/engine/kumi.ts resolveKumiConfig 同一条）
  // 会话设的比设置更宽松（设置后来收紧了）时按设置算（server/engine/approval-mode.ts sessionApprovalMode 同一条）
  if (isKumiConfig(cfg)) {
    const cap = (await (await import("./engine/kumi.ts")).kumiPermissions(ctx.workspaceId)).approval;
    return { ...wireSession(s), approvalMode: s.approvalMode ?? null, effectiveApprovalMode: capApprovalMode(effectiveApprovalMode(s.approvalMode, { ...cfg, ...kumiApprovalFlags(cap) }), cap) };
  }
  return { ...wireSession(s), approvalMode: s.approvalMode ?? null, effectiveApprovalMode: effectiveApprovalMode(s.approvalMode, cfg) };
}
/** Kumi 会话的确认方式不能比所有者在「Kumi 助手 → 权限与执行」里设的更宽松（ask < sandbox < solo；所有者自己也一样，要放宽先改设置） */
async function requireWithinKumiCap(ctx: Context, mode: ApprovalMode): Promise<void> {
  const cap = (await (await import("./engine/kumi.ts")).kumiPermissions(ctx.workspaceId)).approval;
  if (APPROVAL_RANK[mode] > APPROVAL_RANK[cap]) fail(403, "这个确认方式比工作空间所有者在「Kumi 助手 → 权限与执行」里设的更宽松，不能选");
}
/** 改会话的确认方式要能编辑这个会话的 Agent（工作空间角色编辑者以上，且对这个 Agent 有编辑权限） */
async function requireAgentEditable(ctx: Context, agentId: string): Promise<void> {
  const deny = () => fail(403, "只有能编辑这个 Agent 的人能改确认方式");
  if (ctx.role === "viewer" || ctx.role === "member") deny();
  const a = await resource(ctx, agentId, "agent").catch(() => null);
  if (!a || (a.permission !== "edit" && a.permission !== "manage")) deny();
}
/**
 * 发起一次运行。
 *
 * 这里 await 不会拖慢 HTTP 响应：`runWithHarness` 内部只 await 了"必须在 HTTP
 * 响应前确定"的同步校验与占位（鉴权、归档检查、API key 预检、并发上限、会话
 * 互斥事务），真正的模型对话在后台 `driveKumiRun()` 里跑（见
 * server/engine/wiring.ts 文件头的接口语义注释）。
 */
/** runs 列表接口返回的列（不含 snapshot），与改造前 SELECT 的列清单一致。 */
async function dispatchRun(
  ctx: Context,
  agentId: string,
  sessionId: string,
  input: string | RunRequest,
): Promise<string> {
  const { runId } = await runWithHarness(ctx, agentId, sessionId, input);
  return runId;
}
/** 与 server/engine/events.ts / server/engine/tools.ts 里同名的私有函数逐行一致
 * （那两处的注释已经解释过这份小工具函数为什么在每个文件里各自维护一份，而不是
 * from "../runtime" 导入：runtime.ts 第 3 期就要整体删除，不值得为了复用去改它的
 * 导出面）。 */
function messageText(m: any): string {
  return typeof m.content === "string"
    ? m.content
    : (m.content || [])
        .filter((x: any) => x.type === "text")
        .map((x: any) => x.text)
        .join("\n");
}


/** 配置类资源（bootstrap、GET /resources）：页面、文件、应用不在里面 */
async function listConfigResources(ctx: Context) {
  const { listAssets } = await import("./assets/repo");
  const { toResource } = await import("./store");
  const { summarizeResource } = await import("./resource-summary");
  return (await withKumiAccess(ctx, await withHiddenRefs(ctx, (await listAssets(ctx, { kinds: CONFIG_LIST_KINDS, withData: true, pageContent: false })).map(toResource)))).map(summarizeResource).map((r) => withoutProviderEndpoint(ctx, r));
}

/**
 * 模型连接的接口地址只给工作空间所有者（界面扫描 M3：查看者、成员在「模型连接」里看得到 http://127.0.0.1:端口/v1、第三方网关域名，
 * 对他们没有用处）。只在给界面的出口（bootstrap、GET /resources、GET /resources/:id）去掉；运行时读连接走 resource()，不受影响。
 */
function withoutProviderEndpoint<T extends { kind: string; data?: unknown }>(ctx: Context, r: T): T {
  // 沿用来的模型（server/provider-inherit.ts）：地址、服务商、模型名都是来源空间的事，界面上谁都不给，只给「来自哪个空间」
  const inh = r.kind === "provider" ? (r.data as { inherited?: unknown } | undefined)?.inherited : undefined;
  if (inh) return { ...r, data: { protocol: "inherit", model: "", inherited: inh } };
  if (r.kind !== "provider" || ctx.role === "owner" || ctx.system || !r.data || typeof r.data !== "object" || !("baseUrl" in (r.data as object))) return r;
  const { baseUrl: _b, ...data } = r.data as Record<string, unknown>;
  return { ...r, data };
}

/** bootstrap 的 settings（导出给测试：前端的内置技能条件按它算，tests/engine-app-creator.test.ts 校验与服务端一致） */
export async function workspaceData(ctx: Context) {
  const w = (await repo(Workspaces).findOne({
    where: { id: ctx.workspaceId },
    select: { id: true, settings: true },
  })) as any;
  // publish 里只取开关；previewDomain 是旧版工作空间自填的字段，平台内置后不再下发
  const { publish: storedPublish, previewDomain: _legacyPreviewDomain, ...stored } = JSON.parse(w.settings || "{}");
  const platformPublish = platformPublishConfig();
  return {
    ...stored,
    // 执行服务由平台统一提供（所有工作空间继承、只读）：开通没有。也是内置技能「应用构建」的条件，前端按 shared/builtin-skills.ts 算
    sandboxReady: !!platformSandbox(),
    // 平台托管的能力只告诉前端能不能用与可信主机，凭据只在服务端 env
    publish: { available: !!platformPublish, enabled: storedPublish?.enabled === true, urlTemplate: platformPublish?.urlTemplate ?? "" },
    platformHosts: platformTrustedHosts(),
    // 帮助站地址（KUMI_HELP_URL）：界面上的「怎么修 / 怎么解除」等按原因跳到帮助站的锚点；没配时这些链接退回产品内的说明
    helpUrl: helpBase(),
    // 外部 MCP 界面（交互卡片 §5.7）：平台配了沙箱代理域名才能开
    mcpApps: { available: !!process.env.MCP_APPS_SANDBOX_DOMAIN?.trim() },
    allowPrivateIntegrations: process.env.ALLOW_PRIVATE_INTEGRATIONS === "true",
    // 哪些平台能用 Kumi 的应用授权（托管，server/integrations/hosted.ts）：「连接 X」点了直接开授权页；只有平台名，不含任何凭据
    hostedOAuth: hostedPlatforms(),
    // 设置 · 数据与存储页的数据处理说明：用哪种数据库、运行明细保留多少天（server/engine/retention.ts）
    storage: { database: databaseKind(), retentionDays: Number(process.env.RETENTION_DAYS) || 90 },
  };
}
function databaseKind(): "sqlite" | "postgres" {
  return getDataSource().options.type === "postgres" ? "postgres" : "sqlite";
}
export { requestLocale };

const inviteUrlOf = (req: IncomingMessage, token: string) =>
  `${(process.env.KUMI_PUBLIC_URL || String(req.headers.origin || `http://${req.headers.host}`)).replace(/\/+$/, "")}/#/invite/${token}`;

/** 未撤销、未过期的公开链接条数（分享设置页的确认框用） */
async function activePublicLinkCount(workspaceId: string): Promise<number> {
  return repo(AssetLinks)
    .createQueryBuilder("l")
    .where("l.workspaceId = :ws", { ws: workspaceId })
    .andWhere("l.audience = :aud", { aud: "public" })
    .andWhere("l.revokedAt IS NULL")
    .andWhere("(l.expiresAt IS NULL OR l.expiresAt > :t)", { t: now() })
    .getCount();
}

/** 系统集成的 OAuth 回调地址：发起授权与界面显示都用它（KUMI_PUBLIC_URL 优先，否则按请求的 Host） */
const integrationRedirectUri = (req: IncomingMessage) => `${publicBaseUrl(req)}/api/integrations/oauth/callback`;
/** 要在平台登记回调地址的集成：OAuth 授权码模式（客户端凭据没有授权页、不需要回调地址） */
const usesRedirect = (r: Resource<IntegrationConfig>) => r.data?.auth?.type === "oauth2" && r.data.auth.oauth?.grantType !== "client_credentials";

/** 卡片动作的请求体（shared/card-action.ts）：状态里的 id 由服务端按卡片校验 */
const cardActionSchema = z
  .object({
    stepId: z.string().min(1).max(200),
    actionId: z.string().min(1).max(64),
    state: z
      .object({
        selected: z.array(z.string().max(64)).max(200).optional(),
        scores: z.record(z.number()).optional(),
        comments: z.record(z.string().max(2000)).optional(),
        decisions: z.record(z.enum(["accept", "ignore"])).optional(),
      })
      .strict()
      .default({}),
  })
  .strict();

/** automation 会话里自动规则写的说明带着规则 id（运行记录被清掉后页头仍能找到规则） */
function ruleNoteId(messages: any[]): string | undefined {
  for (const m of messages) {
    const d = typeof m.data === "string" ? (() => { try { return JSON.parse(m.data); } catch { return null; } })() : m.data;
    if (d?.customType === "kumi.rule_note" && typeof d?.details?.ruleId === "string") return d.details.ruleId;
  }
  return undefined;
}

/**
 * 接好一个平台（OAuth 回调、填好凭据、发布集成、MCP 授权）之后：公共本体还是空的，就在后台按数据包的默认口径生成并发布（先答后建，
 * server/ontology/default-core.ts）。不等它、不影响这次请求；首页打开时也会再检查一次
 */
/**
 * 接好一个平台之后：先在接口返回前让还在接它的会话退出搭建模式（界面紧接着刷新侧栏，不能还写「搭建中」），
 * 其余（默认本体、对话式上手往下走）放后台。调用处 await 它。
 */
async function platformConnected(ctx: Context, locale: Locale, integrationId?: string): Promise<void> {
  // 这次接入做完了（集成已发布、已连上）：还在接它的会话退出搭建模式（server/integrations/finish-builds.ts）
  if (integrationId)
    await import("./integrations/finish-builds.ts")
      .then((m) => m.finishIntegrationBuilds(ctx, integrationId))
      .catch((e) => console.warn("[integrations] 接入收尾失败：" + (e instanceof Error ? e.message : String(e))));
  void (async () => {
    await import("./ontology/default-core.ts").then((m) => m.ensureDefaultQuietly(ctx, locale));
    // 对话式上手停在「接上数据」：接好了就往下走，出第一个答案（server/onboarding/service.ts）
    await import("./onboarding/service.ts").then((m) => m.onPlatformConnected(ctx));
  })().catch(() => {});
}

export async function handleApi(req: IncomingMessage, res: ServerResponse) {
  try {
    const url = new URL(
        req.url || "/",
        `http://${req.headers.host || "localhost"}`,
      ),
      parts = url.pathname.slice(5).split("/").filter(Boolean);
    const method = req.method || "GET";
    // 应用令牌（app_…，工具后端回调用）：只能调 POST /apps/:ref/invoke，其他接口一律 401
    const appToken = /^Bearer (app_\S+)$/.exec(String(req.headers.authorization ?? ""))?.[1];
    if (appToken) {
      if (!(parts[0] === "apps" && parts[2] === "invoke" && method === "POST" && parts.length === 3)) fail(401, "应用令牌只能用于调用应用能力");
      const t = await resolveAppToken(appToken);
      if (!t) fail(401, "应用令牌无效或已过期");
      await handleAppsApi(req, res, t!.ctx, parts, method, { send, json }, { tokenRef: t!.ref, tokenScopes: t!.scopes, readOnly: t!.readOnly });
      return;
    }
    // Kumi 的 MCP 令牌（kat_ / krt_）只能用于 /mcp：带着它调 Kumi 的其他接口一律 403——外部 AI 客户端不能经 REST 自己批准写操作（MCP 服务端设计 §7.4）
    if (/^Bearer\s+(kat_|krt_)/i.test(String(req.headers.authorization ?? ""))) fail(403, "外部 AI 客户端的令牌只能用于 Kumi 的 MCP 服务，不能调用其他接口", undefined, { code: "mcp_token_rejected" });
    // Stripe webhook（计费 B5）：不登录、读原始请求体验签，必须在鉴权与 CSRF 检查之前（server/billing/payment-routes.ts）
    if (parts[0] === "billing" && parts[1] === "stripe" && (await handleStripeWebhookRequest(req, res, parts, method, send))) return;
    // Kumi 托管 Shopify 应用的 webhook 与 App URL（ho）：不登录、读原始请求体验签，同样在鉴权与 CSRF 检查之前（server/integrations/shopify-webhooks.ts）
    if (parts[0] === "integrations" && parts[1] === "shopify" && (await (await import("./integrations/shopify-webhooks.ts")).handleShopifyRequest(req, res, parts, method, send))) return;
    // 官方模块的匿名提交（表单答卷、落地页数据信标）：外站跨域、不认 Cookie，自带 CORS，必须在 CSRF 检查之前（server/modules/public-router.ts）
    if (parts[0] === "public" && (parts[1] === "forms" || parts[1] === "landing-pages") && (await (await import("./modules/public-router.ts")).handlePublicModules(req, res, url))) return;
    const viaApiKey = !!bearerToken(req);
    // CSRF only applies to ambient cookie auth; a bearer token is never sent automatically.
    if (!viaApiKey && !["GET", "HEAD"].includes(method)) ensureOrigin(req);
    if (parts[0] === "auth") {
      if (method === "GET" && parts[1] === "status")
        return send(res, {
          setupRequired: !(await repo(Users).exists()),
          user: (await getUser(req)) || null,
          allowSignup: process.env.ALLOW_SIGNUP === "true",
          setupTokenRequired: setupTokenRequired(),
        });
      if (
        method === "POST" &&
        ["setup", "login", "signup"].includes(parts[1])
      ) {
        await limitLogin(req);
        const body = await json(req, 10000);
        if (parts[1] === "setup") checkSetupToken((body as { setupToken?: unknown })?.setupToken);
        const user =
          parts[1] === "login"
            ? (await signIn(body))
            : (await signUp(body, parts[1] === "setup"));
        // 新账号记下注册时的界面语言；第一个工作空间（含示例内容）按这个语言建
        const lang = requestLocale(req);
        if (parts[1] !== "login") await repo(Users).update({ id: user.id }, { locale: lang });
        if (!(await workspaces(user.id)).length)
          await createWorkspace(user.id, translate(lang, "{name}的工作空间", { name: user.name }), lang, true, { timezone: requestTimeZone(req) });
        // 新账号：发验证邮件（没配发信时链接写进服务端日志）。不阻止使用、不加步骤（server/email-verify.ts）
        if (parts[1] !== "login") await sendEmailVerification(user.id, publicBaseUrl(req));
        await setLogin(res, user.id);
        return send(res, { user });
      }
      // 界面语言（个人菜单里切换）：存在账号上，换设备也一样
      if (method === "PATCH" && parts[1] === "locale") {
        const me = await requireUser(req);
        const b = parse(z.object({ locale: z.enum(["zh", "en", "ja"]) }), await json(req, 1000));
        await repo(Users).update({ id: me.id }, { locale: b.locale });
        return send(res, { ok: true, locale: b.locale });
      }
      // 外观（个人菜单里切换，docs/superpowers/specs/2026-10-26-dk-design.md）：存在账号上，换设备也一样
      if (method === "PATCH" && parts[1] === "theme" && parts.length === 2) {
        const me = await requireUser(req);
        const b = parse(z.object({ theme: z.enum(THEME_PREFS) }), await json(req, 1000));
        await repo(Users).update({ id: me.id }, { theme: b.theme });
        return send(res, { ok: true, theme: b.theme });
      }
      // 账号设置：改显示名、改密码（改密码后其他设备上的登录全部失效，当前这个保留）
      if (method === "PATCH" && parts[1] === "profile" && parts.length === 2) {
        const me = await requireUser(req);
        return send(res, await updateProfile(me.id, await json(req, 2000)));
      }
      if (method === "POST" && parts[1] === "password" && parts.length === 2) {
        await limitLogin(req);
        const me = await requireUser(req);
        return send(res, { ok: true, ...(await changePassword(req, me.id, await json(req, 2000))) });
      }
      // 邮箱验证：点开链接（不需要登录，令牌即凭据；按 IP 限流）、账号设置里重新发送（限频）、改邮箱（核对当前密码，改后变回未验证）
      if (method === "POST" && parts[1] === "verify-email" && parts.length === 2) {
        await limitLogin(req);
        return send(res, { ok: true, ...(await verifyEmailToken(((await json(req, 2000)) as { token?: unknown })?.token)) });
      }
      if (method === "POST" && parts[1] === "verify-email" && parts[2] === "resend" && parts.length === 3) {
        const me = await requireUser(req);
        return send(res, { ok: true, ...(await resendEmailVerification(me.id, publicBaseUrl(req))) });
      }
      if (method === "POST" && parts[1] === "email" && parts.length === 2) {
        await limitLogin(req);
        const me = await requireUser(req);
        return send(res, { ok: true, ...(await changeEmail(me.id, await json(req, 2000), publicBaseUrl(req))) });
      }
      if (method === "POST" && parts[1] === "logout") {
        await logout(req, res);
        return send(res, { ok: true });
      }
      fail(404, "接口不存在");
    }
    // 公开分享链接（server/assets/links.ts）：任何人无需登录、只读；按 IP 限流
    if (parts[0] === "public") {
      // 公开内容不进搜索引擎（错误响应也带上：无效链接页同样不该被收录）
      res.setHeader("X-Robots-Tag", "noindex, nofollow");
      res.setHeader("Referrer-Policy", "no-referrer");
    }
    if (parts[0] === "public" && parts[1] === "links" && parts[2] && method === "GET") {
      if (!(await checkRateLimit("public-link:" + clientIp(req)))) fail(429, "请求太频繁，请稍后重试");
      const { link, asset } = await openPublicLink(parts[2]);
      if (parts[3] === "file" && parts.length === 4) {
        if (asset.kind !== "file") fail(404, "链接无效或已失效");
        const f = await readAssetFile({ workspaceId: link.workspaceId, userId: "", role: "owner", system: true }, asset.id);
        // 一律下载，不在本站源下内联打开用户内容
        res.writeHead(200, {
          "Content-Type": f.mimeType,
          "Content-Length": f.bytes.byteLength,
          "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(f.fileName)}`,
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "sandbox",
          "Referrer-Policy": "no-referrer",
        });
        res.end(f.bytes);
        return;
      }
      if (parts.length !== 3) fail(404, "接口不存在");
      log.info("公开链接访问", { link: link.id, asset: asset.id });
      const d = asset.data ?? {};
      // 页脚的上下文：哪个工作空间、谁分享的、何时失效（只给名字，不给邮箱与 ID）
      const [ws, sharer] = await Promise.all([
        repo(Workspaces).findOne({ where: { id: link.workspaceId }, select: { id: true, name: true } }),
        repo(Users).findOne({ where: { id: link.createdBy }, select: { id: true, name: true } }),
      ]);
      return send(res, {
        name: asset.name,
        kind: asset.kind,
        // 消息的描述是去掉 Markdown 的纯文本摘录（server/assets，≤120 字），页面上两行截断
        description: asset.description,
        workspaceName: ws?.name ?? "",
        sharedBy: sharer?.name ?? "",
        expiresAt: link.expiresAt == null ? null : Number(link.expiresAt),
        updatedAt: Number(asset.updatedAt),
        content: asset.kind === "file" ? "" : String(d.content ?? ""),
        file: asset.kind === "file" ? { fileName: d.fileName ?? asset.name, mimeType: d.mimeType ?? "", size: Number(d.size) || 0 } : null,
      });
    }
    // 成员邀请链接（server/invites.ts）：打开链接时还没登录，所以在鉴权之前处理
    if (parts[0] === "invites" && parts[1]) {
      if (method === "GET" && parts.length === 2) return send(res, await inviteInfo(parts[1]));
      if (method === "POST" && parts[2] === "accept" && parts.length === 3) {
        await limitLogin(req);
        const me = await getUser(req);
        const body = me ? {} : ((await json(req, 10000)) as { name?: string; password?: string });
        const r = await acceptInvite(parts[1], me ? { userId: me.id } : { name: body?.name, password: body?.password, locale: requestLocale(req) });
        if (r.created) {
          // 邀请链接是所有者转发的，不能证明邮箱归属：新建的账号同样发验证邮件
          await sendEmailVerification(r.userId, publicBaseUrl(req));
          await setLogin(res, r.userId);
        }
        return send(res, { workspaceId: r.workspaceId });
      }
      fail(404, "接口不存在");
    }
    // MCP 的 OAuth 回调：公开路由，核对发起时下发的 state Cookie；结果一律是回调页（server/oauth-page.ts）
    if (parts[0] === "mcp" && parts[1] === "oauth" && parts[2] === "callback" && parts.length === 3 && method === "GET") {
      const lang = requestLocale(req);
      const state = url.searchParams.get("state") || "";
      const code = url.searchParams.get("code") || "";
      // 回调必须来自发起授权的那个浏览器：否则攻击者可以把自己发起的授权链接发给别人点，把别人的账号授权写进自己的连接
      if (!hasOauthStateCookie(req.headers.cookie, state)) return sendOAuthPage(res, 403, { lang, kind: "mcp", state: "expired", expiredBy: "cookie" });
      const entry = await takePendingAuth(state);
      if (!entry) return sendOAuthPage(res, 400, { lang, kind: "mcp", state: "expired", expiredBy: "state" });
      const { resource: mcpRes, ...page } = await oauthLanding(lang, "mcp", entry);
      // 用户在授权服务器上拒绝了（error=access_denied）或平台出错：state 已经用掉，给「重新连接」
      const err = url.searchParams.get("error");
      if (err)
        return sendOAuthPage(res, 400, err === "access_denied" ? { ...page, state: "denied" } : { ...page, reason: platformErrorReason(lang, page.service?.name ?? "", err, url.searchParams.get("error_description"), redactSecrets) });
      if (!code) return sendOAuthPage(res, 400, { ...page, reason: translate(lang, "授权服务器未返回 code") });
      try {
        const authCtx = await authorize(entry.userId, entry.workspaceId);
        // iss（RFC 9207）：授权服务器声明会带、或这次带了，就必须是发起授权的那台；不符不换 token（防混淆攻击）
        const iss = url.searchParams.get("iss") ?? undefined;
        await completeMcpAuthorization(authCtx, entry, { code, iss }, publicBaseUrl(req), oauthSignal(res));
        await audit(authCtx, "mcp.authorize.complete", entry.resourceId);
        // 重新授权好了：「最近一次使用时凭据无效」的记录作废（连接页卡片、会话提醒随之消失；server/mcp-health.ts）
        (await import("./mcp-health.ts")).markMcpHealthy(authCtx.workspaceId, entry.resourceId);
        await platformConnected(authCtx, lang);
      } catch (e) {
        if (e instanceof OAuthIssuerMismatchError)
          return sendOAuthPage(res, 400, { ...page, reason: translate(lang, "授权响应不是来自这个 MCP 服务的授权服务器，请回到 Kumi 重新发起授权。") });
        const f = oauthFailure(lang, e, code);
        return sendOAuthPage(res, f.status, { ...page, reason: f.reason });
      }
      const account = await mcpAuthorizedAccount(entry.resourceId);
      const capabilities = mcpRes ? mcpCapabilities(lang, mcpRes.data ?? {}) : undefined;
      // MCP 连接的凭据存在连接上，整个工作空间共用
      return sendOAuthPage(res, 200, { ...page, state: "ok", facts: { ...(account ? { account } : {}), ...(capabilities ? { capabilities } : {}), audience: "workspace" } });
    }
    // 系统集成的 OAuth 回调（server/integrations/oauth.ts）：公开路由，同样核对发起时下发的 state Cookie；结果一律是回调页
    if (parts[0] === "integrations" && parts[1] === "oauth" && parts[2] === "callback" && parts.length === 3 && method === "GET") {
      const lang = requestLocale(req);
      const state = url.searchParams.get("state") || "";
      if (!hasOauthStateCookie(req.headers.cookie, state)) return sendOAuthPage(res, 403, { lang, kind: "integration", state: "expired", expiredBy: "cookie" });
      const entry = await takePendingAuth(state, "integration");
      if (!entry) return sendOAuthPage(res, 400, { lang, kind: "integration", state: "expired", expiredBy: "state" });
      const { resource: _r, ...page } = await oauthLanding(lang, "integration", entry);
      // 用户在平台上拒绝了授权（error=access_denied 之类）：state 已经用掉，给「重新连接」；平台的说明脱敏、截断后转义显示
      const err = url.searchParams.get("error");
      if (err)
        return sendOAuthPage(res, 400, err === "access_denied" ? { ...page, state: "denied" } : { ...page, reason: platformErrorReason(lang, page.service?.name ?? "", err, url.searchParams.get("error_description"), redactSecrets) });
      const code = url.searchParams.get("code") || "";
      try {
        const { completeIntegrationAuth, integrationCapabilitiesOf } = await import("./integrations/oauth");
        const done = await completeIntegrationAuth(entry, code, url.searchParams);
        await audit(done.ctx, "integration.authorize.complete", done.integration.id, { scope: done.scope, ...(done.hosted ? { hosted: true } : {}) });
        const auto = await import("./integrations/auto-publish").then((m) => m.autoPublishConnected(done.ctx, done.integration.id, lang)).catch(() => null);
        // 托管授权成功、但这个账号用不了（Google 账号没有关联 Google Ads、缺权限……）：不说「已连接」，把修法写在页上，可以换个账号重新连接；
        // 也不算接好（不退出接入模式）——换个账号重新连接通过后照常自动发布、接着答
        if (done.hosted && auto && "note" in auto) return sendOAuthPage(res, 200, { ...page, unusable: true, reason: auto.note });
        await platformConnected(done.ctx, lang, done.integration.id);
        const capabilities = integrationCapabilitiesOf(lang, done.integration);
        return sendOAuthPage(res, 200, {
          ...page,
          state: "ok",
          facts: { ...(done.account ? { account: done.account } : {}), ...(capabilities ? { capabilities } : {}), audience: done.scope },
        });
      } catch (e) {
        const f = oauthFailure(lang, e, code);
        return sendOAuthPage(res, f.status, { ...page, reason: f.reason });
      }
    }
    // 回调页的「重新连接」（同源表单 POST，server/oauth-page.ts）：用连接页同一个发起入口重新拿授权地址，303 跳过去，在这个窗口里接着授权。
    // 回调页是从授权服务器跳回来的，请求头里没有工作空间：表单带上发起时的工作空间，按成员身份重新核对
    if (parts[0] === "oauth" && parts[1] === "restart" && parts.length === 2 && method === "POST") {
      const lang = requestLocale(req);
      const form = await formBody(req);
      const kind: OAuthKind = form.get("kind") === "integration" ? "integration" : "mcp";
      const returnTo = safeReturnHash(form.get("returnTo"));
      const base = { lang, kind, state: "error" as const, ...(returnTo ? { returnTo } : {}) };
      const me = await getUser(req);
      if (!me) return sendOAuthPage(res, 401, { ...base, reason: translate(lang, "登录已过期：回到 Kumi 登录后再重新连接。") });
      let service: OAuthPageInput["service"];
      try {
        const ws = form.get("ws") || "";
        const ctx = await authorize(me.id, ws);
        const r = await resource(ctx, form.get("id") || "", kind);
        const icon = kind === "integration" ? (r.data as { icon?: string } | undefined)?.icon : undefined;
        service = { id: r.id, name: r.name, workspaceId: ws, ...(icon ? { icon } : {}) };
        if (kind === "mcp") {
          requireOwner(ctx);
          const { authorizationUrl } = await startMcpAuthorization(ctx, r.id, publicBaseUrl(req), oauthSignal(res), { returnTo });
          if (!authorizationUrl) {
            // 已经有可用的令牌（刷新成功）：不用再去授权页
            const account = await mcpAuthorizedAccount(r.id);
            const capabilities = mcpCapabilities(lang, r.data ?? {});
            return sendOAuthPage(res, 200, { ...base, service, state: "ok", facts: { ...(account ? { account } : {}), ...(capabilities ? { capabilities } : {}), audience: "workspace" } });
          }
          await audit(ctx, "mcp.authorize.start", r.id);
          const state = authorizationUrl.searchParams.get("state");
          res.writeHead(303, { Location: authorizationUrl.toString(), "Cache-Control": "no-store", ...(state ? { "Set-Cookie": oauthStateCookie(state) } : {}) });
          return res.end();
        }
        const scope = (r.data as { credentialScope?: string } | undefined)?.credentialScope === "user" ? "user" : "workspace";
        const { startIntegrationAuth } = await import("./integrations/oauth");
        const out = await startIntegrationAuth(ctx, r.id, scope, integrationRedirectUri(req), returnTo);
        await audit(ctx, "integration.authorize.start", r.id, { scope, ...(out.hosted ? { hosted: true } : {}) });
        res.writeHead(303, { Location: out.authorizeUrl, "Cache-Control": "no-store", "Set-Cookie": oauthStateCookie(out.state, "/api/integrations/oauth") });
        return res.end();
      } catch (e) {
        const f = oauthFailure(lang, e, "");
        return sendOAuthPage(res, f.status, { ...base, ...(service ? { service } : {}), reason: f.reason });
      }
    }
    const user = viaApiKey ? { id: "", email: "", name: "" } : (await requireUser(req));
    // 外部 AI 客户端连接 Kumi 的同意页（MCP 服务端设计 §4.6，server/oauth-server/authorize.ts）：只接受登录（Cookie），必须是发起授权的那个浏览器
    if (parts[0] === "oauth" && parts[1] === "requests" && parts[2]) {
      if (viaApiKey) fail(403, "这个接口只对登录用户开放");
      const { consentView, consentDecision } = await import("./oauth-server/authorize.ts");
      const { mcpBase } = await import("./oauth-server/common.ts");
      if (method === "GET" && parts.length === 3) return send(res, await consentView(req, user.id, parts[2], String(req.headers["x-workspace-id"] || "") || null));
      if (method === "POST" && parts[3] === "decision" && parts.length === 4) {
        const b = parse(z.object({ approve: z.boolean(), workspaceId: z.string().max(80).optional(), scopes: z.array(z.string().max(40)).max(10).optional() }).strict(), await json(req, 5000));
        const base = mcpBase(req);
        if (!base) fail(503, "Kumi 的外部 AI 客户端连接还没开放：部署时需要配置 KUMI_PUBLIC_URL（https 地址）");
        return send(res, await consentDecision(req, user.id, parts[2], b, base!));
      }
      fail(404, "接口不存在");
    }
    // 空间内分享链接：登录用户打开，本空间成员获得查看权限，返回去哪个空间、哪个资产
    if (parts[0] === "links" && parts[1] && parts[2] === "open" && parts.length === 3 && method === "POST") {
      if (viaApiKey) fail(403, "这个接口只对登录用户开放");
      return send(res, await openWorkspaceLink(user.id, parts[1]));
    }
    if (parts[0] === "workspaces" && method === "POST" && parts.length === 1) {
      // API Key 不能建工作空间（先校验 Key：无效的回 401，有效的回 403）
      if (viaApiKey) requireInteractive(await requestContext(req));
      const body = parse(
        // plan: "internal"（计费 B4）：平台管理员建的工作空间直接进「内部」套餐；不是平台管理员时忽略
        z.object({ name: z.string().trim().min(1).max(60), plan: z.literal("internal").optional() }),
        await json(req, 5000),
      );
      // 新空间沿用创建者别的空间正在用的模型（server/provider-inherit.ts）：发起时所在的空间优先（只是提示，授权在里面按所有者身份判断）
      const prefer = String(req.headers["x-workspace-id"] ?? "").slice(0, 80) || null;
      return send(res, (await createWorkspace(user.id, body.name, requestLocale(req), true, { ...(body.plan ? { plan: body.plan } : {}), timezone: requestTimeZone(req), inheritModelFrom: prefer })), 201);
    }
    // 删除工作空间（server/workspace-delete.ts）：只有所有者、请求体 confirmName 与工作空间名完全一致；有运行在跑时 409。
    // 按路径里的 id 判定，不看 x-workspace-id；API Key 不能删（先校验 Key：无效的回 401，有效的回 403）
    if (parts[0] === "workspaces" && method === "DELETE" && parts.length === 2) {
      if (viaApiKey) requireInteractive(await requestContext(req));
      const { deleteWorkspace } = await import("./workspace-delete.ts");
      return send(res, await deleteWorkspace(user.id, parts[1], await json(req, 5000), { lang: requestLocale(req), timezone: requestTimeZone(req) }));
    }
    const ctx = await requestContext(req);
    // 计费 402 时通知所有者要知道是谁发的请求（计费 B7，server/billing/upgrade-requests.ts）
    rememberRequestContext(req, ctx);
    // 设置 → 已连接的外部应用（MCP 服务端设计 §4.7）：我的连接、所有者看全员的连接与两个开关、断开
    if (parts[0] === "oauth" && parts[1] === "grants") {
      const { connectedApps, disconnectGrant } = await import("./oauth-server/grants.ts");
      if (method === "GET" && parts.length === 2) return send(res, await connectedApps(ctx));
      if (method === "DELETE" && parts.length === 3) return send(res, await disconnectGrant(ctx, parts[2]));
      fail(404, "接口不存在");
    }
    if (parts[0] === "oauth" && parts[1] === "settings" && parts.length === 2 && method === "PATCH") {
      const { setWorkspaceMcpSettings } = await import("./oauth-server/grants.ts");
      const b = parse(z.object({ enabled: z.boolean().optional(), inlineConfirm: z.boolean().optional() }).strict(), await json(req, 2000));
      return send(res, await setWorkspaceMcpSettings(ctx, b));
    }
    // 「在 Kumi 里确认」页的数据（MCP 服务端设计 §7.4）：登录 Cookie，必须是授权这个连接的人；决定走现有的 POST /actions/:id/decision
    if (parts[0] === "mcp" && parts[1] === "confirm" && parts[2] && parts.length === 3 && method === "GET") {
      const { confirmPageView } = await import("./mcp-server/confirm.ts");
      return send(res, await confirmPageView(ctx, parts[2], requestLocale(req)));
    }
    if (parts[0] === "apps" || parts[0] === "store") {
      // 应用是给登录用户用的界面：API Key 会以创建者身份调用应用能力，并绕开应用栏里的人工审批
      if (ctx.apiKeyId) fail(403, "应用与商店接口需要登录使用，不接受 API Key");
      if (await handleAppsApi(req, res, ctx, parts, method!, { send, json })) return;
    }
    // 界面发起的工具调用（交互卡片 §5.6）：应用页、会话里的工具界面经 Kumi 页面转来；只接受登录（界面替用户点按钮，不给 API Key）
    if (parts[0] === "ui" && parts[1] === "calls" && parts.length === 2 && method === "POST") {
      if (ctx.apiKeyId) fail(403, "界面调用需要登录使用，不接受 API Key");
      const { uiToolCall } = await import("./engine/ui/calls");
      const ac = new AbortController();
      res.on("close", () => {
        if (!res.writableFinished) ac.abort();
      });
      return send(res, await uiToolCall(ctx, await json(req, 2 * 1024 * 1024), ac.signal));
    }
    // 外部 MCP 界面的 HTML（交互卡片 §5.7）：要能看这个会话、会话的 Agent 绑着这个 MCP 且资源开着界面；给 HTML、CSP、沙箱代理的源
    if (parts[0] === "ui" && parts[1] === "mcp-resource" && parts.length === 2 && method === "GET") {
      if (ctx.apiKeyId) fail(403, "界面调用需要登录使用，不接受 API Key");
      const { readUiResource, mcpProxyOrigin } = await import("./engine/ui/mcp");
      const { cspFor } = await import("./engine/ui/csp");
      const mcpId = url.searchParams.get("mcpId") ?? "";
      const sha = url.searchParams.get("sha") ?? "";
      const s = await ownSession(ctx, url.searchParams.get("sessionId") ?? "", "view");
      const r = await resource(ctx, mcpId, "mcp");
      const agent = (await resource(ctx, s.agentId, "agent")).data as { mcpIds?: string[] };
      if (!r.data.uiEnabled || !(agent.mcpIds ?? []).includes(r.id)) fail(403, "这个会话的 Agent 已经不能用这个 MCP 服务的界面");
      const row = await readUiResource(ctx, r.id, sha);
      const meta = JSON.parse(row.meta || "{}") as { csp?: unknown; prefersBorder?: boolean };
      return send(res, { uri: row.uri, html: row.html, csp: cspFor(meta.csp as never), prefersBorder: meta.prefersBorder ?? null, proxyOrigin: mcpProxyOrigin(ctx.workspaceId, r.id), name: r.name });
    }
    // 界面告诉 Agent 的状态（交互卡片 §5.6，ui/update-model-context）
    if (parts[0] === "ui" && parts[1] === "context" && parts.length === 2 && method === "PUT") {
      if (ctx.apiKeyId) fail(403, "界面调用需要登录使用，不接受 API Key");
      const { putUiContext } = await import("./engine/ui/context");
      return send(res, await putUiContext(ctx, await json(req, 64 * 1024)));
    }
    // Agent 评估（API Key 可以用：接进 CI；受 Agent 范围限制）
    if (parts[0] === "evals" && (await handleEvalsApi(req, res, ctx, parts, method!, url, { send, json }))) return;
    // 本体：定义（草稿 / 发布 / 回滚 / 版本）、场景（server/ontology/routes.ts）
    if (parts[0] === "ontology" && (await handleOntologyApi(req, res, ctx, parts, method!, url, { send, json }))) return;
    // 自动化：按时间的 + 本体自动规则的统一列表与操作（server/automations/routes.ts）
    if (parts[0] === "automations" && (await (await import("./automations/routes.ts")).handleAutomationsApi(req, res, ctx, parts, method!, requestLocale(req), { send, json }))) return;
    // Kumi 官方模块（表单、落地页）的工作空间开关与数量（server/modules/settings.ts）
    if (parts[0] === "modules" && (await (await import("./modules/settings.ts")).handleModulesApi(req, res, ctx, parts, method!, { send, json }, url))) return;
    // 表单：草稿 / 修订号 / 版本 / 发布 / 回滚 / 状态 / 预览链接 / 提交密钥（server/forms/api.ts，契约 shared/forms/api.ts）
    if (parts[0] === "forms" && (await (await import("./forms/api.ts")).handleFormsApi(req, res, ctx, parts, method!, { send, json }))) return;
    // 落地页：草稿 / 版本 / 页面检查 / 发布与托管 / 改地址 / 图片 / ZIP / 复制到资产库 / 数据（server/landing-pages/api.ts，契约 shared/landing-pages/api.ts）
    if (parts[0] === "landing-pages" && (await (await import("./landing-pages/api.ts")).handleLandingPagesApi(req, res, ctx, parts, method!, { send, json }))) return;
    // A/B 测试（资产 ab_test，计划 2026-11-22-ptengine-native Task 19）：详情、草稿设置、版本 B 的读写与撤回、「B 改了」（server/abtests/api.ts，契约 shared/abtests/api.ts）；
    // 前提检查与新建挂在落地页下（/landing-pages/:id/ab-test-prereq、/landing-pages/:id/ab-tests）
    if (parts[0] === "ab-tests" && (await (await import("./abtests/api.ts")).handleAbTestsApi(req, res, ctx, parts, method!, { send, json }))) return;
    // 站内触达（资产 onsite_message，计划 2026-11-22-ptengine-native Task 26）：建草稿、档案归属预判、详情、前提检查（server/onsite/api.ts，契约 shared/onsite/api.ts）
    if (parts[0] === "onsite-messages" && (await (await import("./onsite/api.ts")).handleOnsiteApi(req, res, ctx, parts, method!, url, { send, json }))) return;
    // 企划（资产 plan，设计 2026-11-19 §5、§5.4）：草稿 / 候选与采用 / 修订 / 一次性 AI 能力 / 存回本体 / 前提信息摘要（server/plans/api.ts）
    if (parts[0] === "plans" && (await (await import("./plans/api.ts")).handlePlansApi(req, res, ctx, parts, method!, { send, json }))) return;
    // 设计规范（资产 design_spec，设计 2026-11-19 §4）：列表、新建（官网 / 手册解析、手填）、保存、重新解析、回到某一版（server/design-spec/api.ts，契约 shared/design-spec/api.ts）
    if (parts[0] === "design-specs" && (await (await import("./design-spec/api.ts")).handleDesignSpecsApi(req, res, ctx, parts, method!, { send, json }))) return;
    // Ptengine（设计 2026-11-19 §14、§15）：登录 Ptengine 导入档案、档案详情与重新连接、经档案连接凭证的代理（server/integrations/ptengine/api.ts）
    // 客户自定义域名（设计 2026-11-22-domains §3）：添加、检测、重新签发、重新开始、改档案、删除（server/domains/api.ts）
    if (parts[0] === "domains" && (await (await import("./domains/api.ts")).handleDomainsApi(req, res, ctx, parts, method!, url, { send, json }))) return;
    if (parts[0] === "ptengine" && (await (await import("./integrations/ptengine/api.ts")).handlePtengineApi(req, res, ctx, parts, method!, url, { send, json }))) return;
    // 图片资产：正文 GET /api/files/:assetId/:file（能看图片或任一引用它的资产）、上传 POST /api/images（server/images/api.ts）
    if ((parts[0] === "files" || parts[0] === "images") && (await (await import("./images/api.ts")).handleImagesApi(req, res, ctx, parts, method!, { send, json }))) return;
    // 字体资产（file，mime font/*，设计 2026-11-19 §7）：上传、字体库列表（server/fonts/api.ts）；正文与图片同一个 /api/files 接口
    if (parts[0] === "fonts" && (await (await import("./fonts/api.ts")).handleFontsApi(req, res, ctx, parts, method!, { send }))) return;
    // 落地页组件（资产 lp_component，设计 §16）
    if (parts[0] === "lp-components" && (await (await import("./landing-pages/api.ts")).handleLpComponentsApi(req, res, ctx, parts, method!, { send, json }))) return;
    // 界面配置资产：侧栏与首页「今天」的生效界面、表单保存、撤回 / 回退 / 恢复团队默认 / 用这份界面（server/ui-config/routes.ts）
    if (parts[0] === "ui-config" && (await (await import("./ui-config/routes.ts")).handleUiConfigApi(req, res, ctx, parts, method!, { send, json }))) return;
    // 平台管理 · 回答质量：质量把关每项检查按天的命中次数（只读；server/engine/quality/telemetry.ts，设计 §3.7）
    if (parts[0] === "admin" && parts[1] === "quality" && parts.length === 2 && method === "GET") {
      const { requirePlatformAdminFor } = await import("./platform-admin.ts");
      await requirePlatformAdminFor(ctx);
      const { qualityDaily } = await import("./engine/quality/telemetry.ts");
      return send(res, await qualityDaily(Number(url.searchParams.get("days")) || 14));
    }
    // 平台管理 · 域名健康：最近一次客户域名对账报告（孤儿主机名、分发 Worker 绑定、修过的路径表）与「立即对账」（server/domains/routes.ts）
    if (parts[0] === "admin" && parts[1] === "domains" && ((parts.length === 2 && method === "GET") || (parts.length === 3 && parts[2] === "reconcile" && method === "POST"))) {
      const { requirePlatformAdminFor } = await import("./platform-admin.ts");
      await requirePlatformAdminFor(ctx);
      const D = await import("./domains/routes.ts");
      if (method === "POST") {
        if (!(await D.domainHealth()).configured) fail(409, "平台没有配置客户自定义域名", undefined, { code: "domains_unconfigured" });
        await D.reconcileNow();
      }
      return send(res, await D.domainHealth());
    }
    // 平台管理 · 域名健康页里的「离线沙箱出口自检」：最近一次结果与「立即自检」（区块坐标测量用的离线沙箱网络层没有出口，server/landing-pages/measure-probe.ts）
    if (parts[0] === "admin" && parts[1] === "measure-probe" && ((parts.length === 2 && method === "GET") || (parts.length === 3 && parts[2] === "run" && method === "POST"))) {
      const { requirePlatformAdminFor } = await import("./platform-admin.ts");
      await requirePlatformAdminFor(ctx);
      const P = await import("./landing-pages/measure-probe.ts");
      const { platformSandbox } = await import("./engine/sandbox.ts");
      const { blockConfigWriteEnabled } = await import("./integrations/ptengine/proxy.ts");
      const configured = !!platformSandbox();
      if (method === "POST") {
        if (!configured) fail(409, "平台还没有开通执行服务", undefined, { code: "sandbox_unconfigured" });
        await P.runMeasureProbe();
      }
      const probe = await P.latestMeasureProbe();
      return send(res, { configured, writeEnabled: blockConfigWriteEnabled(), maxAgeMs: P.probeMaxAgeMs(), probe, problem: probe && probe.ok && Date.now() - probe.at < P.probeMaxAgeMs() ? null : P.probeProblem(probe) });
    }
    // 计费：套餐与账单、用量、平台管理「订阅」（server/billing/routes.ts，计费计划 §A.8）
    if (isBillingPath(parts) && (await handleBillingApi(req, res, ctx, parts, method!, url, { send, json }))) return;
    // 首页「试试」与输入框下的一行（单一主助手设计 §4.1）：按已有本体、最近的会话、自建的自动规则就地拼，不调模型
    if (parts[0] === "home" && parts[1] === "suggestions" && parts.length === 2 && method === "GET") {
      const { homeSuggestions } = await import("./home-suggestions");
      return send(res, await homeSuggestions(ctx, { locale: requestLocale(req) }));
    }
    // 对话式上手（server/onboarding/routes.ts）：第一次进工作空间建「开始使用 Kumi」、点选、接着做
    if (parts[0] === "onboarding" && (await (await import("./onboarding/routes.ts")).handleOnboardingApi(req, res, ctx, parts, method!, requestLocale(req), { send, json }))) return;
    // 平台管理 · 试点（三个成功指标与卡点）、回答下面的「这条回答不对」（server/pilot/）
    if ((parts[0] === "feedback" || (parts[0] === "admin" && parts[1] === "pilot")) && (await (await import("./pilot/routes.ts")).handlePilotApi(req, res, ctx, parts, method!, url, { send, json }))) return;
    // 平台管理 · 上手埋点：所有者注册到第一个真实答案的时长与完成率、成员第一天问出第一个问题的比例
    if (parts[0] === "admin" && parts[1] === "onboarding" && parts.length === 2 && method === "GET") {
      const { requirePlatformAdminFor } = await import("./platform-admin.ts");
      await requirePlatformAdminFor(ctx);
      const days = Number(url.searchParams.get("days")) || 30;
      return send(res, await (await import("./onboarding/service.ts")).onboardingStats(Date.now() - days * 86_400_000));
    }
    // 首页「今天」（server/today/service.ts）：只读后台检测好的结果，不现算；反馈（看了 / 今天先不看 / 不再提醒这类）与每类的开关
    if (parts[0] === "home" && parts[1] === "today") {
      const today = await import("./today/service.ts");
      if (parts.length === 2 && method === "GET") return send(res, await today.todayFor(ctx));
      if (parts[2] === "seen" && parts.length === 3 && method === "POST") return send(res, await today.todayShown(ctx, ((await json(req, 16 * 1024)) as { keys?: unknown }).keys));
      if (parts[2] === "feedback" && parts.length === 3 && method === "POST") return send(res, await today.todayFeedbackFor(ctx, (await json(req, 4 * 1024)) as Record<string, unknown>));
      if (parts[2] === "prefs" && parts.length === 3 && method === "GET") return send(res, await today.todayPrefsFor(ctx));
    }
    // 「等你处理」（server/decisions/service.ts，契约 docs/superpowers/specs/2026-10-26-decision-contract.md）：清单、拍板、撤回、撤回后重新做
    if (parts[0] === "decisions") {
      const D = await import("./decisions/service.ts");
      if (parts.length === 1 && method === "GET") return send(res, await D.listDecisions(ctx));
      if (parts[1] === "decide" && parts.length === 2 && method === "POST") {
        const b = (await json(req, 8 * 1024)) as { itemId?: unknown; actionId?: unknown; input?: unknown };
        return send(res, await D.decide(ctx, String(b.itemId ?? ""), String(b.actionId ?? ""), typeof b.input === "string" ? b.input : undefined));
      }
      if (parts[1] === "receipts" && parts[3] === "revert" && parts.length === 4 && method === "POST") return send(res, await D.revertDecision(ctx, parts[2]));
      if (parts[1] === "receipts" && parts[3] === "redo" && parts.length === 4 && method === "POST") return send(res, await D.redoDecision(ctx, parts[2]));
    }
    // 学一下（server/learn/service.ts，设计 docs/superpowers/specs/2026-10-26-l-design.md §7）：结果卡现取、逐条 / 全部撤回
    if (parts[0] === "learnings") {
      const L = await import("./learn/service.ts");
      if (parts[1] === "batches" && parts.length === 3 && method === "GET") return send(res, await L.batchView(ctx, parts[2]));
      if (parts[1] === "batches" && parts[3] === "revert" && parts.length === 4 && method === "POST") return send(res, await L.revertBatch(ctx, parts[2]));
      if (parts[1] === "items" && parts[3] === "revert" && parts.length === 4 && method === "POST") return send(res, await L.revertItem(ctx, parts[2]));
    }
    // 缺什么自己提（流 g，server/suggestions/service.ts）：「不再提」的建议与恢复（设置 → 个性化；只给所有者）
    if (parts[0] === "suggestions") {
      const SG = await import("./suggestions/service.ts");
      if (parts[1] === "muted" && parts.length === 2 && method === "GET") return send(res, { items: await SG.mutedSuggestions(ctx) });
      if (parts[2] === "unmute" && parts.length === 3 && method === "POST") return send(res, await SG.unmuteSuggestion(ctx, parts[1]));
    }
    if (parts[0] === "bootstrap" && method === "GET") {
      const list = await workspaces(user.id);
      // 会话不再全量下发（规模化审查 S-04 / S-05）：只带侧边栏「最近」（真实会话、未归档、最近 30 个）与运行中的会话；
      // 全部会话、⌘K 走 GET /sessions。可见性与 API Key 的 Agent 范围在 session-list 里统一处理
      const { listSessions, activeSessions, agentRunCounts, agentLastUsedAt, unreadSessionCount } = await import("./engine/session-list");
      // 侧栏「最近」：真实会话 + 自动规则建的会话（带「自动规则」标记，本体 P1 N7）
      const recent = await listSessions(ctx, { kinds: ["conversation", "automation"], archived: false }, { limit: 30, withTotal: false });
      // 主助手 Kumi（单一主助手设计 §3.1）：没有就补建（启动时 ensureKumiAgents 已补过，这里兜住之后新建的工作空间）
      const { kumiAgentId } = await import("./engine/kumi.ts");
      const kumiId = await kumiAgentId(ctx, requestLocale(req)).catch((e) => {
        console.warn("[bootstrap] 补建 Kumi 失败：" + (e instanceof Error ? e.message : String(e)));
        return null;
      });
      // 只带配置类（Agent、技能、工具、MCP、模型连接、记忆）：页面、文件、应用可以有成千上万个，
      // 资产库分页读、会话的产出按会话读（GET /sessions/:id/artifacts）、详情页按需 GET /resources/:id
      const resources = await listConfigResources(ctx);
      // 工作空间还没记时区（脚本或旧客户端建的）：所有者第一次打开时记下他浏览器的时区（server/workspace-timezone.ts）
      await (await import("./workspace-timezone.ts")).adoptCreatorTimezone(ctx, requestTimeZone(req)).catch((e) => console.warn("[bootstrap] 记工作空间时区失败：" + (e instanceof Error ? e.message : String(e))));
      const settings = await workspaceData(ctx);
      // Kumi 现在会不会落到演示模型（首页与对话输入框上方的「还没有接模型」提示；与运行时同一个选择顺序）
      const demoModel = kumiId ? await (await import("./engine/kumi.ts")).kumiUsesDemoModel(ctx.workspaceId).catch(() => false) : false;
      // 还没有模型、而自己管着的别的空间有在用的模型：提示里给「一键沿用」（server/provider-inherit.ts），写出来自哪个空间
      const inheritFrom =
        demoModel && ctx.role === "owner" && !ctx.apiKeyId ? ((await (await import("./provider-inherit.ts")).inheritCandidateCached(ctx.userId, ctx.workspaceId))?.workspaceName ?? null) : null;
      // @ 选择器「交给 Agent 回答」组的团队常用：Kumi 不列
      const builders = new Set(hiddenAgentIdsOf(settings));
      const { agentPicks } = await import("./recommend");
      return send(res, {
        user,
        workspaces: list,
        workspace: list.find((w) => w.id === ctx.workspaceId),
        resources,
        // @ 选择器的「团队常用」（server/recommend.ts）
        ...(await agentPicks(ctx.workspaceId, user.id, new Map(resources.filter((r) => r.kind === "agent").map((r) => [r.id, { ready: (r.data as { status?: string })?.status === "ready" }])), builders)),
        // approval：Kumi 会话的默认确认方式（「权限与执行」）
        ...(kumiId
          ? (() => {
              const a = assistantSettingsOf(settings);
              const p = kumiPermissionsOf(a?.permissions);
              return { assistant: { agentId: kumiId, canEdit: ctx.role === "owner", version: a?.version ?? 1, approval: p.approval, autoApprove: userAutoApproveOf(a, ctx.userId), memberAutoApprove: p.memberAutoApprove, demoModel, ...(inheritFrom ? { inheritFrom } : {}) } };
            })()
          : {}),
        recentSessions: recent.items,
        activeSessions: await activeSessions(ctx),
        agentRuns7d: await agentRunCounts(ctx, 7),
        agentLastUsed: await agentLastUsedAt(ctx),
        settings,
        apps: { pinned: await pinnedApps(ctx) },
        // 界面配置资产（侧栏提上来的入口与应用、首页「今天」的板块）：生效 = 团队默认 ⊕ 个人改动；API Key 没有界面
        ...(ctx.apiKeyId ? {} : { ui: await (await import("./ui-config/service.ts")).uiStateFor(ctx) }),
        // 孵化你的 Kumi（server/onboarding/hatch.ts）：所有者侧栏顶部的名字与进度、首页空白画布 / 格子；不在孵化里的是 null
        ...(ctx.apiKeyId ? {} : { hatch: await (await import("./onboarding/hatch.ts")).hatchView(ctx).catch(() => null) }),
        isPlatformAdmin: await isPlatformAdmin(user.id),
        // 账号设置里平台管理员身份的来源（按用户 ID / 按已验证的邮箱），或「验证邮箱后成为平台管理员」；不相干的人没有这个字段
        ...(await platformAdminStatus(user.id).then((p) => (p ? { platformAdmin: p } : {}))),
        unreadNotifications: await unreadCount(ctx),
        // 侧栏「团队 → 自动化」的数量（与自动化列表的「全部」同一口径）
        automations: await (await import("./automations/routes.ts")).automationsTotal(ctx).catch(() => 0),
        // 未读会话数（最近一次运行在我上次打开之后才结束），侧栏「最近」的提示
        unreadSessions: await unreadSessionCount(ctx),
        // 账户菜单「自动规则的提醒同时发邮件」：配了邮件服务、且有通知别人的规则时才有（本体 P1 N5）
        ...(await (await import("./ontology/rules.ts")).ruleMailSetting(ctx).then((v) => (v === null ? {} : { ruleMail: v }))),
      });
    }
    // 「工作空间设置 → Kumi 助手」（server/engine/kumi.ts；单一主助手 S1-5）：编辑者及以上能看能改
    // 工作空间时区（自动化、自动规则、提醒汇总与指标切日期都按它；server/workspace-timezone.ts）：所有者能改，其他人只读
    if (parts[0] === "settings" && parts[1] === "timezone" && parts.length === 2) {
      const tzm = await import("./workspace-timezone.ts");
      if (method === "GET") return send(res, { timezone: await tzm.workspaceTimezone(ctx.workspaceId), canEdit: ctx.role === "owner" && !ctx.apiKeyId });
      if (method === "PUT") {
        if (ctx.role !== "owner" || ctx.apiKeyId) fail(403, "只有所有者能改工作空间时区");
        const b = parse(z.object({ timezone: z.string().min(1).max(64) }), await json(req, 2000));
        const timezone = await tzm.changeWorkspaceTimezone(ctx, b.timezone);
        await audit(ctx, "settings.timezone", ctx.workspaceId, { timezone });
        return send(res, { timezone, canEdit: true });
      }
    }
    if (parts[0] === "settings" && parts[1] === "assistant" && parts.length === 2) {
      const kumi = await import("./engine/kumi.ts");
      if (method === "GET") return send(res, await kumi.assistantSettingsView(ctx));
      if (method === "PUT") {
        const b = parse(
          z.object({
            // 超长的由 updateAssistantSettings 给出「最多 4000 字」的说法
            teamNote: z.string().max(20000).optional(),
            providerId: z.string().max(120).nullable().optional(),
            model: z.string().max(200).nullable().optional(),
            disabled: z.object({ skills: z.array(z.string().max(120)).max(2000), tools: z.array(z.string().max(120)).max(2000), mcps: z.array(z.string().max(120)).max(2000), integrations: z.array(z.string().max(120)).max(2000) }).partial().optional(),
            // 「权限与执行」（只有所有者能改）：给出的部分覆盖原来的，数字由 kumiPermissionsOf 夹到允许范围
            permissions: z
              .object({
                approval: z.enum(["ask", "sandbox", "solo"]),
                autoApprove: z.array(z.string().min(1).max(80)).max(40),
                memberAutoApprove: z.boolean(),
                tableWrite: z.boolean(),
                artifactEnabled: z.boolean(),
                interactiveUi: z.boolean(),
                workspaceAssets: z.boolean(),
                memoryWrite: z.boolean(),
                delegate: z.object({ mode: z.enum(["all", "some", "none"]), agentIds: z.array(z.string().max(120)).max(200) }).partial(),
                limits: z.object({ maxTurns: z.number().int(), timeoutSeconds: z.number().int(), approvalTimeoutSeconds: z.number().int(), reasoningLevel: z.enum(["auto", "off", "minimal", "low", "medium", "high", "xhigh", "max"]), parallelSubtasks: z.number().int() }).partial(),
              })
              .partial()
              .optional(),
            baseVersion: z.number().int().optional(),
          }),
          await json(req, 200000),
        );
        return send(res, await kumi.updateAssistantSettings(ctx, b));
      }
    }
    // 个性化：个人记忆「关于你」与开关（server/memory/routes.ts）；工作空间整体开关 PATCH /settings/personal-memory
    if ((parts[0] === "me" && parts[1] === "memory") || (parts[0] === "settings" && parts[1] === "personal-memory")) {
      const { handleMemoryApi } = await import("./memory/routes.ts");
      if (await handleMemoryApi(req, res, ctx, parts, method!, url, { send, json })) return;
    }
    // 自己在这个工作空间的偏好：自动规则的每日汇总邮件开关（本体 P1 N5）
    if (parts[0] === "me" && parts[1] === "membership" && parts.length === 2 && method === "PATCH") {
      const b = parse(z.object({ ruleMail: z.boolean() }), await json(req, 1000));
      return send(res, await (await import("./ontology/rules.ts")).setRuleMail(ctx, b.ruleMail));
    }
    if (parts[0] === "members") {
      requireOwner(ctx);
      if (method === "GET" && parts.length === 1)
        return send(
          res,
          await repo(Memberships)
            .createQueryBuilder("m")
            .innerJoin("users", "u", "m.userId = u.id")
            .select(["u.id AS id", "u.name AS name", "u.email AS email", "m.role AS role"])
            .where("m.workspaceId = :ws", { ws: ctx.workspaceId })
            .getRawMany(),
        );
      if (method === "GET" && parts[1] === "invites" && parts.length === 2) return send(res, await listInvites(ctx));
      // 重新生成邀请链接：旧链接作废，返回新链接
      if (method === "POST" && parts[1] === "invites" && parts[2] && parts[3] === "reissue" && parts.length === 4) {
        const { token, invite } = await reissueInvite(ctx, parts[2]);
        return send(res, { invite, inviteUrl: inviteUrlOf(req, token) });
      }
      if (method === "DELETE" && parts[1] === "invites" && parts[2]) {
        await revokeInvite(ctx, parts[2]);
        return send(res, { ok: true });
      }
      if (method === "POST" && parts.length === 1) {
        // 添加成员 = 生成一次性邀请链接（不再用所有者设的密码建号、不再静默复用已有账号，安全审查 C1）
        const { token, invite } = await createInvite(ctx, (await json(req, 10000)) as { email: string; role: string });
        const inviteUrl = inviteUrlOf(req, token);
        // 发信是可替换的占位（server/mail.ts）：默认不发，界面照旧给链接；emailed 表示这次是否已发出
        const emailed = await sendInviteMail({ to: invite.email, workspaceName: (await repo(Workspaces).findOne({ where: { id: ctx.workspaceId }, select: { id: true, name: true } }))?.name ?? "", inviterName: (await repo(Users).findOne({ where: { id: ctx.userId }, select: { id: true, name: true } }))?.name ?? "", inviteUrl, role: invite.role, expiresAt: invite.expiresAt, locale: requestLocale(req) });
        return send(res, { invite, inviteUrl, emailed });
      }
      // 移出前的交接情况：名下资产（按类型）、API Key、正在运行的会话
      if (method === "GET" && parts[1] && parts[2] === "handover" && parts.length === 3) return send(res, await handoverSummary(ctx, parts[1]));
      // 改成员角色（K-15）：所有者 / 编辑者 / 查看者；不能改自己，至少保留一位所有者（server/members.ts）
      if (method === "PATCH" && parts[1] && parts.length === 2) {
        const b = parse(z.object({ role: z.enum(["owner", "editor", "member", "viewer"]) }), await json(req, 1000));
        const r = await changeMemberRole(ctx, parts[1], b.role);
        if (r.changed) await audit(ctx, "member.role", parts[1], { role: r.role, previous: r.previous });
        return send(res, { ok: true, role: r.role, previous: r.previous });
      }
      // 转让所有者身份：对方成为所有者，自己改为编辑者；要输入工作空间名称确认
      if (method === "POST" && parts[1] && parts[2] === "transfer-owner" && parts.length === 3) {
        const b = parse(z.object({ confirmName: z.string().max(200) }), await json(req, 1000));
        const r = await transferOwnership(ctx, parts[1], b.confirmName);
        await audit(ctx, "member.owner.transfer", parts[1], { role: "owner", previous: r.previous, self: "editor" });
        return send(res, { ok: true });
      }
      // 移出成员：名下有资产时 ?transferTo= 指定接收人（docs/superpowers/specs/2026-10-07-asset-governance-design.md §5）
      if (method === "DELETE" && parts[1] && parts.length === 2) {
        const transferTo = url.searchParams.get("transferTo") || null;
        const r = await removeMember(ctx, parts[1], transferTo);
        // 本体（P1 N2）：负责人保留原值、显示「（已离开）」；自动规则那一半由登记的钩子做
        await (await import("./ontology/owners.ts")).onMemberRemoved(ctx, parts[1]);
        // 个人记忆：他在这个工作空间里的「关于你」与对话摘要一起删掉
        await (await import("./memory/store.ts")).forgetMember(ctx.workspaceId, parts[1]);
        await audit(ctx, "member.remove", parts[1], { transferTo, transferred: r.transferred, revokedKeys: r.revokedKeys, archivedConversations: r.archivedConversations });
        return send(res, { ok: true, ...r });
      }
    }
    // 分享设置：是否允许公开链接（只有工作空间所有者）。关闭后已有公开链接立即失效
    if (parts[0] === "settings" && parts[1] === "sharing" && parts.length === 2 && method === "GET") {
      requireOwner(ctx);
      const prev = JSON.parse(((await repo(Workspaces).findOne({ where: { id: ctx.workspaceId }, select: { id: true, settings: true } })) as { settings: string }).settings || "{}");
      // 切换开关前的确认框要说清影响多少条：未撤销、未过期的公开链接（开关关着时它们暂时失效，重新开启后恢复）
      return send(res, { publicLinks: prev.sharing?.publicLinks === true, activePublicLinks: await activePublicLinkCount(ctx.workspaceId) });
    }
    if (parts[0] === "settings" && parts[1] === "sharing" && parts.length === 2 && method === "PATCH") {
      requireOwner(ctx);
      const b = parse(z.object({ publicLinks: z.boolean() }), await json(req, 1000));
      const prev = JSON.parse(((await repo(Workspaces).findOne({ where: { id: ctx.workspaceId }, select: { id: true, settings: true } })) as { settings: string }).settings || "{}");
      await repo(Workspaces).update({ id: ctx.workspaceId }, { settings: JSON.stringify({ ...prev, sharing: { ...(prev.sharing ?? {}), publicLinks: b.publicLinks } }) });
      await audit(ctx, "settings.sharing", ctx.workspaceId, { publicLinks: b.publicLinks, activePublicLinks: await activePublicLinkCount(ctx.workspaceId) });
      return send(res, { publicLinks: b.publicLinks });
    }
    // 工作空间默认模型（走查 K-03）：新建 Agent 默认用它；providerId 为 null 时清空（回到第一个有密钥的连接）
    if (parts[0] === "settings" && parts[1] === "default-model" && parts.length === 2 && method === "PATCH") {
      requireOwner(ctx);
      const b = parse(z.object({ providerId: z.string().min(1).max(100).nullable() }), await json(req, 1000));
      if (b.providerId) await resource(ctx, b.providerId, "provider");
      const { setDefaultProviderId } = await import("./default-model");
      await setDefaultProviderId(ctx.workspaceId, b.providerId);
      await audit(ctx, "settings.defaultModel", b.providerId ?? ctx.workspaceId, { providerId: b.providerId });
      return send(res, { defaultProviderId: b.providerId });
    }
    if (parts[0] === "settings" && parts[1] === "publish" && method === "PATCH") {
      // 应用发布（平台内置的 Cloudflare Workers for Platforms）：工作空间只有开关，凭据在服务端 env
      requireOwner(ctx);
      const body = parse(z.object({ enabled: z.boolean() }), await json(req, 10000));
      if (body.enabled && !platformPublishConfig()) fail(400, "还没有开通应用发布，请联系平台管理员");
      const w = (await repo(Workspaces).findOne({ where: { id: ctx.workspaceId }, select: { id: true, settings: true } })) as { settings: string };
      const settings = JSON.parse(w.settings || "{}");
      settings.publish = { enabled: body.enabled };
      await repo(Workspaces).update({ id: ctx.workspaceId }, { settings: JSON.stringify(settings) });
      await audit(ctx, "settings.publish", ctx.workspaceId, { enabled: body.enabled });
      // 发在客户域名上的落地页：应用发布地址的映射跟着开关有 / 没有（关掉后这些地址 404，客户域名照常；后台任务）
      await (await import("./landing-pages/edge.ts")).sweepAliases(ctx.workspaceId);
      return send(res, await workspaceData(ctx));
    }
    if (parts[0] === "assets" && parts[1] && parts[2] === "publish" && method === "POST") {
      requireEdit(ctx);
      const b = parse(z.object({ name: z.string().trim().max(80).optional() }), await json(req, 10000));
      const app = await publishAsset(ctx, parts[1], { name: b.name });
      await audit(ctx, "asset.publish", app.id, { url: app.data.url, source: parts[1] });
      return send(res, app);
    }
    if (parts[0] === "assets" && parts[1] && parts[2] === "unpublish" && method === "POST") {
      requireEdit(ctx);
      requireAppAuthor(ctx, await resource(ctx, parts[1], "artifact"));
      await unpublishApp(ctx, parts[1]);
      await audit(ctx, "asset.unpublish", parts[1], {});
      return send(res, await resource(ctx, parts[1], "artifact"));
    }
    if (parts[0] === "assets" && parts[1] && parts[2] === "preview") {
      // 项目包预览：POST 启动（或复用、?restart=1 重启），GET 查询状态（顺便给预览沙箱续期）
      if (method === "POST") {
        requireEdit(ctx);
        return send(res, await startAssetPreview(ctx, parts[1], { restart: url.searchParams.get("restart") === "1" }));
      }
      if (method === "GET") return send(res, await assetPreviewStatus(ctx, parts[1]));
    }
    if (parts[0] === "assets" && parts[1] && parts[2] === "file" && method === "GET") {
      // 文件资产下载：一律 attachment——资产库的预览由前端拿 blob 在沙箱里渲染，不在本站源下内联打开用户产出的内容
      const sha = url.searchParams.get("sha") || undefined;
      const f = await readAssetFile(ctx, parts[1], sha);
      res.writeHead(200, {
        "Content-Type": f.mimeType,
        "Content-Length": f.bytes.byteLength,
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(f.fileName)}`,
        "Cache-Control": "private, max-age=3600",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox",
      });
      res.end(f.bytes);
      return;
    }
    // 资产库：列表、目录、分享、回收站、转移、存消息、数据表的行、成员列表、站内通知（server/assets/api.ts）
    if ((parts[0] === "assets" || parts[0] === "notifications" || (parts[0] === "workspace" && parts[1] === "people")) && (await handleAssetsApi(req, res, ctx, parts, method, url, { send, json }))) return;
    if (parts[0] === "resources" && parts[2] === "versions" && method === "GET")
      return send(res, (await resourceVersions(ctx, parts[1])));
    if (
      parts[0] === "resources" &&
      parts[2] === "rollback" &&
      method === "POST"
    ) {
      requireEdit(ctx);
      if (ctx.agentScope?.length && !ctx.agentScope.includes(parts[1])) fail(403, "这个 API Key 不能修改这个资产");
      const r = await resource(ctx, parts[1]);
      if (["mcp", "tool", "provider"].includes(r.kind)) requireOwner(ctx);
      const b = parse(
        z.object({ version: z.number().int().min(1) }),
        await json(req, 5000),
      );
      const rolled = await rollbackResource(ctx, parts[1], b.version);
      await audit(ctx, "resource.rollback", parts[1], { version: b.version });
      return send(res, rolled);
    }
    if (parts[0] === "resources") {
      // 列表只给配置类（与 bootstrap 一致）；页面、文件、应用用分页的 GET /assets
      if (method === "GET" && parts.length === 1)
        return send(res, await listConfigResources(ctx));
      if (method === "GET" && parts[1])
        return send(res, withoutProviderEndpoint(ctx, (await withHiddenRefs(ctx, [await resource(ctx, parts[1])]))[0]!));
      requireEdit(ctx);
      // 限定了 Agent 的 API Key 只能改自己范围内的 Agent，不能建 / 改 / 删其他资源
      if (ctx.agentScope?.length && !(method !== "POST" && parts[1] && ctx.agentScope.includes(parts[1]))) fail(403, "这个 API Key 不能修改这个资产");
      if (method === "POST" || method === "PUT") {
        const raw = await json(req, 400_000);
        // 本体的草稿、发布、回滚走 /api/ontology：通用接口既不能新建也不能改（包括借别的 kind 改本体资产）
        const putKind = method === "PUT" ? (await getAsset(ctx, parts[1], { withData: false })).kind : null;
        if ((raw as { kind?: unknown })?.kind === "ontology" || putKind === "ontology") useOntologyApi();
        // 界面配置只走 /api/ui-config（按角色与归属检查、存成补丁、写改动说明）：通用接口不能借别的 kind 改它
        if (putKind === "ui_config") fail(400, "界面请在资产库的「界面」里修改，或对 Kumi 说");
        const b = parse(
          z.object({
            kind: z.enum([
              "agent",
              "tool",
              "mcp",
              "memory",
              "provider",
              "artifact",
              "integration",
            ]),
            name: z.string().trim().min(1).max(80),
            data: z.any(),
            secret: z.string().max(12000).optional(),
          }),
          // 400 KB：Agent 的指令最长 40000 字（中文按 UTF-8 约 120 KB）再加内联的头像（256px + 64px，spec 2026-10-09-agent-create §5.1）
          raw,
        );
        if (["mcp", "tool", "provider"].includes(b.kind)) requireOwner(ctx);
        // 系统集成：编辑者以上就能建、能改（出站地址受校验、定义里不能有密钥）；全空间凭据只有工作空间所有者能设
        if (b.kind === "integration" && b.secret !== undefined) {
          requireOwner(ctx);
          if (b.secret) parseCredentialEnvelope(b.secret);
        }
        // 列表给的是摘要（server/resource-summary.ts）：拿它保存会把提示词、动作参数静默抹掉，一律拒绝
        if (b.data && typeof b.data === "object" && (b.data as { _summary?: unknown })._summary) fail(409, "这份内容不完整，请刷新后再保存", undefined, { code: "summary_write" });
        const old =
          method === "PUT" ? (await resource(ctx, parts[1], b.kind as Kind)) : null;
        if (old) requireAppAuthor(ctx, old);
        // 「Kumi 模型」连接由平台维护（计费 B1）：在地址检查等之前拒绝，不把租户给的地址拿去解析
        if (old?.kind === "provider" && old.data?.protocol === "kumi") fail(403, "Kumi 模型由平台提供，不能新建或修改");
        if (old?.kind === "provider" && old.data?.inherited) fail(403, "沿用的模型由来源工作空间维护，不能在这里修改");
        // 应用资产只能经发布产生（publish_app / 资产库「发布为应用」），不能手工建
        if (b.kind === "artifact" && (b.data as { format?: string })?.format === "app" && !old) fail(400, "应用只能通过发布创建");
        // 应用资产经通用接口只能改名称与描述；地址、脚本名、作者、manifest 等由发布 / 分享 / 下线接口维护
        const appInput = old?.kind === "artifact" && old.data?.format === "app" ? { ...old.data, description: String(b.data?.description ?? old.data.description) } : b.data;
        // 文件资产的正文只能由服务端路径存入（Agent / 应用保存）：通用接口不登记新文件，改的时候 sha 只能是原值或历史版本里的，
        // 大小 / 类型 / 清单以那一版为准（产品稳定性审查 C1：知道 sha 就能借壳读到别人的文件）
        const input = b.kind === "artifact" && (appInput as { format?: unknown } | null)?.format === "file" ? await clientFileData(ctx, old, appInput) : appInput;
        // 新建时不能直接给「已发布」（用户决定 2026-10-09）：以前静默改成草稿，调用方以为发布了；发布要经过发布前检查
        if (b.kind === "agent" && !old && (b.data as { status?: unknown })?.status === "ready")
          fail(400, "新建的 Agent 是草稿，不能直接设为已发布：先创建，再调用 POST /agents/:id/publish 发布（会做发布前检查）", undefined, { code: "use_publish" });
        const data = await validateResource(ctx, b.kind as Kind, input, old?.kind === "agent" ? new Set(agentRefIds(old.data)) : undefined);
        // Agent 的草稿 / 已发布不经「保存」改（统一规范：发布、改回草稿是明确的操作，见 /agents/:id/publish）：新建一律草稿，保存保留原状态
        if (b.kind === "agent") data.status = old?.kind === "agent" ? (old.data?.status === "ready" ? "ready" : "draft") : "draft";
        if (b.kind === "provider") await validateUrl(data.baseUrl);
        // 工具挂到哪个技能（skillId）：新挂上 / 改挂时调用者要能编辑那个技能——不能把工具塞进别人的技能
        if (b.kind === "tool" && data.skillId && data.skillId !== old?.data?.skillId) {
          const skill = await resource(ctx, data.skillId, "skill").catch(() => null);
          if (!skill || (skill.permission !== "edit" && skill.permission !== "manage")) fail(403, "只能把工具放进你能编辑的技能里");
        }
        if ((b.kind === "tool" && data.type === "http") || b.kind === "mcp") {
          await validateUrl(data.url);
          safeHeaders(data.headers);
          if (
            Object.keys(data.headers).some((k) =>
              /authorization|token|secret|api.?key|password/i.test(k),
            )
          )
            fail(400, "敏感认证信息请填写到单独的密钥栏，不要放入自定义请求头");
        }
        if (b.kind === "mcp") {
          // 外部界面要沙箱代理域名（交互卡片 §5.7）：平台没配时不能开
          if (data.uiEnabled && !old?.data.uiEnabled && !process.env.MCP_APPS_SANDBOX_DOMAIN?.trim()) fail(400, "平台没有配置 MCP 界面的沙箱域名，暂时不能开启，请联系平台管理员");
          data.tools = old?.data.tools || [];
          data.status =
            old?.data.url === data.url
              ? old?.data.status || "unverified"
              : "unverified";
          const names = new Set(data.tools.map((x: any) => x.name));
          data.enabledTools = data.enabledTools.filter((x: string) =>
            names.has(x),
          );
          // 按工具的确认方式只留服务现有的工具（与 server/mcp.ts saveMcpConnection 同一条）
          data.toolApproval = Object.fromEntries(Object.entries(data.toolApproval ?? {}).filter(([k]) => names.has(k)));
        }
        // The OAuth envelope (tokens, client info, PKCE verifier) lives in the
        // same secret column as a bearer token. While a connection stays on
        // OAuth its secret is owned by the authorization flow, so an edit form
        // must never write it — clearing it would silently revoke the grant.
        // Switching auth mode does change ownership, so the secret is reset.
        // 地址的来源（协议 / 主机 / 端口）变了也清空：凭据不能跟着地址去别的服务（shared/connection-secret.ts，MCP、HTTP 工具、模型连接与 save_mcp 同一条）
        const secret = connectionSecretOnSave(b.kind, old?.data ?? null, data, b.secret);
        const saved =
          method === "POST"
            ? (await addResource(ctx, b.kind as Kind, b.name, data, secret))
            : (await updateResource(ctx, parts[1], b.name, data, secret));
        await audit(
          ctx,
          method === "POST" ? "resource.create" : "resource.update",
          saved.id,
          { kind: b.kind, name: b.name },
        );
        if (b.kind === "mcp" && !!data.uiEnabled !== !!old?.data.uiEnabled) await audit(ctx, "mcp.ui_enable", saved.id, { enabled: !!data.uiEnabled });
        return send(res, saved, method === "POST" ? 201 : 200);
      }
      if (method === "DELETE") {
        // 删除需要 manage（所有者、管理者或工作空间所有者）；被 Agent 引用的不能删（含子 Agent）
        const r = await resource(ctx, parts[1]);
        // 本体删除进回收站、要先删场景（server/ontology/defs.ts）：走 DELETE /api/ontology/:id
        if (r.kind === "ontology") useOntologyApi();
        if (r.kind === "provider" && r.data?.protocol === "kumi") fail(403, "Kumi 模型由平台提供，不能修改或删除");
        await getAsset(ctx, r.id, { need: "manage", withData: false });
        await assertUnreferenced(ctx, r.id);
        // 彻底删除：各类型的清理（会话、记忆、技能文件、应用下线……）在 server/assets/hooks.ts
        await purgeAsset(ctx, r.id);
        await audit(ctx, "resource.delete", r.id, { kind: r.kind, name: r.name });
        return send(res, { ok: true });
      }
    }
    if (parts[0] === "skills") {
      if (method === "GET" && parts[1] === "example") {
        res.writeHead(200, {
          "Content-Type": "text/markdown; charset=utf-8",
          "Content-Disposition": 'attachment; filename="SKILL.md"',
        });
        return res.end(exampleSkill);
      }
      if (method === "POST" && parts.length === 1) {
        requireEdit(ctx);
        const b = parse(
          z.object({
            filename: z.string().max(200),
            base64: z.string().max(5600000),
          }),
          await json(req),
        );
        return send(
          res,
          await importSkill(ctx, b.filename, Buffer.from(b.base64, "base64")),
          201,
        );
      }
      if (method === "GET" && parts[2] === "file") {
        const f = (await skillFile(
          ctx,
          parts[1],
          url.searchParams.get("path") || "SKILL.md",
        ));
        res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Disposition": 'attachment; filename="skill-resource"',
          "X-Content-Type-Options": "nosniff",
        });
        return res.end(f.bytes);
      }
      if (method === "GET" && parts[2] === "content") {
        const f = (await skillFile(
          ctx,
          parts[1],
          url.searchParams.get("path") || "SKILL.md",
        ));
        return send(res, {
          content: f.type.startsWith("image/")
            ? "[图片资源，请下载查看]"
            : f.bytes.toString("utf8"),
          type: f.type,
        });
      }
      // 技能的环境变量（server/skill-env.ts）：只回有没有、谁、什么时候，任何响应都不带值；写 / 删只能由登录用户在界面里做（同系统集成凭据），审计只记名字与范围
      if (parts[2] === "env" && parts.length === 3 && method === "GET") {
        const { skillEnvStatus } = await import("./skill-env.ts");
        return send(res, await skillEnvStatus(ctx, parts[1]));
      }
      if (parts[2] === "env" && parts[3] && parts.length === 4 && (method === "PUT" || method === "DELETE")) {
        requireInteractive(ctx);
        const { setSkillEnv, clearSkillEnv } = await import("./skill-env.ts");
        const scopeSchema = z.enum(["workspace", "user"]);
        const name = parts[3];
        if (method === "PUT") {
          const b = parse(z.object({ scope: scopeSchema, value: z.string().max(40_000) }).strict(), await json(req, 100_000));
          const out = await setSkillEnv(ctx, parts[1], name, b.scope, b.value);
          await audit(ctx, "skill.env.set", parts[1], { name, scope: b.scope });
          return send(res, out);
        }
        const scope = parse(scopeSchema, url.searchParams.get("scope"));
        const out = await clearSkillEnv(ctx, parts[1], name, scope);
        await audit(ctx, "skill.env.clear", parts[1], { name, scope });
        return send(res, out);
      }
      if (method === "GET" && parts[2] === "download") {
        const r = await resource(ctx, parts[1], "skill");
        res.writeHead(200, {
          "Content-Type": "application/zip",
          "Content-Disposition": `attachment; filename="${r.name}.zip"`,
        });
        return res.end((await skillArchive(ctx, r.id)));
      }
    }
    // 系统集成：发起 OAuth 授权：返回授权地址，并下发绑定这个浏览器的 state Cookie（只发给集成的回调路径）
    if (parts[0] === "integrations" && parts[1] && parts[2] === "oauth" && parts[3] === "start" && parts.length === 4 && method === "POST") {
      requireInteractive(ctx);
      const b = parse(z.object({ scope: z.enum(["workspace", "user"]), returnTo: z.string().max(512).optional() }), await json(req, 5000));
      const { startIntegrationAuth } = await import("./integrations/oauth");
      const out = await startIntegrationAuth(ctx, parts[1], b.scope, integrationRedirectUri(req), b.returnTo);
      await audit(ctx, "integration.authorize.start", parts[1], { scope: b.scope, ...(out.hosted ? { hosted: true } : {}) });
      res.setHeader("Set-Cookie", oauthStateCookie(out.state, "/api/integrations/oauth"));
      return send(res, { authorizeUrl: out.authorizeUrl });
    }
    // 当前用户对本空间看得到的每个集成的连接状态（列表、Agent 编辑页一次取齐）：规则同 GET /integrations/:id/connection
    if (parts[0] === "integrations" && parts[1] === "connections" && parts.length === 2 && method === "GET") {
      const { connectionsOf } = await import("./integrations/credentials");
      const list = (await resources(ctx, "integration")) as Resource<IntegrationConfig>[];
      const conns = await connectionsOf(ctx, list);
      // 每一项带最近一次成功取数的时间（连接页卡片「最近一次取数 11:29」，server/integrations/usage.ts）
      const last = await (await import("./integrations/usage.ts")).integrationLastUsed(ctx.workspaceId, list.map((i) => i.id));
      for (const [id, at] of last) if (conns[id]) conns[id] = { ...conns[id]!, lastUsedAt: at };
      return send(res, conns);
    }
    // 额外密钥请求头（逐个合并，空串清除）：只能由登录用户在界面里设；审计只记头名，不记值
    if (parts[0] === "integrations" && parts[1] && parts[2] === "credentials" && parts[3] === "headers" && parts.length === 4 && method === "PUT") {
      requireInteractive(ctx);
      const { setCredentialHeaders } = await import("./integrations/credentials");
      const b = parse(z.object({ scope: z.enum(["workspace", "user"]), headers: z.record(z.string().max(4000)) }).strict(), await json(req, 100_000));
      const out = await setCredentialHeaders(ctx, parts[1], b.scope, b.headers);
      await audit(ctx, "integration.credentials.headers", parts[1], { scope: b.scope, headers: Object.keys(b.headers) });
      // 额外请求头（Google Ads 的 developer-token）往往是最后填的一项：填齐了、对话里按内置模板接入的就自动发布（C 成熟连接）
      const auto = await import("./integrations/auto-publish").then((m) => m.autoPublishConnected(ctx, parts[1], requestLocale(req))).catch(() => null);
      await platformConnected(ctx, requestLocale(req), parts[1]);
      return send(res, { ...out, ...(auto && "published" in auto ? { autoPublished: true } : auto && "note" in auto ? { autoPublishNote: auto.note } : {}) });
    }
    // 系统集成的连接与试调用（server/integrations）：读集成要能看到它；凭据内容不进响应、审计与日志
    if (parts[0] === "integrations" && parts[1] && parts.length === 3) {
      const { connectionOf, setCredential, clearCredential } = await import("./integrations/credentials");
      const scopeSchema = z.enum(["workspace", "user"]);
      if (parts[2] === "connection" && method === "GET") {
        const r = (await resource(ctx, parts[1], "integration")) as Resource<IntegrationConfig>;
        // OAuth：带上要在平台登记的回调地址（与发起授权时实际用的同一个，界面不自己按浏览器地址拼）
        return send(res, { ...(await connectionOf(ctx, r)), ...(usesRedirect(r) ? { redirectUri: integrationRedirectUri(req) } : {}) });
      }
      // Shopify 店铺地址（C 成熟连接：内置模板没写店铺时用占位店铺，人在「去连接」第一步填）：只认按 Shopify 内置模板建的集成（地址与令牌地址是同一家店），
      // 两处一起换、版本保留；换了地址按 updateIntegration 的规则清空已有凭据（界面写明要重新填 Client Secret）
      if (parts[2] === "shop" && method === "PUT") {
        requireInteractive(ctx);
        requireEdit(ctx);
        const b = parse(z.object({ shop: z.string().max(300) }).strict(), await json(req, 2000));
        const cur = (await resource(ctx, parts[1], "integration")) as Resource<IntegrationConfig>;
        if (cur.permission !== "edit" && cur.permission !== "manage") fail(403, "你对系统集成「{name}」只有查看权限，不能修改", { name: cur.name });
        const { shopifyShopOf } = await import("../shared/connect-first.ts");
        const { normalizeShop } = await import("../shared/shopify-shop.ts");
        const from = shopifyShopOf(cur.data.baseUrl);
        if (!from || cur.data.auth?.type !== "oauth2" || shopifyShopOf(cur.data.auth.oauth?.tokenUrl) !== from) fail(400, "这个集成不是按 Shopify 内置模板建的，地址请让 Kumi 修改");
        const n = normalizeShop(b.shop);
        if ("error" in n && n.error === "custom_domain") fail(400, "要填 myshopify.com 地址（在 Shopify 后台「Shopify 设置 → 域名」里能看到），不是店铺的自定义域名");
        if ("error" in n) fail(400, "店铺地址写成 你的店铺.myshopify.com，或者直接粘贴 Shopify 后台的网址");
        const to = (n as { shop: string }).shop;
        // 没变：不写、不记审计
        if (from === to) return send(res, cur);
        // 已发布的集成换店铺会清掉所有者填的凭据、让所有人的问数断掉：只有所有者能换（代码复核 Minor）
        if (cur.data.status === "ready" && ctx.role !== "owner") fail(403, "已发布的集成换店铺会清掉所有者填的凭据，请工作空间所有者来换");
        const swap = (u: string) => u.replace(`https://${from}.myshopify.com`, `https://${to}.myshopify.com`);
        const oauth = cur.data.auth.oauth!;
        const updated = await updateResource(ctx, cur.id, cur.name, { ...cur.data, baseUrl: swap(cur.data.baseUrl), auth: { ...cur.data.auth, oauth: { ...oauth, tokenUrl: swap(oauth.tokenUrl) } } });
        await audit(ctx, "integration.shop", cur.id, { from, to });
        return send(res, updated);
      }
      // OAuth 应用登记（K-02 分步设置的第 2 步）：所有者填 Client ID（写进定义，不是密钥）与 Client Secret（工作空间凭据）。
      // 换 Client ID 走集成定义更新，按 updateIntegration 的规则清空已有凭据；同一次给了 Client Secret 就存新的
      if (parts[2] === "oauth-app" && method === "PUT") {
        requireInteractive(ctx);
        requireOwner(ctx);
        const b = parse(z.object({ clientId: z.string().trim().min(1, msg("请填写 Client ID")).max(500), clientSecret: z.string().trim().max(4000).optional() }).strict(), await json(req, 10_000));
        const cur = (await resource(ctx, parts[1], "integration")) as Resource<IntegrationConfig>;
        if (cur.data.auth?.type !== "oauth2" || !cur.data.auth.oauth) fail(400, "这个集成不使用 OAuth 授权");
        // Shopify 内置模板还是占位店铺：先填店铺地址（不然 Client Secret 会被送到占位店铺的令牌地址，代码复核 Minor）
        {
          const { shopifyShopOf, SHOPIFY_PLACEHOLDER_SHOP } = await import("../shared/connect-first.ts");
          if (shopifyShopOf(cur.data.baseUrl) === SHOPIFY_PLACEHOLDER_SHOP) fail(400, "先填店铺地址，再填 Client ID 与 Client Secret");
        }
        if (cur.data.auth.oauth!.clientId !== b.clientId)
          await updateResource(ctx, cur.id, cur.name, { ...cur.data, auth: { ...cur.data.auth, oauth: { ...cur.data.auth.oauth, clientId: b.clientId } } });
        if (b.clientSecret) await setCredential(ctx, cur.id, "workspace", { clientSecret: b.clientSecret });
        await audit(ctx, "integration.oauth_app", cur.id, { clientSecret: !!b.clientSecret });
        const latest = (await resource(ctx, cur.id, "integration")) as Resource<IntegrationConfig>;
        // 客户端凭据：填了 Secret 就立即换一次 token，Client ID / Secret 不对当场报出来（令牌地址的正文与 Secret 不进错误）
        if (latest.data.auth.oauth?.grantType === "client_credentials") {
          let auto: Awaited<ReturnType<typeof import("./integrations/auto-publish").autoPublishConnected>> = null;
          if (b.clientSecret) {
            const { clientCredentialsToken } = await import("./integrations/engine");
            await clientCredentialsToken(ctx, latest, "");
            // 换到了令牌：对话里按内置模板接入的（Shopify）自动发布，和填令牌、OAuth 回调一样（C 成熟连接）
            auto = await import("./integrations/auto-publish").then((m) => m.autoPublishConnected(ctx, cur.id, requestLocale(req))).catch(() => null);
            await platformConnected(ctx, requestLocale(req), cur.id);
          }
          return send(res, { ...(await connectionOf(ctx, latest)), ...(auto && "published" in auto ? { autoPublished: true } : auto && "note" in auto ? { autoPublishNote: auto.note } : {}) });
        }
        return send(res, { ...(await connectionOf(ctx, latest)), redirectUri: integrationRedirectUri(req) });
      }
      // 改回用 Kumi 的平台应用（托管，server/integrations/hosted.ts）：所有者清空自带的 Client ID 与工作空间凭据，之后点「授权」就用 Kumi 的应用。
      // 只对能走托管的集成（内置模板、这个部署配了 Kumi 的应用）；换应用要重新授权
      if (parts[2] === "oauth-app" && method === "DELETE") {
        requireInteractive(ctx);
        requireOwner(ctx);
        const cur = (await resource(ctx, parts[1], "integration")) as Resource<IntegrationConfig>;
        const { hostedEligible } = await import("./integrations/hosted.ts");
        if (!hostedEligible(cur.data)) fail(400, "这个集成不能用 Kumi 的应用授权");
        if (cur.data.auth.oauth!.clientId) await updateResource(ctx, cur.id, cur.name, { ...cur.data, auth: { ...cur.data.auth, oauth: { ...cur.data.auth.oauth!, clientId: "" } } });
        await clearCredential(ctx, cur.id, "workspace");
        await audit(ctx, "integration.oauth_app.hosted", cur.id, {});
        return send(res, await connectionOf(ctx, (await resource(ctx, cur.id, "integration")) as Resource<IntegrationConfig>));
      }
      // 发布（草稿 → 已发布）与改回草稿：要能编辑这个集成；发布前检查与通用更新同一套（server/integrations/publish.ts）
      if (parts[2] === "publish-check" && method === "GET") {
        const r = (await resource(ctx, parts[1], "integration")) as Resource<IntegrationConfig>;
        const { publishCheck } = await import("./integrations/publish");
        const c = await publishCheck(ctx, r);
        const loc = requestLocale(req);
        return send(res, { ...c, problems: c.problems.map((x) => translate(loc, x)), warnings: c.warnings.map((x) => translate(loc, x)) });
      }
      if ((parts[2] === "publish" || parts[2] === "unpublish") && method === "POST") {
        requireEdit(ctx);
        const r = (await resource(ctx, parts[1], "integration")) as Resource<IntegrationConfig>;
        if (r.permission !== "edit" && r.permission !== "manage") fail(403, "你对系统集成「{name}」只有查看权限，不能修改", { name: r.name });
        const status = parts[2] === "publish" ? "ready" : "draft";
        if (r.data.status === status) return send(res, r);
        const updated = await updateResource(ctx, r.id, r.name, { ...r.data, status });
        if (status === "ready") await platformConnected(ctx, requestLocale(req), r.id);
        return send(res, updated);
      }
      // 复制到调用者管理的另一个工作空间（server/integrations/copy.ts）：两边都要是所有者；凭据服务端重新加密，不进响应、日志、审计
      if (parts[2] === "copy" && method === "POST") {
        const b = parse(z.object({ workspaceId: z.string().trim().min(1).max(80), confirmCredentials: z.boolean().optional() }).strict(), await json(req, 5000));
        const { copyIntegration } = await import("./integrations/copy");
        return send(res, await copyIntegration(ctx, parts[1], b.workspaceId, requestLocale(req), { confirmCredentials: b.confirmCredentials }), 201);
      }
      // 复制前的预览：会带走哪几类全空间凭据（只有类别）、带不带个人连接、目标要不要授权
      if (parts[2] === "copy-preview" && method === "GET") {
        const { copyPreview } = await import("./integrations/copy");
        return send(res, await copyPreview(ctx, parts[1]));
      }
      // 成员请所有者完成设置（K-02）：给每位所有者发一条站内通知，点开就是这个集成；同一个人对同一个集成的未读提醒不重复发
      if (parts[2] === "setup-request" && method === "POST") {
        requireInteractive(ctx);
        if (ctx.role === "owner") fail(400, "你就是工作空间所有者，可以直接完成设置");
        const r = await resource(ctx, parts[1], "integration");
        const { requestIntegrationSetup } = await import("./assets/notifications");
        const sent = await requestIntegrationSetup(ctx, r.id, r.name);
        return send(res, { sent });
      }
      // 凭据只能由登录用户在界面里设置 / 清除：API Key 是给自动化调用 Agent 的，不能用来改连接
      if (parts[2] === "credentials") requireInteractive(ctx);
      if (parts[2] === "credentials" && method === "PUT") {
        const b = parse(z.object({ scope: scopeSchema, credentials: z.unknown() }), await json(req, 100_000));
        const out = await setCredential(ctx, parts[1], b.scope, b.credentials as any);
        await audit(ctx, "integration.credentials.set", parts[1], { scope: b.scope });
        // 对话里按标准接入的只读集成：填好凭据、试调用通过就自动发布（server/integrations/auto-publish.ts；r12 不再多点一次「发布」）
        const auto = await import("./integrations/auto-publish").then((m) => m.autoPublishConnected(ctx, parts[1], requestLocale(req))).catch(() => null);
        await platformConnected(ctx, requestLocale(req), parts[1]);
        return send(res, { ...out, ...(auto && "published" in auto ? { autoPublished: true } : auto && "note" in auto ? { autoPublishNote: auto.note } : {}) });
      }
      if (parts[2] === "credentials" && method === "DELETE") {
        const scope = parse(scopeSchema, url.searchParams.get("scope"));
        const out = await clearCredential(ctx, parts[1], scope);
        await audit(ctx, "integration.credentials.clear", parts[1], { scope });
        return send(res, out);
      }
      if (parts[2] === "test" && method === "POST") {
        // 限定了 Agent 的 Key 只能用那些 Agent，不能绕开 Agent 直接调集成
        if (ctx.agentScope?.length) fail(403, "限定了 Agent 的 API Key 不能试调用系统集成");
        const b = parse(z.object({ action: z.string().min(1).max(100), input: z.record(z.any()).default({}), confirm: z.boolean().optional() }), await json(req, 1_000_000));
        const r = await resource(ctx, parts[1], "integration");
        const action = (r.data?.actions ?? []).find((a: any) => a.name === b.action);
        if (!action) fail(404, "集成「{name}」没有动作「{action}」", { name: r.name, action: b.action });
        // 写操作：查看者不能借试调用改外部数据；需要确认的动作（写操作默认需要）要显式 confirm
        if (action.effect === "write") requireEdit(ctx);
        if ((action.approval ?? action.effect === "write") && b.confirm !== true) fail(400, "这个动作需要确认：请带上 confirm: true 再试");
        const { callIntegration } = await import("./integrations/engine");
        // 浏览器断开就不再等平台
        const gone = new AbortController();
        res.on("close", () => !res.writableEnded && gone.abort());
        const out = await callIntegration(ctx, r, b.action, b.input ?? {}, { signal: gone.signal });
        await audit(ctx, "integration.call", r.id, { action: b.action, status: out.status });
        return send(res, out);
      }
    }
    // 连接测试 / 发现工具（server/mcp.ts discoverMcp）：成功也清掉「最近一次使用时连不上」（server/mcp-health.ts），失败记一次
    if (parts[0] === "mcp" && parts[2] === "discover" && method === "POST") return send(res, await discoverMcp(ctx, parts[1]));
    // 本空间里最近一次连不上的 MCP 连接（连接页卡片「最近一次使用时连不上」，server/mcp-health.ts）：只读本空间的行
    if (parts[0] === "mcp" && parts[1] === "health" && parts.length === 2 && method === "GET") {
      const { flushMcpHealth, mcpHealthOf } = await import("./mcp-health.ts");
      await flushMcpHealth();
      const ids = (await resources(ctx, "mcp")).map((r) => r.id);
      return send(res, ids.length ? await mcpHealthOf(ctx.workspaceId, ids) : {});
    }
    if (
      parts[0] === "providers" &&
      parts[1] === "openrouter" &&
      parts[2] === "models" &&
      method === "GET"
    )
      return send(res, { models: await openrouterModels(ctx) });
    // Phase 6：pi-ai 内置目录。与 OpenRouter 目录同一口径，只有所有者（配置模型连接的人）能拉。
    if (parts[0] === "providers" && parts[1] === "catalog" && method === "GET") {
      requireOwner(ctx);
      return send(res, { providers: builtinCatalog() });
    }
    // 先测再存（走查 K-32）：用表单里的配置测试，不落库
    if (parts[0] === "providers" && parts[1] === "test" && parts.length === 2 && method === "POST") {
      // 只对登录用户（安全复核 1：所有者角色的 API Key 不能拿存着的 Key 去试别的地址）
      requireInteractive(ctx);
      requireOwner(ctx);
      const b = parse(z.object({ id: z.string().max(100).optional(), name: z.string().trim().min(1).max(80), data: z.any(), secret: z.string().max(12000).optional() }), await json(req, 150000));
      const { testProviderDraft } = await import("./runtime");
      return send(res, await testProviderDraft(ctx, b));
    }
    // 沿用自己别的空间正在用的模型（server/provider-inherit.ts）：「还没有模型」提示里的一键沿用；所有者、登录用户；只读引用，不复制 Key
    if (parts[0] === "providers" && parts[1] === "inherit" && parts.length === 2 && method === "POST") {
      requireInteractive(ctx);
      requireOwner(ctx);
      const { inheritModel } = await import("./provider-inherit.ts");
      const r = await inheritModel(ctx, requestLocale(req));
      if (!r) fail(404, "你管理的其他工作空间里还没有能沿用的模型");
      return send(res, { id: r!.id, name: r!.name }, 201);
    }
    // 复制模型连接到调用者管理的另一个工作空间（server/provider-copy.ts）：两边都要是所有者；API Key 服务端重新加密，不进响应、日志、审计
    if (parts[0] === "providers" && parts[1] === "copy-sources" && parts.length === 2 && method === "GET") {
      const { providerCopySources } = await import("./provider-copy");
      return send(res, await providerCopySources(ctx));
    }
    if (parts[0] === "providers" && parts[1] && parts[2] === "copy-preview" && parts.length === 3 && method === "GET") {
      const { providerCopyPreview } = await import("./provider-copy");
      return send(res, await providerCopyPreview(ctx, parts[1]));
    }
    if (parts[0] === "providers" && parts[1] && parts[2] === "copy" && parts.length === 3 && method === "POST") {
      const b = parse(z.object({ workspaceId: z.string().trim().min(1).max(80), confirmCredentials: z.boolean().optional(), makeDefault: z.boolean().optional() }).strict(), await json(req, 5000));
      const { copyProvider } = await import("./provider-copy");
      return send(res, await copyProvider(ctx, parts[1], b.workspaceId, requestLocale(req), { confirmCredentials: b.confirmCredentials, makeDefault: b.makeDefault }), 201);
    }
    if (parts[0] === "providers" && parts[2] === "test" && method === "POST") {
      requireOwner(ctx);
      // Kumi 模型由平台维护与监控，没有「测试」（界面上也不给这个按钮）
      if ((await resource(ctx, parts[1], "provider")).data?.protocol === "kumi") fail(400, "Kumi 模型由平台提供，不需要测试");
      return send(res, await testProvider(ctx, parts[1]));
    }
    // Agent 发布 / 改回草稿（统一规范）：要能编辑它；发布前做与前端一致的检查（shared/agent-publish.ts），缺项时 400 列出；写审计
    if (parts[0] === "agents" && parts[1] && (parts[2] === "publish" || parts[2] === "unpublish") && parts.length === 3 && method === "POST") {
      requireEdit(ctx);
      requireInteractive(ctx);
      const a = await resource(ctx, parts[1], "agent");
      const publish = parts[2] === "publish";
      if (publish) {
        const { publishMissing } = await import("../shared/agent-publish.ts");
        const missing = publishMissing(a.name, a.data, new Set((await resources(ctx, "provider")).map((p) => p.id)));
        if (missing.length) fail(400, "还不能发布：{items}", { items: missing.map((m) => translate(requestLocale(req), m)).join(requestLocale(req) === "en" ? ", " : "、") }, { code: "publish_blocked" });
      }
      const saved = await updateResource(ctx, a.id, a.name, { ...a.data, status: publish ? "ready" : "draft" });
      await audit(ctx, publish ? "agent.publish" : "agent.unpublish", a.id, { name: a.name });
      return send(res, saved);
    }
    // 评审单（交互卡片 §6、server/engine/reviews.ts）：只对登录用户开放
    if (parts[0] === "reviews") {
      const reviews = await import("./engine/reviews");
      const responseSchema = z.object({
        itemId: z.string().max(64),
        verdict: z.enum(["approve", "reject", "abstain"]),
        score: z.number().int().nullable().optional(),
        comment: z.string().max(4000).optional(),
      });
      if (method === "POST" && parts.length === 1) {
        const b = parse(
          z.object({
            sessionId: z.string().min(1).max(64),
            stepId: z.string().min(1).max(128),
            reviewers: z.array(z.object({ userId: z.string().min(1).max(64), required: z.boolean().optional() })).min(1).max(50),
            dueAt: z.number().int().positive().optional(),
            instructions: z.string().max(4000).optional(),
            continueOnClose: z.boolean().optional(),
          }),
          await json(req, 20000),
        );
        return send(res, await reviews.startReview(ctx, b, "user"), 201);
      }
      if (parts[1] && parts.length === 2 && method === "GET") return send(res, await reviews.getReview(ctx, parts[1]));
      if (parts[1] && parts[2] === "responses" && parts.length === 3 && method === "PUT") {
        const b = parse(z.object({ responses: z.array(responseSchema).min(1).max(60) }), await json(req, 200000));
        return send(res, await reviews.submitReviewResponses(ctx, parts[1], b.responses));
      }
      if (parts[1] && parts[2] === "close" && parts.length === 3 && method === "POST") return send(res, await reviews.closeReview(ctx, parts[1], "manual"));
      if (parts[1] && parts[2] === "cancel" && parts.length === 3 && method === "POST") return send(res, await reviews.cancelReview(ctx, parts[1]));
      fail(404, "接口不存在");
    }
    if (parts[0] === "uploads") {
      // 首页附件（还没有会话时上传的，server/engine/uploads.ts）：只属于上传人、24 小时有效，建会话时认领（POST /sessions 的 attachments）
      requireRun(ctx);
      if (method === "GET" && parts.length === 1) return send(res, await listHomeUploads(ctx));
      if (method === "POST" && parts.length === 1) {
        const body = await uploadBody(req, url);
        const meta = await saveHomeUpload(ctx, body);
        prefetchUploadPii(ctx, meta, body.bytes);
        return send(res, { id: meta.id, name: meta.name, mimeType: meta.mimeType, size: meta.size, expiresAt: meta.expiresAt }, 201);
      }
      if (method === "DELETE" && parts[1] && parts.length === 2) {
        await deleteHomeUpload(ctx, parts[1]);
        return send(res, { ok: true });
      }
      if (method === "GET" && parts[1] && parts[2] === "preview" && parts.length === 3) {
        const { meta, bytes } = await readHomeUpload(ctx, parts[1]);
        return sendUploadPreview(res, meta, bytes);
      }
      fail(404, "接口不存在");
    }
    if (parts[0] === "sessions") {
      // 会话列表（服务端分页 / 筛选 / 搜索，见 server/engine/session-list.ts）与运行中轮询的轻量接口
      if (method === "GET" && parts.length === 1) {
        const { listSessions, sessionFilterFrom } = await import("./engine/session-list");
        const { filter, cursor, limit } = sessionFilterFrom(url);
        return send(res, await listSessions(ctx, filter, { cursor, limit }));
      }
      if (method === "GET" && parts[1] === "active" && parts.length === 2) {
        const { activeSessions, unreadSessionCount } = await import("./engine/session-list");
        return send(res, { active: await activeSessions(ctx), unreadNotifications: await unreadCount(ctx), unreadSessions: await unreadSessionCount(ctx) });
      }
      if (method === "POST" && parts.length === 1) {
        requireRun(ctx);
        const b = parse(
          z.object({
            // 不传 = 主助手 Kumi（单一主助手设计 §7）
            agentId: z.string().optional(),
            name: z.string().max(120).optional(),
            // 会话类型：只有真实会话与调试会话能从这里建（评估、应用、外部调用由各自的流程建）
            kind: z.enum(["conversation", "debug"]).optional(),
            // 确认方式（shared/approval-mode.ts）：不传 / null = 跟随 Agent；设置要能编辑这个 Agent
            approvalMode: z.enum(APPROVAL_MODES).nullable().optional(),
            // 首页上传的附件（POST /uploads 返回的 id）：认领进新会话，仍是待发送，随第一条消息（POST runs 的 attachments）发出
            attachments: z.array(z.string().regex(/^up_[a-f0-9]{20}$/)).max(32).optional(), // 一条最多 8 个由 peekHomeUploads 校验（提示写明上限）
            // 入口按钮（新建本体 / 新建场景本体 / 新建应用 / 接入数据）直接进搭建模式（server/engine/build-modes.ts）：只对 Kumi 会话
            build: z
              .object({
                kind: z.enum(SESSION_BUILD_KINDS as [SessionBuildKind, ...SessionBuildKind[]]), // shared/assistant.ts（Kumi 自带模块按注册表）
                target: z.object({ id: z.string().max(80).optional(), name: z.string().max(120).optional(), layer: z.enum(["core", "scenario"]).optional() }).optional(),
                // 新建落地页时选的设计规范（"none" = 不用；不给 = 工作空间最近的一套），module_create 建页时用
                designSpecId: z.union([z.literal("none"), z.string().regex(/^design_spec_[a-z0-9]{1,64}$/)]).optional(),
              })
              .optional(),
          }),
          await json(req, 5000),
        );
        const agentId = b.agentId ?? (await (await import("./engine/kumi.ts")).kumiAgentId(ctx, requestLocale(req)));
        requireAgentScope(ctx, agentId);
        // 草稿只有对它有编辑权限的人（含管理）能用它开始会话（含调试）；发布后看得到它的成员都能用
        const agent = await resource(ctx, agentId, "agent");
        if (agent.data?.status !== "ready" && agent.permission !== "edit" && agent.permission !== "manage") fail(403, "这个 Agent 还是草稿，发布后才能用它开始会话");
        // Kumi 会话的确认方式谁发起谁选，但不能比所有者在「权限与执行」里设的更宽松（自动运行由前端二次确认、每步审计）；普通 Agent 要能编辑它
        if (b.approvalMode && !isKumiConfig(agent.data)) await requireAgentEditable(ctx, agentId);
        if (b.approvalMode && isKumiConfig(agent.data)) await requireWithinKumiCap(ctx, b.approvalMode);
        if (b.build && !isKumiConfig(agent.data)) fail(400, "只有 Kumi 的会话能进搭建模式");
        // 先校验附件（是自己的、没过期、没超限），不通过就不建会话
        if (b.attachments?.length) await peekHomeUploads(ctx, b.attachments);
        // 搭建要编辑者以上（做应用还要执行环境与应用发布）：先查，不通过就不建会话
        const buildModes = b.build ? await import("./engine/build-modes.ts") : null;
        if (b.build && (ctx.role === "viewer" || ctx.role === "member")) fail(403, "搭建要编辑者及以上权限，请联系工作空间所有者");
        const created = await createSession(ctx, agentId, b.name || translate(requestLocale(req), NEW_SESSION_NAME), { kind: b.kind ?? "conversation", approvalMode: b.approvalMode ?? null });
        if (b.attachments?.length)
          await claimHomeUploads(ctx, created.id, b.attachments).catch(async (e) => {
            // 认领失败（并发移除、磁盘错误）：删掉刚建的会话，不留空会话；首页那份附件还在
            await purgeAsset(ctx, created.id).catch(() => {});
            throw e;
          });
        if (b.approvalMode) await audit(ctx, "session.approvalMode", created.id, { from: null, to: b.approvalMode, agentId });
        if (b.build && buildModes) {
          // 进不了搭建模式（例如还不能做应用）：不留空会话（与官方模块 AI 面板新开会话同一条路，server/modules/session.ts）
          let build = await buildModes.startBuildOrDiscard(ctx, created.id, b.build.kind, b.build.target ?? null);
          if (b.build.designSpecId) build = await buildModes.setBuildDesignSpec(ctx, created.id, b.build.designSpecId);
          return send(res, { ...((await wireSessionWithMode(ctx, created, agent.data as AgentConfig)) as object), build }, 201);
        }
        return send(res, await wireSessionWithMode(ctx, created, agent.data as AgentConfig), 201);
      }
      // 会话权限（conversation 资产）：读 view、删除 manage、其余操作 edit
      // 移除待发送的附件（DELETE /sessions/:id/uploads/:uploadId）是编辑操作，不是删除会话
      // 标记已读（POST /sessions/:id/read）只改自己的已读点：能查看就行
      const markingRead = method === "POST" && parts[2] === "read" && parts.length === 3;
      const s = await ownSession(ctx, parts[1], method === "GET" || markingRead ? "view" : method === "DELETE" && parts.length === 2 ? "manage" : "edit");
      if (markingRead) {
        const { markSessionRead } = await import("./engine/session-reads");
        await markSessionRead(ctx, s.id);
        return send(res, { ok: true });
      }
      if (method === "GET" && parts[2] === "tree") return send(res, await sessionTree(ctx, s.id));
      // 进入搭建（会话页输入框「+ → 让 Kumi 搭」选了一种再发送，2026-10-13 二）：只对 Kumi 会话；下一条消息起就在搭建模式里
      if (method === "POST" && parts[2] === "build" && parts[3] === "start" && parts.length === 4) {
        requireRun(ctx);
        const b = parse(z.object({ kind: z.enum(["ontology", "app", "integration", "mcp", "skill", "agent"]), target: z.object({ id: z.string().max(80).optional(), name: z.string().max(120).optional(), layer: z.enum(["core", "scenario"]).optional() }).optional() }), await json(req, 5000));
        const owner = await resource({ ...ctx, trusted: true }, s.agentId, "agent").catch(() => null);
        if (!isKumiConfig(owner?.data)) fail(400, "只有 Kumi 的会话能进搭建模式");
        const { startBuild, syncRunBuild } = await import("./engine/build-modes.ts");
        const build = await startBuild(ctx, s.id, b.kind, b.target ?? null, s.activeRun ?? undefined);
        // 正在跑的运行：搭建工具与提示下一次请求就换上（与结束搭建同一做法）
        if (s.activeRun) await syncRunBuild(s.activeRun, build);
        return send(res, { build });
      }
      // 回答下面的「连接 X」（真实复测 r15 第 9 项）：不发消息，服务端直接建好 / 复用这个平台的集成、进入接入模式，界面直接打开填凭据的抽屉；
      // 没有内置模板的平台返回 fallback，界面照旧替用户说那句话（server/engine/connect-first.ts connectFromOffer）
      if (method === "POST" && parts[2] === "connect" && parts.length === 3) {
        requireRun(ctx);
        const b = parse(z.object({ platform: z.string().min(1).max(40) }), await json(req, 2000));
        const owner = await resource({ ...ctx, trusted: true }, s.agentId, "agent").catch(() => null);
        if (!isKumiConfig(owner?.data)) fail(400, "只有 Kumi 的会话能进搭建模式");
        const { connectFromOffer } = await import("./engine/connect-first.ts");
        return send(res, await connectFromOffer(ctx, s.id, b.platform));
      }
      // 结束搭建（页头「结束搭建」，server/engine/build-modes.ts）：标记留着（会话列表照旧「搭建 · X」），下一条消息起回到日常问答
      if (method === "POST" && parts[2] === "build" && parts[3] === "end" && parts.length === 4) {
        const { endBuild } = await import("./engine/build-modes.ts");
        const { syncRunBuild } = await import("./engine/build-modes.ts");
        const build = await endBuild(ctx, s.id, "ended", s.activeRun ?? undefined, undefined, { byUser: true });
        // 正在跑的运行：搭建提示与工具下一次请求就撤掉
        if (s.activeRun) await syncRunBuild(s.activeRun, build);
        return send(res, { build });
      }
      // 来源会话里各张卡片的评审状态（卡片下方「评审中 · n/total」）
      if (method === "GET" && parts[2] === "reviews" && parts.length === 3) return send(res, { reviews: await (await import("./engine/reviews")).sessionReviews(ctx, s.id) });
      // 这个会话产出的页面、文件、应用（会话里的资产卡片；不再随 bootstrap 全量下发）
      if (method === "GET" && parts[2] === "artifacts" && parts.length === 3) return send(res, await sessionArtifacts(ctx, s.id));
      // 本会话引用（页头）：用户在会话里 @ 过的资产；看不到的标为不可用
      if (method === "GET" && parts[2] === "references" && parts.length === 3) return send(res, await scopeView(ctx, s.id));
      // 从引用范围里移除一项：之后的轮次不再能读，已经写进历史的内容不变
      if (method === "DELETE" && parts[2] === "references" && parts[3] && parts.length === 4) {
        requireRun(ctx);
        await removeFromScope(ctx, s.id, parts[3]);
        return send(res, { ok: true });
      }
      if (method === "POST" && parts[2] === "uploads" && parts.length === 3) {
        // 附件预上传（输入框里选好文件就开始传，显示进度）：请求体是文件原始字节，文件名在 ?name=，类型在 Content-Type。
        // 存成待发送，发消息时 POST runs 的 attachments 按 id 认领
        if (s.archived) fail(409, "请先取消归档再继续会话");
        const body = await uploadBody(req, url);
        const meta = await saveUpload(ctx, s.id, body);
        // 表格附件：先问一次哪些列是个人信息（按表头 + 形状缓存），发消息时内联打码不用再等（WP3）
        prefetchUploadPii(ctx, meta, body.bytes);
        // 上手时选了「上传表格」：按这份表格的结构给输入框换一句和它相关的问题（server/onboarding/service.ts uploadPrefill）
        const prefill = await (await import("./onboarding/service.ts")).uploadPrefill(ctx, s.id, { name: meta.name, mimeType: meta.mimeType, bytes: body.bytes }, requestLocale(req)).catch(() => null);
        return send(res, { id: meta.id, name: meta.name, mimeType: meta.mimeType, size: meta.size, ...(prefill ? { prefill } : {}) }, 201);
      }
      if (method === "DELETE" && parts[2] === "uploads" && parts[3] && parts.length === 4) {
        await deletePendingUpload(ctx, s.id, parts[3]);
        return send(res, { ok: true });
      }
      if (method === "GET" && parts[2] === "uploads" && parts[3] && parts[4] === "preview") {
        const { meta, bytes } = await readUpload(ctx, s.id, parts[3]);
        return sendUploadPreview(res, meta, bytes);
      }
      if (method === "GET" && parts[2] === "uploads" && parts[3] && parts.length === 4) {
        // 附件下载：一律 attachment（不在站内内联渲染用户上传的任意内容），nosniff 由全局头保证
        const { meta, bytes } = await readUpload(ctx, s.id, parts[3]);
        res.writeHead(200, {
          "Content-Type": meta.mimeType || "application/octet-stream",
          "Content-Length": bytes.byteLength,
          "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(meta.name)}`,
          "Cache-Control": "private, max-age=3600",
        });
        res.end(bytes);
        return;
      }
      // 卡片与确认卡里的外链图片：服务端代取本会话出现过的 https 图片（server/engine/cards/images.ts）
      if (method === "GET" && parts[2] === "card-image" && parts.length === 3) {
        const { fetchCardImage } = await import("./engine/cards/images");
        const img = await fetchCardImage(ctx, s.id, url.searchParams.get("url") || "");
        res.writeHead(200, {
          "Content-Type": img.mimeType,
          "Content-Length": img.bytes.byteLength,
          "Cache-Control": "private, max-age=3600",
          "Content-Security-Policy": "sandbox; default-src 'none'",
        });
        res.end(img.bytes);
        return;
      }
      if (method === "GET" && parts[2] === "entries" && parts[3] && parts[4] === "images" && parts[5]) {
        const idx = Number(parts[5]);
        if (!Number.isInteger(idx) || idx < 0) fail(400, "图片序号无效");
        const img = await readEntryImage(ctx, s.id, parts[3], idx);
        // 只把位图类型内联给浏览器；其他类型（svg / html 等可执行内容）一律按附件下载，并加 CSP 沙箱（安全审查 C8）
        const inline = INLINE_IMAGE_TYPES.has(img.mimeType);
        res.writeHead(200, {
          "Content-Type": inline ? img.mimeType : "application/octet-stream",
          "Content-Length": img.bytes.byteLength,
          "Cache-Control": "private, max-age=3600",
          "Content-Security-Policy": "sandbox; default-src 'none'",
          ...(inline ? {} : { "Content-Disposition": "attachment" }),
        });
        res.end(Buffer.from(img.bytes));
        return;
      }
      if (method === "GET") {
        // 数据层在 server/engine/session-read.ts：主分支消息 + 顶层运行 + 子 Agent 运行（subRuns）。
        // 消息、分支树、子 Agent 共用一次只读打开（durable/read.ts shareDurableReader；会话由本进程宿主开着时直接读它的内存态）
        const { detail, tree } = await shareDurableReader({ workspaceId: ctx.workspaceId, sessionId: s.id }, async () => ({
          detail: await readSessionDetail(ctx, s, { locale: requestLocale(req) }),
          tree: await sessionTree(ctx, s.id),
        }));
        // 长会话分段（规模化审查 S-11）：?turns=N 最近 N 轮（&limit=M 消息够 M 条也停）；?before=<id> 再往前；?from=<id> 从这条起到最后
        const turns = Number(url.searchParams.get("turns")) || 0;
        let history: { hasMore: boolean; first: string | null; earlier: number } | undefined;
        if (turns > 0 && parts[2] !== "export") {
          const limit = Number(url.searchParams.get("limit")) || undefined;
          const w = historyWindow(detail.messages, { turns: Math.min(turns, 1000), ...(limit ? { limit: Math.max(1, limit) } : {}), before: url.searchParams.get("before"), from: url.searchParams.get("from") });
          history = { hasMore: w.hasMore, first: w.first, earlier: w.earlier };
          detail.messages = w.messages;
          detail.subRuns = subRunsFor(detail.subRuns, new Set(w.messages.map((m) => m.runId).filter(Boolean)));
        }
        // 限制 F：展示层脱敏。JSONL（与 messages 表）里保留原文——那是模型下一轮要
        // 重读的记录；只有返回给浏览器的这一份遮掉密钥。只改 content/data，id 等字段不动。
        const hide = await workspaceRedactor(ctx.workspaceId);
        const redactMessages = (ms: any[]) => ms.map((m: any) => ({ ...m, content: hide(m.content), data: hide(m.data) }));
        // 分支信息（收尾批 E1：分支 = fork 出的 conversation）：主分支上每条用户消息的兄弟数与切换目标、条目标签。
        // 只读（不抢所有权、不写任何东西）；还没有 durable 正文的会话是空树
        const labels = new Map(tree.nodes.filter((n) => n.label).map((n) => [n.id, n.label!] as const));
        const annotate = (ms: any[]) =>
          ms.map((m: any) => ({
            ...m,
            ...(tree.siblings[m.id] ? { siblings: tree.siblings[m.id] } : {}),
            ...(labels.has(m.id) ? { label: labels.get(m.id) } : {}),
          }));
        const agentRes = (await resource(ctx, s.agentId, "agent").catch(() => null)) as Resource<AgentConfig> | null;
        const result = {
          session: await wireSessionWithMode(ctx, s, agentRes?.data),
          messages: annotate(redactMessages(detail.messages)),
          runs: detail.runs,
          subRuns: detail.subRuns.map((sr) => ({ ...sr, messages: redactMessages(sr.messages) })),
          // 页头统计：当前分支之外的提问数（轮数与工具调用、tokens、费用一样按整个会话算）
          otherBranchUserMessages: otherBranchUserMessages(tree),
          // 交互卡片的评审状态（卡片下方「评审中 · n/total」，server/engine/reviews.ts）
          reviews: await (await import("./engine/reviews")).sessionReviews(ctx, s.id),
          // 自动规则准备好、等人确认的动作（本体 P1 N6：挂起的确认，24 小时内有效；确认卡复用动作确认卡）
          ...(s.kind === "automation" ? { prepared: hide(await (await import("./ontology/rule-respond.ts")).preparedFor(ctx, s.id)) } : {}),
          // 自动规则建的会话：页头一行「由自动规则『…』建立 · 暂停这条规则」与这次为什么触发（本体 P1 N7）
          ...(s.kind === "automation" ? { automation: await (await import("./ontology/rule-routes.ts")).automationInfo(ctx, s.id, ruleNoteId(detail.messages)).catch(() => null) } : {}),
          // 「等你处理」里点「补上」开的会话：页头下一条横幅写来源（p2，替代原来代发的「（来自「等你处理」的建议补上）」）
          ...(await (await import("./suggestions/fill.ts")).fillOriginOf(ctx, s.id).then((fillOrigin) => (fillOrigin ? { fillOrigin } : {}), () => ({}))),
          ...(history ? { history } : {}),
        };
        if (parts[2] === "export") {
          res.setHeader(
            "Content-Disposition",
            `attachment; filename="${s.id}.json"`,
          );
          // 导出给人带走的：助手的文字过「给人看的文字」（去调用标记、思考、步骤标记），思考块不导出（稳定性反馈 M7）
          const { humanText } = await import("../shared/human-text.ts");
          const forExport = (ms: any[]) =>
            ms.map((m: any) => {
              if (m.role !== "assistant") return m;
              const blocks = Array.isArray(m.data?.content) ? m.data.content : null;
              return {
                ...m,
                content: typeof m.content === "string" ? humanText(m.content) : m.content,
                ...(blocks ? { data: { ...m.data, content: blocks.filter((b: any) => b?.type !== "thinking").map((b: any) => (b?.type === "text" && typeof b.text === "string" ? { ...b, text: humanText(b.text) } : b)) } } : {}),
              };
            });
          return send(res, { ...result, messages: forExport(result.messages), subRuns: result.subRuns.map((sr: any) => ({ ...sr, messages: forExport(sr.messages) })) });
        }
        return send(res, result);
      }
      requireRun(ctx);
      if (method === "POST" && parts[2] === "navigate") {
        const b = parse(z.object({ targetId: z.string().nullable() }), await json(req, 5000));
        return send(res, await navigateSession(ctx, s.id, b.targetId));
      }
      if (method === "POST" && parts[2] === "resend") {
        const b = parse(
          // agentId（会话里 @ 点名，at-agent 设计 §4.6）：不传 = 沿用原消息的回答者，null = 改回主 Agent，字符串 = 改由它回答
          // editorContext：编辑重发时编辑器现在的上下文（shared/editor-context.ts；不传 = 不带）
          z.object({ entryId: z.string().min(1), input: z.string().trim().min(1).max(30000).optional(), agentId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).nullable().optional(), editorContext: editorContextSchema.optional() }),
          await json(req, 100000),
        );
        return send(res, await resendFrom(ctx, s.id, b.entryId, b.input, b.agentId, b.editorContext), 201);
      }
      if (method === "PATCH" && parts[2] === "entries" && parts[3]) {
        const b = parse(z.object({ label: z.string().max(60).nullable() }), await json(req, 5000));
        await labelEntry(ctx, s.id, parts[3], b.label);
        return send(res, { ok: true });
      }
      if (method === "PATCH") {
        const b = parse(
          z.object({
            name: z.string().trim().min(1).max(120).optional(),
            archived: z.boolean().optional(),
            // 确认方式：ask / sandbox / solo，null = 跟随 Agent。运行中改了，下一次工具调用就生效
            approvalMode: z.enum(APPROVAL_MODES).nullable().optional(),
          }),
          await json(req, 5000),
        );
        if (b.archived && s.activeRun) fail(409, "请先停止运行再归档");
        if (b.approvalMode !== undefined && b.approvalMode !== (s.approvalMode ?? null)) {
          // Kumi 会话：能编辑这个会话的人就能换，但不能比「权限与执行」里设的更宽松；普通 Agent 的会话要能编辑那个 Agent
          const kumiSession = isKumiConfig((await resource({ ...ctx, trusted: true }, s.agentId, "agent").catch(() => null))?.data);
          if (!kumiSession) await requireAgentEditable(ctx, s.agentId);
          else if (b.approvalMode) await requireWithinKumiCap(ctx, b.approvalMode);
          await repo(Sessions).update({ id: s.id, workspaceId: ctx.workspaceId }, { approvalMode: b.approvalMode });
          await audit(ctx, "session.approvalMode", s.id, { from: s.approvalMode ?? null, to: b.approvalMode, agentId: s.agentId });
        }
        // archived 在实体里是 boolean：原样写回 s.archived（不是 0/1），
        // 与请求里的 boolean 同一类型
        await repo(Sessions).update(
          { id: s.id, workspaceId: ctx.workspaceId },
          {
            name: b.name ?? s.name,
            archived: b.archived === undefined ? s.archived : b.archived,
            updatedAt: now(),
          },
        );
        // 资产名跟着会话名走（资产库、搜索用）
        if (b.name) await patchAsset(ctx, s.id, { name: b.name });
        // 搭建会话：用户自己改了名，之后不再跟着搭建对象的名字改（build-modes nameBuildSession）
        if (b.name && b.name !== s.name) {
          const { readSessionBuild, writeSessionBuild } = await import("./engine/build-modes.ts");
          const cur = await readSessionBuild(ctx.workspaceId, s.id);
          if (cur && !cur.keepName) await writeSessionBuild(ctx.workspaceId, s.id, { ...cur, keepName: true });
        }
        // 归档的会话不会再运行，立刻关掉它的会话（释放所有权租约）（空闲淘汰要等 10 分钟）。
        if (b.archived === true) await closeDurableSession(s.id);
        return send(res, await wireSessionWithMode(ctx, await ownSession(ctx, s.id)));
      }
      if (method === "DELETE") {
        if (s.activeRun) fail(409, "请先停止当前运行");
        // 删除会话 = 移到回收站（资产库里可以恢复）；30 天后由保留期清理彻底删除——正文、附件、沙箱的清理在
        // server/assets/hooks.ts 的 conversation 钩子里。?purge=1 直接彻底删除。
        await closeDurableSession(s.id);
        if (url.searchParams.get("purge") === "1") await purgeAsset(ctx, s.id);
        else await trashAsset(ctx, s.id);
        return send(res, { ok: true });
      }
      if (method === "POST" && parts[2] === "runs") {
        // 三种形态（spec §4 Phase 3）：{ input } 普通对话；{ skill, input? } 显式调用技能
        // （input 作为补充要求）；{ template, args? } 提示词模板。恰好给一种。
        const b = parse(
          z
            .object({
              input: z.string().trim().min(1).max(30000).optional(),
              skill: z.string().trim().min(1).max(200).optional(),
              template: z.string().trim().min(1).max(200).optional(),
              args: z.array(z.string().max(2000)).max(20).optional(),
              // 图片（spec Phase 8）：base64 + MIME，只能配合 input；数量/类型/大小在 runWithHarness 里校验
              images: z.array(z.object({ data: z.string().min(1), mimeType: z.string().max(100) })).max(8).optional(),
              // 任意文件附件（server/engine/uploads.ts）：base64，数量 / 大小在 runWithHarness 里校验
              files: z.array(z.object({ name: z.string().max(400), mimeType: z.string().max(200), data: z.string() })).max(8).optional(),
              // 预先上传的附件（POST /sessions/:id/uploads 返回的 id）：会话页用它，发送不再带文件内容
              attachments: z.array(z.string().regex(/^up_[a-f0-9]{20}$/)).max(8).optional(),
              // 会话里 @ 的资产（server/engine/references.ts）：用发送人的权限校验，内容写进这条消息、引用写进会话的引用范围
              references: z.array(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)).max(REFERENCE_MAX_COUNT).optional(),
              // 这一条消息的推理深度（覆盖 Agent 的设置；模型连接不支持推理时忽略）
              reasoningLevel: z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"]).optional(),
              // 卡片动作（交互卡片 §3.6）：用户在卡片上的选择连同按钮发给 Agent；input 可以补一句话
              cardAction: cardActionSchema.optional(),
              // 应用工具界面发来的消息（交互卡片 §5.6，kumi.sendMessage）：带 input，消息上标来源
              source: appMessageSourceSchema.optional(),
              // 这一条由哪个 Agent 回答（会话里 @ 点名，docs/superpowers/specs/2026-10-08-at-agent-design.md）：
              // 不传或等于主 Agent 时由主 Agent 回答；校验见 server/engine/mention.ts
              agentId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),
              // 编辑器上下文（shared/editor-context.ts）：落地页编辑器的 AI 面板说明人现在看的是原版还是 A/B 测试的版本 B
              editorContext: editorContextSchema.optional(),
            })
            .refine((v) => [v.input, v.skill, v.template, v.cardAction].filter((x) => x !== undefined).length >= 1, {
              message: msg("需要 input、skill 或 template 之一"),
            })
            .refine((v) => !(v.skill && v.template) && !(v.input && v.template), {
              message: msg("input / skill / template 只能选一种（skill 可以带 input 作为补充要求）"),
            })
            .refine((v) => v.args === undefined || v.template !== undefined, {
              message: msg("args 只能配合 template 使用"),
            })
            // 预上传的附件（attachments）与引用（references）三种形态都能带；base64 的 images / files 只能配合普通消息
            .refine((v) => (!v.images?.length && !v.files?.length) || (v.input !== undefined && !v.skill && !v.template), {
              message: msg("images / files 只能配合 input 使用"),
            })
            .refine((v) => !v.cardAction || (!v.skill && !v.template && !v.images?.length && !v.files?.length && !v.attachments?.length && !v.references?.length), {
              message: msg("卡片动作只能单独发送，或带一句补充说明"),
            })
            .refine((v) => !v.source || (v.input !== undefined && !v.cardAction && !v.skill && !v.template && !v.images?.length && !v.files?.length && !v.attachments?.length && !v.references?.length), {
              message: msg("应用界面发来的消息只能是一段文字"),
            }),
          // 附件合计上限 40 MB，base64 膨胀后约 54 MB
          await json(req, 60 * 1024 * 1024),
        );
        const extras = {
          ...(b.attachments?.length ? { uploadIds: b.attachments } : {}),
          ...(b.references?.length ? { referenceIds: b.references } : {}),
          ...(b.reasoningLevel ? { reasoningLevel: b.reasoningLevel } : {}),
          ...(b.editorContext && !b.cardAction && !b.source ? { editorContext: b.editorContext } : {}),
          // 发送人的界面语言：判断不出这条消息的语言时，回复语言提醒按它写（server/engine/language-reminder.ts）
          locale: requestLocale(req),
          // 发送人的时区：系统提示词里「今天」按它算（server/engine/language-reminder.ts）
          ...(requestTimeZone(req) ? { timeZone: requestTimeZone(req)! } : {}),
        };
        const cardText = b.cardAction
          ? await cardActionInput(ctx, s.id, b.cardAction, b.input, requestLocale(req))
          : b.source
            ? await appMessageInput(ctx, s.id, b.source, b.input)
            : null;
        const request: RunRequest = cardText !== null
          ? { kind: "prompt", text: cardText, ...extras }
          : b.template
          ? { kind: "template", name: b.template, ...(b.args ? { args: b.args } : {}), ...extras }
          : b.skill
            ? { kind: "skill", name: b.skill, ...(b.input ? { additionalInstructions: b.input } : {}), ...extras }
            : {
                kind: "prompt",
                text: b.input!,
                ...(b.images?.length ? { images: b.images } : {}),
                ...(b.files?.length ? { files: b.files } : {}),
                ...extras,
              };
        const summary = runRequestSummary(request);
        // 名额满了排队（server/engine/run-queue.ts）：消息不丢，前端显示「排队中，前面还有 N 个」，有空位自动开始
        const started = await runWithHarness(ctx, b.agentId ?? s.agentId, s.id, request, { queue: true });
        const runId = started.runId;
        // 应用搭建里的会话（首页「新建应用」、会话页「+ → 做应用」）：第一条消息发出时登记「制作中」，名字是要做的应用（去掉入口预填）；
        // 登记失败不影响运行（参考 server/engine/apps/creation.ts 的创建入口）
        if (!b.skill && b.input) await registerAppBuildOnSend(ctx, s.id, s.name, b.input).catch((e) => console.warn("[apps] 登记制作中失败：" + (e instanceof Error ? e.message : String(e))));
        // 在会话里显式调用 app-creator：登记「制作中」（docs/superpowers/specs/2026-10-07-app-creation-design.md §4）；登记失败不影响运行
        if (b.skill === "app-creator")
          await registerBuild(ctx, { sessionId: s.id, title: NEW_SESSION_NAMES.includes(s.name) ? appBuildTitle(b.input ?? "") || s.name : s.name, mode: "describe", reopen: true }).catch((e) =>
            console.warn("[apps] 登记制作中失败：" + (e instanceof Error ? e.message : String(e))),
          );
        // 临时标题在运行**成功发起后**再写：预检 404/400 时不能把"新会话"改成 "/不存在的模板"（评审 M2）
        let provisional: string | null = null;
        if (NEW_SESSION_NAMES.includes(s.name)) {
          provisional = provisionalTitle(summary);
          const took = await repo(Sessions).update(
            { id: s.id, workspaceId: ctx.workspaceId, name: s.name },
            { name: provisional },
          );
          if (took.affected) await repo(Assets).update({ id: s.id, workspaceId: ctx.workspaceId }, { name: provisional });
        }
        // spec §15.2：运行已成功发起后，异步生成标题；不 await，失败只记日志
        if (provisional) void maybeGenerateTitle(ctx, s.id, s.agentId, summary, provisional);
        return send(res, { runId, status: started.status, ...(started.position !== undefined ? { position: started.position } : {}) }, 201);
      }
    }
    if (parts[0] === "runs") {
      // 读（详情、事件、追踪）要能查看会话；插话、停止、取消排队要能编辑会话
      const r = await ownRun(ctx, parts[1], method === "GET" ? "view" : "edit");
      if (method === "POST" && parts[2] === "cancel")
        return send(res, (await cancelKumiRun(ctx, r.id)));
      if (method === "POST" && parts[2] === "steer") {
        const b = parse(
          z
            .object({
              input: z.string().trim().min(1).max(4000).optional(),
              mode: z.enum(["steer", "followUp", "nextRun"]).optional(),
              // 运行中点了卡片按钮：排进 nextRun（本次运行结束后作为新一轮开始）
              cardAction: cardActionSchema.optional(),
              // 应用工具界面发来的消息：运行中排进 nextRun
              source: appMessageSourceSchema.optional(),
              // 运行中加的附件（POST /sessions/:id/uploads 返回的 id）：随插话一起发出（走查 11 S7：附件留在输入框没发出去）
              attachments: z.array(z.string().regex(/^up_[a-f0-9]{20}$/)).max(8).optional(),
            })
            .refine((v) => v.input !== undefined || v.cardAction !== undefined || !!v.attachments?.length, { message: msg("需要 input 或 cardAction") })
            .refine((v) => !v.attachments?.length || (!v.cardAction && !v.source), { message: msg("卡片动作只能单独发送，或带一句补充说明") }),
          await json(req, 20000),
        );
        if (b.source) return send(res, await steerKumiRun(ctx, r.id, await appMessageInput(ctx, r.sessionId, b.source, b.input), "nextRun"));
        if (b.cardAction) {
          const text = await cardActionInput(ctx, r.sessionId, b.cardAction, b.input, requestLocale(req));
          return send(res, await steerKumiRun(ctx, r.id, text, "nextRun"));
        }
        return send(
          res,
          await steerKumiRun(ctx, r.id, b.input ?? "", b.mode ?? "steer", b.attachments),
        );
      }
      if (method === "GET" && parts[2] === "spans") return send(res, { spans: await readSpans(ctx, r.id) });
      if (method === "DELETE" && parts[2] === "queue" && parts[3])
        return send(res, await cancelQueuedKumiRun(ctx, r.id, parts[3]));
      if (method === "GET" && parts[2] === "events") {
        const owner = (await repo(Sessions).findOne({ where: { id: r.sessionId, workspaceId: ctx.workspaceId }, select: { id: true, createdBy: true } }))?.createdBy;
        return streamRunEvents(
          ctx,
          res,
          r.id,
          Number(
            url.searchParams.get("after") || req.headers["last-event-id"] || 0,
          ) || 0,
          memoryMaskFor(ctx.userId, owner, requestLocale(req)),
        );
      }
      if (method === "GET") {
        // 限制 F：actions.result 写入时已脱敏；actions.args 列保留原文（审批重试守卫
        // 要按原参数比对），这里读出时再遮一遍，两者一并脱敏（幂等）。
        const hide = await workspaceRedactor(ctx.workspaceId);
        // durable：子 Agent 的用量各自计量，这次运行下面全部子 Agent 运行的合计另给（shared/run-usage.ts）
        const subagents = r.parentRunId
          ? undefined
          : subagentUsageByRoot(
              (await repo(Runs).find({
                where: { workspaceId: ctx.workspaceId, sessionId: r.sessionId, parentRunId: Not(IsNull()) },
                select: { id: true, lane: true, parentRunId: true, inputTokens: true, outputTokens: true, cacheReadTokens: true, cacheWriteTokens: true, cost: true, credits: true },
              })).filter((x) => laneConversation(x.lane) !== undefined) as { id: string; parentRunId: string | null }[],
            ).get(r.id);
        // queued：排队中的运行开始要用的请求与发起人（server/engine/run-queue.ts），内部数据，不对外
        const { queued: _queued, ...row } = r;
        return send(res, {
          ...row,
          ...(subagents ? { subagents } : {}),
          snapshot: JSON.parse(r.snapshot),
          actions: (
            // 工具结果超过 64 KB 的转存在对象存储（server/blobs/payload.ts），取回原文
            await inflateRows(
              ctx.workspaceId,
              await repo(Actions).find({
                where: { runId: r.id, workspaceId: ctx.workspaceId },
                order: { createdAt: "ASC" },
              }),
              "result",
            )
          ).map((a) => ({
            ...a,
            args: hide(JSON.parse(a.args)),
            result: a.result ? hide(JSON.parse(a.result)) : null,
            // 交互卡片：预览快照（写入时已脱敏）、修改后执行的参数、问题的回答
            preview: a.preview ? JSON.parse(a.preview) : null,
            editedArgs: a.editedArgs ? hide(JSON.parse(a.editedArgs)) : null,
            answer: a.answer ? hide(JSON.parse(a.answer)) : null,
          })),
        });
      }
    }
    if (parts[0] === "audit" && method === "GET" && parts.length === 1) {
      const page = await auditEntries(
        ctx,
        Math.min(Number(url.searchParams.get("limit")) || 100, 500),
        Number(url.searchParams.get("before")) || 0,
        auditFilterFrom(url.searchParams),
      );
      // 操作人、对象按批补上名字（已移出的成员、已删除的资产也尽量给出名字）
      return send(res, { entries: await describeAuditEntries(ctx, page.entries) });
    }
    // CSV 导出（只有所有者）：与列表同样的筛选，UTF-8 带 BOM，最多 5 万行，逐批写出
    if (parts[0] === "audit" && parts[1] === "export.csv" && parts.length === 2 && method === "GET") {
      requireOwner(ctx);
      const chunks = auditCsv(ctx, auditFilterFrom(url.searchParams), requestLocale(req), url.searchParams.get("tz"));
      const first = await chunks.next();
      const day = new Date().toISOString().slice(0, 10);
      res.writeHead(200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="audit-${day}.csv"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      if (!first.done) res.write(first.value);
      // 对方断开（取消下载）就停：不再查库，也不永远等一个不会来的 drain
      const gone = () => res.destroyed || res.writableEnded;
      try {
        for await (const c of chunks) {
          if (gone()) break;
          if (!res.write(c))
            await new Promise<void>((r) => {
              const done = () => {
                res.off("drain", done);
                res.off("close", done);
                r();
              };
              res.once("drain", done);
              res.once("close", done);
            });
        }
        if (gone()) await chunks.return(undefined);
      } catch (e) {
        // 写到一半出错：直接断开连接，浏览器显示下载失败，而不是拿到一份看起来完整、实际被截断的文件
        log.error("审计导出中断", { err: e });
        res.destroy(e as Error);
        return;
      }
      if (!gone()) res.end();
      return;
    }
    if (parts[0] === "mcp" && parts[2] === "authorize" && method === "POST") {
      requireOwner(ctx);
      const r = await resource(ctx, parts[1], "mcp");
      const b = (await json(req, 5000)) as { returnTo?: unknown } | null;
      const { authorizationUrl } = await startMcpAuthorization(ctx, r.id, publicBaseUrl(req), oauthSignal(res), { returnTo: safeReturnHash(b?.returnTo) });
      if (!authorizationUrl) return send(res, { authorized: true, authorizationUrl: null });
      await audit(ctx, "mcp.authorize.start", r.id);
      const state = authorizationUrl.searchParams.get("state");
      if (state) res.setHeader("Set-Cookie", oauthStateCookie(state));
      return send(res, { authorized: false, authorizationUrl: authorizationUrl.toString() });
    }
    if (parts[0] === "api-keys") {
      if (method === "GET" && parts.length === 1)
        return send(res, (await apiKeys(ctx)));
      if (method === "POST" && parts.length === 1) {
        const b = parse(
          z.object({
            name: z.string().trim().min(1).max(80),
            role: z.enum(["editor", "member", "viewer"]).optional(),
            agentIds: z.array(z.string()).max(50).default([]),
            // 不传 = 默认 90 天（与界面推荐的一致，忘了设的 Key 不会永久有效）；显式 null = 长期有效
            expiresInDays: z.number().int().min(1).max(3650).nullable().optional(),
          }),
          await json(req, 5000),
        );
        const days = b.expiresInDays === undefined ? API_KEY_DEFAULT_DAYS : b.expiresInDays;
        const issued = (await createApiKey(
          ctx,
          b.name,
          b.role ?? "editor",
          b.agentIds ?? [],
          days === null ? null : Date.now() + days * 86400000,
        ));
        await audit(ctx, "apikey.create", issued.record.id, {
          name: b.name,
          role: issued.record.role,
        });
        return send(res, issued, 201);
      }
      if (method === "DELETE" && parts.length === 2) {
        const revoked = await revokeApiKey(ctx, parts[1]);
        await audit(ctx, "apikey.revoke", parts[1]);
        return send(res, revoked);
      }
      fail(404, "接口不存在");
    }
    if (parts[0] === "agents" && parts[2] === "runs" && method === "POST") {
      requireRun(ctx);
      requireAgentScope(ctx, parts[1]);
      const agent = await resource(ctx, parts[1], "agent");
      const b = parse(
        z.object({
          input: z.string().trim().min(1).max(20000),
          sessionId: z.string().optional(),
          sessionName: z.string().max(120).optional(),
          images: z.array(z.object({ data: z.string().min(1), mimeType: z.string().max(100) })).max(8).optional(),
          files: z.array(z.object({ name: z.string().max(400), mimeType: z.string().max(200), data: z.string() })).max(8).optional(),
        }),
        await json(req, 60 * 1024 * 1024),
      );
      const idempotencyKey = String(req.headers["idempotency-key"] || "");
      // 幂等键来自外部请求头，长度不可控。超过 255 一律拒绝，不截断——截断会把两个
      // 不同的键折叠成同一个，使幂等保证失效（spec §4.2）。必须在 dispatchRun 之前：
      // 运行启动后才返回 400，客户端重试会再起一个重复运行。
      if (idempotencyKey.length > 255)
        fail(400, "Idempotency-Key 长度不能超过 255 个字符");
      // 幂等（审查 D3）：先占位再起运行——并发的同键请求只有一个能插进去；
      // 别人已经起好了就返回同一个运行，还在起就 409（稍后重试会拿到结果）；起运行失败则释放占位，允许用同一个键重试
      if (idempotencyKey) {
        const reserve = () => repo(Idempotency).insert({ key: idempotencyKey, workspaceId: ctx.workspaceId, runId: null, sessionId: null, createdAt: Date.now() });
        try {
          await reserve();
        } catch (e) {
          if (!isUniqueViolation(e)) throw e;
          const seen = await repo(Idempotency).findOne({
            where: { key: idempotencyKey, workspaceId: ctx.workspaceId },
            select: { key: true, runId: true, sessionId: true, createdAt: true },
          });
          if (seen?.runId) return send(res, { runId: seen.runId, sessionId: seen.sessionId, reused: true });
          // 空占位超过 2 分钟：上一个请求在占位与起运行之间死掉了（进程被杀等），条件删除后由本请求接手
          const stale = seen && Date.now() - Number(seen.createdAt) > 120_000;
          const taken = stale
            ? ((await repo(Idempotency).delete({ key: idempotencyKey, workspaceId: ctx.workspaceId, runId: IsNull(), createdAt: LessThan(Date.now() - 120_000) })).affected ?? 0) > 0
            : false;
          if (!taken) throw new ApiError(409, msg("相同 Idempotency-Key 的请求正在处理，请稍后重试"), { retryAfter: 1 });
          try {
            await reserve();
          } catch (e2) {
            if (isUniqueViolation(e2)) throw new ApiError(409, msg("相同 Idempotency-Key 的请求正在处理，请稍后重试"), { retryAfter: 1 });
            throw e2;
          }
        }
      }
      let session: Awaited<ReturnType<typeof ownSession>> | undefined;
      let startedRunId: string;
      try {
        session = b.sessionId
          ? (await ownSession(ctx, b.sessionId, "edit"))
          : (await createSession(ctx, agent.id, b.sessionName || "外部调用", { kind: "api" }));
        // 会话必须属于这个 Agent：不能拿别的 Agent 的对话历史来跑（安全审查 C2）
        if (session.agentId !== agent.id) fail(400, "这个会话不属于当前 Agent");
        startedRunId = await dispatchRun(
          ctx,
          agent.id,
          session.id,
          b.images?.length || b.files?.length
            ? { kind: "prompt", text: b.input, ...(b.images?.length ? { images: b.images } : {}), ...(b.files?.length ? { files: b.files } : {}) }
            : b.input,
        );
      } catch (e) {
        if (idempotencyKey) await repo(Idempotency).delete({ key: idempotencyKey, workspaceId: ctx.workspaceId, runId: IsNull() }).catch(() => undefined);
        // 为这次调用新建的会话没跑起来（排空 503、上限 429 等）：删掉，不留空的「外部调用」会话（终审 M10）
        if (!b.sessionId && session) {
          const gone = await repo(Sessions).delete({ id: session.id, workspaceId: ctx.workspaceId, activeRun: IsNull() }).catch(() => undefined);
          if (gone?.affected) await (await import("./engine/session-reads")).deleteSessionReads([session.id]).catch(() => undefined);
        }
        throw e;
      }
      if (idempotencyKey)
        await repo(Idempotency).update({ key: idempotencyKey, workspaceId: ctx.workspaceId }, { runId: startedRunId, sessionId: session!.id });
      if (url.searchParams.get("stream"))
        return streamRunEvents(ctx, res, startedRunId);
      return send(res, { runId: startedRunId, sessionId: session.id }, 201);
    }
    if (
      parts[0] === "agents" &&
      parts[2] === "auto-approve" &&
      method === "POST"
    ) {
      requireAgentScope(ctx, parts[1]);
      const b = parse(
        z.object({
          tool: z.string().min(1).max(80),
          enabled: z.boolean().default(true),
        }),
        await json(req, 5000),
      );
      const a = await resource(ctx, parts[1], "agent");
      // Kumi 的行不能改：「以后自动执行」按人生效（UX 审查 #17），写进这个人自己的名单；成员以上能给自己加
      // 只收存在的工具（稳定性反馈 M17）；撤回不校验（清掉旧的脏名字）。先过角色检查，查看者照旧 403
      const { assertGrantableTool } = await import("./engine/grantable-tools.ts");
      if (isKumiConfig(a.data)) {
        if (b.enabled !== false) {
          requireRun(ctx);
          await assertGrantableTool(ctx, a.id, b.tool);
        }
        const autoApprove = await (await import("./engine/kumi.ts")).setKumiAutoApprove(ctx, b.tool, b.enabled !== false);
        return send(res, { ...(await resource(ctx, a.id, "agent")), autoApprove });
      }
      requireEdit(ctx);
      if (b.enabled) await assertGrantableTool(ctx, a.id, b.tool);
      const current: string[] = a.data.autoApprove || [];
      const next = b.enabled
        ? [...new Set([...current, b.tool])].slice(0, 40)
        : current.filter((t) => t !== b.tool);
      return send(
        res,
        await updateResource(ctx, a.id, a.name, { ...a.data, autoApprove: next }),
      );
    }
    if (
      parts[0] === "actions" &&
      parts[2] === "decision" &&
      method === "POST"
    ) {
      // 外部 AI 客户端（MCP 令牌）不能经这个接口自己批准（第二道；MCP 令牌本来就进不了 handleApi，见上面的 kat_ 检查）
      if (ctx.mcp) fail(403, "外部 AI 客户端不能在这里确认，请在 Kumi 里由你本人确认", undefined, { code: "mcp_token_rejected" });
      // 审批要能编辑这个动作所在的会话（动作 → 运行 → 会话）；限定了 Agent 的 Key 同时受 Agent 范围约束
      {
        const act = await repo(Actions).findOne({ where: { id: parts[1], workspaceId: ctx.workspaceId }, select: { id: true, runId: true } });
        if (!act) fail(404, "动作不存在");
        await ownRun(ctx, act!.runId, "edit");
      }
      const b = parse(
        z.object({
          approved: z.boolean(),
          reason: z.string().max(500).default(""),
          // 修改后执行（交互卡片 §3.7.3）：用户在确认卡上改过的参数，只在 approved 时有效
          args: z.record(z.unknown()).optional(),
          // 「这次搭建里不再询问构建命令」（走查 s4b）：只在 approved 时有效，记在这次运行所在会话进行中的应用搭建上
          scope: z.enum(["build"]).optional(),
          // 「不，改成…」（T 可信与可控）：拒绝并把 reason 当修改意见交回给 Kumi，只在拒绝时有效
          revise: z.boolean().optional(),
        }),
        await json(req, 2 * 1024 * 1024),
      );
      if (b.approved && b.scope === "build") {
        const act = await repo(Actions).findOne({ where: { id: parts[1], workspaceId: ctx.workspaceId } });
        const run = act?.status === "awaiting_approval" ? await repo(Runs).findOne({ where: { id: act.runId, workspaceId: ctx.workspaceId }, select: { id: true, sessionId: true } }) : null;
        // 只有发起人能做决定（decideKumiAction 里同样复核）；先记授权再放行这次，运行接下来的构建命令就不再问。
        // 外部 AI 客户端带来的确认这个上下文决定不了时（G0），先拒绝，不留授权
        if (run) {
          const { assertExternalDecision, runInitiator } = await import("./engine/approval");
          await assertExternalDecision(ctx, act!, b.args);
          const { grantBuildSandbox } = await import("./engine/build-modes.ts");
          if ((await runInitiator(ctx.workspaceId, run.id)) === ctx.userId) await grantBuildSandbox(ctx, run.sessionId);
        }
      }
      // 外部 AI 客户端提交的写操作（挂起的确认，种类 mcp）由 server/mcp-server/confirm.ts 登记的处理函数执行：先确保已加载
      await import("./mcp-server/confirm.ts");
      const decided = await decideKumiAction(ctx, parts[1], b.approved, b.reason, b.args, { revise: b.revise === true });
      return send(res, decided.message ? { ...decided, message: translate(requestLocale(req), decided.message) } : decided);
    }
    if (parts[0] === "actions" && parts[2] === "answer" && method === "POST") {
      // 回答 Agent 的提问（交互卡片 §3.3.2）：要能编辑这次运行所在的会话；只接受登录（API Key 发起的运行没有提问）
      if (ctx.mcp) fail(403, "外部 AI 客户端不能在这里确认，请在 Kumi 里由你本人确认", undefined, { code: "mcp_token_rejected" });
      const act = await repo(Actions).findOne({ where: { id: parts[1], workspaceId: ctx.workspaceId }, select: { id: true, runId: true } });
      if (!act) fail(404, "这个问题不存在");
      await ownRun(ctx, act!.runId, "edit");
      const b = parse(z.union([z.object({ values: z.record(z.unknown()), pending: z.array(z.string().max(64)).max(20).optional() }).strict(), z.object({ skipped: z.literal(true) }).strict()]), await json(req, 200_000));
      const { answerQuestion, FormAnswerError } = await import("./engine/cards/ask-user");
      try {
        return send(res, await answerQuestion(ctx, parts[1], b as { values?: Record<string, never>; pending?: string[]; skipped?: boolean }));
      } catch (e) {
        if (e instanceof FormAnswerError) {
          const lang = requestLocale(req);
          const fields = Object.fromEntries(Object.entries(e.fields).map(([k, v]) => [k, translate(lang, v.message, v.params)]));
          return send(res, { error: translate(lang, "回答里有几项要改一下"), fields }, 400);
        }
        throw e;
      }
    }
    fail(404, "接口不存在");
  } catch (e) {
    // 非所有者被计费 402 拦下：通知所有者（同一原因 24 小时一次；失败只记日志）
    await noteBillingDenied(req, e);
    if (!res.headersSent) {
      if (e instanceof ApiError && e.retryAfter) res.setHeader("Retry-After", String(e.retryAfter));
      const lang = requestLocale(req);
      if (e instanceof ApiError && e.status < 500) send(res, { error: redactSecrets(e.localized(lang)), ...(e.code ? { code: e.code } : {}), ...(e.details ? { details: e.details } : {}) }, e.status);
      else {
        // 意外错误：日志里记全（栈、请求 id），对外只给通用说明 + 请求 id（不暴露库错误、路径等内部细节）
        const reqId = (req as { reqId?: string }).reqId;
        log.error("接口异常", { reqId, method: req.method, path: req.url?.split("?")[0], err: e });
        const status = e instanceof ApiError ? e.status : 500;
        // 带代码的业务错误（例如本体实时查询全部来源失败 502 live_failed）照样给 details：里面是给界面的下一步（去连接、去填写设置），不是内部细节
        send(res, { error: e instanceof ApiError ? redactSecrets(e.localized(lang)) : reqId ? translate(lang, "服务出错了，请稍后重试（请求 ID：{id}）", { id: reqId }) : translate(lang, "服务出错了，请稍后重试"), ...(e instanceof ApiError && e.code ? { code: e.code } : {}), ...(e instanceof ApiError && e.code && e.details ? { details: e.details } : {}), ...(reqId ? { requestId: reqId } : {}) }, status);
      }
    } else res.end();
  }
}
