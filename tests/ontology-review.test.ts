// 本体变更清单的评审（计划 M2-5，设计 §3.8）：复用评审单（reviews.ts），三库都跑。
// - 会话里的清单卡片发起评审 → 两人逐组通过 → 草稿里的条目标记评审通过 → 发布检查不再拦 → 发布；
// - 退回带批注 → 草稿记「退回」+ 批注，结论写回会话；
// - 本体页「待处理」：直接从清单发起评审（不在会话里）、能发布的人直接通过、撤回修改；
// - 需要所有者同意（个人信息）：编辑者请所有者同意 → 通知所有者 → 所有者同意后不再归「需要所有者同意」；
// - 构建助手的 show_ontology_changes：把待处理的变更整理成清单卡片，接着能发起评审。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, insertRow, findRows, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { baseDef, metricChange } from "./helpers/ontology-changes.ts";

await setupTestDb("ontology-review");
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
const { Memberships } = await import("../server/db/entities.ts");
const { saveDraft, getOntology, ontologyData } = await import("../server/ontology/defs.ts");
const { publish, publishCheck } = await import("../server/ontology/publish.ts");

const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" });
const owner = { workspaceId: ws, userId: ownerRow!.userId, role: "owner" as const };
const login = async (userId: string, role: "viewer" | "member" | "editor") => {
  await addMember(ws, userId, role);
  await insertRow("auth_sessions", { token: sha("tok_" + userId), userId, expiresAt: Date.now() + 3600_000 });
  return { cookie: `kumi_session=tok_${userId}` };
};
const boss = await login("u_onto_boss", "editor");
const analyst = await login("u_onto_analyst", "member");
const editor = await login("u_onto_editor", "editor");

const core0 = await getOntology(owner, "core");
await saveDraft(owner, "core", { definition: baseDef(), expectedDraftHash: core0.data.draftHash });
await publish(owner, "core");

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "rev-model", contextWindow: 64000, maxRetries: 0 }, "k");
// 本体搭建在 Kumi 的搭建模式里（S2-2）：Kumi 用这个模型连接，会话带 build 进入本体搭建
assert.equal((await app.request("/settings/assistant", "PUT", { providerId: provider.id })).status, 200);
const agentId = await (await import("../server/engine/kumi.ts")).kumiAgentId({ workspaceId: app.workspace });
let script: (i: ScriptInput) => any = () => ({ text: "好" });
model.setScript("rev-model", (i) => script(i));

// 会话里的评审路径：由不能发布公共本体的编辑者在搭建模式里提交（能发布的人确认即评审通过，见 ontology-changes）
async function run(input: string, calls: { id: string; name: string; args: unknown }[], approve = true, as: { cookie: string } = editor) {
  script = (i) => (i.toolResults.length < calls.length ? { calls: [calls[i.toolResults.length]] } : { text: "好" });
  const s = (await app.request("/sessions", "POST", { build: { kind: "ontology", target: { layer: "core" } } }, as)).body.id as string;
  const r = await app.request(`/sessions/${s}/runs`, "POST", { input }, as);
  assert.equal(r.status, 201, r.text);
  const decided = new Set<string>();
  const poll = async (done: (x: any) => boolean) => {
    for (let n = 0; n < 600; n++) {
      const x = await app.request("/runs/" + r.body.runId, "GET", undefined, as);
      if (x.status !== 200) throw new Error(x.text);
      if (done(x.body)) return x.body;
      await new Promise((res) => setTimeout(res, 20));
    }
    throw new Error("运行没有到达预期状态");
  };
  for (let n = 0; n < 20; n++) {
    // 刚确认过的那条还挂着时（状态还没更新）接着等，不重复确认
    const w = await poll((x: any) => x.status !== "running" && !(x.status === "awaiting_approval" && (x.actions ?? []).every((a: any) => decided.has(a.id))));
    if (w.status !== "awaiting_approval") return { sessionId: s, run: w };
    for (const a of w.actions) {
      decided.add(a.id);
      assert.equal((await app.request(`/actions/${a.id}/decision`, "POST", { approved: approve }, as)).status, 200);
    }
  }
  throw new Error("没结束");
}
const draftOf = async () => ontologyData(await getOntology(owner, "core"));
const respond = (id: string, as: { cookie: string }, responses: unknown[]) => app.request(`/reviews/${id}/responses`, "PUT", { responses }, as);

