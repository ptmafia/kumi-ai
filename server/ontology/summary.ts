// 系统提示词里的本体摘要（设计 §4.2；计划 M1-7、§0 第 16 条）：放在「## 运行约束」之后、技能目录之前。
// - 内容确定：按名字排序，不带时间、对象数、「数据截至」（这些会变，会打破提示缓存；describe_ontology 给）。
// - 预算 ≤ 3,000 tokens（按字符估算：汉字 / 假名每个约 1 个，其他约 4 个字符 1 个）；超了按「指标 → 类型 → 关系 → 说明」的顺序降级成只列名字；
//   只列名字还超（大本体，例如 100 个类型、300 个指标）就按「关系 → 指标 → 分群 → 类型」截短名单，写明「另有 N 个」，用 describe_ontology 的 q 查。
//   属性从不进摘要（按需加载：describe_ontology 带 type 才看）。
// - 框架文字按运行者的界面语言写（msg 源文案 + 词典），本体里的名字、说明是用户写的原文。
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { perspectiveLabel } from "../../shared/ontology/labels.ts";
import { segmentSentence } from "../../shared/ontology/readable.ts";
import type { OntologyRuntime, RuntimeMetric, RuntimeType } from "./runtime.ts";
import { isDefaultCoreName } from "../../shared/ontology/core-titles.ts";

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
export function ontologySummary(rt: OntologyRuntime | null | undefined, lang: Locale = "zh", o: { budget?: number; /** 有 report_ontology_gap 工具（P1 E1）：规则里加一句 */ reportGaps?: boolean; /** 有 create_rule 工具（P1 N7）：规则里加一句（不列出现有规则） */ rules?: boolean } = {}): string {
  const budget = o.budget ?? SUMMARY_TOKEN_BUDGET;
  if (!rt || (!rt.core && !rt.scenarios.length) || !rt.types.size) return "";
  const tr = (s: string, p?: Record<string, string | number>) => translate(lang, s, p);
  const list = (xs: string[]) => xs.join(sep(lang));
  const colon = lang === "en" ? ": " : "：";

  // 场景各一句话
  const head: string[] = [];
  // 公共本体的名字就是默认名时不再拼在词后面（走查 11 G6）
  if (rt.coreBound && rt.core) head.push(`- ${isDefaultCoreName(rt.core.title) ? tr(msg("公共本体 v{v}"), { v: rt.core.v }) : tr(msg("公共本体「{name}」v{v}"), { name: rt.core.title, v: rt.core.v })}${rt.core.def.description ? colon + firstSentence(rt.core.def.description) : ""}`);
  for (const s of rt.scenarios) head.push(`- ${tr(msg("场景「{name}」（{slug}）v{v}"), { name: s.title, slug: s.slug, v: s.v })}${s.def.description ? colon + firstSentence(s.def.description) : ""}`);

  // 对象类型
  const types: Section = { full: [], names: [] };
  // 同一个标题的类型（场景另建了一份和公共本体同名的）：标题后面写是哪一份，免得 Agent 看到两个「门店」（走查 10）
  const titleCount = new Map<string, number>();
  for (const t of rt.types.values()) titleCount.set(t.title, (titleCount.get(t.title) ?? 0) + 1);
  const titleOf = (t: RuntimeType) =>
    (titleCount.get(t.title) ?? 0) > 1 ? `${t.title}（${rt.core?.id === t.ontologyId ? tr(msg("公共本体")) : rt.scenarios.find((s) => s.id === t.ontologyId)?.title ?? ""}）` : t.title;
  for (const [name, t] of byName([...rt.types])) {
    const mode = t.origin === "source" ? tr(msg("实时")) : tr(msg("团队维护"));
    const syn = t.synonyms?.length ? tr(msg("（同义词：{list}）"), { list: list([...t.synonyms].sort()) }) : "";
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

  // 分群（P1 N1）：每个一句话（确定性，不带数量）
  const segments: Section = { full: [], names: [] };
  for (const [name, g] of byName([...(rt.segments ?? new Map())])) {
    const u = g.ontologyId === rt.core?.id ? rt.core : rt.scenarios.find((x) => x.id === g.ontologyId);
    const sentence = u ? segmentSentence(g.def, { def: u.def, core: u.layer === "scenario" ? (rt.core?.def ?? null) : null }, lang) : "";
    const off = g.def.availability?.live === false ? " · " + tr(msg("暂不可算")) : "";
    segments.full.push(`- ${g.def.title} \`${name}\`${sentence ? colon + sentence : ""}${off}`);
    segments.names.push(`${g.def.title} \`${name}\``);
  }

  // 说明（全文）：只列全局说明（没有 on、没有 metric）；挂在类型 / 指标上的取数时随结果给出（P1 E3，server/ontology/notes.ts），这里只写条数
  const guidance: Section = { full: [], names: [] };
  let attached = 0;
  const units = [...(rt.core && rt.coreBound ? [rt.core] : []), ...rt.scenarios];
  for (const u of units) {
    const prefix = u.layer === "core" ? "" : `${u.slug}.`;
    for (const g of [...(u.def.guidance ?? [])].sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (g.on || g.metric) {
        attached++;
        continue;
      }
      guidance.full.push(`- ${g.text.trim()}`);
      guidance.names.push(`\`${prefix}${g.name}\``);
    }
  }
  // 只绑了场景：公共本体的说明里挂在场景引用的类型 / 指标上的，取数时也会给
  if (!rt.coreBound && rt.core) for (const g of rt.core.def.guidance ?? []) if ((g.on && rt.types.has(g.on)) || (g.metric && rt.metrics.has(g.metric))) attached++;
  const attachedLine = attached ? `- ${tr(msg("AI 指令 {n} 条：取数时随结果给出"), { n: attached })}` : "";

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
    msg("用户提到具体的营销活动、广告活动、客户、订单时，先用 resolve_entity 找到对象（context 传用户的原话）；coverage 为 full 时直接用第一个候选，并在回答里说明选的是哪个；partial 时用 ask_user 让用户选，不要猜；none 时照实说没找到。"),
    msg("平台口径和自有口径不要混在一起比较；回答里写明用的是哪个口径和版本（例如「平台口径 v1」）。"),
    msg("指标暂不可算、结果被截断、按币种分行、来源没连接时，照工具结果里的说明如实告诉用户，并给出下一步。"),
    msg("类型的属性、指标的完整口径、验证规则用 describe_ontology 查。"),
    msg("回答里提到类型、属性、维度、指标时用标题（例如「发布日期」「达人 · 平台」），不用英文名或字段名（publish_date、influencer.platform）；工具结果里的 title、propertyTitle、timeTitle、dimensionTitles、groupByTitles 就是标题。"),
    // 走查 12 G6 / 度量：提分群后回复里写「内部名称是 high_value_member」；度量当成一类东西讲
    msg("分群、计算方式（度量）、动作也一样用标题（「高价值会员」），不写 high_value_member、points_earned 这类内部名称，也不要向用户解释内部名称怎么起的；说指标怎么算时用一句口径（「订单金额合计 ÷ 会员人数」），不要把「度量」当成一类东西讲。"),
    ...(rt.segments?.size ? [msg("用户说到分群（例如「高潜活动」）时，用 query_objects 的 segment 或 compute_metric 的 filters.segment，不要自己按条件筛。")] : []),
    // 负责人（P1 N2）：有类型配了负责人时才写
    ...([...rt.types.values()].some((t) => t.owner) ? [msg("用户说「我负责的」时，query_objects 的 where 写 { \"owner\": \"me\" }；问某人负责的写他的名字。结果里 ownerName 是负责人。")] : []),
    // 改进建议（P1 E1）：有 report_ontology_gap 工具时才写（基准问题评估里没有）
    // 自动规则（P1 N7）：有 create_rule 时才写；不列出现有规则（会变，破坏提示缓存）
    ...(o.rules ? [msg("用户想被提醒、想盯一个数时用 create_rule；先看有没有现成的分群（有就用 when.segment），没有就把条件写进 when.where，不要求先定义分群。")] : []),
    ...(o.reportGaps ? [msg("用户纠正你对本体数据的理解（叫法、口径、范围），或问到本体里没有的概念时，调 report_ontology_gap 记一笔，然后照常回答。")] : []),
  ].map((r) => `- ${tr(r)}`);

  const attrs = [rt.core ? `core="v${rt.core.v}"` : "", rt.scenarios.length ? `scenarios="${rt.scenarios.map((s) => `${s.slug}@${s.v}`).join(",")}"` : ""].filter(Boolean).join(" ");
  const title = (s: string) => `## ${tr(s)}`;
  const cap = { links: Infinity, metrics: Infinity, segments: Infinity, types: Infinity };
  const build = (deg: { metrics: boolean; types: boolean; links: boolean; guidance: boolean }) => {
    const out: string[] = [`<ontology${attrs ? " " + attrs : ""}>`, ...head];
    if (Object.values(deg).some(Boolean)) out.push(tr(msg("（本体较大，部分内容只列名字，详细用 describe_ontology 查）")));
    const sec = (name: string, s: Section, short: boolean, limit: number) => {
      if (!s.full.length) return;
      out.push(title(name));
      if (!short) return void out.push(...s.full);
      const more = s.names.length - limit;
      out.push(more > 0 ? list(s.names.slice(0, limit)) + " " + tr(msg("……另有 {n} 个，用 describe_ontology 带 q 按关键词查"), { n: more }) : list(s.names));
    };
    sec(msg("ontology-summary::对象类型"), types, deg.types, cap.types);
    sec(msg("ontology-summary::关系"), links, deg.links, cap.links);
    sec(msg("ontology-summary::指标"), metrics, deg.metrics, cap.metrics);
    sec(msg("ontology-summary::分群"), segments, deg.metrics, cap.segments);
    if (guidance.full.length || attachedLine) {
      out.push(title(msg("ontology-summary::AI 指令")));
      if (guidance.full.length) out.push(...(deg.guidance ? [list(guidance.names)] : guidance.full));
      if (attachedLine) out.push(attachedLine);
    }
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
  // 只列名字还超：截短名单（每次减半，最少留 10 个）
  const sizes = { links: links.names.length, metrics: metrics.names.length, segments: segments.names.length, types: types.names.length };
  for (const k of ["links", "metrics", "segments", "types"] as const) {
    while (estimateTokens(text) > budget && Math.min(cap[k], sizes[k]) > 10) {
      cap[k] = Math.max(10, Math.floor(Math.min(cap[k], sizes[k]) / 2));
      text = build(deg);
    }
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
  if (d.synonyms?.length) parts.push(tr(msg("同义词：{list}"), { list: [...d.synonyms].sort().join(sep(lang)) }));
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
