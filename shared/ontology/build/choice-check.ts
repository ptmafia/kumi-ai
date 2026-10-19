/**
 * 用户在口径题里选的项，要和这批保存的指标定义对得上（真实模型走查 10 严重 3：用户选了「按会员人数算」，
 * 保存的指标仍按笔数，确认卡理由栏写「用户选的口径：订单金额 ÷ 流水笔数」）。
 *
 * 做法（纯函数，与语言无关——语言无关设计 3.1、WP10：审计 #12）：每个选项对应一个算法，按结构比，不看题目和选项的文字。
 * - 选项的算法：选项声明的 x-kumi-binds——{ previewRef } 是那次 preview_metric 的算法（metricFormula），{ on, agg, property, filter }
 *   是分母（比率）/ 度量（其余）；没声明时，本会话里算出了这个选项里的数的 preview_metric 的算法（backedFormulas，只看数字）；
 * - 这批保存的某个指标和用户选的那一项对得上 → 一致；和用户选的都对不上、却和用户没选的某一项对得上 → 对不上，退回
 *   （写清选的是什么、现在的定义对应的是哪一项、每种分母怎么写）；
 * - 选的那一项没有算法可比（没声明、也没有试算算出它的数；「两个都要」这类组合选项）→ 没有对不上的证据，不退回。
 * 文案是给模型看的工具错误（中文），不进界面。
 */
import { isMetricReuse, type MeasureDef, type MetricDef, type OntologyDef } from "../types.ts";
import { parseName } from "../names.ts";
import type { OptionBinds } from "../../schema-form.ts";
import { checkedNumbers, isBacked } from "./number-provenance.ts";
import { fold } from "../../text/fold.ts";

/** formulas：这个选项对应的算法（metricFormula 的写法；resolveOptionFormulas 算） */
export type ChoiceOption = { const: string; title: string; description: string; binds?: OptionBinds; thresholds?: number[]; formulas?: string[] };
export type MetricChoiceLike = { question: string; picked: ChoiceOption; others: ChoiceOption[] };
export type ChoiceMismatch = { question: string; picked: ChoiceOption; matched: ChoiceOption; metric: { name: string; title: string; formula: string } };
/** 本会话一次 preview_metric 的调用 id、算法（metricFormula）和它算出来的数 */
export type PreviewShape = { id?: string; formula: string; numbers: number[] };

type Side = { title: string; agg: MeasureDef["agg"] | string; on: string; onTitle: string; prop?: string; property?: string; filter?: string };

function measureSides(def: OntologyDef, m: MetricDef): { num?: Side; den?: Side } {
  const find = (n?: string) => (n ? def.measures.find((x) => x.name === n || parseName(x.name).local === n || parseName(n).local === x.name) : undefined);
  const side = (x: MeasureDef | undefined): Side | undefined => {
    if (!x) return undefined;
    const t = def.types.find((y) => y.name === x.on || parseName(y.name).local === parseName(x.on).local);
    const prop = x.property ? (t?.properties.find((p) => p.name === x.property)?.title ?? x.property) : undefined;
    return { title: x.title, agg: x.agg, on: parseName(x.on).local, onTitle: t?.title || parseName(x.on).local, ...(prop ? { prop, property: x.property } : {}), ...(x.filter ? { filter: x.filter } : {}) };
  };
  return m.type === "ratio" ? { num: side(find(m.numerator)), den: side(find(m.denominator)) } : { num: side(find(m.measure)) };
}