test("会话里的清单卡片发起评审 → 两人逐组通过 → 草稿条目标记通过 → 发布检查不再拦 → 发布", async () => {
  const { sessionId, run: r } = await run("改预算口径", [{ id: "c_save", name: "save_ontology", args: { changes: [metricChange()] } }]);
  assert.equal(r.status, "completed", r.error);
  assert.ok((await publishCheck(owner, "core")).problems.some((x) => x.code === "needs_review"));
  const rv = await app.request("/reviews", "POST", { sessionId, stepId: "c_save", reviewers: [{ userId: "u_onto_boss" }, { userId: "u_onto_analyst" }], continueOnClose: false }, editor);
  assert.equal(rv.status, 201, rv.text);
  assert.deepEqual(rv.body.items, [{ id: "metric", title: "changes::口径" }]);
  // 通知了评审人
  assert.equal((await findRows("notifications", { userId: "u_onto_boss", kind: "review_requested" })).length, 1);
  assert.equal((await respond(rv.body.id, boss, [{ itemId: "metric", verdict: "approve" }])).status, 200);
  assert.equal((await draftOf()).draft.reviewed, undefined, "还没结束：不写");
  const done = await respond(rv.body.id, analyst, [{ itemId: "metric", verdict: "approve", comment: "和周报一致" }]);
  assert.equal(done.body.status, "closed");
  const d = await draftOf();
  const rec = Object.values(d.draft.reviewed ?? {});
  assert.equal(rec.length, 1);
  assert.equal(rec[0].verdict, "approve");
  assert.equal(rec[0].reviewId, rv.body.id);
  const chk = await publishCheck(owner, "core");
  assert.ok(!chk.problems.some((x) => x.code === "needs_review"), JSON.stringify(chk.problems));
  const list = (await app.request("/ontology/core/changes")).body;
  assert.equal(list.pending, 0);
  await publish(owner, "core");
  assert.equal(((await draftOf()).published!.metrics[0] as any).title, "预算合计（按周报）");
});

test("退回带批注：草稿记退回与批注，结论写回会话，仍然拦发布", async () => {
  const change = { ...metricChange(), value: { ...(metricChange().value as object), title: "预算合计（含运费）" } };
  const { sessionId } = await run("再改", [{ id: "c_save2", name: "save_ontology", args: { changes: [change] } }]);
  const rv = await app.request("/reviews", "POST", { sessionId, stepId: "c_save2", reviewers: [{ userId: "u_onto_boss" }], continueOnClose: false }, editor);
  assert.equal(rv.status, 201, rv.text);
  await respond(rv.body.id, boss, [{ itemId: "metric", verdict: "reject", comment: "运费不该算进预算" }]);
  const rec = Object.values((await draftOf()).draft.reviewed ?? {});
  assert.equal(rec[0].verdict, "reject");
  assert.match(rec[0].comment ?? "", /运费不该算进预算/);
  assert.ok((await publishCheck(owner, "core")).problems.some((x) => x.code === "needs_review"));
  const list = (await app.request("/ontology/core/changes")).body;
  assert.equal(list.groups[0].items[0].review.verdict, "reject");
  // 结论写回会话（「评审结论」消息）
  const msgs = (await app.request(`/sessions/${sessionId}`, "GET", undefined, editor)).body.messages as any[];
  assert.ok(msgs.some((m) => JSON.stringify(m).includes("review_result") && JSON.stringify(m).includes("运费不该算进预算")));
});

