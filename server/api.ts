import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import {
  db,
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
  createRun,
  testProvider,
  openrouterModels,
  safeError,
  liveRuns,
} from "./runtime";
import {
  runWithHarness,
  decideStudioAction,
  cancelStudioRun,
  steerStudioRun,
} from "./studio/wiring";
import { openSessionStore, deleteSessionStorage } from "./studio/sessions";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-agent-core";
import { connectMcp } from "./mcp";
import { auth as mcpAuth } from "@modelcontextprotocol/sdk/client/auth.js";
import { oauthProviderFor, takePendingAuth } from "./oauth";
import { validateUrl, safeHeaders, safeFetch } from "./network";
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
  const tick = () => {
    if (closed) return;
    try {
      // API-key contexts have no membership row; their access was already
      // settled when the key resolved, so only re-check cookie sessions.
      if (!ctx.apiKeyId) authorize(ctx.userId, ctx.workspaceId);
      const events = db
        .prepare(
          "SELECT id,type,data,createdAt FROM events WHERE runId=? AND workspaceId=? AND id>? ORDER BY id LIMIT 300",
        )
        .all(runId, ctx.workspaceId, cursor) as any[];
      for (const e of events) {
        cursor = e.id;
        res.write(
          `id: ${e.id}\ndata: ${JSON.stringify({ id: e.id, type: e.type, data: JSON.parse(e.data), createdAt: e.createdAt })}\n\n`,
        );
      }
      const status = (
        db.prepare("SELECT status FROM runs WHERE id=?").get(runId) as any
      )?.status;
      if (
        !["running", "awaiting_approval"].includes(status) &&
        events.length < 300
      )
        stop();
    } catch {
      stop();
    }
  };
  const timer = setInterval(tick, 180);
  res.on("close", () => {
    closed = true;
    clearInterval(timer);
  });
  tick();
}
function createSession(ctx: Context, agentId: string, name: string) {
  const a = resource(ctx, agentId, "agent"),
    sid = id("session");
  db.prepare(
    "INSERT INTO sessions(id,workspaceId,agentId,name,createdAt,updatedAt) VALUES(?,?,?,?,?,?)",
  ).run(sid, ctx.workspaceId, a.id, name, now(), now());
  return ownSession(ctx, sid);
}
/**
 * 按 STUDIO_RUNTIME 环境变量分发到新旧运行时——默认（未设置或不等于 "harness"）
 * 仍是旧运行时 createRun，这是切到新运行时之前的最后一个可回滚状态（第 3 期
 * 计划 Task 15）。
 *
 * 归一化 createRun / runWithHarness 的签名差异：createRun 是同步函数，直接返回
 * runId；runWithHarness 是异步函数，返回 `Promise<{runId,status}>`，但它内部只
 * await 了"必须在 HTTP 响应前确定"的同步校验与占位，真正的模型对话在后台
 * driveStudioRun() 里跑，不会阻塞这次 await（见 server/studio/wiring.ts 文件头
 * 的接口语义注释）。这里 await 它得到的 runId 与 createRun 直接返回的 runId
 * 在"HTTP 响应仍然立即返回"这一点上是等价的。
 */
