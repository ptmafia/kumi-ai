// 本体内部动作（计划 M1-8，设计 §1.6）：脚本化模型端到端。
// - 「双 11」不限定 type 解析：唯一精确命中（confident），直接用；
// - 违反 error 验证规则：预览时就拦下（不发确认卡），模型拿到原因；改正后重试 → 确认卡（diff 前后对比、可改的参数）；
// - 修改后执行：改了参数会重新检查——改对了写入（版本 origin = action、审计 ontology.action），改错了拒绝执行；
// - 拒绝：不写入；
// - approval.when 为真：免确认名单不放行（必须确认），确认卡写 note 与 warn 验证规则；为假时照名单自动执行；
// - 权限撤销（Agent 不再选这个动作 / 不再绑定本体）：确认后执行 403；
// - link：一次把多个广告活动归到营销活动，确认卡列出要关联的对象。三库都跑。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { startFakePlatforms, seedDouble11, metaCampaignId, META_PROMO } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore } from "./helpers/ontology-live.ts";

await setupTestDb("ontology-actions");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const model = await startScriptedModel();
const app = await startApp();
const fake = await startFakePlatforms();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await fake.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships, Audit, OntoObjectVersions, OntoLinks } = await import("../server/db/entities.ts");
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { insertObject, getObject } = await import("../server/ontology/objects.ts");
const { objectId } = await import("../shared/ontology/ids.ts");

const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" });
const ctx = { workspaceId: ws, userId: ownerRow!.userId, role: "owner" as const };
await addFakeIntegrations(ctx, fake);
const coreId = await publishDtcCore(ctx, (def) => {
  def.constraints.push({ name: "budget_cap", on: "marketing_initiative", check: "budget == null || budget <= 8000", severity: "warn", message: "预算超过 8000，记得报备" } as never);
  def.actions = [
    {
      name: "set_dates",
      title: "改活动日期",
      on: "marketing_initiative",
      kind: "internal",
      op: "update",
      parameters: { type: "object", properties: { start_date: { type: "string", title: "开始日期" }, end_date: { type: "string", title: "结束日期" } }, required: ["start_date", "end_date"] },
    },
    {
      name: "set_budget",
      title: "改预算",
      on: "marketing_initiative",
      kind: "internal",
      op: "update",
      parameters: { type: "object", properties: { amount: { type: "number", title: "预算" } }, required: ["amount"] },
      effects: [{ set: { budget: "{{params.amount}}" } }],
      approval: { when: "params.amount > 10000", note: "预算超过 1 万，必须由你确认" },
    },
    { name: "tag_campaigns", title: "把广告活动归到营销活动", on: "marketing_initiative", kind: "internal", op: "link", link: "initiative_campaigns", parameters: { type: "object", properties: {} } },
    { name: "untag_campaigns", title: "把广告活动移出营销活动", on: "marketing_initiative", kind: "internal", op: "unlink", link: "initiative_campaigns", parameters: { type: "object", properties: {} } },
    {
      name: "create_initiative",
      title: "新建营销活动",
      on: "marketing_initiative",
      kind: "internal",
      op: "create",
      parameters: { type: "object", properties: { code: { type: "string", title: "编号" }, name: { type: "string", title: "名称" }, start_date: { type: "string" }, end_date: { type: "string" } }, required: ["code", "name"] },
    },
    { name: "remove_initiative", title: "删除营销活动", on: "marketing_initiative", kind: "internal", op: "delete", parameters: { type: "object", properties: {} }, preconditions: ["budget == null"] },
  ] as never;
});
seedDouble11(fake);
const rt = await loadRuntime(ctx, { ids: [coreId] });
const { object: d11 } = await insertObject(ctx, rt, "marketing_initiative", { code: "d11", name: "双 11", start_date: "2026-11-01", end_date: "2026-11-11", budget: 5000 });
const campaignOid = (id: string) => objectId(ws, "campaign", `meta|${metaCampaignId(id)}`);

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "act-model", contextWindow: 32000, maxRetries: 0 }, "k");
const ALL = ["set_dates", "set_budget", "tag_campaigns"];
const agentOf = (name: string, extra: Record<string, unknown> = {}, actions = ALL) =>
  created("agent", name, { prompt: "你是活动运营助手", providerId: provider.id, model: "act-model", memoryEnabled: false, status: "draft", ontology: { ids: [coreId], actions }, ...extra });

let script: (i: ScriptInput) => any = () => ({ text: "好的" });
model.setScript("act-model", (i) => script(i));

