import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { In, IsNull, Not, MoreThan } from "typeorm";
import { repo, isUniqueViolation } from "./db/data-source.ts";
import {
  Actions,
  Events,
  Idempotency,
  Memberships,
  Messages,
  Resources,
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
  requireOwner,
  authorize,
  ownSession,
  apiKeys,
  createApiKey,
  revokeApiKey,
  requireAgentScope,
  audit,
  auditEntries,
  resourceVersions,
  rollbackResource,
  ownRun,
  workspaces,
  encrypt,
  hashPassword,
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
  accountSchema,
} from "./auth";
import { createWorkspace, exampleSkill } from "./seed";
import {
  importSkill,
  skillFile,
  skillArchive,
  removeSkillFiles,
} from "./skills";
import {
  testProvider,
  openrouterModels,
  safeError,
} from "./runtime";
import {
  runWithHarness,
  decideStudioAction,
  cancelStudioRun,
  steerStudioRun,
  cancelQueuedStudioRun,
  runRequestSummary,
  type RunRequest,
} from "./studio/wiring";
import { openSessionStore, deleteSessionStorage } from "./studio/sessions";
import { closeSessionHarness } from "./studio/registry";
import { maybeGenerateTitle } from "./studio/session-title";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-agent-core";
import { connectMcp } from "./mcp";
import { auth as mcpAuth } from "@modelcontextprotocol/sdk/client/auth.js";
import { oauthProviderFor, takePendingAuth } from "./oauth";
import { validateUrl, safeHeaders, safeFetch } from "./network";
import { invalidateWorkspaceSecrets, workspaceRedactor } from "./redact";
import type { Kind } from "../shared/types";

