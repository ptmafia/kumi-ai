// 卡片与正文的对象级核对（2026-10-14 走查 P0-2、复测第 13 条）：shared/cards/card-text.ts
import test from "node:test";
import assert from "node:assert/strict";
import { rowLabelProblems, cardFactsOf, textCardMismatch, totalMismatch, quantitiesIn } from "../shared/cards/card-text.ts";

const g = (title: string) => ({ campaign: { id: "o_" + title, title } });
const rows = [
  { group: g("【zt】【合创】【scarlett】"), value: 0, numerator: 0, denominator: 44.64 },
  { group: g("【xn】【销量-图文】【mirit】【flats】【商详】"), value: 0, numerator: 0, denominator: 32.84 },
  { group: g("【yj】【普通】【margot】"), value: 2.34, numerator: 213.86, denominator: 91.53 },
];
const lookup = (id: string) => (id === "s1" ? { ok: true, value: { metric: { name: "roas" }, rows } } : undefined);
const ref = (r: number, k: string) => ({ $ref: `s1#/rows/${r}/${k}` });

test("卡片一行的对象名和 $ref 引用的结果行对不上：退回并指出名字在哪一行", () => {
  const spec = {
    type: "table",
    data: {
      columns: [{ key: "c", label: "广告活动", type: "text" }, { key: "roas", label: "ROAS", type: "number" }, { key: "spend", label: "花费", type: "currency" }],
      rows: [
        { c: "【zt】【合创】【scarlett】", roas: ref(0, "value"), spend: ref(0, "denominator") },
        // 走查原样：名字是第 1 行的活动，数却引用了第 2 行
        { c: "【xn】【销量-图文】【mirit】【flats】【商详】", roas: ref(2, "value"), spend: ref(2, "denominator") },
      ],
    },
  };
  const ps = rowLabelProblems(spec, lookup);
  assert.equal(ps.length, 1);
  assert.equal(ps[0].row, 2);
  assert.equal(ps[0].refRow, 2);
  assert.equal(ps[0].suggest, 1);
});

test("对象名对得上（含短名）或在结果里找不到时不拦", () => {
  const spec = {
    type: "table",
    data: { columns: [], rows: [{ c: "【yj】【普通】", roas: ref(2, "value") }, { c: "合计", roas: ref(1, "value") }] },
  };
  assert.deepEqual(rowLabelProblems(spec, lookup), []);
});

const card = (r: Record<string, unknown>[], unverified: string[] = []) =>
  cardFactsOf({ type: "table", title: "上周 ROAS 最差的 3 个活动", data: { columns: [{ key: "c", type: "text" }, { key: "roas", type: "number" }, { key: "spend", type: "currency" }], rows: r } }, unverified)!;

test("正文里卡片对象的数要和卡片这一行一致", () => {
  const facts = card([{ c: "【xn】【销量-图文】【mirit】", roas: 2.34, spend: 91.53 }]);
  assert.ok(textCardMismatch("- 【xn】【销量-图文】【mirit】——花了 $32.84，转化价值 $0", [facts]));
  assert.equal(textCardMismatch("- 【xn】【销量-图文】【mirit】——ROAS 2.34，花了 $91.53", [facts]), null);
  // 没有数值的句子、只有序号 / 日期的不管
  assert.equal(textCardMismatch("1. 【xn】【销量-图文】【mirit】10/5 起一直在投", [facts]), null);
});

test("卡片这一行缺数（—）时正文不能给这一行的数", () => {
  const facts = card([{ c: "活动甲", roas: null, spend: null }]);
  assert.ok(textCardMismatch("活动甲：ROAS 0.71，花费 $195.93", [facts]));
  assert.equal(textCardMismatch("活动甲这次没取到数", [facts]), null);
});

test("合计要是算出来的数或卡片某列的合计", () => {
  const facts = card([{ c: "甲", roas: 1, spend: 300 }, { c: "乙", roas: 1, spend: 261 }]);
  assert.ok(totalMismatch("这 2 个活动合计约 $528。", [facts], []));
  assert.equal(totalMismatch("这 2 个活动合计 $561。", [facts], []), null);
  assert.equal(totalMismatch("整周合计花费 $9,669.25。", [facts], [9669.25]), null);
});