async function start(agentId: string, input: string) {
  const s = await app.request("/sessions", "POST", { agentId });
  assert.equal(s.status, 201, s.text);
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  return { sessionId: s.body.id as string, runId: r.body.runId as string };
}
const waiting = (runId: string) => app.waitRun(runId, (r) => r.status === "awaiting_approval" || !["running"].includes(r.status));
const messagesOf = async (sessionId: string) => (await app.request(`/sessions/${sessionId}`, "GET")).body.messages as any[];
const resultOf = (messages: any[], callId: string) => messages.find((m) => m.role === "toolResult" && m.data.toolCallId === callId)?.data;
const textOf = (data: any) => (data?.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n");
const jsonOf = (content: string) => JSON.parse(content.replace(/^\[step:[^\]]+\]\s*/, ""));
const current = async () => (await getObject(ctx, await loadRuntime(ctx, { ids: [coreId] }), d11._oid))!;

test("「双 11」不限定类型：唯一精确命中，直接用；违反验证规则预览时就拦下，改正后确认卡有前后对比；修改后执行重新检查并写入", async () => {
  const agent = await agentOf("活动助手");
  let tools: string[] = [];
  let resolved: any = null;
  let refused = "";
  script = (i) => {
    const n = i.toolResults.length;
    if (n === 0) {
      tools = i.tools;
      return { calls: [{ id: "c_r", name: "resolve_entity", args: { text: "双 11" } }] };
    }
    if (n === 1) {
      resolved = jsonOf(i.toolResults[0].content);
      return { calls: [{ id: "c_bad", name: "onto_set_dates", args: { object: resolved.candidates[0]._oid, params: { start_date: "2026-11-11", end_date: "2026-11-01" } } }] };
    }
    if (n === 2) {
      refused = i.toolResults[1].content;
      return { calls: [{ id: "c_ok", name: "onto_set_dates", args: { object: resolved.candidates[0]._oid, params: { start_date: "2026-11-01", end_date: "2026-11-15" } } }] };
    }
    return { text: "已把「双 11」的结束日期改好了。" };
  };
  const { sessionId, runId } = await start(agent.id, "把双 11 的结束日期延到 11 月 15 日");
  const w = await waiting(runId);
  assert.equal(w.status, "awaiting_approval", w.error);
  assert.ok(["onto_set_dates", "onto_set_budget", "onto_tag_campaigns"].every((t) => tools.includes(t)), tools.join(","));
  // 解析：唯一精确命中
  assert.equal(resolved.confident, true);
  assert.equal(resolved.candidates[0]._oid, d11._oid);
  assert.equal(resolved.candidates[0].typeTitle, "营销活动");
  assert.equal(resolved.coverage, "full");
  assert.match(resolved.note, /is the one: use its _oid directly/);
  // 违反 error 验证规则：没发确认卡，原因给模型
  assert.match(refused, /不能执行[\s\S]*结束日期不能早于开始日期/);
  assert.equal(w.actions.length, 1, "只有改正后的那次要确认");
  const act = w.actions[0];
  assert.equal(act.name, "本体动作 · 改活动日期");
  const preview = act.preview;
  assert.equal(preview.component, "diff");
  assert.deepEqual(preview.data.rows, [{ label: "结束日期", before: "2026-11-11", after: "2026-11-15" }]);
  assert.equal(preview.data.ontologyAction.object.title, "双 11");
  assert.equal(preview.data.ontologyAction.typeTitle, "营销活动");
  assert.deepEqual(preview.editable, ["/params/start_date", "/params/end_date"]);
  assert.deepEqual(preview.data.rowParams, { "0": "/params/end_date" });
  // 修改后执行：改成 11-20，执行时重新检查通过
  const args = JSON.parse(JSON.stringify(act.args));
  args.params.end_date = "2026-11-20";
  const d = await app.request(`/actions/${act.id}/decision`, "POST", { approved: true, args });
  assert.equal(d.status, 200, d.text);
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  const messages = await messagesOf(sessionId);
  const out = resultOf(messages, "c_ok");
  assert.equal(out.isError, false, textOf(out));
  const body = jsonOf(textOf(out).replace(/^[\s\S]*?(\{)/, "$1"));
  assert.equal(body.ok, true);
  assert.equal((await current()).end_date, "2026-11-20");
  // 版本记录：来自动作；审计 ontology.action
  const versions = await repo(OntoObjectVersions).find({ where: { workspaceId: ws, objectId: d11._oid }, order: { version: "ASC" } });
  const last = versions[versions.length - 1];
  assert.equal(last.origin, "action");
  assert.equal(JSON.parse(last.diff).via.action, "set_dates");
  const audit = await repo(Audit).find({ where: { workspaceId: ws, action: "ontology.action" } });
  assert.equal(audit.length, 1);
  assert.equal(JSON.parse(audit[0].detail).action, "set_dates");
  assert.deepEqual(JSON.parse(audit[0].detail).result.changes, ["end_date"]);
});

test("修改后执行改成违反验证规则：执行时重新检查、拒绝；拒绝确认：不写入", async () => {
  const agent = await agentOf("活动助手 2");
  const call = (id: string, end: string) => ({ calls: [{ id, name: "onto_set_dates", args: { object: d11._oid, params: { start_date: "2026-11-01", end_date: end } } }] });
  script = (i) => (i.toolResults.length === 0 ? call("c_e1", "2026-11-25") : { text: "好" });
  const before = await current();
  const a = await start(agent.id, "改日期");
  const w = await waiting(a.runId);
  const args = JSON.parse(JSON.stringify(w.actions[0].args));
  args.params.end_date = "2026-10-01";
  await app.request(`/actions/${w.actions[0].id}/decision`, "POST", { approved: true, args });
  await app.waitRun(a.runId);
  const r1 = resultOf(await messagesOf(a.sessionId), "c_e1");
  assert.equal(r1.isError, true);
  assert.match(textOf(r1), /这次没有执行[\s\S]*结束日期不能早于开始日期/);
  assert.equal((await current()).end_date, before.end_date);
  assert.equal((await current())._version, before._version);

  script = (i) => (i.toolResults.length === 0 ? call("c_e2", "2026-11-30") : { text: "好" });
  const b = await start(agent.id, "改日期");
  const w2 = await waiting(b.runId);
  await app.request(`/actions/${w2.actions[0].id}/decision`, "POST", { approved: false, reason: "先不改" });
  await app.waitRun(b.runId);
  const r2 = resultOf(await messagesOf(b.sessionId), "c_e2");
  assert.equal(r2.isError, true);
  assert.match(textOf(r2), /先不改/);
  assert.equal((await current()).end_date, before.end_date);
});

test("approval.when 为真：免确认名单不放行，确认卡写 note 与 warn 验证规则；为假时照名单自动执行", async () => {
  const agent = await agentOf("预算助手", { autoApprove: ["onto_set_budget"] });
  script = (i) => (i.toolResults.length === 0 ? { calls: [{ id: "c_b1", name: "onto_set_budget", args: { object: d11._oid, params: { amount: 6000 } } }] } : { text: "好" });
  const a = await start(agent.id, "预算改成 6000");
  const done = await app.waitRun(a.runId);
  assert.equal(done.status, "completed", done.error);
  assert.equal(done.actions[0].decidedBy, "auto");
  assert.equal((await current()).budget, 6000);

  script = (i) => (i.toolResults.length === 0 ? { calls: [{ id: "c_b2", name: "onto_set_budget", args: { object: d11._oid, params: { amount: 20000 } } }] } : { text: "好" });
  const b = await start(agent.id, "预算改成 2 万");
  const w = await waiting(b.runId);
  assert.equal(w.status, "awaiting_approval", "强制确认：名单不放行");
  const p = w.actions[0].preview;
  assert.equal(p.data.ontologyAction.forcedNote, "预算超过 1 万，必须由你确认");
  // 验证规则的提醒是本体作者写的（author）：界面原样显示；Kumi 自己的提醒是源文案 + 参数，界面翻译
  assert.deepEqual(p.data.ontologyAction.warnings, [{ message: "预算超过 8000，记得报备", author: true }]);
  assert.deepEqual(p.data.rows, [{ label: "预算", before: 6000, after: 20000 }]);
  assert.deepEqual(p.data.rowParams, { "0": "/params/amount" });
  await app.request(`/actions/${w.actions[0].id}/decision`, "POST", { approved: true });
  assert.equal((await app.waitRun(b.runId)).status, "completed");
  assert.equal((await current()).budget, 20000);
  const out = jsonOf(textOf(resultOf(await messagesOf(b.sessionId), "c_b2")));
  assert.deepEqual(out.warnings, ["预算超过 8000，记得报备"]);
});

test("权限撤销：确认期间 Agent 不再选这个动作 → 403；不再绑定本体 → 403", async () => {
  const agent = await agentOf("撤销测试");
  script = (i) => (i.toolResults.length === 0 ? { calls: [{ id: "c_rv", name: "onto_set_budget", args: { object: d11._oid, params: { amount: 3000 } } }] } : { text: "好" });
  const before = (await current()).budget;
  for (const revoke of [{ ids: [coreId], actions: ["set_dates"] }, { ids: [], actions: [] }]) {
    const a = await start(agent.id, "预算改成 3000");
    const w = await waiting(a.runId);
    assert.equal(w.status, "awaiting_approval");
    const full = (await app.request(`/resources/${agent.id}`, "GET")).body;
    const put = await app.request(`/resources/${agent.id}`, "PUT", { kind: "agent", name: full.name, data: { ...full.data, ontology: revoke } });
    assert.equal(put.status, 200, put.text);
    await app.request(`/actions/${w.actions[0].id}/decision`, "POST", { approved: true });
    await app.waitRun(a.runId);
    const r = resultOf(await messagesOf(a.sessionId), "c_rv");
    assert.equal(r.isError, true);
    assert.match(textOf(r), revoke.ids.length ? /已经不能执行动作「set_budget」/ : /不再绑定本体/);
    assert.equal((await current()).budget, before);
    // 恢复
    await app.request(`/resources/${agent.id}`, "PUT", { kind: "agent", name: full.name, data: { ...full.data, ontology: { ids: [coreId], actions: ALL } } });
  }
});

test("link：把 3 个广告活动归到营销活动，确认卡列出要关联的对象（实时取标题），执行后关系建好", async () => {
  const agent = await agentOf("归类助手");
  const ids = META_PROMO.slice(0, 3).map(campaignOid);
  script = (i) => (i.toolResults.length === 0 ? { calls: [{ id: "c_l", name: "onto_tag_campaigns", args: { object: d11._oid, toIds: ids } }] } : { text: "好" });
  const a = await start(agent.id, "把 m1-m3 归到双 11");
  const w = await waiting(a.runId);
  const p = w.actions[0].preview;
  assert.deepEqual(p.data.rows, []);
  assert.deepEqual(p.data.ontologyAction.link, { name: "initiative_campaigns", title: "包含" });
  assert.deepEqual(p.data.ontologyAction.linksAdded.map((x: any) => x.title), ["双11 Meta m1", "双11 Meta m2", "双11 Meta m3"]);
  await app.request(`/actions/${w.actions[0].id}/decision`, "POST", { approved: true });
  assert.equal((await app.waitRun(a.runId)).status, "completed");
  const rows = await repo(OntoLinks).find({ where: { workspaceId: ws, link: "initiative_campaigns", fromId: d11._oid } });
  assert.deepEqual(rows.filter((r) => !r.deletedAt).map((r) => r.toId).sort(), [...ids].sort());
  assert.equal(JSON.parse(rows[0].evidence).via.action, "tag_campaigns");
});

test("create / unlink / delete：免确认名单里直接执行；前置条件不满足时预览就拦下", async () => {
  const agent = await agentOf("全能助手", { autoApprove: ["onto_create_initiative", "onto_untag_campaigns", "onto_remove_initiative"] }, [...ALL, "untag_campaigns", "create_initiative", "remove_initiative"]);
  const first = campaignOid(META_PROMO[0]);
  let created: any = null;
  script = (i) => {
    const n = i.toolResults.length;
    if (n === 0) return { calls: [{ id: "c_c", name: "onto_create_initiative", args: { params: { code: "x618", name: "618 年中", start_date: "2026-06-01", end_date: "2026-06-18" } } }] };
    if (n === 1) {
      created = jsonOf(i.toolResults[0].content);
      return { calls: [{ id: "c_u", name: "onto_untag_campaigns", args: { object: d11._oid, toIds: [first] } }] };
    }
    if (n === 2) return { calls: [{ id: "c_d1", name: "onto_remove_initiative", args: { object: d11._oid } }] };
    if (n === 3) return { calls: [{ id: "c_d2", name: "onto_remove_initiative", args: { object: created.object._oid } }] };
    return { text: "好" };
  };
  const a = await start(agent.id, "建 618、把 m1 移出双 11、删掉没预算的活动");
  const done = await app.waitRun(a.runId);
  assert.equal(done.status, "completed", done.error);
  const messages = await messagesOf(a.sessionId);
  assert.equal(created.ok, true);
  assert.equal(created.object.name, "618 年中");
  assert.equal(created.objectTitle, "618 年中");
  const u = jsonOf(textOf(resultOf(messages, "c_u")));
  assert.deepEqual(u.linksRemoved.map((x: any) => x.title), ["双11 Meta m1"]);
  const alive = await repo(OntoLinks).find({ where: { workspaceId: ws, link: "initiative_campaigns", fromId: d11._oid } });
  assert.ok(!alive.some((r) => r.toId === first && !r.deletedAt));
  // 双 11 有预算：前置条件不满足，没发确认、没删
  const d1 = resultOf(messages, "c_d1");
  assert.equal(d1.isError, true);
  assert.match(textOf(d1), /不满足前置条件：budget == null/);
  assert.ok(await current());
  const d2 = jsonOf(textOf(resultOf(messages, "c_d2")));
  assert.equal(d2.object.deleted, true);
  assert.equal(done.actions.filter((x: any) => x.decidedBy === "auto").length, 3);
});

test("打开动作（P1 N3）：Agent 没选的动作，运行者是 Agent 的编辑者时出 enable_ontology_action；确认卡一句话，确认后写进 Agent 配置、这次运行里马上能用；不是编辑者时没有这个工具", async () => {
  const agent = await agentOf("只能改日期", {}, ["set_dates"]);
  let firstTools: string[] = [];
  let laterTools: string[] = [];
  script = (i) => {
    const n = i.toolResults.length;
    if (n === 0) {
      firstTools = i.tools;
      return { calls: [{ id: "c_en", name: "enable_ontology_action", args: { action: "set_budget" } }] };
    }
    if (n === 1) {
      laterTools = i.tools;
      return { calls: [{ id: "c_bud", name: "onto_set_budget", args: { object: d11._oid, params: { amount: 7000 } } }] };
    }
    return { text: "改好了" };
  };
  const { sessionId, runId } = await start(agent.id, "预算改成 7000");
  const w = await waiting(runId);
  assert.equal(w.status, "awaiting_approval", w.error);
  assert.ok(firstTools.includes("enable_ontology_action") && !firstTools.includes("onto_set_budget"), firstTools.join(","));
  const card = w.actions[0];
  assert.equal(card.preview.component, "ontology_enable_action");
  assert.deepEqual(card.preview.data, { agentName: "只能改日期", actionTitle: "改预算", action: "set_budget" });
  await app.request(`/actions/${card.id}/decision`, "POST", { approved: true });
  // 打开后同一次运行里出现动作工具，调用它照常要确认。等的是新的那张确认卡：决定接口返回时运行可能还停在
  // 上一张卡的 awaiting_approval（多连接数据库上偶发），只看状态会在工具还没执行时就往下断言
  const w2 = await app.waitRun(runId, (r) => r.status !== "running" && (r.status !== "awaiting_approval" || r.actions.some((x: any) => x.id !== card.id && x.status === "awaiting_approval")));
  assert.equal(w2.status, "awaiting_approval", w2.error);
  assert.ok(laterTools.includes("onto_set_budget"), laterTools.join(","));
  const enabled = jsonOf(textOf(resultOf(await messagesOf(sessionId), "c_en")));
  assert.equal(enabled.ok, true);
  assert.match(enabled.note, /现在就可以调用 onto_set_budget/);
  const pending = w2.actions.find((x: any) => x.status === "awaiting_approval");
  await app.request(`/actions/${pending.id}/decision`, "POST", { approved: true });
  assert.equal((await app.waitRun(runId)).status, "completed");
  assert.equal((await current()).budget, 7000);
  const cfg = (await app.request(`/resources/${agent.id}`, "GET")).body.data;
  assert.deepEqual(cfg.ontology.actions, ["set_dates", "set_budget"]);
  const a = await repo(Audit).find({ where: { workspaceId: ws, action: "ontology.agent_action.enable" } });
  assert.equal(a.length, 1);
  assert.equal(JSON.parse(a[0].detail).action, "set_budget");

  // 不是 Agent 的编辑者（成员用发布的 Agent）：没有 enable_ontology_action
  const pub = await app.request(`/agents/${agent.id}/publish`, "POST", {});
  assert.equal(pub.status, 200, pub.text);
  const member = await app.addMember("member");
  let memberTools: string[] = [];
  script = (i) => {
    memberTools = i.tools;
    return { text: "好" };
  };
  const s = await app.request("/sessions", "POST", { agentId: agent.id }, member);
  assert.equal(s.status, 201, s.text);
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "改预算" }, member);
  assert.equal(r.status, 201, r.text);
  for (let n = 0; n < 500; n++) {
    const st = await app.request(`/runs/${r.body.runId}`, "GET", undefined, member);
    if (!["running", "awaiting_approval"].includes(st.body?.status)) break;
    await new Promise((res) => setTimeout(res, 20));
  }
  assert.ok(memberTools.length > 0);
  assert.ok(!memberTools.includes("enable_ontology_action"), memberTools.join(","));
});
