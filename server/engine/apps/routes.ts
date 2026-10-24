// /api/apps/*（spec 2026-10-06 §4 / §6）：目录、详情、安装 / 授权 / 插槽、固定、分享、能力调用。
// server/api.ts 在 parts[0] === "apps" 时委托过来。
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { audit, fail, parse, requireEdit, resources, type Context } from "../../store";
import { appHistory, createReadiness, saveAsTemplate, startAppBuild } from "./creation";
import { dismissBuild, listBuilds } from "./builds";
import { APP_ADDRESS_RE, changeAppAddress, rollbackApp } from "../cloudflare-publish";
import { createListing, delistListing, isPlatformAdmin, listStore, relistListing, updateListing } from "./store";
import { invokeCapability, invokeLoaded, isConfirmationRequired, isStreamingCapability } from "./capabilities";
import { grantPreview, previewStatus, resolvePreview, restorePreview } from "./preview-app";
import { catalog, declareScope, getInstall, install, loadApp, parseAppRef, reorderPinned, summaryOf, uninstall, updateInstall } from "./installs";
import { scopeLabel } from "./manifest";
import { appSettingsOf, disableAppSettings, enableAppSettings, updateAppSettings } from "./settings";
import { ontologyScopeNames } from "./ontology-capability";
import { sseHeartbeatMs } from "../run-follow";
import { requestLocale } from "../../locale";
import { msg, type Locale } from "../../../shared/i18n/index.ts";
import { isKumi } from "../kumi.ts";
import type { AppDetail } from "../../../shared/types";

type Helpers = {
  send: (res: ServerResponse, data: unknown, status?: number) => void;
  json: (req: IncomingMessage, max?: number) => Promise<any>;
};

export async function appDetail(ctx: Context, refRaw: string, locale: Locale = "zh") {
  const ref = parseAppRef(refRaw);
  const app = await loadApp(ctx, ref);
  const summary = await summaryOf(ctx, app);
  const agents = await resources(ctx, "agent");
  // 本体权限的标签写本体名与动作标题（P1 N8）
  const names = app.manifest.ontology ? await ontologyScopeNames(ctx.workspaceId, app.manifest) : {};
  return {
    ...summary,
    manifest: app.manifest,
    permissions: app.manifest.permissions.map((scope) => ({ scope, label: scopeLabel(scope, app.manifest, locale, names) })),
    install: await getInstall(ctx, ref),
    // 授权页给插槽选 Agent 的列表：Kumi 是默认的回答者，列在最前
    agents: [...agents.filter((a) => isKumi(a)), ...agents.filter((a) => !isKumi(a))].map((a) => ({ id: a.id, name: a.name })),
    // 「可以调用这个应用的工具的 Agent」的可选项：Kumi 也能用应用的工具，列在最前
    toolAgentChoices: [...agents.filter((a) => isKumi(a)), ...agents.filter((a) => !isKumi(a))].map((a) => ({ id: a.id, name: a.name })),
  };
}

/** /api/store/*（spec 2026-10-06 §7）：商店列表（所有人看上架中的，管理员看全部）与管理员操作。 */
async function handleStoreApi(req: IncomingMessage, res: ServerResponse, ctx: Context, parts: string[], method: string, h: Helpers): Promise<boolean> {
  if (parts[1] !== "listings") return false;
  if (parts.length === 2 && method === "GET") {
    const admin = await isPlatformAdmin(ctx.userId);
    const list = await listStore({ includeDelisted: admin });
    // 普通用户只拿展示字段：来源空间、上架人、快照哈希属于平台内部信息（审查 M7）
    h.send(res, admin ? list : list.map(({ id, name, description, manifest, iconData, url, ownerName, sourceVersion, status, listedAt, updatedAt }) => ({ id, name, description, manifest, iconData, url, ownerName, sourceVersion, status, listedAt, updatedAt })));
    return true;
  }
  if (parts.length === 2 && method === "POST") {
    const b = parse(z.object({ ref: z.string().max(200) }).strict(), await h.json(req, 5000));
    const ref = parseAppRef(b.ref);
    if (!ref.startsWith("res:")) fail(400, "只能上架工作空间里的应用");
    h.send(res, await createListing(ctx, ref as `res:${string}`));
    return true;
  }
  if (parts.length === 4 && method === "POST") {
    // 用 switch 而不是对象索引：parts[3] 是用户输入，对象索引会查到原型链（constructor 等，审查 M4）
    const op = parts[3] === "update" ? updateListing : parts[3] === "delist" ? delistListing : parts[3] === "relist" ? relistListing : undefined;
    if (!op) return false;
    h.send(res, await op(ctx, parts[2]));
    return true;
  }
  return false;
}

