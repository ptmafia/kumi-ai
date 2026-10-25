// WP8 取数参数声明（语言无关设计 3.1；审计 #10 #29 #59 #80 #81 #103 #112 #113 #128 #145 #146）：
// 期间性质、用户的说法、主推、同名几件、分子分母、阈值、口径由模型在 compute_metric / query_objects / resolve_entity 里声明，
// 服务端确定性核对、按声明执行；不再从用户原话里认（weekFixed、featuredAuto、wantsAllVariants、basisFromText、BOTH、persistIntent、saidTime、
// questionThresholds、relativePhrasesOf、perCapitaHit 已删）。纯函数部分在这里；要跑运行的在 tests/kumi-ask-first.test.ts（口径闸）、
// tests/ctx-demo-v9.test.ts（主推、同名几件）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchDeclaredErrors, periodKindOf, periodKindOfPreset, periodSourceOf, splitFeatured, meetsThreshold } from "../server/ontology/fetch-declared.ts";
import * as basis from "../server/ontology/basis.ts";
import { fastBasisOf } from "../server/engine/fast-answer.ts";
import { valueRanking } from "../shared/ontology/count-claims.ts";
import { periodMismatchNote } from "../server/ontology/notes.ts";
import { assumptionsOf } from "../shared/ontology/trust.ts";
import { checkQuote, verifyQuote } from "../shared/declared/index.ts";
import { recognizeFastQuestion, recognizeLoose } from "../shared/fast-answer.ts";
import * as time from "../shared/ontology/time.ts";
import * as tools from "../server/ontology/tools.ts";
import * as retrieve from "../server/ontology/context/retrieve.ts";
import * as counts from "../shared/ontology/count-claims.ts";
import * as notes from "../server/ontology/notes.ts";

type Rt = import("../server/ontology/runtime.ts").OntologyRuntime;
const metric = (name: string, title: string, o: Record<string, unknown> = {}) => [name, { name, ontologyId: "core", scope: "core", v: 1, definitionHash: "h", def: { name, title, synonyms: [], description: `${title}。`, perspective: "ours", type: "simple", ...o } }] as const;
const rt = {
  metrics: new Map<string, any>([
    metric("core.platform_roas", "ROAS（平台口径）", { synonyms: ["ROAS"], perspective: "platform" }),
    metric("core.attributed_roas", "ROAS（归因口径）", { synonyms: ["ROAS"], counterpart: "platform_roas" }),
    metric("core.per_buyer", "人均订单金额（÷ 有订单的会员人数）", { synonyms: ["人均订单金额"] }),
    metric("core.per_member", "人均订单金额（÷ 全部会员人数）", { synonyms: ["人均订单金额"] }),
  ]),
} as unknown as Rt;
const roas = basis.familyOf(rt, "core.platform_roas")!;
const perCapita = basis.familyOf(rt, "core.per_buyer")!;

test("被替代的旧规则已删：不再从用户原话里认上周 / 主推 / 所有颜色 / 口径 / 以后都这样 / 说了时间 / 阈值", () => {
  for (const [mod, names] of [
    [time, ["weekWordOf", "relativePhrasesOf", "relativeRangeOf"]],
    [tools, ["wantsAllVariants", "saidAsOf"]],
    [retrieve, ["saysFeatured"]],
    [basis, ["basisFromText", "persistIntent"]],
    [counts, ["questionThresholds"]],
    [notes, ["saidTime"]],
  ] as const)
    for (const n of names) assert.equal((mod as Record<string, unknown>)[n], undefined, n);
});

