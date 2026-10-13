// 本体在会话里发布（效果图 05；走查 walk-final3）：
//   - 用户说「发布吧」→ Kumi 调 publish_ontology → 确认卡就是发布对话框的检查与确认（预览 ontology_publish）→ 用户点「发布」→ 发布；
//     结果是一张卡「已发布，现在就可以问」+ 3 个能直接点的建议问题；会话退出搭建（本体已发布 · 5/5）；
//   - 不能发布的人、没有要发布的改动、检查没过：不出确认卡，原因交给模型；
//   - 点链接去本体页发布这条路保留：从本体页发布后，在搭这套本体的会话里自动接上同一张卡。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { baseDef } from "./helpers/ontology-changes.ts";

await setupTestDb("kumi-build-publish");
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
const { publish } = await import("../server/ontology/publish.ts");
const { saveBenchmarkQuestions } = await import("../server/ontology/benchmark.ts");
const { ONTOLOGY_PUBLISHED_TYPE } = await import("../shared/ontology/build/published.ts");

const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" });
const owner = { workspaceId: ws, userId: ownerRow!.userId, role: "owner" as const };
const core0 = await getOntology(owner, "core");
await saveDraft(owner, "core", { definition: baseDef(), expectedDraftHash: core0.data.draftHash });
await publish(owner, "core");
const coreId = (await getOntology(owner, "core")).id;
await saveBenchmarkQuestions(owner, "core", [
  { id: "q1", input: "各营销活动的预算合计是多少？", ontologyRefs: { types: ["initiative"], metrics: ["budget_total"] } },
  { id: "q2", input: "双 11 批了多少预算？", ontologyRefs: { types: ["initiative"], metrics: ["budget_total"] } },
]);

const provider = (await app.request("/resources", "POST", { kind: "provider", name: "Scripted", data: { protocol: "openai", baseUrl: model.base, model: "pub-model", contextWindow: 64000, maxRetries: 0 }, secret: "k" })).body;
assert.equal((await app.request("/settings/assistant", "PUT", { providerId: provider.id })).status, 200);
let script: (i: ScriptInput) => any = () => ({ text: "好" });
model.setScript("pub-model", (i) => (/你是 Kumi/.test(i.system) ? script(i) : { text: "发布" }));
const jsonOf = (content: string) => JSON.parse(content.replace(/^\s*\[step:[^\]]+\]\s*/, "").replace(/^[^{]*/, ""));

/** 草稿里加一个属性（人自己改的，不用评审），让本体有要发布的改动 */
let seq = 0;
async function touchDraft() {
  const cur = await getOntology(owner, "core");
  const n = ++seq;
  await saveDraft(owner, "core", { changes: [{ op: "add", kind: "property", type: "initiative", name: `note_${n}`, value: { name: `note_${n}`, title: `备注 ${n}`, type: "text", description: "团队写的补充说明" } }], expectedDraftHash: cur.data.draftHash });
}
async function buildSession(as?: { cookie: string }) {
  const s = await app.request("/sessions", "POST", { build: { kind: "ontology", target: { id: coreId, name: "DTC 投放" } } }, as);
  assert.equal(s.status, 201, s.text);
  return s.body.id as string;
}
async function poll(runId: string, done: (r: any) => boolean, as?: { cookie: string }) {
  for (let n = 0; n < 600; n++) {
    const r = await app.request("/runs/" + runId, "GET", undefined, as);
    if (r.status !== 200) throw new Error(r.text);
    if (done(r.body)) return r.body;
    await new Promise((res) => setTimeout(res, 20));
  }
  throw new Error("运行没有到达预期状态");
}
const messagesOf = async (sid: string, as?: { cookie: string }) => (await app.request(`/sessions/${sid}`, "GET", undefined, as)).body.messages as any[];

