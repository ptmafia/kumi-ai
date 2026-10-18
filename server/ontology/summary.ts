// 系统提示词里的本体摘要（设计 §4.2；计划 M1-7、§0 第 16 条）：放在「## 运行约束」之后、技能目录之前。
// - 内容确定：按名字排序，不带时间、对象数、「数据截至」（这些会变，会打破提示缓存；describe_ontology 给）。
// - 预算 ≤ 3,000 tokens（按字符估算：汉字 / 假名 / 谚文每个约 1 个，泰文等其余非拉丁字母约 2 个字符 1 个，其他约 4 个字符 1 个）；超了按「指标 → 类型 → 关系 → 说明」的顺序降级成只列名字；
//   只列名字还超（大本体，例如 100 个类型、300 个指标）就按「关系 → 指标 → 分群 → 类型」截短名单，写明「另有 N 个」，用 describe_ontology 的 q 查。
//   属性从不进摘要（按需加载：describe_ontology 带 type 才看）。
// - 框架文字按运行者的界面语言写（msg 源文案 + 词典），本体里的名字、说明是用户写的原文。
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { perspectiveLabel } from "../../shared/ontology/labels.ts";
import { segmentSentence } from "../../shared/ontology/readable.ts";
import type { OntologyRuntime, RuntimeMetric, RuntimeType, RuntimeUnit } from "./runtime.ts";
import type { StoredCandidateEn } from "./candidate-en.ts";
import { isDefaultCoreName } from "../../shared/ontology/core-titles.ts";
import { normalizeText } from "../../shared/ontology/normalize-text.ts";

export const SUMMARY_TOKEN_BUDGET = 3000;

