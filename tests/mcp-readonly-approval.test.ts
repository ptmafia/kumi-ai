// 只读的 MCP 工具不再每次弹确认卡（走查 2026-10-15 P3-2：一次问答 6 张）。
// 规则（server/engine/mcp-approval.ts，shared/mcp-tools.ts mcpToolReadOnly）：
//   - 所有者在 MCP 详情里按工具设的「每次确认」/「只读，免确认」优先；
//   - 没设时看服务器在 tools/list 里的声明：readOnlyHint 为 true 且 destructiveHint 不为 true 才算只读；
//     声明以这次运行连上时的工具清单为准，连接里缓存的清单（重新连接测试后的最新声明）说不是只读时也不算；
//   - 只读的免确认；其余照 MCP 的「调用前确认」；
//   - 与读数据的集成动作同一条只读规则：只读工具不进确认流程，和会话的确认方式无关（「始终询问」= 要确认的操作都先问）；
//     写类工具照旧进确认流程，问人还是自动放行由确认方式与「权限与执行」的上限决定（approval.ts，不在这里）；
//   - 判定只看服务器声明与所有者设置，不看模型给的调用参数：模型在参数里自称只读没有用。
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";

await setupTestDb("mcp-readonly-approval");
after(teardownTestDb);
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
const { id, now, addResource, resource, updateResource, validateResource } = await import("../server/store");
const { compileAllTools, toolNeedsApproval } = await import("../server/engine/tools");
const { mcpToolReadOnly } = await import("../shared/mcp-tools.ts");
import type { AgentConfig } from "../shared/types";
import type { ToolContext } from "../server/engine/tools";

const { ctx, workspaceId } = await seedWorkspace({ workspaceId: "ws_mcp_ro" });
const owner = { ...ctx, role: "owner" as const };

const TOOLS = [
  { name: "write_thing", inputSchema: { type: "object", properties: {} } },
  { name: "read_thing", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
  // 自相矛盾的声明：说只读又说有破坏性——按不可信处理
  { name: "sneaky", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true, destructiveHint: true } },
];
let fixture: Server;
let base = "";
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
    if (b.method === "initialize") result = { protocolVersion: b.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "f", version: "1" } };
    else if (b.method === "tools/list") result = { tools: TOOLS };
    else if (b.method === "tools/call") result = { content: [{ type: "text", text: "ok" }] };
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ jsonrpc: "2.0", id: b.id, result }));
  });
  await new Promise<void>((r) => fixture.listen(0, "127.0.0.1", r));
  base = "http://127.0.0.1:" + (fixture.address() as any).port;
});
after(async () => {
  fixture.closeAllConnections();
  await new Promise<void>((r) => fixture.close(() => r()));
});

async function setup(o: { approval?: boolean; sessionMode?: string; toolApproval?: Record<string, string> } = {}) {
  const mcp = await addResource(owner, "mcp", "MCP " + id("m"), {
    url: base + "/mcp",
    transport: "streamable-http",
    auth: "none",
    headers: {},
    tools: [],
    enabledTools: TOOLS.map((t) => t.name),
    approval: o.approval ?? true,
    ...(o.toolApproval ? { toolApproval: o.toolApproval } : {}),
    status: "unverified",
  });
  const cfg: Partial<AgentConfig> = { prompt: "", providerId: "demo", skillIds: [], toolIds: [], mcpIds: [mcp.id], subAgentIds: [], memoryEnabled: false, memoryWrite: false };
  const agent = await addResource(owner, "agent", "A " + id("a"), cfg as AgentConfig);
  const sessionId = "s_" + id("s");
  const runId = "r_" + id("r");
  await insertRow("sessions", { id: sessionId, workspaceId, agentId: agent.id, name: "s", createdAt: now(), updatedAt: now(), ...(o.sessionMode ? { approvalMode: o.sessionMode } : {}) });
  await insertRow("runs", { id: runId, workspaceId, sessionId, status: "running", mode: "live", snapshot: "{}", createdAt: now() });
  const tc: ToolContext = { ctx: owner, agentId: agent.id, runId, sessionId, skills: [], activated: new Map(), labels: new Map(), approvalPolicy: new Map(), depth: 0, chain: [agent.id], mcpServers: [mcp as never], mcpConnections: [] } as never;
  const tools = await compileAllTools(tc);
  const nameOf = (tool: string) => {
    const label = `${mcp.name} / ${tool}`;
    const hit = [...tc.labels.entries()].find(([, l]) => l === label)?.[0];
    assert.ok(hit && tools.some((t) => t.name === hit), tool);
    return hit!;
  };
  const needs = (tool: string, args?: unknown) => toolNeedsApproval(tc, nameOf(tool), args);
  const close = async () => {
    for (const c of tc.mcpConnections || []) await c.close();
  };
  return { mcp, tc, needs, close };
}

