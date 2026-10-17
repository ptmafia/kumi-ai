/**
 * 运行启动性能（docs/ARCHITECTURE.md「运行启动」）：第一条消息提交进会话之前不等远端 MCP。
 *   - 连接上缓存了工具清单的 MCP：按缓存编译工具，不先连；主运行在后台连，子 Agent 的第一次调用时才连；
 *   - 连不上：调用时作为工具错误返回，这时才在会话里提醒（同一服务一次）；
 *   - 缓存不全：照旧先连上再编译；
 *   - 启动打点（server/engine/run-startup.ts）：各阶段记开始时刻与耗时。
 * 性能断言用宽阈值：挂住的 MCP（不回 initialize）不能把运行开始拖到连接截止时间。
 */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, eventsOfRun, findRow } from "./helpers/db.ts";

await setupTestDb("run-startup");
after(async () => {
  await teardownTestDb();
});
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";

const { id, now, addResource } = await import("../server/store");
const { compileAllTools } = await import("../server/engine/tools");
const { eventsFlushed } = await import("../server/runtime");
const { runWithHarness, whenRunSettles } = await import("../server/engine/wiring");
const { withStartupTrace, startupStep, startupRunStarted, startupDone } = await import("../server/engine/run-startup");
import type { AgentConfig } from "../shared/types";
import type { ToolContext } from "../server/engine/tools";

const { ctx, workspaceId } = await seedWorkspace({ workspaceId: "ws_run_startup" });

const TOOLS = [
  { name: "write_thing", inputSchema: { type: "object", properties: {} } },
  { name: "read_thing", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
];
let inits = 0;
let hangingHits = 0;
let fixture: Server;
let hanging: Server;
let base = "";
let hangingBase = "";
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
    if (b.method === "initialize") {
      inits++;
      result = { protocolVersion: b.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "f", version: "1" } };
    } else if (b.method === "tools/list") result = { tools: TOOLS };
    else if (b.method === "tools/call") result = { content: [{ type: "text", text: "ok:" + b.params.name }] };
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ jsonrpc: "2.0", id: b.id, result }));
  });
  await new Promise<void>((r) => fixture.listen(0, "127.0.0.1", r));
  base = "http://127.0.0.1:" + (fixture.address() as any).port;
  // 永远不回的服务器：模拟挂住的远端 MCP
  hanging = createServer(() => void hangingHits++);
  await new Promise<void>((r) => hanging.listen(0, "127.0.0.1", r));
  hangingBase = "http://127.0.0.1:" + (hanging.address() as any).port;
});
after(async () => {
  fixture.closeAllConnections();
  hanging.closeAllConnections();
  await new Promise<void>((r) => fixture.close(() => r()));
  await new Promise<void>((r) => hanging.close(() => r()));
});

