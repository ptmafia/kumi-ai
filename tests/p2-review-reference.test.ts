/**
 * p2 打磨 1：「等你处理」里的评审对照团队的「策略与原则」给一句参考（server/decisions/review-reference.ts）。
 *   - 没有生效的策略与原则：不调模型、不写；
 *   - 有：list 不等模型——第一次在后台生成（pending、清单带 refreshIn），再取一次带上参考；一张评审、一种语言、一版策略只生成一次；
 *   - 模型说的策略必须是给出的标题之一（逐字），否则不写；说「没有相关的」不写；出错 10 分钟内不再调；
 *   - 模型看到的内容有上限（卡片 2400 字、说明 300 字、策略最多 12 条 × 240 字）；
 *   - 参考不改主按钮（仍是「打开评审」），第二行去掉「Kumi 不替你判断」那句（落款在参考框里）。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";
import { addMember } from "./helpers/apps.ts";
import { decisionText } from "../shared/decisions.ts";

await setupTestDb("p2-review-reference");
const app = await startApp();
after(async () => {
  await app.close();
  await teardownTestDb();
});
const { repo } = await import("../server/db/data-source.ts");
const { Memberships } = await import("../server/db/entities.ts");
const RR = await import("../server/decisions/review-reference.ts");
const S = await import("../server/decisions/service.ts");
const { startCardReview } = await import("../server/engine/reviews.ts");
type Ctx = import("../server/store.ts").Context;

const ws = app.workspace;
const owner: Ctx = { workspaceId: ws, userId: (await repo(Memberships).findOneByOrFail({ workspaceId: ws, role: "owner" })).userId, role: "owner" };
const lin = await addMember(ws, "u_ref_lin", "editor");
const zh = (x: unknown) => decisionText("zh", x as never);

const STRATS = [
  { id: "o1", title: "新客获取优先", text: '{"原则":"Q4 预算向拉新倾斜，再营销不超过 40%"}' },
  { id: "o2", title: "不打价格战", text: '{"原则":"不做低于 8 折的折扣"}' },
];
let strategies = STRATS;
RR._setStrategiesForTests(async () => strategies);
const prompts: { system: string; user: string }[] = [];
let answer: string | (() => Promise<string>) = '{"strategy":"新客获取优先","note":"方案把 70% 预算放在再营销，和这条不一致，可以确认一下比例"}';
RR._setCompleterForTests(async (_ctx, p) => {
  prompts.push(p);
  return typeof answer === "string" ? answer : answer();
});
const flush = () => RR._settledForTests();

const card = (title: string, rows = 3) => ({
  kind: "card" as const,
  v: 1 as const,
  card: { type: "compare", title, data: { items: Array.from({ length: rows }, (_, i) => ({ id: `v${i}`, title: `方案 ${i}`, body: `再营销 ${60 + i}%，拉新 ${40 - i}%` })), select: "single" } },
  verification: { status: "ok" },
});
async function review(title: string, rows = 3) {
  return startCardReview(owner, { stepId: `step_${title}`, details: card(title, rows) as never, reviewers: [{ userId: lin.userId, required: true }], instructions: "看一下渠道分配" } as never);
}
const itemOf = async (id: string, now = Date.now()) => (await S.listDecisions(lin, { now })).items.find((x) => x.id === `review:${id}`)!;

test("有相关策略：发起后后台生成；清单里带参考框（对照哪条），主按钮仍是「打开评审」", async () => {
  prompts.length = 0;
  const r = await review("下周 Meta 预算分配");
  await flush();
  assert.equal(prompts.length, 1, "发起评审时就排了一次（评审人一种语言）");
  const it = await itemOf(r.id);
  assert.equal(zh(it.reference!.text), "方案把 70% 预算放在再营销，和这条不一致，可以确认一下比例");
  assert.equal(zh(it.reference!.source), "对照策略与原则「新客获取优先」");
  assert.equal(it.recommendation, undefined, "参考不是推荐");
  assert.equal(it.actions.find((a) => a.primary)?.id, "open");
  assert.match(zh(it.blocker), /^评审 · .*在等你的意见$/, "有参考时第二行不再写「Kumi 不替你判断」（落款在参考框里）");
  await itemOf(r.id);
  assert.equal(prompts.length, 1, "同一张评审、同一版策略不再调");
  // 模型看到的：评审标题、说明、卡片内容、策略标题与内容
  assert.match(prompts[0].user, /下周 Meta 预算分配/);
  assert.match(prompts[0].user, /看一下渠道分配/);
  assert.match(prompts[0].user, /新客获取优先/);
  assert.match(prompts[0].system, /Simplified Chinese/);
  assert.match(prompts[0].system, /not.*approve|Do not decide/i);
});

const useStrategies = (xs: typeof STRATS) => {
  strategies = xs;
  RR._setStrategiesForTests(async () => strategies);
};

test("没有策略与原则：不调模型、不写，第二行照旧", async () => {
  useStrategies([]);
  prompts.length = 0;
  const r = await review("没有策略时");
  await flush();
  const it = await itemOf(r.id);
  assert.equal(prompts.length, 0);
  assert.equal(it.reference, undefined);
  assert.match(zh(it.blocker), /不替你判断/);
  useStrategies(STRATS);
});

test("模型说的策略不在清单里、或说没有相关的：不写；出错 10 分钟内不再调", async () => {
  answer = '{"strategy":"品牌安全第一","note":"编的一条"}';
  const a = await review("编了一条策略");
  await flush();
  assert.equal((await itemOf(a.id)).reference, undefined);
  answer = '{"strategy":null}';
  const b = await review("都不相关");
  await flush();
  assert.equal((await itemOf(b.id)).reference, undefined);
  prompts.length = 0;
  answer = async () => {
    throw new Error("upstream 500");
  };
  const c = await review("模型出错");
  await flush();
  assert.equal((await itemOf(c.id)).reference, undefined);
  await flush();
  await itemOf(c.id);
  await flush();
  assert.equal(prompts.length, 1, "失败后 10 分钟内不再调");
  answer = '{"strategy":"新客获取优先","note":"恢复后的参考"}';
  await itemOf(c.id, Date.now() + 11 * 60_000);
  await flush();
  assert.equal(zh((await itemOf(c.id, Date.now() + 11 * 60_000)).reference?.text), "恢复后的参考");
});

test("模型没给出文字（思考把输出额度用完、空回答）：当出错处理，10 分钟后再试，不当成「没有相关策略」记死", async () => {
  prompts.length = 0;
  answer = "";
  const r = await review("空回答");
  await flush();
  assert.equal((await itemOf(r.id)).reference, undefined);
  await flush();
  assert.equal(prompts.length, 1);
  answer = '{"strategy":"新客获取优先","note":"再试后的参考"}';
  const later = Date.now() + 11 * 60_000;
  await itemOf(r.id, later);
  await flush();
  assert.equal(prompts.length, 2, "10 分钟后再试");
  assert.equal(zh((await itemOf(r.id, later)).reference?.text), "再试后的参考");
});

test("缓存不在时（重启过 / 策略改过）：list 不等模型，先不写、带 refreshIn，再取一次就有了", async () => {
  answer = '{"strategy":"不打价格战","note":"折扣写到 7 折，低于不打价格战的 8 折底线"}';
  const r = await review("双 11 折扣方案");
  await flush();
  RR._resetReviewReferencesForTests();
  let release!: () => void;
  const gate = new Promise<void>((x) => (release = x));
  answer = async () => {
    await gate;
    return '{"strategy":"不打价格战","note":"折扣写到 7 折，低于不打价格战的 8 折底线"}';
  };
  const desk = await S.listDecisions(lin);
  const it = desk.items.find((x) => x.id === `review:${r.id}`)!;
  assert.equal(it.reference, undefined, "没等模型");
  assert.ok(desk.refreshIn && desk.refreshIn > 0, "告诉界面过一会儿再取");
  release();
  await flush();
  // 同时最多生成 3 张：界面按 refreshIn 再取几次，排到这张就有了；全部生成完之后不再带 refreshIn
  let again = await S.listDecisions(lin);
  for (let i = 0; i < 10 && again.refreshIn; i++) {
    await flush();
    again = await S.listDecisions(lin);
  }
  assert.equal(zh(again.items.find((x) => x.id === `review:${r.id}`)!.reference?.source), "对照策略与原则「不打价格战」");
  assert.equal(again.refreshIn, undefined);
  // 策略改了：重新对照一次
  prompts.length = 0;
  answer = '{"strategy":"新客获取优先","note":"改了策略之后的参考"}';
  useStrategies([...STRATS, { id: "o3", title: "新加的一条", text: "{}" }]);
  let d = await S.listDecisions(lin);
  const open = d.items.filter((x) => x.kind === "review").length;
  for (let i = 0; i < 10 && d.refreshIn; i++) {
    await flush();
    d = await S.listDecisions(lin);
  }
  assert.equal(prompts.length, open, "每张开着的评审按新策略重新对照一次（分批，每批最多 3 张）");
  await S.listDecisions(lin);
  await flush();
  assert.equal(prompts.length, open, "之后不再调");
  useStrategies(STRATS);
});

test("模型看到的内容有上限：卡片 ≤ 2400 字、策略最多 12 条", () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ id: `s${i}`, title: `策略 ${i}`, text: "x".repeat(1000) }));
  const p = RR.referencePrompt({ id: "r", name: "大表", instructions: "y".repeat(2000), snapshot: JSON.stringify(card("大表", 5000)) }, many, "en");
  const content = /<content>([\s\S]*)<\/content>/.exec(p.user)![1];
  assert.ok(content.length <= RR.REF_CARD_MAX + 1, String(content.length));
  assert.equal((p.user.match(/^- 「策略 /gm) ?? []).length, RR.REF_STRATEGIES_MAX);
  assert.ok(!p.user.includes("x".repeat(RR.REF_STRATEGY_MAX + 1)));
  assert.ok(!p.user.includes("y".repeat(RR.REF_INSTRUCTIONS_MAX + 1)));
  assert.match(p.system, /English/);
  assert.equal(RR.parseReference('好的：{"strategy":"不打价格战","note":"a\\nb"}', STRATS)?.note, "a b");
  assert.equal(RR.parseReference("不是 JSON", STRATS), null);
  // 真实模型小对照里见到的：照着清单的写法带上了括号（「新客获取优先」/ “No price wars”）——去掉首尾的括号引号再逐字比
  assert.equal(RR.parseReference('{"strategy":"「新客获取优先」","note":"再营销 70%"}', STRATS)?.strategy, "新客获取优先");
  assert.equal(RR.parseReference('{"strategy":"“不打价格战”","note":"x"}', STRATS)?.strategy, "不打价格战");
});

test("复核 I2：读策略慢（冷启动的大本体）时清单不等它——评审照常列出、不变成「取不到」，参考下一次再给", async () => {
  RR._resetReviewReferencesForTests();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  RR._setStrategiesForTests(async () => {
    await gate;
    return STRATS;
  });
  answer = '{"strategy":"新客获取优先","note":"慢策略之后的参考"}';
  const t0 = Date.now();
  const desk = await S.listDecisions(lin);
  assert.ok(Date.now() - t0 < 2500, `没等读策略（${Date.now() - t0}ms）`);
  assert.ok(!desk.gaps.some((g) => g.kind === "review"), "评审这一类没有变成取不到");
  assert.ok(desk.items.some((x) => x.kind === "review"));
  assert.ok(desk.refreshIn, "告诉界面过一会儿再取");
  release();
  await new Promise((r) => setTimeout(r, 50));
  await S.listDecisions(lin);
  await flush();
  const again = await S.listDecisions(lin);
  assert.ok(again.items.some((x) => x.kind === "review" && x.reference), "下一次就有参考了");
  useStrategies(STRATS);
});

test("复核 I3：一次列出很多张没生成过的评审，同时只调 3 次模型，其余下一次再排", async () => {
  RR._resetReviewReferencesForTests();
  useStrategies([...STRATS, { id: "o9", title: "又一条", text: "{}" }]);
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let running = 0;
  let peak = 0;
  answer = async () => {
    running++;
    peak = Math.max(peak, running);
    await gate;
    running--;
    return '{"strategy":null}';
  };
  const open = (await S.listDecisions(lin)).items.filter((x) => x.kind === "review").length;
  assert.ok(open > 3, `开着的评审够多（${open}）`);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(peak, 3, `同时最多 3 次（${peak}）`);
  release();
  await flush();
  useStrategies(STRATS);
});

test("复核 M7：标题本身带括号的策略，模型原样写回也认", () => {
  const xs = [{ id: "q1", title: "「新客」优先", text: "{}" }];
  assert.equal(RR.parseReference('{"strategy":"「新客」优先","note":"x"}', xs)?.strategy, "「新客」优先");
});

test("复核二轮 M3：策略过了 30 秒要重读时，先用上一次读到的（参考不会每 30 秒闪一下）", async () => {
  useStrategies(STRATS);
  const ctx = { workspaceId: ws, userId: lin.userId, role: "editor" as const };
  assert.equal((await RR.activeStrategies(ctx, 1_000)).length, 2);
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  RR._setStrategiesForTests(async () => {
    await gate;
    return [...STRATS, { id: "o5", title: "第三条", text: "{}" }];
  }, { keepCache: true });
  const t0 = Date.now();
  const stale = await RR.activeStrategies(ctx, 1_000 + 31_000);
  assert.ok(Date.now() - t0 < 200, "没等新的");
  assert.equal(stale.length, 2, "先用上一次的");
  release();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal((await RR.activeStrategies(ctx, 1_000 + 32_000)).length, 3, "读完就换成新的");
  useStrategies(STRATS);
});
