// 语言无关设计 WP5：卡片结构字段（列的 period / field、行的 _date / _role、卡片的 compare / limit / limitQuote / highlights、邮件的 unsubscribeUrl）。
// 模型声明，服务端只拿声明和引用的计算做确定性比对；列名、行名、副标题、用户的话是哪种语言都不影响结果。
// 审计例句（#2 #3 #27 #31 #35 #92 #105 #109）的判法在 tests/lang-wp5-checkers.ts，由 tests/lang-wp2-repro.test.ts 按 must_pass 跑。
import test from "node:test";
import assert from "node:assert/strict";
import { parseCardSpec } from "../shared/cards/schema.ts";
import { cardDeclaredRefusal, compareProblems, inferDeclarations, periodProblems, rowDateProblems, totalRowProblems } from "../shared/cards/declared.ts";
import { resolveCard } from "../shared/cards/resolve.ts";
import { alignRefs } from "../shared/cards/ref-align.ts";
import { CARD_ROW_ROLES, HIGHLIGHT_RELATIONS } from "../shared/declared/index.ts";
import { dailyCalc, lookupOf } from "./lang-wp5-checkers.ts";

const spec = (args: unknown) => {
  const p = parseCardSpec(args);
  if (!p.ok) throw new Error(p.error);
  return p.spec;
};
const LAST = dailyCalc("2026-10-05", 7);
const PREV = dailyCalc("2026-09-28", 7);
const steps = { a: LAST, b: PREV };
const lookup = lookupOf(steps);

test("schema：列 / 系列 / 指标项的 period、field，行的 _date / _role，卡片的 compare / limit / limitQuote / highlights，邮件的 unsubscribeUrl 都收", () => {
  const ok = parseCardSpec({
    type: "table",
    title: "x",
    compare: PREV.period,
    limit: 3,
    limitQuote: "최악 3개",
    highlights: [{ rows: [0], column: "v", relation: "lowest", against: { rows: [1, 2] } }],
    data: { columns: [{ key: "c", label: "c", type: "text" }, { key: "v", label: "v", type: "number", period: LAST.period, field: "roas" }], rows: [{ c: "a", _date: "2026-10-05", v: 1 }, { c: "합계", _role: "total", v: 2 }] },
  });
  assert.ok(ok.ok, ok.ok ? "" : ok.error);
  assert.ok(parseCardSpec({ type: "kpi", title: "x", data: { items: [{ label: "a", value: 1, period: LAST.period, field: "spend", compare: { value: 2, label: "b", period: PREV.period } }] } }).ok);
  assert.ok(parseCardSpec({ type: "chart", title: "x", data: { kind: "line", x: { key: "d", label: "d", type: "time" }, series: [{ key: "v", label: "v", period: LAST.period }], rows: [{ d: "2026-10-05", _date: "2026-10-05", v: 1 }] } }).ok);
  for (const u of ["https://shop.example/baja", "mailto:baja@shop.example", "{{unsubscribe_url}}", "*|UNSUB|*"]) assert.ok(parseCardSpec({ type: "email", title: "x", data: { fromName: "a", fromAddress: "a@b.c", subject: "s", html: "<p>x</p>", unsubscribeUrl: u } }).ok, u);
  assert.deepEqual([...CARD_ROW_ROLES], ["total"]);
  assert.ok(HIGHLIGHT_RELATIONS.includes("lowest"));
});

