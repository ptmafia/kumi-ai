// WP17（本体结构标记与多语言叫法）的 E-repro 判法：tests/fixtures/lang-repro/wp17.json 的 check.kind → 判法，由 tests/lang-wp2-repro.test.ts 登记调用。
// 每个判法用审计例句的原文当规则说明 / 类型名 / 用户原话 / 场景名 / 日期，造一个最小的本体运行时，走生产代码同一套判断
// （结构标记：excludeFromStats、role、kind、from/to、perspective；多语言叫法：本体保存后生成的 labels），返回问题（空数组 = 通过）。
// 例句的语言不应影响结果：判断看结构，叫法只是让快路多认几种说法。
import { unbackedExclusionClaim } from "../shared/ontology/constraint-claims.ts";
import { catalogEntries } from "../server/ontology/summary.ts";
import { candidateScenes } from "../server/ontology/scene-ask.ts";
import { notesFor } from "../server/ontology/notes.ts";
import { featuredTypes } from "../server/ontology/context/retrieve.ts";
import { promoPeriods } from "../server/ontology/signals/background.ts";
import { scenarioNamed } from "../server/ontology/tools.ts";
import { fastBasisOf } from "../server/engine/fast-answer.ts";
import { nameIn, namesWith, type OntologyLabels } from "../shared/ontology/name-labels.ts";

type C = Record<string, any>;
const labels = (items: Record<string, Record<string, string[]>>, src: Record<string, string> = {}): OntologyLabels => ({ langs: ["en", "ko", "es", "ja"], at: 1, items, src });
const unit = (id: string, layer: "core" | "scenario", def: C, o: { slug?: string; title?: string; labels?: OntologyLabels } = {}) => ({
  id,
  layer,
  slug: o.slug ?? (layer === "core" ? "core" : id),
  title: o.title ?? id,
  v: 1,
  def: { types: [], links: [], constraints: [], guidance: [], measures: [], metrics: [], actions: [], ...def },
  definitionHash: "h",
  ...(o.labels ? { labels: o.labels } : {}),
});
const rtOf = (core: ReturnType<typeof unit> | null, scenarios: ReturnType<typeof unit>[] = [], extra: C = {}) =>
  ({ core, scenarios, types: new Map(), links: new Map(), measures: new Map(), metrics: new Map(), actions: new Map(), settings: { timezone: "UTC", currency: "USD", values: {}, autoApply: true }, skipped: [], draft: false, coreBound: true, ...extra }) as never;
const want = (got: unknown, expected: unknown, what: string) => (JSON.stringify(got) === JSON.stringify(expected) ? [] : [`${what}：期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(got)}`]);

