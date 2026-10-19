// WP0 声明字段规范（设计 3.1）：原因码、userQuote 匹配（11 种语言 + 混写）、ISO 区间核对、periodKind 和预设一致、
// 枚举 / 阈值 / 引用的通用校验、退回文字（和 show_card / ask_user 的退回同一套：抛 Error，文字给模型看）。
import test from "node:test";
import assert from "node:assert/strict";
import {
  DECLARED_ERROR_CODES,
  PERIOD_KINDS,
  PERIOD_SOURCES,
  SCOPES,
  METRIC_PARTS,
  THRESHOLD_CMPS,
  OPTION_ROLES,
  COLUMN_ROLES,
  DECLARED_PII_LEVELS,
  MEMORY_KINDS,
  MIN_QUOTE_GRAPHEMES,
  verifyQuote,
  checkQuote,
  verifyIsoRange,
  verifyPeriodKind,
  checkRequired,
  checkEnum,
  checkThreshold,
  checkRef,
  declaredError,
  firstError,
  declaredRefusalText,
  refuseDeclared,
  DeclaredRefusal,
  type DeclaredError,
} from "../shared/declared/index.ts";

test("原因码与字段取值的封闭集合（设计 3.1 字段目录）", () => {
  assert.deepEqual([...DECLARED_ERROR_CODES], ["missing", "enum", "iso", "range", "quote_not_found", "ref_unresolved", "mismatch"]);
  assert.deepEqual([...PERIOD_KINDS], ["calendar", "rolling"]);
  assert.deepEqual([...PERIOD_SOURCES], ["user", "default"]);
  assert.deepEqual([...SCOPES], ["single", "all_variants"]);
  assert.deepEqual([...METRIC_PARTS], ["numerator", "denominator"]);
  assert.deepEqual([...THRESHOLD_CMPS], ["gt", "gte", "lt", "lte", "eq"]);
  assert.deepEqual([...OPTION_ROLES], ["combo", "none", "other", "exclude", "new_scenario", "existing_scenario"]);
  assert.deepEqual([...COLUMN_ROLES], ["identifier", "title", "event_time", "measure", "dimension"]);
  assert.deepEqual([...DECLARED_PII_LEVELS], ["none", "contact", "identity", "sensitive"]);
  assert.deepEqual([...MEMORY_KINDS], ["preference", "definition", "format_rule", "fact"]);
  assert.equal(MIN_QUOTE_GRAPHEMES, 2);
});

test("verifyQuote：11 种语言 + 混写，fold 后是某条用户消息的子串", () => {
  const ok: Array<[string, string, string]> = [
    ["zh", "上周的花费是多少", "上周的花费"],
    ["zh 全角", "看下ＲＯＡＳ", "roas"],
    ["en", "Send me the report every Monday", "EVERY monday"],
    ["ja", "先週のＲＯＡＳを教えて", "先週のROAS"],
    ["ja 半角カナ", "ｷｬﾝﾍﾟｰﾝの成果", "キャンペーン"],
    ["ko", "지난주 서울 매출", "서울"],
    ["ko 分解字母", "지난주 서울 매출".normalize("NFD"), "서울 매출"],
    ["es", "Envíame cada lunes el informe", "enviame cada lunes"],
    ["de", "Nur die Filiale in München", "munchen"],
    ["de ß", "Umsatz Hauptstraße", "HAUPTSTRASSE"],
    ["fr", "Les ventes à Paris cet été", "a paris cet ete"],
    ["pt-BR", "Promoção de verão da loja", "promocao de verao"],
    ["th", "ยอดขายสัปดาห์ที่แล้ว", "สัปดาห์ที่แล้ว"],
    ["vi", "Doanh thu ở Hà Nội tuần trước", "ha noi"],
    ["vi đ", "Cửa hàng Đà Nẵng", "da nang"],
    ["id", "Penjualan di Jakarta minggu lalu", "jakarta minggu lalu"],
    ["中英", "上周 Meta 的 ROAS 怎么样", "meta 的 roas"],
    ["日英", "先週の Google Ads の CPA", "google ads の cpa"],
    ["韩英", "지난주 Meta ROAS 알려줘", "meta roas"],
    ["西英", "¿Cómo va el ROAS de Meta esta semana?", "roas de meta"],
    ["空白合并", "every   Monday\nplease", "every monday please"],
  ];
  for (const [lang, said, quote] of ok) assert.equal(verifyQuote(quote, ["别的消息", said]), true, `${lang}: 「${quote}」应能在「${said}」里找到`);

  const no: Array<[string, string, string]> = [
    ["没说过", "上周的花费是多少", "本月"],
    ["泰文去掉声调后不算同一个词", "ยอดขายสัปดาห์ที่แล้ว", "สปดาห"],
    ["日文浊点不去", "ガイドを見て", "カイト"],
    ["西里尔 й 不去", "Отчёт за май", "маи"],
    ["一个字素不够", "上周的花费", "上"],
    ["一个拉丁字母不够", "a report", "a"],
    ["一个 emoji（旗帜）不够", "🇯🇵 sales", "🇯🇵"],
    ["泰文一个组合字不够", "กันยายน", "กั"],
    ["空引文", "上周的花费", "   "],
  ];
  for (const [why, said, quote] of no) assert.equal(verifyQuote(quote, [said]), false, `${why}: 「${quote}」不应通过`);
  // 跨两条消息拼起来的片段不算
  assert.equal(verifyQuote("monday please", ["every Monday", "please"]), false);
  assert.equal(verifyQuote("上周", []), false);
  assert.equal(verifyQuote(undefined as unknown as string, ["上周"]), false);
});