/** 经应用令牌访问时：令牌所属的应用与签发时的权限 */
type TokenLimit = { tokenRef: string; tokenScopes: string[]; readOnly: boolean };

export async function handleAppsApi(req: IncomingMessage, res: ServerResponse, ctx: Context, parts: string[], method: string, h: Helpers, limit?: TokenLimit): Promise<boolean> {
  if (parts[0] === "store") return handleStoreApi(req, res, ctx, parts, method, h);
  if (parts[0] !== "apps") return false;
  if (parts.length === 1 && method === "GET") {
    h.send(res, await catalog(ctx));
    return true;
  }
  // 创建入口与制作中（docs/superpowers/specs/2026-10-07-app-creation-design.md §3、§4）：应用令牌不能调用
  if (parts[1] === "create" || parts[1] === "builds") {
    if (limit) fail(403, "应用令牌不能调用这个接口");
    if (parts[1] === "create" && parts[2] === "readiness" && parts.length === 3 && method === "GET") {
      h.send(res, await createReadiness(ctx));
      return true;
    }
    // K-38：编辑者做应用遇到前置条件没满足，请所有者开启（与 K-02 同一机制：setup_request 通知，点开去设置）
    if (parts[1] === "create" && parts[2] === "setup-request" && parts.length === 3 && method === "POST") {
      requireEdit(ctx);
      if (ctx.role === "owner") fail(400, "你就是工作空间所有者，可以直接完成设置");
      const r = await createReadiness(ctx);
      // 只有应用发布是所有者能开的；执行服务由平台统一提供（没开通时只有平台管理员能处理，不打扰所有者）
      const missing = r.missing.filter((m) => m === "publish_disabled");
      if (!missing.length) fail(400, "这些需要平台管理员来开通");
      const { requestOwnerSetup } = await import("../../assets/notifications");
      const sent = await requestOwnerSetup(ctx, { assetId: null, data: { topic: "apps", missing, settings: "publish" } });
      h.send(res, { sent });
      return true;
    }
    if (parts[1] === "create" && parts.length === 2 && method === "POST") {
      const b = parse(
        z
          .object({
            mode: z.enum(["describe", "template", "iterate"]),
            description: z.string().max(8000).default(""),
            /** 应用名（可选）：会话名用它，也告诉 Agent */
            name: z.string().max(80).optional(),
            agentId: z.string().max(100).optional(),
            appId: z.string().max(100).optional(),
            templateId: z.string().max(100).optional(),
            continueSession: z.boolean().optional(),
            // 与会话输入框同一套附件与引用（用户反馈：「要改什么」只有纯文本框）：首页式上传（POST /uploads）的 id、@ 的资产 id
            attachments: z.array(z.string().regex(/^up_[a-f0-9]{20}$/)).max(8).optional(),
            references: z.array(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)).max(20).optional(),
          })
          .strict(),
        await h.json(req, 50_000),
      );
      const r = await startAppBuild(ctx, { ...b, description: b.description ?? "" }, requestLocale(req));
      await audit(ctx, "app.build.start", r.sessionId, { mode: b.mode, ...(b.appId ? { appId: b.appId } : {}), ...(b.templateId ? { templateId: b.templateId } : {}) });
      h.send(res, r, 201);
      return true;
    }
    if (parts[1] === "builds" && parts.length === 2 && method === "GET") {
      h.send(res, await listBuilds(ctx));
      return true;
    }
    if (parts[1] === "builds" && parts.length === 3 && method === "DELETE") {
      await dismissBuild(ctx, parts[2]);
      h.send(res, { ok: true });
      return true;
    }
    return false;
  }
  // 发布前的预览（server/engine/apps/preview-app.ts）：Kumi 页面用 preview_app 给的凭据换短期令牌，再把预览里 SDK 的调用转过来。
  // 只给登录用户本人：应用令牌不能调（API Key 在 server/api.ts 已拦）
  if (parts[1] === "preview" && parts.length === 3 && method === "POST" && (parts[2] === "grant" || parts[2] === "invoke" || parts[2] === "status" || parts[2] === "restore")) {
    if (limit) fail(403, "应用令牌不能调用这个接口");
    // 预览打开期间的心跳：保活执行环境、报告预览还在不在（previewStatus）
    if (parts[2] === "status") {
      const b = parse(z.object({ handle: z.string().min(1).max(8000) }).strict(), await h.json(req, 10_000));
      h.send(res, await previewStatus(ctx, b.handle));
      return true;
    }
    // 回收后「重新打开预览」的第一步：从 preview_app 存的源码快照还原项目（restorePreview），再请 Kumi 重启服务
    if (parts[2] === "restore") {
      const b = parse(z.object({ handle: z.string().min(1).max(8000) }).strict(), await h.json(req, 10_000));
      h.send(res, await restorePreview(ctx, b.handle));
      return true;
    }
    if (parts[2] === "grant") {
      const b = parse(z.object({ handle: z.string().min(1).max(8000) }).strict(), await h.json(req, 10_000));
      h.send(res, await grantPreview(ctx, b.handle));
      return true;
    }
    const b = parse(z.object({ token: z.string().min(1).max(8000), capability: z.string().min(1).max(100), args: z.unknown().optional(), confirmed: z.boolean().optional() }).strict(), await h.json(req, 16 * 1024 * 1024));
    const { app, install } = await resolvePreview(ctx, b.token);
    const opts = { confirmed: b.confirmed === true, locale: requestLocale(req) };
    await sendInvoke(res, h, b.capability, (emit, signal) => invokeLoaded(ctx, app, install, b.capability, b.args, emit, signal, undefined, opts));
    return true;
  }
  if (parts[1] === "pinned-order" && parts.length === 2 && method === "PUT") {
    const b = parse(z.object({ refs: z.array(z.string().max(200)).max(500) }).strict(), await h.json(req, 50_000));
    await reorderPinned(ctx, b.refs);
    h.send(res, { ok: true });
    return true;
  }
  // 前端用 encodeURIComponent 拼路径，res: 的冒号会被编码成 %3A
  let raw = parts[1];
  try {
    raw = decodeURIComponent(raw);
  } catch {
    /* 留给 parseAppRef 报「应用标识不合法」 */
  }
  const ref = parseAppRef(raw);
  if (limit && limit.tokenRef !== ref) fail(403, "应用令牌不属于这个应用");
  if (parts.length === 2 && method === "GET") {
    h.send(res, await appDetail(ctx, ref, requestLocale(req)));
    return true;
  }
  // 版本历史、回滚、存为团队模板（spec 2026-10-07-app-creation-design.md §2.4、§5）：只对空间应用，应用令牌不能调用
  // 修改地址标识（K-14）：旧地址失效，显示名不变
  if (parts[2] === "address" && parts.length === 3 && method === "POST") {
    if (limit) fail(403, "应用令牌不能调用这个接口");
    if (!ref.startsWith("res:")) fail(400, "商店应用不能修改地址");
    requireEdit(ctx);
    const b = parse(z.object({ address: z.string().trim().toLowerCase().regex(APP_ADDRESS_RE, msg("地址标识只能用小写英文字母、数字和 -，2–40 个字符")) }).strict(), await h.json(req, 1000));
    await changeAppAddress(ctx, ref.slice(4), b.address);
    h.send(res, await appDetail(ctx, ref, requestLocale(req)));
    return true;
  }
  if ((parts[2] === "versions" || parts[2] === "rollback" || parts[2] === "template") && parts.length === 3) {
    if (limit) fail(403, "应用令牌不能调用这个接口");
    if (!ref.startsWith("res:")) fail(400, "商店应用没有版本历史");
    const assetId = ref.slice(4);
    if (parts[2] === "versions" && method === "GET") {
      h.send(res, await appHistory(ctx, assetId));
      return true;
    }
    if (parts[2] === "rollback" && method === "POST") {
      requireEdit(ctx);
      // from：页面上看到的当前版本（重复提交、别人刚发布过时 409，不连着回滚两次）
      const b = parse(z.object({ version: z.number().int().min(1), from: z.number().int().min(1).optional() }).strict(), await h.json(req, 1000));
      const app = await rollbackApp(ctx, assetId, b.version, undefined, b.from);
      await audit(ctx, "app.rollback", ref, { to: b.version, version: app.data.version });
      h.send(res, await appDetail(ctx, ref, requestLocale(req)));
      return true;
    }
    if (parts[2] === "template" && method === "POST") {
      const b = parse(z.object({ name: z.string().trim().max(120).optional(), prompt: z.string().max(8000).optional() }).strict(), await h.json(req, 20_000));
      const t = await saveAsTemplate(ctx, assetId, b);
      await audit(ctx, "app.template.create", t.id, { app: assetId });
      h.send(res, t, 201);
      return true;
    }
    return false;
  }
  // 应用设置（#/apps/<ref>/settings，server/engine/apps/settings.ts）：读、保存基本信息与谁能用、停用 / 重新启用
  if (parts[2] === "settings" && parts.length === 3 && (method === "GET" || method === "PATCH")) {
    if (limit) fail(403, "应用令牌不能调用这个接口");
    if (method === "PATCH") {
      const icon = z.union([
        z.object({ kind: z.literal("glyph"), glyph: z.string().max(40), color: z.string().max(10) }).strict(),
        z.object({ kind: z.literal("emoji"), emoji: z.string().max(16), color: z.string().max(10) }).strict(),
        z.object({ kind: z.literal("image"), data: z.string().max(80_000) }).strict(),
      ]);
      const b = parse(
        z
          .object({
            baseUpdatedAt: z.number().int().min(0).optional(),
            name: z.string().max(500).optional(),
            description: z.string().max(2000).optional(),
            icon: icon.nullable().optional(),
            access: z.object({ mode: z.enum(["private", "workspace", "people"]), userIds: z.array(z.string().min(1).max(100)).max(200).optional(), notifyMembers: z.boolean().optional() }).strict().optional(),
          })
          .strict(),
        await h.json(req, 120_000),
      );
      await updateAppSettings(ctx, ref, b);
    }
    h.send(res, await appSettingsOf(ctx, (await appDetail(ctx, ref, requestLocale(req))) as unknown as AppDetail));
    return true;
  }
  if ((parts[2] === "disable" || parts[2] === "enable") && parts.length === 3 && method === "POST") {
    if (limit) fail(403, "应用令牌不能调用这个接口");
    await (parts[2] === "disable" ? disableAppSettings : enableAppSettings)(ctx, ref);
    h.send(res, await appSettingsOf(ctx, (await appDetail(ctx, ref, requestLocale(req))) as unknown as AppDetail));
    return true;
  }
  // 应用代码在用、却没得到的权限（走查周报助手）：授予已申请的，或由能编辑的人补上申请并授予自己
  if (parts[2] === "permissions" && parts.length === 3 && method === "POST") {
    if (limit) fail(403, "应用令牌不能调用这个接口");
    const b = parse(z.object({ scope: z.string().min(1).max(100) }).strict(), await h.json(req, 1000));
    await declareScope(ctx, ref, b.scope);
    h.send(res, await appDetail(ctx, ref, requestLocale(req)));
    return true;
  }
  // 应用的分享走统一的资产分享（PUT /assets/:id/sharing，docs/superpowers/specs/2026-10-07-asset-governance-design.md §9.3）
  if (parts[2] === "install") {
    if (method === "POST") {
      // K-39：第一次安装时可以选不固定（不传时固定；固定的应用在「工作空间」菜单里）
      const b = parse(z.object({ agentBindings: z.record(z.string(), z.string().max(100)).optional(), pinned: z.boolean().optional() }).strict(), await h.json(req, 10000));
      const st = await install(ctx, ref, { agentBindings: b.agentBindings, ...(b.pinned !== undefined ? { pinned: b.pinned } : {}) });
      await audit(ctx, "app.install", ref, { scopes: st.grantedScopes });
      h.send(res, st);
      return true;
    }
    if (method === "PATCH") {
      const b = parse(
        z.object({ pinned: z.boolean().optional(), position: z.number().int().min(0).max(10000).optional(), revoke: z.array(z.string().max(100)).max(50).optional(), grant: z.array(z.string().max(100)).max(50).optional(), toolAgents: z.array(z.string().max(100)).max(100).optional() }).strict(),
        await h.json(req, 10000),
      );
      const st = await updateInstall(ctx, ref, b);
      // 使用者自己允许 / 撤回某项权限：记审计（撤回后应用再调用这项能力会被拒）
      if (b.grant?.length) await audit(ctx, "app.permission.grant", ref, { scopes: b.grant });
      if (b.revoke?.length) await audit(ctx, "app.permission.revoke", ref, { scopes: b.revoke });
      h.send(res, st);
      return true;
    }
    if (method === "DELETE") {
      await uninstall(ctx, ref);
      await audit(ctx, "app.uninstall", ref, {});
      h.send(res, { ok: true });
      return true;
    }
  }
  if (parts[2] === "invoke" && method === "POST") {
    // confirmed：Kumi 页面在使用者点了确认卡上的「允许执行」后才带（应用在另一个源的 iframe 里，经宿主转发时带不上它）
    const b = parse(z.object({ capability: z.string().min(1).max(100), args: z.unknown().optional(), confirmed: z.boolean().optional() }).strict(), await h.json(req, 16 * 1024 * 1024));
    const token = limit ? { scopes: limit.tokenScopes, readOnly: limit.readOnly } : undefined;
    const opts = { confirmed: b.confirmed === true, locale: requestLocale(req) };
    await sendInvoke(res, h, b.capability, (emit, signal) => invokeCapability(ctx, ref, b.capability, b.args, emit, signal, token, opts));
    return true;
  }
  return false;
}