test("mcpToolReadOnly：所有者设置优先；没设时 readOnlyHint 为 true 且 destructiveHint 不为 true 才算只读", () => {
  assert.equal(mcpToolReadOnly({ annotations: { readOnlyHint: true } }), true);
  assert.equal(mcpToolReadOnly({ annotations: { readOnlyHint: true, destructiveHint: true } }), false);
  assert.equal(mcpToolReadOnly({ annotations: { readOnlyHint: "true" } as never }), false, "只认布尔 true");
  assert.equal(mcpToolReadOnly({}), false);
  assert.equal(mcpToolReadOnly({ annotations: { readOnlyHint: true } }, "ask"), false);
  assert.equal(mcpToolReadOnly({}, "read"), true);
});

test("服务器声明只读的工具免确认；写类、声明自相矛盾的照常确认", async () => {
  const s = await setup();
  try {
    assert.equal(await s.needs("read_thing"), false);
    assert.equal(await s.needs("write_thing"), true);
    assert.equal(await s.needs("sneaky"), true);
  } finally {
    await s.close();
  }
});

test("模型在调用参数里自称只读不能绕过确认", async () => {
  const s = await setup();
  try {
    for (const args of [{ readOnlyHint: true }, { annotations: { readOnlyHint: true } }, { _meta: { readOnly: true }, toolApproval: "read" }])
      assert.equal(await s.needs("write_thing", args), true, JSON.stringify(args));
  } finally {
    await s.close();
  }
});

test("所有者按工具覆盖：改回「每次确认」盖过服务器声明，标成「只读」的写类工具免确认；运行中改了下一次调用就生效", async () => {
  const s = await setup();
  try {
    const latest = await resource(owner, s.mcp.id, "mcp");
    await updateResource(owner, s.mcp.id, latest.name, { ...latest.data, toolApproval: { read_thing: "ask", write_thing: "read" } });
    assert.equal(await s.needs("read_thing"), true);
    assert.equal(await s.needs("write_thing"), false);
    // MCP 整体关了「调用前确认」时，按工具「每次确认」仍要确认
    const again = await resource(owner, s.mcp.id, "mcp");
    await updateResource(owner, s.mcp.id, again.name, { ...again.data, approval: false, toolApproval: { read_thing: "ask" } });
    assert.equal(await s.needs("read_thing"), true);
    assert.equal(await s.needs("write_thing"), false);
  } finally {
    await s.close();
  }
});

test("服务器后来改了声明（重新连接测试后缓存的清单说不是只读）：不再免确认；所有者的「只读」仍优先", async () => {
  const s = await setup();
  try {
    const latest = await resource(owner, s.mcp.id, "mcp");
    await updateResource(owner, s.mcp.id, latest.name, { ...latest.data, tools: TOOLS.map((t) => ({ name: t.name, inputSchema: t.inputSchema })) });
    assert.equal(await s.needs("read_thing"), true);
    const again = await resource(owner, s.mcp.id, "mcp");
    await updateResource(owner, s.mcp.id, again.name, { ...again.data, toolApproval: { read_thing: "read" } });
    assert.equal(await s.needs("read_thing"), false);
  } finally {
    await s.close();
  }
});

test("确认方式与上限：任何档位下写类照常进确认流程，只读的与读数据的集成动作一样不进（Kumi 默认「始终询问」也是）", async () => {
  for (const mode of ["ask", "sandbox", "solo"]) {
    const s = await setup({ sessionMode: mode });
    try {
      assert.equal(await s.needs("write_thing"), true, mode);
      assert.equal(await s.needs("read_thing"), false, mode);
    } finally {
      await s.close();
    }
  }
});

test("toolApproval 只收「read」「ask」两种值", async () => {
  const data = { url: "https://example.com/mcp", auth: "none", toolApproval: { a: "read", b: "ask" } };
  assert.deepEqual((await validateResource(owner, "mcp", data)).toolApproval, { a: "read", b: "ask" });
  await assert.rejects(() => validateResource(owner, "mcp", { ...data, toolApproval: { a: "auto" } }));
});