const filterKey = (f?: string) => (f ? f.replace(/\s+/g, "").replace(/"/g, "'") : "");
const sideKey = (x?: Pick<Side, "agg" | "on" | "property" | "filter">) => (x ? `${x.agg}(${x.on}${x.property ? `.${x.property}` : ""}${x.filter ? `|${filterKey(x.filter)}` : ""})` : "?");

/**
 * 指标的算法（分子、分母各在哪个类型上、怎么汇总、哪一列、筛选），不看名字和标题：preview_metric 的结果里带上它，
 * 保存时和本会话的试算比（同样的算法、算出了用户所选选项的数 → 一致）。metric 写名字时在 def 里找；找不到返回 null。
 */
export function metricFormula(def: OntologyDef, metric: string | MetricDef): string | null {
  const m = (typeof metric === "string" ? def.metrics.find((x) => !isMetricReuse(x) && (x.name === metric || parseName(x.name).local === metric)) : metric) as MetricDef | undefined;
  if (!m || m.type === "derived") return null;
  const s = measureSides(def, m);
  if (!s.num) return null;
  return m.type === "ratio" ? `${sideKey(s.num)}/${sideKey(s.den)}${m.multiplier ? `*${m.multiplier}` : ""}` : sideKey(s.num);
}

const formulaOf = (s: { num?: Side; den?: Side }) => {
  if (!s.den) return s.num?.title ?? "?";
  const d = s.den;
  const how = d.on !== s.num?.on ? `（在「${d.onTitle}」上${d.agg === "count" ? "计数" : d.agg === "count_distinct" ? "按人去重" : "汇总"}，跨对象）` : d.agg === "count_distinct" ? `（按人去重${d.filter ? `，只算 ${d.filter}` : ""}）` : d.agg === "count" ? "（按条数）" : "";
  return `${s.num?.title ?? "?"} ÷ ${d.title}${how}`;
};

/** 本会话里哪些试算（的算法）算出了这一项选项里的数：选项里的数（去掉声明的阈值）全都能在那次结果里找到才算 */
export function backedFormulas(o: Pick<ChoiceOption, "title" | "description" | "thresholds">, previews: PreviewShape[]): string[] {
  const ns = checkedNumbers(`${o.title} ${o.description}`, o.thresholds ?? []);
  if (!ns.length) return [];
  return [...new Set(previews.filter((p) => ns.every((n) => isBacked(n, p.numbers))).map((p) => p.formula))];
}

/** 一个选项对应的算法：声明了 previewRef 的就是那次试算的算法（找不到时为空）；没声明的按数字找试算 */
export function resolveOptionFormulas(o: ChoiceOption, previews: PreviewShape[]): string[] {
  const ref = o.binds && "previewRef" in o.binds ? o.binds.previewRef : undefined;
  if (ref) return [...new Set(previews.filter((p) => p.id === ref).map((p) => p.formula))];
  return backedFormulas(o, previews);
}

type Saved = { m: MetricDef; formula: string | null; sides: { num?: Side; den?: Side } };

/** 这个保存的指标是不是这个选项说的算法 */
function fits(x: Saved, o: ChoiceOption): boolean {
  if (x.formula && o.formulas?.includes(x.formula)) return true;
  const b = o.binds;
  if (b && "on" in b) {
    const side = x.m.type === "ratio" ? x.sides.den : x.sides.num;
    return !!side && sideKey(side) === sideKey({ agg: b.agg, on: parseName(b.on).local, ...(b.property ? { property: b.property } : {}), ...(b.filter ? { filter: b.filter } : {}) });
  }
  return false;
}
const hasEvidence = (o: ChoiceOption) => !!o.formulas?.length || !!(o.binds && "on" in o.binds);

/** 这批动到的指标里，和用户在口径题里选的对不上的 */
export function choiceMismatches(choices: MetricChoiceLike[], after: OntologyDef, metricNames: string[]): ChoiceMismatch[] {
  const saved: Saved[] = [];
  for (const name of metricNames) {
    const m = after.metrics.find((x) => !isMetricReuse(x) && (x.name === name || parseName(x.name).local === name)) as MetricDef | undefined;
    if (!m || m.type === "derived") continue;
    saved.push({ m, formula: metricFormula(after, m), sides: measureSides(after, m) });
  }
  const out: ChoiceMismatch[] = [];
  for (const c of choices) {
    if (!hasEvidence(c.picked)) continue;
    if (saved.some((x) => fits(x, c.picked))) continue;
    for (const o of c.others) {
      const hit = saved.find((x) => fits(x, o));
      if (!hit) continue;
      out.push({ question: c.question, picked: c.picked, matched: o, metric: { name: hit.m.name, title: hit.m.title || hit.m.name, formula: formulaOf(hit.sides) } });
      break;
    }
  }
  return out;
}

/** 给模型的退回 */
export function choiceMismatchText(xs: ChoiceMismatch[]): string {
  // i18n-ignore：给模型看的工具错误
  return [
    "这批变更还不能保存：指标的算法和用户在选择题里选的不一样——",
    ...xs.map(
      (x, i) =>
        `${i + 1}. 用户在「${x.question}」里选了「${x.picked.title}」${x.picked.description ? `（${x.picked.description.slice(0, 80)}）` : ""}，但指标「${x.metric.title}」（${x.metric.name}）现在是「${x.metric.formula}」，对应的是用户没选的「${x.matched.title}」。`,
    ),
    "按用户选的那一项改，并且和那一项绑定的算法（选项的 x-kumi-binds，或算出那一项数字的那次 preview_metric）用同样的 on / agg / property / filter（算法一致就会通过）：",
    "- 名单里的全部人数（不管这段时间有没有记录，例如「会员表里该等级的全部人数」）：分母写在名单那个类型上 { on: 会员类型, agg: \"count\", title: \"会员人数\" }——分子、分母在两个有关系相连的类型上（跨对象比率），维度用两边都对得齐的（例如 会员类型.level）；",
    "- 这段时间有某种记录的人数（例如「有订单的会员人数」）：分母在分子所在的类型上按人去重 { on: 同一类型, agg: \"count_distinct\", property: 区分每个人的那一列（例如会员号）, filter: 和这种记录一致的条件（例如 \"order_amount > 0\"） }；有任何记录都算时不写 filter；",
    "- 按笔数（条数）：{ on: 同一类型, agg: \"count\" }；只算某一类记录（例如只算「获得」）时分子、分母都写同样的 filter。",
    "确认卡的理由（reason）写用户选的那一项，不要写成没选的那一项。用户后来在对话里改了主意，就先用选择题再确认一次。",
  ].join("\n");
}

// ---------------------------------------------------------------- 「本周」这类列不能静默改名

type PropLike = { name: string; title?: string; description?: string };
type TypeLike = { name: string; properties?: PropLike[] };

/**
 * 从表格长出的类型（propose_type_from_data 给过的）里声明了 periodGrain 的属性（某一个周期的数，例如「本周新增关注」「이번 주 신규 팔로워」）：
 * 新标题只是从原标题里删掉了几个字、说明里也没有原来的叫法（原标题或原列名）——周期就丢了（真实模型走查 10：「本周新增关注」被直接改名成「新增关注」），
 * 要先问用户这个数是哪个周期的。不按周期词判断（审计 #67，与语言无关）：periods 是 构建记录 build.scratch.periods（类型 → 属性 → 周期）。
 * 返回给模型的退回说明；没问题时 null。
 */
export function periodRenameText(proposed: Record<string, TypeLike>, changes: { kind: string; op: string; name: string; type?: string; value?: unknown }[], periods: Record<string, Record<string, string>> = {}): string | null {
  const bad: string[] = [];
  const has = (hay: string, needle: string) => !!needle && fold(hay).includes(fold(needle));
  for (const c of changes) {
    if (c.op === "remove" || !c.value || typeof c.value !== "object") continue;
    const typeName = c.kind === "type" ? c.name : c.kind === "property" ? c.type : undefined;
    const p0 = typeName ? proposed[typeName] : undefined;
    const grains = typeName ? periods[typeName] : undefined;
    if (!p0 || !grains) continue;
    const props: PropLike[] = c.kind === "type" ? ((c.value as TypeLike).properties ?? []) : [c.value as PropLike];
    for (const p of props) {
      if (!grains[p.name]) continue;
      const was = (p0.properties ?? []).find((x) => x.name === p.name);
      if (!was?.title || !p.title || fold(p.title) === fold(was.title)) continue;
      // 新标题只是从原标题里删掉了几个字（「本周新增关注」→「新增关注」、「Umsatz diese Woche」→「Umsatz」）才算丢了周期；
      // 换了说法、加了字（「发布当周新增关注」）不算。原来的叫法（标题，或说明初稿里引着的列名）写进说明里也行
      if (!fold(was.title).includes(fold(p.title))) continue;
      const column = /「([^」]+)」/.exec(was.description ?? "")?.[1] ?? was.title;
      const text = p.description ?? "";
      if (has(text, was.title) || has(text, column)) continue;
      bad.push(`「${was.title}」改成了「${p.title}」`);
    }
  }
  if (!bad.length) return null;
  // i18n-ignore：给模型看的工具错误
  return `这批变更还不能保存：${bad.join("、")}，周期没了——这一列是某一个周期的数（periodGrain：${[...new Set(Object.values(periods).flatMap((g) => Object.values(g)))].join(" / ")}；例如发布那一周的新增关注，还是上传时那一周的）。先用选择题问用户是哪个周期，再把周期写进标题，或在说明里写明是哪个周期、原来的列名「…」；用户说就叫原名，就保留原来的标题。`;
}

/** 构建记录里声明了 periodGrain 的属性（build.scratch.periods：类型 → 属性 → 周期；propose_type_from_data 写） */
export function scratchPeriodsOf(build: unknown): Record<string, Record<string, string>> {
  const p = (build as { scratch?: { periods?: unknown } } | undefined)?.scratch?.periods;
  if (!p || typeof p !== "object") return {};
  const out: Record<string, Record<string, string>> = {};
  for (const [t, g] of Object.entries(p as Record<string, unknown>)) if (g && typeof g === "object") out[t] = Object.fromEntries(Object.entries(g as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string"));
  return out;
}
