// 评审记录（方案 A：「待处理」入口不消失，评审可追溯）：三库都跑。
// - 能发布的人在确认卡上确认（save_ontology）：留一条评审记录（谁、何时、哪个会话、改了什么）；
// - 发布后草稿里的 reviewed 清掉了，评审记录仍然查得到，并写明在哪个版本发布；版本历史里每个版本写这一版的改动由谁评审 / 确认；
// - 评审单通过、本页直接退回也列出来；
// - 权限：和本体详情一样（能看本体就能看评审记录）；会话链接只给能打开那个会话的人；
// - 「待处理」空的时候的两种说明（从来没评审过 / 有评审记录）。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, insertRow, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { baseDef, metricChange } from "./helpers/ontology-changes.ts";

await setupTestDb("ontology-review-history");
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

const { sha } = await import("../server/store");
const { addMember } = await import("./helpers/apps.ts");
const { repo } = await import("../server/db/data-source.ts");
const { Assets, Memberships } = await import("../server/db/entities.ts");
const { saveDraft, getOntology, ontologyData } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const { pendingEmptyLine } = await import("../src/features/ontology/reviewLogModel.ts");

const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" });
const owner = { workspaceId: ws, userId: ownerRow!.userId, role: "owner" as const };
const login = async (userId: string, role: "viewer" | "member" | "editor") => {
  await addMember(ws, userId, role);
  await insertRow("auth_sessions", { token: sha("tok_" + userId), userId, expiresAt: Date.now() + 3600_000 });
  return { cookie: `kumi_session=tok_${userId}` };
};
const boss = await login("u_rh_boss", "editor");
const editor = await login("u_rh_editor", "editor");
const viewer = await login("u_rh_viewer", "viewer");

const core0 = await getOntology(owner, "core");
await saveDraft(owner, "core", { definition: baseDef(), expectedDraftHash: core0.data.draftHash });
await publish(owner, "core");

const provider = (await app.request("/resources", "POST", { kind: "provider", name: "Scripted", data: { protocol: "openai", baseUrl: model.base, model: "rh-model", contextWindow: 64000, maxRetries: 0 }, secret: "k" })).body;
assert.equal((await app.request("/settings/assistant", "PUT", { providerId: provider.id })).status, 200);
let script: (i: ScriptInput) => any = () => ({ text: "好" });
model.setScript("rh-model", (i) => script(i));

/** 在搭建模式里提交一批变更并确认（as 缺省是所有者） */
async function saveInSession(input: string, changes: unknown[], as?: { cookie: string }) {
  script = (i) => (i.toolResults.length === 0 ? { calls: [{ id: "c_save", name: "save_ontology", args: { changes } }] } : { text: "好" });
  const s = await app.request("/sessions", "POST", { build: { kind: "ontology", target: { layer: "core" } } }, as);
  assert.equal(s.status, 201, s.text);
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input }, as);
  assert.equal(r.status, 201, r.text);
  const poll = async (done: (x: any) => boolean) => {
    for (let n = 0; n < 600; n++) {
      const x = await app.request("/runs/" + r.body.runId, "GET", undefined, as);
      if (done(x.body)) return x.body;
      await new Promise((res) => setTimeout(res, 20));
    }
    throw new Error("运行没有到达预期状态");
  };
  const w = await poll((x) => x.status !== "running");
  assert.equal(w.status, "awaiting_approval", w.error);
  assert.equal((await app.request(`/actions/${w.actions[0].id}/decision`, "POST", { approved: true }, as)).status, 200);
  assert.equal((await poll((x) => !["running", "awaiting_approval"].includes(x.status))).status, "completed");
  return s.body.id as string;
}
const history = async (as?: { cookie: string }) => {
  const r = await app.request("/ontology/core/changes/history", "GET", undefined, as);
  assert.equal(r.status, 200, r.text);
  return r.body.entries as any[];
};

test("从来没评审过：待处理空、评审记录 0 条；空状态说明不说「已记为评审通过」", async () => {
  const list = (await app.request("/ontology/core/changes")).body;
  assert.equal(list.pending, 0);
  assert.equal(list.history, 0);
  assert.deepEqual(await history(), []);
  const none = pendingEmptyLine(0);
  const some = pendingEmptyLine(3);
  assert.notEqual(none, some, "两种情况写不同的话");
  assert.doesNotMatch(none, /已记为评审通过|评审记录/, "没有记录时不假装有记录");
  assert.match(some, /已记为评审通过/);
  assert.match(none, /没有待评审的修改/);
  assert.match(some, /没有待评审的修改/);
});

let confirmSession = "";
test("能发布的人在确认卡上确认：留一条评审记录（谁、何时、会话、改了什么），待处理空但有记录", async () => {
  const before = Date.now();
  confirmSession = await saveInSession("改预算口径", [metricChange()]);
  const list = (await app.request("/ontology/core/changes")).body;
  assert.equal(list.pending, 0, "确认即评审通过，待处理里没有");
  assert.equal(list.history, 1);
  const [e] = await history();
  assert.equal(e.verdict, "approve");
  assert.equal(e.via, "confirmed");
  assert.deepEqual(e.by, [owner.userId]);
  assert.ok(e.at >= before && e.at <= Date.now());
  assert.equal(e.sessionId, confirmSession);
  assert.equal(e.sessionOpen, true, "发起人能打开那个会话");
  assert.equal(e.v, null, "还没发布");
  assert.deepEqual(
    e.items.map((i: any) => [i.kind, i.name, i.title]),
    [["metric", "budget_total", "预算合计（按周报）"]],
  );
  // 草稿里的评审结论也带上来源
  const rec = Object.values(ontologyData(await getOntology(owner, "core")).draft.reviewed ?? {})[0] as any;
  assert.equal(rec.via, "confirmed");
  assert.equal(rec.sessionId, confirmSession);
});