test("问最差的 3 个、卡片列了 7 个：按卡片声明的 limit 核对（语言无关设计 WP5 #35，不再按问题和标题的文字认）", async () => {
  const { limitProblems, limitQuoteProblem } = await import("../shared/cards/declared.ts");
  const { parseCardSpec } = await import("../shared/cards/schema.ts");
  const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ c: `c${i}`, v: i }));
  const card = (n: number, extra: Record<string, unknown> = {}) => {
    const p = parseCardSpec({ type: "table", title: "ROAS 最低 Top 7", limit: 3, ...extra, data: { columns: [{ key: "c", label: "活动", type: "text" }, { key: "v", label: "ROAS", type: "number" }], rows: rows(n) } });
    if (!p.ok) throw new Error(p.error);
    return p.spec;
  };
  const none = () => undefined;
  assert.deepEqual(limitProblems(card(7), none).map((p) => p.code), ["mismatch"]);
  assert.deepEqual(limitProblems(card(3), none), [], "标题写什么都不看");
  // 合计行不算一个
  const p = parseCardSpec({ type: "table", title: "x", limit: 2, data: { columns: [{ key: "c", label: "活动", type: "text" }, { key: "v", label: "ROAS", type: "number" }], rows: [...rows(2), { c: "合计", _role: "total", v: 1 }] } });
  assert.ok(p.ok);
  assert.deepEqual(limitProblems((p as any).spec, none), []);
  // 用户原话（只核对、不退回卡片）：要在用户的话里，写了数字时要是这个数
  const ask = ["上周 ROAS 最差的 3 个活动是哪些？"];
  assert.equal(limitQuoteProblem(card(3, { limitQuote: "最差的 3 个" }), ask), null);
  assert.equal(limitQuoteProblem(card(3, { limitQuote: "最差的 5 个" }), ask)?.code, "quote_not_found");
  assert.equal(limitQuoteProblem(card(3, { limitQuote: "最差的 3 个" }), ["最差的 3 个，再看看最差的 5 个"]), null);
  assert.equal(limitQuoteProblem(card(3, { limitQuote: "最差的 5 个" }), ["最差的 3 个，再看看最差的 5 个"])?.code, "mismatch");
  assert.equal(limitQuoteProblem(card(3, { limitQuote: "worst three" }), ["Which are the worst three campaigns?"]), null, "写成文字的数不核对数");
  assert.deepEqual(limitProblems(card(3, { limitQuote: "完全不是用户说的" }), none), [], "limitQuote 对不上不退回卡片");
  // 没声明 limit：不核对（没声明不当成任何一个数）
  const p2 = parseCardSpec({ type: "table", title: "Top 7", data: { columns: [{ key: "c", label: "活动", type: "text" }], rows: rows(7) } });
  assert.ok(p2.ok);
  assert.deepEqual(limitProblems((p2 as any).spec, none), []);
});

test("数值识别：日期、时间、长编号不算", () => {
  assert.deepEqual(quantitiesIn("10/5–10/11 截至 15:42，活动 120247432258090009").map((q) => q.value), []);
  assert.deepEqual(quantitiesIn("花了 $1,234.5，占 12%，约 3.2 万").map((q) => q.value), [1234.5, 12, 32000]);
});

test("英文列名只是碰巧等于别的指标的译名、引用的是比率结果的分母：不算标错（同一张卡片不再被要求重发 3 次）", async () => {
  const { cardMetricConsistency } = await import("../shared/ontology/metric-consistency.ts");
  const vocab = [
    { name: "order_conversion_rate", title: "下单转化率", perspective: "ours" as const, numerator: "weekly_orders_total", denominator: "members_total", numeratorTitle: "本周下单数", denominatorTitle: "成员数" },
    { name: "member_count_metric", title: "会员人数", perspective: "ours" as const, measure: "member_count" },
  ];
  const step = { stepId: "s1", label: "", ok: true, text: "", metric: { name: "order_conversion_rate" } as never, value: { rows: [{ value: 0.25, numerator: 37, denominator: 147 }] } };
  const spec = { type: "table", title: "t", data: { columns: [{ key: "members", label: "Members", type: "number" }], rows: { $ref: "s1#/rows", map: { members: "/denominator" } } } } as never;
  const r = cardMetricConsistency(spec, (id) => (id === "s1" ? (step as never) : undefined), vocab);
  assert.equal(r.labeled, r.consistent);
});
