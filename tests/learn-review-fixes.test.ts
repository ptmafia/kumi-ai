/**
 * 学一下：两位复核提出的问题，每条一个先失败后通过的测试（docs/superpowers/specs/2026-10-26-l-design.md）。
 *   C1 个人记忆不和已有的合并（撤回不删用户原来的那条；同一批的个人副本互不覆盖）
 *   I1 所有者在「等你处理」里看得到要记的每一条（是什么 → 学完）
 *   I2 成员的个人副本写不进去（太长）时照样交给所有者；偏好那条超长在出卡前就写明原因
 *   I3 所有者记下时某一条失败：其余照常、失败的留在清单里；成员同时撤回的不会被写进团队
 *   I4 学的是已有指标的新口径：本体别的改动不算「已生效」
 *   I5 对话来源的原文只存含原话的那几条消息
 *   I6 原话太短不算出处；附件按段核对，不能跨段拼
 *   I7 替换型撤回：之后有人改过那一条就不覆盖
 *   I8 所有者定过的条目成员不能撤；成员撤回后所有者撤回拍板也不会再拉回清单
 *   I9 选了「学一下」标签发出的话（带标签前缀）首轮满了也不让位
 *   I10 所有者不用之后，成员自己那份不再写「团队还没定」
 * sqlite / pg 都跑。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { addMember } from "./helpers/apps.ts";
import { learnSetup, MINUTES } from "./helpers/learn-setup.ts";

await setupTestDb("learn-review-fixes");
const env = await learnSetup();
after(async () => {
  await stopInflightRuns();
  await env.close();
  await teardownTestDb();
});
const { planLearning } = await import("../server/learn/plan.ts");
const S = await import("../server/learn/service.ts");
const D = await import("../server/decisions/service.ts");
const { repo } = await import("../server/db/data-source.ts");
const { UserMemories, LearnItems, OntoObjects, Assets } = await import("../server/db/entities.ts");
const { writeMemory } = await import("../server/memory/store.ts");
const { decisionText } = await import("../shared/decisions.ts");
const { loadInstanceRuntime } = await import("../server/ontology/catalog.ts");
const { updateObject, insertObject } = await import("../server/ontology/objects.ts");
const { getOntology, saveDraft, ontologyData } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");

const member = await addMember(env.ws, "u_rf_member", "member");
const NOTE = { kind: "note", title: "文案不写「最低价」", after: "广告和落地页文案不写「最低价」「全网最低」", usage: "写文案时避开", quote: "文案不写最低价" };
const PREF = { kind: "preference", title: "周报按周日开始", after: "我的周报按周日开始算", usage: "只影响你的周报", quote: "我自己的周报按周日开始算" };
const STRAT = { kind: "strategy", title: "双 11 期间 Meta 不超过 70%", after: "11/1–11/11 Meta 花费占比不超过 70%", usage: "按 70% 算", quote: "双 11 这十天 Meta 放到七成", start: "2026-11-01", end: "2026-11-11" };
const DEC = { kind: "decision", title: "11/1 起暂停 TikTok 拉新", after: "预算给 Google 品牌词", usage: "解释花费为什么降了", quote: "11/1 起暂停 TikTok 拉新", start: "2026-11-01" };
const args = (items: unknown[], o: Record<string, unknown> = {}) => ({ title: "双 11 复盘会纪要", source: { kind: "conversation" as const }, items: items as never, ...o });
const learnAs = async (ctx: any, items: unknown[], userText = MINUTES) => {
  const tc = env.tcFor(ctx, { userText, sessionId: "" });
  return S.applyLearning(tc, await planLearning(tc, args(items)), new Set());
};
const mem = async (userId: string) => (await repo(UserMemories).find({ where: { workspaceId: env.ws, userId } })).map((m) => m.content);

test("C1：个人记忆不合并——用户原来那条「周一开始」在，学「周日开始」后撤回，原来那条还在", async () => {
  await writeMemory({ workspaceId: env.ws, userId: env.ownerId }, { content: "我的周报按周一开始算", category: "preference", origin: "user", confidence: 100 }, Date.now());
  const r = await learnAs(env.owner, [PREF]);
  const both = await mem(env.ownerId);
  assert.ok(both.includes("我的周报按周一开始算"), "没有改写原来那条：" + both.join("|"));
  assert.ok(both.includes("我的周报按周日开始算"));
  await S.revertBatch(env.owner, r.batchId);
  assert.ok((await mem(env.ownerId)).includes("我的周报按周一开始算"), "撤回没删掉原来那条");
});

test("C1：成员同一批的几条个人副本互不覆盖（各自一条）", async () => {
  const r = await learnAs(member, [NOTE, STRAT]);
  const rows = await repo(LearnItems).find({ where: { workspaceId: env.ws, batchId: r.batchId } });
  const ids = rows.map((x) => x.personalId);
  assert.equal(new Set(ids).size, 2, JSON.stringify(ids));
  await S.revertBatch(member, r.batchId);
});

test("I1：所有者的清单里看得到每一条写的是什么", async () => {
  const r = await learnAs(member, [NOTE, DEC]);
  const it = (await D.listDecisions(env.owner)).items.find((x) => x.id === `learned:${r.batchId}`)!;
  const reason = decisionText("zh", it.recommendation!.reason);
  assert.match(reason, /文案不写「最低价」：广告和落地页文案不写/);
  assert.match(reason, /11\/1 起暂停 TikTok 拉新：预算给 Google 品牌词/);
  for (const l of ["en", "ja"] as const) assert.notEqual(decisionText(l, it.recommendation!.reason), reason);
  await S.revertBatch(member, r.batchId);
});

test("I2：成员的个人副本太长写不进去时照样交给所有者；偏好那条超长在出卡前写明原因", async () => {
  const long = { ...NOTE, after: "广告和落地页文案不写「最低价」「全网最低」。".repeat(16) };
  const r = await learnAs(member, [long]);
  assert.deepEqual(r.items.map((x) => x.status), ["pending_owner"]);
  const row = await repo(LearnItems).findOneByOrFail({ batchId: r.batchId });
  assert.equal(row.personalId, null);
  assert.ok((await D.listDecisions(env.owner)).items.some((x) => x.id === `learned:${r.batchId}`));
  await S.revertBatch(member, r.batchId);
  const tc = env.tcFor(env.owner, { userText: MINUTES, sessionId: "" });
  const p = await planLearning(tc, args([{ ...PREF, after: "我的周报按周日开始算。".repeat(40) }]));
  assert.equal(p.card.items[0].disabled?.m, "learn::太长了，记忆每条最多 {n} 字");
});

test("I3：所有者记下时一条失败（要替换的那条已经删了），其余照常记下、失败的留在清单里", async () => {
  const irt = await loadInstanceRuntime(env.ws);
  const victim = await insertObject({ ...env.owner, trusted: false }, irt, "strategy", { principle: "临时原则 X", source: "对话录入" });
  const replacing = { ...STRAT, title: "替换临时原则", after: "临时原则改成 Y", start: undefined, end: undefined, replaces: String(victim.object._oid) };
  const r = await learnAs(member, [NOTE, replacing]);
  const { deleteObject } = await import("../server/ontology/objects.ts");
  await deleteObject({ ...env.owner, trusted: false }, irt, String(victim.object._oid), "user");
  const rec = await D.decide(env.owner, `learned:${r.batchId}`, "accept");
  assert.match(decisionText("zh", rec.done), /已记下 1 条/);
  const rows = await repo(LearnItems).find({ where: { workspaceId: env.ws, batchId: r.batchId }, order: { idx: "ASC" } });
  assert.deepEqual(rows.map((x) => x.status), ["active", "pending_owner"]);
  assert.ok((await D.listDecisions(env.owner)).items.some((x) => x.id === `learned:${r.batchId}`), "失败的那条还在清单里");
  await D.revertDecision(env.owner, rec.id);
  await S.revertBatch(member, r.batchId);
});

test("I3 / I8：成员撤回之后所有者的旧清单记下不会把它写进团队；所有者定过的成员不能撤", async () => {
  const r = await learnAs(member, [NOTE]);
  const row = await repo(LearnItems).findOneByOrFail({ batchId: r.batchId });
  await S.revertItem(member, row.id);
  const res = await S.acceptTeam(env.owner, r.batchId);
  assert.deepEqual(res.accepted, []);
  assert.equal((await repo(LearnItems).findOneByOrFail({ id: row.id })).status, "reverted");
  const r2 = await learnAs(member, [{ kind: "definition", title: "大促 ROAS", term: "大促 ROAS", after: "自有口径 ÷ 花费", usage: "按这个算", quote: "大促看 ROAS 一律按我们自己的订单" }]);
  const rec = await D.decide(env.owner, `learned:${r2.batchId}`, "accept");
  const row2 = await repo(LearnItems).findOneByOrFail({ batchId: r2.batchId });
  await assert.rejects(S.revertItem(member, row2.id), /所有者定的/);
  await D.revertDecision(env.owner, rec.id);
  assert.equal((await repo(LearnItems).findOneByOrFail({ id: row2.id })).status, "pending_owner");
  await S.revertBatch(member, r2.batchId);
});

test("I4：学的是已有指标（ROAS）的新口径，本体别的改动不算已生效", async () => {
  const cur = await getOntology(env.owner, "core");
  const roas = (ontologyData(cur).published!.metrics as any[]).find((m) => m.name === "roas" || /ROAS/.test(m.title));
  const r = await learnAs(env.owner, [{ kind: "definition", title: roas.title, term: roas.title, after: "按自有订单算", usage: "按这个算", quote: "大促看 ROAS 一律按我们自己的订单" }, DEC]);
  const v = await S.batchView(env.owner, r.batchId);
  assert.equal(v.items[0].status, "awaiting_check", "第一次建「决策记录」改了本体，口径还没变");
  // 真改了这个指标的定义并发布：算已生效
  const now = await getOntology(env.owner, "core");
  const def = structuredClone(ontologyData(now).published!) as any;
  const m = def.metrics.find((x: any) => x.name === roas.name);
  m.description = "按自有订单算（学一下改的）";
  m.expr = m.expr;
  await saveDraft(env.owner, "core", { definition: def, expectedDraftHash: now.data.draftHash });
  await publish(env.owner, "core");
  assert.equal((await S.batchView(env.owner, r.batchId)).items[0].status, "active");
  await S.revertItem(env.owner, v.items[1].id);
});

test("I5：对话来源的原文只存含原话的那几条消息，不带别的私人内容", async () => {
  const { sessionUserTexts } = await import("../server/engine/user-quote.ts");
  void sessionUserTexts;
  const tc = { ...(env.tcFor(env.owner, { userText: MINUTES, sessionId: "" }) as object) } as any;
  const p = await planLearning(tc, args([NOTE]));
  p.source.texts.push("我的私人笔记：下周三去看牙医，手机 13812345678");
  p.source.full = p.source.texts.join("\n\n");
  const r = await S.applyLearning(tc, p, new Set());
  const page = await repo(Assets).findOneByOrFail({ id: r.assetId! });
  const { getAsset } = await import("../server/assets/repo.ts");
  const a = await getAsset(env.owner, page.id, { withData: true, pageContent: true } as never);
  const html = String((a as any).data?.content ?? "");
  assert.match(html, /文案不写最低价/);
  assert.doesNotMatch(html, /看牙医/);
  await S.revertBatch(env.owner, r.batchId);
});

test("I6：原话太短（两三个字）不算出处；附件按段核对，跨段拼的原话不算", async () => {
  const tc = env.tcFor(env.owner, { userText: MINUTES, sessionId: "" });
  await assert.rejects(planLearning(tc, args([{ ...NOTE, quote: "最低价" }])), /quote 在原文里找不到/);
  const { saveUploads } = await import("../server/engine/uploads.ts");
  const [up] = await saveUploads(env.owner, "sess_rf_i6", [{ name: "纪要.md", mimeType: "text/markdown", data: Buffer.from("文案不写最低价\n平台审核会拒").toString("base64") }]);
  const tc2 = env.tcFor(env.owner, { userText: "学一下", sessionId: "sess_rf_i6" });
  await assert.rejects(planLearning(tc2, args([{ ...NOTE, quote: "文案不写最低价 平台审核会拒" }], { source: { kind: "attachment", id: up.id } })), /quote 在原文里找不到/);
});

test("I7：替换型条目之后有人改过那一条，撤回不覆盖他的修改", async () => {
  const irt = await loadInstanceRuntime(env.ws);
  const x = await insertObject({ ...env.owner, trusted: false }, irt, "strategy", { principle: "原则 A", source: "对话录入" });
  const oid = String(x.object._oid);
  const r = await learnAs(env.owner, [{ ...STRAT, title: "原则 B", after: "原则 B 的说明", start: undefined, end: undefined, replaces: oid }]);
  await updateObject({ ...env.owner, trusted: false }, irt, oid, { principle: "原则 C（同事手改）" });
  const v = await S.batchView(env.owner, r.batchId);
  await assert.rejects(S.revertItem(env.owner, v.items[0].id), /后来又被改过/);
  const now = (await repo(OntoObjects).findOneByOrFail({ id: oid })) as any;
  assert.match(JSON.stringify(now), /原则 C（同事手改）/);
});

test("I9：带「学一下」标签前缀的消息算有材料（首轮满了也不让位）", async () => {
  const { learnMaterialPresent } = await import("../server/learn/tool.ts");
  const base = { ctx: env.owner, sessionId: "" };
  assert.equal(await learnMaterialPresent({ ...base, userText: "学一下：Notion 里的周会页" } as never), true);
  assert.equal(await learnMaterialPresent({ ...base, userText: "Learn this: the weekly page" } as never), true);
  assert.equal(await learnMaterialPresent({ ...base, userText: "覚えて：週次ページ" } as never), true);
  assert.equal(await learnMaterialPresent({ ...base, userText: "上周花了多少" } as never), false);
});

test("I10：所有者不用之后，成员自己那份改写成只对他生效", async () => {
  const r = await learnAs(member, [NOTE]);
  await D.decide(env.owner, `learned:${r.batchId}`, "dismiss");
  const m = await mem(member.userId);
  assert.ok(m.some((x) => x.startsWith("只对你：广告和落地页文案不写")), m.join("|"));
  assert.ok(!m.some((x) => x.startsWith("团队还没定")));
  await S.revertBatch(member, r.batchId);
});

test("编辑者不能改公共本体时，清单里不出含背景信息的成员批（不借这条路写团队背景信息）", async () => {
  const editor = await addMember(env.ws, "u_rf_editor", "editor");
  const { patchOntology } = await import("../server/ontology/defs.ts");
  void patchOntology;
  const r = await learnAs(member, [STRAT]);
  const canEdit = await getOntology({ ...editor, trusted: false }, "core", { need: "edit" }).then(() => true, () => false);
  const listed = (await D.listDecisions(editor)).items.some((x) => x.id === `learned:${r.batchId}`);
  assert.equal(listed, canEdit);
  await S.revertBatch(member, r.batchId);
});
