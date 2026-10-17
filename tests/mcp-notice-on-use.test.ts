/**
 * MCP 连不上时「提醒只在需要时」（server/mcp-health.ts、server/engine/mcp-notice.ts）：
 * 根因：主运行编译工具时在后台预连所有勾选的 MCP（不挡运行开始），预连失败时无条件发 run_notice——
 * 问和 MCP 无关的问题、模型根本没调用它，会话里也出现「MCP 服务「X」连接失败…请重新授权」，多条叠在一起。
 * 修法：
 *   - 预连失败只记连接健康（连接页卡片显示），不发提醒；
 *   - 模型真的调用了它的工具、因连不上没做成时才提醒一行（data.mcp 带 id / 名称 / 要不要重新授权）；同一运行同一服务一次；
 *   - 给模型的工具错误文字不变；
 *   - 连上了（运行里、连接测试、授权完成）清掉健康记录；GET /mcp/health 只给本空间的；删除连接时一起删。
 */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, eventsOfRun } from "./helpers/db.ts";

await setupTestDb("mcp-notice-on-use");
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
await import("../server/assets/hooks");
const { id, now, addResource, sha } = await import("../server/store");
const { compileAllTools } = await import("../server/engine/tools");
const { flushMcpHealth, mcpHealthOf, markMcpFailed, markMcpHealthy } = await import("../server/mcp-health.ts");
const { handleApi } = await import("../server/api.ts");
const { purgeAsset } = await import("../server/assets/repo.ts");
import type { AgentConfig } from "../shared/types";
import type { ToolContext } from "../server/engine/tools";

const { ctx, workspaceId } = await seedWorkspace({ workspaceId: "ws_mcpn", userId: "u_mcpn" });
const other = await seedWorkspace({ workspaceId: "ws_mcpn_b", userId: "u_mcpn_b" });

const TOOLS = [
  { name: "write_thing", inputSchema: { type: "object", properties: {} } },
  { name: "read_thing", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
];
let fixture: Server;
let denied: Server;
let base = "";
let deniedBase = "";
let api: Server;
let apiBase = "";
before(async () => {
  fixture = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    const b = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    if (b.id == null) {
      res.writeHead(202);
      return res.end();
    }
    let result: any = {};
    if (b.method === "initialize") result = { protocolVersion: b.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "f", version: "1" } };
    else if (b.method === "tools/list") result = { tools: TOOLS };
    else if (b.method === "tools/call") result = { content: [{ type: "text", text: "ok:" + b.params.name }] };
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ jsonrpc: "2.0", id: b.id, result }));
  });
  await new Promise<void>((r) => fixture.listen(0, "127.0.0.1", r));
  base = "http://127.0.0.1:" + (fixture.address() as any).port;
  // 凭据过期的服务：一律 401
  denied = createServer((_req, res) => {
    res.writeHead(401, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "invalid_token" }));
  });
  await new Promise<void>((r) => denied.listen(0, "127.0.0.1", r));
  deniedBase = "http://127.0.0.1:" + (denied.address() as any).port;
  api = createServer((req, res) => void handleApi(req, res));
  await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
  apiBase = "http://127.0.0.1:" + (api.address() as any).port;
  await insertRow("auth_sessions", { token: sha("tok_mcpn"), userId: "u_mcpn", expiresAt: Date.now() + 3600_000 });
  await insertRow("auth_sessions", { token: sha("tok_mcpn_b"), userId: "u_mcpn_b", expiresAt: Date.now() + 3600_000 });
});
after(async () => {
  for (const s of [fixture, denied, api]) {
    s.closeAllConnections();
    await new Promise<void>((r) => s.close(() => r()));
  }
  await teardownTestDb();
});

const get = async (path: string, tok: string, ws: string) => {
  const r = await fetch(apiBase + "/api" + path, { headers: { cookie: "kumi_session=" + tok, "x-workspace-id": ws, origin: apiBase } });
  return { status: r.status, body: await r.json().catch(() => null) };
};

