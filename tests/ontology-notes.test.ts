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

// ── 稳定性 S6：英文问「Double 11」时「双 11」的时段说明不触发，按近 90 天算出 0 ──

test("稳定性 S6：时段说明的触发词按多语写法认——Double 11、11.11、Singles' Day、独身の日、618、6.18；不该认的不认", async () => {
  const { withNoteAliases } = await import("../server/ontology/notes.ts");
  const rt = rtOf(withNotes([
    { name: "d11_period", on: "ad_spend_daily", text: "这里的「双 11」指 2025-11-01 至 2025-11-11。", triggers: ["双 11", "双11", "大促"] },
    { name: "p618_period", on: "ad_spend_daily", text: "这里的「618」指 2026-06-01 至 2026-06-18。", triggers: ["618", "年中大促"] },
  ]));
  const hit = (s: string) => names(notesFor(rt, { types: ["ad_spend_daily"], haystack: s }));
  for (const s of ["What was the total ad spend for Double 11?", "Spend during 11.11", "Singles' Day ROAS", "Double Eleven spend", "独身の日の広告費は？", "ダブルイレブンの売上"]) assert.deepEqual(hit(s), ["d11_period"], s);
  for (const s of ["618 spend", "spend for the 6.18 sale", "年中セールの広告費"]) assert.ok(hit(s).includes("p618_period"), s);
  for (const s of ["What was the total ad spend last week?", "spend on 2025-11-12", "Top 11 campaigns", "1111 orders"]) assert.deepEqual(hit(s), [], `不该认：${s}`);
  assert.equal(withNoteAliases("双 11 的花费"), "双 11 的花费", "中文照旧");
});

test("稳定性 S6：用户没说时间、按模型自己挑的期间算出 0 时提醒是时段不对（附上写了日期的说明）；有数、或用户说了时间时不提醒", async () => {
  const { periodMismatchNote } = await import("../server/ontology/notes.ts");
  const rt = rtOf(withNotes([{ name: "d11_period", on: "ad_spend_daily", text: "这里的「双 11」指 2025-11-01 至 2025-11-11。", triggers: ["双 11"] }, { name: "plain", on: "ad_spend_daily", text: "花费含税" }]));
  rt.measures.set("spend", { name: "spend", onType: "ad_spend_daily", agg: "sum", property: "spend" } as never);
  const m = rt.metrics.get("spend_total")!;
  const zero = { total: { value: 0 }, rows: [], period: { from: "2026-07-16", to: "2026-10-14" } };
  const note = periodMismatchNote(rt, m, zero, "What was the total ad spend for Double 11?");
  assert.match(note ?? "", /时段不对，不是没有数据[\s\S]*2025-11-01 至 2025-11-11/);
  assert.doesNotMatch(note ?? "", /花费含税/, "只附写了日期的说明");
  assert.equal(periodMismatchNote(rt, m, { ...zero, total: { value: 291600 } }, "Double 11 spend"), null, "有数不提醒");
  assert.equal(periodMismatchNote(rt, m, zero, "上周花了多少"), null, "用户说了时间：0 就是那段时间的结果");
  assert.equal(periodMismatchNote(rt, m, zero, "2025 年 11 月花了多少"), null);
  assert.match(periodMismatchNote(rtOf(withNotes([])), m, zero, "一共花了多少") ?? "", /先确认这份数据覆盖哪段时间/, "没有写日期的说明时给通用改法");
});
