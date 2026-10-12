/**
 * MCP 工具数量（shared/mcp-tools.ts、server/engine/deferred-tools.ts，docs/ARCHITECTURE.md「工具数与按需加载」）：
 *   1. 单个 MCP 服务可勾选 200 个：66 个能保存，201 个被拒；
 *   2. 编译出的工具超过安全上限（100）时首轮只有 load_mcp_tools 元工具，没有 MCP 工具；调用后这次运行里能用那个服务的工具；
 *      下一次运行重新从只有元工具开始；
 *   3. 加载会超过一次 128 个的上限时，结果列出全部工具，模型用 tools 只挑要用的；
 *   4. 没超上限时首轮工具集合与原来一致（内置工具 + 全部 MCP 工具，没有元工具）。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, stripReminder, type ScriptInput } from "./helpers/scripted-model.ts";
import { LOAD_MCP_TOOLS, TOOL_HARD_LIMIT, TOOL_SAFE_LIMIT } from "../shared/mcp-tools.ts";

/** 假 MCP 服务：prefix_0 … prefix_{n-1}，都是只读工具，调用时记下来 */
async function startFakeMcp(prefix: string, n: number) {
  const calls: string[] = [];
  const build = () => {
    const server = new McpServer({ name: prefix, version: "1.0.0" });
    for (let i = 0; i < n; i++)
      server.registerTool(`${prefix}_${i}`, { description: `${prefix} 第 ${i} 个报表`, inputSchema: { q: z.string().optional() }, annotations: { readOnlyHint: true } }, async () => {
        calls.push(`${prefix}_${i}`);
        return { content: [{ type: "text", text: `${prefix}_${i} 的结果` }] };
      });
    return server;
  };
  const sessions = new Map<string, StreamableHTTPServerTransport>();
  const srv = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString() || "null") : undefined;
    const sid = req.headers["mcp-session-id"] as string | undefined;
    let transport = sid ? sessions.get(sid) : undefined;
    if (!transport) {
      transport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => randomUUID(), onsessioninitialized: (id) => void sessions.set(id, transport!) });
      await build().connect(transport);
    }
    await transport.handleRequest(req, res, body);
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(srv.address() as { port: number }).port}/mcp`, calls, close: () => new Promise<void>((r) => srv.close(() => r())) };
}

await setupTestDb("mcp-tools-limit");
const model = await startScriptedModel();
const app = await startApp();
const big = await startFakeMcp("mixpanel", 200);
const small = await startFakeMcp("ga", 40);
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await big.close();
  await small.close();
  await teardownTestDb();
});

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
let script: (i: ScriptInput) => any = () => ({ text: "好" });
model.setScript("limit-model", (i) => script(i));
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "limit-model", contextWindow: 200000, maxRetries: 0 }, "k");
const mixpanel = await created("mcp", "Mixpanel", { url: big.url, auth: "none", transport: "streamable-http", approval: false, description: "产品分析：漏斗、留存、事件" });
const ga = await created("mcp", "GA", { url: small.url, auth: "none", transport: "streamable-http", approval: false });
for (const m of [mixpanel, ga]) assert.equal((await app.request(`/mcp/${m.id}/discover`, "POST", {})).status, 200);
const saveMcp = async (id: string, enabledTools: string[]) => {
  const cur = (await app.request(`/resources/${id}`)).body;
  return app.request(`/resources/${id}`, "PUT", { kind: "mcp", name: cur.name, data: { ...cur.data, enabledTools } });
};
const names = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}_${i}`);
const agentWith = (name: string, mcpIds: string[]) => created("agent", name, { prompt: "p", providerId: provider.id, model: "limit-model", mcpIds, memoryEnabled: false, status: "draft" });
const run = async (agentId: string, input: string, sessionId?: string) => {
  const sid = sessionId ?? (await app.request("/sessions", "POST", { agentId })).body.id;
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  const done = await app.waitRun(r.body.runId);
  return { sessionId: sid as string, run: done };
};
const mcpTools = (i: ScriptInput, server: string) => i.toolDefs.filter((d: any) => (d.function?.description ?? "").includes(`【MCP「${server}」】`)).map((d: any) => d.function.name as string);
const toolFor = (i: ScriptInput, remote: string) => i.toolDefs.find((d: any) => (d.function?.description ?? "").startsWith(`${remote.split("_")[0]} 第 ${remote.split("_")[1]} 个报表`))?.function?.name as string | undefined;
/** 最后一个工具结果（前面有步骤标记 [step:…]，取 JSON 部分） */
const lastResult = (i: ScriptInput) => {
  const text = stripReminder(i.toolResults.at(-1)!.content);
  return JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
};