const send = (res: ServerResponse, data: any, status = 200) => {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(data));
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
function streamRunEvents(
  ctx: Context,
  res: ServerResponse,
  runId: string,
  after = 0,
) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();
  let cursor = Math.max(0, after);
  let closed = false;
  const stop = () => {
    closed = true;
    clearInterval(timer);
    res.end();
  };
  // tick 异步化后，上一轮的查询可能还没回来下一轮定时器就到了：用 busy 防止
  // 两轮并发推进同一个 cursor（重复推送或乱序）。
  let busy = false;
  const tick = async () => {
    if (closed || busy) return;
    busy = true;
    try {
      // API-key contexts have no membership row; their access was already
      // settled when the key resolved, so only re-check cookie sessions.
      if (!ctx.apiKeyId) await authorize(ctx.userId, ctx.workspaceId);
      // 先读状态、再读事件（原先的顺序相反）：原先同步执行时两次读之间不可能插进
      // 写入；异步化后插得进来。先读到终态、再读事件，就保证终态之前落库的事件
      // （含 run_finished，见 wiring.ts 收尾段）都在这一批里，不会断流漏掉。
      const run = await repo(Runs).findOne({
        where: { id: runId },
        select: { id: true, status: true },
      });
      const events = await repo(Events).find({
        where: { runId, workspaceId: ctx.workspaceId, id: MoreThan(cursor) },
        select: { id: true, type: true, data: true, createdAt: true },
        order: { id: "ASC" },
        take: 300,
      });
      if (closed) return;
      // 限制 F：事件写入时已脱敏；读出时再过一遍（幂等），把改动之前落库的历史事件
      // 也遮住。
      const hide = await workspaceRedactor(ctx.workspaceId);
      if (closed) return;
      for (const e of events) {
        cursor = e.id;
        res.write(
          `id: ${e.id}\ndata: ${JSON.stringify({ id: e.id, type: e.type, data: hide(JSON.parse(e.data)), createdAt: e.createdAt })}\n\n`,
        );
      }
      const status = run?.status;
      if (
        !["running", "awaiting_approval"].includes(status as string) &&
        events.length < 300
      )
        stop();
    } catch {
      stop();
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(tick, 180);
  res.on("close", () => {
    closed = true;
    clearInterval(timer);
  });
  void tick();
}
/**
 * sessions 行对外的线上形状保持不变：archived / needsResume 在实体里是 boolean
 * （TypeORM 按 Boolean 列读回），改造前 `SELECT *` 读出的是 sqlite 的 0/1 整数，
 * shared/types.ts 的 Session.archived 也声明为 number。这里转回 0/1。
 */
function wireSession<T extends Partial<SessionRow>>(s: T) {
  return {
    ...s,
    ...(s.archived !== undefined ? { archived: s.archived ? 1 : 0 } : {}),
    ...(s.needsResume !== undefined ? { needsResume: s.needsResume ? 1 : 0 } : {}),
  };
}
async function createSession(ctx: Context, agentId: string, name: string) {
  const a = await resource(ctx, agentId, "agent"),
    sid = id("session");
  await repo(Sessions).insert({
    id: sid,
    workspaceId: ctx.workspaceId,
    agentId: a.id,
    name,
    archived: false,
    activeRun: null,
    createdAt: now(),
    updatedAt: now(),
    storagePath: null,
    activeBranch: null,
    lastPreview: null,
    needsResume: false,
  });
  return ownSession(ctx, sid);
}
/**
 * 发起一次运行。
 *
 * 这里 await 不会拖慢 HTTP 响应：`runWithHarness` 内部只 await 了"必须在 HTTP
 * 响应前确定"的同步校验与占位（鉴权、归档检查、API key 预检、并发上限、会话
 * 互斥事务），真正的模型对话在后台 `driveStudioRun()` 里跑（见
 * server/studio/wiring.ts 文件头的接口语义注释）。
 */
/** runs 列表接口返回的列（不含 snapshot），与改造前 SELECT 的列清单一致。 */
const RUN_SUMMARY_COLUMNS = {
  id: true, sessionId: true, status: true, mode: true, inputTokens: true,
  outputTokens: true, turns: true, toolCalls: true, error: true,
  createdAt: true, finishedAt: true,
} as const;
async function dispatchRun(
  ctx: Context,
  agentId: string,
  sessionId: string,
  input: string | RunRequest,
): Promise<string> {
  const { runId } = await runWithHarness(ctx, agentId, sessionId, input);
  return runId;
}
/** 与 server/studio/events.ts / server/studio/tools.ts 里同名的私有函数逐行一致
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

/** 按时间戳找出这条消息最可能归属的那次运行——JSONL 里的 Entry 不携带 runId（见
 * pi-agent-core 的 EntryBase 定义：{id,parentId,seq,timestamp,type,customType}，
 * 没有 runId 字段），只能用时间区间反推。前端从未读过 messages[].runId 字段（已
 * 核实 src/ 下没有任何 `.runId` 访问落在消息对象上），这里只是为了让返回形状
 * 与旧接口保持字段级一致，不是什么关键信息——查不到落在任何运行区间内时，退化为
 * "这条消息发生前最近一次开始的运行"，再查不到就返回空字符串。 */
function runIdForTimestamp(runs: any[], ts: number): string {
  const within = runs.find(
    (r) => ts >= r.createdAt && ts <= (r.finishedAt ?? Number.MAX_SAFE_INTEGER),
  );
  if (within) return within.id;
  const before = runs
    .filter((r) => r.createdAt <= ts)
    .sort((a, b) => b.createdAt - a.createdAt);
  return before[0]?.id ?? "";
}

/**
 * P0-1 修复：切到 STUDIO_RUNTIME=harness 后，一次运行产生的消息只落进会话 JSONL
 * （data/sessions/<workspaceId>/<sessionId>.jsonl，见 server/studio/sessions.ts 文件头
 * 注释），不再写 messages 表（这是刻意的——否则第 3 期的数据迁移会产生重复数据，见
 * server/studio/events.ts 的 entry_added 分支注释）。而这个 GET 接口此前无条件只读
 * messages 表，用户重开一个跑过 harness 的会话时历史显示为空。
 *
 * 只在 `s.storagePath` 非空（这个会话曾经被 openSessionStore 打开过，即至少跑过
 * 一次 harness 运行）时才去读 JSONL——纯粹只跑过旧运行时的会话不会有这一列，直接
 * 跳过，不触发 openSessionStore 的任何副作用（不会给一个从未碰过 harness 的会话
 * 意外创建 JSONL 文件）。
 *
 * 返回形状与 messages 表查出来的那些行完全一致：{id, role, content, data, runId,
 * createdAt}，data 是解析后的对象——前端因此不需要任何改动。
 */
async function jsonlMessages(
  ctx: Context,
  sessionId: string,
  runs: any[],
): Promise<any[]> {
  const session = await openSessionStore(ctx, sessionId);
  const entries = await session.findEntries(
    { type: "message", order: "asc" },
    BACKGROUND_CONTEXT as any,
  );
  return entries
    .filter((e: any) => e.type === "message")
    // role:"custom" 且 display:false 的消息只给模型看（例如崩溃收尾追加的中断说明，
    // server/studio/recovery.ts 的 appendRetryNotice），不出现在对话里。
    .filter((e: any) => !(e.message?.role === "custom" && e.message?.display === false))
    .map((e: any) => {
      // Task 17e 修复：e.timestamp 是这条 Entry 写入 JSONL 那一刻的时间戳（Core
      // 的 appendToBranch() 用不带参数的 idGenerator.next() 生成，见
      // pi-agent-core session.js），对正常运行时产生的消息而言两者几乎相同（消息
      // 构造和落盘在同一次调用里），但对 scripts/migrate-sessions.ts 迁移过来的
      // 历史消息而言，e.timestamp 全部约等于"迁移脚本执行的那一刻"，与消息真实
      // 发生的时间无关——会导致 createdAt 集体失真，也会让下面 runIdForTimestamp
      // 按错误的时间点去匹配 runs 表的区间，必然失配。消息真实发生的时间完整保留
      // 在 e.message.timestamp 里（AgentMessage 自身携带的时间戳），优先读它；
      // 只有极少数消息类型缺失这个字段时才回退到 e.timestamp，避免变成 undefined。
      const ts = e.message?.timestamp ?? e.timestamp;
      return {
        id: e.id,
        role: e.message.role,
        content: messageText(e.message),
        data: e.message,
        runId: runIdForTimestamp(runs, ts),
        createdAt: ts,
      };
    });
}

async function workspaceData(ctx: Context) {
  const w = (await repo(Workspaces).findOne({
    where: { id: ctx.workspaceId },
    select: { id: true, settings: true, secret: true },
  })) as any;
  return {
    ...JSON.parse(w.settings),
    hasSandboxKey: !!w.secret,
    allowPrivateIntegrations: process.env.ALLOW_PRIVATE_INTEGRATIONS === "true",
  };
}
export async function handleApi(req: IncomingMessage, res: ServerResponse) {
  try {
    const url = new URL(
        req.url || "/",
        `http://${req.headers.host || "localhost"}`,
      ),
      parts = url.pathname.slice(5).split("/").filter(Boolean);
    const method = req.method || "GET";
    const viaApiKey = !!bearerToken(req);
    // CSRF only applies to ambient cookie auth; a bearer token is never sent automatically.
    if (!viaApiKey && !["GET", "HEAD"].includes(method)) ensureOrigin(req);
    if (parts[0] === "auth") {
      if (method === "GET" && parts[1] === "status")
        return send(res, {
          setupRequired: !(await repo(Users).exists()),
          user: (await getUser(req)) || null,
          allowSignup: process.env.ALLOW_SIGNUP === "true",
        });
      if (
        method === "POST" &&
        ["setup", "login", "signup"].includes(parts[1])
      ) {
        limitLogin(req);
        const body = await json(req, 10000);
        const user =
          parts[1] === "login"
            ? (await signIn(body))
            : (await signUp(body, parts[1] === "setup"));
        if (!(await workspaces(user.id)).length)
          await createWorkspace(user.id, "Martech 工作空间");
        await setLogin(res, user.id);
        return send(res, { user });
      }
      if (method === "POST" && parts[1] === "logout") {
        await logout(req, res);
        return send(res, { ok: true });
      }
      fail(404, "接口不存在");
    }
    if (
      parts[0] === "mcp" &&
      parts[1] === "oauth" &&
      parts[2] === "callback" &&
      method === "GET"
    ) {
      const state = url.searchParams.get("state") || "";
      const code = url.searchParams.get("code") || "";
      const entry = await takePendingAuth(state);
      if (!entry) fail(400, "授权状态无效或已过期，请重新发起授权");
      if (!code) fail(400, "授权服务器未返回 code");
      const authCtx = await authorize(entry.userId, entry.workspaceId);
      const r = await resource(authCtx, entry.resourceId, "mcp");
      const provider = (await oauthProviderFor(
        authCtx,
        entry.resourceId,
        `http://${req.headers.host || "localhost"}`,
      ));
      await mcpAuth(provider, {
        serverUrl: r.data.url,
        authorizationCode: code,
        fetchFn: safeFetch as any,
      });
      await audit(authCtx, "mcp.authorize.complete", entry.resourceId);
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(
        '<!doctype html><meta charset=utf-8><title>授权完成</title><body style="font-family:system-ui;padding:3rem;text-align:center"><h1>授权完成</h1><p>可以关闭此窗口，回到 Pi Studio 继续操作。</p></body>',
      );
      return;
    }
    const user = viaApiKey ? { id: "", email: "", name: "" } : (await requireUser(req));
    if (parts[0] === "workspaces" && method === "POST" && parts.length === 1) {
      const body = parse(
        z.object({ name: z.string().trim().min(1).max(60) }),
        await json(req, 5000),
      );
      return send(res, (await createWorkspace(user.id, body.name)), 201);
    }
    const ctx = await requestContext(req);
    if (parts[0] === "bootstrap" && method === "GET") {
      const list = await workspaces(user.id);
      return send(res, {
        user,
        workspaces: list,
        workspace: list.find((w) => w.id === ctx.workspaceId),
        resources: (await resources(ctx)),
        sessions: (
          await repo(Sessions).find({
            where: { workspaceId: ctx.workspaceId },
            select: { id: true, agentId: true, name: true, archived: true,
              activeRun: true, createdAt: true, updatedAt: true },
            order: { updatedAt: "DESC" },
            take: 300,
          })
        ).map(wireSession),
        runs: await repo(Runs).find({
          where: { workspaceId: ctx.workspaceId },
          select: RUN_SUMMARY_COLUMNS,
          order: { createdAt: "DESC" },
          take: 100,
        }),
        settings: (await workspaceData(ctx)),
      });
    }
    if (parts[0] === "members") {
      requireOwner(ctx);
      if (method === "GET")
        return send(
          res,
          await repo(Memberships)
            .createQueryBuilder("m")
            .innerJoin("users", "u", "m.userId = u.id")
            .select(["u.id AS id", "u.name AS name", "u.email AS email", "m.role AS role"])
            .where("m.workspaceId = :ws", { ws: ctx.workspaceId })
            .getRawMany(),
        );
      if (method === "POST") {
        const body = parse(
          accountSchema.extend({ role: z.enum(["editor", "viewer"]) }),
          await json(req, 10000),
        );
        // scrypt 是同步 CPU 计算，事务体内只允许数据库调用，所以先算好
        const password = hashPassword(body.password);
        const uid = await transaction(async () => {
          // 1) 用户"存在则复用"：INSERT … 冲突时什么都不做（三方言分别生成
          //    ON CONFLICT DO NOTHING / INSERT IGNORE / INSERT OR IGNORE）。不能"INSERT
          //    捕获冲突后在同一事务里回查"：pg 上语句一失败整个事务进入 aborted，之后的
          //    查询都报 25P02，而给第二个工作空间加已存在用户是正常业务（F9）。
          await repo(Users)
            .createQueryBuilder()
            .insert()
            .values({ id: id("usr"), email: body.email, name: body.name, password, createdAt: now() })
            .orIgnore()
            .execute();
          // 2) 再 SELECT 取 id——无论刚插入的还是既有的
          const u = await repo(Users).findOneOrFail({ where: { email: body.email }, select: { id: true } });
          // 3) memberships 的唯一冲突放在最后一条语句，映射为 409；不再先查再插
          try {
            await repo(Memberships).insert({ workspaceId: ctx.workspaceId, userId: u.id, role: body.role });
          } catch (e) {
            if (isUniqueViolation(e)) fail(409, "此用户已经是成员");
            throw e;
          }
          return u.id;
        });
        await audit(ctx, "member.add", uid, { role: body.role });
        return send(res, { ok: true });
      }
      if (method === "DELETE") {
        const uid = parts[1];
        if (uid === user.id) fail(400, "不能移除自己");
        await repo(Memberships).delete({
          workspaceId: ctx.workspaceId,
          userId: uid,
          role: Not("owner"),
        });
        await audit(ctx, "member.remove", uid);
        return send(res, { ok: true });
      }
    }
    if (parts[0] === "settings" && method === "PATCH") {
      requireOwner(ctx);
      const body = parse(
        z.object({
          sandboxUrl: z.string().max(2048).default(""),
          sandboxKey: z.string().max(5000).optional(),
        }),
        await json(req, 10000),
      );
      if (body.sandboxUrl) await validateUrl(body.sandboxUrl);
      await repo(Workspaces).update(
        { id: ctx.workspaceId },
        { settings: JSON.stringify({ sandboxUrl: body.sandboxUrl }) },
      );
      if (body.sandboxKey !== undefined)
        await repo(Workspaces).update(
          { id: ctx.workspaceId },
          { secret: body.sandboxKey ? encrypt(body.sandboxKey) : null },
        );
      if (body.sandboxKey !== undefined) invalidateWorkspaceSecrets(ctx.workspaceId);
      await audit(ctx, "settings.update", ctx.workspaceId, {
        sandboxUrl: body.sandboxUrl,
        keyChanged: body.sandboxKey !== undefined,
      });
      return send(res, (await workspaceData(ctx)));
    }
    if (parts[0] === "resources" && parts[2] === "versions" && method === "GET")
      return send(res, (await resourceVersions(ctx, parts[1])));
    if (
      parts[0] === "resources" &&
      parts[2] === "rollback" &&
      method === "POST"
    ) {
      requireEdit(ctx);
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
      if (method === "GET" && parts.length === 1)
        return send(res, (await resources(ctx)));
      if (method === "GET" && parts[1])
        return send(res, (await resource(ctx, parts[1])));
      requireEdit(ctx);
      if (method === "POST" || method === "PUT") {
        const b = parse(
          z.object({
            kind: z.enum([
              "agent",
              "tool",
              "mcp",
              "memory",
              "provider",
              "artifact",
            ]),
            name: z.string().trim().min(1).max(80),
            data: z.any(),
            secret: z.string().max(12000).optional(),
          }),
          await json(req, 150000),
        );
        if (["mcp", "tool", "provider"].includes(b.kind)) requireOwner(ctx);
        const old =
          method === "PUT" ? (await resource(ctx, parts[1], b.kind as Kind)) : null;
        const data = await validateResource(ctx, b.kind as Kind, b.data);
        if (b.kind === "provider") await validateUrl(data.baseUrl);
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
          data.tools = old?.data.tools || [];
          data.status =
            old?.data.url === data.url
              ? old?.data.status || "unverified"
              : "unverified";
          const names = new Set(data.tools.map((x: any) => x.name));
          data.enabledTools = data.enabledTools.filter((x: string) =>
            names.has(x),
          );
        }
        // The OAuth envelope (tokens, client info, PKCE verifier) lives in the
        // same secret column as a bearer token. While a connection stays on
        // OAuth its secret is owned by the authorization flow, so an edit form
        // must never write it — clearing it would silently revoke the grant.
        // Switching auth mode does change ownership, so the secret is reset.
        let secret = b.secret;
        if (b.kind === "mcp") {
          const wasOauth = old?.data.auth === "oauth";
          const isOauth = data.auth === "oauth";
          if (isOauth && wasOauth) secret = undefined;
          else if (isOauth && !wasOauth) secret = "";
          else if (!isOauth && wasOauth && secret === undefined) secret = "";
        }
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
        return send(res, saved, method === "POST" ? 201 : 200);
      }
      if (method === "DELETE") {
        const r = await resource(ctx, parts[1]);
        if (["mcp", "tool", "provider"].includes(r.kind)) requireOwner(ctx);
        const refs = (await resources(ctx, "agent")).filter(
          (a) =>
            a.data.providerId === r.id ||
            [...a.data.skillIds, ...a.data.toolIds, ...a.data.mcpIds].includes(
              r.id,
            ),
        );
        if (refs.length)
          fail(409, `请先在 ${refs.map((a) => a.name).join("、")} 中解除绑定`);
        if (r.kind === "agent") {
          // "有活跃会话"检查与删除必须是同一个原子操作（Ruling AA / Minor 5）：原先先
          // existsBy 再开事务删除，中间插进一次起跑（wiring.ts 的 `UPDATE sessions SET
          // activeRun … WHERE activeRun IS NULL`），就会把正在运行的会话连同 Agent 一起删掉。
          // 改为事务里先只删空闲会话（DELETE 带 activeRun IS NULL 条件），再查还剩没剩
          // 活跃会话，剩了就 409 回滚。pg/mysql 下 DELETE 按最新提交版本判定条件、并对
          // 删掉的行加锁：起跑先提交的，它的会话不满足 IS NULL、不会被删，随后的查询
          // 看得见它；起跑后到的，UPDATE 等本事务提交后发现行已删除，affected=0 → 409。
          // sqlite 下整个事务持锁串行，两种顺序都成立。
          await transaction(async () => {
            await repo(Sessions).delete({ workspaceId: ctx.workspaceId, agentId: r.id, activeRun: IsNull() });
            if (await repo(Sessions).existsBy({ workspaceId: ctx.workspaceId, agentId: r.id }))
              fail(409, "请先停止这个 Agent 的运行");
            // json_extract 是 sqlite 专有，三方言语法完全不同。memory 资源在单个工作空间内
            // 数量级很小，改为查出后在 JS 里过滤，零方言依赖。
            const memories = await repo(Resources).find({
              where: { workspaceId: ctx.workspaceId, kind: "memory" },
              select: { id: true, data: true },
            });
            const doomed = memories
              .filter((m) => { try { return JSON.parse(m.data).agentId === r.id; } catch { return false; } })
              .map((m) => m.id);
            if (doomed.length) await repo(Resources).delete({ id: In(doomed) });
            await repo(Resources).delete({ id: r.id, workspaceId: ctx.workspaceId });
          });
        } else await repo(Resources).delete({ id: r.id, workspaceId: ctx.workspaceId });
        if (r.kind === "skill") removeSkillFiles(ctx, r.id);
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
      if (method === "GET" && parts[2] === "download") {
        const r = await resource(ctx, parts[1], "skill");
        res.writeHead(200, {
          "Content-Type": "application/zip",
          "Content-Disposition": `attachment; filename="${r.name}.zip"`,
        });
        return res.end((await skillArchive(ctx, r.id)));
      }
    }
    if (parts[0] === "mcp" && parts[2] === "discover" && method === "POST") {
      requireOwner(ctx);
      const r = await resource(ctx, parts[1], "mcp");
      try {
        const c = await connectMcp(ctx, r.id);
        const tools = c.tools.map((t) => ({
          name: t.name,
          description: t.description || "",
          inputSchema: t.inputSchema,
          annotations: t.annotations,
        }));
        await c.close();
        const kept = (r.data.enabledTools || []).filter((n: string) =>
          tools.some((t) => t.name === n),
        );
        const updated = (await updateResource(ctx, r.id, r.name, {
          ...r.data,
          tools,
          enabledTools: kept,
          status: "connected",
          lastChecked: now(),
        }));
        return send(res, updated);
      } catch (e) {
        await updateResource(ctx, r.id, r.name, {
          ...r.data,
          status: "error",
          lastChecked: now(),
        });
        throw e;
      }
    }
    if (
      parts[0] === "providers" &&
      parts[1] === "openrouter" &&
      parts[2] === "models" &&
      method === "GET"
    )
      return send(res, { models: await openrouterModels(ctx) });
    if (parts[0] === "providers" && parts[2] === "test" && method === "POST") {
      requireOwner(ctx);
      return send(res, await testProvider(ctx, parts[1]));
    }
    if (parts[0] === "sessions") {
      if (method === "POST" && parts.length === 1) {
        requireEdit(ctx);
        const b = parse(
          z.object({
            agentId: z.string(),
            name: z.string().max(120).optional(),
          }),
          await json(req, 5000),
        );
        return send(
          res,
          wireSession(await createSession(ctx, b.agentId, b.name || "新会话")),
          201,
        );
      }
      const s = await ownSession(ctx, parts[1]);
      if (method === "GET") {
        const runs = (await repo(Runs).find({
          where: { workspaceId: ctx.workspaceId, sessionId: s.id },
          select: RUN_SUMMARY_COLUMNS,
          order: { createdAt: "ASC" },
        })) as any[];
        // 查 messages 表这一步做成惰性函数：s.migratedAt 非空的分支根本不需要查它
        // （见下方注释），避免对已迁移会话做一次注定用不上的查询。
        // 原先按 sqlite 专有的 rowid 排序，换成 messages.seq（spec §5.2）；seq 只
        // 用来排序，不出现在返回里，保持原来的六个字段。
        const legacyMessages = async () =>
          (
            await repo(Messages).find({
              where: { workspaceId: ctx.workspaceId, sessionId: s.id },
              select: { seq: true, id: true, role: true, content: true, data: true,
                runId: true, createdAt: true },
              order: { seq: "ASC" },
            })
          ).map(({ seq: _seq, ...m }) => ({ ...m, data: JSON.parse(m.data) }));
        // s.storagePath 非空 <=> 这个会话至少被 harness 运行时打开过一次（见
        // server/studio/sessions.ts 的 upsertSessionRow）。切换期间同一个工作空间
        // 会同时存在下面四种情况，读法各不相同：
        //   1. 只在 messages 表里有数据的老会话（storagePath 为空）——只读
        //      messages 表，行为与改动前完全一致。
        //   2. 只在 JSONL 里有数据的新会话（storagePath 非空、messages 表本来就
        //      没有这个会话的行）——只读 JSONL。
        //   3. 两边都有数据、且是不同轮次的会话（同一个会话历经运行时切换：先在
        //      旧运行时跑一段，切到 harness 后继续跑）——合并后按 createdAt 排序
        //      即可正确还原时间顺序。这是这段合并逻辑最初要处理的场景。
        //   4. 两边都有数据、但是同一批数据的老会话——被
        //      scripts/migrate-sessions.ts 迁移过（storagePath 非空且 migratedAt
        //      非空）。迁移脚本按硬约束不能删除 messages 表的行，只是把它们原样
        //      复制进了 JSONL，所以这不是"两段不同的历史"，而是"同一段历史的两份
        //      拷贝"——情况 3 的合并排序逻辑套用在这里会让每条消息显示两遍（已
        //      实测：23 条变 46 条，见 task-16 系列报告）。更麻烦的是 Core 写
        //      JSONL 用的是写入时刻的时间戳、不是原始历史时间，复制的那份会整块
        //      堆在原始历史后面，连"交错重复"都看不出来，容易被误判成情况 3。
        //      migratedAt 就是用来把情况 4 从情况 3 里挑出来的标记：非空时只读
        //      JSONL 一边，不查 messages 表、不合并。
        const messages = s.migratedAt
          ? await jsonlMessages(ctx, s.id, runs)
          : s.storagePath
            ? [...(await legacyMessages()), ...(await jsonlMessages(ctx, s.id, runs))].sort(
                (a, b) => a.createdAt - b.createdAt,
              )
            : await legacyMessages();
        // 限制 F：展示层脱敏。JSONL（与 messages 表）里保留原文——那是模型下一轮要
        // 重读的记录；只有返回给浏览器的这一份遮掉密钥。只改 content/data，id 等字段不动。
        const hide = await workspaceRedactor(ctx.workspaceId);
        const shown = messages.map((m: any) => ({
          ...m,
          content: hide(m.content),
          data: hide(m.data),
        }));
        const result = { session: wireSession(s), messages: shown, runs };
        if (parts[2] === "export") {
          res.setHeader(
            "Content-Disposition",
            `attachment; filename="${s.id}.json"`,
          );
        }
        return send(res, result);
      }
      requireEdit(ctx);
      if (method === "PATCH") {
        const b = parse(
          z.object({
            name: z.string().trim().min(1).max(120).optional(),
            archived: z.boolean().optional(),
          }),
          await json(req, 5000),
        );
        if (b.archived && s.activeRun) fail(409, "请先停止运行再归档");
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
        // 归档的会话不会再运行，立刻释放它的 harness（空闲淘汰要等 10 分钟）。
        if (b.archived === true) await closeSessionHarness(ctx.workspaceId, s.id);
        return send(res, wireSession(await ownSession(ctx, s.id)));
      }
      if (method === "DELETE") {
        if (s.activeRun) fail(409, "请先停止当前运行");
        // 正文先删、会话行后删，顺序不能反：deleteSessionStorage 要从 sessions 行
        // 读 storagePath 拿权威路径。万一删文件失败就在这里抛出、行保留不动——
        // 宁可两样都留着让用户重试，也不要删了行、把正文变成谁也管不到的孤儿文件。
        //
        // 迁移前这里不需要任何代码：正文在 messages 表，靠
        // `sessionId REFERENCES sessions(id) ON DELETE CASCADE` 由 SQLite 连带删掉。
        // 改存 jsonl 之后级联失效，必须显式删。
        // 会话级 harness 先关（它持有这个会话的 JSONL 文件句柄与 MCP 连接），再删正文。
        await closeSessionHarness(ctx.workspaceId, s.id);
        await deleteSessionStorage(ctx, s.id);
        await repo(Sessions).delete({ id: s.id, workspaceId: ctx.workspaceId });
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
            })
            .refine((v) => [v.input, v.skill, v.template].filter((x) => x !== undefined).length >= 1, {
              message: "需要 input、skill 或 template 之一",
            })
            .refine((v) => !(v.skill && v.template) && !(v.input && v.template), {
              message: "input / skill / template 只能选一种（skill 可以带 input 作为补充要求）",
            }),
          await json(req, 100000),
        );
        const request: RunRequest = b.template
          ? { kind: "template", name: b.template, ...(b.args ? { args: b.args } : {}) }
          : b.skill
            ? { kind: "skill", name: b.skill, ...(b.input ? { additionalInstructions: b.input } : {}) }
            : { kind: "prompt", text: b.input! };
        const summary = runRequestSummary(request);
        let provisional: string | null = null;
        if (s.name === "新会话") {
          provisional = summary.slice(0, 32);
          await repo(Sessions).update(
            { id: s.id, workspaceId: ctx.workspaceId },
            { name: provisional },
          );
        }
        const runId = await dispatchRun(ctx, s.agentId, s.id, request);
        // spec §15.2：运行已成功发起后，异步生成标题；不 await，失败只记日志
        if (provisional) void maybeGenerateTitle(ctx, s.id, s.agentId, summary, provisional);
        return send(res, { runId }, 201);
      }
    }
    if (parts[0] === "runs") {
      const r = await ownRun(ctx, parts[1]);
      if (method === "POST" && parts[2] === "cancel")
        return send(res, (await cancelStudioRun(ctx, r.id)));
      if (method === "POST" && parts[2] === "steer") {
        const b = parse(
          z.object({
            input: z.string().trim().min(1).max(4000),
            mode: z.enum(["steer", "followUp", "nextRun"]).optional(),
          }),
          await json(req, 20000),
        );
        return send(
          res,
          await steerStudioRun(ctx, r.id, b.input, b.mode ?? "steer"),
        );
      }
      if (method === "DELETE" && parts[2] === "queue" && parts[3])
        return send(res, await cancelQueuedStudioRun(ctx, r.id, parts[3]));
      if (method === "GET" && parts[2] === "events")
        return streamRunEvents(
          ctx,
          res,
          r.id,
          Number(
            url.searchParams.get("after") || req.headers["last-event-id"] || 0,
          ) || 0,
        );
      if (method === "GET") {
        // 限制 F：actions.result 写入时已脱敏；actions.args 列保留原文（审批重试守卫
        // 要按原参数比对），这里读出时再遮一遍，两者一并脱敏（幂等）。
        const hide = await workspaceRedactor(ctx.workspaceId);
        return send(res, {
          ...r,
          snapshot: JSON.parse(r.snapshot),
          actions: (
            await repo(Actions).find({
              where: { runId: r.id, workspaceId: ctx.workspaceId },
              order: { createdAt: "ASC" },
            })
          ).map((a) => ({
            ...a,
            args: hide(JSON.parse(a.args)),
            result: a.result ? hide(JSON.parse(a.result)) : null,
          })),
        });
      }
    }
    if (parts[0] === "audit" && method === "GET")
      return send(
        res,
        await auditEntries(
          ctx,
          Math.min(Number(url.searchParams.get("limit")) || 100, 500),
          Number(url.searchParams.get("before")) || 0,
        ),
      );
    if (parts[0] === "mcp" && parts[2] === "authorize" && method === "POST") {
      requireOwner(ctx);
      const r = await resource(ctx, parts[1], "mcp");
      const origin = `http://${req.headers.host || "localhost"}`;
      const provider = await oauthProviderFor(ctx, r.id, origin);
      const outcome = await mcpAuth(provider, {
        serverUrl: r.data.url,
        fetchFn: safeFetch as any,
      });
      if (outcome === "AUTHORIZED")
        return send(res, { authorized: true, authorizationUrl: null });
      if (!provider.authorizationUrl) fail(502, "授权服务器未返回跳转地址");
      await audit(ctx, "mcp.authorize.start", r.id);
      return send(res, {
        authorized: false,
        authorizationUrl: provider.authorizationUrl.toString(),
      });
    }
    if (parts[0] === "api-keys") {
      if (method === "GET" && parts.length === 1)
        return send(res, (await apiKeys(ctx)));
      if (method === "POST" && parts.length === 1) {
        const b = parse(
          z.object({
            name: z.string().trim().min(1).max(80),
            role: z.enum(["editor", "viewer"]).optional(),
            agentIds: z.array(z.string()).max(50).default([]),
            expiresInDays: z.number().int().min(1).max(3650).optional(),
          }),
          await json(req, 5000),
        );
        const issued = (await createApiKey(
          ctx,
          b.name,
          b.role ?? "editor",
          b.agentIds ?? [],
          b.expiresInDays ? Date.now() + b.expiresInDays * 86400000 : null,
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
      requireEdit(ctx);
      requireAgentScope(ctx, parts[1]);
      const agent = await resource(ctx, parts[1], "agent");
      const b = parse(
        z.object({
          input: z.string().trim().min(1).max(20000),
          sessionId: z.string().optional(),
          sessionName: z.string().max(120).optional(),
        }),
        await json(req, 100000),
      );
      const idempotencyKey = String(req.headers["idempotency-key"] || "");
      // 幂等键来自外部请求头，长度不可控。超过 255 一律拒绝，不截断——截断会把两个
      // 不同的键折叠成同一个，使幂等保证失效（spec §4.2）。必须在 dispatchRun 之前：
      // 运行启动后才返回 400，客户端重试会再起一个重复运行。
      if (idempotencyKey.length > 255)
        fail(400, "Idempotency-Key 长度不能超过 255 个字符");
      if (idempotencyKey) {
        const seen = await repo(Idempotency).findOne({
          where: { key: idempotencyKey, workspaceId: ctx.workspaceId },
          select: { key: true, runId: true, sessionId: true },
        });
        if (seen)
          return send(res, {
            runId: seen.runId,
            sessionId: seen.sessionId,
            reused: true,
          });
      }
      const session = b.sessionId
        ? (await ownSession(ctx, b.sessionId))
        : (await createSession(ctx, agent.id, b.sessionName || "外部调用"));
      const startedRunId = await dispatchRun(
        ctx,
        agent.id,
        session.id,
        b.input,
      );
      if (idempotencyKey)
        await repo(Idempotency)
          .createQueryBuilder()
          .insert()
          .values({
            key: idempotencyKey,
            workspaceId: ctx.workspaceId,
            runId: startedRunId,
            sessionId: session.id,
            createdAt: Date.now(),
          })
          .orIgnore()
          .execute();
      if (url.searchParams.get("stream"))
        return streamRunEvents(ctx, res, startedRunId);
      return send(res, { runId: startedRunId, sessionId: session.id }, 201);
    }
    if (
      parts[0] === "agents" &&
      parts[2] === "auto-approve" &&
      method === "POST"
    ) {
      requireEdit(ctx);
      const b = parse(
        z.object({
          tool: z.string().min(1).max(80),
          enabled: z.boolean().default(true),
        }),
        await json(req, 5000),
      );
      const a = await resource(ctx, parts[1], "agent");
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
      const b = parse(
        z.object({
          approved: z.boolean(),
          reason: z.string().max(500).default(""),
        }),
        await json(req, 5000),
      );
      return send(
        res,
        await decideStudioAction(ctx, parts[1], b.approved, b.reason),
      );
    }
    fail(404, "接口不存在");
  } catch (e) {
    if (!res.headersSent)
      send(
        res,
        { error: safeError(e) },
        e instanceof ApiError ? e.status : 500,
      );
    else res.end();
  }
}