test("checkQuote：缺 → missing；不在原话里 → quote_not_found；通过 → null", () => {
  assert.equal(checkQuote("region", "서울", ["지난주 서울 매출"]), null);
  assert.equal(checkQuote("region", "", ["x"])?.code, "missing");
  assert.equal(checkQuote("region", undefined, ["x"])?.code, "missing");
  const e = checkQuote("needs[0].userQuote", "Berlin", ["Nur München"]);
  assert.equal(e?.code, "quote_not_found");
  assert.equal(e?.field, "needs[0].userQuote");
  assert.match(e!.hint, /exact words/i);
});

test("verifyIsoRange：合法、缺端点、不是 ISO 日期、开始晚于结束、超过天数", () => {
  assert.equal(verifyIsoRange({ from: "2026-10-05", to: "2026-10-11" }), null);
  assert.equal(verifyIsoRange({ from: "2026-10-05", to: "2026-10-05" }), null);
  assert.equal(verifyIsoRange({ from: "2026-10-05" } as { from: string; to: string })?.code, "missing");
  assert.equal(verifyIsoRange(null as unknown as { from: string; to: string })?.code, "missing");
  assert.equal(verifyIsoRange({ from: "2026-02-30", to: "2026-03-01" })?.code, "iso");
  assert.equal(verifyIsoRange({ from: "2026/10/05", to: "2026-10-11" })?.code, "iso");
  assert.equal(verifyIsoRange({ from: "2026-10-05T00:00", to: "2026-10-11" })?.code, "iso");
  assert.equal(verifyIsoRange({ from: "05/10/2026", to: "11/10/2026" })?.code, "iso");
  const r = verifyIsoRange({ from: "2026-10-11", to: "2026-10-05" });
  assert.equal(r?.code, "range");
  assert.equal(r?.field, "period");
  assert.equal(verifyIsoRange({ from: "2026-10-01", to: "2026-10-07" }, { maxDays: 7 }), null);
  assert.equal(verifyIsoRange({ from: "2026-10-01", to: "2026-10-08" }, { maxDays: 7 })?.code, "range");
  assert.equal(verifyIsoRange({ from: "x", to: "2026-10-08" }, { field: "columns[1].period" })?.field, "columns[1].period.from");
});