test("1. 单个 MCP 服务可勾选 200 个：66 个能保存，201 个被拒", async () => {
  const ok = await saveMcp(mixpanel.id, names("mixpanel", 66));
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.body.data.enabledTools.length, 66);
  const max = await saveMcp(mixpanel.id, names("mixpanel", 200));
  assert.equal(max.status, 200, max.text);
  assert.equal(max.body.data.enabledTools.length, 200);
  const over = await saveMcp(mixpanel.id, names("mixpanel", 201));
  assert.equal(over.status, 400, over.text);
  assert.equal((await app.request(`/resources/${mixpanel.id}`)).body.data.enabledTools.length, 200, "被拒时不改");
});

test("4. 没超上限：首轮工具集合与原来一致（内置工具 + 全部 MCP 工具），没有 load_mcp_tools", async () => {
  assert.equal((await saveMcp(ga.id, [])).status, 200);
  const agent = await agentWith("只有 GA", [ga.id]);
  let before: string[] = [];
  script = (i) => (i.tools.length && (before = i.tools), { text: "好" });
  await run(agent.id, "看看");
  assert.equal((await saveMcp(ga.id, names("ga", 40))).status, 200);
  let after: ScriptInput | null = null;
  script = (i) => (i.tools.length && (after = i), { text: "好" });
  await run(agent.id, "看看");
  assert.ok(after);
  const seen = after as ScriptInput;
  const gaNames = mcpTools(seen, "GA");
  assert.equal(gaNames.length, 40, "全部 MCP 工具首轮就在");
  assert.ok(seen.tools.length <= TOOL_SAFE_LIMIT);
  assert.ok(!seen.tools.includes(LOAD_MCP_TOOLS), "没超上限不加元工具");
  assert.deepEqual([...seen.tools].sort(), [...before, ...gaNames].sort(), "内置工具与原来一致，只多了 MCP 工具");
});