test("待处理清单：从本页发起评审（不在会话里）、能发布的人直接通过、撤回修改", async () => {
  // 上一条被退回的口径：从清单发起评审
  const rv = await app.request("/ontology/core/changes/review", "POST", { reviewerIds: ["u_onto_boss"], instructions: "看看口径" });
  assert.equal(rv.status, 201, rv.text);
  assert.equal(rv.body.sessionId, "");
  assert.equal(rv.body.card.card.type, "ontology_changes");
  const again = await app.request("/ontology/core/changes/review", "POST", { reviewerIds: ["u_onto_boss"] });
  assert.equal(again.status, 409);
  let list = (await app.request("/ontology/core/changes")).body;
  assert.equal(list.review.id, rv.body.id);
  await respond(rv.body.id, boss, [{ itemId: "", verdict: "approve" }]);
  list = (await app.request("/ontology/core/changes")).body;
  assert.equal(list.pending, 0, "整体通过算进每一组");
  assert.equal(list.review, null);
  // 直接通过：编辑者（不能发布公共本体）不行，所有者可以
  const ch2 = { ...metricChange(), value: { ...(metricChange().value as object), title: "预算合计（v3）" } };
  await run("又改", [{ id: "c3", name: "save_ontology", args: { changes: [ch2] } }]);
  list = (await app.request("/ontology/core/changes")).body;
  const id = list.groups[0].items[0].id;
  assert.equal((await app.request("/ontology/core/changes/decide", "POST", { ids: [id], verdict: "approve" }, editor)).status, 403);
  assert.equal((await app.request("/ontology/core/changes/decide", "POST", { ids: [id], verdict: "approve" })).status, 200);
  assert.equal((await app.request("/ontology/core/changes")).body.pending, 0);
  // 撤回：草稿恢复成已发布的样子
  assert.equal((await app.request("/ontology/core/changes/revert", "POST", { ids: [id] }, editor)).status, 200);
  const d = await draftOf();
  assert.equal((d.draft.metrics[0] as any).title, (d.published!.metrics[0] as any).title);
});

test("需要所有者同意：编辑者请所有者同意 → 通知 → 所有者在清单里同意后不再归「需要所有者同意」", async () => {
  const cur = await getOntology(owner, "core");
  await saveDraft({ ...owner, userId: "u_onto_editor", role: "editor" }, "core", {
    changes: [{ op: "add", kind: "property", type: "initiative", name: "owner_email", value: { name: "owner_email", title: "负责人邮箱", type: "email", pii: "contact", description: "活动负责人的邮箱" } }],
    expectedDraftHash: cur.data.draftHash,
  });
  let list = (await app.request("/ontology/core/changes", "GET", undefined, editor)).body;
  const it = list.groups.flatMap((g: any) => g.items).find((x: any) => x.name === "owner_email");
  assert.equal(it.classification, "owner");
  assert.equal(it.ownerNeed, "consent");
  assert.equal(list.can.consent, false);
  const req = await app.request("/ontology/consents/request", "POST", { ontology: "core", type: "initiative" }, editor);
  assert.equal(req.status, 200, req.text);
  assert.ok((await findRows("notifications", { userId: owner.userId, kind: "setup_request" })).length >= 1);
  list = (await app.request("/ontology/core/changes")).body;
  assert.equal(list.can.consent, true);
  assert.equal((await app.request("/ontology/consents", "POST", { ontology: "core", type: "initiative" })).status, 201);
  list = (await app.request("/ontology/core/changes")).body;
  const after = list.groups.flatMap((g: any) => g.items).find((x: any) => x.name === "owner_email");
  // 同意后不再归「需要所有者同意」；这条是人自己加的（不是 Agent 提出的），不拦发布，也就不再列为待处理（M2-9）
  assert.equal(after, undefined);
  assert.ok(!(await publishCheck(owner, "core")).problems.some((x) => x.code === "needs_review"));
});

test("show_ontology_changes：把待处理整理成清单卡片，接着能发起评审", async () => {
  const change = { ...metricChange(), value: { ...(metricChange().value as object), title: "预算合计（待评审）" } };
  const { sessionId, run: r } = await run("把待处理的整理一下", [
    { id: "c_save_show", name: "save_ontology", args: { changes: [change] } },
    { id: "c_show", name: "show_ontology_changes", args: {} },
  ]);
  assert.equal(r.status, "completed", r.error);
  const msgs = (await app.request(`/sessions/${sessionId}`, "GET", undefined, editor)).body.messages as any[];
  const res = msgs.find((m) => m.role === "toolResult" && m.data.toolCallId === "c_show").data;
  assert.equal(res.details.card.type, "ontology_changes");
  assert.ok(res.details.card.data.groups.flatMap((g: any) => g.items).some((x: any) => x.kind === "metric"));
  const rv = await app.request("/reviews", "POST", { sessionId, stepId: "c_show", reviewers: [{ userId: "u_onto_boss" }], continueOnClose: false }, editor);
  assert.equal(rv.status, 201, rv.text);
});
