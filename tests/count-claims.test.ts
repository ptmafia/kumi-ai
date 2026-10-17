// 「N 个…在 X 以上 / 以下」这类计数的核对（门槛 H01-2：两个模型都把 618 的 10 个活动数错——ds「6 个在 2 以上、4 个不到 2」、
// sonnet「7 个在 2 以上」，实际 ROAS ≥ 2 的是 5 个）：
//   - compute_metric 的分组结果附按值从高到低的名单（byValue），问题里带阈值时附阈值上下的个数（thresholdCounts）；
//   - 运行保护核对回答里的计数说法与这次分组结果是否一致，不一致补一轮重写（count），提醒里给出按结果数出的个数。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";

await setupTestDb("count-claims");
after(teardownTestDb);
const cc = await import("../shared/ontology/count-claims.ts");
const g = await import("../server/ontology/grounding.ts");
const lg = await import("../server/engine/loop-guard.ts");
const rs = await import("../server/engine/durable/run-state.ts");

// 618 的 10 个活动（scripts/gate/data.ts）：≥ 2 的 5 个，< 2 的 5 个
const ROAS618 = [3.0, 2.6, 2.2, 1.8, 1.3, 0.9, 3.5, 2.4, 1.6, 1.0];

test("认出回答里的计数说法（中 / 英 / 日）；没有阈值的计数、只有阈值没有个数的不算", () => {
  const pick = (t: string) => cc.countClaims(t).map(({ count, threshold, dir }) => ({ count, threshold, dir }));
  assert.deepEqual(pick("10 个活动里 7 个在 2 以上，有 3 个偏弱。"), [{ count: 7, threshold: 2, dir: "above" }]);
  assert.deepEqual(pick("6 个活动在 2 以上，4 个不到 2，其中 2 个基本白干。"), [
    { count: 6, threshold: 2, dir: "above" },
    { count: 4, threshold: 2, dir: "below" },
  ]);
  assert.deepEqual(pick("ROAS 低于 1 的有 2 个。"), [{ count: 2, threshold: 1, dir: "below" }]);
  assert.deepEqual(pick("2 以上的活动有 5 个。"), [{ count: 5, threshold: 2, dir: "above" }]);
  assert.deepEqual(pick("有 5 个活动 ROAS 在 2.0 以上"), [{ count: 5, threshold: 2, dir: "above" }]);
  assert.deepEqual(pick("5 of the 10 campaigns are above 2, and 2 campaigns came in below 1."), [
    { count: 5, threshold: 2, dir: "above" },
    { count: 2, threshold: 1, dir: "below" },
  ]);
  assert.deepEqual(pick("10 件中 5 件が 2 以上でした。"), [{ count: 5, threshold: 2, dir: "above" }]);
  assert.deepEqual(pick("花费在 1 万以上的活动要重点看。"), [], "没有个数");
  assert.deepEqual(pick("10 个活动里有 2 个基本白干。"), [], "没有阈值");
  assert.deepEqual(pick("双 11 有 3 个渠道。618 投得怎么样？"), []);
});

test("计数对不对：≥ / > 与 < / ≤ 两种边界都认；对不上的给出按结果数出的个数", () => {
  const groups = [{ title: "ROAS（平台口径）", values: ROAS618 }];
  assert.equal(cc.countMismatch("10 个活动里 5 个在 2 以上，5 个不到 2。", groups), null);
  assert.equal(cc.countMismatch("低于 1 的有 2 个。", groups), null, "≤ 1 是 2 个（含 1.0）");
  assert.equal(cc.countMismatch("低于 1 的有 1 个。", groups), null, "< 1 是 1 个");
  const bad = cc.countMismatch("10 个活动里 7 个在 2 以上，有 3 个偏弱。", groups);
  assert.ok(bad);
  assert.deepEqual(bad!.facts, [{ title: "ROAS（平台口径）", n: 10, threshold: 2, atOrAbove: 5, below: 5 }]);
  assert.ok(cc.countMismatch("6 个活动在 2 以上，4 个不到 2。", groups));
  assert.equal(cc.countMismatch("7 个在 2 以上。", []), null, "这次没有分组结果：不核对");
  assert.equal(cc.countMismatch("整体是赚的，ROAS 2.34。", groups), null, "没有计数说法");
});

