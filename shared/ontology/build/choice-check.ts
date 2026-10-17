/**
 * 用户在口径题里选的项，要和这批保存的指标定义对得上（真实模型走查 10 严重 3：用户选了「按会员人数算」，
 * 保存的指标仍按笔数，确认卡理由栏写「用户选的口径：订单金额 ÷ 流水笔数」）。
 *
 * 做法（纯函数）：
 * - 题和指标挂钩：题目和指标标题有 3 个字以上相同（「人均订单金额按哪种口径算」↔「平均订单金额」）；
 * - 先看试算：本会话里有一次 preview_metric 的算法和保存的一样（分子、分母各在哪个类型上、怎么汇总、哪一列、筛选），
 *   而且算出了用户所选选项里的数（¥515.38）——就是一致的，不再往下比（真实模型走查 12 N1）；
 * - 再按结构比：选项说的是哪种分母——「名单里的全部人数」（分母在另一个类型上计数，跨对象比率）、「有订单的人数」
 *   （同一类型上按人去重）、「笔数」（同一类型上计数）——和指标实际的分母比，对得上加分、对不上减分；
 * - 字面只作参考：指标用到的度量标题、属性标题出现在选项里各加一点（没选的那项写了「会员人数」不能盖过结构）；
 * - 选的那一项结构对得上就不退；得分最高的是用户没选的那一项、而且比选的那一项高 → 对不上，退回（写清选的是什么、
 *   现在的定义对应的是哪一项、每种分母怎么写）。
 * 文案是给模型看的工具错误（中文），不进界面。
 */
import { isMetricReuse, type MeasureDef, type MetricDef, type OntologyDef } from "../types.ts";
import { parseName } from "../names.ts";
import { isBacked, shownNumbers, stripThresholds } from "./number-provenance.ts";

export type ChoiceOption = { const: string; title: string; description: string };
/** backedFormulas：本会话里算出了所选那一项数字的 preview_metric 的算法（backedFormulas() 算） */
export type MetricChoiceLike = { question: string; picked: ChoiceOption; others: ChoiceOption[]; backedFormulas?: string[] };
export type ChoiceMismatch = { question: string; picked: ChoiceOption; matched: ChoiceOption; metric: { name: string; title: string; formula: string } };
/** 本会话一次 preview_metric 的算法（metricFormula）和它算出来的数 */
export type PreviewShape = { formula: string; numbers: number[] };

const squash = (s: string) => s.replace(/[\s（）()「」【】:：,，。、·]/g, "").toLowerCase();

/** 两段文字最长的相同片段长度 */
function commonRun(a: string, b: string): number {
  const x = squash(a);
  const y = squash(b);
  let best = 0;
  for (let i = 0; i < x.length; i++)
    for (let j = 0; j < y.length; j++) {
      let k = 0;
      while (i + k < x.length && j + k < y.length && x[i + k] === y[j + k]) k++;
      if (k > best) best = k;
    }
  return best;
}

/** 题目里去掉「按哪种口径算」这类套话后，和指标标题比 */
// i18n-ignore：用来匹配的词表，不是界面文案
const QUESTION_FILLER = /(按哪种口径算|按什么口径算|按什么算|怎么算|按哪种算|口径|哪种|怎么|如何|按|算|的|？|\?)/g;

// i18n-ignore：以下是用来匹配的词表，不是界面文案
const COUNT_DISTINCT = /(人数|去重|每人|每位|按人|按会员|按客户|unique|distinct|per (member|customer|person|user))/i;
const COUNT = /(笔数|次数|条数|单数|记录数|按笔|每笔|按次|per (order|record|transaction))/i;
/** 分母是名单里的全部（不管这段时间有没有记录）：跨对象比率 */
const ALL_PEOPLE = /(全部|全体|所有|名单里|名单上|名单中|总人数|不管|无论|包括没|含没|in the (list|roster)|all (members|customers|users|stores)|全員|すべての)/i;
/** 分母是这段时间有某种记录的（有订单的会员）：同一类型上按人去重 */
const ACTIVE = /(有订单|有过|下过单|下了单|有下单|真有|活跃|有消费|有购买|有记录|有交易|发生过|参与过|实际(下单|购买|消费)|who (ordered|bought|purchased)|active)/i;

type Side = { title: string; agg: MeasureDef["agg"]; on: string; onTitle: string; prop?: string; property?: string; filter?: string };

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
const sideKey = (x?: Side) => (x ? `${x.agg}(${x.on}${x.property ? `.${x.property}` : ""}${x.filter ? `|${filterKey(x.filter)}` : ""})` : "?");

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

