/**
 * ask_kumi 与进度（设计 §5.3、§7.7、§8；计划 T7）：脚本化模型驱动 Kumi 主助手。
 * - 完成：返回回答 + 卡片摘要 + 会话链接；会话 source = mcp（始终询问、无人值守）；用量来源 mcp；审计 mcp.ask.start；
 * - waitSeconds 到时返回 running，kumi_run_status 接着等到完成；关流不取消运行；kumi_cancel_run 停止；
 * - 进度：运行事件 → notifications/progress（递增、结束后不再发；没给 progressToken 不发；不发文字增量）；
 * - 运行里的确认：needs_confirmation → form elicitation（中风险）→ 允许 → 运行接着跑完；发起人 = grant 用户；免确认 / Solo 不生效；
 * - 运行里的提问：扁平表单走 form elicitation，回答后接着跑；外部模型不能替用户回答（没有「回答」工具）；
 * - 同时进行的运行上限、每小时上限：工具错误（不是 429）。
 */
process.env.KUMI_MCP_RUNS_CONCURRENT = "2";
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns, findRow, findRows } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";

await setupTestDb("mcp-ask");
await import("../server/assets/hooks");
const model = await startScriptedModel();
const app = await startApp();
const { startMcpTestServer, authorizeAndToken, sdkClient, rawModern } = await import("./helpers/mcp.ts");
const srv = await startMcpTestServer();
after(async () => {
  await stopInflightRuns();
  await srv.close();
  await app.close();
  await model.close();
  await teardownTestDb();
});
const base = srv.base;
const { repo } = await import("../server/db/data-source.ts");
const { Memberships, UsageEvents } = await import("../server/db/entities.ts");
const { runIsAutomation } = await import("../server/engine/approval-mode.ts");
const { _resetMcpLimitsForTests } = await import("../server/mcp-server/rate.ts");