test("问题里的阈值；分组结果按值从高到低的名单与阈值上下的个数", () => {
  assert.deepEqual(cc.questionThresholds("ROAS 2 以上的活动有几个"), [2]);
  assert.deepEqual(cc.questionThresholds("哪些活动 ROAS 低于 1.5？花费超过 1000 的呢"), [1.5, 1000]);
  assert.deepEqual(cc.questionThresholds("618 投得怎么样"), []);
  assert.deepEqual(cc.questionThresholds("双 11 各渠道 ROAS（平台口径）"), []);
  const rows = ROAS618.map((v, i) => ({ group: { campaign: { id: `c${i}`, title: `活动 ${i + 1}` } }, value: v }));
  rows.push({ group: { campaign: { id: "cx", title: "没数据" } }, value: null as never });
  const r = cc.valueRanking(rows as never, [2]);
  assert.equal(r?.byValue.length, 10, "没有值的不排");
  assert.deepEqual(r?.byValue[0], { group: "活动 7", value: 3.5 });
  assert.deepEqual(r?.byValue.at(-1), { group: "活动 6", value: 0.9 });
  assert.deepEqual(r?.thresholdCounts, [{ threshold: 2, atOrAbove: 5, below: 5 }]);
  assert.equal(cc.valueRanking(rows.slice(0, 2) as never, [])?.byValue.length, 2);
  assert.equal(cc.valueRanking(rows.slice(0, 1) as never, []), null, "一行不用排");
});

const rec = (runId: string) => ({ runId, tc: { labels: new Map([["compute_metric", "x"]]), approvalPolicy: new Map(), showCard: true, askUser: "on" }, locale: "zh" }) as never;
const answer = (text: string) => [{ role: "user", content: "618 投得怎么样" }, { role: "assistant", content: [{ type: "text", text }], stopReason: "stop" }] as never;
const result618 = { metric: { name: "p618.roas", title: "ROAS（平台口径）" }, rows: ROAS618.map((v, i) => ({ group: { campaign: { title: `活动 ${i + 1}` } }, value: v })), total: { value: 2.34 } };

test("运行保护：计数对不上这次的分组结果时补一轮重写（count），提醒里写按结果数出的个数；对得上不补", () => {
  g.noteComputed("run-count-bad", result618);
  g.noteComputed("run-count-ok", result618);
  const n = lg.askNudgeFor(rec("run-count-bad"), answer("618 整体投得不错：ROAS 2.34。10 个活动里 7 个在 2 以上，有 3 个偏弱。"));
  assert.equal(n?.kind, "count");
  assert.match(n!.content, /5 at ≥ 2/, "中性英文的提醒（fix/reply-language）");
  assert.match(n!.content, /5 at < 2/);
  assert.ok(rs.isNudgeText(n!.content), "会话里不显示这条提醒");
  assert.ok(rs.isRewriteNudgeText(n!.content), "重写后的回答替换被重写的那条");
  assert.equal(lg.askNudgeFor(rec("run-count-ok"), answer("618 整体投得不错：ROAS 2.34。10 个活动里 5 个在 2 以上，5 个不到 2。")), null);
});

test("提醒整段是一个括号（走查的假模型按「（提醒：…）」整段剥掉）：指标名里的括注不提前合上括号", async () => {
  const envPath = "../scripts/walkthrough-env.mjs"; // 脚本没有类型声明：按路径变量导入
  const { stripReminder } = (await import(envPath)) as { stripReminder: (t: string) => string };
  const { countReminder } = await import("../shared/run-guard.ts");
  for (const lang of ["zh", "en", "ja"] as const) {
    const t = countReminder(lang, [{ title: "ROAS（平台口径）", n: 10, threshold: 2, atOrAbove: 5, below: 5 }]);
    assert.equal(stripReminder("答" + t).trim(), "答", lang);
    assert.ok(rs.isNudgeText(t), lang);
  }
});

test("计数说法写在出卡片之前的那段文字里（结论 → show_card → 收尾）也核对；取数之前的文字不算这次回答（门槛重跑 ds H01-2）", () => {
  g.noteComputed("run-count-seg", result618);
  const said = (text: string, call: string) => ({ content: [{ type: "text", text }, { type: "toolCall", id: "c1", name: call, arguments: {} }] });
  const r = rec("run-count-seg");
  lg.noteAnswerMessage(r, "assistant", said("我先取 10 个活动 7 个在 2 以上的数。", "compute_metric") as never);
  lg.noteAnswerMessage(r, "toolResult", { toolName: "compute_metric", content: [] } as never);
  assert.equal(lg.askNudgeFor(r, answer("618 整体是赚的，ROAS 2.34。")), null, "取数之前说的不算");
  const r2 = rec("run-count-seg");
  lg.noteAnswerMessage(r2, "assistant", said("明细看下面这张表：ROAS 低于 1.5 的有 4 个活动。", "show_card") as never);
  lg.noteAnswerMessage(r2, "toolResult", { toolName: "show_card", content: [] } as never);
  const n = lg.askNudgeFor(r2, answer("需要我再往下看吗？"));
  assert.equal(n?.kind, "count", "出卡片之前那段文字里的计数也核对");
  assert.match(n!.content, /3 at < 1\.5/);
});