test("verifyPeriodKind：日历周 / 月必须是 calendar，last_N_days 必须是 rolling，具体日期两者都行", () => {
  assert.equal(verifyPeriodKind("last_week", "calendar"), null);
  assert.equal(verifyPeriodKind("this_month", "calendar"), null);
  assert.equal(verifyPeriodKind("last_week", "rolling")?.code, "mismatch");
  assert.equal(verifyPeriodKind("last_7_days", "rolling"), null);
  assert.equal(verifyPeriodKind("last_45_days", "rolling"), null);
  assert.equal(verifyPeriodKind("last_7_days", "calendar")?.code, "mismatch");
  assert.equal(verifyPeriodKind("today", "calendar"), null);
  assert.equal(verifyPeriodKind("yesterday", "rolling"), null);
  assert.equal(verifyPeriodKind({ from: "2026-10-05", to: "2026-10-11" }, "calendar"), null);
  assert.equal(verifyPeriodKind({ from: "2026-10-05", to: "2026-10-11" }, "rolling"), null);
  assert.equal(verifyPeriodKind("last_week", "weekly" as never)?.code, "enum");
  assert.equal(verifyPeriodKind("last_week", undefined as never)?.code, "missing");
  assert.equal(verifyPeriodKind("someday" as never, "calendar")?.code, "enum");
});

test("通用校验：必填、枚举（可选）、阈值、引用；firstError 取第一个", () => {
  assert.equal(checkRequired("basis", undefined)?.code, "missing");
  assert.equal(checkRequired("basis", "")?.code, "missing");
  assert.equal(checkRequired("basis", [])?.code, "missing");
  assert.equal(checkRequired("basis", 0), null);
  assert.equal(checkRequired("featured", false), null);
  assert.equal(checkEnum("scope", "all_variants", SCOPES), null);
  const e = checkEnum("scope", "all", SCOPES);
  assert.equal(e?.code, "enum");
  assert.match(e!.hint, /single.*all_variants/);
  assert.equal(checkEnum("scope", undefined, SCOPES)?.code, "missing");
  assert.equal(checkEnum("scope", undefined, SCOPES, { optional: true }), null);
  assert.equal(checkThreshold("threshold", { cmp: "gt", value: 2 }), null);
  assert.equal(checkThreshold("threshold", { cmp: "gte", value: 0.5 }), null);
  assert.equal(checkThreshold("threshold", { cmp: "bigger", value: 2 })?.code, "enum");
  assert.equal(checkThreshold("threshold", { cmp: "gt", value: "2" })?.code, "missing");
  assert.equal(checkThreshold("threshold", { cmp: "gt", value: Number.NaN })?.code, "missing");
  assert.equal(checkThreshold("threshold", undefined)?.code, "missing");
  assert.equal(checkThreshold("threshold", undefined, { optional: true }), null);
  assert.equal(checkThreshold("threshold", { cmp: "x", value: 2 })?.field, "threshold.cmp");
  assert.equal(checkRef("$ref", true), null);
  assert.equal(checkRef("$ref", false, "call_1#/rows/0")?.code, "ref_unresolved");
  assert.match(checkRef("$ref", false, "call_1#/rows/0")!.hint, /call_1#\/rows\/0/);
  assert.equal(firstError(null, undefined, declaredError("enum", "a", "x"), declaredError("iso", "b", "y"))?.field, "a");
  assert.equal(firstError(null, null), null);
});

test("退回：文字给模型看（英文、带字段与原因码）；refuseDeclared 有错就抛 DeclaredRefusal，没错不抛", () => {
  const errs: DeclaredError[] = [declaredError("quote_not_found", "region.userQuote", "Quote the user's exact words."), declaredError("enum", "scope", "Use one of: single, all_variants.")];
  const text = declaredRefusalText(errs);
  assert.match(text, /region\.userQuote \(quote_not_found\): Quote the user's exact words\./);
  assert.match(text, /scope \(enum\)/);
  assert.doesNotMatch(text, /[぀-ヿ㐀-鿿]/, "退回文字只用英文");
  assert.throws(() => refuseDeclared(errs), (e: unknown) => e instanceof DeclaredRefusal && e instanceof Error && e.errors.length === 2 && e.message === text);
  assert.doesNotThrow(() => refuseDeclared([]));
  assert.doesNotThrow(() => refuseDeclared([null, undefined]));
  assert.throws(() => refuseDeclared([null, declaredError("missing", "periodKind", "Declare periodKind.")]), DeclaredRefusal);
});