/** 指标的分母是哪一种：跨对象（名单里的全部）、按人去重、按条数、某一列的合计 */
type DenKind = "cross" | "people" | "records" | "value";
const denKind = (s: { num?: Side; den?: Side }): DenKind | null =>
  !s.den || !s.num ? null : s.den.on !== s.num.on ? "cross" : s.den.agg === "count_distinct" ? "people" : s.den.agg === "count" ? "records" : "value";

/** 选项说的是哪一种分母（认不出返回 null） */
type OptionKind = "all" | "active" | "records" | "people";
function optionKind(o: ChoiceOption): OptionKind | null {
  const text = `${o.title} ${o.description}`;
  if (ALL_PEOPLE.test(text)) return "all";
  if (ACTIVE.test(text)) return "active";
  if (COUNT.test(text) && !COUNT_DISTINCT.test(text)) return "records";
  if (COUNT_DISTINCT.test(text)) return "people";
  return null;
}

/** 结构上对不对得上：正数对得上，负数对不上，0 说不清 */
const FIT: Record<OptionKind, Record<DenKind, number>> = {
  all: { cross: 5, people: -5, records: -5, value: 0 },
  active: { cross: -5, people: 5, records: -5, value: 0 },
  records: { cross: -5, people: -5, records: 5, value: -3 },
  people: { cross: 3, people: 3, records: -5, value: -3 },
};

/** 字面相像（只作参考）：度量标题、属性标题出现在选项里 */
function literal(o: ChoiceOption, s: { num?: Side; den?: Side }): number {
  const text = squash(`${o.title} ${o.description}`);
  let n = 0;
  for (const side of [s.num, s.den]) {
    if (!side) continue;
    if (side.title && text.includes(squash(side.title))) n += 1;
    if (side.prop && text.includes(squash(side.prop))) n += 0.5;
  }
  const den = s.den;
  if (den && den.on === s.num?.on) {
    if (den.agg === "count_distinct" && COUNT_DISTINCT.test(text)) n += 2;
    if (den.agg === "count" && COUNT.test(text)) n += 2;
  }
  return n;
}

function score(o: ChoiceOption, s: { num?: Side; den?: Side }): { fit: number; total: number } {
  const ok = optionKind(o);
  const kind = denKind(s);
  const fit = ok && kind ? FIT[ok][kind] : 0;
  return { fit, total: fit + literal(o, s) };
}

const formulaOf = (s: { num?: Side; den?: Side }) => {
  if (!s.den) return s.num?.title ?? "?";
  const d = s.den;
  const how = d.on !== s.num?.on ? `（在「${d.onTitle}」上${d.agg === "count" ? "计数" : d.agg === "count_distinct" ? "按人去重" : "汇总"}，跨对象）` : d.agg === "count_distinct" ? `（按人去重${d.filter ? `，只算 ${d.filter}` : ""}）` : d.agg === "count" ? "（按条数）" : "";
  return `${s.num?.title ?? "?"} ÷ ${d.title}${how}`;
};

/** 本会话里哪些试算（的算法）算出了这一项选项里的数：选项里的数全都能在那次结果里找到才算 */
export function backedFormulas(o: ChoiceOption, previews: PreviewShape[]): string[] {
  const ns = shownNumbers(stripThresholds(`${o.title} ${o.description}`));
  if (!ns.length) return [];
  return [...new Set(previews.filter((p) => ns.every((n) => isBacked(n, p.numbers))).map((p) => p.formula))];
}

