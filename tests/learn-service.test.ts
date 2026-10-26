/**
 * 学一下的写入、结果与撤回（server/learn/service.ts）：所有者确认后每条落到它的地方（带结束日期的新原则和旧原则并存、
 * 第一次写的类顺手建、主推每个商品一行、团队记忆、个人记忆、口径等检查）；原文存成页面；替换型条目撤回后旧值复原；
 * 全部撤回；别人不能撤；口径发布后结果卡显示已生效；HTTP 接口。sqlite / pg 都跑。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";
import { addMember } from "./helpers/apps.ts";
import { learnSetup, MINUTES } from "./helpers/learn-setup.ts";

await setupTestDb("learn-service");
const env = await learnSetup();
after(async () => {
  await env.close();
  await teardownTestDb();
});
const { planLearning } = await import("../server/learn/plan.ts");
const S = await import("../server/learn/service.ts");
const { repo } = await import("../server/db/data-source.ts");
const { OntoObjects, UserMemories, LearnItems, Assets } = await import("../server/db/entities.ts");
const { resources } = await import("../server/store.ts");
const { getOntology, saveDraft, ontologyData } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");

const ITEMS = [
  { kind: "strategy", title: "双 11 期间 Meta 不超过 70%", after: "11/1–11/11 Meta 花费占比不超过 70%", usage: "这 11 天给预算建议按 70% 算", quote: "双 11 这十天 Meta 放到七成", replaces: env.oldOid, start: "2026-11-01", end: "2026-11-11" },
  { kind: "definition", title: "大促 ROAS", term: "大促 ROAS", after: "大促期间自有口径销售额（含定金）÷ 花费", usage: "问「大促 ROAS」按这个算", quote: "大促看 ROAS 一律按我们自己的订单" },
  { kind: "note", title: "文案不写「最低价」", after: "广告和落地页文案不写「最低价」「全网最低」", usage: "写文案时避开", quote: "文案不写最低价" },
  { kind: "decision", title: "11/1 起暂停 TikTok 拉新", after: "预算给 Google 品牌词", usage: "解释 11 月 TikTok 花费为什么降了", quote: "11/1 起暂停 TikTok 拉新", start: "2026-11-01" },
  { kind: "featured", title: "双 11 主推羊毛大衣", products: ["羊毛大衣 驼色", "羊毛大衣 黑色"], after: "双 11 主推", usage: "首页盯这几款的库存", quote: "双 11 主推羊毛大衣驼色" },
  { kind: "preference", title: "周报按周日开始", after: "我的周报按周日开始算", usage: "只影响你的周报", quote: "我自己的周报按周日开始算" },
];
const args = (items: unknown[] = ITEMS) => ({ title: "双 11 复盘会纪要", source: { kind: "conversation" as const }, items: items as never, same: 3 });
const live = async (type: string) => (await repo(OntoObjects).find({ where: { workspaceId: env.ws, type } })).filter((r) => r.deletedAt == null);
const valuesOf = (r: { core?: unknown; data?: unknown }) => JSON.parse(String((r as any).core ?? (r as any).data ?? "{}"));

let batchId = "";

test("所有者确认：每条落到它的地方；原文存成页面；口径等检查", async () => {
  const tc = env.tcFor(env.owner, { userText: MINUTES, sessionId: "" });
  const plan = await planLearning(tc, args());
  const r = await S.applyLearning(tc, plan, new Set());
  batchId = r.batchId;
  assert.deepEqual(r.items.map((x) => [x.kind, x.status]), [["strategy", "active"], ["definition", "awaiting_check"], ["note", "active"], ["decision", "active"], ["featured", "active"], ["preference", "active"]], JSON.stringify(r.items));
  const strategies = await live("strategy");
  assert.equal(strategies.length, 2, "带结束日期的新原则和一直有效的旧原则并存");
  assert.equal((await live("decision_log")).length, 1, "决策记录这一类第一次用时建上");
  assert.equal((await live("monthly_featured")).length, 2, "主推每个商品一行");
  const team = (await resources(env.owner, "memory")).filter((m) => (m.data as any).scope === "workspace");
  assert.ok(team.some((m) => (m.data as any).content.includes("全网最低")));
  const mine = await repo(UserMemories).find({ where: { workspaceId: env.ws, userId: env.ownerId } });
  assert.ok(mine.some((m) => m.content.includes("周日开始")));
  const page = await repo(Assets).findOneByOrFail({ id: r.assetId! });
  assert.equal(page.kind, "page");
  assert.equal(page.name, "双 11 复盘会纪要");
  const v = await S.batchView(env.owner, batchId);
  assert.equal(v.source.assetId, r.assetId);
  assert.equal(v.mine, true);
  assert.deepEqual(v.items.map((x) => x.canRevert), [true, true, true, true, true, true]);
  // 来源写「学一下 · 原文名」
  const fresh = strategies.find((x) => String(x.id) !== env.oldOid)!;
  assert.match(JSON.stringify(fresh), /学一下 · 双 11 复盘会纪要/);
});

test("口径：发布了同名指标以后，结果卡显示已生效、不能在这里撤回", async () => {
  const cur = await getOntology(env.owner, "core");
  const def = structuredClone(ontologyData(cur).published!) as any;
  const base = def.metrics.find((m: any) => m.name === "roas") ?? def.metrics[0];
  def.metrics.push({ ...structuredClone(base), name: "promo_roas", title: "大促 ROAS", synonyms: [] });
  await saveDraft(env.owner, "core", { definition: def, expectedDraftHash: cur.data.draftHash });
  await publish(env.owner, "core");
  const v = await S.batchView(env.owner, batchId);
  assert.equal(v.items[1].status, "active");
  assert.equal(v.items[1].canRevert, false);
});

test("别人不能撤；学的人撤回一条；全部撤回后剩下的都撤了、旧原则还在", async () => {
  const other = await addMember(env.ws, "u_learn_other", "editor");
  const v = await S.batchView(env.owner, batchId);
  await assert.rejects(S.revertItem(other, v.items[2].id), /只有学的人能撤回/);
  await S.revertItem(env.owner, v.items[2].id);
  assert.ok(!(await resources(env.owner, "memory")).some((m) => (m.data as any).content?.includes("全网最低")), "团队记忆拿掉");
  await assert.rejects(S.revertItem(env.owner, v.items[2].id), /已经撤回过了/);
  const after = await S.revertBatch(env.owner, batchId);
  assert.deepEqual(after.items.map((x) => x.status), ["reverted", "active", "reverted", "reverted", "reverted", "reverted"]);
  const strategies = await live("strategy");
  assert.deepEqual(strategies.map((x) => String(x.id)), [env.oldOid]);
  assert.equal((await live("monthly_featured")).length, 0);
  assert.ok(!(await repo(UserMemories).find({ where: { workspaceId: env.ws, userId: env.ownerId } })).some((m) => m.content.includes("周日开始")));
});

test("替换型（新原则不带结束日期）：改写旧的那条；撤回后旧值原样回来", async () => {
  const tc = env.tcFor(env.owner, { userText: MINUTES, sessionId: "" });
  const item = { ...ITEMS[0], title: "Meta 花费占比不超过 70%", after: "长期放宽到 70%", start: undefined, end: undefined };
  const plan = await planLearning(tc, args([item]));
  const r = await S.applyLearning(tc, plan, new Set());
  const rows = await live("strategy");
  assert.equal(rows.length, 1);
  assert.match(JSON.stringify(rows[0]), /Meta 花费占比不超过 70%/);
  const v = await S.batchView(env.owner, r.batchId);
  await S.revertItem(env.owner, v.items[0].id);
  const back = await live("strategy");
  assert.match(JSON.stringify(back[0]), /Meta 花费占比不超过 60%/);
  assert.doesNotMatch(JSON.stringify(back[0]), /学一下/);
});

test("勾掉的不记；HTTP：结果卡与撤回接口", async () => {
  const tc = env.tcFor(env.owner, { userText: MINUTES, sessionId: "" });
  const plan = await planLearning(tc, args([ITEMS[2], ITEMS[5]]));
  await assert.rejects(S.applyLearning(tc, plan, new Set([0, 1])), /一条都没勾/);
  const r = await S.applyLearning(tc, plan, new Set([1]));
  assert.deepEqual(r.items.map((x) => x.kind), ["note"]);
  const g = await env.app.request(`/learnings/batches/${r.batchId}`);
  assert.equal(g.status, 200, g.text);
  assert.equal(g.body.items.length, 1);
  const rv = await env.app.request(`/learnings/batches/${r.batchId}/revert`, "POST", {});
  assert.equal(rv.status, 200, rv.text);
  assert.equal(rv.body.items[0].status, "reverted");
  const nope = await env.app.request(`/learnings/batches/lb_nope`);
  assert.equal(nope.status, 404);
  assert.equal(await repo(LearnItems).count({ where: { workspaceId: env.ws, batchId: r.batchId } }), 1);
});