// 粗估用的文字系统（审计 #127，按 Unicode script，不按语言）：假名、汉字（基本区与扩展 A、兼容区）、全角形式、谚文每个约 1 个 token（前三类与原来一致，中日文估算不变）；
// 其余非拉丁字母与组合符号（泰文、西里尔、阿拉伯、天城文…）约 2 个字符 1 个；拉丁字母、数字、标点、空白约 4 个字符 1 个。
const TOKEN_WIDE = /[\u3040-\u30FF\u3400-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF\p{Script=Hangul}]/gu;
const TOKEN_OTHER = /(?=[\p{L}\p{M}])[^\p{Script=Latin}\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{Script=Hangul}\p{Script=Inherited}\uFF00-\uFFEF]/gu;
/** 粗估 token：东亚宽字每个 1，其余非拉丁字母每 2 个字符 1，其余每 4 个字符 1 */
export function estimateTokens(s: string): number {
  const wide = (s.match(TOKEN_WIDE) ?? []).length;
  const other = (s.match(TOKEN_OTHER) ?? []).length;
  return wide + Math.ceil(other / 2) + Math.ceil((s.length - wide - other) / 4);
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
    const mode = t.origin === "source" ? tr(msg("实时")) : t.context ? tr(msg("背景信息")) : tr(msg("团队维护"));
    const syn = t.synonyms?.length ? tr(msg("（同义词：{list}）"), { list: list([...t.synonyms].sort()) }) : "";
    // 背景信息写「什么时候用」（Kumi 据此决定要不要查）
    const desc = t.context ? firstSentence(t.context.usage) : firstSentence(t.description);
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

  const rules = summaryRules(rt, o).map((r) => `- ${tr(r)}`);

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

/** 本体摘要 / 目录末尾的「规则」（源文案，调用方按语言翻译）：rt 决定要不要写分群、负责人两条 */
export function summaryRules(rt: OntologyRuntime | null, o: { reportGaps?: boolean; rules?: boolean } = {}): string[] {
  return [
    msg("数字一律用 compute_metric 算，不要自己加减乘除，也不要用平台自报的字段代替本体里的指标；卡片里的数字用 $ref 引用 compute_metric 的结果。"),
    msg("用户提到具体的营销活动、广告活动、客户、订单时，先用 resolve_entity 找到对象（context 传用户的原话）；coverage 为 full 时直接用第一个候选，并在回答里说明选的是哪个；partial 时用 ask_user 让用户选，不要猜；none 时照实说没找到。"),
    msg("平台口径和自有口径不要混在一起比较；同一个指标的两种口径同时出现时，数字前写明各是哪种口径（不写版本号）；只用了一种时，口径和版本写在卡片上，正文不复述。"),
    msg("指标暂不可算、结果被截断、按币种分行、来源没连接时，照工具结果里的说明如实告诉用户，并给出下一步。"),
    msg("类型的属性、指标的完整口径、验证规则用 describe_ontology 查。"),
    msg("回答里提到类型、属性、维度、指标时用标题（例如「发布日期」「达人 · 平台」），不用英文名或字段名（publish_date、influencer.platform）；工具结果里的 title、propertyTitle、timeTitle、dimensionTitles、groupByTitles 就是标题。"),
    // 走查 12 G6 / 度量：提分群后回复里写「内部名称是 high_value_member」；度量当成一类东西讲
    msg("分群、计算方式（度量）、动作也一样用标题（「高价值会员」），不写 high_value_member、points_earned 这类内部名称，也不要向用户解释内部名称怎么起的；说指标怎么算时用一句口径（「订单金额合计 ÷ 会员人数」），不要把「度量」当成一类东西讲。"),
    ...(rt?.segments?.size ? [msg("用户说到分群（例如「高潜活动」）时，用 query_objects 的 segment 或 compute_metric 的 filters.segment，不要自己按条件筛。")] : []),
    // 负责人（P1 N2）：有类型配了负责人时才写
    ...(rt && [...rt.types.values()].some((t) => t.owner) ? [msg("用户说「我负责的」时，query_objects 的 where 写 { \"owner\": \"me\" }；问某人负责的写他的名字。结果里 ownerName 是负责人。")] : []),
    // 改进建议（P1 E1）：有 report_ontology_gap 工具时才写（基准问题评估里没有）
    // 自动规则（P1 N7）：有 create_rule 时才写；不列出现有规则（会变，破坏提示缓存）
    ...(o.rules ? [msg("用户想被提醒、想盯一个数时用 create_rule；先看有没有现成的分群（有就用 when.segment），没有就把条件写进 when.where，不要求先定义分群。"), msg("用户给了规则的名字 / 标题时，原样写进 create_rule 的 title 并带 titleFromUser: true。")] : []),
    // 背景信息（feat/ctx-inventory）：有标了背景信息的类型时才写
    ...(rt && [...rt.types.values()].some((t) => t.context && t.origin === "native")
      ? [msg("对象类型里标了「背景信息」的是团队记下的定性信息（代言人、季节主题、目标、策略、竞品、决策……）：解释原因、给建议、对目标前用 find_context 查，引用时写来源和日期；建议要符合「策略与原则」，冲突的要指出；没有相关记录就照实说，不推测。只引用工具结果、背景条目和用户在这个对话里说过的话，没有依据的事（「按你之前定的规矩」、门店在哪、哪几条天气）不要说。用户说「以后把 X 也记进来」时用 define_context_type 新加一类（说法接近内置模板的就用模板），说了具体的事就用 record_context 记，要改、要删已有的条目用 edit_context。")]
      : []),
    ...(o.reportGaps ? [msg("用户纠正你对本体数据的理解（叫法、口径、范围），或问到本体里没有的概念时，调 report_ontology_gap 记一笔，然后照常回答。")] : []),
    ];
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

// ---------------------------------------------------------------- 主助手 Kumi 的本体目录（单一主助手设计 §3.2；计划 S1-2）
// Kumi 能用发起人看得到的全部已发布本体。只有公共本体 + 至多一个场景时照旧放完整摘要；更多时系统提示词里只放目录
// <ontology_catalog>：每套一行（标识、名称、公共 / 场景、类型数、触发词前 3 个、一句话说明），最多 CATALOG_MAX_LINES 行、
// 约 CATALOG_TOKEN_BUDGET tokens；细节用 describe_ontology(ontology | query) 按需取（复用 ontologySummary 的 3,000 tokens 上限）。
// 排序：公共本体在最前（总在范围内），其余按「最近用过 → 触发词命中 → 名称」；超出的末行写「另有 N 个，用 describe_ontology(query) 查」。

export const CATALOG_MAX_LINES = 40;
export const CATALOG_TOKEN_BUDGET = 800;
/** 目录里一句话说明最多几个字 */
const CATALOG_DESC_MAX = 40;

export type CatalogEntry = {
  id: string;
  /** 场景标识；公共本体是 "core" */
  slug: string;
  layer: "core" | "scenario";
  title: string;
  v: number;
  description: string;
  /** 类型数（场景：自己的 + 用到的公共类型） */
  types: number;
  /** 目录里展示的触发词（最多 3 个） */
  triggers: string[];
  /** 匹配用户的话用的词：[词, 权重]（名称 3、触发词 2、类型 / 指标 / 分群的标题与同义词 1） */
  terms: [string, number][];
  /** 场景的种类：promo = 某次促销活动的复盘（本体里声明了才有；泛指「大促」时候选扩大，server/ontology/scene-ask.ts） */
  kind?: "promo";
  /** 这一版存着的候选英文写法（意图判断用；内容摘要对得上才用，server/ontology/candidate-en.ts） */
  en?: StoredCandidateEn;
};

/** 运行时 → 目录条目（只列绑定的单元：绑定了公共本体时有它，加上全部场景） */
export function catalogEntries(rt: OntologyRuntime | null | undefined): CatalogEntry[] {
  if (!rt) return [];
  return [...(rt.core && rt.coreBound ? [rt.core] : []), ...rt.scenarios].map(catalogEntryOf);
}

/** 一个单元 → 目录条目（发布后生成候选英文写法时也用它，server/ontology/candidate-en.ts） */
export function catalogEntryOf(u: Pick<RuntimeUnit, "id" | "layer" | "slug" | "title" | "v" | "def" | "candidateEn">): CatalogEntry {
  const def = u.def;
  const explicit = [...(def.guidance ?? []).flatMap((g) => g.triggers ?? []), ...(def.constraints ?? []).flatMap((c) => c.triggers ?? [])];
  const metricWords = (def.metrics ?? []).flatMap((m) => ("reuse" in m ? [] : [(m as { title?: string }).title ?? "", ...((m as { synonyms?: string[] }).synonyms ?? [])]));
  const typeWords = (def.types ?? []).flatMap((t) => [t.title, ...(t.synonyms ?? [])]);
  // 分群的叫法（「高潜活动」只在分群里定义）：同样按 1 分算（意图判断的候选说明也带上，评估 a 项的主要漏判）
  const segmentWords = (def.segments ?? []).flatMap((g) => [g.title, ...(g.synonyms ?? [])]);
  const uniq = (xs: string[]) => [...new Set(xs.map((x) => x.trim()).filter(Boolean))];
  const triggers = uniq([...explicit, ...(def.metrics ?? []).flatMap((m) => (m as { synonyms?: string[] }).synonyms ?? []), ...(def.types ?? []).flatMap((t) => t.synonyms ?? [])]).slice(0, 3);
  const terms: [string, number][] = [
    [u.title, 3],
    ...(u.layer === "scenario" ? ([[u.slug, 3]] as [string, number][]) : []),
    ...uniq(explicit).map((w) => [w, 2] as [string, number]),
    ...uniq([...segmentWords, ...metricWords, ...typeWords]).map((w) => [w, 1] as [string, number]),
  ];
  return {
    id: u.id,
    slug: u.layer === "core" ? "core" : u.slug,
    layer: u.layer,
    title: u.title,
    v: u.v,
    description: firstSentence(def.description),
    types: (def.types?.length ?? 0) + (u.layer === "scenario" ? (def.uses?.length ?? 0) : 0),
    triggers,
    terms,
    ...((def as { kind?: unknown }).kind === "promo" ? { kind: "promo" as const } : {}),
    ...(u.layer === "scenario" && u.candidateEn ? { en: u.candidateEn } : {}),
  };
}

/** 用户这句话命中这套本体的得分（规范化后包含；不到 2 个字的词不算，免得「单」「量」这类误中） */
export function catalogScore(e: Pick<CatalogEntry, "terms">, userText: string | undefined): number {
  const hay = normalizeText(userText ?? "");
  if (!hay) return 0;
  let score = 0;
  for (const [w, weight] of e.terms) {
    const n = normalizeText(w);
    if (n.length >= 2 && hay.includes(n)) score += weight;
  }
  return score;
}

/** 目录排序：公共本体在最前；其余「最近用过（越近越前）→ 触发词命中（得分高的在前）→ 名称」 */
export function rankCatalog(entries: CatalogEntry[], o: { userText?: string; recent?: string[] } = {}): (CatalogEntry & { score: number })[] {
  const recent = o.recent ?? [];
  const rankOf = (id: string) => {
    const i = recent.indexOf(id);
    return i < 0 ? Infinity : i;
  };
  return entries
    .map((e) => ({ ...e, score: catalogScore(e, o.userText) }))
    .sort((a, b) => {
      if (a.layer !== b.layer) return a.layer === "core" ? -1 : 1;
      const r = rankOf(a.id) - rankOf(b.id);
      if (r) return r;
      if (a.score !== b.score) return b.score - a.score;
      return a.title < b.title ? -1 : a.title > b.title ? 1 : a.slug < b.slug ? -1 : 1;
    });
}

/** 这句话可能相关的场景（命中最多的那一档；没有命中返回空） */
export function relevantScenarios(ranked: (CatalogEntry & { score: number })[]): (CatalogEntry & { score: number })[] {
  const scen = ranked.filter((e) => e.layer === "scenario" && e.score > 0);
  if (!scen.length) return [];
  const top = Math.max(...scen.map((e) => e.score));
  // 名称直接说中了（得分 ≥ 3）只认最高那一档；否则只差 1 分以内的都算可能相关
  return scen.filter((e) => (top >= 3 ? e.score === top : e.score >= top - 1)).sort((a, b) => b.score - a.score);
}

const kindLabel = (layer: "core" | "scenario", lang: Locale) => translate(lang, layer === "core" ? msg("公共本体") : msg("ontology-catalog::场景"));

/** 目录一行 */
function catalogLine(e: CatalogEntry, lang: Locale, withDesc: boolean): string {
  const tr = (s: string, p?: Record<string, string | number>) => translate(lang, s, p);
  const parts = [`- ${e.title} \`${e.slug}\` v${e.v}`, kindLabel(e.layer, lang), tr(msg("{n} 个类型"), { n: e.types })];
  if (e.triggers.length) parts.push(tr(msg("触发词：{list}"), { list: e.triggers.join(sep(lang)) }));
  let line = parts.join(" · ");
  if (withDesc && e.description) line += (lang === "en" ? ": " : "：") + (e.description.length > CATALOG_DESC_MAX ? e.description.slice(0, CATALOG_DESC_MAX - 1) + "…" : e.description);
  return line;
}

/** 目录行（已排好序）：最多 CATALOG_MAX_LINES 行、约 CATALOG_TOKEN_BUDGET tokens；超了先从后往前去掉说明，再截掉末尾的行 */
export function catalogLines(ranked: CatalogEntry[], lang: Locale = "zh", o: { maxLines?: number; budget?: number } = {}): { lines: string[]; omitted: number } {
  const maxLines = o.maxLines ?? CATALOG_MAX_LINES;
  const budget = o.budget ?? CATALOG_TOKEN_BUDGET;
  let shown = ranked.slice(0, maxLines);
  const withDesc = shown.map(() => true);
  const render = () => shown.map((e, i) => catalogLine(e, lang, withDesc[i]));
  let lines = render();
  const size = () => estimateTokens(lines.join("\n"));
  for (let i = shown.length - 1; i >= 0 && size() > budget; i--) {
    withDesc[i] = false;
    lines = render();
  }
  while (shown.length > 1 && size() > budget) {
    shown = shown.slice(0, -1);
    lines = render();
  }
  return { lines, omitted: ranked.length - shown.length };
}

/** 系统提示词里的 <ontology_catalog> 一节（目录 + 规则）；没有条目返回 "" */
export function ontologyCatalog(ranked: CatalogEntry[], lang: Locale = "zh", o: { rt?: OntologyRuntime | null; reportGaps?: boolean; rules?: boolean } = {}): string {
  if (!ranked.length) return "";
  const tr = (s: string, p?: Record<string, string | number>) => translate(lang, s, p);
  const { lines, omitted } = catalogLines(ranked, lang);
  const out = [`<ontology_catalog count="${ranked.length}">`, tr(msg("可以用的本体（已发布、你有权限的；公共本体总在范围内）：")), ...lines];
  if (omitted > 0) out.push(tr(msg("……另有 {n} 个，用 describe_ontology 带 query 按关键词查"), { n: omitted }));
  const rules = [
    msg("这里只有目录。回答业务数据前，先用 describe_ontology 带 ontology（写上面的标识）取那一套的摘要（类型、指标、口径），再取数；目录里没列出的用 describe_ontology 带 query 找。"),
    msg("多个场景本体都可能相关、用户又没说用哪个时，先用 ask_user 让用户选（单选，每个选项写场景名和一句说明），不要自己猜。"),
    msg("同一次对话里用过不止一套本体时，query_objects、compute_metric、resolve_entity 都要写 ontology 参数。"),
    msg("用的是哪个本体、哪个版本卡片上会写，正文不复述；用的是场景本体时说清是哪次活动（例如「双 11 投放」），不写版本号。"),
    ...summaryRules(o.rt ?? null, o),
  ].map((r) => `- ${tr(r)}`);
  out.push(`## ${tr(msg("ontology-summary::规则"))}`, ...rules, "</ontology_catalog>");
  return out.join("\n");
}
