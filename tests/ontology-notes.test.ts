/**
 * 说明和验证规则的触发词（P1 E3，设计 §12.3）：notesFor 按这次用到的指标 / 类型和触发词挑出「相关提醒」。
 * - 有触发词的：规范化后的任一触发词出现在规范化后的 haystack 里才给；没有触发词的说明：用到就给；
 * - 验证规则只给 warn、有触发词且命中的（文本 = message + description）；
 * - 排序：挂在指标上 > 挂在类型上；同级按名字；最多 NOTES_MAX 条。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { notesFor } from "../server/ontology/notes.ts";
import { NOTES_MAX, type ConstraintDef, type GuidanceDef, type OntologyDef } from "../shared/ontology/types.ts";
import type { OntologyRuntime } from "../server/ontology/runtime.ts";
import { coreDef, scenarioDef } from "./helpers/ontology-defs.ts";

function rtOf(core: OntologyDef, scenario?: OntologyDef): OntologyRuntime {
  const types = new Map<string, any>();
  for (const t of core.types) types.set(t.name, { ...t, ontologyId: "core" });
  if (scenario) for (const t of scenario.types) types.set(t.name, { ...t, ontologyId: "sc" });
  const metrics = new Map<string, any>();
  for (const m of core.metrics) if ("name" in m) metrics.set(m.name, { def: m, name: m.name, ontologyId: "core", v: 1, definitionHash: "h", scope: "core" });
  return {
    core: { id: "core", layer: "core", slug: "", title: "公共", v: 1, def: core, definitionHash: "h" },
    scenarios: scenario ? [{ id: "sc", layer: "scenario", slug: "big_promo", title: "大促", v: 1, def: scenario, definitionHash: "h" }] : [],
    types,
    links: new Map(),
    measures: new Map(),
    metrics,
    actions: new Map(),
    settings: { timezone: "Asia/Shanghai", currency: "CNY" } as any,
    skipped: [],
    draft: false,
    coreBound: true,
  } as OntologyRuntime;
}

function withNotes(guidance: GuidanceDef[], constraints: ConstraintDef[] = []): OntologyDef {
  const d = coreDef();
  d.guidance = guidance;
  d.constraints = [...d.constraints, ...constraints];
  return d;
}

const names = (xs: { name: string }[]) => xs.map((x) => x.name);

test("触发词命中才给；没有触发词的说明用到就给；全局说明不给（摘要里已有）", () => {
  const rt = rtOf(
    withNotes([
      { name: "refund", on: "ad_spend_daily", text: "退款在 7 天后才回写", triggers: ["退款", "refund"] },
      { name: "plain", on: "ad_spend_daily", text: "花费是含税的" },
      { name: "global", text: "全局说明" },
      { name: "other_type", on: "campaign", text: "不相关的类型" },
    ]),
  );
  assert.deepEqual(names(notesFor(rt, { types: ["ad_spend_daily"], haystack: "上周花了多少" })), ["plain"]);
  assert.deepEqual(names(notesFor(rt, { types: ["ad_spend_daily"], haystack: "上周退款多少" })), ["plain", "refund"]);
  assert.deepEqual(names(notesFor(rt, { types: ["ad_spend_daily"], haystack: "How many REFUNDS last week" })), ["plain", "refund"], "大小写不敏感，包含即命中");
  assert.deepEqual(notesFor(rt, { types: ["ad_spend_daily"], haystack: "退款" }).find((n) => n.name === "refund"), { name: "refund", text: "退款在 7 天后才回写" });
});

test("挂在指标上的说明：只在用到这个指标时给，排在类型说明前面", () => {
  const rt = rtOf(
    withNotes([
      { name: "a_type", on: "ad_spend_daily", text: "类型说明" },
      { name: "z_metric", metric: "platform_roas", text: "ROAS 是平台自报", triggers: ["回报"] },
      { name: "y_metric", metric: "platform_roas", text: "ROAS 不含退款" },
      { name: "other_metric", metric: "spend_total", text: "别的指标" },
    ]),
  );
  assert.deepEqual(names(notesFor(rt, { metric: "platform_roas", types: ["ad_spend_daily"], haystack: "投放回报怎么样" })), ["y_metric", "z_metric", "a_type"]);
  assert.deepEqual(names(notesFor(rt, { metric: "platform_roas", types: ["ad_spend_daily"], haystack: "ROAS" })), ["y_metric", "a_type"]);
  assert.deepEqual(names(notesFor(rt, { types: ["ad_spend_daily"], haystack: "回报" })), ["a_type"], "没用到指标时指标说明不给");
});

test("验证规则只给 severity 为 warn、有触发词且命中的；文本是 message + description", () => {
  const rt = rtOf(
    withNotes(
      [],
      [
        { name: "jp_currency", on: "ad_spend_daily", check: "true", severity: "warn", message: "日本站金额是 JPY", description: "不换算", triggers: ["净额", "日本"] },
        { name: "no_triggers", on: "ad_spend_daily", check: "true", severity: "warn", message: "没触发词的验证规则" },
        { name: "hard", on: "ad_spend_daily", check: "true", severity: "error", message: "error 验证规则", triggers: ["净额"] },
      ],
    ),
  );
  assert.deepEqual(notesFor(rt, { types: ["ad_spend_daily"], haystack: "上周净额" }), [{ name: "jp_currency", text: "日本站金额是 JPY（不换算）" }]);
  assert.deepEqual(notesFor(rt, { types: ["ad_spend_daily"], haystack: "上周花费" }), []);
});

test(`最多 ${NOTES_MAX} 条，同级按名字排序`, () => {
  const g: GuidanceDef[] = ["g7", "g3", "g1", "g6", "g2", "g5", "g4"].map((name) => ({ name, on: "campaign", text: name }));
  const rt = rtOf(withNotes(g));
  assert.deepEqual(names(notesFor(rt, { types: ["campaign"], haystack: "" })), ["g1", "g2", "g3", "g4", "g5"]);
});

test("中文数字、全角、空白与标点规范化后命中", () => {
  const rt = rtOf(
    withNotes([
      { name: "d11", on: "campaign", text: "双 11 的数字含预售", triggers: ["双十一"] },
      { name: "fw", on: "campaign", text: "全角", triggers: ["ＲＯＡＳ"] },
    ]),
  );
  assert.deepEqual(names(notesFor(rt, { types: ["campaign"], haystack: "双 11 的效果" })), ["d11"]);
  assert.deepEqual(names(notesFor(rt, { types: ["campaign"], haystack: "roas 多少" })), ["fw"]);
});

test("场景里的说明：短名按场景前缀解析；也能挂在公共类型上", () => {
  const sc = scenarioDef();
  sc.guidance = [
    { name: "target_note", on: "target", text: "大促目标按含税算" },
    { name: "campaign_note", on: "campaign", text: "大促只看关联的广告活动", triggers: ["大促"] },
  ];
  const rt = rtOf(withNotes([]), sc);
  assert.deepEqual(notesFor(rt, { types: ["big_promo.target"], haystack: "" }), [{ name: "big_promo.target_note", text: "大促目标按含税算" }]);
  assert.deepEqual(names(notesFor(rt, { types: ["campaign"], haystack: "大促效果" })), ["big_promo.campaign_note"]);
});

test("说明的句子（三语）：作用在哪里 + 有触发词时加半句「问到『退款』『净额』时提醒 Agent」", async () => {
  const { guidanceSentence, triggersPhrase } = await import("../shared/ontology/guidance-sentence.ts");
  const { translate } = await import("../shared/i18n/index.ts");
  const titles = { type: (n: string) => ({ campaign: "广告活动" })[n] ?? n, metric: (n: string) => ({ platform_roas: "ROAS（平台口径）" })[n] ?? n };
  const say = (lang: "zh" | "en" | "ja", p: { source: string; params: Record<string, string | number> }) => translate(lang, p.source, p.params);
  const g = { on: "campaign", triggers: ["退款", "净额"] };
  assert.equal(say("zh", guidanceSentence(g, titles, "zh")), "作用于广告活动 · 问到『退款』『净额』时提醒 Agent");
  assert.equal(say("en", guidanceSentence({ on: "campaign", triggers: ["refund", "net"] }, titles, "en")), 'Applies to 广告活动 · Reminds the Agent when someone asks about "refund", "net"');
  assert.equal(say("ja", guidanceSentence(g, titles, "ja")), "广告活动 に適用 · 『退款』『净额』について聞かれたらエージェントに注意を促します");
  assert.equal(say("zh", guidanceSentence({ metric: "platform_roas" }, titles, "zh")), "用于指标ROAS（平台口径）");
  assert.equal(say("en", guidanceSentence({}, titles, "en")), "Whole ontology");
  assert.equal(say("zh", guidanceSentence({ triggers: ["复购"] }, titles, "zh")), "整个本体 · 问到『复购』时提醒 Agent");
  assert.equal(triggersPhrase([], "zh"), null);
  assert.equal(say("ja", triggersPhrase(["返金"], "ja")!), "『返金』について聞かれたらエージェントに注意を促します");
});

// ── 稳定性 S6 / 审计 #58：别的语言问「双 11」时，「双 11」的时段说明照样附上——按结构（叫法、时段、场景），不按中英日词表 ──

const labelled = (items: Record<string, Record<string, string[]>>) => ({ langs: ["en", "ko", "es", "ja"], at: 1, items, src: {} });

test("审计 #58：触发词按本体保存后生成的多语言叫法认（Singles' Day、광군제、Día del Soltero、独身の日）；不该认的不认", () => {
  const rt = rtOf(withNotes([
    { name: "d11_period", on: "ad_spend_daily", text: "双 11 期间 ROAS<1 不加预算。", triggers: ["双 11", "大促"] },
    { name: "p618_period", on: "ad_spend_daily", text: "这里的「618」指 2026 年 618 大促。", triggers: ["618", "年中大促"] },
  ]));
  rt.core!.labels = labelled({
    "trigger:双 11": { en: ["Singles' Day", "Double 11"], ko: ["광군제"], es: ["Día del Soltero"], ja: ["独身の日"] },
    "trigger:大促": { en: ["big sale"], ko: ["대형 세일"] },
    "trigger:年中大促": { en: ["mid-year sale"], ja: ["年中セール"] },
  });
  const hit = (s: string) => names(notesFor(rt, { types: ["ad_spend_daily"], haystack: s }));
  for (const s of ["광군제 ROAS", "ROAS en el Día del Soltero", "roas en el dia del soltero", "What was the total ad spend for Double 11?", "Singles' Day ROAS", "独身の日の広告費は？"]) assert.deepEqual(hit(s), ["d11_period"], s);
  for (const s of ["618 spend", "年中セールの広告費"]) assert.ok(hit(s).includes("p618_period"), s);
  for (const s of ["What was the total ad spend last week?", "wholesale report", "지난주 ROAS"]) assert.deepEqual(hit(s), [], `不该认：${s}`);
});

test("审计 #58 / #101：写了时段（from / to）的说明，取数期间和它重叠就给（不看触发词、不看原话的语言）；不重叠不给", () => {
  const rt = rtOf(withNotes([{ name: "d11_rule", on: "ad_spend_daily", text: "双 11 期间 ROAS<1 不加预算。", triggers: ["双 11"], from: "2025-11-01", to: "2025-11-11" }]));
  const at = (from: string, to: string) => names(notesFor(rt, { types: ["ad_spend_daily"], haystack: "ROAS", period: { from, to } }));
  assert.deepEqual(at("2025-11-10", "2025-11-20"), ["d11_rule"]);
  assert.deepEqual(at("2025-11-12", "2025-11-30"), []);
  assert.deepEqual(names(notesFor(rt, { types: ["ad_spend_daily"], haystack: "ROAS" })), [], "没给期间时照旧看触发词");
});

test("审计 #58：取数用的是某个场景的指标（声明了场景）时，那个场景的说明不看触发词就给；公共本体的照旧看触发词", () => {
  const sc = scenarioDef();
  sc.guidance = [{ name: "promo_rule", on: sc.types[0].name, text: "大促期间 ROAS<1 不加预算。", triggers: ["双 11"] }];
  const rt = rtOf(withNotes([{ name: "core_rule", on: "ad_spend_daily", text: "退款 7 天后回写", triggers: ["退款"] }]), sc);
  const scen = rt.scenarios[0];
  assert.deepEqual(names(notesFor(rt, { types: [sc.types[0].name, "ad_spend_daily"], haystack: "광군제 ROAS", scenarioIds: new Set([scen.id]) })), ["big_promo.promo_rule"]);
  assert.deepEqual(names(notesFor(rt, { types: [sc.types[0].name, "ad_spend_daily"], haystack: "광군제 ROAS" })), [], "没声明场景、叫法也没生成：不给");
});

test("稳定性 S6：用户没说时间、按模型自己挑的期间算出 0 时提醒是时段不对（附上写了日期的说明）；有数、或期间是用户说的（periodQuote，审计 #113）时不提醒", async () => {
  const { periodMismatchNote } = await import("../server/ontology/notes.ts");
  const rt = rtOf(withNotes([{ name: "d11_period", on: "ad_spend_daily", text: "这里的「双 11」指 2025 年双 11 大促。", triggers: ["双 11"], from: "2025-11-01", to: "2025-11-11" }, { name: "plain", on: "ad_spend_daily", text: "花费含税 2025-11-01" }]));
  rt.measures.set("spend", { name: "spend", onType: "ad_spend_daily", agg: "sum", property: "spend" } as never);
  const m = rt.metrics.get("spend_total")!;
  const zero = { total: { value: 0 }, rows: [], period: { from: "2026-07-16", to: "2026-10-14" } };
  const note = periodMismatchNote(rt, m, zero, "default");
  assert.match(note ?? "", /时段不对，不是没有数据[\s\S]*2025-11-01 至 2025-11-11/);
  assert.doesNotMatch(note ?? "", /花费含税/, "只附写了时段（from / to）的说明，不从文字里认日期（审计 #101）");
  assert.equal(periodMismatchNote(rt, m, { ...zero, total: { value: 291600 } }, "default"), null, "有数不提醒");
  assert.equal(periodMismatchNote(rt, m, zero, "user"), null, "用户说了时间（compute_metric 写了 periodQuote，任何语言）：0 就是那段时间的结果");
  assert.match(periodMismatchNote(rtOf(withNotes([])), m, zero, "default") ?? "", /先确认这份数据覆盖哪段时间/, "没有写日期的说明时给通用改法");
});