/**
 * 能力调用的 HTTP 响应（发布后的应用与预览共用）：非流式能力回 JSON { value }；需要使用者确认时回 { confirm }（不是错误）；
 * 流式能力第一次有片段（或结束）时才切成 SSE，在那之前的错误（未安装、缺权限……）照常以 JSON 错误返回。
 */
async function sendInvoke(res: ServerResponse, h: Helpers, capability: string, run: (emit: (chunk: unknown) => void, signal?: AbortSignal) => Promise<unknown>): Promise<void> {
  if (!isStreamingCapability(capability)) {
    // 应用那边取消（kumi.invoke 的 signal、SDK 超时）或页面关了：连接断开，把取消传给能力（实时取数停下、不再白占平台调用）
    const ac = new AbortController();
    const onClose = () => {
      if (!res.writableFinished) ac.abort(new Error("应用取消了这次调用"));
    };
    res.on("close", onClose);
    try {
      h.send(res, { value: await run(() => {}, ac.signal) });
    } catch (e) {
      if (ac.signal.aborted && !isConfirmationRequired(e)) return; // 连接已经断了，没有人收结果
      // 需要使用者确认：不是错误，返回 { confirm }（与界面 tools/call 的 status: "confirm" 同一流程），宿主弹确认卡后带 confirmed 再发
      if (!isConfirmationRequired(e)) throw e;
      h.send(res, { confirm: e.details.confirm });
    }
    return;
  }
  const ac = new AbortController();
  res.on("close", () => {
    if (!res.writableFinished) ac.abort();
  });
  const startSse = () => {
    if (res.headersSent) return;
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
    res.flushHeaders();
  };
  const write = (m: unknown) => {
    startSse();
    if (!res.writableEnded) res.write(`data: ${JSON.stringify(m)}\n\n`);
  };
  // 长时间没有片段（例如等用户审批）时定期发注释行，防止代理断开空闲连接
  const heartbeat = setInterval(() => {
    startSse();
    if (!res.writableEnded && !res.destroyed) res.write(": ping\n\n");
  }, sseHeartbeatMs());
  try {
    const value = await run((chunk) => write({ chunk }), ac.signal);
    write({ done: true, value });
    res.end();
  } catch (e) {
    if (!res.headersSent) {
      if (isConfirmationRequired(e)) return void h.send(res, { confirm: e.details.confirm });
      throw e;
    }
    const err = e as { status?: number; message?: string; code?: string };
    write({ error: { status: err.status ?? 500, message: err.message ?? String(e), ...(err.code ? { code: err.code } : {}) } });
    res.end();
  } finally {
    clearInterval(heartbeat);
  }
}
