// 系统提示词里的本体摘要（设计 §4.2；计划 M1-7、§0 第 16 条）：放在「## 运行约束」之后、技能目录之前。
// - 内容确定：按名字排序，不带时间、实例数、「数据截至」（这些会变，会打破提示缓存；describe_ontology 给）。
// - 预算 ≤ 3,000 tokens（按字符估算：汉字 / 假名每个约 1 个，其他约 4 个字符 1 个）；超了按「指标 → 类型 → 关系 → 说明」的顺序降级成只列名字。
// - 框架文字按运行者的界面语言写（msg 源文案 + 词典），本体里的名字、说明是用户写的原文。
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { perspectiveLabel } from "../../shared/ontology/labels.ts";
import type { OntologyRuntime, RuntimeMetric, RuntimeType } from "./runtime.ts";

export const SUMMARY_TOKEN_BUDGET = 3000;

/** 粗估 token：CJK 字符每个 1，其余每 4 个字符 1 */
export function estimateTokens(s: string): number {
  const cjk = (s.match(/[぀-ヿ㐀-鿿豈-﫿＀-￯]/g) ?? []).length;
  return cjk + Math.ceil((s.length - cjk) / 4);
}

const byName = <T>(list: [string, T][]) => [...list].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
/** 说明只取第一句（。.！!？? 或换行之前），最多 120 字 */
export function firstSentence(s: string | undefined): string {
  const t = (s ?? "").trim();
  if (!t) return "";
  const m = /^[\s\S]*?[。！？!?](?=\s|$|[^\d])|^[^\n]*/.exec(t);
  const one = (m?.[0] ?? t).trim();
  return one.length > 120 ? one.slice(0, 119) + "…" : one;
}

type Section = { full: string[]; names: string[] };

function sep(lang: Locale) {
  return lang === "en" ? ", " : "、";
}

