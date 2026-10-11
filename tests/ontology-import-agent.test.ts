// Agent 的上传导入（计划 §F.2，M2-10）：脚本化模型端到端。三库都跑。
// - 缺内部数据 → list_import_files（会话附件、资产库表格、能导入的类型）→ preview_import（建议的映射、计数、出错的行）
//   → import_objects 确认卡（对应关系可改、计数）→ 修改后执行（跳过一列）→ 写入 → 马上能查到（query_objects）；
// - 含个人信息：免确认名单不放行（必须由人确认），确认卡上有同意书；所有者确认即同意（写同意记录），读出打码；
// - 不是所有者：导入挂起、通知所有者，结果照实写「等所有者同意」；
// - 拒绝：不写入；映射有问题：确认卡不发，原因交给模型；没绑定本体的 Agent 没有这些工具。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import type { OntologyDef } from "../shared/ontology/types.ts";

await setupTestDb("ontology-import-agent");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships, OntoConsents, OntoObjects, Notifications } = await import("../server/db/entities.ts");
const { saveDraft, getOntology } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const { grantConsent, revokeConsent } = await import("../server/ontology/consents.ts");

const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" });
const owner = { workspaceId: ws, userId: ownerRow!.userId, role: "owner" as const };

const def = {
  types: [
    {
      name: "marketing_initiative", title: "营销活动", kind: "entity", origin: "native", storage: "stored", primaryKey: ["code"], titleProperty: "name",
      properties: [
        { name: "code", title: "编号", type: "identifier" },
        { name: "name", title: "名称", type: "text", required: true },
        { name: "start_date", title: "开始日期", type: "date" },
        { name: "end_date", title: "结束日期", type: "date" },
        { name: "budget", title: "预算", type: "currency", currency: "CNY" },
      ],
    },
    {
      name: "influencer", title: "达人", kind: "entity", origin: "native", storage: "stored", primaryKey: ["handle"], titleProperty: "nickname",
      properties: [
        { name: "handle", title: "账号", type: "identifier" },
        { name: "nickname", title: "昵称", type: "text", required: true },
        { name: "email", title: "邮箱", type: "email", pii: "contact" },
        { name: "wechat", title: "微信", type: "text", pii: "contact" },
      ],
    },
  ],
  links: [],
  constraints: [{ name: "dates_ordered", on: "marketing_initiative", check: "end_date == null || end_date >= start_date", severity: "error", message: "结束日期不能早于开始日期" }],
  guidance: [],
  measures: [],
  metrics: [],
  actions: [],
} as unknown as OntologyDef;
const core = await getOntology(owner, "core");
const typeConsent = await grantConsent(owner, { kind: "type", ontologyId: core.id, type: "influencer", typeTitle: "达人", properties: ["email", "wechat"] }, []);
await saveDraft(owner, "core", { definition: def, expectedDraftHash: core.data.draftHash });
await publish(owner, "core");
// 发布用的类型级同意撤回（还没有数据）：已经被同意覆盖的列导入时不再问，下面要测的是导入时的同意
await revokeConsent(owner, typeConsent.id);
const coreId = core.id;

const created = async (kind: string, name: string, data: unknown, secret?: string, as?: { cookie: string }) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) }, as);
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "imp-model", contextWindow: 32000, maxRetries: 0 }, "k");
const agentOf = (name: string, extra: Record<string, unknown> = {}, as?: { cookie: string }, providerId = provider.id) => created("agent", name, { prompt: "你是营销数据助手", providerId, model: "imp-model", memoryEnabled: false, status: "draft", ontology: { ids: [coreId], actions: [] }, ...extra }, undefined, as);

let script: (i: ScriptInput) => any = () => ({ text: "好的" });
model.setScript("imp-model", (i) => script(i));