test("说「发布吧」：publish_ontology 的确认卡是发布检查，点「发布」后发布；结果卡「已发布，现在就可以问」+ 建议问题；退出搭建", async () => {
  await touchDraft();
  let tools: string[] = [];
  let result: any = null;
  let after: string[] = [];
  script = (i) => {
    const n = i.toolResults.length;
    if (n === 0) {
      tools = i.tools;
      return { calls: [{ id: "c_pub", name: "publish_ontology", args: {} }] };
    }
    if (n === 1) {
      result = jsonOf(i.toolResults[0].content);
      after = i.tools;
      return { text: "发布好了。" };
    }
    return { text: "好" };
  };
  const sid = await buildSession();
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input: "没问题，发布吧" });
  assert.equal(r.status, 201, r.text);
  const w = await poll(r.body.runId, (x) => x.status !== "running");
  assert.ok(tools.includes("publish_ontology"), "本体搭建模式里有 publish_ontology");
  assert.equal(w.status, "awaiting_approval", w.error);
  const act = w.actions[0];
  assert.equal(act.preview.component, "ontology_publish");
  assert.equal(act.preview.data.ontologyId, coreId);
  assert.equal(act.preview.data.v, 2);
  assert.equal(act.preview.data.name, "DTC 投放", "确认卡写搭建对象的名字");
  const before = ontologyData(await getOntology(owner, "core")).v;
  assert.equal((await app.request(`/actions/${act.id}/decision`, "POST", { approved: true })).status, 200);
  const done = await app.waitRun(r.body.runId);
  assert.equal(done.status, "completed", done.error);
  assert.equal(ontologyData(await getOntology(owner, "core")).v, before + 1, "发布了新版本");
  assert.equal(result.published, true);
  // 发布后同一次运行里接着导入上传的表格：导入工具还在（发布收尾退出搭建只撤搭建工具）
  for (const name of ["list_import_files", "preview_import", "import_objects"]) assert.ok(after.includes(name), `发布后还有 ${name}：${after.join(",")}`);
  assert.ok(result.questions.length >= 1, JSON.stringify(result));
  const res = (await messagesOf(sid)).find((m) => m.role === "toolResult" && m.data.toolCallId === "c_pub").data;
  assert.equal(res.details.kind, ONTOLOGY_PUBLISHED_TYPE);
  assert.equal(res.details.v, before + 1);
  assert.equal(res.details.name, "DTC 投放");
  assert.ok(res.details.questions.includes("各营销活动的预算合计是多少？"), JSON.stringify(res.details.questions));
  assert.ok(res.details.questions.length <= 3);
  assert.equal(typeof res.details.types, "number");
  const b = (await app.request(`/sessions/${sid}`)).body.session.build;
  assert.equal(b.active, false);
  assert.equal(b.outcome, "published");
  // 结果卡就是收尾：这个会话里不再另外接一条「已发布」说明
  assert.ok(!(await messagesOf(sid)).some((m) => m.role === "custom" && m.data?.customType === ONTOLOGY_PUBLISHED_TYPE));
});

test("从本体页发布：在搭这套本体的会话里自动接上「已发布，现在就可以问」卡（带建议问题）", async () => {
  await touchDraft();
  const sid = await buildSession();
  await publish(owner, "core");
  const msgs = await messagesOf(sid);
  const note = msgs.find((m) => m.role === "custom" && m.data?.customType === ONTOLOGY_PUBLISHED_TYPE);
  assert.ok(note, JSON.stringify(msgs.map((m) => m.role)));
  assert.equal(note.data.details.name, "DTC 投放");
  assert.ok(note.data.details.questions.length >= 1);
  assert.match(String(note.content ?? JSON.stringify(note.data)), /已发布/);
  assert.equal((await app.request(`/sessions/${sid}`)).body.session.build.outcome, "published");
});

test("没有要发布的改动、不能发布的人：不出确认卡，原因交给模型", async () => {
  let refused = "";
  script = (i) => {
    const n = i.toolResults.length;
    if (n === 0) return { calls: [{ id: "c_no", name: "publish_ontology", args: {} }] };
    if (n === 1) {
      refused = i.toolResults[0].content;
      return { text: "好" };
    }
    return { text: "好" };
  };
  const sid = await buildSession();
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input: "发布吧" });
  const done = await app.waitRun(r.body.runId);
  assert.equal(done.status, "completed", done.error);
  assert.equal((done.actions ?? []).length, 0, "没出确认卡");
  assert.match(refused, /没有要发布的改动/);

  // 编辑者不能发布公共本体
  await touchDraft();
  const editor = await app.addMember("editor");
  const esid = (await app.request("/sessions", "POST", { build: { kind: "ontology" } }, editor)).body.id as string;
  const er = await app.request(`/sessions/${esid}/runs`, "POST", { input: "发布吧" }, editor);
  const edone = await poll(er.body.runId, (x) => !["running", "awaiting_approval"].includes(x.status), editor);
  assert.equal(edone.status, "completed", edone.error);
  assert.equal((edone.actions ?? []).length, 0);
  assert.match(refused, /不能发布/);
  assert.match(refused, /#\/ontology\/core/);
});