test("发布后这条不再是待发布的改动，评审记录仍然查得到并写明在哪个版本发布；版本历史写这一版由谁确认", async () => {
  const { v } = await publish(owner, "core");
  // 发布后这条不再是草稿相对已发布的改动（草稿里的结论下次保存时清掉）：只有评审记录还留着
  assert.equal((await app.request("/ontology/core/changes")).body.total, 0);
  const [e] = await history();
  assert.equal(e.via, "confirmed");
  assert.equal(e.v, v, "写明在哪个版本发布");
  const versions = (await app.request("/ontology/core/versions")).body as any[];
  const row = versions.find((x) => x.v === v);
  assert.deepEqual(row.reviews, [{ via: "confirmed", verdict: "approve", by: [owner.userId], items: 1, sessionId: confirmSession }]);
  assert.deepEqual(versions.find((x) => x.v === v - 1).reviews ?? [], [], "之前的版本没有评审");
});

let reviewId = "";
test("评审单通过：列出评审人与评审单；本页直接退回也列出（带批注）", async () => {
  // 编辑者不能发布公共本体：确认不算评审，从本页发起评审单
  const change = { ...metricChange(), value: { ...(metricChange().value as object), title: "预算合计（含运费）" } };
  await saveInSession("再改预算", [change], editor);
  assert.equal((await app.request("/ontology/core/changes")).body.pending, 1);
  const rv = await app.request("/ontology/core/changes/review", "POST", { reviewerIds: ["u_rh_boss"] });
  assert.equal(rv.status, 201, rv.text);
  reviewId = rv.body.id;
  const done = await app.request(`/reviews/${reviewId}/responses`, "PUT", { responses: [{ itemId: "metric", verdict: "approve", comment: "可以" }] }, boss);
  assert.equal(done.body.status, "closed", done.text);
  const [e] = await history();
  assert.equal(e.via, "review");
  assert.equal(e.verdict, "approve");
  assert.equal(e.reviewId, reviewId);
  assert.deepEqual(e.by, ["u_rh_boss"]);
  assert.equal(e.items[0].title, "预算合计（含运费）");
  const { v } = await publish(owner, "core");
  assert.equal((await history())[0].v, v);
  const row = ((await app.request("/ontology/core/versions")).body as any[]).find((x) => x.v === v);
  assert.deepEqual(row.reviews, [{ via: "review", verdict: "approve", by: ["u_rh_boss"], items: 1, reviewId }]);

  // 本页直接退回
  const change2 = { ...metricChange(), value: { ...(metricChange().value as object), title: "预算合计（不含税）" } };
  await saveInSession("又改", [change2], editor);
  const item = (await app.request("/ontology/core/changes")).body.groups[0].items[0];
  assert.equal((await app.request("/ontology/core/changes/decide", "POST", { ids: [item.id], verdict: "reject", comment: "税要算进去" })).status, 200);
  const [r] = await history();
  assert.equal(r.via, "direct");
  assert.equal(r.verdict, "reject");
  assert.equal(r.comment, "税要算进去");
  assert.deepEqual(r.by, [owner.userId]);
  assert.equal(r.v, null);
  assert.equal((await history()).length, 3, "新的在前，三条都在");
  assert.equal((await app.request("/ontology/core/changes/revert", "POST", { ids: [item.id] })).status, 200);
});

test("权限：能看本体就能看评审记录（查看者也能看）；会话链接只给能打开那个会话的人", async () => {
  const list = await history(viewer);
  assert.equal(list.length, 3);
  const confirmed = list.find((x) => x.via === "confirmed");
  assert.equal(confirmed.sessionId, undefined, "看不到那个会话：不给会话编号");
  assert.equal(confirmed.sessionOpen, false);
  assert.equal(typeof confirmed.v, "number", "草稿里这条的结论早被后来的评审换掉了，记录仍写着在哪个版本发布");
  // 场景默认全工作空间可见；改成私有后查看者看不到详情，也看不到评审记录（和详情一样的权限）
  const sc = await app.request("/ontology/scenarios", "POST", { name: "私有场景", slug: "private", description: "只给自己看" });
  assert.equal(sc.status, 201, sc.text);
  assert.equal((await app.request(`/ontology/${sc.body.id}/changes/history`, "GET", undefined, viewer)).status, 200);
  await repo(Assets).update({ id: sc.body.id }, { visibility: "private" });
  const detail = await app.request(`/ontology/${sc.body.id}`, "GET", undefined, viewer);
  const log = await app.request(`/ontology/${sc.body.id}/changes/history`, "GET", undefined, viewer);
  assert.notEqual(detail.status, 200);
  assert.equal(log.status, detail.status, "看不到详情就看不到评审记录");
});