async function makeMcp(url: string, o: { cached?: boolean; enabled?: string[] } = {}) {
  return addResource(ctx, "mcp", "MCP " + id("m"), {
    url,
    transport: "streamable-http",
    auth: "none",
    headers: {},
    tools: o.cached === false ? [] : TOOLS,
    enabledTools: o.enabled ?? ["write_thing", "read_thing"],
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

async function makeTc(mcpServers: any[], o: { runId?: boolean } = {}): Promise<ToolContext> {
  const agent = await addResource(ctx, "agent", "A " + id("a"), agentCfg({ mcpIds: mcpServers.map((m) => m.id) }));
  const sessionId = "s_" + id("s");
  const runId = o.runId === false ? "" : "r_" + id("r");
  await insertRow("sessions", { id: sessionId, workspaceId, agentId: agent.id, name: "s", createdAt: now(), updatedAt: now() });
  if (runId) await insertRow("runs", { id: runId, workspaceId, sessionId, status: "running", mode: "live", snapshot: "{}", createdAt: now() });
  return { ctx, agentId: agent.id, runId, sessionId, skills: [], activated: new Map(), labels: new Map(), approvalPolicy: new Map(), depth: 0, chain: [agent.id], mcpServers, mcpConnections: [] };
}
const mcpTool = (tools: { name: string; label?: string }[], mcp: { id: string }) => tools.filter((t) => t.name.startsWith("mcp_" + mcp.id.slice(-8)));
const call = (tool: any, tc: ToolContext) => tool.execute("call_1", {}, undefined, tc, undefined, { abortSignal: new AbortController().signal });
const quiet = async <T>(fn: () => Promise<T>): Promise<T> => {
  const w = console.warn;
  console.warn = () => {};
  try {
    return await fn();
  } finally {
    console.warn = w;
  }
};

test("缓存了工具清单的 MCP：挂住的服务器也不挡编译，工具按缓存出来；主运行在后台开始连；close 不等挂住的连接", async () => {
  const mcp = await makeMcp(hangingBase + "/mcp");
  const tc = await makeTc([mcp]);
  const t0 = Date.now();
  const tools = await compileAllTools(tc);
  assert.ok(Date.now() - t0 < 2000, `编译不等连接，实际 ${Date.now() - t0}ms`);
  assert.equal(mcpTool(tools, mcp).length, 2, "两个勾选的工具都按缓存编译出来");
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(hangingHits > 0, "主运行编译时就在后台开始连接");
  const c0 = Date.now();
  for (const c of tc.mcpConnections || []) await c.close();
  assert.ok(Date.now() - c0 < 1000, "关闭不等挂住的连接");
});

test("子 Agent 的工具集（没有 runId）：编译时不连，第一次调用时才连上并返回结果", async () => {
  const mcp = await makeMcp(base + "/mcp");
  const tc = await makeTc([mcp], { runId: false });
  const before = inits;
  const tools = await compileAllTools(tc);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(inits, before, "编译时没有连接");
  const write = mcpTool(tools, mcp).find((t) => t.label?.endsWith("write_thing"))!;
  const r = await call(write, tc);
  assert.match(JSON.stringify(r), /ok:write_thing/);
  assert.equal(inits, before + 1, "第一次调用时连上一次");
  await call(write, tc);
  assert.equal(inits, before + 1, "之后复用同一个连接");
  for (const c of tc.mcpConnections || []) await c.close();
});

test("缓存的 MCP 连不上：调用时作为工具错误返回，并在会话里提醒", async () => {
  const mcp = await makeMcp("http://127.0.0.1:1/mcp");
  const tc = await makeTc([mcp]);
  const tools = await quiet(() => compileAllTools(tc));
  const write = mcpTool(tools, mcp).find((t) => t.label?.endsWith("write_thing"))!;
  await assert.rejects(quiet(() => call(write, tc)), /连接失败/);
  await eventsFlushed(tc.runId);
  const notices = (await eventsOfRun(tc.runId, "run_notice")).map((e: any) => String(e.data));
  assert.ok(notices.some((t) => t.includes(mcp.name)), JSON.stringify(notices));
  for (const c of tc.mcpConnections || []) await c.close();
});

test("缓存不全（勾选了缓存里没有的工具）：照旧先连上再编译", async () => {
  const mcp = await makeMcp(base + "/mcp", { cached: false, enabled: ["write_thing"] });
  const tc = await makeTc([mcp], { runId: false });
  const before = inits;
  const tools = await compileAllTools(tc);
  assert.equal(inits, before + 1, "编译前连上");
  assert.equal(mcpTool(tools, mcp).length, 1);
  for (const c of tc.mcpConnections || []) await c.close();
});

test("启动打点：各阶段记开始时刻与耗时，提交后收尾；不在打点链上时是空操作", async () => {
  const summary = await withStartupTrace(async () => {
    await startupStep("a", () => new Promise((r) => setTimeout(r, 20)));
    startupRunStarted("run_x");
    await Promise.all([startupStep("b", async () => 1), startupStep("c", async () => 2)]);
    return startupDone();
  });
  assert.ok(summary);
  assert.deepEqual(summary!.steps.map((s) => s.name), ["a", "b", "c"]);
  assert.ok(summary!.steps[0].ms >= 15);
  assert.ok(summary!.total >= summary!.fromRunStarted);
  assert.equal(await startupStep("outside", async () => 7), 7);
});

test("真实运行：主运行与子 Agent 的 MCP 都挂住时，第一条消息照样马上提交、运行正常结束（宽阈值）", async () => {
  process.env.MCP_CONNECT_DEADLINE_MS = "20000";
  try {
    const rootMcp = await makeMcp(hangingBase + "/mcp");
    const subMcp = await makeMcp(hangingBase + "/mcp2");
    const child = await addResource(ctx, "agent", "子 " + id("a"), agentCfg({ mcpIds: [subMcp.id] }));
    const parent = await addResource(ctx, "agent", "父 " + id("a"), agentCfg({ mcpIds: [rootMcp.id], subAgentIds: [child.id] }));
    const sessionId = "session_rs_" + id("s");
    await insertRow("sessions", { id: sessionId, workspaceId, agentId: parent.id, name: "s", createdAt: now(), updatedAt: now() });
    const t0 = Date.now();
    const r = await quiet(async () => {
      const r = await runWithHarness(ctx, parent.id, sessionId, "你好");
      await whenRunSettles(r.runId);
      return r;
    });
    const spent = Date.now() - t0;
    const row = await findRow("runs", { id: r.runId });
    assert.equal(row.status, "completed", JSON.stringify(row));
    // 修复前：根 MCP 与子 Agent 的 MCP 各等到截止时间（20 秒 × 2）才提交第一条消息
    assert.ok(spent < 8000, `运行不应等挂住的 MCP，实际 ${spent}ms`);
  } finally {
    delete process.env.MCP_CONNECT_DEADLINE_MS;
  }
});