/** 摘要正文（不含外层标签）；rt 为空（没有任何已发布的本体）时返回 "" */
export function ontologySummary(rt: OntologyRuntime | null | undefined, lang: Locale = "zh", o: { budget?: number } = {}): string {
  const budget = o.budget ?? SUMMARY_TOKEN_BUDGET;
  if (!rt || (!rt.core && !rt.scenarios.length) || !rt.types.size) return "";
  const tr = (s: string, p?: Record<string, string | number>) => translate(lang, s, p);
  const list = (xs: string[]) => xs.join(sep(lang));
  const colon = lang === "en" ? ": " : "：";

  // 场景各一句话
  const head: string[] = [];
  if (rt.coreBound && rt.core) head.push(`- ${tr(msg("共享核心「{name}」v{v}"), { name: rt.core.title, v: rt.core.v })}${rt.core.def.description ? colon + firstSentence(rt.core.def.description) : ""}`);
  for (const s of rt.scenarios) head.push(`- ${tr(msg("场景「{name}」（{slug}）v{v}"), { name: s.title, slug: s.slug, v: s.v })}${s.def.description ? colon + firstSentence(s.def.description) : ""}`);

  // 对象类型
  const types: Section = { full: [], names: [] };
  // 同一个标题的类型（场景另建了一份和核心同名的）：标题后面写是哪一份，免得 Agent 看到两个「门店」（走查 10）
  const titleCount = new Map<string, number>();
  for (const t of rt.types.values()) titleCount.set(t.title, (titleCount.get(t.title) ?? 0) + 1);
  const titleOf = (t: RuntimeType) =>
    (titleCount.get(t.title) ?? 0) > 1 ? `${t.title}（${rt.core?.id === t.ontologyId ? tr(msg("共享核心")) : rt.scenarios.find((s) => s.id === t.ontologyId)?.title ?? ""}）` : t.title;
  for (const [name, t] of byName([...rt.types])) {
    const mode = t.origin === "source" ? tr(msg("实时")) : tr(msg("人工维护"));
    const syn = t.synonyms?.length ? tr(msg("（也叫：{list}）"), { list: list([...t.synonyms].sort()) }) : "";
    const desc = firstSentence(t.description);
    types.full.push(`- ${titleOf(t)} \`${name}\`${syn} · ${mode}${desc ? colon + desc : ""}`);
    types.names.push(`${titleOf(t)} \`${name}\``);
  }

  // 关系
  const links: Section = { full: [], names: [] };
  for (const [name, l] of byName([...rt.links])) {
    const from = rt.types.get(l.fromType)?.title ?? l.fromType;
    const to = rt.types.get(l.toType)?.title ?? l.toType;
    links.full.push(`- ${from} —${l.title}→ ${to} \`${name}\``);
    links.names.push(`\`${name}\``);
  }

  // 指标
  const metrics: Section = { full: [], names: [] };
  for (const [name, m] of byName([...rt.metrics])) {
    metrics.full.push(`- ${metricLine(rt, name, m, lang)}`);
    metrics.names.push(`${m.def.title} \`${name}\`@${m.def.version ?? m.v}`);
  }

  // 说明（全文）
  const guidance: Section = { full: [], names: [] };
  const units = [...(rt.core && rt.coreBound ? [rt.core] : []), ...rt.scenarios];
  const usedTypes = new Set(rt.types.keys());
  for (const u of units) {
    const prefix = u.layer === "core" ? "" : `${u.slug}.`;
    for (const g of [...(u.def.guidance ?? [])].sort((a, b) => (a.name < b.name ? -1 : 1))) {
      // 只绑场景时，核心里作用在没引用的类型上的说明不列
      if (g.on && u.layer === "core" && !usedTypes.has(g.on)) continue;
      const on = g.on ? `（${rt.types.get(g.on)?.title ?? rt.types.get(prefix + g.on)?.title ?? g.on}）` : "";
      guidance.full.push(`- ${on}${g.text.trim()}`);
      guidance.names.push(`\`${prefix}${g.name}\``);
    }
  }
  // 只绑了场景：核心的说明里作用在场景引用的类型上的也列
  if (!rt.coreBound && rt.core)
    for (const g of [...(rt.core.def.guidance ?? [])].sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (!g.on || !usedTypes.has(g.on)) continue;
      guidance.full.push(`- （${rt.types.get(g.on)?.title ?? g.on}）${g.text.trim()}`);
      guidance.names.push(`\`${g.name}\``);
    }

  // 绑定的动作
  const actions: string[] = [];
  for (const [name, a] of byName([...rt.actions])) {
    const parts = [`- ${a.title} \`onto_${name.replace(/\./g, "_")}\``];
    if (a.description) parts.push(colon + firstSentence(a.description));
    if (a.preconditions?.length) parts.push(" · " + tr(msg("前置条件：{list}"), { list: a.preconditions.join("；") }));
    if (a.approval?.note) parts.push(" · " + tr(msg("强制确认：{note}"), { note: a.approval.note }));
    actions.push(parts.join(""));
  }

  const rules = [
    msg("数字一律用 compute_metric 算，不要自己加减乘除，也不要用平台自报的字段代替本体里的指标；卡片里的数字用 $ref 引用 compute_metric 的结果。"),
    msg("用户提到具体的营销活动、广告活动、客户、订单时，先用 resolve_entity 找到对象；结果标了 confident 时直接用第一个候选，并在回答里说明选的是哪个；没有 confident 而候选不止一个时用 ask_user 让用户选，不要猜。"),
    msg("平台口径和我方口径不要混在一起比较；回答里写明用的是哪个口径和版本（例如「平台口径 v1」）。"),
    msg("指标暂不可算、结果被截断、按币种分行、来源没连接时，照工具结果里的说明如实告诉用户，并给出下一步。"),
    msg("类型的属性、指标的完整口径、约束用 describe_ontology 查。"),
    msg("回答里提到类型、属性、维度、指标时用标题（例如「发布日期」「达人 · 平台」），不用英文名或字段名（publish_date、influencer.platform）；工具结果里的 title、propertyTitle、timeTitle、dimensionTitles、groupByTitles 就是标题。"),
  ].map((r) => `- ${tr(r)}`);

  const attrs = [rt.core ? `core="v${rt.core.v}"` : "", rt.scenarios.length ? `scenarios="${rt.scenarios.map((s) => `${s.slug}@${s.v}`).join(",")}"` : ""].filter(Boolean).join(" ");
  const title = (s: string) => `## ${tr(s)}`;
  const build = (deg: { metrics: boolean; types: boolean; links: boolean; guidance: boolean }) => {
    const out: string[] = [`<ontology${attrs ? " " + attrs : ""}>`, ...head];
    if (Object.values(deg).some(Boolean)) out.push(tr(msg("（本体较大，部分内容只列名字，详细用 describe_ontology 查）")));
    const sec = (name: string, s: Section, short: boolean) => {
      if (!s.full.length) return;
      out.push(title(name));
      out.push(...(short ? [list(s.names)] : s.full));
    };
    sec(msg("ontology-summary::对象类型"), types, deg.types);
    sec(msg("ontology-summary::关系"), links, deg.links);
    sec(msg("ontology-summary::指标"), metrics, deg.metrics);
    sec(msg("ontology-summary::说明"), guidance, deg.guidance);
    if (actions.length) out.push(title(msg("ontology-summary::可以执行的动作")), ...actions);
    out.push(title(msg("ontology-summary::规则")), ...rules, "</ontology>");
    return out.join("\n");
  };
  const deg = { metrics: false, types: false, links: false, guidance: false };
  let text = build(deg);
  for (const k of ["metrics", "types", "links", "guidance"] as const) {
    if (estimateTokens(text) <= budget) break;
    deg[k] = true;
    text = build(deg);
  }
  return text;
}

function metricLine(rt: OntologyRuntime, name: string, m: RuntimeMetric, lang: Locale): string {
  const tr = (s: string, p?: Record<string, string | number>) => translate(lang, s, p);
  const d = m.def;
  const colon = lang === "en" ? ": " : "：";
  const parts = [`${d.title} \`${name}\`@${d.version ?? m.v}`];
  const desc = firstSentence(d.description);
  if (desc) parts[0] += colon + desc;
  parts.push(perspectiveLabel({ perspective: d.perspective, scope: m.scope, scenarioTitle: m.scenarioTitle, variantLabel: d.variantLabel }, lang));
  if (d.synonyms?.length) parts.push(tr(msg("也叫：{list}"), { list: [...d.synonyms].sort().join(sep(lang)) }));
  if (d.dimensions?.length) parts.push(tr(msg("可按：{list}"), { list: [...d.dimensions].join(", ") }));
  if (d.availability && d.availability.live === false) {
    parts.push(tr(msg("暂不可算：{reason}"), { reason: d.availability.reason ? tr(d.availability.reason) : tr(msg("原因见 describe_ontology")) }));
    if (d.counterpart) {
      const cp = rt.metrics.get(d.counterpart) ?? (m.scope !== "core" ? rt.metrics.get(`${m.scope}.${d.counterpart}`) : undefined);
      if (cp) parts.push(tr(msg("可以改用「{title}」`{name}`"), { title: cp.def.title, name: cp.name }));
    }
  }
  return parts.join(" · ");
}