async function makeMcp(url: string, o: { auth?: "none" | "bearer"; c?: typeof ctx } = {}) {
  return addResource(o.c ?? ctx, "mcp", "MCP " + id("m"), {
    url,
    transport: "streamable-http",
    auth: o.auth ?? "none",
    headers: {},
    tools: TOOLS,
    enabledTools: ["write_thing", "read_thing"],
    approval: false,
    status: "connected",
  });
}
const agentCfg = (o: Partial<AgentConfig>): AgentConfig =>
  ({
    description: "", prompt: "p", color: "blue", providerId: "demo", model: "", skillIds: [], toolIds: [], mcpIds: [], integrationIds: [],
    memoryEnabled: false, memoryWrite: false, artifactEnabled: false, sandboxTools: false, maxTurns: 4, maxTokens: 1024, timeoutSeconds: 60,
    approvalTimeoutSeconds: 30, autoApprove: [], subAgentIds: [], reasoningLevel: "off", temperature: 0.3, starters: [], promptTemplates: [], status: "ready",
    ...o,
  }) as AgentConfig;

async function makeTc(mcpServers: any[]): Promise<ToolContext> {
  const agent = await addResource(ctx, "agent", "A " + id("a"), agentCfg({ mcpIds: mcpServers.map((m) => m.id) }));
  const sessionId = "s_" + id("s");
  const runId = "r_" + id("r");
  await insertRow("sessions", { id: sessionId, workspaceId, agentId: agent.id, name: "s", createdAt: now(), updatedAt: now() });
  await insertRow("runs", { id: runId, workspaceId, sessionId, status: "running", mode: "live", snapshot: "{}", createdAt: now() });
  return { ctx, agentId: agent.id, runId, sessionId, skills: [], activated: new Map(), labels: new Map(), approvalPolicy: new Map(), depth: 0, chain: [agent.id], mcpServers, mcpConnections: [] };
}
const mcpTool = (tools: { name: string; label?: string }[], mcp: { id: string }, which = "write_thing") =>
  tools.find((t) => t.name.startsWith("mcp_" + mcp.id.slice(-8)) && t.label?.endsWith(which))!;
const call = (tool: any, tc: ToolContext) => tool.execute("call_" + id("c"), {}, undefined, tc, undefined, { abortSignal: new AbortController().signal });
const quiet = async <T>(fn: () => Promise<T>): Promise<T> => {
  const w = console.warn;
  console.warn = () => {};
  try {
    return await fn();
  } finally {
    console.warn = w;
  }
};
const noticesOf = async (runId: string) => (await eventsOfRun(runId, "run_notice")).map((e: any) => (typeof e.data === "string" ? JSON.parse(e.data) : e.data));
const closeAll = async (tc: ToolContext) => {
  for (const c of tc.mcpConnections || []) await c.close();
};
/** 后台预连有结果（失败会记健康）：等健康记录写好 */
const settle = async (mcpId: string) => {
  for (let i = 0; i < 100; i++) {
    await flushMcpHealth();
    if ((await mcpHealthOf(workspaceId, [mcpId]))[mcpId]) return;
    await new Promise((r) => setTimeout(r, 20));
  }
};

test("与问题无关（模型没调用）：后台预连失败不在会话里提醒，只记连接健康", async () => {
  const mcp = await makeMcp("http://127.0.0.1:1/mcp");
  const tc = await makeTc([mcp]);
  await quiet(() => compileAllTools(tc));
  await quiet(() => settle(mcp.id));
  assert.deepEqual(await noticesOf(tc.runId), [], "没调用它的工具，不提醒");
  const h = (await mcpHealthOf(workspaceId, [mcp.id]))[mcp.id];
  assert.ok(h, "预连失败记了连接健康");
  assert.equal(h.problem, "unreachable");
  assert.ok(h.failedAt > 0);
  await closeAll(tc);
});