test("#59 periodKind：用户说「上周」（지난주 / la semana pasada / letzte Woche）声明 calendar 却传了 last_7_days → 退回；服务端不再改期间", () => {
  const bad = fetchDeclaredErrors({ period: "last_7_days", periodKind: "calendar" });
  assert.equal(bad.length, 1);
  assert.equal(bad[0].code, "mismatch");
  assert.match(bad[0].hint, /last_week/);
  assert.deepEqual(fetchDeclaredErrors({ period: "last_week", periodKind: "calendar" }), []);
  assert.deepEqual(fetchDeclaredErrors({ period: "last_7_days", periodKind: "rolling" }), []);
  assert.equal(fetchDeclaredErrors({ period: "last_week", periodKind: "rolling" })[0]?.code, "mismatch");
  assert.equal(fetchDeclaredErrors({ period: "last_week", periodKind: "weekly" })[0]?.code, "enum");
  assert.deepEqual(fetchDeclaredErrors({ period: { from: "2026-10-01", to: "2026-10-07" }, periodKind: "calendar" }), [], "具体日期两种都行");
  assert.deepEqual(fetchDeclaredErrors({ period: "yesterday", periodKind: "rolling" }), []);
  // 没写时按预设推（能由服务端确定推出的不让模型多写），不退回
  assert.deepEqual(fetchDeclaredErrors({ period: "last_7_days" }), []);
  assert.equal(periodKindOf("last_week", undefined), "calendar");
  assert.equal(periodKindOf("last_30_days", undefined), "rolling");
  assert.equal(periodKindOf({ from: "2026-10-01", to: "2026-10-02" }, undefined), null);
  assert.equal(periodKindOfPreset("this_month"), "calendar");
});

test("#113 「用户没说时间」只看声明 defaultPeriod：没写（「지난주 매출 0이야?」）按用户说了时间处理，算出 0 不提醒「多半是时段不对」；写了 true 才提醒", () => {
  assert.equal(periodSourceOf(undefined), "user");
  assert.equal(periodSourceOf(false), "user");
  assert.equal(periodSourceOf(true), "default");
  const zero = { total: { value: 0 }, rows: [], period: { from: "2026-10-06", to: "2026-10-12" } };
  assert.equal(periodMismatchNote(null as never, null as never, zero, "user"), null, "用户说了时间：真实的 0 不被掩盖");
  const m = { name: "core.platform_roas", def: { type: "simple" } } as never;
  const note = periodMismatchNote({ metrics: new Map(), measures: new Map(), types: new Map(), scenarios: [], core: null } as never, m, zero, "default");
  assert.match(String(note), /用户没说时间/);
});

test("#103 periodQuote：「최근 30일」对得上用户的话，模型换算成具体日期时「我替你做了这些选择」照用户原话写", () => {
  assert.ok(verifyQuote("최근 30일", ["최근 30일 매출 알려줘"]));
  assert.ok(!verifyQuote("last 30 days", ["최근 30일 매출 알려줘"]), "翻译不算原话");
  const trust = { kind: "metric_trust", v: 1, period: { arg: { from: "2026-09-18", to: "2026-10-17" }, applies: true, weekStart: "monday", tzSource: "ontology", quote: "최근 30일" } };
  const value = { metric: { name: "core.sales" }, period: { from: "2026-09-18", to: "2026-10-17" }, timezone: "Asia/Seoul" };
  const as = assumptionsOf([{ tool: "compute_metric", args: {}, result: JSON.stringify(value), details: trust, ok: true }] as never);
  const p = as.find((a) => a.kind === "period") as { quote?: string } | undefined;
  assert.equal(p?.quote, "최근 30일");
  // 没有用户的说法、也不是预设：具体日期不算替用户选的
  const plain = assumptionsOf([{ tool: "compute_metric", args: {}, result: JSON.stringify(value), details: { ...trust, period: { ...trust.period, quote: undefined } }, ok: true }] as never);
  assert.equal(plain.filter((a) => a.kind === "period").length, 0);
});