test("schema：取值不对就退回（_date 不是真实日期、_role 不是 total、period 倒着写、列 key 用了保留键、unsubscribeUrl 是一句话）", () => {
  const table = (rows: unknown[], col: Record<string, unknown> = {}) => parseCardSpec({ type: "table", title: "x", data: { columns: [{ key: "v", label: "v", type: "number", ...col }], rows } });
  const err = (r: ReturnType<typeof parseCardSpec>) => (r.ok ? "" : r.error);
  assert.match(err(table([{ v: 1, _date: "10/5" }])), /_date must be the row's date written YYYY-MM-DD/);
  assert.match(err(table([{ v: 1, _date: "2026-02-30" }])), /_date/);
  assert.match(err(table([{ v: 1, _role: "合计" }])), /_role can only be "total"/);
  assert.match(err(table([{ v: 1 }], { period: { from: "2026-10-11", to: "2026-10-05" } })), /is after/);
  assert.match(err(parseCardSpec({ type: "table", title: "x", data: { columns: [{ key: "_role", label: "r", type: "text" }], rows: [] } })), /reserved row keys/);
  assert.match(err(parseCardSpec({ type: "email", title: "x", data: { fromName: "a", fromAddress: "a@b.c", subject: "s", unsubscribeUrl: "Darse de baja" } })), /unsubscribeUrl must be a link/);
  assert.equal(parseCardSpec({ type: "table", title: "x", limit: 0, data: { columns: [{ key: "v", label: "v", type: "number" }], rows: [] } }).ok, false);
});

test("period / _date 没声明：不要求、不退回；服务端从引用补（一次计算 → 它的期间；一次算两周再按列拆 → 这一列实际引用的那几天；各列同一天的行补 _date；推不出的不补）", () => {
  const two = spec({ type: "kpi", title: "x", data: { items: [{ label: "지난주", value: { $ref: "a#/total/value" } }, { label: "지지난주", value: { $ref: "b#/total/value" } }, { label: "직접", value: 5 }] } });
  assert.deepEqual(periodProblems(two, lookup), []);
  const k = inferDeclarations(two as any, lookup) as any;
  assert.deepEqual(k.data.items.map((i: any) => i.period ?? null), [LAST.period, PREV.period, null]);
  assert.equal((two.data as any).items[0].period, undefined, "不改原来的 spec");
  const lk = lookupOf({ c: dailyCalc("2026-09-28", 14), a: LAST });
  const split = spec({ type: "table", title: "x", data: { columns: [{ key: "p", label: "p", type: "number" }, { key: "l", label: "l", type: "number" }, { key: "s", label: "s", type: "number" }], rows: [0, 1].map((i) => ({ p: { $ref: `c#/rows/${i}/value` }, l: { $ref: `c#/rows/${7 + i}/value` }, s: { $ref: `a#/rows/${i}/value` } })) } });
  const t = inferDeclarations(split as any, lk) as any;
  assert.deepEqual(t.data.columns.map((c: any) => c.period), [{ from: "2026-09-28", to: "2026-09-29" }, { from: "2026-10-05", to: "2026-10-06" }, LAST.period]);
  assert.deepEqual(t.data.rows.map((r: any) => r._date ?? null), [null, null], "各列是不同的日子：不补");
  const same = spec({ type: "table", title: "x", data: { columns: [{ key: "l", label: "l", type: "number" }, { key: "s", label: "s", type: "number" }], rows: [{ l: { $ref: "c#/rows/7/value" }, s: { $ref: "a#/rows/0/value" } }] } });
  assert.equal((inferDeclarations(same as any, lk) as any).data.rows[0]._date, "2026-10-05");
});

test("period：对比值的时间比主值还晚（挂反了）→ 退回；声明的期间比引用的计算短、却引用了合计 → 退回；差值列（$calc 取两段）不按单段核对", () => {
  const swapped = spec({ type: "kpi", title: "x", data: { items: [{ label: "x", value: { $ref: "b#/total/value" }, compare: { value: { $ref: "a#/total/value" }, label: "y" } }] } });
  assert.deepEqual(periodProblems(swapped, lookup).map((p) => [p.field, p.code]), [["data.items[0].compare", "mismatch"]]);
  const twoWeeks = { c: dailyCalc("2026-09-28", 14) };
  const total = spec({ type: "kpi", title: "x", data: { items: [{ label: "x", value: { $ref: "c#/total/value" }, period: LAST.period }] } });
  assert.match(periodProblems(total, lookupOf(twoWeeks))[0].hint, /is a value for 2026-09-28\.\.2026-10-11\. Reference a computation of 2026-10-05\.\.2026-10-11/);
  // 引用两周计算里落在声明期间里的那一天：没问题
  const day = spec({ type: "kpi", title: "x", data: { items: [{ label: "x", value: { $ref: "c#/rows/8/value" }, period: LAST.period }] } });
  assert.deepEqual(periodProblems(day, lookupOf(twoWeeks)), []);
  const diff = spec({
    type: "table",
    title: "x",
    data: {
      columns: [{ key: "a", label: "a", type: "number", period: LAST.period }, { key: "b", label: "b", type: "number", period: PREV.period }, { key: "d", label: "Δ", type: "number", period: LAST.period }],
      rows: [{ _date: "2026-10-05", a: { $ref: "a#/rows/0/value" }, b: { $ref: "b#/rows/0/value" }, d: { $calc: { op: "diff", args: [{ $ref: "a#/rows/0/value" }, { $ref: "b#/rows/0/value" }] } } }],
    },
  });
  assert.deepEqual(periodProblems(diff, lookup), []);
  assert.deepEqual(rowDateProblems(diff, lookup), []);
});

test("period：引用一次更长计算里落在声明期间里的那几天，这一轮另有一次正好是这段的计算——不当成挂反（不误退回）", () => {
  const lk = lookupOf({ c: dailyCalc("2026-09-28", 14), a: LAST, b: PREV });
  const card = spec({ type: "table", title: "x", data: { columns: [{ key: "x", label: "x", type: "number", period: LAST.period }, { key: "y", label: "y", type: "number", period: PREV.period }], rows: [{ _date: "2026-10-05", x: { $ref: "c#/rows/7/value" }, y: { $ref: "b#/rows/0/value" } }] } });
  assert.deepEqual(periodProblems(card, lk, ["a", "b", "c"]), []);
  assert.deepEqual(rowDateProblems(card, lk), []);
});

test("_date：一次算两周再按列拆、差额列也声明了期间——$calc 里两项各取两周里对位的那天，不误退回（稳定性对照 T-weekdiff）；取错一天照样退回", () => {
  const lk = lookupOf({ c: dailyCalc("2026-10-05", 14) });
  const THIS = { from: "2026-10-12", to: "2026-10-18" };
  const card = (prevRow: number) =>
    spec({
      type: "table",
      title: "x",
      data: {
        columns: [{ key: "last", label: "上周", type: "number", period: LAST.period }, { key: "this", label: "这周", type: "number", period: THIS }, { key: "diff", label: "差额", type: "number", period: THIS }],
        rows: [{ _date: "2026-10-06", last: { $ref: "c#/rows/1/value" }, this: { $ref: "c#/rows/8/value" }, diff: { $calc: { op: "diff", args: [{ $ref: "c#/rows/8/value" }, { $ref: `c#/rows/${prevRow}/value` }] } } }],
      },
    });
  assert.deepEqual(rowDateProblems(card(1), lk), []);
  assert.deepEqual(periodProblems(card(1), lk), []);
  assert.equal(rowDateProblems(card(2), lk).length, 1);
});

test("_date：一次算两周再按列拆、列没声明期间（卡片只引用一次计算，不要求）——每列按它实际引用的那几天当范围，行声明的是后一周的日期也不误退回（稳定性对照 T-daypair）", () => {
  const lk = lookupOf({ c: dailyCalc("2026-10-05", 14) });
  const card = (prevRow: number) =>
    spec({
      type: "table",
      title: "x",
      data: {
        columns: [{ key: "prev", label: "ROAS（上上周）", type: "number" }, { key: "last", label: "ROAS（上周）", type: "number" }],
        rows: [0, 1, 2].map((k) => ({ _date: `2026-10-1${2 + k}`, prev: { $ref: `c#/rows/${k === 1 ? prevRow : k}/value` }, last: { $ref: `c#/rows/${7 + k}/value` } })),
      },
    });
  assert.deepEqual(rowDateProblems(card(1), lk), []);
  assert.deepEqual(rowDateProblems(card(2), lk).map((p) => [p.detail!.row, p.detail!.column]), [[1, "ROAS（上上周）"]]);
});

test("_date：两列声明了期间时按在期间里的位置对位（月对月也对：10/10 对 9/10），不只按星期", () => {
  const oct = dailyCalc("2026-10-01", 31);
  const sep = dailyCalc("2026-09-01", 30);
  const card = (sepRow: number) =>
    spec({ type: "table", title: "x", data: { columns: [{ key: "o", label: "Oktober", type: "number", period: oct.period }, { key: "s", label: "September", type: "number", period: sep.period }], rows: [{ _date: "2026-10-10", o: { $ref: "o#/rows/9/value" }, s: { $ref: `s#/rows/${sepRow}/value` } }] } });
  const lk = lookupOf({ o: oct, s: sep });
  assert.deepEqual(rowDateProblems(card(9), lk), []);
  assert.deepEqual(rowDateProblems(card(10), lk).map((p) => [p.detail!.expected, p.detail!.suggest]), [["2026-09-10", 9]]);
});

test("_role: total：只有声明的合计行能引用合计；只按日期分组的结果整行引用合计也算汇总行（结构）", () => {
  const byDay = { d: { ...LAST, groupBy: ["date"] } };
  const weekRow = spec({ type: "table", title: "x", data: { columns: [{ key: "c", label: "c", type: "text" }, { key: "v", label: "v", type: "number" }], rows: [{ c: "Semana completa", v: { $ref: "d#/total/value" } }] } });
  assert.deepEqual(totalRowProblems(weekRow, lookupOf(byDay)), []);
});

test("compare：声明了对比期间、卡片里真有那段时间的数 → 通过，解析后的卡片带上 compare；副标题原样（不再按「对比 / vs」删）", () => {
  const card = spec({ type: "kpi", title: "x", subtitle: "Oct 5–11 · vs last week", compare: PREV.period, data: { items: [{ label: "x", value: { $ref: "a#/total/value" }, compare: { value: { $ref: "b#/total/value" }, label: "y" } }] } });
  assert.deepEqual(compareProblems(card, lookup), []);
  const r = resolveCard(card, lookup).card;
  assert.equal(r.subtitle, "Oct 5–11 · vs last week");
  assert.deepEqual(r.compare, PREV.period);
  const none = spec({ type: "kpi", title: "x", compare: PREV.period, data: { items: [{ label: "x", value: { $ref: "a#/total/value" } }] } });
  assert.match(compareProblems(none, lookup)[0].hint, /no number on this card comes from a computation of that period/);
});

test("compare：一次算了两周再按列拆、或直接写数（sources 写了那次计算）也算有对比期间的数；卡片级的声明写进 data 里时挪到外层", async () => {
  const two = { c: dailyCalc("2026-09-28", 14), b: PREV };
  const split = spec({ type: "table", title: "x", compare: PREV.period, data: { columns: [{ key: "x", label: "x", type: "number", period: LAST.period }, { key: "y", label: "y", type: "number", period: PREV.period }], rows: [{ x: { $ref: "c#/rows/7/value" }, y: { $ref: "c#/rows/0/value" } }] } });
  assert.deepEqual(compareProblems(split, lookupOf(two)), []);
  const typed = spec({ type: "kpi", title: "x", compare: PREV.period, sources: [{ stepId: "b" }], data: { items: [{ label: "x", value: 100 }] } });
  assert.deepEqual(compareProblems(typed, lookupOf(two)), []);
  const { prepareCardArgs } = await import("../shared/cards/schema.ts");
  const moved = prepareCardArgs({ type: "table", title: "x", data: { limit: 3, limitQuote: "3 개", compare: PREV.period, columns: [{ key: "v", label: "v", type: "number" }], rows: [] } }) as Record<string, any>;
  assert.equal(moved.limit, 3);
  assert.deepEqual(moved.compare, PREV.period);
  assert.ok(!("limit" in moved.data) && !("compare" in moved.data));
  assert.ok(parseCardSpec(moved).ok);
});

test("没声明 _date：差值 $calc 取的那天和这一行自己的格子不是同一天 → 退回（结构，不用知道这一行该是哪天）", () => {
  const card = (k: number) =>
    spec({
      type: "table",
      title: "x",
      data: {
        columns: [{ key: "a", label: "Semana pasada", type: "number", period: LAST.period }, { key: "b", label: "Semana anterior", type: "number", period: PREV.period }, { key: "d", label: "Δ", type: "number" }],
        rows: [{ a: { $ref: "a#/rows/5/value" }, b: { $ref: "b#/rows/5/value" }, d: { $calc: { op: "diff", args: [{ $ref: "a#/rows/5/value" }, { $ref: `b#/rows/${k}/value` }] } } }],
      },
    });
  assert.deepEqual(rowDateProblems(card(5), lookup), []);
  assert.deepEqual(rowDateProblems(card(6), lookup).map((p) => [p.field, p.detail!.suggest]), [["data.rows[0].d", 5]]);
});

test("compute_metric 带对比期（结果的 previous）：#/previous/… 与按天行的 /previous 按对比期认——compare、列的期间、行的日期都对得上；挂反照样退回", () => {
  const withPrev = { ...LAST, rows: LAST.rows.map((r, i) => ({ ...r, previous: 50 + i })), previous: { period: PREV.period, total: { value: 350 } } };
  const lk = lookupOf({ m: withPrev });
  const kpi = spec({ type: "kpi", title: "x", compare: PREV.period, data: { items: [{ label: "Sitzungen", value: { $ref: "m#/total/value" }, compare: { value: { $ref: "m#/previous/total/value" }, label: "Vortag" } }] } });
  assert.deepEqual(compareProblems(kpi, lk), []);
  assert.deepEqual(periodProblems(kpi, lk), []);
  const table = (a: string, b: string) =>
    spec({ type: "table", title: "x", data: { columns: [{ key: "a", label: "a", type: "number", period: LAST.period }, { key: "b", label: "b", type: "number", period: PREV.period }], rows: [{ _date: "2026-10-06", a: { $ref: `m#/rows/1/${a}` }, b: { $ref: `m#/rows/1/${b}` } }] } });
  assert.deepEqual(periodProblems(table("value", "previous"), lk), []);
  assert.deepEqual(rowDateProblems(table("value", "previous"), lk), []);
  assert.equal(periodProblems(table("previous", "value"), lk).length, 2);
});

test("声明写法不对不退回：期间写成字符串能认就改成 { from, to }、认不出（last_week / 上周）就去掉；_date 不是日期、_role 不是 total 的去掉；按日期分组的日期不当对象名", async () => {
  const { prepareCardArgs } = await import("../shared/cards/schema.ts");
  const raw = {
    type: "table",
    title: "x",
    compare: "上周",
    data: {
      columns: [{ key: "a", label: "a", type: "number", period: "2026-10-05..2026-10-11" }, { key: "b", label: "b", type: "number", period: "last_week" }, { key: "c", label: "c", type: "number", period: "2026-10-18" }],
      rows: [{ a: 1, b: 2, c: 3, _date: "10/5", _role: "item" }, { a: 1, b: 2, c: 3, _role: "total" }],
    },
  };
  const p = parseCardSpec(prepareCardArgs(raw));
  assert.ok(p.ok, p.ok ? "" : p.error);
  const d = (p as any).spec.data;
  assert.deepEqual(d.columns.map((c: any) => c.period ?? null), [LAST.period, null, { from: "2026-10-18", to: "2026-10-18" }]);
  assert.equal((p as any).spec.compare, undefined);
  assert.deepEqual(Object.keys(d.rows[0]).sort(), ["a", "b", "c"]);
  assert.equal(d.rows[1]._role, "total");
  const { rowLabelProblems } = await import("../shared/cards/card-text.ts");
  const card = spec({ type: "table", title: "x", data: { columns: [{ key: "d", label: "d", type: "text" }, { key: "v", label: "v", type: "number" }], rows: [{ d: "10-12 / 10-05", v: { $ref: "a#/rows/0/value" } }] } });
  assert.deepEqual(rowLabelProblems(card, lookup), []);
});

test("界面：副标题后面按界面语言写声明的对比期间", async () => {
  const { subtitleText } = await import("../src/features/cards/CardView.tsx");
  const { setLocaleInPlace: setLocale } = await import("../src/lib/i18n.ts");
  setLocale("zh");
  assert.equal(subtitleText({ subtitle: "10/12–10/18", compare: { from: "2026-10-05", to: "2026-10-11" } }), "10/12–10/18 · 对比 10/5–10/11");
  setLocale("en");
  assert.equal(subtitleText({ compare: { from: "2026-10-05", to: "2026-10-11" } }), "vs 10/5–10/11");
  setLocale("ja");
  assert.match(subtitleText({ compare: { from: "2026-10-05", to: "2026-10-05" } })!, /との比較$/);
  setLocale("zh");
  assert.equal(subtitleText({}), null);
});

test("退回文字：英文、一行一项「字段 (原因码): 修正说明」，结尾写怎么重发", () => {
  const swapped = spec({ type: "kpi", title: "x", data: { items: [{ label: "a", value: { $ref: "b#/total/value" }, period: LAST.period }] } });
  const text = cardDeclaredRefusal(periodProblems(swapped, lookup));
  assert.match(text, /^Declared fields need fixing:\n- data\.items\[0\] \(mismatch\): /);
  assert.match(text, /call show_card again with the same title/);
});

test("ref-align：编号抄错时按列声明的期间与 field（指标名）自动对正，不按列名", () => {
  const spend = (from: string) => ({ ...dailyCalc(from, 7), metric: { name: "spend", title: "Gasto" } });
  const roas = (from: string) => ({ ...dailyCalc(from, 7), metric: { name: "roas", title: "ROAS" } });
  const all = [
    { stepId: "t1", tool: "set_task_title", ok: true, value: { ok: true } },
    { stepId: "s1", tool: "compute_metric", ok: true, value: spend("2026-10-05") },
    { stepId: "s2", tool: "compute_metric", ok: true, value: spend("2026-09-28") },
    { stepId: "r1", tool: "compute_metric", ok: true, value: roas("2026-10-05") },
  ];
  const card = spec({ type: "kpi", title: "x", data: { items: [{ label: "지난주", value: { $ref: "t1#/total/value" }, period: LAST.period, field: "spend" }] } });
  const { realigned, ambiguous } = alignRefs(card, all);
  assert.deepEqual(ambiguous, []);
  assert.deepEqual(realigned.map((r) => [r.to, r.why]), [["s1", "period"]]);
});
