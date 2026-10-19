// 变更集写入工具与确认卡（计划 M2-5）：脚本化模型端到端，三库都跑。
// - 缺业务说明：确认卡不发，原因和改法交给模型；
// - 构建助手提出变更 → 确认卡（本体变更清单：分组、前后对比、依据、必须评审 / 会自动应用）→ 修改一条、取消一条 → 写进草稿
//   （设置一起写；只新增的自动应用成新版本）→ 结果卡 → 发布检查拦「必须评审」的条目；
// - 拒绝确认：不写入；
// - 场景变更集里改公共本体的条目拆成公共本体变更；
// - 普通 Agent 的 propose_ontology_changes：编辑者以上才有；构建助手有 save_ontology、create_scenario、show_ontology_changes。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { baseDef, metricChange } from "./helpers/ontology-changes.ts";

await setupTestDb("ontology-changes");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
await import("../server/ontology/change-review.ts");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships } = await import("../server/db/entities.ts");
const { saveDraft, getOntology, ontologyData } = await import("../server/ontology/defs.ts");
const { publish, publishCheck } = await import("../server/ontology/publish.ts");

const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" });
const owner = { workspaceId: ws, userId: ownerRow!.userId, role: "owner" as const };
const core0 = await getOntology(owner, "core");
await saveDraft(owner, "core", { definition: baseDef(), expectedDraftHash: core0.data.draftHash });
await publish(owner, "core");

const created = async (kind: string, name: string, data: unknown, secret?: string, as?: { cookie: string }) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) }, as);
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "chg-model", contextWindow: 64000, maxRetries: 0 }, "k");
// 本体搭建在 Kumi 的搭建模式里（S2-2）：Kumi 用这个模型连接，会话带 build 进入本体搭建
assert.equal((await app.request("/settings/assistant", "PUT", { providerId: provider.id })).status, 200);
const agentId = await (await import("../server/engine/kumi.ts")).kumiAgentId({ workspaceId: app.workspace });

let script: (i: ScriptInput) => any = () => ({ text: "好" });
model.setScript("chg-model", (i) => script(i));
const jsonOf = (content: string) => JSON.parse(content.replace(/^\s*\[step:[^\]]+\]\s*/, "").replace(/^[^{]*/, ""));