test("#10 filters.featured: true 拆出来按主推记录换（任何语言由模型声明）；类型上真有 featured 属性时照常当筛选；没声明不猜", () => {
  assert.deepEqual(splitFeatured({ featured: true, platform: "meta" }, () => false), { featured: true, rest: { platform: "meta" } });
  assert.deepEqual(splitFeatured({ featured: true }, () => false), { featured: true, rest: undefined });
  assert.equal(splitFeatured({ featured: true }, (k) => k === "featured").featured, false);
  assert.equal(splitFeatured(undefined, () => false).featured, false);
  assert.equal(splitFeatured({ featured: "true" }, () => false).featured, false, "只认 true");
});

test("#29 scope：取值是封闭集合；compute_metric 的 all_variants 要和 featured 一起写", () => {
  assert.deepEqual(fetchDeclaredErrors({ scope: "all_variants" }), []);
  assert.equal(fetchDeclaredErrors({ scope: "all" })[0]?.code, "enum");
});

test("#81 part：取值是封闭集合", () => {
  assert.deepEqual(fetchDeclaredErrors({ part: "numerator" }), []);
  assert.equal(fetchDeclaredErrors({ part: "top" })[0]?.code, "enum");
  // 快路提示（度量叫法与词典译名）与 part 的执行要运行时：见 tests/grounding-measures.test.ts
});

test("#128 threshold：「ROAS 2 이상」声明 { cmp: gte, value: 2 }，结果附满足的个数；不从问题文字里抽阈值", () => {
  const rows = [3, 2, 1.5, 2.4, 0.8].map((v, i) => ({ group: { campaign: `c${i}` }, value: v }));
  const r = valueRanking(rows, [{ cmp: "gte", value: 2 }])!;
  assert.deepEqual(r.thresholdCounts, [{ threshold: 2, cmp: "gte", matching: 3, atOrAbove: 3, below: 2 }]);
  assert.equal(valueRanking(rows, [{ cmp: "gt", value: 2 }])!.thresholdCounts![0].matching, 2);
  assert.equal(valueRanking(rows, [])!.thresholdCounts, undefined);
  assert.ok(meetsThreshold(2, { cmp: "lte", value: 2 }));
  assert.equal(fetchDeclaredErrors({ threshold: { cmp: "이상", value: 2 } })[0]?.code, "enum");
});

test("#80 #112 basis：全名、口径名、perspective 确定性对上；数组 = 几个口径都要；「plataforma」这类按意思写的不认（退回，不当成没指明）", () => {
  assert.deepEqual(basis.declaredBasis(roas, "core.platform_roas"), { metrics: ["core.platform_roas"] });
  assert.deepEqual(basis.declaredBasis(roas, "platform_roas"), { metrics: ["core.platform_roas"] });
  assert.deepEqual(basis.declaredBasis(roas, "平台口径"), { metrics: ["core.platform_roas"] });
  assert.deepEqual(basis.declaredBasis(roas, "platform"), { metrics: ["core.platform_roas"] });
  assert.deepEqual(basis.declaredBasis(roas, ["core.platform_roas", "core.attributed_roas"]), { metrics: ["core.platform_roas", "core.attributed_roas"] });
  const bad = basis.declaredBasis(roas, "plataforma");
  assert.ok("code" in bad && bad.code === "enum");
  assert.deepEqual(basis.resolveBasis(rt, roas, { declared: ["core.platform_roas", "core.attributed_roas"], questions: [], memories: [] }), { kind: "declared", metrics: ["core.platform_roas", "core.attributed_roas"] });
  // 没声明：不读用户的话，提问卡和记忆也定不了就要先问
  assert.equal(basis.resolveBasis(rt, roas, { questions: [], memories: [] }), null);
  // 用户原话里指明口径的字（basisQuote）：任何语言、对得上原文才算
  assert.equal(checkQuote("basisQuote", "플랫폼 기준", ["지난주 플랫폼 기준 ROAS"]), null);
  assert.equal(checkQuote("basisQuote", "ambos criterios", ["ROAS de la semana pasada, ambos criterios"]), null);
  assert.equal(checkQuote("basisQuote", "platform basis", ["지난주 플랫폼 기준 ROAS"])?.code, "quote_not_found");
});