/** 这批动到的指标里，和用户在口径题里选的对不上的 */
export function choiceMismatches(choices: MetricChoiceLike[], after: OntologyDef, metricNames: string[]): ChoiceMismatch[] {
  const out: ChoiceMismatch[] = [];
  for (const name of metricNames) {
    const m = after.metrics.find((x) => !isMetricReuse(x) && (x.name === name || parseName(x.name).local === name)) as MetricDef | undefined;
    if (!m || m.type === "derived") continue;
    const sides = measureSides(after, m);
    const formula = metricFormula(after, m);
    for (const c of choices) {
      const q = c.question.replace(QUESTION_FILLER, "");
      if (commonRun(q, m.title || "") < 3 && commonRun(c.question, m.title || "") < 3) continue;
      if (formula && c.backedFormulas?.includes(formula)) continue;
      const picked = score(c.picked, sides);
      if (picked.fit > 0) continue;
      // 选的那一项没说是哪种分母（「都排除（只算正常成交的单）」这类按筛选分的题），也没有试算算出它的数：没有对不上的证据，只靠字面相像不退回
      // （fix/build-from-pack：分子分母都带了同样的排除条件，仍因为没选的那项写了「笔数」被连退 3 次）。有试算、算法又不一样时照常比
      if (!optionKind(c.picked) && !c.backedFormulas?.length) continue;
      const best = c.others.map((o) => ({ o, s: score(o, sides) })).filter((x) => x.s.fit >= 0).sort((a, b) => b.s.total - a.s.total)[0];
      if (best && best.s.total >= 2 && best.s.total > picked.total) out.push({ question: c.question, picked: c.picked, matched: best.o, metric: { name: m.name, title: m.title || m.name, formula: formulaOf(sides) } });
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
    "按用户选的那一项改分母，并且和算出那一项数字的那次 preview_metric 用同样的 on / agg / property / filter（算法和试算一致、算得出选项里的数就会通过）：",
    "- 名单里的全部人数（不管这段时间有没有记录，例如「会员表里该等级的全部人数」）：分母写在名单那个类型上 { on: 会员类型, agg: \"count\", title: \"会员人数\" }——分子、分母在两个有关系相连的类型上（跨对象比率），维度用两边都对得齐的（例如 会员类型.level）；",
    "- 这段时间有某种记录的人数（例如「有订单的会员人数」）：分母在分子所在的类型上按人去重 { on: 同一类型, agg: \"count_distinct\", property: 区分每个人的那一列（例如会员号）, filter: 和这种记录一致的条件（例如 \"order_amount > 0\"） }；有任何记录都算时不写 filter；",
    "- 按笔数（条数）：{ on: 同一类型, agg: \"count\" }；只算某一类记录（例如只算「获得」）时分子、分母都写同样的 filter。",
    "确认卡的理由（reason）写用户选的那一项，不要写成没选的那一项。用户后来在对话里改了主意，就先用选择题再确认一次。",
  ].join("\n");
}

// ---------------------------------------------------------------- 「本周」这类列不能静默改名

/** 周期词（和 grow-type 的 PERIOD 同一套） */
// i18n-ignore：用来匹配的词表，不是界面文案
const PERIOD_WORD = /(本周|这周|上周|当周|每周|本月|这个月|上月|当月|每月|今日|今天|昨日|昨天|当日|每日|this week|last week|weekly|this month|last month|monthly|today|yesterday|daily|今週|先週|今月|先月|本日)/i;
// i18n-ignore：用来匹配的词表
const PERIOD_ANY = /(周|週|月|日|天|week|month|day)/i;

type PropLike = { name: string; title?: string; description?: string };
type TypeLike = { name: string; properties?: PropLike[] };

/**
 * 从表格长出的类型（propose_type_from_data 给过的），列名带「本周 / 本月」的属性被改了标题、周期词没了、说明里也没写是哪个周期
 * （真实模型走查 10：「本周新增关注」被直接改名成「新增关注」）：要先问用户这个数是哪个周期的。返回给模型的退回说明；没问题时 null。
 */
export function periodRenameText(proposed: Record<string, TypeLike>, changes: { kind: string; op: string; name: string; type?: string; value?: unknown }[]): string | null {
  const bad: string[] = [];
  for (const c of changes) {
    if (c.op === "remove" || !c.value || typeof c.value !== "object") continue;
    const typeName = c.kind === "type" ? c.name : c.kind === "property" ? c.type : undefined;
    const p0 = typeName ? proposed[typeName] : undefined;
    if (!p0) continue;
    const props: PropLike[] = c.kind === "type" ? ((c.value as TypeLike).properties ?? []) : [c.value as PropLike];
    for (const p of props) {
      const was = (p0.properties ?? []).find((x) => x.name === p.name);
      if (!was?.title || !PERIOD_WORD.test(was.title) || !p.title || PERIOD_WORD.test(p.title)) continue;
      if (PERIOD_ANY.test(p.title) || PERIOD_ANY.test(p.description ?? "")) continue;
      bad.push(`「${was.title}」改成了「${p.title}」`);
    }
  }
  if (!bad.length) return null;
  // i18n-ignore：给模型看的工具错误
  return `这批变更还不能保存：${bad.join("、")}，周期没了——这一列是某一个周期的数（例如发布那一周的新增关注，还是上传时那一周的）。先用选择题问用户是哪个周期，再把周期写进标题或说明（例如标题「发布当周新增关注」，或在说明里写「按发布日期所在的周统计」）；用户说就叫原名，就保留原来的标题。`;
}
