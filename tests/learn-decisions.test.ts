/**
 * 学一下 × 等你处理（server/decisions/sources/learned.ts，拍板事项 5）：成员学到的团队说法先作为他自己的记忆生效、交给所有者；
 * 所有者的清单里一件（成员自己看不到）；记下 → 团队那份写进去、成员那份收回、口径交给 Kumi 开新对话；撤回 → 回到原样、重新出现；
 * 不用 → 成员那份留着；成员自己撤回 → 所有者那边消失。sqlite / pg 都跑。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { addMember } from "./helpers/apps.ts";
import { learnSetup, MINUTES } from "./helpers/learn-setup.ts";

await setupTestDb("learn-decisions");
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
const { OntoObjects, UserMemories, Sessions } = await import("../server/db/entities.ts");
const { resources } = await import("../server/store.ts");
const { decisionText } = await import("../shared/decisions.ts");

const member = await addMember(env.ws, "u_learn_dm", "member");
const ITEMS = [
  { kind: "strategy", title: "双 11 期间 Meta 不超过 70%", after: "11/1–11/11 Meta 花费占比不超过 70%", usage: "这 11 天给预算建议按 70% 算", quote: "双 11 这十天 Meta 放到七成", replaces: env.oldOid, start: "2026-11-01", end: "2026-11-11" },
  { kind: "note", title: "文案不写「最低价」", after: "广告和落地页文案不写「最低价」「全网最低」", usage: "写文案时避开", quote: "文案不写最低价" },
  { kind: "definition", title: "大促 ROAS", term: "大促 ROAS", after: "大促期间自有口径销售额（含定金）÷ 花费", usage: "问「大促 ROAS」按这个算", quote: "大促看 ROAS 一律按我们自己的订单" },
  { kind: "preference", title: "周报按周日开始", after: "我的周报按周日开始算", usage: "只影响你的周报", quote: "我自己的周报按周日开始算" },
];
const learn = async () => {
  const tc = env.tcFor(member, { userText: MINUTES, sessionId: "" });
  return S.applyLearning(tc, await planLearning(tc, { title: "双 11 复盘会纪要", source: { kind: "conversation" }, items: ITEMS as never }), new Set());
};
const mine = async () => (await repo(UserMemories).find({ where: { workspaceId: env.ws, userId: member.userId } })).map((m) => m.content);
const strategies = async () => (await repo(OntoObjects).find({ where: { workspaceId: env.ws, type: "strategy" } })).filter((r) => r.deletedAt == null).length;
const teamNote = async () => (await resources(env.owner, "memory")).some((m) => (m.data as any).scope === "workspace" && String((m.data as any).content).includes("全网最低"));

test("成员确认：团队条目先对他生效（口径不先生效），交给所有者；所有者清单里一件，成员看不到", async () => {
  const r = await learn();
  assert.deepEqual(r.items.map((x) => [x.kind, x.status]), [["strategy", "pending_owner"], ["note", "pending_owner"], ["definition", "pending_owner"], ["preference", "active"]]);
  const m = await mine();
  assert.ok(m.some((x) => x.startsWith("团队还没定（已交给 owner）：11/1–11/11 Meta")), m.join("|"));
  assert.ok(m.some((x) => x.includes("全网最低")));
  assert.ok(!m.some((x) => x.includes("含定金")), "口径类定下来之前不先生效");
  assert.equal(await strategies(), 1, "团队的还没写");
  const desk = await D.listDecisions(env.owner);
  const it = desk.items.find((x) => x.id === `learned:${r.batchId}`)!;
  assert.ok(it, JSON.stringify(desk.items.map((x) => x.id)));
  assert.equal(it.urgency, "later");
  assert.equal(decisionText("zh", it.title), "u_learn_dm想让团队记住「双 11 复盘会纪要」里的 3 条");
  assert.equal(decisionText("zh", it.blocker), "学一下 · 记给对方自己的已经生效");
  assert.equal(decisionText("zh", it.recommendation!.text), "推荐记下 3 条（口径 1 条检查过才生效）");
  assert.equal(decisionText("zh", it.recommendation!.reason), "要记的：双 11 期间 Meta 不超过 70%：11/1–11/11 Meta 花费占比不超过 70%；文案不写「最低价」：广告和落地页文案不写「最低价」「全网最低」；大促 ROAS：大促期间自有口径销售额（含定金）÷ 花费。第 1 条会替换现有的「Meta 花费占比不超过 60%」");
  for (const l of ["en", "ja"] as const) {
    for (const x of [it.title, it.blocker, it.recommendation!.text, it.recommendation!.reason, ...it.actions.map((a) => a.label)]) assert.notEqual(decisionText(l, x), decisionText("zh", x), `${l}: ${x.m}`);
  }
  assert.ok(!(await D.listDecisions({ ...member })).items.some((x) => x.kind === "learned"), "成员自己看不到");
  const v = await S.batchView(member, r.batchId);
  assert.equal(v.owner, "owner");
  assert.deepEqual(v.items.map((x) => [x.status, x.canRevert]), [["pending_owner", true], ["pending_owner", true], ["pending_owner", true], ["active", true]]);
});

test("所有者记下：团队那份写进去、成员那份收回、口径交给 Kumi 开新对话；撤回回到原样、重新出现", async () => {
  const id = (await D.listDecisions(env.owner)).items.find((x) => x.kind === "learned")!.id;
  const rec = await D.decide(env.owner, id, "accept");
  assert.equal(decisionText("zh", rec.done), "已记下 3 条；口径 1 条 Kumi 在新对话里准备变更卡");
  assert.equal(rec.link?.name, "chat");
  const s = await repo(Sessions).findOneByOrFail({ id: (rec.link as { sessionId: string }).sessionId });
  assert.equal(s.createdBy, env.ownerId);
  assert.equal(await strategies(), 2);
  assert.ok(await teamNote());
  const m = await mine();
  assert.ok(!m.some((x) => x.startsWith("团队还没定")), "个人那份收回");
  assert.ok(m.some((x) => x.includes("周日开始")), "只关于他的不动");
  assert.ok(!(await D.listDecisions(env.owner)).items.some((x) => x.id === id), "不再列出");
  const v = await S.batchView(member, id.slice(8));
  assert.deepEqual(v.items.map((x) => [x.status, x.decidedBy ?? null, x.canRevert]), [["active", "owner", false], ["active", "owner", false], ["awaiting_check", "owner", false], ["active", null, true]]);
  await D.revertDecision(env.owner, rec.id);
  assert.equal(await strategies(), 1);
  assert.ok(!(await teamNote()));
  assert.ok((await mine()).some((x) => x.startsWith("团队还没定（已交给 owner）：11/1–11/11")), "个人那份恢复");
  assert.ok((await D.listDecisions(env.owner)).items.some((x) => x.id === id), "回到清单");
});

test("所有者不用：成员那份留着、结果卡写没采用；成员自己撤回后所有者那边消失", async () => {
  const id = (await D.listDecisions(env.owner)).items.find((x) => x.kind === "learned")!.id;
  const rec = await D.decide(env.owner, id, "dismiss");
  assert.equal(decisionText("zh", rec.done), "不记了，对方自己的那份还在");
  assert.ok((await mine()).some((x) => x.startsWith("只对你：11/1–11/11")), "成员那份留着，改写成只对他生效");
  const v = await S.batchView(member, id.slice(8));
  assert.deepEqual(v.items.slice(0, 3).map((x) => x.status), ["declined", "declined", "declined"]);
  const r2 = await learn();
  assert.ok((await D.listDecisions(env.owner)).items.some((x) => x.id === `learned:${r2.batchId}`));
  await S.revertBatch(member, r2.batchId);
  assert.ok(!(await D.listDecisions(env.owner)).items.some((x) => x.id === `learned:${r2.batchId}`));
});