async function startWithFile(agentId: string, input: string, file: { name: string; text: string }, as?: { cookie: string }) {
  const s = await app.request("/sessions", "POST", { agentId }, as);
  assert.equal(s.status, 201, s.text);
  const up = await fetch(app.base + `/api/sessions/${s.body.id}/uploads?name=${encodeURIComponent(file.name)}`, {
    method: "POST",
    headers: { cookie: as?.cookie ?? app.cookie, "x-workspace-id": ws, "content-type": "text/csv", origin: app.base },
    body: file.text,
  });
  assert.equal(up.status, 201);
  const upload = await up.json();
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input, attachments: [upload.id] }, as);
  assert.equal(r.status, 201, r.text);
  return { sessionId: s.body.id as string, runId: r.body.runId as string, uploadId: upload.id as string };
}
async function pollRun(runId: string, done: (r: any) => boolean, as?: { cookie: string }) {
  for (let n = 0; n < 600; n++) {
    const r = await app.request("/runs/" + runId, "GET", undefined, as);
    if (r.status !== 200) throw new Error(r.text);
    if (done(r.body)) return r.body;
    await new Promise((res) => setTimeout(res, 20));
  }
  throw new Error("运行没有到达预期状态");
}
const waiting = (runId: string, as?: { cookie: string }) => pollRun(runId, (r) => r.status === "awaiting_approval" || !["running"].includes(r.status), as);
const messagesOf = async (sessionId: string, as?: { cookie: string }) => (await app.request(`/sessions/${sessionId}`, "GET", undefined, as)).body.messages as any[];
const resultOf = (messages: any[], callId: string) => messages.find((m) => m.role === "toolResult" && m.data.toolCallId === callId)?.data;
const textOf = (data: any) => (data?.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n");
const jsonOf = (content: string) => JSON.parse(content.replace(/^\[step:[^\]]+\]\s*/, "").replace(/^[^{]*/, ""));

const CAMPAIGNS = "编号,活动名称,开始日期,结束日期,预算,负责人\nd11,双 11,2026-11-01,2026-11-11,\"50,000\",小王\n618,年中大促,2026-06-01,2026-06-18,30000,小李\nbad,倒过来的,2026-12-10,2026-12-01,1,小张\n";

test("上传 → 列出文件 → 预览映射 → 确认卡（改对应关系）→ 导入 → 马上能查到", async () => {
  const agent = await agentOf("活动数据助手");
  let tools: string[] = [];
  let listed: any = null;
  let previewed: any = null;
  let uploadId = "";
  script = (i) => {
    const n = i.toolResults.length;
    if (n === 0) {
      tools = i.tools;
      return { calls: [{ id: "c_list", name: "list_import_files", args: {} }] };
    }
    if (n === 1) {
      listed = jsonOf(i.toolResults[0].content);
      uploadId = listed.attachments[0].id;
      return { calls: [{ id: "c_prev", name: "preview_import", args: { file: uploadId, type: "marketing_initiative" } }] };
    }
    if (n === 2) {
      previewed = jsonOf(i.toolResults[1].content);
      return { calls: [{ id: "c_imp", name: "import_objects", args: previewed.importArgs }] };
    }
    if (n === 3) return { calls: [{ id: "c_q", name: "query_objects", args: { type: "marketing_initiative" } }] };
    return { text: "已导入 2 个营销活动，1 行日期倒过来没导入。" };
  };
  const { sessionId, runId } = await startWithFile(agent.id, "本体里缺营销活动清单，我上传了，帮我导进去", { name: "营销活动.csv", text: CAMPAIGNS });
  const w = await waiting(runId);
  assert.equal(w.status, "awaiting_approval", w.error);
  assert.ok(["list_import_files", "preview_import", "import_objects"].every((t) => tools.includes(t)), tools.join(","));
  // 列出：会话附件、能导入的类型
  assert.equal(listed.attachments[0].name, "营销活动.csv");
  assert.deepEqual(listed.types.map((t: any) => t.name), ["influencer", "marketing_initiative"]);
  // 预览：建议的映射、计数、出错的行
  assert.equal(previewed.mapping["活动名称"], "name");
  assert.equal(previewed.mapping["负责人"], null);
  assert.deepEqual(previewed.counts, { create: 2, update: 0, unchanged: 0, skip: 0, error: 1 });
  assert.match(previewed.errors[0], /第 4 行：结束日期不能早于开始日期/);
  assert.equal(previewed.personalInfo, null);
  // 确认卡：对应关系可改、计数
  const act = w.actions[0];
  assert.equal(act.name, "导入数据");
  const p = act.preview;
  assert.equal(p.data.ontologyImport.type, "营销活动");
  assert.deepEqual(p.data.ontologyImport.counts, previewed.counts);
  assert.ok(p.editable.includes("/mapping/预算"));
  assert.equal(p.data.ontologyImport.pii, null);
  // 修改后执行：预算这一列不导入
  const args = JSON.parse(JSON.stringify(act.args));
  args.mapping["预算"] = "";
  const d = await app.request(`/actions/${act.id}/decision`, "POST", { approved: true, args });
  assert.equal(d.status, 200, d.text);
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  const messages = await messagesOf(sessionId);
  const out = jsonOf(textOf(resultOf(messages, "c_imp")));
  assert.equal(out.status, "done");
  assert.deepEqual(out.counts, { create: 2, update: 0, unchanged: 0, skip: 0, error: 1 });
  assert.equal(out.dataStatus, "有数据");
  const q = jsonOf(textOf(resultOf(messages, "c_q")));
  const d11 = q.rows.find((r: any) => r.code === "d11");
  assert.equal(d11.name, "双 11");
  assert.equal(d11.budget, null, "改过的对应关系生效：预算没导入");
});

test("映射有问题：确认卡不发，原因交给模型；拒绝确认：不写入", async () => {
  const agent = await agentOf("活动数据助手 2");
  let refused = "";
  script = (i) => {
    const n = i.toolResults.length;
    const file = (i.messages ?? []).length ? undefined : undefined;
    void file;
    if (n === 0) return { calls: [{ id: "c_l", name: "list_import_files", args: {} }] };
    if (n === 1) {
      const up = jsonOf(i.toolResults[0].content).attachments[0].id;
      return { calls: [{ id: "c_bad", name: "import_objects", args: { file: up, type: "marketing_initiative", mapping: { 活动名称: "name" } } }] };
    }
    if (n === 2) {
      refused = i.toolResults[1].content;
      const up = jsonOf(i.toolResults[0].content).attachments[0].id;
      return { calls: [{ id: "c_ok", name: "import_objects", args: { file: up, type: "marketing_initiative", mapping: { 编号: "code", 活动名称: "name" } } }] };
    }
    return { text: "好" };
  };
  const before = await repo(OntoObjects).count({ where: { workspaceId: ws, type: "marketing_initiative" } });
  const { sessionId, runId } = await startWithFile(agent.id, "导入", { name: "新活动.csv", text: "编号,活动名称\nn1,新活动\n" });
  const w = await waiting(runId);
  assert.equal(w.status, "awaiting_approval", w.error);
  assert.match(refused, /导入不能执行[\s\S]*「编号」是必填的/);
  assert.equal(w.actions.length, 1);
  await app.request(`/actions/${w.actions[0].id}/decision`, "POST", { approved: false, reason: "先不导" });
  await app.waitRun(runId);
  assert.match(textOf(resultOf(await messagesOf(sessionId), "c_ok")), /先不导/);
  assert.equal(await repo(OntoObjects).count({ where: { workspaceId: ws, type: "marketing_initiative" } }), before);
});

test("含个人信息：免确认名单也要人确认，确认卡上有同意书；所有者确认即同意，读出打码", async () => {
  const agent = await agentOf("达人助手", { autoApprove: ["import_objects"] });
  script = (i) => {
    const n = i.toolResults.length;
    if (n === 0) return { calls: [{ id: "c_l", name: "list_import_files", args: {} }] };
    if (n === 1) return { calls: [{ id: "c_p", name: "preview_import", args: { file: jsonOf(i.toolResults[0].content).attachments[0].id, type: "influencer" } }] };
    if (n === 2) return { calls: [{ id: "c_i", name: "import_objects", args: jsonOf(i.toolResults[1].content).importArgs }] };
    if (n === 3) return { calls: [{ id: "c_q", name: "query_objects", args: { type: "influencer" } }] };
    return { text: "好" };
  };
  const consents = await repo(OntoConsents).count({ where: { workspaceId: ws } });
  const { sessionId, runId } = await startWithFile(agent.id, "导入达人名单", { name: "达人.csv", text: "账号,昵称,邮箱\nk1,小美,mei@example.com\n" });
  const w = await waiting(runId);
  assert.equal(w.status, "awaiting_approval", "含个人信息：名单不放行");
  const prev = jsonOf(textOf(resultOf(await messagesOf(sessionId), "c_p")));
  assert.equal(prev.personalInfo.columns[0].level, "contact");
  assert.equal(prev.preview[0].value.email, "m***@example.com");
  const pii = w.actions[0].preview.data.ontologyImport.pii;
  assert.equal(pii.owner, true);
  assert.ok(pii.text.some((x: any) => /Agent 只能看到打码后的值/.test(x.key)));
  await app.request(`/actions/${w.actions[0].id}/decision`, "POST", { approved: true });
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  const messages = await messagesOf(sessionId);
  assert.equal(jsonOf(textOf(resultOf(messages, "c_i"))).status, "done");
  assert.equal(await repo(OntoConsents).count({ where: { workspaceId: ws } }), consents + 1, "所有者确认即同意");
  const q = jsonOf(textOf(resultOf(messages, "c_q")));
  assert.equal(q.rows[0].email, "m***@example.com", "Agent 只看到打码后的值");
  for (const id of ["c_p", "c_i", "c_q"]) assert.ok(!textOf(resultOf(messages, id)).includes("mei@example.com"), `${id}：工具结果里没有原值`);
});

test("不是所有者：导入挂起、通知所有者，结果写明等所有者同意", async () => {
  const editor = await app.addMember("editor", "editor-x" as "editor");
  const agent = await agentOf("达人助手 2");
  const pub = await app.request(`/agents/${agent.id}/publish`, "POST", {});
  assert.equal(pub.status, 200, pub.text);
  script = (i) => {
    const n = i.toolResults.length;
    if (n === 0) return { calls: [{ id: "c_l", name: "list_import_files", args: {} }] };
    if (n === 1) return { calls: [{ id: "c_p", name: "preview_import", args: { file: jsonOf(i.toolResults[0].content).attachments[0].id, type: "influencer" } }] };
    if (n === 2) return { calls: [{ id: "c_i", name: "import_objects", args: jsonOf(i.toolResults[1].content).importArgs }] };
    return { text: "已请所有者确认" };
  };
  const { sessionId, runId } = await startWithFile(agent.id, "导入达人名单", { name: "达人2.csv", text: "账号,昵称,微信\nk2,阿强,qiang_wx\n" }, editor);
  const w = await waiting(runId, editor);
  assert.equal(w.status, "awaiting_approval", w.error);
  assert.equal(w.actions[0].preview.data.ontologyImport.pii.owner, false);
  await app.request(`/actions/${w.actions[0].id}/decision`, "POST", { approved: true }, editor);
  const done = await pollRun(runId, (r) => !["running", "awaiting_approval"].includes(r.status), editor);
  assert.equal(done.status, "completed", done.error);
  const out = jsonOf(textOf(resultOf(await messagesOf(sessionId, editor), "c_i")));
  assert.equal(out.status, "pending_consent");
  assert.match(out.note, /已通知工作空间所有者确认/);
  assert.equal(await repo(OntoObjects).count({ where: { workspaceId: ws, type: "influencer", key: "k2" } }), 0);
  const notes = await repo(Notifications).find({ where: { workspaceId: ws, userId: owner.userId, kind: "setup_request" } });
  assert.ok(notes.some((n) => JSON.parse(n.data).importId === out.importId));
});

test("没绑定本体的 Agent 没有导入工具", async () => {
  const agent = await created("agent", "普通助手", { prompt: "你好", providerId: provider.id, model: "imp-model", memoryEnabled: false, status: "draft" });
  let tools: string[] = [];
  script = (i) => ((tools = i.tools), { text: "好" });
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "hi" });
  await app.waitRun(r.body.runId);
  assert.ok(tools.length > 0 && !tools.includes("import_objects") && !tools.includes("preview_import"), tools.join(","));
});
