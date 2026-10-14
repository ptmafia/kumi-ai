/**
 * 主助手 Kumi 的集成动作与 MCP 工具按意图加载（单一主助手设计 §3.5；计划 S2-3；server/engine/deferred-tools.ts）。脚本化模型、Kumi 会话：
 *   - 10 个已就绪集成的工作空间：Kumi 首轮没有任何集成动作，只有 load_integration（描述里是集成目录：名称、说明、动作数），首轮工具数 ≤ 40；
 *   - load_integration(name) 之后下一轮就有这个集成的动作（别的集成仍不在），调用能成功执行到平台；名称写错时列出可加载的集成；
 *     actions 只挑几个动作；下一次运行留着上次加载的（这次仍可用的），目录照旧在；
 *   - 普通 Agent 不变：绑定的集成动作首轮全部在，没有 load_integration；
 *   - Kumi 的 MCP 工具一律按需加载：首轮只有 load_mcp_tools，加载后能用。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import http, { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, stripReminder, type ScriptInput } from "./helpers/scripted-model.ts";
import { LOAD_INTEGRATION, LOAD_MCP_TOOLS } from "../shared/mcp-tools.ts";

// ---- 假平台：记下每次请求，回显方法与路径 -------------------------------------------
const hits: { method: string; path: string; auth: string }[] = [];
const platform: Server = createServer((req, res) => {
  const u = new URL(req.url!, "http://x");
  hits.push({ method: req.method!, path: u.pathname, auth: String(req.headers.authorization ?? "") });
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ ok: true, method: req.method, path: u.pathname }));
});
await new Promise<void>((r) => platform.listen(0, "127.0.0.1", r));
const PLATFORM = "http://127.0.0.1:" + (platform.address() as { port: number }).port;

/** 假 MCP 服务：prefix_0 … prefix_{n-1}，只读 */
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

await setupTestDb("kumi-load-integration");
await import("../server/assets/hooks");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  platform.closeAllConnections();
  platform.close();
  await teardownTestDb();
});

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body as { id: string; name: string };
};
let script: (i: ScriptInput) => any = () => ({ text: "好" });
model.setScript("kumi-load", (i) => script(i));
const provider = await created("provider", "测试模型", { protocol: "openai", baseUrl: model.base, model: "kumi-load", contextWindow: 200000, maxRetries: 0 }, "k");

// 10 个已就绪的集成，每个 5 个动作（工作空间凭据已填）
const actions = [
  { name: "get_report", title: "读报表", description: "按日期读报表", method: "GET", path: "/report", input: { type: "object", properties: { date: { type: "string" } } }, effect: "read" },
  { name: "list_items", title: "列出条目", description: "列出条目", method: "GET", path: "/items", input: { type: "object", properties: {} }, effect: "read" },
  { name: "get_item", title: "读取条目", description: "按 id 读取", method: "GET", path: "/items/{id}", input: { type: "object", properties: { id: { type: "string" } }, required: ["id"] }, effect: "read" },
  { name: "count_items", title: "条目数", description: "统计条目数", method: "GET", path: "/items/count", input: { type: "object", properties: {} }, effect: "read" },
  { name: "create_item", title: "新建条目", description: "新建一个条目", method: "POST", path: "/items", input: { type: "object", properties: { title: { type: "string" } } }, effect: "write" },
];
const integrations: { id: string; name: string }[] = [];
for (let n = 1; n <= 10; n++)
  integrations.push(
    await created(
      "integration",
      `平台 ${n}`,
      { slug: `plat-${n}`, description: `第 ${n} 个平台的报表与条目`, baseUrl: `${PLATFORM}/p${n}`, auth: { type: "bearer" }, credentialScope: "workspace", headers: {}, actions, status: "ready" },
      JSON.stringify({ token: `tok-${n}` }),
    ),
  );

const kumiTurn = (i: ScriptInput) => /你是 Kumi/.test(i.system);
const run = async (input: string, body: Record<string, unknown> = {}, sessionId?: string) => {
  const sid = sessionId ?? (await app.request("/sessions", "POST", body)).body.id;
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  const done = await app.waitRun(r.body.runId);
  assert.equal(done.status, "completed", JSON.stringify(done));
  return sid as string;
};
/** 这一轮里属于某个集成的动作工具名（描述里带【系统集成「名称」】） */
const intTools = (i: ScriptInput, name?: string) =>
  i.toolDefs.filter((d: any) => (name ? (d.function?.description ?? "").includes(`【系统集成「${name}」】`) : /【系统集成「/.test(d.function?.description ?? ""))).map((d: any) => d.function.name as string);
const toolOf = (i: ScriptInput, name: string, action: string) => i.toolDefs.find((d: any) => d.function?.name?.endsWith("_" + action) && (d.function?.description ?? "").includes(`【系统集成「${name}」】`))?.function?.name as string | undefined;
const lastResult = (i: ScriptInput) => {
  const text = stripReminder(i.toolResults.at(-1)!.content);
  return JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
};