test("模型调用了它的工具、因连不上没做成：一行提醒，带服务 id 与按钮依据；给模型的错误文字不变；同一服务只提醒一次", async () => {
  const mcp = await makeMcp("http://127.0.0.1:1/mcp");
  const tc = await makeTc([mcp]);
  const tools = await quiet(() => compileAllTools(tc));
  const write = mcpTool(tools, mcp, "write_thing");
  const read = mcpTool(tools, mcp, "read_thing");
  // 给模型的错误：与原来同一句式
  await assert.rejects(quiet(() => call(write, tc)), (e: Error) => new RegExp(`^MCP 服务「${mcp.name}」连接失败：连不上这个服务，请检查地址或稍后重试。原始信息：`).test(e.message));
  await assert.rejects(quiet(() => call(write, tc)));
  await assert.rejects(quiet(() => call(read, tc)));
  const notices = await noticesOf(tc.runId);
  assert.equal(notices.length, 1, JSON.stringify(notices));
  assert.deepEqual(notices[0].mcp, { id: mcp.id, name: mcp.name, reauth: false, reason: "连不上这个服务，请检查地址或稍后重试" });
  assert.match(notices[0].text, new RegExp(`MCP 服务「${mcp.name}」连接失败，本次运行无法使用它的工具：`));
  await closeAll(tc);
});

test("凭据无效（401）：原因是「凭据无效或已过期」，健康记成 auth；非 OAuth 连接不给「重新授权」", async () => {
  const mcp = await makeMcp(deniedBase + "/mcp", { auth: "bearer" });
  const tc = await makeTc([mcp]);
  const tools = await quiet(() => compileAllTools(tc));
  await assert.rejects(quiet(() => call(mcpTool(tools, mcp), tc)));
  const [n] = await noticesOf(tc.runId);
  assert.equal(n.mcp.reauth, false);
  assert.equal(n.mcp.reason, "凭据无效或已过期，请重新授权");
  await flushMcpHealth();
  assert.equal((await mcpHealthOf(workspaceId, [mcp.id]))[mcp.id]?.problem, "auth");
  await closeAll(tc);
});

test("OAuth 连接凭据过期：提醒里 reauth = true（前端给「重新授权「X」」）", async () => {
  const { noticeMcpUnavailable } = await import("../server/engine/mcp-notice.ts");
  const tc = await makeTc([]);
  const srv = { id: "mcp_" + id("x"), name: "Ptengine", oauth: true };
  assert.equal(noticeMcpUnavailable(ctx, tc.runId, srv, "这个 MCP 连接需要重新授权：请在连接列表里点「授权」后再试"), true);
  assert.equal(noticeMcpUnavailable(ctx, tc.runId, srv, "这个 MCP 连接需要重新授权：请在连接列表里点「授权」后再试"), false, "同一运行同一服务只一次");
  // 超时之类：重新授权没用，给「去检查连接」
  const slow = { id: "mcp_" + id("y"), name: "Slow", oauth: true };
  noticeMcpUnavailable(ctx, tc.runId, slow, "Request timed out");
  const ns = await noticesOf(tc.runId);
  assert.equal(ns.length, 2);
  assert.equal(ns[0].mcp.reauth, true);
  assert.equal(ns[0].mcp.reason, "凭据无效或已过期，请重新授权");
  assert.equal(ns[1].mcp.reauth, false);
  // 没有运行号（只编译不跑）：不发
  assert.equal(noticeMcpUnavailable(ctx, "", srv, "x"), false);
});

