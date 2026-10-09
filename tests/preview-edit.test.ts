/**
 * 先预览、后确认（spec §3.7、§13.2）：
 *   - 集成动作的 preview 声明在保存时校验（组件、Pointer、editable 在参数 schema 里、lookup 是同一集成的读操作）；
 *   - 审批钩子跑 lookups 生成预览，存进 actions.preview、随 approval_required 发；lookup 失败不阻塞；
 *   - 修改后执行：越界 400、不合 schema 400；harness 用改后的参数执行；结果前有「用户在确认前修改了参数」；审计 action.edit；
 *   - Solo 下预览照样存档；崩溃重放时钩子返回 editedArgs；纯函数（字段解析、改动路径）。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, findRows, eventsOfRun } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { changedPaths, resolvePreview, withinEditable } from "../shared/cards/preview.ts";

await setupTestDb("preview-edit");
const model = await startScriptedModel();
const app = await startApp();
const { harnessRuns, abortRunCascade } = await import("../server/engine/concurrency");
const { repo } = await import("../server/db/data-source.ts");
const { Events } = await import("../server/db/entities.ts");

// ---- 假邮件平台 -------------------------------------------------------------------
const sent: any[] = [];
const platform: Server = createServer((req, res) => {
  const u = new URL(req.url!, "http://x");
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    res.setHeader("content-type", "application/json");
    if (u.pathname === "/v1/lists/main") return res.end(JSON.stringify({ id: "main", member_count: 4200 }));
    if (u.pathname.startsWith("/v1/lists/")) {
      res.statusCode = 500;
      return res.end(JSON.stringify({ error: "boom" }));
    }
    if (u.pathname === "/v1/campaigns" && req.method === "POST") {
      sent.push(JSON.parse(body));
      return res.end(JSON.stringify({ id: "cmp_1", status: "scheduled" }));
    }
    res.statusCode = 404;
    res.end("{}");
  });
});
await new Promise<void>((r) => platform.listen(0, "127.0.0.1", r));
const PLATFORM = `http://127.0.0.1:${(platform.address() as any).port}/v1`;
after(async () => {
  for (const rid of [...harnessRuns.keys()]) abortRunCascade(rid);
  await Promise.allSettled([...harnessRuns.values()]);
  await app.close();
  await model.close();
  platform.closeAllConnections();
  platform.close();
  await teardownTestDb();
});

const sendInput = {
  type: "object",
  properties: {
    list_id: { type: "string" },
    subject: { type: "string", maxLength: 120 },
    preheader: { type: "string" },
    content: { type: "object", properties: { html: { type: "string" } } },
    from: { type: "object", properties: { name: { type: "string" }, email: { type: "string" } } },
    send_at: { type: "string" },
  },
  required: ["list_id", "subject"],
};
const preview = {
  component: "email",
  fields: { subject: "/subject", preheader: "/preheader", html: "/content/html", fromName: "/from/name", fromAddress: "/from/email", recipients: "lookup:list#/member_count", sendAt: "/send_at" },
  lookups: [{ id: "list", action: "get_list", input: { list_id: "/list_id" } }],
  impact: [
    { label: "收件人数", value: "lookup:list#/member_count", format: "count" },
    { label: "发送时间", value: "/send_at", format: "datetime" },
  ],
  editable: ["/subject", "/preheader", "/content/html", "/send_at"],
};
const actions = [
  { name: "get_list", title: "读取列表", description: "", method: "GET", path: "/lists/{list_id}", input: { type: "object", properties: { list_id: { type: "string" } }, required: ["list_id"] }, effect: "read" },
  { name: "send_campaign", title: "发送邮件", description: "", method: "POST", path: "/campaigns", input: sendInput, effect: "write", preview },
];
let slug = 0;
const integration = (over: any = {}) => ({ slug: `mail-${++slug}`, description: "", baseUrl: PLATFORM, auth: { type: "none" }, credentialScope: "workspace", headers: {}, actions, status: "ready", ...over });

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "pv-model", contextWindow: 16000, maxRetries: 0 }, "k");
const mail = await created("integration", "邮件平台", integration());
const agentOf = (over: any = {}) => created("agent", "发信 " + Math.random().toString(36).slice(2, 6), { prompt: "p", providerId: provider.id, model: "pv-model", integrationIds: [mail.id], memoryEnabled: false, status: "draft", ...over });
const sendTool = (tools: string[]) => tools.find((t) => t.endsWith("_send_campaign"));
const baseArgs = { list_id: "main", subject: "十月上新", preheader: "满 300 减 80", content: { html: "<p>hi</p>" }, from: { name: "Kumi", email: "news@example.com" }, send_at: "2026-10-10T09:00:00+08:00" };
let script: (i: ScriptInput) => any = () => ({ text: "好" });
model.setScript("pv-model", (i) => script(i));

async function startRun(agentId: string, args: unknown = baseArgs) {
  script = (i) => (i.toolResults.length ? { text: "已提交" } : { calls: [{ id: "call_send", name: sendTool, args }] });
  const s = await app.request("/sessions", "POST", { agentId });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "发邮件" });
  assert.equal(r.status, 201, r.text);
  return { sessionId: s.body.id as string, runId: r.body.runId as string };
}

test("纯函数：字段按参数 / lookup / 常量取值；改动路径；editable 前缀", () => {
  const out = resolvePreview(preview as any, baseArgs, { list: { ok: true, value: { member_count: 4200 } } });
  assert.equal(out.data.subject, "十月上新");
  assert.equal(out.data.recipients, 4200);
  assert.deepEqual(out.impact.map((i) => i.value), [4200, "2026-10-10T09:00:00+08:00"]);
  assert.deepEqual(out.fields, { subject: "/subject", preheader: "/preheader", html: "/content/html", fromName: "/from/name", fromAddress: "/from/email", sendAt: "/send_at" });
  const failed = resolvePreview(preview as any, baseArgs, { list: { ok: false } });
  assert.equal(failed.impact[0].failed, true);
  assert.deepEqual(changedPaths({ a: 1, b: { c: 2, d: [1, 2] } }, { a: 1, b: { c: 3, d: [1, 2, 3] }, e: 1 }), ["/b/c", "/b/d", "/e"]);
  assert.equal(withinEditable("/content/html", ["/content"]), true);
  assert.equal(withinEditable("/contents", ["/content"]), false);
});

test("保存时校验 preview：组件、Pointer、editable 在参数 schema 里、lookup 是同一集成的读操作", async () => {
  const bad = async (p: any, re: RegExp) => {
    const r = await app.request("/resources", "POST", { kind: "integration", name: "坏 " + slug, data: integration({ actions: [actions[0], { ...actions[1], preview: { ...preview, ...p } }] }) });
    assert.equal(r.status, 400, r.text);
    assert.match(r.body.error, re);
  };
  await bad({ component: "tiktok" }, /component|组件/);
  await bad({ editable: ["/nope"] }, /「\/nope」不在参数里/);
  await bad({ fields: { subject: "subject" } }, /「subject」/);
  await bad({ lookups: [{ id: "list", action: "send_campaign" }] }, /读操作/);
  await bad({ lookups: [{ id: "list", action: "missing" }] }, /missing/);
  await bad({ impact: [{ label: "x", value: "lookup:other#/a" }] }, /other/);
  const readWithPreview = await app.request("/resources", "POST", { kind: "integration", name: "读预览", data: integration({ actions: [{ ...actions[0], preview }] }) });
  assert.equal(readWithPreview.status, 400, "只有写操作能声明预览");
});

test("确认卡带预览：lookup 查出收件人数；存进 actions.preview；approval_required 带 preview", async () => {
  const agent = await agentOf();
  const { runId } = await startRun(agent.id);
  const run = await app.waitRun(runId, (r) => r.status === "awaiting_approval");
  const act = run.actions[0];
  assert.equal(act.kind, "approval");
  assert.equal(act.preview.component, "email");
  assert.equal(act.preview.data.subject, "十月上新");
  assert.equal(act.preview.data.recipients, 4200);
  assert.deepEqual(act.preview.impact[0], { label: "收件人数", value: 4200, format: "count" });
  assert.deepEqual(act.preview.editable, preview.editable);
  assert.equal(act.preview.schema.properties.subject.type, "string");
  assert.deepEqual(act.preview.warnings.map((w: any) => w.rule), ["email_unsubscribe_missing"]);
  // 运行状态改成 awaiting_approval 之前事件已入队，但写库是异步的：先等它落库
  const ev = (await eventsOfRun(runId, "approval_required"))[0];
  assert.equal(JSON.parse(ev.data).preview.component, "email");
  const audits = await findRows("audit", { action: "integration.call" });
  assert.ok(audits.some((a: any) => JSON.parse(a.detail).action === "get_list" && JSON.parse(a.detail).preview === true), "lookup 照常写审计");

  // 越界修改：from 不在 editable
  const out = await app.request(`/actions/${act.id}/decision`, "POST", { approved: true, args: { ...baseArgs, from: { name: "Evil", email: "x@y.z" } } });
  assert.equal(out.status, 400);
  assert.match(out.body.error, /只能修改预览里标出的内容/);
  // 不合 schema
  const schemaBad = await app.request(`/actions/${act.id}/decision`, "POST", { approved: true, args: { ...baseArgs, subject: "x".repeat(200) } });
  assert.equal(schemaBad.status, 400, schemaBad.text);
  // 合法修改
  const ok = await app.request(`/actions/${act.id}/decision`, "POST", { approved: true, args: { ...baseArgs, subject: "十月上新 · 限时三天", send_at: "2026-10-11T09:00:00+08:00" } });
  assert.equal(ok.status, 200, ok.text);
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  assert.equal(sent.at(-1).subject, "十月上新 · 限时三天", "平台收到的是改后的值");
  assert.equal(sent.at(-1).send_at, "2026-10-11T09:00:00+08:00");
  const row = done.actions[0];
  assert.equal(row.args.subject, "十月上新", "原参数仍在 args");
  assert.equal(row.editedArgs.subject, "十月上新 · 限时三天");
  const edit = (await findRows("audit", { action: "action.edit" }))[0];
  assert.deepEqual(JSON.parse(edit.detail).changes.map((c: any) => c.path), ["/send_at", "/subject"]);
  const decided = (await repo(Events).find({ where: { runId, type: "approval_decided" } })).map((e) => JSON.parse(e.data));
  assert.equal(decided[0].edited, true);
  // 结果前有修改说明（模型看到）
  const toolMsg = model.bodies.at(-1).messages.find((m: any) => m.role === "tool");
  assert.match(JSON.stringify(toolMsg.content), /用户在确认前修改了参数：send_at「2026-10-10T09:00:00\+08:00」→「2026-10-11T09:00:00\+08:00」；subject「十月上新」→「十月上新 · 限时三天」/);
});

test("lookup 失败不阻塞：影响面标「没能取到」，照样等确认", async () => {
  const agent = await agentOf();
  const { runId } = await startRun(agent.id, { ...baseArgs, list_id: "broken" });
  const run = await app.waitRun(runId, (r) => r.status === "awaiting_approval");
  assert.equal(run.actions[0].preview.impact[0].failed, true);
  assert.ok(run.actions[0].preview.lookupErrors?.length);
  await app.request(`/actions/${run.actions[0].id}/decision`, "POST", { approved: false, reason: "不发" });
  await app.waitRun(runId);
});

test("Solo 下不等人，但预览照样存档", async () => {
  const agent = await agentOf({ soloMode: true });
  const { runId } = await startRun(agent.id);
  const done = await app.waitRun(runId);
  assert.equal(done.actions[0].decidedBy, "solo");
  assert.equal(done.actions[0].preview.data.subject, "十月上新");
});

test("崩溃重放：已批准且改过参数的调用，钩子返回 editedArgs（不能退回原参数）", async () => {
  const { createApprovalHook, computeActionId } = await import("../server/engine/approval.ts");
  const { insertRow } = await import("./helpers/db.ts");
  const agent = await agentOf();
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const runId = "run_replay_1";
  await insertRow("runs", { id: runId, workspaceId: app.workspace, sessionId: s.body.id, status: "running", mode: "live", snapshot: "{}", createdAt: Date.now() });
  const args = { ...baseArgs } as any;
  const id = computeActionId(runId, "call_r", "int_x_send_campaign", args);
  const edited = { ...baseArgs, subject: "改过的" };
  await insertRow("actions", { id, workspaceId: app.workspace, runId, toolCallId: "call_r", name: "发送邮件", args: JSON.stringify(args), status: "approved", result: null, createdAt: Date.now(), updatedAt: Date.now(), decidedBy: "u", kind: "approval", editedArgs: JSON.stringify(edited) });
  const { resource } = await import("../server/store");
  const ctx = { workspaceId: app.workspace, userId: (await app.request("/bootstrap")).body.user.id, role: "owner" as const };
  const hook = createApprovalHook(async () => ({ ctx, agent: await resource(ctx, agent.id, "agent"), needsApproval: () => true, labelFor: (n: string) => n }));
  const out = await hook.handler({ lane: "main", runId, toolCallId: "call_r", toolName: "int_x_send_campaign", args } as any, {} as any);
  assert.deepEqual(out, { args: edited });
});