async function dispatchRun(
  ctx: Context,
  agentId: string,
  sessionId: string,
  input: string,
): Promise<string> {
  if (process.env.STUDIO_RUNTIME === "harness") {
    const { runId } = await runWithHarness(ctx, agentId, sessionId, input);
    return runId;
  }
  return createRun(ctx, sessionId, input);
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

function workspaceData(ctx: Context) {
  const w = db
    .prepare("SELECT settings,secret FROM workspaces WHERE id=?")
    .get(ctx.workspaceId) as any;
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
          setupRequired: !db.prepare("SELECT id FROM users LIMIT 1").get(),
          user: getUser(req) || null,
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
            ? signIn(body)
            : signUp(body, parts[1] === "setup");
        if (!workspaces(user.id).length)
          createWorkspace(user.id, "Martech 工作空间");
        setLogin(res, user.id);
        return send(res, { user });
      }
      if (method === "POST" && parts[1] === "logout") {
        logout(req, res);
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
      const entry = takePendingAuth(state);
      if (!entry) fail(400, "授权状态无效或已过期，请重新发起授权");
      if (!code) fail(400, "授权服务器未返回 code");
      const authCtx = authorize(entry.userId, entry.workspaceId);
      const r = resource(authCtx, entry.resourceId, "mcp");
      const provider = oauthProviderFor(
        authCtx,
        entry.resourceId,
        `http://${req.headers.host || "localhost"}`,
      );
      await mcpAuth(provider, {
        serverUrl: r.data.url,
        authorizationCode: code,
        fetchFn: safeFetch as any,
      });
      audit(authCtx, "mcp.authorize.complete", entry.resourceId);
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(
        '<!doctype html><meta charset=utf-8><title>授权完成</title><body style="font-family:system-ui;padding:3rem;text-align:center"><h1>授权完成</h1><p>可以关闭此窗口，回到 Pi Studio 继续操作。</p></body>',
      );
      return;
    }
    const user = viaApiKey ? { id: "", email: "", name: "" } : requireUser(req);
    if (parts[0] === "workspaces" && method === "POST" && parts.length === 1) {
      const body = parse(
        z.object({ name: z.string().trim().min(1).max(60) }),
        await json(req, 5000),
      );
      return send(res, createWorkspace(user.id, body.name), 201);
    }
    const ctx = requestContext(req);
    if (parts[0] === "bootstrap" && method === "GET") {
      const list = workspaces(user.id);
      return send(res, {
        user,
        workspaces: list,
        workspace: list.find((w) => w.id === ctx.workspaceId),
        resources: resources(ctx),
        sessions: db
          .prepare(
            "SELECT id,agentId,name,archived,activeRun,createdAt,updatedAt FROM sessions WHERE workspaceId=? ORDER BY updatedAt DESC LIMIT 300",
          )
          .all(ctx.workspaceId),
        runs: db
          .prepare(
            "SELECT id,sessionId,status,mode,inputTokens,outputTokens,turns,toolCalls,error,createdAt,finishedAt FROM runs WHERE workspaceId=? ORDER BY createdAt DESC LIMIT 100",
          )
          .all(ctx.workspaceId),
        settings: workspaceData(ctx),
      });
    }
    if (parts[0] === "members") {
      requireOwner(ctx);
      if (method === "GET")
        return send(
          res,
          db
            .prepare(
              "SELECT u.id,u.name,u.email,m.role FROM memberships m JOIN users u ON m.userId=u.id WHERE workspaceId=?",
            )
            .all(ctx.workspaceId),
        );
      if (method === "POST") {
        const body = parse(
          accountSchema.extend({ role: z.enum(["editor", "viewer"]) }),
          await json(req, 10000),
        );
        let uid = "";
        transaction(() => {
          const existing = db
            .prepare("SELECT id FROM users WHERE email=?")
            .get(body.email) as any;
          uid = existing?.id || id("usr");
          if (!existing)
            db.prepare("INSERT INTO users VALUES(?,?,?,?,?)").run(
              uid,
              body.email,
              body.name,
              hashPassword(body.password),
              now(),
            );
          if (
            db
              .prepare(
                "SELECT role FROM memberships WHERE workspaceId=? AND userId=?",
              )
              .get(ctx.workspaceId, uid)
          )
            fail(409, "此用户已经是成员");
          db.prepare("INSERT INTO memberships VALUES(?,?,?)").run(
            ctx.workspaceId,
            uid,
            body.role,
          );
        });
        audit(ctx, "member.add", uid, { role: body.role });
        return send(res, { ok: true });
      }
      if (method === "DELETE") {
        const uid = parts[1];
        if (uid === user.id) fail(400, "不能移除自己");
        db.prepare(
          "DELETE FROM memberships WHERE workspaceId=? AND userId=? AND role!=?",
        ).run(ctx.workspaceId, uid, "owner");
        audit(ctx, "member.remove", uid);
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
      db.prepare("UPDATE workspaces SET settings=? WHERE id=?").run(
        JSON.stringify({ sandboxUrl: body.sandboxUrl }),
        ctx.workspaceId,
      );
      if (body.sandboxKey !== undefined)
        db.prepare("UPDATE workspaces SET secret=? WHERE id=?").run(
          body.sandboxKey ? encrypt(body.sandboxKey) : null,
          ctx.workspaceId,
        );
      audit(ctx, "settings.update", ctx.workspaceId, {
        sandboxUrl: body.sandboxUrl,
        keyChanged: body.sandboxKey !== undefined,
      });
      return send(res, workspaceData(ctx));
    }
    if (parts[0] === "resources" && parts[2] === "versions" && method === "GET")
      return send(res, resourceVersions(ctx, parts[1]));
    if (
      parts[0] === "resources" &&
      parts[2] === "rollback" &&
      method === "POST"
    ) {
      requireEdit(ctx);
      const r = resource(ctx, parts[1]);
      if (["mcp", "tool", "provider"].includes(r.kind)) requireOwner(ctx);
      const b = parse(
        z.object({ version: z.number().int().min(1) }),
        await json(req, 5000),
      );
      const rolled = rollbackResource(ctx, parts[1], b.version);
      audit(ctx, "resource.rollback", parts[1], { version: b.version });
      return send(res, rolled);
    }
    if (parts[0] === "resources") {
      if (method === "GET" && parts.length === 1)
        return send(res, resources(ctx));
      if (method === "GET" && parts[1])
        return send(res, resource(ctx, parts[1]));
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
          method === "PUT" ? resource(ctx, parts[1], b.kind as Kind) : null;
        const data = validateResource(ctx, b.kind as Kind, b.data);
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
            ? addResource(ctx, b.kind as Kind, b.name, data, secret)
            : updateResource(ctx, parts[1], b.name, data, secret);
        audit(
          ctx,
          method === "POST" ? "resource.create" : "resource.update",
          saved.id,
          { kind: b.kind, name: b.name },
        );
        return send(res, saved, method === "POST" ? 201 : 200);
      }
      if (method === "DELETE") {
        const r = resource(ctx, parts[1]);
        if (["mcp", "tool", "provider"].includes(r.kind)) requireOwner(ctx);
        const refs = resources(ctx, "agent").filter(
          (a) =>
            a.data.providerId === r.id ||
            [...a.data.skillIds, ...a.data.toolIds, ...a.data.mcpIds].includes(
              r.id,
            ),
        );
        if (refs.length)
          fail(409, `请先在 ${refs.map((a) => a.name).join("、")} 中解除绑定`);
        if (r.kind === "agent") {
          const active = db
            .prepare(
              "SELECT id FROM sessions WHERE workspaceId=? AND agentId=? AND activeRun IS NOT NULL",
            )
            .get(ctx.workspaceId, r.id);
          if (active) fail(409, "请先停止这个 Agent 的运行");
          transaction(() => {
            db.prepare(
              "DELETE FROM sessions WHERE workspaceId=? AND agentId=?",
            ).run(ctx.workspaceId, r.id);
            db.prepare(
              "DELETE FROM resources WHERE workspaceId=? AND kind=? AND json_extract(data,?)=?",
            ).run(ctx.workspaceId, "memory", "$.agentId", r.id);
          });
        }
        db.prepare("DELETE FROM resources WHERE id=? AND workspaceId=?").run(
          r.id,
          ctx.workspaceId,
        );
        if (r.kind === "skill") removeSkillFiles(ctx, r.id);
        audit(ctx, "resource.delete", r.id, { kind: r.kind, name: r.name });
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
          importSkill(ctx, b.filename, Buffer.from(b.base64, "base64")),
          201,
        );
      }
      if (method === "GET" && parts[2] === "file") {
        const f = skillFile(
          ctx,
          parts[1],
          url.searchParams.get("path") || "SKILL.md",
        );
        res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Disposition": 'attachment; filename="skill-resource"',
          "X-Content-Type-Options": "nosniff",
        });
        return res.end(f.bytes);
      }
      if (method === "GET" && parts[2] === "content") {
        const f = skillFile(
          ctx,
          parts[1],
          url.searchParams.get("path") || "SKILL.md",
        );
        return send(res, {
          content: f.type.startsWith("image/")
            ? "[图片资源，请下载查看]"
            : f.bytes.toString("utf8"),
          type: f.type,
        });
      }
      if (method === "GET" && parts[2] === "download") {
        const r = resource(ctx, parts[1], "skill");
        res.writeHead(200, {
          "Content-Type": "application/zip",
          "Content-Disposition": `attachment; filename="${r.name}.zip"`,
        });
        return res.end(skillArchive(ctx, r.id));
      }
    }
    if (parts[0] === "mcp" && parts[2] === "discover" && method === "POST") {
      requireOwner(ctx);
      const r = resource(ctx, parts[1], "mcp");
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
        const updated = updateResource(ctx, r.id, r.name, {
          ...r.data,
          tools,
          enabledTools: kept,
          status: "connected",
          lastChecked: now(),
        });
        return send(res, updated);
      } catch (e) {
        updateResource(ctx, r.id, r.name, {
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
          createSession(ctx, b.agentId, b.name || "新会话"),
          201,
        );
      }
      const s = ownSession(ctx, parts[1]);
      if (method === "GET") {
        const runs = db
          .prepare(
            "SELECT id,sessionId,status,mode,inputTokens,outputTokens,turns,toolCalls,error,createdAt,finishedAt FROM runs WHERE workspaceId=? AND sessionId=? ORDER BY createdAt",
          )
          .all(ctx.workspaceId, s.id) as any[];
        // 查 messages 表这一步做成惰性函数：s.migratedAt 非空的分支根本不需要查它
        // （见下方注释），避免对已迁移会话做一次注定用不上的查询。
        const legacyMessages = () =>
          (
            db
              .prepare(
                "SELECT id,role,content,data,runId,createdAt FROM messages WHERE workspaceId=? AND sessionId=? ORDER BY rowid",
              )
              .all(ctx.workspaceId, s.id) as any[]
          ).map((m) => ({ ...m, data: JSON.parse(m.data) }));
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
            ? [...legacyMessages(), ...(await jsonlMessages(ctx, s.id, runs))].sort(
                (a, b) => a.createdAt - b.createdAt,
              )
            : legacyMessages();
        const result = { session: s, messages, runs };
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
        db.prepare(
          "UPDATE sessions SET name=?,archived=?,updatedAt=? WHERE id=? AND workspaceId=?",
        ).run(
          b.name ?? s.name,
          b.archived === undefined ? s.archived : b.archived ? 1 : 0,
          now(),
          s.id,
          ctx.workspaceId,
        );
        return send(res, ownSession(ctx, s.id));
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
        await deleteSessionStorage(ctx, s.id);
        db.prepare("DELETE FROM sessions WHERE id=? AND workspaceId=?").run(
          s.id,
          ctx.workspaceId,
        );
        return send(res, { ok: true });
      }
      if (method === "POST" && parts[2] === "runs") {
        const b = parse(
          z.object({ input: z.string().trim().min(1).max(30000) }),
          await json(req, 100000),
        );
        if (s.name === "新会话")
          db.prepare(
            "UPDATE sessions SET name=? WHERE id=? AND workspaceId=?",
          ).run(b.input.slice(0, 32), s.id, ctx.workspaceId);
        return send(
          res,
          { runId: await dispatchRun(ctx, s.agentId, s.id, b.input) },
          201,
        );
      }
    }
    if (parts[0] === "runs") {
      const r = ownRun(ctx, parts[1]);
      // cancel/steer 按 STUDIO_RUNTIME 分发新旧运行时——与 decideStudioAction
      // 同一个模式，见 cancelStudioRun/steerStudioRun（server/studio/wiring.ts）
      // 的注释：liveRuns.has(runId) 足以分辨这个运行属于哪一套运行时，旧运行时
      // 的行为通过原样转发保持完全不变。
      if (method === "POST" && parts[2] === "cancel")
        return send(res, cancelStudioRun(ctx, r.id));
      if (method === "POST" && parts[2] === "steer") {
        const b = parse(
          z.object({
            input: z.string().trim().min(1).max(4000),
            mode: z.enum(["steer", "followUp"]).optional(),
          }),
          await json(req, 20000),
        );
        return send(
          res,
          await steerStudioRun(ctx, r.id, b.input, b.mode ?? "steer"),
        );
      }
      if (method === "GET" && parts[2] === "events")
        return streamRunEvents(
          ctx,
          res,
          r.id,
          Number(
            url.searchParams.get("after") || req.headers["last-event-id"] || 0,
          ) || 0,
        );
      if (method === "GET")
        return send(res, {
          ...r,
          snapshot: JSON.parse(r.snapshot),
          actions: (
            db
              .prepare(
                "SELECT * FROM actions WHERE runId=? AND workspaceId=? ORDER BY createdAt",
              )
              .all(r.id, ctx.workspaceId) as any[]
          ).map((a) => ({
            ...a,
            args: JSON.parse(a.args),
            result: a.result ? JSON.parse(a.result) : null,
          })),
        });
    }
    if (parts[0] === "audit" && method === "GET")
      return send(
        res,
        auditEntries(
          ctx,
          Math.min(Number(url.searchParams.get("limit")) || 100, 500),
          Number(url.searchParams.get("before")) || 0,
        ),
      );
    if (parts[0] === "mcp" && parts[2] === "authorize" && method === "POST") {
      requireOwner(ctx);
      const r = resource(ctx, parts[1], "mcp");
      const origin = `http://${req.headers.host || "localhost"}`;
      const provider = oauthProviderFor(ctx, r.id, origin);
      const outcome = await mcpAuth(provider, {
        serverUrl: r.data.url,
        fetchFn: safeFetch as any,
      });
      if (outcome === "AUTHORIZED")
        return send(res, { authorized: true, authorizationUrl: null });
      if (!provider.authorizationUrl) fail(502, "授权服务器未返回跳转地址");
      audit(ctx, "mcp.authorize.start", r.id);
      return send(res, {
        authorized: false,
        authorizationUrl: provider.authorizationUrl.toString(),
      });
    }
    if (parts[0] === "api-keys") {
      if (method === "GET" && parts.length === 1)
        return send(res, apiKeys(ctx));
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
        const issued = createApiKey(
          ctx,
          b.name,
          b.role ?? "editor",
          b.agentIds ?? [],
          b.expiresInDays ? Date.now() + b.expiresInDays * 86400000 : null,
        );
        audit(ctx, "apikey.create", issued.record.id, {
          name: b.name,
          role: issued.record.role,
        });
        return send(res, issued, 201);
      }
      if (method === "DELETE" && parts.length === 2) {
        const revoked = revokeApiKey(ctx, parts[1]);
        audit(ctx, "apikey.revoke", parts[1]);
        return send(res, revoked);
      }
      fail(404, "接口不存在");
    }
    if (parts[0] === "agents" && parts[2] === "runs" && method === "POST") {
      requireEdit(ctx);
      requireAgentScope(ctx, parts[1]);
      const agent = resource(ctx, parts[1], "agent");
      const b = parse(
        z.object({
          input: z.string().trim().min(1).max(20000),
          sessionId: z.string().optional(),
          sessionName: z.string().max(120).optional(),
        }),
        await json(req, 100000),
      );
      const idempotencyKey = String(req.headers["idempotency-key"] || "");
      if (idempotencyKey) {
        const seen = db
          .prepare(
            "SELECT runId,sessionId FROM idempotency WHERE key=? AND workspaceId=?",
          )
          .get(idempotencyKey, ctx.workspaceId) as any;
        if (seen)
          return send(res, {
            runId: seen.runId,
            sessionId: seen.sessionId,
            reused: true,
          });
      }
      const session = b.sessionId
        ? ownSession(ctx, b.sessionId)
        : createSession(ctx, agent.id, b.sessionName || "外部调用");
      const startedRunId = await dispatchRun(
        ctx,
        agent.id,
        session.id,
        b.input,
      );
      if (idempotencyKey)
        db.prepare(
          "INSERT OR IGNORE INTO idempotency(key,workspaceId,runId,sessionId,createdAt) VALUES(?,?,?,?,?)",
        ).run(
          idempotencyKey,
          ctx.workspaceId,
          startedRunId,
          session.id,
          Date.now(),
        );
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
      const a = resource(ctx, parts[1], "agent");
      const current: string[] = a.data.autoApprove || [];
      const next = b.enabled
        ? [...new Set([...current, b.tool])].slice(0, 40)
        : current.filter((t) => t !== b.tool);
      return send(
        res,
        updateResource(ctx, a.id, a.name, { ...a.data, autoApprove: next }),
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
        decideStudioAction(ctx, parts[1], b.approved, b.reason),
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