async function start(agent: string, input: string, as?: { cookie: string }) {
  // Kumi：进入本体搭建；其他 Agent：普通会话
  const s = await app.request("/sessions", "POST", agent === agentId ? { build: { kind: "ontology", target: { layer: "core" } } } : { agentId: agent }, as);
  assert.equal(s.status, 201, s.text);
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input }, as);
  assert.equal(r.status, 201, r.text);
  return { sessionId: s.body.id as string, runId: r.body.runId as string };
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
const messagesOf = async (sessionId: string) => (await app.request(`/sessions/${sessionId}`)).body.messages as any[];
const resultOf = (messages: any[], callId: string) => messages.find((m) => m.role === "toolResult" && m.data.toolCallId === callId)?.data;
const textOf = (data: any) => (data?.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n");

const channelProp = { op: "add", kind: "property", type: "initiative", name: "channel", value: { name: "channel", title: "主推渠道", type: "text", description: "这次活动主要在哪个渠道投放" } };
const noteProp = { op: "add", kind: "property", type: "initiative", name: "note", value: { name: "note", title: "备注", type: "text", description: "团队写的补充说明" } };
const tzSetting = { op: "update", kind: "setting", name: "timezone", value: "Asia/Tokyo" };

test("搭建模式：缺说明被拒 → 确认卡 → 修改一条、取消一条 → 写进草稿（设置、自动应用）→ 结果卡；能发布的人确认即评审通过", async () => {
  let refused = "";
  let tools: string[] = [];
  let saved: any = null;
  script = (i) => {
    const n = i.toolResults.length;
    if (n === 0) {
      tools = i.tools;
      // 关系没写业务说明
      return { calls: [{ id: "c_bad", name: "save_ontology", args: { changes: [{ op: "add", kind: "link", name: "initiative_parent", value: { name: "initiative_parent", from: "initiative", to: "initiative", title: "属于", inverseTitle: "包含", cardinality: "many_to_one", basis: "manual" } }] } }] };
    }
    if (n === 1) {
      refused = i.toolResults[0].content;
      return { calls: [{ id: "c_save", name: "save_ontology", args: { summary: "按周报改预算口径，加主推渠道", changes: [metricChange(), channelProp, noteProp, tzSetting] } }] };
    }
    if (n === 2) {
      saved = jsonOf(i.toolResults[1].content);
      return { text: "已写进草稿：口径 1 条要评审。" };
    }
    return { text: "好" };
  };
  const { sessionId, runId } = await start(agentId, "按周报把预算口径改一下，再加个主推渠道");
  const w = await waiting(runId);
  assert.equal(w.status, "awaiting_approval", w.error);
  assert.ok(["save_ontology", "create_scenario", "show_ontology_changes"].every((t) => tools.includes(t)), tools.join(","));
  assert.ok(!tools.includes("propose_ontology_changes"), "构建助手用 save_ontology");
  assert.match(refused, /no business description yet[\s\S]*changes\[0\]\.value\.description/);
  assert.match(refused, /link "initiative_parent" \(属于\)/);
  assert.match(refused, /value\.description/);
  assert.equal(w.actions.length, 1);
  const act = w.actions[0];
  assert.equal(act.name, "保存本体变更");
  const p = act.preview;
  assert.equal(p.component, "ontology_changes");
  const groups = p.data.groups as any[];
  assert.deepEqual(groups.map((g) => g.section), ["metric", "structure", "setting"]);
  const metric = groups[0].items[0];
  assert.equal(metric.mustReview, true);
  assert.equal(metric.title, "预算合计（按周报）");
  // 这个会话没有试算过 ¥50,000：确认卡上标「未核对」（真实模型走查 9，严重 3）
  assert.deepEqual(metric.evidence, { reportColumn: "预算", preview: "¥50,000（未核对）" });
  assert.ok(metric.rows.some((r: any) => r.field === "field::名称" && r.before === "预算合计" && r.after === "预算合计（按周报）"));
  const channel = groups[1].items.find((x: any) => x.name === "channel");
  assert.equal(channel.autoApply, true, "已发布、只新增：会自动应用");
  assert.equal(channel.owner, "营销活动");
  assert.equal(groups[2].items[0].rows[0].before, "UTC");
  assert.ok(p.editable.includes("/skip"));
  assert.ok(p.editable.includes("/changes/0/value/title"));
  assert.ok(p.editable.includes("/changes/1/value/description"));
  assert.equal(metric.arg, 0);
  // 修改一条（指标名称）、取消一条（备注）
  const args = JSON.parse(JSON.stringify(act.args));
  args.changes[0].value.title = "预算合计（含税）";
  args.skip = [2];
  const d = await app.request(`/actions/${act.id}/decision`, "POST", { approved: true, args });
  assert.equal(d.status, 200, d.text);
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  // 写进草稿：指标用改过的名称，备注没加，设置改了；主推渠道自动应用成 v2
  const core = await getOntology(owner, "core");
  const data = ontologyData(core);
  const m = data.draft.metrics.find((x: any) => x.name === "budget_total") as any;
  assert.equal(m.title, "预算合计（含税）");
  const ty = data.draft.types.find((t) => t.name === "initiative")!;
  assert.ok(ty.properties.some((x) => x.name === "channel"));
  assert.ok(!ty.properties.some((x) => x.name === "note"), "取消勾选的没写");
  assert.equal(data.settings.timezone, "Asia/Tokyo");
  assert.equal(data.v, 2, "只新增的自动应用了");
  assert.ok(data.published!.types.find((t) => t.name === "initiative")!.properties.some((x) => x.name === "channel"));
  assert.equal((data.published!.metrics.find((x: any) => x.name === "budget_total") as any).title, "预算合计", "口径没发布");
  // 结果：给模型的话 + 清单卡片
  assert.equal(saved.saved, true);
  assert.deepEqual(saved.autoApplied, { v: 2, count: 1 });
  // 能发布的人（所有者）在确认卡上点了允许：确认就是评审，必须评审的口径直接记为评审通过（单一主助手设计 §3.3「同一张卡，不叠加」）
  assert.equal(p.data.confirmApproves, true, "确认卡写明确认即评审通过");
  assert.match(saved.next, /已经记为评审通过/);
  assert.doesNotMatch(saved.next, /「待处理」里直接点「通过」/);
  assert.doesNotMatch(saved.next, /start_review/);
  assert.match(saved.next, /publish_ontology/);
  const res = resultOf(await messagesOf(sessionId), "c_save");
  assert.equal(res.details.kind, "card");
  assert.equal(res.details.card.type, "ontology_changes");
  assert.ok(!res.details.card.actions.some((a: any) => a.kind === "review"), "不给「发起评审」");
  assert.equal(res.details.card.data.saved.autoApplied.v, 2);
  const card = res.details.card.data.groups.flatMap((g: any) => g.items).find((x: any) => x.name === "budget_total");
  assert.equal(card.review?.verdict, "approve", "结果卡上写评审通过");
  assert.equal(res.details.card.data.counts.reviewed, 1);
  // 草稿里记下评审结论；发布检查不再拦这条，待处理里也没有
  assert.ok(Object.values(ontologyData(await getOntology(owner, "core")).draft.reviewed ?? {}).some((r: any) => r.verdict === "approve" && r.by === owner.userId));
  const chk = await publishCheck(owner, "core");
  assert.ok(!chk.problems.some((x) => x.code === "needs_review"), JSON.stringify(chk.problems));
  const list = (await app.request("/ontology/core/changes")).body;
  assert.equal(list.pending, 0);
  const ov = (await app.request("/ontology")).body;
  assert.equal(ov.core.pending, 0);
});

test("不能发布公共本体的编辑者在确认卡上允许：照常走评审（发布检查拦、待处理里有）", async () => {
  const editor = await app.addMember("editor");
  let saved: any = null;
  const change = { ...metricChange(), value: { ...metricChange().value, title: "预算合计（编辑者改）" } };
  script = (i) => {
    const n = i.toolResults.length;
    if (n === 0) return { calls: [{ id: "c_ed", name: "save_ontology", args: { changes: [change] } }] };
    if (n === 1) {
      saved = jsonOf(i.toolResults[0].content);
      return { text: "写进草稿了" };
    }
    return { text: "好" };
  };
  const { runId } = await start(agentId, "预算口径再改一下", editor);
  const w = await waiting(runId, editor);
  assert.equal(w.status, "awaiting_approval", w.error);
  assert.equal(w.actions[0].preview.data.confirmApproves, undefined, "编辑者确认不算评审");
  assert.equal((await app.request(`/actions/${w.actions[0].id}/decision`, "POST", { approved: true }, editor)).status, 200);
  assert.equal((await pollRun(runId, (r) => !["running", "awaiting_approval"].includes(r.status), editor)).status, "completed");
  assert.match(saved.next, /必须评审/);
  const chk = await publishCheck(owner, "core");
  assert.ok(chk.problems.some((x) => x.code === "needs_review" && /编辑者改/.test(String(x.params?.names))), JSON.stringify(chk.problems));
  assert.equal((await app.request("/ontology/core/changes")).body.pending, 1);
  // 收拾：撤回这条，后面的用例从干净的草稿开始
  const item = (await app.request("/ontology/core/changes")).body.groups[0].items[0];
  assert.equal((await app.request("/ontology/core/changes/revert", "POST", { ids: [item.id] })).status, 200);
});

test("拒绝确认：不写入", async () => {
  script = (i) => (i.toolResults.length === 0 ? { calls: [{ id: "c_no", name: "save_ontology", args: { changes: [noteProp] } }] } : { text: "好的，不改" });
  const before = ontologyData(await getOntology(owner, "core")).draftHash;
  const { runId } = await start(agentId, "加个备注");
  const w = await waiting(runId);
  assert.equal(w.status, "awaiting_approval", w.error);
  assert.equal((await app.request(`/actions/${w.actions[0].id}/decision`, "POST", { approved: false, reason: "先不加" })).status, 200);
  assert.equal((await app.waitRun(runId)).status, "completed");
  assert.equal(ontologyData(await getOntology(owner, "core")).draftHash, before);
});

test("场景变更集里改公共本体的条目（稳定性 S3）：不进场景确认卡、不随场景保存；场景部分照常；单独提交出「改公共本体」卡，拒绝后场景改动仍在", async () => {
  const sc = await app.request("/ontology/scenarios", "POST", { name: "大促复盘", slug: "promo", description: "双 11 复盘", uses: ["initiative"] });
  assert.equal(sc.status, 201, sc.text);
  const scenarioId = sc.body.id;
  // 改公共类型已有的属性（改公共本体）；给公共类型加新列会换成场景扩展，不算改公共本体（见 ontology-save-replay）
  const region = { op: "update", kind: "property", type: "initiative", name: "code", value: { name: "code", title: "活动编号", type: "identifier", description: "活动编号" } };
  let firstResult: any = null;
  script = (i) => {
    if (i.toolResults.length === 0)
      return { calls: [{ id: "c_sc", name: "save_ontology", args: { target: scenarioId, changes: [region, { op: "add", kind: "guidance", name: "promo_note", value: { name: "promo_note", text: "大促期间按 14 天归因看 ROAS" } }] } }] };
    if (i.toolResults.length === 1) {
      firstResult = jsonOf(i.toolResults[0].content);
      return { calls: [{ id: "c_core", name: "save_ontology", args: { changes: [region] } }] };
    }
    return { text: "好" };
  };
  const { runId } = await start(agentId, "大促复盘场景加点东西");
  const w = await waiting(runId);
  assert.equal(w.status, "awaiting_approval", w.error);
  const p = w.actions[0].preview.data;
  assert.equal(p.split, undefined, "场景的卡上没有公共本体的条目");
  assert.deepEqual(p.groups.flatMap((g: any) => g.items.map((x: any) => x.name)), ["promo_note"]);
  assert.deepEqual(p.heldCore.titles, ["initiative.code"], "卡上一句话说明另有改公共本体的条目没放进来");
  assert.equal((await app.request(`/actions/${w.actions[0].id}/decision`, "POST", { approved: true })).status, 200);
  // 第二张卡：改公共本体
  const w2 = await app.waitRun(runId, (r: any) => r.status === "awaiting_approval" && r.actions.some((a: any) => a.status === "awaiting_approval"));
  assert.match(JSON.stringify(firstResult.next), /改的是公共本体[\s\S]*没有随场景保存[\s\S]*不传 target/);
  const coreCard = w2.actions.find((a: any) => a.status === "awaiting_approval");
  assert.equal(coreCard.preview.data.layer, "core");
  assert.ok(coreCard.preview.data.affectsScenarios >= 1);
  // 用户拒绝改公共本体：场景改动照常保存，公共本体不变
  assert.equal((await app.request(`/actions/${coreCard.id}/decision`, "POST", { approved: false })).status, 200);
  assert.equal((await app.waitRun(runId)).status, "completed");
  const core = ontologyData(await getOntology(owner, "core"));
  assert.equal(core.draft.types.find((t) => t.name === "initiative")!.properties.find((x) => x.name === "code")!.title, "编号", "公共本体没被改");
  const scen = ontologyData(await getOntology(owner, scenarioId));
  assert.ok(scen.draft.guidance.some((g) => g.name === "promo_note"), "场景改动照常保存");
});

test("普通 Agent：编辑者以上才有 propose_ontology_changes；同一张确认卡；成员没有", async () => {
  const coreId = (await getOntology(owner, "core")).id;
  const agent = await created("agent", "投放分析", { prompt: "你是营销数据助手", providerId: provider.id, model: "chg-model", memoryEnabled: false, status: "draft", ontology: { ids: [coreId], actions: [] } });
  let tools: string[] = [];
  script = (i) => {
    if (i.toolResults.length === 0) {
      tools = i.tools;
      return { calls: [{ id: "c_p", name: "propose_ontology_changes", args: { changes: [{ op: "add", kind: "description", name: "property/initiative/code", value: "团队给活动起的编号，例如 d11" }] } }] };
    }
    return { text: "好" };
  };
  const { runId } = await start(agent.id, "编号的说明不对，改成团队给活动起的编号");
  const w = await waiting(runId);
  assert.ok(tools.includes("propose_ontology_changes"), tools.join(","));
  assert.ok(!tools.includes("save_ontology"));
  assert.equal(w.status, "awaiting_approval", w.error);
  assert.equal(w.actions[0].preview.component, "ontology_changes");
  assert.equal((await app.request(`/actions/${w.actions[0].id}/decision`, "POST", { approved: false })).status, 200);
  await app.waitRun(runId);
  // 成员（不能改配置的角色）：不编译
  const { compileOntologyProposeTools } = await import("../server/ontology/change-tools.ts");
  const kit = { check: async () => {}, markReadOnly: () => {}, markIdempotent: () => {}, textResult: (v: unknown) => ({ content: [{ type: "text", text: JSON.stringify(v) }], details: {} }) } as never;
  const tcOf = (role: string) => ({ ctx: { ...owner, role }, agentId: agent.id, ontology: {}, labels: new Map(), approvalPolicy: new Map() }) as never;
  assert.equal((await compileOntologyProposeTools(tcOf("member"), kit)).length, 0);
  assert.equal((await compileOntologyProposeTools(tcOf("viewer"), kit)).length, 0);
  assert.equal((await compileOntologyProposeTools(tcOf("editor"), kit)).length, 1);
});
