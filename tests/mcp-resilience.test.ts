/**
 * B3：MCP 连接的韧性——断线重连一次（非幂等工具的调用不重发）、多个服务器并行连接并有整体截止时间、
 * 连接失败记进连接健康（连接页显示），会话里只在模型调用它的工具时才提醒（tests/mcp-notice-on-use.test.ts）。
 */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, eventsOfRun } from "./helpers/db.ts";

await setupTestDb("mcp-resilience");
after(async () => {
  await teardownTestDb();
});
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";

const { id, now, addResource } = await import("../server/store");
const { connectMcp } = await import("../server/mcp");
const { compileAllTools } = await import("../server/engine/tools");
const { eventsFlushed } = await import("../server/runtime");
import type { AgentConfig } from "../shared/types";
import type { ToolContext } from "../server/engine/tools";

const { ctx, workspaceId } = await seedWorkspace({ workspaceId: "ws_mcp_res" });

// 极简 JSON-RPC over HTTP 的 MCP 服务器（与 tests/engine-tools.test.ts 的 fixture 同一写法）。
// dropNextCall：下一次 tools/call 直接掐断连接（请求已到达服务端、但客户端拿不到响应）。
let dropNextCall = 0;
let inits = 0;
const calls: string[] = [];
let fixture: Server;
let base = "";
let hanging: Server;
let hangingBase = "";
before(async () => {
  fixture = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    const b = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    if (b.id == null) {
      res.writeHead(202);
      res.end();
      return;
    }
    let result: any = {};
    if (b.method === "initialize") inits++;
    if (b.method === "initialize")
      result = { protocolVersion: b.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "f", version: "1" } };
    else if (b.method === "tools/list")
      result = {
        tools: [
          { name: "write_thing", inputSchema: { type: "object", properties: {} } },
          { name: "read_thing", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
        ],
      };
    else if (b.method === "tools/call") {
      calls.push(b.params.name);
      if (dropNextCall > 0) {
        dropNextCall--;
        req.socket.destroy();
        return;
      }
      result = { content: [{ type: "text", text: "ok:" + b.params.name }] };
    }
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ jsonrpc: "2.0", id: b.id, result }));
  });
  await new Promise<void>((r) => fixture.listen(0, "127.0.0.1", r));
  base = "http://127.0.0.1:" + (fixture.address() as any).port;
  // 永远不回 initialize 的服务器：模拟挂住的 MCP
  hanging = createServer(() => {});
  await new Promise<void>((r) => hanging.listen(0, "127.0.0.1", r));
  hangingBase = "http://127.0.0.1:" + (hanging.address() as any).port;
});
after(async () => {
  fixture.closeAllConnections();
  hanging.closeAllConnections();
  await new Promise<void>((r) => fixture.close(() => r()));
  await new Promise<void>((r) => hanging.close(() => r()));
});

async function makeMcp(url: string, enabledTools: string[]) {
  return addResource(ctx, "mcp", "MCP " + id("m"), {
    url,
    transport: "streamable-http",
    auth: "none",
    headers: {},
    tools: [],
    enabledTools,
    approval: false,
    status: "unverified",
  });
}

test("连接被关闭后，下一次调用先自动重连再发", async () => {
  const mcp = await makeMcp(base + "/mcp", ["write_thing"]);
  const c = await connectMcp(ctx, mcp.id);
  try {
    await c.client.close(); // 模拟传输断开（onclose）
    const r = await c.callTool({ name: "write_thing", arguments: {} }, { timeout: 5000 });
    assert.equal((r.content[0] as any).text, "ok:write_thing");
  } finally {
    await c.close();
  }
});

test("非幂等工具调用中途断线：不重发（服务端只收到一次），下一次调用重连成功", async () => {
  const mcp = await makeMcp(base + "/mcp", ["write_thing"]);
  const c = await connectMcp(ctx, mcp.id);
  try {
    calls.length = 0;
    dropNextCall = 1;
    await assert.rejects(c.callTool({ name: "write_thing", arguments: {} }, { timeout: 5000 }));
    assert.deepEqual(calls, ["write_thing"], "请求可能已到达服务端，不能重发");
    const r = await c.callTool({ name: "write_thing", arguments: {} }, { timeout: 5000 });
    assert.equal((r.content[0] as any).text, "ok:write_thing");
  } finally {
    await c.close();
  }
});