export const WP17_CHECKERS: Record<string, (c: C) => string[]> = {
  /** #41：规则本意「不算进统计」由结构标记 excludeFromStats 表达（说明用什么语言写都一样）；作用类型上没有带筛选的度量就退回保存 */
  wp17_exclusion: (c) => {
    const rule = { on: "order", excludeFromStats: c.excludeFromStats, message: c.message };
    const measures = c.filtered ? [{ name: "sales", on: "order", agg: "sum", property: "amount", filter: "!(is_test)", title: "销售额" }] : [{ name: "sales", on: "order", agg: "sum", property: "amount", title: "销售额" }];
    return want(unbackedExclusionClaim(rule as never, { measures } as never), c.refused, "退回保存");
  },
  /** #58：取数时按结构挂提醒——触发词的多语言叫法、说明的时段与取数期间重叠、声明的场景，任一成立就附上「双 11 期间 ROAS<1 不加预算」 */
  wp17_notes: (c) => {
    const g = { name: "d11_rule", on: "ad_spend_daily", text: "双 11 期间 ROAS<1 不加预算。", triggers: c.triggers, ...(c.from ? { from: c.from, to: c.to } : {}) };
    const core = unit("core", "core", { types: [{ name: "ad_spend_daily", title: "每日花费", properties: [] }], guidance: [g] }, { labels: labels(c.labels ?? {}) });
    const rt = rtOf(core, [], { types: new Map([["ad_spend_daily", { name: "ad_spend_daily", ontologyId: "core", properties: [] }]]) });
    const got = notesFor(rt, { types: ["ad_spend_daily"], haystack: String(c.user), ...(c.period ? { period: c.period } : {}) }).map((n) => n.name);
    return want(got.includes("d11_rule"), c.attached, `「${c.user}」附上提醒`);
  },
  /** #60：「主推」类背景信息按结构标记 role: "featured" 认，类型名用什么语言写都一样；没声明的不按名字猜 */
  wp17_featured: (c) => {
    const t = { name: "monthly_pick_kr", title: c.title, ontologyId: "core", origin: "native", storage: "stored", properties: [], context: { kind: c.contextKind ?? "fact", usage: "x", feeds: ["chat"], ...(c.role ? { role: c.role } : {}) } };
    const rt = rtOf(null, [], { types: new Map([[t.name, t]]) });
    return want(featuredTypes(rt).some((x) => x.name === t.name), c.featured, `「${c.title}」算主推类`);
  },
  /** #61：维度选项按原名和本体保存后生成的多语言叫法认（unscopedOptionNote 同一套：namesWith + 拉丁字母整词） */
  wp17_option: (c) => {
    const options = c.options as { value: string; label: string }[];
    const hit = options.find((o) => namesWith([o.label, o.value], c.labels?.[o.value]).some((w) => nameIn(w, String(c.user), { whole: true })));
    return want(hit?.value ?? null, c.named, `「${c.user}」提到的选项`);
  },
  /** #99：大促类场景按结构标记 kind: "promo" 认（场景名用什么语言都一样）：意图判断判定「几个都可能」、其中有大促类时，其余大促类一起进候选；没标的不进 */
  wp17_promo_kind: (c) => {
    const scen = (c.scenarios as { slug: string; title: string; kind?: string }[]).map((s) => unit(`onto_${s.slug}`, "scenario", { ...(s.kind ? { kind: s.kind } : {}), description: "" }, { slug: s.slug, title: s.title }));
    const entries = catalogEntries(rtOf(null, scen) as never).map((e) => ({ ...e, score: 0 }));
    // 泛指大促的说法（「프로모션」）由意图判断按整句话认（WP9 #79）：这里给出它把概率分摊到的几个场景
    const relevant = (c.picked as string[]).map((s) => entries.find((e) => e.slug === s)!);
    const got = candidateScenes({ ontologyCatalog: { entries, relevant, scopes: new Map(), pick: { applied: true } } as never, userText: String(c.user ?? "") }).map((e) => e.slug);
    return want(got, c.candidates, "泛指大促时的候选");
  },
  /** #101：大促时段看 guidance 的结构字段 from / to（ISO），说明文字里的「11.11.2026」「1 de noviembre」怎么写都不影响 */
  wp17_guidance_period: (c) => {
    const g = { name: "promo", text: c.text, ...(c.from ? { from: c.from } : {}), ...(c.to ? { to: c.to } : {}) };
    const got = promoPeriods({ core: { def: { guidance: [g] } }, scenarios: [] } as never, c.range).map((p) => [p.from, p.to]);
    return want(got, c.periods, "进背景的大促时段");
  },
  /** #114：没找到对象、说的是场景名（原名或多语言叫法「광군제」）时认出是场景，不叫模型去问用户 */
  wp17_scenario_named: (c) => {
    const s = unit("onto_d11", "scenario", {}, { slug: "double11", title: c.title, labels: labels({ scenario: c.labels }) });
    return want(scenarioNamed(rtOf(null, [s]), String(c.text))?.slug ?? null, c.named, `「${c.text}」认成场景`);
  },
  /** #138：快速通道认口径叫法：口径名、各语言叫法（本体保存后生成），平台口径按视角（perspective）这个结构字段，不对口径名用正则 */
  wp17_basis_label: (c) => {
    const variants = c.variants as { name: string; label: string; title: string; perspective: string }[];
    const core = unit("core", "core", {}, { labels: labels(c.labels ?? {}) });
    const metrics = new Map(variants.map((v) => [v.name, { name: v.name, ontologyId: "core", def: { name: v.name, title: v.title, synonyms: [] } }]));
    const got = fastBasisOf(String(c.text), { variants }, rtOf(core, [], { metrics }) as never)?.metric ?? null;
    return want(got, c.metric, `「${c.text}」认出的口径`);
  },
};
