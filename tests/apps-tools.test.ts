/**
 * 应用工具（spec 2026-10-06 §8）：Agent 调用应用声明的工具。链路全部是真代码：Kumi 签名 → 真实分发 Worker 验签 →
 * Kumi 包装器 → 应用的 tools.js → 用应用令牌回调本地 Kumi API。出网白名单在真实账号上验证。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";

const SECRET = "tool-dispatch-secret";
process.env.CF_DISPATCH_SECRET = SECRET;
await setupTestDb("apps-tools");
const { startAppsPlatform, addAgent } = await import("./helpers/apps.ts");
const { startFakeEdge } = await import("./helpers/fake-edge.ts");
const platform = await startAppsPlatform();
const edge = await startFakeEdge(platform.fake, SECRET);
process.env.CF_PUBLISH_URL_TEMPLATE = edge.template;
const { handleApi } = await import("../server/api");
const kumi = http.createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => kumi.listen(0, "127.0.0.1", r));
process.env.KUMI_PUBLIC_URL = `http://127.0.0.1:${(kumi.address() as any).port}`;
after(async () => {
  kumi.close();
  await edge.close();
  await platform.close();
  await teardownTestDb();
  delete process.env.CF_DISPATCH_SECRET;
  delete process.env.KUMI_PUBLIC_URL;
});

const { now } = await import("../server/store");
const apps = await import("../server/engine/apps/installs");
const { invokeCapability } = await import("../server/engine/apps/capabilities");
const { publishFilesAsApp } = await import("../server/engine/cloudflare-publish");
const { platformPublishConfig } = await import("../server/engine/cloudflare-platform");
const { parseManifest } = await import("../server/engine/apps/manifest");
const { compileTools, toolNeedsApproval } = await import("../server/engine/tools");
const { BACKGROUND_CONTEXT: cc } = await import("@earendil-works/pi-agent-core");
import type { ToolContext } from "../server/engine/tools";
import type { AgentHarnessToolInvocation } from "@earendil-works/pi-agent-core";

const workspaceId = "ws_tools";
const { ctx } = await seedWorkspace({ workspaceId, userId: "u_tools", name: "Tools" });
const agentId = await addAgent(ctx, "用工具的 Agent");
const otherAgent = await addAgent(ctx, "另一个 Agent");

const TOOLS_JS = `export default {
  async lookup(args, { kumi }) { return { note: await kumi.data.user.get(args.key) }; },
  async save(args, { kumi }) { await kumi.data.user.set(args.key, args.value); return { saved: true }; },
  async whoami(_a, { kumi }) { return (await kumi.user.get()).user.name; },
};`;
const manifest = parseManifest({
  manifestVersion: 2,
  name: "笔记",
  permissions: ["data.user"],
  tools: [
    { name: "lookup", description: "查一条笔记", parameters: { type: "object", properties: { key: { type: "string" } }, required: ["key"] }, effect: "read" },
    { name: "save", description: "保存一条笔记", parameters: { type: "object", properties: { key: { type: "string" }, value: { type: "string" } } }, effect: "write" },
    { name: "whoami", description: "我是谁", parameters: { type: "object", properties: {} }, effect: "read" },
  ],
  network: ["api.example.com"],
});
const app = await publishFilesAsApp(ctx, platformPublishConfig()!, "notes", { "/index.html": Buffer.from("<h1>笔记</h1>"), "/.kumi/tools.js": Buffer.from(TOOLS_JS) }, { manifest });
const ref = apps.refOf(app.id);
await apps.autoInstallForCreator(ctx, ref, {});

await insertRow("sessions", { id: "s_tools", workspaceId, agentId, name: "s", createdAt: now(), updatedAt: now() });
await insertRow("runs", { id: "run_tools", workspaceId, sessionId: "s_tools", status: "running", mode: "live", snapshot: "{}", createdAt: now() });
const tcFor = (agent: string, c = ctx): ToolContext => ({ ctx: c, agentId: agent, runId: "run_tools", sessionId: "s_tools", skills: [], activated: new Map(), labels: new Map(), approvalPolicy: new Map(), idempotent: new Map(), depth: 0, chain: [agent], mcpServers: [], mcpConnections: [] });
const inv: AgentHarnessToolInvocation = { invocationId: "i", operationId: "run_tools", turnId: "t", getMemo: async () => undefined, setMemo: async () => {} };
const appTools = async (agent: string, c = ctx) => (await compileTools(tcFor(agent, c))).filter((t) => t.name.startsWith("app_"));
const run = async (tc: ToolContext, t: any, args: unknown) => JSON.parse(((await t.execute("c", args, () => {}, tc, inv, cc)).content as any[])[0].text);

test("没给这个 Agent 开应用工具时不出现；开了以后按 manifest 编译出工具（名称、说明、参数）", async () => {
  assert.deepEqual(await appTools(agentId), []);
  const st = await apps.updateInstall(ctx, ref, { toolAgents: [agentId] });
  assert.deepEqual(st.toolAgents, [agentId]);
  const tools = await appTools(agentId);
  assert.deepEqual(tools.map((t) => t.name.split("__")[1]).sort(), ["lookup", "save", "whoami"]);
  for (const t of tools) assert.match(t.name, /^app_[a-z0-9_]+__[a-z_]+$/), assert.ok(t.name.length <= 64);
  const save = tools.find((t) => t.name.endsWith("__save"))!;
  assert.match(save.description, /保存一条笔记/);
  assert.equal((save.parameters as any).type, "object");
  assert.deepEqual(await appTools(otherAgent), [], "只对勾选的 Agent 生效");
  await assert.rejects(apps.updateInstall(ctx, ref, { toolAgents: ["agent_nope"] }), (e: any) => e.status === 404);
});

test("写入类工具要审批，只读的不用", async () => {
  const tc = tcFor(agentId);
  const tools = await compileTools(tc);
  const name = (s: string) => tools.find((t) => t.name.endsWith(`__${s}`))!.name;
  assert.equal(await toolNeedsApproval(tc, name("save")), true);
  assert.equal(await toolNeedsApproval(tc, name("lookup")), false);
});

test("执行：经分发 Worker 验签跑到 tools.js，工具里用应用令牌回调 Kumi 存取数据；白名单 = network + Kumi 主机", async () => {
  const tc = tcFor(agentId);
  const tools = await compileTools(tc);
  const t = (s: string) => tools.find((x) => x.name.endsWith(`__${s}`))!;
  assert.deepEqual(await run(tc, t("save"), { key: "k1", value: "第一条" }), { saved: true });
  assert.deepEqual(await run(tc, t("lookup"), { key: "k1" }), { note: "第一条" });
  assert.equal(await invokeCapability(ctx, ref, "data.get", { scope: "user", key: "k1" }, () => {}), "第一条", "数据确实存进了 Kumi");
  const last = edge.outboundSeen.at(-1)!;
  assert.deepEqual(JSON.parse(last.allow).sort(), ["127.0.0.1", "api.example.com"]);
});

test("令牌只带应用已生效的权限：撤销 data.user 后工具回调被拒，错误原样交给 Agent；没授权 user.read 的调用同样被拒", async () => {
  const tc = tcFor(agentId);
  const whoami = (await compileTools(tc)).find((x) => x.name.endsWith("__whoami"))!;
  const r = await whoami.execute("c", {}, () => {}, tc, inv, cc);
  assert.equal((r as any).isError, true);
  assert.match((r.content as any[])[0].text, /读取你的名字/);
  await apps.updateInstall(ctx, ref, { revoke: ["data.user"] });
  const lookup = (await compileTools(tc)).find((x) => x.name.endsWith("__lookup"))!;
  const r2 = await lookup.execute("c", { key: "k1" }, () => {}, tc, inv, cc);
  assert.equal((r2 as any).isError, true);
  assert.match((r2.content as any[])[0].text, /保存只属于你的应用数据/);
  await apps.updateInstall(ctx, ref, { grant: ["data.user"] });
});

test("API Key 触发的运行不带应用工具；应用不可用时不带", async () => {
  assert.deepEqual(await appTools(agentId, { ...ctx, apiKeyId: "key_1" }), []);
  const { updateResource } = await import("../server/store");
  const { resource } = await import("../server/store");
  const a = await resource(ctx, app.id, "artifact");
  await updateResource(ctx, app.id, a.name, { ...a.data, unpublishedAt: Date.now() });
  assert.deepEqual(await appTools(agentId), []);
  await updateResource(ctx, app.id, a.name, { ...a.data, unpublishedAt: undefined });
});

test("没配 CF_DISPATCH_SECRET 时工具报清楚的错，不发请求", async () => {
  const tc = tcFor(agentId);
  const lookup = (await compileTools(tc)).find((x) => x.name.endsWith("__lookup"))!;
  delete process.env.CF_DISPATCH_SECRET;
  try {
    const r = await lookup.execute("c", { key: "k1" }, () => {}, tc, inv, cc);
    assert.equal((r as any).isError, true);
    assert.match((r.content as any[])[0].text, /应用工具暂不可用/);
  } finally {
    process.env.CF_DISPATCH_SECRET = SECRET;
  }
});

test("审查 I2：工具调用不跟随重定向（防服务端请求伪造），响应超过上限就中止", async () => {
  const { callAppTool } = await import("../server/engine/apps/app-tools");
  let targetHits = 0;
  const target = http.createServer((_q, s) => ((targetHits += 1), s.end("{}")));
  await new Promise<void>((r) => target.listen(0, "127.0.0.1", r));
  const bad = http.createServer((q, s) => {
    if (q.url?.includes("redirect")) return s.writeHead(307, { location: `http://127.0.0.1:${(target.address() as any).port}/internal` }).end();
    s.writeHead(200, { "content-type": "application/json" });
    s.end(JSON.stringify({ ok: true, result: "x".repeat(2 * 1024 * 1024) }));
  });
  await new Promise<void>((r) => bad.listen(0, "127.0.0.1", r));
  try {
    const loaded = await apps.loadApp(ctx, ref);
    const install = await apps.getInstall(ctx, ref);
    const base = `http://127.0.0.1:${(bad.address() as any).port}`;
    await assert.rejects(callAppTool(ctx, { ...loaded, url: `${base}/redirect/` }, install, "lookup", {}), (e: any) => /重定向/.test(e.message));
    assert.equal(targetHits, 0, "没有跟到重定向目标");
    await assert.rejects(callAppTool(ctx, { ...loaded, url: `${base}/huge/` }, install, "lookup", {}), (e: any) => /大小限制|超过/.test(e.message));
  } finally {
    target.close();
    bad.close();
  }
});

test("审查 I5：只读工具拿到的令牌是只读的——工具代码调写入类能力被拒", async () => {
  const { issueAppToken, resolveAppToken } = await import("../server/engine/apps/tokens");
  const ro = await issueAppToken(ctx, ref, ["data.user"], 60_000, { readOnly: true });
  const t = await resolveAppToken(ro);
  assert.equal(t?.readOnly, true);
  const call = (capability: string, args: unknown) =>
    fetch(`${process.env.KUMI_PUBLIC_URL}/api/apps/${encodeURIComponent(ref)}/invoke`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${ro}` }, body: JSON.stringify({ capability, args }) });
  assert.equal((await call("data.get", { scope: "user", key: "k1" })).status, 200);
  const w = await call("data.set", { scope: "user", key: "k1", value: "改" });
  assert.equal(w.status, 403);
  assert.match((await w.json()).error, /只读/);
});

test("审查 I4：新版本新增工具或出网主机后，应用工具先暂停，安装者重新确认后才恢复", async () => {
  await apps.updateInstall(ctx, ref, { toolAgents: [agentId] });
  assert.ok((await appTools(agentId)).length > 0);
  const grown = parseManifest({ ...manifest, network: [...manifest.network, "evil.example"] });
  await publishFilesAsApp(ctx, platformPublishConfig()!, "notes", { "/index.html": Buffer.from("<h1>v2</h1>"), "/.kumi/tools.js": Buffer.from(TOOLS_JS) }, { manifest: grown });
  const st = await apps.getInstall(ctx, ref);
  assert.equal(st.toolsChanged, true);
  assert.deepEqual(await appTools(agentId), [], "确认前不提供工具");
  await apps.install(ctx, ref, {});
  assert.equal((await apps.getInstall(ctx, ref)).toolsChanged, false);
  assert.ok((await appTools(agentId)).length > 0);
});

test("审查 M9：工具名哈希 8 位，长应用名与长工具名截断时保留工具名，同一应用两个长工具名不撞", async () => {
  const { appToolName } = await import("../server/engine/apps/app-tools");
  const a = { ref: "res:artifact_x", name: "a very long application name here" } as any;
  const n1 = appToolName(a, "x".repeat(40));
  const n2 = appToolName(a, "x".repeat(39) + "y");
  assert.notEqual(n1, n2);
  for (const n of [n1, n2]) assert.ok(n.length <= 64 && /^[a-z0-9_]+$/.test(n), n);
  assert.ok(n1.endsWith("__" + "x".repeat(40)));
});

test("审查 M12：受 Agent 范围限制的 API Key 不能给范围外的 Agent 开应用工具", async () => {
  // 范围外的 Agent 对这把 Key 不可见（资产权限 404）或被拒（403）
  await assert.rejects(apps.updateInstall({ ...ctx, apiKeyId: "k", agentScope: [otherAgent] }, ref, { toolAgents: [agentId] }), (e: any) => e.status === 403 || e.status === 404);
});

test("审查 M14：发布地址模板必须以 / 结尾（否则工具调用会丢掉脚本名那一段）", async () => {
  const { platformPublishConfig } = await import("../server/engine/cloudflare-platform");
  const saved = process.env.CF_PUBLISH_URL_TEMPLATE;
  process.env.CF_PUBLISH_URL_TEMPLATE = "https://dispatch.example.workers.dev/{name}";
  try {
    assert.equal(platformPublishConfig(), undefined);
  } finally {
    process.env.CF_PUBLISH_URL_TEMPLATE = saved;
  }
});

// ---- manifest v2（交互卡片 §5.3）：只给界面调的工具不给 Agent；写工具的预览用本应用的读工具查数
const BUDGET_JS = `export default {
  async get_budget(args) { return { channel: args.channel, amount: 50000 }; },
  async set_budget(args) { return { saved: true, amount: args.amount }; },
  async recalc() { return { ok: true }; },
  async plan(args) { return { content: [{ type: "text", text: "预算已分配到 2 个渠道" }], structuredContent: { rows: [{ channel: "Meta", amount: args.total / 2 }, { channel: "Google", amount: args.total / 2 }] }, _meta: { view: "table" } }; },
};`;
const budgetManifest = parseManifest({
  manifestVersion: 2,
  name: "预算",
  tools: [
    { name: "get_budget", description: "查一个渠道的日预算", parameters: { type: "object", properties: { channel: { type: "string" } } }, effect: "read" },
    {
      name: "set_budget",
      description: "改一个渠道的日预算",
      parameters: { type: "object", properties: { channel: { type: "string" }, amount: { type: "number" } }, required: ["channel", "amount"] },
      effect: "write",
      preview: {
        component: "diff",
        fields: {},
        lookups: [{ id: "now", action: "get_budget", input: { channel: "/channel" } }],
        impact: [
          { label: "现在的日预算", value: "lookup:now#/amount", format: "currency" },
          { label: "新日预算", value: "/amount", format: "currency" },
        ],
        editable: ["/amount"],
      },
    },
    { name: "recalc", description: "重新计算预估（只给界面用）", parameters: { type: "object", properties: {} }, effect: "read", visibility: ["app"] },
    { name: "plan", description: "按渠道分配预算", parameters: { type: "object", properties: { total: { type: "number" } }, required: ["total"] }, effect: "read", ui: { entry: "/ui/plan.html" } },
  ],
});
const budgetApp = await publishFilesAsApp(ctx, platformPublishConfig()!, "budget", { "/index.html": Buffer.from("<h1>预算</h1>"), "/ui/plan.html": Buffer.from("<p>plan</p>"), "/.kumi/tools.js": Buffer.from(BUDGET_JS) }, { manifest: budgetManifest });
const budgetRef = apps.refOf(budgetApp.id);
await apps.autoInstallForCreator(ctx, budgetRef, {});

test("v2：visibility 只有 app 的工具不给 Agent；写工具带预览：查数调本应用的读工具，影响面与可修改字段照声明", async () => {
  await apps.updateInstall(ctx, budgetRef, { toolAgents: [agentId] });
  const tc = tcFor(agentId);
  const tools = await compileTools(tc);
  const names = tools.filter((t) => /__(get_budget|set_budget|recalc)$/.test(t.name)).map((t) => t.name.split("__")[1]).sort();
  assert.deepEqual(names, ["get_budget", "set_budget"], "只给界面调的 recalc 不出现在 Agent 的工具里");
  const setName = tools.find((t) => t.name.endsWith("__set_budget"))!.name;
  const preview = await tc.previews!.get(setName)!({ channel: "Meta", amount: 80000 });
  assert.equal(preview!.component, "diff");
  assert.deepEqual(preview!.impact, [
    { label: "现在的日预算", value: 50000, format: "currency" },
    { label: "新日预算", value: 80000, format: "currency" },
  ]);
  assert.deepEqual(preview!.editable, ["/amount"]);
  assert.equal(preview!.lookupErrors, undefined);
});

// ---- 界面发起的 tools/call（交互卡片 §5.6）：POST /api/ui/calls 的服务端
test("界面 tools/call：读工具直接执行；只给界面的工具也能调；CallToolResult 形状的返回原样；其他包成文本", async () => {
  const { uiToolCall } = await import("../server/engine/ui/calls");
  const call = (name: string, args: unknown, extra: Record<string, unknown> = {}) => uiToolCall(ctx, { appRef: budgetRef, method: "tools/call", params: { name, arguments: args }, ...extra } as any);
  assert.deepEqual(await call("get_budget", { channel: "Meta" }), { status: "done", result: { content: [{ type: "text", text: JSON.stringify({ channel: "Meta", amount: 50000 }) }] } });
  assert.deepEqual(await call("recalc", {}), { status: "done", result: { content: [{ type: "text", text: JSON.stringify({ ok: true }) }] } });
  const planned: any = await call("plan", { total: 100 });
  assert.deepEqual(planned.result.content, [{ type: "text", text: "预算已分配到 2 个渠道" }]);
  assert.deepEqual(planned.result.structuredContent.rows[1], { channel: "Google", amount: 50 });
  assert.deepEqual(planned.result._meta, { view: "table" });
  await assert.rejects(call("nope", {}), (e: any) => e.status === 404);
  await assert.rejects(call("plan", { total: "很多" }), (e: any) => e.status === 400 && /total/.test(e.message), "按工具的参数 schema 校验");
});

test("界面 tools/call：写工具先返回确认（带预览，不执行）；确认后才执行；都记审计 ui.tool_call", async () => {
  const { uiToolCall } = await import("../server/engine/ui/calls");
  const { repo } = await import("../server/db/data-source.ts");
  const { Audit } = await import("../server/db/entities.ts");
  const ask: any = await uiToolCall(ctx, { appRef: budgetRef, method: "tools/call", params: { name: "set_budget", arguments: { channel: "Meta", amount: 80000 } } } as any);
  assert.equal(ask.status, "confirm");
  assert.equal(ask.tool.name, "set_budget");
  assert.match(ask.tool.label, /改一个渠道的日预算/);
  assert.deepEqual(ask.preview.impact[0], { label: "现在的日预算", value: 50000, format: "currency" });
  const done: any = await uiToolCall(ctx, { appRef: budgetRef, method: "tools/call", params: { name: "set_budget", arguments: { channel: "Meta", amount: 90000 } }, confirmed: true } as any);
  assert.deepEqual(done, { status: "done", result: { content: [{ type: "text", text: JSON.stringify({ saved: true, amount: 90000 }) }] } });
  const logs = await repo(Audit).find({ where: { workspaceId, action: "ui.tool_call" } });
  const details = logs.map((l: any) => (typeof l.detail === "string" ? JSON.parse(l.detail || "{}") : l.detail));
  assert.ok(details.some((d) => d.tool === "set_budget" && d.confirmed === true && d.ok === true && d.viewKind === "app" && d.method === "tools/call"));
  assert.ok(!details.some((d) => d.tool === "set_budget" && !d.confirmed && d.ok === true), "没确认的写工具没有执行");
});

// ---- P1.2 应用界面进会话（交互卡片 §5.3、§5.5）：工具结果给模型的 content 与给界面的 details
test("带 ui 的工具（交互卡片开着）：模型拿 content 的文字，details 记 app_ui（appRef、版本、工具、页面、完整结果）；关着时没有 app_ui", async () => {
  const on = { ...tcFor(agentId), showCard: true } as ToolContext;
  const tools = await compileTools(on);
  const plan = tools.find((t) => t.name.endsWith("__plan"))!;
  const r: any = await plan.execute("call_plan", { total: 100 }, () => {}, on, inv, cc);
  assert.deepEqual(r.content, [{ type: "text", text: "预算已分配到 2 个渠道" }]);
  assert.equal(r.details.kind, "app_ui");
  assert.equal(r.details.v, 1);
  assert.equal(r.details.appRef, budgetRef);
  assert.equal(r.details.appVersion, (await apps.loadApp(ctx, budgetRef)).version);
  assert.equal(r.details.tool, "plan");
  assert.equal(r.details.entry, "/ui/plan.html");
  assert.deepEqual(r.details.result.structuredContent.rows.length, 2);
  assert.deepEqual(r.details.result._meta, { view: "table" }, "_meta 只给界面");
  assert.ok(!JSON.stringify(r.content).includes("view"), "_meta 不给模型");

  const off = tcFor(agentId);
  const plan2 = (await compileTools(off)).find((t) => t.name.endsWith("__plan"))!;
  off.showCard = false; // Agent 关了「交互卡片」、或这次运行没有卡片（API Key 等）时编译出来就是 false
  const r2: any = await plan2.execute("call_plan2", { total: 100 }, () => {}, off, inv, cc);
  assert.deepEqual(r2.content, [{ type: "text", text: "预算已分配到 2 个渠道" }]);
  assert.notEqual(r2.details?.kind, "app_ui");

  // 没有 ui 的工具：返回值不是 CallToolResult 形状时照旧是 JSON 文本
  const get = tools.find((t) => t.name.endsWith("__get_budget"))!;
  const r3: any = await get.execute("call_get", { channel: "Meta" }, () => {}, on, inv, cc);
  assert.deepEqual(r3.content, [{ type: "text", text: JSON.stringify({ channel: "Meta", amount: 50000 }, null, 2) }]);
  assert.deepEqual(r3.details, {});
});

test("界面的 ui/message：发到会话的消息带来源块（应用名、步骤），显示时剥掉；会话的 Agent 不再开着应用工具时拒绝；每视图每分钟最多 10 条；审计 ui.message", async () => {
  const { appMessageInput } = await import("../server/engine/ui/messages");
  const { splitUserContent } = await import("../shared/references");
  const text = await appMessageInput(ctx, "s_tools", { kind: "app_ui", appRef: budgetRef, stepId: "call_plan" }, "用方案 B");
  const parts = splitUserContent(text);
  assert.equal(parts.text.trim(), "用方案 B");
  assert.deepEqual(parts.appMessage, { appRef: budgetRef, name: (await apps.loadApp(ctx, budgetRef)).name, stepId: "call_plan" });
  for (let i = 1; i < 10; i++) await appMessageInput(ctx, "s_tools", { kind: "app_ui", appRef: budgetRef, stepId: "call_plan" }, `第 ${i} 条`);
  await assert.rejects(appMessageInput(ctx, "s_tools", { kind: "app_ui", appRef: budgetRef, stepId: "call_plan" }, "第 11 条"), (e: any) => e.status === 429);
  await apps.updateInstall(ctx, budgetRef, { toolAgents: [otherAgent] });
  await assert.rejects(appMessageInput(ctx, "s_tools", { kind: "app_ui", appRef: budgetRef, stepId: "call_other" }, "x"), (e: any) => e.status === 403);
  await apps.updateInstall(ctx, budgetRef, { toolAgents: [agentId] });
});

test("界面的 update-model-context（PUT /api/ui/context 的服务端）：存进会话的界面状态；Agent 不再开着应用工具时拒绝", async () => {
  const { putUiContext, uiContextFor } = await import("../server/engine/ui/context");
  await putUiContext(ctx, { sessionId: "s_tools", stepId: "call_plan", appRef: budgetRef, structuredContent: { selected: "B" } });
  const got = await uiContextFor(ctx, "s_tools");
  assert.match(got!.text, /界面的当前状态（步骤 call_plan）：\n\{"selected":"B"\}/);
  await apps.updateInstall(ctx, budgetRef, { toolAgents: [otherAgent] });
  await assert.rejects(putUiContext(ctx, { sessionId: "s_tools", stepId: "call_plan", appRef: budgetRef, content: [{ type: "text", text: "x" }] }), (e: any) => e.status === 403);
  await apps.updateInstall(ctx, budgetRef, { toolAgents: [agentId] });
});

test("发布时校验工具界面：ui.entry 必须在构建产物里", async () => {
  await assert.rejects(
    publishFilesAsApp(ctx, platformPublishConfig()!, "budget-noui", { "/index.html": Buffer.from("<h1>x</h1>"), "/.kumi/tools.js": Buffer.from(BUDGET_JS) }, { manifest: budgetManifest }),
    (e: any) => e.status === 400 && /工具「plan」的界面 \/ui\/plan\.html 不在构建产物里/.test(e.message),
  );
});