test("#145 #146 记忆里的口径偏好按写入时的结构认（preference + rule = 口径全名）；没结构的旧记忆按本体里的叫法认；「1인당」这类问法交给口径闸按指标名先问", () => {
  const mem = [{ content: "1인당 주문 금액은 주문한 회원 기준", kind: "preference" as const, rule: "core.per_buyer" }];
  assert.deepEqual(basis.basisFromMemories(rt, perCapita, mem), { metric: "core.per_buyer", memory: mem[0].content });
  assert.deepEqual(basis.resolveBasis(rt, perCapita, { questions: [], memories: mem }), { kind: "memory", metric: "core.per_buyer", memory: mem[0].content });
  assert.deepEqual(basis.basisFromMemories(rt, roas, ["说 ROAS 默认用平台口径"]), { metric: "core.platform_roas", memory: "说 ROAS 默认用平台口径" });
  assert.equal(basis.resolveBasis(rt, perCapita, { questions: [], memories: [] }), null, "没有偏好：先问");
  // 「1인당 주문 금额」不在族的叫法里：隐藏提示不附提问卡（只是少一个提示，口径闸照样按指标名先问）
  assert.deepEqual(basis.unresolvedFamilies(rt, "1인당 주문 금额", { questions: [], memories: [], nobody: false }), []);
  assert.ok(checkQuote("rememberQuote", "앞으로 항상", ["앞으로 항상 플랫폼 기준으로"]) === null);
  assert.ok(checkQuote("rememberQuote", "de ahora en adelante", ["De ahora en adelante usa la plataforma"]) === null);
});

test("快速通道 / 推测取数仍按快路认口径（原样说了族里恰好一个口径），代答时写进 basis / basisQuote；别的语言认不出就交给模型", () => {
  assert.deepEqual(fastBasisOf("昨天平台口径 ROAS", roas), { metric: "core.platform_roas", quote: "平台口径" });
  assert.deepEqual(fastBasisOf("Platform-reported ROAS yesterday", roas), { metric: "core.platform_roas", quote: "platform-reported" });
  assert.equal(fastBasisOf("昨天 ROAS", roas), null);
  assert.equal(fastBasisOf("平台口径和归因口径的 ROAS", roas), null, "两个都说了：不代答");
  assert.equal(fastBasisOf("어제 플랫폼 기준 ROAS", roas), null);
  // 期间说法原样给出（代答的 compute_metric 写进 periodQuote，对得上用户的话）
  const r = recognizeFastQuestion("昨天花费多少", [{ name: "core.spend", terms: ["花费"] }]);
  assert.ok(r.ok && r.periodText === "昨天" && verifyQuote(r.periodText, ["昨天花费多少"]));
  const loose = recognizeLoose("上周 ROAS 怎么样", [{ name: "core.platform_roas", terms: ["ROAS"] }]);
  assert.equal(loose?.periodText, "上周");
});

// 3008 2026-10-25（session_40b90fc4…）：find_context 的 period 写成 JSON 串（DeepSeek 常这样写，compute_metric 早已认），
// 被当成预设名报「不认识的期间「{period}」（可以用：{presets}…」——占位符没填进去，模型只好不带期间重查
test("find_context 的期间：JSON 串照样解析；写错时报错带参数（不露占位符）", async () => {
  const rt = { settings: { timezone: "Asia/Shanghai" } } as never;
  assert.deepEqual(retrieve.contextPeriod(rt, '{"from":"2026-10-17","to":"2026-10-24"}' as never), { from: "2026-10-17", to: "2026-10-24" });
  const { ApiError } = await import("../server/store.ts");
  assert.throws(
    () => retrieve.contextPeriod(rt, "上周三" as never),
    (e: unknown) => e instanceof ApiError && e.status === 400 && /上周三/.test(e.message) && !/\{period\}|\{presets\}/.test(e.message),
  );
});