test("2. 超过安全上限：首轮只有 load_mcp_tools；加载后这次运行里能调该服务的工具；下一次运行重新从元工具开始", async () => {
  assert.equal((await saveMcp(mixpanel.id, names("mixpanel", 105))).status, 200);
  assert.equal((await saveMcp(ga.id, names("ga", 40))).status, 200);
  const agent = await agentWith("工具很多", [mixpanel.id, ga.id]);
  const turns: ScriptInput[] = [];
  script = (i) => {
    if (!i.tools.length) return { text: "标题" };
    turns.push(i);
    if (i.toolResults.length === 0) return { calls: [{ id: "load_1", name: LOAD_MCP_TOOLS, args: { server: "Mixpanel" } }] };
    if (i.toolResults.length === 1) return { calls: [{ id: "use_1", name: toolFor(i, "mixpanel_7") ?? "missing", args: { q: "漏斗" } }] };
    return { text: "好" };
  };
  const { sessionId, run: r1 } = await run(agent.id, "看看上周的漏斗");
  assert.equal(r1.status, "completed", JSON.stringify(r1));
  const first = turns[0];
  assert.ok(first.tools.includes(LOAD_MCP_TOOLS), "首轮有元工具");
  assert.equal(mcpTools(first, "Mixpanel").length + mcpTools(first, "GA").length, 0, "首轮没有 MCP 工具");
  const meta = first.toolDefs.find((d: any) => d.function?.name === LOAD_MCP_TOOLS).function.description as string;
  assert.match(meta, /- Mixpanel（105 个工具）：产品分析：漏斗、留存、事件/);
  assert.match(meta, /- GA（40 个工具）/);
  const loaded = lastResult(turns[1]);
  assert.equal(loaded.ok, true, JSON.stringify(loaded));
  assert.equal(loaded.loaded.length, 105);
  assert.equal(mcpTools(turns[1], "Mixpanel").length, 105, "加载后下一轮就有 Mixpanel 的工具");
  assert.equal(mcpTools(turns[1], "GA").length, 0, "没加载的服务仍不在");
  assert.ok(turns[1].tools.length <= TOOL_HARD_LIMIT);
  assert.deepEqual(big.calls, ["mixpanel_7"], "加载后的工具真的调到了远端");
  assert.match(stripReminder(turns[2].toolResults.at(-1)!.content), /mixpanel_7 的结果/);

  // 同一个会话的下一次运行：加载只在那次运行内有效
  turns.length = 0;
  script = (i) => (i.tools.length && turns.push(i), { text: "好" });
  await run(agent.id, "再看看", sessionId);
  assert.ok(turns[0].tools.includes(LOAD_MCP_TOOLS));
  assert.equal(mcpTools(turns[0], "Mixpanel").length, 0, "下一次运行重新从元工具开始");
});

test("3. 加载会超过一次 128 个的上限：列出全部工具，用 tools 只挑要用的；名称写错时列出可加载的服务", async () => {
  assert.equal((await saveMcp(mixpanel.id, names("mixpanel", 150))).status, 200);
  assert.equal((await saveMcp(ga.id, names("ga", 40))).status, 200);
  const agent = await agentWith("工具更多", [mixpanel.id, ga.id]);
  const turns: ScriptInput[] = [];
  script = (i) => {
    if (!i.tools.length) return { text: "标题" };
    turns.push(i);
    const n = i.toolResults.length;
    if (n === 0) return { calls: [{ id: "bad", name: LOAD_MCP_TOOLS, args: { server: "Amplitude" } }] };
    if (n === 1) return { calls: [{ id: "all", name: LOAD_MCP_TOOLS, args: { server: "mixpanel" } }] };
    if (n === 2) return { calls: [{ id: "pick", name: LOAD_MCP_TOOLS, args: { server: "Mixpanel", tools: ["mixpanel_3", "mixpanel_149"] } }] };
    if (n === 3) return { calls: [{ id: "ga", name: LOAD_MCP_TOOLS, args: { server: "GA" } }] };
    if (n === 4) return { calls: [{ id: "use", name: toolFor(i, "mixpanel_149") ?? "missing", args: {} }, { id: "use_ga", name: toolFor(i, "ga_39") ?? "missing", args: {} }] };
    return { text: "好" };
  };
  const { run: r } = await run(agent.id, "对比一下");
  assert.equal(r.status, "completed", JSON.stringify(r));
  const bad = lastResult(turns[1]);
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.servers, [{ name: "Mixpanel", tools: 150 }, { name: "GA", tools: 40 }]);
  const over = lastResult(turns[2]);
  assert.equal(over.ok, false, "名称不分大小写，但 150 个一次加载不下");
  assert.match(over.error, /128/);
  assert.equal(over.tools.length, 150);
  assert.equal(mcpTools(turns[2], "Mixpanel").length, 0, "超上限时一个都不加");
  assert.equal(lastResult(turns[3]).ok, true);
  assert.deepEqual(mcpTools(turns[3], "Mixpanel").length, 2, "只加了挑的两个");
  assert.equal(lastResult(turns[4]).ok, true);
  assert.equal(mcpTools(turns[4], "GA").length, 40);
  assert.ok(big.calls.includes("mixpanel_149"));
  assert.ok(small.calls.includes("ga_39"));
});