test("Kumi：10 个集成时首轮没有集成动作、工具数 ≤ 40；load_integration 后下一轮能调并执行成功；下一次运行留着上次加载的", async (t) => {
  const turns: ScriptInput[] = [];
  script = (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    turns.push(i);
    const n = i.toolResults.length;
    if (n === 0) return { calls: [{ id: "bad", name: LOAD_INTEGRATION, args: { name: "平台 99" } }] };
    if (n === 1) return { calls: [{ id: "load", name: LOAD_INTEGRATION, args: { name: "平台 3" } }] };
    if (n === 2) return { calls: [{ id: "use", name: toolOf(i, "平台 3", "get_report") ?? "missing", args: { date: "2026-10-01" } }] };
    return { text: "好" };
  };
  const before = hits.length;
  const sid = await run("看看平台 3 的报表");
  const first = turns[0];
  t.diagnostic(`Kumi 首轮工具 ${first.tools.length} 个`);
  assert.ok(first.tools.includes(LOAD_INTEGRATION), first.tools.join(","));
  assert.equal(intTools(first).length, 0, "首轮没有集成动作");
  assert.ok(first.tools.length <= 40, `首轮工具 ${first.tools.length} 个：${first.tools.join(", ")}`);
  const meta = first.toolDefs.find((d: any) => d.function?.name === LOAD_INTEGRATION).function.description as string;
  for (let n = 1; n <= 10; n++) assert.match(meta, new RegExp(`- 平台 ${n}（5 个动作）：第 ${n} 个平台的报表与条目`));

  const bad = lastResult(turns[1]);
  assert.equal(bad.ok, false);
  assert.equal(bad.integrations.length, 10, "名称写错时列出可加载的集成");
  const loaded = lastResult(turns[2]);
  assert.equal(loaded.ok, true, JSON.stringify(loaded));
  assert.equal(loaded.loaded.length, 5);
  assert.deepEqual(intTools(turns[2], "平台 3").sort(), loaded.loaded.map((x: any) => x.name).sort(), "加载后下一轮就有平台 3 的动作");
  assert.equal(intTools(turns[2]).length, 5, "别的集成仍不在");
  const used = lastResult(turns[3]);
  assert.deepEqual(used, { ok: true, method: "GET", path: "/p3/report" });
  assert.deepEqual(hits.slice(before).map((h) => [h.path, h.auth]), [["/p3/report", "Bearer tok-3"]], "真的调到了平台");

  // 同一个会话的下一次运行：上次加载的、这次仍可用的留着（运行之间不撤，缓存前缀不断，host.ts resetTools 的 keepLoaded）；
  // actions 只挑一个动作
  turns.length = 0;
  script = (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    turns.push(i);
    if (i.toolResults.length === 0) return { calls: [{ id: "pick", name: LOAD_INTEGRATION, args: { name: "平台 7", actions: ["count_items"] } }] };
    return { text: "好" };
  };
  await run("平台 7 有多少条目", {}, sid);
  assert.deepEqual(intTools(turns[0]).sort(), intTools(turns[0], "平台 3").sort(), "下一次运行：只留着上次加载的平台 3");
  assert.equal(intTools(turns[0]).length, 5);
  assert.ok(turns[0].tools.includes(LOAD_INTEGRATION), "目录照旧在");
  assert.equal(lastResult(turns[1]).ok, true);
  assert.deepEqual(intTools(turns[1], "平台 7"), [toolOf(turns[1], "平台 7", "count_items")], "只加了挑的那一个");
  assert.equal(intTools(turns[1]).length, 6);
});

test("普通 Agent 不变：绑定的集成动作首轮全部在，没有 load_integration", async () => {
  const agent = await created("agent", "报表 Agent", { prompt: "p", providerId: provider.id, model: "kumi-load", integrationIds: integrations.slice(0, 2).map((x) => x.id), memoryEnabled: false, status: "draft" });
  let seen: ScriptInput | null = null;
  script = (i) => (i.tools.length && !seen && (seen = i), { text: "好" });
  await run("看看", { agentId: agent.id });
  assert.ok(seen);
  const s = seen as ScriptInput;
  assert.ok(!s.tools.includes(LOAD_INTEGRATION));
  assert.equal(intTools(s, "平台 1").length, 5);
  assert.equal(intTools(s, "平台 2").length, 5);
  assert.equal(intTools(s).length, 10);
});

test("Kumi 的 MCP 工具一律按需加载：首轮只有 load_mcp_tools，加载后能用", async () => {
  const fake = await startFakeMcp("ga", 3);
  try {
    const mcp = await created("mcp", "GA", { url: fake.url, auth: "none", transport: "streamable-http", approval: false, description: "网站分析" });
    assert.equal((await app.request(`/mcp/${mcp.id}/discover`, "POST", {})).status, 200);
    const cur = (await app.request(`/resources/${mcp.id}`)).body;
    assert.equal((await app.request(`/resources/${mcp.id}`, "PUT", { kind: "mcp", name: cur.name, data: { ...cur.data, enabledTools: ["ga_0", "ga_1", "ga_2"] } })).status, 200);
    const mcpTools = (i: ScriptInput) => i.toolDefs.filter((d: any) => (d.function?.description ?? "").includes("【MCP「GA」】")).map((d: any) => d.function.name as string);
    const turns: ScriptInput[] = [];
    script = (i) => {
      if (!kumiTurn(i)) return { text: "标题" };
      turns.push(i);
      const n = i.toolResults.length;
      if (n === 0) return { calls: [{ id: "load", name: LOAD_MCP_TOOLS, args: { server: "GA" } }] };
      if (n === 1) return { calls: [{ id: "use", name: i.toolDefs.find((d: any) => (d.function?.description ?? "").startsWith("ga 第 1 个报表"))?.function?.name ?? "missing", args: {} }] };
      return { text: "好" };
    };
    await run("看看网站流量");
    assert.ok(turns[0].tools.includes(LOAD_MCP_TOOLS), turns[0].tools.join(","));
    assert.equal(mcpTools(turns[0]).length, 0, "首轮没有 MCP 工具（只有 3 个也不激活）");
    assert.equal(mcpTools(turns[1]).length, 3, "加载后下一轮就有");
    assert.deepEqual(fake.calls, ["ga_1"]);
  } finally {
    await fake.close();
  }
});