test("幂等（readOnly）工具调用中途断线：重连后重发一次并成功", async () => {
  const mcp = await makeMcp(base + "/mcp", ["read_thing"]);
  const c = await connectMcp(ctx, mcp.id);
  try {
    calls.length = 0;
    dropNextCall = 1;
    const r = await c.callTool({ name: "read_thing", arguments: {} }, { timeout: 5000 }, { idempotent: true });
    assert.equal((r.content[0] as any).text, "ok:read_thing");
    assert.deepEqual(calls, ["read_thing", "read_thing"]);
  } finally {
    await c.close();
  }
});

test("断开后并行的多个调用只重连一次（单飞），而且都成功——不会互相关掉对方刚建好的连接（终审 M15）", async () => {
  const mcp = await makeMcp(base + "/mcp", ["write_thing"]);
  const c = await connectMcp(ctx, mcp.id);
  try {
    await c.client.close();
    const before = inits;
    const rs = await Promise.all([1, 2, 3].map(() => c.callTool({ name: "write_thing", arguments: {} }, { timeout: 5000 })));
    for (const r of rs) assert.equal((r.content[0] as any).text, "ok:write_thing");
    assert.equal(inits - before, 1, "只重连一次");
  } finally {
    await c.close();
  }
});

async function makeTc(mcpServers: any[]): Promise<ToolContext> {
  const cfg: Partial<AgentConfig> = {
    prompt: "",
    providerId: "demo",
    skillIds: [],
    toolIds: [],
    mcpIds: mcpServers.map((m) => m.id),
    subAgentIds: [],
    memoryEnabled: false,
    memoryWrite: false,
  };
  const agent = await addResource(ctx, "agent", "A " + id("a"), cfg as AgentConfig);
  const sessionId = "s_" + id("s");
  const runId = "r_" + id("r");
  await insertRow("sessions", { id: sessionId, workspaceId, agentId: agent.id, name: "s", createdAt: now(), updatedAt: now() });
  await insertRow("runs", { id: runId, workspaceId, sessionId, status: "running", mode: "live", snapshot: "{}", createdAt: now() });
  return {
    ctx,
    agentId: agent.id,
    runId,
    sessionId,
    skills: [],
    activated: new Map(),
    labels: new Map(),
    approvalPolicy: new Map(),
    depth: 0,
    chain: [agent.id],
    mcpServers,
    mcpConnections: [],
  };
}

test("多个 MCP 并行连接、整体截止时间内返回；挂住 / 连不上的服务器只记连接健康、不在会话里提醒", async () => {
  process.env.MCP_CONNECT_DEADLINE_MS = "800";
  try {
    const good = await makeMcp(base + "/mcp", ["write_thing"]);
    const stuck = await makeMcp(hangingBase + "/mcp", ["x"]);
    const refused = await makeMcp("http://127.0.0.1:1/mcp", ["x"]);
    const tc = await makeTc([stuck, refused, good]);
    const started = Date.now();
    const origWarn = console.warn;
    console.warn = () => {};
    let tools;
    try {
      tools = await compileAllTools(tc);
    } finally {
      console.warn = origWarn;
    }
    const spent = Date.now() - started;
    assert.ok(spent < 5000, `应在截止时间附近返回，实际 ${spent}ms`);
    assert.ok(tools.some((t) => t.name.startsWith("mcp_" + good.id.slice(-8))), "能连上的服务器的工具照常可用");
    await eventsFlushed(tc.runId);
    // 「提醒只在需要时」：连不上的服务一个工具都编译不出来，模型这次不会调用它——会话里不提醒，只记连接健康（连接页显示）
    const notices = (await eventsOfRun(tc.runId)).filter((e: any) => e.type === "run_notice");
    assert.deepEqual(notices, []);
    const { flushMcpHealth, mcpHealthOf } = await import("../server/mcp-health.ts");
    await flushMcpHealth();
    const health = await mcpHealthOf(workspaceId, [stuck.id, refused.id, good.id]);
    assert.ok(health[stuck.id] && health[refused.id], JSON.stringify(health));
    assert.equal(health[good.id], undefined);
    for (const c of tc.mcpConnections || []) await c.close();
  } finally {
    delete process.env.MCP_CONNECT_DEADLINE_MS;
  }
});