test("多个服务都连不上、都被调用：各发一次（前端合成一行，见 tests/mcp-notice-ui.test.ts）", async () => {
  const a = await makeMcp("http://127.0.0.1:1/mcp");
  const b = await makeMcp(deniedBase + "/mcp", { auth: "bearer" });
  const tc = await makeTc([a, b]);
  const tools = await quiet(() => compileAllTools(tc));
  await assert.rejects(quiet(() => call(mcpTool(tools, a), tc)));
  await assert.rejects(quiet(() => call(mcpTool(tools, b), tc)));
  await assert.rejects(quiet(() => call(mcpTool(tools, a, "read_thing"), tc)));
  const ns = await noticesOf(tc.runId);
  assert.deepEqual(ns.map((n) => n.mcp.id), [a.id, b.id]);
  await closeAll(tc);
});

test("连上了就清掉健康记录（运行里连上、连接测试通过、授权完成都走 markMcpHealthy）", async () => {
  const mcp = await makeMcp(base + "/mcp");
  markMcpFailed(workspaceId, mcp.id, "HTTP 401 Unauthorized", Date.now() - 120_000);
  await flushMcpHealth();
  assert.equal((await mcpHealthOf(workspaceId, [mcp.id]))[mcp.id]?.problem, "auth");
  const tc = await makeTc([mcp]);
  const tools = await compileAllTools(tc);
  const r = await call(mcpTool(tools, mcp), tc);
  assert.match(JSON.stringify(r), /ok:write_thing/);
  await flushMcpHealth();
  assert.equal((await mcpHealthOf(workspaceId, [mcp.id]))[mcp.id], undefined, "连上后记录清掉");
  assert.deepEqual(await noticesOf(tc.runId), []);
  await closeAll(tc);
});

test("GET /mcp/health：只给本空间的；连接测试通过后清掉；跨租户看不到", async () => {
  const mine = await makeMcp(base + "/mcp");
  const broken = await makeMcp("http://127.0.0.1:1/mcp");
  const theirs = await makeMcp("http://127.0.0.1:1/mcp", { c: other.ctx });
  markMcpFailed(workspaceId, mine.id, "HTTP 401 Unauthorized");
  markMcpFailed(workspaceId, broken.id, "connect ECONNREFUSED 127.0.0.1:1");
  markMcpFailed(other.workspaceId, theirs.id, "connect ECONNREFUSED 127.0.0.1:1");
  const a = await get("/mcp/health", "tok_mcpn", workspaceId);
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.equal(a.body[mine.id].problem, "auth");
  assert.equal(a.body[mine.id].reason, "凭据无效或已过期，请重新授权");
  assert.equal(a.body[broken.id].problem, "unreachable");
  assert.equal(a.body[theirs.id], undefined, "别的空间的记录不给");
  const b = await get("/mcp/health", "tok_mcpn_b", other.workspaceId);
  assert.deepEqual(Object.keys(b.body), [theirs.id]);
  // 用 B 的身份带 A 的工作空间：不是成员，拒绝
  const cross = await get("/mcp/health", "tok_mcpn_b", workspaceId);
  assert.ok(cross.status >= 400, JSON.stringify(cross));
  // 连接测试通过：清掉
  const r = await fetch(apiBase + `/api/mcp/${mine.id}/discover`, { method: "POST", headers: { cookie: "kumi_session=tok_mcpn", "x-workspace-id": workspaceId, origin: apiBase, "content-type": "application/json" }, body: "{}" });
  assert.equal(r.status, 200, await r.text());
  const after1 = await get("/mcp/health", "tok_mcpn", workspaceId);
  assert.equal(after1.body[mine.id], undefined);
  assert.ok(after1.body[broken.id]);
});

test("删除 MCP 连接：健康记录一起删", async () => {
  const mcp = await makeMcp("http://127.0.0.1:1/mcp");
  markMcpFailed(workspaceId, mcp.id, "connect ECONNREFUSED");
  await flushMcpHealth();
  await purgeAsset(ctx, mcp.id);
  assert.equal((await mcpHealthOf(workspaceId, [mcp.id]))[mcp.id], undefined);
  markMcpHealthy(workspaceId, mcp.id);
});
