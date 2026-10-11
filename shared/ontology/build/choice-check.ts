/**
 * 用户在口径题里选的项，要和这批保存的指标定义对得上（真实模型走查 10 严重 3：用户选了「按会员人数算」，
 * 保存的指标仍按笔数，确认卡理由栏写「用户选的口径：订单金额 ÷ 流水笔数」）。
 *
 * 做法（纯函数）：
 * - 题和指标挂钩：题目和指标标题有 3 个字以上相同（「人均订单金额按哪种口径算」↔「平均订单金额」）；
 * - 给每个选项打分：指标用到的度量标题、属性标题出现在选项里（标题、说明）各加分；分母的汇总方式也算——
 *   去重计数 ↔「人数 / 去重 / 每人」，计数 ↔「笔数 / 次数 / 条数 / 单数」；
 * - 得分最高的是用户没选的那一项、而且比选的那一项高 → 对不上，退回（写清选的是什么、现在的定义对应的是哪一项、怎么改）。
 * 文案是给模型看的工具错误（中文），不进界面。
 */
import { isMetricReuse, type MeasureDef, type MetricDef, type OntologyDef } from "../types.ts";
import { parseName } from "../names.ts";

export type ChoiceOption = { const: string; title: string; description: string };
export type MetricChoiceLike = { question: string; picked: ChoiceOption; others: ChoiceOption[] };
export type ChoiceMismatch = { question: string; picked: ChoiceOption; matched: ChoiceOption; metric: { name: string; title: string; formula: string } };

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

const COUNT_DISTINCT = /(人数|去重|每人|每位|按人|按会员|按客户|unique|distinct|per (member|customer|person|user))/i;
const COUNT = /(笔数|次数|条数|单数|记录数|按笔|每笔|按次|per (order|record|transaction))/i;

type Side = { title: string; agg: MeasureDef["agg"]; prop?: string; filter?: string };

function measureSides(def: OntologyDef, m: MetricDef): { num?: Side; den?: Side } {
  const find = (n?: string) => (n ? def.measures.find((x) => x.name === n || parseName(x.name).local === n || parseName(n).local === x.name) : undefined);
  const side = (x: MeasureDef | undefined): Side | undefined => {
    if (!x) return undefined;
    const t = def.types.find((y) => y.name === x.on);
    const prop = x.property ? (t?.properties.find((p) => p.name === x.property)?.title ?? x.property) : undefined;
    return { title: x.title, agg: x.agg, ...(prop ? { prop } : {}), ...(x.filter ? { filter: x.filter } : {}) };
  };
  return m.type === "ratio" ? { num: side(find(m.numerator)), den: side(find(m.denominator)) } : { num: side(find(m.measure)) };
}

/** 一个选项和这个指标定义有多像 */
function score(o: ChoiceOption, s: { num?: Side; den?: Side }): number {
  const text = squash(`${o.title} ${o.description}`);
  let n = 0;
  for (const side of [s.num, s.den]) {
    if (!side) continue;
    if (side.title && text.includes(squash(side.title))) n += 2;
    if (side.prop && text.includes(squash(side.prop))) n += 1;
  }
  const den = s.den;
  if (den) {
    if (den.agg === "count_distinct" && COUNT_DISTINCT.test(text)) n += 2;
    if (den.agg === "count" && COUNT.test(text)) n += 2;
  }
  return n;
}

const formulaOf = (s: { num?: Side; den?: Side }) => (s.den ? `${s.num?.title ?? "?"} ÷ ${s.den.title}${s.den.agg === "count_distinct" ? "（按人去重）" : s.den.agg === "count" ? "（按条数）" : ""}` : (s.num?.title ?? "?"));

/** 这批动到的指标里，和用户在口径题里选的对不上的 */
export function choiceMismatches(choices: MetricChoiceLike[], after: OntologyDef, metricNames: string[]): ChoiceMismatch[] {
  const out: ChoiceMismatch[] = [];
  for (const name of metricNames) {
    const m = after.metrics.find((x) => !isMetricReuse(x) && (x.name === name || parseName(x.name).local === name)) as MetricDef | undefined;
    if (!m || m.type === "derived") continue;
    const sides = measureSides(after, m);
    for (const c of choices) {
      const q = c.question.replace(QUESTION_FILLER, "");
      if (commonRun(q, m.title || "") < 3 && commonRun(c.question, m.title || "") < 3) continue;
      const picked = score(c.picked, sides);
      const best = c.others.map((o) => ({ o, s: score(o, sides) })).sort((a, b) => b.s - a.s)[0];
      if (best && best.s >= 2 && best.s > picked) out.push({ question: c.question, picked: c.picked, matched: best.o, metric: { name: m.name, title: m.title || m.name, formula: formulaOf(sides) } });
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
    "按用户选的改：按人数（会员数、客户数）算，分母在分子所在的类型上写按人去重计数的度量 { on: 同一类型, agg: \"count_distinct\", property: 区分每个人的那一列（例如会员号）, title: \"会员人数\" }；只算某一类记录（例如只算「获得」）时分子、分母都写同样的 filter。",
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