const ws = app.workspace;
const pr = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "mcp-m", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(pr.status, 201, pr.text);
const kumiTurn = (i: ScriptInput) => /你是 Kumi/.test(i.system);
let reply: (i: ScriptInput) => any = () => ({ text: "结论：上周花费 1.2 万。" });
model.setScript("mcp-m", (i) => (kumiTurn(i) ? reply(i) : { text: "标题" }));
// 用 app 里所有者的身份走 OAuth（同一个库）
const { loginCookie } = await import("./helpers/mcp.ts");
const ownerCookie = await loginCookie((await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId);
const tok = await authorizeAndToken(base, ownerCookie, { workspaceId: ws });
const textOf = (r: any) => String(r?.content?.[0]?.text ?? "");

test("ask_kumi：完成返回回答、卡片摘要、会话链接；会话 source = mcp、无人值守；用量来源 mcp；审计 mcp.ask.start；进度递增", async () => {
  reply = (i) => (i.toolResults.length ? { text: "结论：上周花费 1.2 万，比前一周多 5%。" } : { calls: [{ id: "c1", name: (tools: string[]) => tools.find((t) => t === "search_memory" || t === "search_assets") ?? tools[0], args: { query: "上周" } }] });
  const c = await sdkClient(base, tok.access_token, { mode: "auto" });
  const progress: { progress: number; message?: string }[] = [];
  const r: any = await c.callTool({ name: "ask_kumi", arguments: { input: "上周花了多少？" } }, { onprogress: (p: any) => progress.push(p) } as never);
  await c.close();
  assert.equal(r.structuredContent.status, "completed", JSON.stringify(r).slice(0, 500));
  assert.match(r.structuredContent.data.answer, /1\.2 万/);
  assert.match(r.structuredContent.sessionUrl, new RegExp(`^${base}/#/c/`));
  assert.match(textOf(r), /<kumi-data source="Kumi · answer">/);
  const runId = r.structuredContent.runId;
  const run = await findRow("runs", { id: runId });
  const s = await findRow("sessions", { id: run.sessionId });
  assert.equal(s.source, "mcp");
  assert.equal(await runIsAutomation(ws, runId), true, "Solo 与免确认名单不放行");
  assert.ok((await findRows("audit", { workspaceId: ws, action: "mcp.ask.start", target: runId })).length === 1);
  const usage = await repo(UsageEvents).find({ where: { workspaceId: ws } });
  if (usage.length) assert.ok(usage.some((u) => u.source === "mcp"), "用量来源记 mcp");
  // 进度：递增、有「开始处理」与步骤名
  assert.ok(progress.length >= 2, JSON.stringify(progress));
  for (let i = 1; i < progress.length; i++) assert.ok(progress[i].progress > progress[i - 1].progress);
  assert.ok(progress.some((p) => /Kumi 开始处理/.test(String(p.message))));
  assert.ok(progress.some((p) => /^正在：/.test(String(p.message))));
});

test("waitSeconds 到时返回 running，kumi_run_status 接着等到完成；没给 progressToken 不发进度", async () => {
  reply = () => ({ text: "慢慢想好的结论", delayMs: 2500 });
  const r = await rawModern(base, tok.access_token, "tools/call", { name: "ask_kumi", arguments: { input: "慢一点", waitSeconds: 1 } });
  assert.equal(r.json.result.structuredContent.status, "running");
  assert.ok(!r.json.__events?.some((e: { method?: string }) => e.method === "notifications/progress"), "没给 progressToken 不发进度");
  const runId = r.json.result.structuredContent.runId;
  const s = await rawModern(base, tok.access_token, "tools/call", { name: "kumi_run_status", arguments: { runId, waitSeconds: 30 } });
  assert.equal(s.json.result.structuredContent.status, "completed");
  assert.match(s.json.result.structuredContent.data.answer, /慢慢想好的结论/);
});

test("关流不取消运行；kumi_cancel_run 停止", async () => {
  reply = () => ({ text: "跑完了", delayMs: 1500 });
  const ac = new AbortController();
  const p = fetch(base + "/mcp", {
    method: "POST",
    signal: ac.signal,
    headers: { authorization: `Bearer ${tok.access_token}`, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call", "mcp-name": "ask_kumi" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "ask_kumi", arguments: { input: "断开也要跑完" }, _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "x", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} } } }),
  }).catch(() => null);
  await new Promise((r) => setTimeout(r, 400));
  ac.abort();
  await p;
  const runs = await findRows("runs", { workspaceId: ws }, { createdAt: "DESC" });
  const runId = runs[0].id;
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed");
  // 取消
  reply = () => ({ text: "很慢", delayMs: 5000 });
  const r = await rawModern(base, tok.access_token, "tools/call", { name: "ask_kumi", arguments: { input: "要停的", waitSeconds: 1 } });
  const id = r.json.result.structuredContent.runId;
  const c = await rawModern(base, tok.access_token, "tools/call", { name: "kumi_cancel_run", arguments: { runId: id } });
  assert.equal(c.json.result.structuredContent.ok, true);
  const after = await app.waitRun(id);
  assert.equal(after.status, "cancelled");
});

test("运行里的确认：needs_confirmation → form elicitation（中风险）→ 允许 → 接着跑完；发起人 = grant 用户", async () => {
  reply = (i) =>
    i.toolResults.length
      ? { text: "建好了：每周一 10 点发复盘。" }
      : { calls: [{ id: "ca1", name: "create_automation", args: { title: "周一复盘", instruction: "取上周花费与 ROAS 写结论", schedule: { freq: "weekly", days: [1], time: "10:00" } } }] };
  let seen: any = null;
  const c = await sdkClient(base, tok.access_token, { mode: "auto", capabilities: { elicitation: { form: {} } }, onElicit: (p) => ((seen = p), { action: "accept", content: { decision: "allow" } }) });
  const r: any = await c.callTool({ name: "ask_kumi", arguments: { input: "每周一 10 点把上周复盘发给我" } });
  await c.close();
  assert.ok(seen, "弹了表单");
  assert.equal(seen.mode ?? "form", "form");
  assert.equal(r.structuredContent.status, "completed", JSON.stringify(r).slice(0, 600));
  assert.match(r.structuredContent.data.answer, /建好了/);
  const autos = await findRows("automations", { workspaceId: ws });
  assert.ok(autos.length >= 1);
  const act = (await findRows("actions", { workspaceId: ws, name: "新建自动化" })).find((a: { status: string }) => a.status !== "awaiting_approval");
  assert.ok(act);
  assert.notEqual(act.decidedBy, "auto");
  assert.notEqual(act.decidedBy, "solo");
});

test("运行里的确认：不支持 elicitation 的客户端 → needs_confirmation + Kumi 链接；不能替用户批准", async () => {
  reply = (i) => (i.toolResults.length ? { text: "好了" } : { calls: [{ id: "ca2", name: "create_automation", args: { title: "周二复盘", instruction: "取上周花费写结论", schedule: { freq: "weekly", days: [2], time: "09:00" } } }] });
  const r = await rawModern(base, tok.access_token, "tools/call", { name: "ask_kumi", arguments: { input: "每周二 9 点发复盘" } });
  const sc = r.json.result.structuredContent;
  assert.equal(sc.status, "needs_confirmation");
  assert.match(sc.confirmUrl, new RegExp(`^${base}/confirm/`));
  assert.match(textOf(r.json.result), /不要说已经做了/);
  // 模型拿 MCP 令牌直接调 REST 批准：403
  const rest = await fetch(`${base}/api/actions/${sc.pending.actionId}/decision`, { method: "POST", headers: { authorization: `Bearer ${tok.access_token}`, "content-type": "application/json" }, body: JSON.stringify({ approved: true }) });
  assert.equal(rest.status, 403);
  // 用户在 Kumi 页面确认（Cookie）后，kumi_run_status 接着等到完成
  const page = await fetch(`${base}/api/mcp/confirm/${sc.pending.actionId}`, { headers: { cookie: ownerCookie, "x-workspace-id": ws } });
  assert.equal(page.status, 200);
  const d = await fetch(`${base}/api/actions/${sc.pending.actionId}/decision`, { method: "POST", headers: { cookie: ownerCookie, origin: base, "content-type": "application/json", "x-workspace-id": ws }, body: JSON.stringify({ approved: true, reason: "" }) });
  assert.equal(d.status, 200);
  const s = await rawModern(base, tok.access_token, "tools/call", { name: "kumi_run_status", arguments: { runId: sc.runId, waitSeconds: 30 } });
  assert.equal(s.json.result.structuredContent.status, "completed");
});

test("G0：ask_kumi 运行里的高风险确认（会改投放的自动化）：同一人的编辑者 API Key 批不了（允许、拒绝都不行）；本人登录在 Kumi 页面确认后接着跑完", async () => {
  await _resetMcpLimitsForTests();
  reply = (i) => (i.toolResults.length ? { text: "好了" } : { calls: [{ id: "ca3", name: "create_automation", args: { title: "周三调价", instruction: "按上周 ROAS 调整预算", schedule: { freq: "weekly", days: [3], time: "09:00" }, writes: true } }] });
  const r = await rawModern(base, tok.access_token, "tools/call", { name: "ask_kumi", arguments: { input: "每周三 9 点按 ROAS 调预算" } });
  const sc = r.json.result.structuredContent;
  assert.equal(sc.status, "needs_confirmation", JSON.stringify(r.json).slice(0, 600));
  assert.equal(sc.pending.risk, "high");
  const k = await app.request("/api-keys", "POST", { name: "g0", role: "editor" });
  assert.ok([200, 201].includes(k.status), k.text);
  for (const approved of [true, false]) {
    const res = await fetch(`${base}/api/actions/${sc.pending.actionId}/decision`, { method: "POST", headers: { authorization: `Bearer ${k.body.key}`, "content-type": "application/json" }, body: JSON.stringify({ approved }) });
    assert.equal(res.status, 403, `approved=${approved}`);
    assert.equal((await res.json()).code, "high_risk_kumi_only");
  }
  assert.equal((await findRow("actions", { id: sc.pending.actionId })).status, "awaiting_approval", "确认还在");
  // 「这次搭建里不再询问构建命令」：被拒的 Key 不能顺手留下搭建授权
  const { writeSessionBuild, readSessionBuild } = await import("../server/engine/build-modes.ts");
  await writeSessionBuild(ws, sc.sessionId, { kind: "app", active: true, startedAt: Date.now() });
  const scoped = await fetch(`${base}/api/actions/${sc.pending.actionId}/decision`, { method: "POST", headers: { authorization: `Bearer ${k.body.key}`, "content-type": "application/json" }, body: JSON.stringify({ approved: true, scope: "build" }) });
  assert.equal(scoped.status, 403);
  assert.equal((await readSessionBuild(ws, sc.sessionId))?.sandboxGrant, undefined, "没留下搭建授权");
  await writeSessionBuild(ws, sc.sessionId, null);
  const d = await fetch(`${base}/api/actions/${sc.pending.actionId}/decision`, { method: "POST", headers: { cookie: ownerCookie, origin: base, "content-type": "application/json", "x-workspace-id": ws }, body: JSON.stringify({ approved: true, reason: "" }) });
  assert.equal(d.status, 200);
  const s = await rawModern(base, tok.access_token, "tools/call", { name: "kumi_run_status", arguments: { runId: sc.runId, waitSeconds: 30 } });
  assert.equal(s.json.result.structuredContent.status, "completed");
});

test("G0：ask_kumi 只能接着外部客户端交给 Kumi 的会话；在 Kumi 里开的会话不行（否则运行里的确认不按外部来的处理）", async () => {
  await _resetMcpLimitsForTests();
  const kumi = (await app.request("/bootstrap")).body.assistant.agentId;
  const s = await app.request("/sessions", "POST", { agentId: kumi });
  assert.ok([200, 201].includes(s.status), s.text);
  const r = await rawModern(base, tok.access_token, "tools/call", { name: "ask_kumi", arguments: { input: "接着聊", sessionId: s.body.id } });
  assert.equal(r.json.result?.isError ?? !!r.json.error, true, JSON.stringify(r.json).slice(0, 400));
  assert.match(JSON.stringify(r.json), /只能接着你自己和 Kumi 的会话/);
  assert.equal((await findRows("runs", { sessionId: s.body.id })).length, 0, "没有发起运行");
});

test("G0：在 Kumi 里发起的运行，MCP 看不到、等不了、停不了，里面的确认也不能经客户端处理；经 MCP 通道的决定一律按外部来的判风险", async () => {
  await _resetMcpLimitsForTests();
  reply = (i) => (i.toolResults.length ? { text: "好了" } : { calls: [{ id: "ca4", name: "create_automation", args: { title: "周四复盘", instruction: "取上周花费写结论", schedule: { freq: "weekly", days: [4], time: "09:00" } } }] });
  const kumi = (await app.request("/bootstrap")).body.assistant.agentId;
  const s = await app.request("/sessions", "POST", { agentId: kumi });
  const started = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "每周四 9 点发复盘" });
  assert.ok([200, 201].includes(started.status), started.text);
  const runId = started.body.runId;
  let act: any = null;
  for (let i = 0; i < 100 && !act; i++) {
    act = (await findRows("actions", { runId })).find((a: { status: string; kind: string }) => a.kind === "approval" && a.status === "awaiting_approval") ?? null;
    if (!act) await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(act, "停在确认上");
  let elicited = false;
  const c = await sdkClient(base, tok.access_token, { mode: "auto", capabilities: { elicitation: { form: {} } }, onElicit: () => ((elicited = true), { action: "accept", content: { decision: "allow" } }) });
  const st: any = await c.callTool({ name: "kumi_run_status", arguments: { runId, waitSeconds: 1 } }).catch((e: unknown) => ({ isError: true, content: [{ text: String(e) }] }));
  const cancel: any = await c.callTool({ name: "kumi_cancel_run", arguments: { runId } }).catch((e: unknown) => ({ isError: true, content: [{ text: String(e) }] }));
  await c.close();
  assert.equal(st.isError, true, JSON.stringify(st).slice(0, 300));
  assert.equal(cancel.isError, true, JSON.stringify(cancel).slice(0, 300));
  assert.equal(elicited, false, "没弹表单");
  assert.equal((await findRow("actions", { id: act.id })).status, "awaiting_approval", "确认还在");
  assert.notEqual((await findRow("runs", { id: runId })).status, "cancelled");
  // 兜底：经 MCP 通道的决定不看会话来源，按外部来的判风险（确认时把规则改成自动执行 → 高风险）
  const { assertExternalDecision } = await import("../server/engine/approval.ts");
  const { contextForMcpToken } = await import("../server/oauth-server/grants.ts");
  const check = await contextForMcpToken(tok.access_token, base + "/mcp");
  assert.ok(check.ok);
  if (!check.ok) return;
  const mcpCtx = { ...check.ctx, mcp: { ...check.ctx.mcp!, channel: "mcp_app" as const } };
  const ruleRow = { ...act, preview: JSON.stringify({ component: "ontology_rule", data: { title: "提醒" } }) };
  await assertExternalDecision(mcpCtx, ruleRow);
  await assert.rejects(assertExternalDecision(mcpCtx, ruleRow, { then: [{ action: "pause_campaign", mode: "auto" }] }), (e: any) => e.status === 403 && e.code === "high_risk_kumi_only");
  // 收尾：本人在 Kumi 里拒绝
  const d = await fetch(`${app.base}/api/actions/${act.id}/decision`, { method: "POST", headers: { cookie: ownerCookie, origin: app.base, "content-type": "application/json", "x-workspace-id": ws }, body: JSON.stringify({ approved: false, reason: "" }) });
  assert.equal(d.status, 200, await d.clone().text());
  await app.waitRun(runId);
});

test("运行里的提问：扁平表单走 form elicitation，回答后接着跑；没有「回答」工具", async () => {
  const form = { type: "object", properties: { goal: { type: "string", title: "目标", oneOf: [{ const: "acquire", title: "拉新" }, { const: "convert", title: "转化" }] } }, required: ["goal"] };
  reply = (i) => (i.toolResults.length ? { text: "收到：" + i.toolResults.at(-1)!.content.slice(0, 80) } : { calls: [{ id: "q1", name: "ask_user", args: { title: "这次更看重什么？", form } }] });
  let seen: any = null;
  const c = await sdkClient(base, tok.access_token, { mode: "legacy", capabilities: { elicitation: { form: {} } }, onElicit: (p) => ((seen = p), { action: "accept", content: { goal: "convert" } }) });
  const r: any = await c.callTool({ name: "ask_kumi", arguments: { input: "帮我规划活动" } });
  const tools = (await c.listTools()).tools.map((t: { name: string }) => t.name);
  await c.close();
  assert.match(String(seen?.message), /这次更看重什么/);
  assert.equal(r.structuredContent.status, "completed", JSON.stringify(r).slice(0, 500));
  assert.match(r.structuredContent.data.answer, /convert|转化/);
  assert.ok(!tools.some((t: string) => /answer/.test(t)), "没有「回答」工具");
});

test("上限：同时进行的运行、每小时运行数 → 工具错误（不是 429）", async () => {
  await _resetMcpLimitsForTests();
  reply = () => ({ text: "慢", delayMs: 3000 });
  const a = await rawModern(base, tok.access_token, "tools/call", { name: "ask_kumi", arguments: { input: "一", waitSeconds: 1 } });
  const b = await rawModern(base, tok.access_token, "tools/call", { name: "ask_kumi", arguments: { input: "二", waitSeconds: 1 } });
  const c = await rawModern(base, tok.access_token, "tools/call", { name: "ask_kumi", arguments: { input: "三", waitSeconds: 1 } });
  assert.equal(a.json.result.structuredContent.status, "running");
  assert.equal(b.json.result.structuredContent.status, "running");
  assert.equal(c.status, 200);
  assert.equal(c.json.result.isError, true);
  assert.match(textOf(c.json.result), /同时最多进行 2 个/);
  await app.waitRun(a.json.result.structuredContent.runId);
  await app.waitRun(b.json.result.structuredContent.runId);
});
