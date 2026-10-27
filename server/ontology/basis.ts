// 一个指标有多个口径时先问（发布门槛 A01 / A04 / A10 / H04 / K05；设计 docs/superpowers/specs/2026-10-13-reliability-coherence-share-trust-design.md §1.5 A 类）。
//
// 「口径族」：同一套本体里说的是同一件事、算法不同的几个指标——互相是 counterpart / variantOf，或标题去掉括号后相同
// （「ROAS（平台口径）」「ROAS（归因口径）」），或有共同的同义词（都叫「人均订单金额」），或一个的叫法就是另一个的标题主干（「MER」登记了叫法「ROAS」）。
// 暂不可算的不算一个口径；要先同步才能算的（自有口径 ROAS、MER），用到的来源类型都同步过了就算（basisAvailable）。
// 团队定的口径（纠正即沉淀，本体实测 2026-10-27 P0-2）：族的叫法（「ROAS」）原样登记在某一个口径的同义词里——
// 用户没指明、会话里没选过时就按它算，不再问（teamBasis）；几个口径都登记了按最近认证的，分不出来照旧先问。
//
// 用户问到这个族、却没指明用哪个口径时，必须先用 ask_user 问一次（单选，选项是各口径名 + 一句说明，按界面语言写）：
//   - 「指明了」：模型在 compute_metric 里声明了 basis（用户说了某个口径或「两种都要」，任何语言），并带上用户原话 basisQuote；
//     本会话之前的提问卡选过（会话偏好，从 actions 表里读，重启也在）；个人记忆里有「说 ROAS 默认用平台口径」这类偏好。
//   - 用户在卡片上跳过：按默认口径算（平台口径优先，否则族里第一个），回答写明「按X（你没指定）」（结论在第一句，口径放括注或第二句，basisPlacement）。
//   - 没人能回答（API、应用、评估）：同样按默认口径算并写明。
// 两处落实：一条消息开始时的隐藏提示（basisHintText，模型在算之前就拿到现成的提问表单）；compute_metric 的服务端闸
// （basisGate：没指明就不算，返回同一张表单）。用户在卡片上选了以后，记成会话偏好（只管这个会话）；
// 用户明确要以后都这样（compute_metric 声明 remember + rememberQuote）才写进个人记忆（稳定性 S1）。
// 「指明了」由模型声明（basis，任何语言；服务端核对取值在族内、basisQuote 在用户原话里），服务端不再从用户的话里认口径（审计 #80 #112 #145 #146）。
import { In } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Actions, Runs } from "../db/entities.ts";
import { normalizeText } from "../../shared/ontology/normalize-text.ts";
import { displayName, translateTerms, type TermLang } from "../../shared/ontology/term-dictionary.ts";
import { metricLabels, namesWith } from "./name-labels.ts";
import { measureOf, type OntologyRuntime, type RuntimeMetric } from "./runtime.ts";
import type { ToolContext } from "../engine/tools.ts";
import type { TrustBasis } from "../../shared/ontology/trust.ts";
import { fold } from "../../shared/text/fold.ts";
import { declaredError, type DeclaredError } from "../../shared/declared/index.ts";
import type { MemoryEntry } from "../../shared/personal-memory.ts";
import { CROSS_TYPE_REASON, STORAGE_REASON } from "./publish.ts";
import { baseMeasures } from "./metrics.ts";

/** 记忆：带结构的条目，或只有内容（测试、旧调用） */
export type MemoryLike = MemoryEntry | string;

export type BasisVariant = {
  /** 指标全名 */
  name: string;
  title: string;
  /** 口径名：variantLabel，或标题括号里的部分（「平台口径」「÷ 有订单的会员人数」），否则标题 */
  label: string;
  description: string;
  perspective: "ours" | "platform";
};
export type BasisFamily = {
  /** 族的键：所在本体 id + 各指标全名 */
  key: string;
  /** 用户嘴里的叫法（「ROAS」「人均订单金额」） */
  term: string;
  ontologyId: string;
  scenarioTitle?: string;
  variants: BasisVariant[];
  /** 默认口径（跳过 / 没人能回答时用）：平台口径优先，否则第一个 */
  fallback: string;
};

const PAREN = /^(.*?)[（(]([^（）()]+)[）)]\s*$/;
const baseTitle = (t: string) => (PAREN.exec(t)?.[1] ?? t).trim();
const parenLabel = (t: string) => PAREN.exec(t)?.[2]?.trim() ?? "";
const norm = (s: string) => normalizeText(s ?? "");
/**
 * 能当一个口径：能实时算；或要先同步才能算（发布时标的原因是「要先同步」「跨类型」），而用到的来源类型都已经同步过（rt.synced）。
 * 别的暂不可算（缺度量、缺映射……）不算。快速通道的指标目录、口径族、按同义词点名都用它
 */
export function basisAvailable(rt: Pick<OntologyRuntime, "synced" | "types" | "measures" | "metrics" | "core" | "scenarios">, m: RuntimeMetric): boolean {
  const a = m.def.availability;
  if (!a || a.live !== false) return true;
  if (a.reason !== STORAGE_REASON && a.reason !== CROSS_TYPE_REASON) return false;
  if (!rt.synced?.size) return false;
  const ms = baseMeasures(rt as OntologyRuntime, m);
  return ms.length > 0 && ms.every((x) => !!x && (rt.types.get(x.onType)?.origin !== "source" || rt.synced!.has(x.onType)));
}
const variantLabel = (m: RuntimeMetric) => (m.def as { variantLabel?: string }).variantLabel?.trim() || parenLabel(m.def.title) || m.def.title;

/** 族里两个指标是不是在说同一件事 */
function related(a: RuntimeMetric, b: RuntimeMetric): boolean {
  const short = (n: string) => n.split(".").pop() ?? n;
  const refs = (m: RuntimeMetric) => [m.def.counterpart, (m.def as { variantOf?: string }).variantOf].filter((x): x is string => !!x).map(short);
  if (refs(a).includes(short(b.name)) || refs(b).includes(short(a.name))) return true;
  const ba = norm(baseTitle(a.def.title));
  if (ba.length >= 2 && ba === norm(baseTitle(b.def.title)) && norm(a.def.title) !== norm(b.def.title)) return true;
  const sa = new Set((a.def.synonyms ?? []).map(norm).filter((x) => x.length >= 2));
  if ((b.def.synonyms ?? []).some((s) => sa.has(norm(s)))) return true;
  // 一个的叫法就是另一个的标题主干（「MER（扣退款）」登记了叫法「ROAS」、另一个叫「ROAS（平台口径）」）
  const bb = norm(baseTitle(b.def.title));
  return (ba.length >= 2 && (b.def.synonyms ?? []).some((s) => norm(s) === ba)) || (bb.length >= 2 && sa.has(bb));
}

/** 运行时里全部口径族（同一套本体里、都能算、至少两个口径） */
export function basisFamilies(rt: OntologyRuntime | null | undefined): BasisFamily[] {
  if (!rt) return [];
  const ms = [...rt.metrics.values()].filter((m) => basisAvailable(rt, m));
  const parent = new Map<string, string>(ms.map((m) => [m.name, m.name]));
  const find = (x: string): string => (parent.get(x) === x ? x : find(parent.get(x)!));
  for (let i = 0; i < ms.length; i++)
    for (let j = i + 1; j < ms.length; j++) {
      const a = ms[i];
      const b = ms[j];
      if (a.ontologyId !== b.ontologyId || a.scope !== b.scope || !related(a, b)) continue;
      parent.set(find(b.name), find(a.name));
    }
  const groups = new Map<string, RuntimeMetric[]>();
  for (const m of ms) groups.set(find(m.name), [...(groups.get(find(m.name)) ?? []), m]);
  const out: BasisFamily[] = [];
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    const variants = g.map((m) => ({ name: m.name, title: m.def.title, label: variantLabel(m), description: m.def.description ?? "", perspective: m.def.perspective }));
    // 叫法：共同的标题主干，否则每个口径都叫得上的（标题主干或同义词）里最短的那个
    const bases = new Set(g.map((m) => baseTitle(m.def.title)));
    let term = bases.size === 1 ? [...bases][0] : "";
    if (!term) {
      const namesOf = (m: RuntimeMetric) => [baseTitle(m.def.title), ...(m.def.synonyms ?? [])];
      const common = namesOf(g[0]).filter((s) => g.every((m) => namesOf(m).some((x) => norm(x) === norm(s))));
      term = common.sort((a, b) => a.length - b.length)[0] ?? baseTitle(g[0].def.title);
    }
    const fallback = (variants.find((v) => v.perspective === "platform") ?? variants[0]).name;
    out.push({ key: `${g[0].ontologyId}:${variants.map((v) => v.name).join("|")}`, term, ontologyId: g[0].ontologyId, ...(g[0].scenarioTitle ? { scenarioTitle: g[0].scenarioTitle } : {}), variants, fallback });
  }
  return out;
}

/** 指标所在的口径族；只有一个口径时 null */
export function familyOf(rt: OntologyRuntime, metricName: string): BasisFamily | null {
  return basisFamilies(rt).find((f) => f.variants.some((v) => v.name === metricName)) ?? null;
}

/**
 * 团队定的口径：族的叫法（「ROAS」）原样登记在某一个口径的同义词里（已发布的定义，团队评审、发布过的叫法；
 * 标题本来就是它的不算——那是起名，不是团队把叫法定给了它）。族的叫法要是每个口径都叫得上的（标题主干或同义词），
 * 只是某一个口径自己的标题时不算。只有一个口径登记了就是它；几个都登记了按最近认证的（发布时口径签名变了才重新认证）；
 * 分不出来返回 null（照旧先问）。草稿运行时不算
 */
export function teamBasis(rt: OntologyRuntime, f: BasisFamily): string | null {
  if (rt.draft) return null;
  const term = norm(f.term);
  if (term.length < 2) return null;
  const ms = f.variants.map((v) => rt.metrics.get(v.name)).filter((m): m is RuntimeMetric => !!m);
  const names = (m: RuntimeMetric) => [baseTitle(m.def.title), ...(m.def.synonyms ?? [])].map(norm);
  if (ms.length < 2 || !ms.every((m) => names(m).includes(term))) return null;
  const claims = ms.filter((m) => (m.def.synonyms ?? []).some((s) => norm(s) === term));
  if (claims.length === 1) return claims[0].name;
  if (!claims.length) return null;
  const at = (m: RuntimeMetric) => (m.def.certified?.by && typeof m.def.certified.at === "number" ? m.def.certified.at : 0);
  const sorted = [...claims].sort((a, b) => at(b) - at(a));
  return at(sorted[0]) > at(sorted[1]) ? sorted[0].name : null;
}

/**
 * 族的叫法（规范化）：主干标题、共同的同义词。只用作快路（隐藏提示要不要先附上口径提问卡、快速通道 / 推测取数要不要跳过）：
 * 叫法没出现在用户的话里只会少一个提示、多一轮，compute_metric 的口径闸按指标名照样先问；不用于判断「用户指明了哪个口径」。
 */
export function familyTerms(rt: OntologyRuntime, f: BasisFamily): string[] {
  const ms = f.variants.map((v) => rt.metrics.get(v.name)).filter((m): m is RuntimeMetric => !!m);
  const out = new Set<string>([norm(f.term), ...ms.map((m) => norm(baseTitle(m.def.title)))]);
  const syn = ms.map((m) => new Set((m.def.synonyms ?? []).map(norm)));
  for (const s of syn[0] ?? []) if (syn.every((x) => x.has(s))) out.add(s);
  return [...out].filter((x) => x.length >= 2);
}

/** 一个口径在本体里的名字（规范化）：口径名、全名、短名、标题、只属于它的同义词、口径名的词典译名。认我们自己渲染的提问卡与记忆里的偏好用 */
function variantNames(rt: OntologyRuntime, f: BasisFamily, v: BasisVariant): string[] {
  const others = f.variants.filter((x) => x.name !== v.name).map((x) => rt.metrics.get(x.name));
  const theirs = new Set(others.flatMap((m) => (m ? [m.def.title, ...(m.def.synonyms ?? [])] : [])).map(norm));
  const m = rt.metrics.get(v.name);
  const own = (m?.def.synonyms ?? []).filter((s) => !theirs.has(norm(s)));
  return [v.label, v.title, v.name, v.name.split(".").pop() ?? v.name, translateTerms(v.label, "en"), translateTerms(v.label, "ja"), ...own].map(norm).filter((x) => x.length >= 2);
}

/**
 * compute_metric 的 basis 取值 → 口径全名（确定性：全名、短名、口径名、标题、perspective 取值完全相同，比较前 fold）。
 * perspective（platform / ours）只在族里只有一个这样的口径时算。对不上返回 null——不按意思猜（「plataforma」不认）。
 */
export function basisVariantOf(f: BasisFamily, value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const want = fold(value);
  const hit = f.variants.find((v) => [v.name, v.name.split(".").pop() ?? v.name, v.label, v.title].some((x) => fold(x) === want));
  if (hit) return hit.name;
  const byView = f.variants.filter((v) => v.perspective === want);
  return byView.length === 1 ? byView[0].name : null;
}

/** 声明的 basis（一个或数组）→ 口径全名；有一个对不上就退回（列出能写的全名） */
export function declaredBasis(f: BasisFamily, basis: unknown, field = "basis"): { metrics: string[] } | DeclaredError {
  const list = Array.isArray(basis) ? basis : [basis];
  if (!list.length) return declaredError("missing", field, `Declare ${field}: one of ${f.variants.map((v) => v.name).join(", ")}, or an array of them.`);
  const out: string[] = [];
  for (const x of list) {
    const n = basisVariantOf(f, x);
    if (!n) return declaredError("enum", field, `${field} must be one of ${f.variants.map((v) => `"${v.name}"`).join(", ")} (the metric's bases), or an array of them for several bases.`);
    if (!out.includes(n)) out.push(n);
  }
  return { metrics: out };
}

/**
 * 个人记忆里的口径偏好：先看写入时的结构（kind = preference、rule 写的是族里某个口径的全名，口径闸记住偏好时就这样写）；
 * 没有结构的（设置页手写、旧记忆）退回看内容里同时出现族的叫法和某一个口径的名字（快路：认不出只会多问一次）
 */
export function basisFromMemories(rt: OntologyRuntime, f: BasisFamily, memories: MemoryLike[]): { metric: string; memory: string } | null {
  for (const raw of memories) {
    const m = typeof raw === "string" ? { content: raw } : raw;
    if (m.kind === "preference" && m.rule) {
      const n = basisVariantOf(f, m.rule);
      if (n) return { metric: n, memory: m.content };
    }
  }
  const terms = familyTerms(rt, f);
  for (const raw of memories) {
    const m = typeof raw === "string" ? { content: raw } : raw;
    const hay = norm(m.content);
    if (!terms.some((t) => hay.includes(t))) continue;
    const hit = f.variants.filter((v) => variantNames(rt, f, v).some((x) => hay.includes(x)));
    if (hit.length === 1) return { metric: hit[0].name, memory: m.content };
  }
  return null;
}

export type AskedQuestion = { status: "answered" | "skipped"; form: unknown; values?: Record<string, unknown> | null; at: number };

/** 本会话问过的问题（答了或跳过的），新的在后 */
export async function sessionQuestions(workspaceId: string, sessionId: string): Promise<AskedQuestion[]> {
  const runs = await repo(Runs).find({ where: { workspaceId, sessionId }, select: { id: true } });
  if (!runs.length) return [];
  const rows = await repo(Actions).find({ where: { workspaceId, runId: In(runs.map((r) => r.id)), kind: "question" } as never, order: { updatedAt: "ASC" } as never });
  const out: AskedQuestion[] = [];
  for (const r of rows as unknown as { status: string; args: string; answer?: string | null; updatedAt: number }[]) {
    if (r.status !== "answered" && r.status !== "skipped") continue;
    let form: unknown = null;
    let values: Record<string, unknown> | null = null;
    try {
      form = (JSON.parse(r.args || "{}") as { form?: unknown }).form ?? null;
    } catch {
      /* 坏数据跳过 */
    }
    try {
      values = r.answer ? (JSON.parse(r.answer) as Record<string, unknown>) : null;
    } catch {
      values = null;
    }
    out.push({ status: r.status, form, values, at: Number(r.updatedAt) || 0 });
  }
  return out;
}

/** 选项值 → 显示名（oneOf 的 const → title） */
function optionTitles(form: unknown): Map<string, string> {
  const out = new Map<string, string>();
  const props = (form as { properties?: Record<string, { oneOf?: { const?: unknown; title?: string }[]; items?: { oneOf?: { const?: unknown; title?: string }[] } }> })?.properties ?? {};
  for (const p of Object.values(props)) for (const o of [...(p.oneOf ?? []), ...(p.items?.oneOf ?? [])]) if (o?.const !== undefined) out.set(String(o.const), String(o.title ?? ""));
  return out;
}

/** 提问卡上的选择：这张卡问的是不是这个族（选项里出现了至少两个口径），选了哪个 / 跳过了 */
export function basisFromQuestions(rt: OntologyRuntime, f: BasisFamily, qs: AskedQuestion[]): { kind: "answered"; metric: string } | { kind: "skipped" } | null {
  for (const q of [...qs].reverse()) {
    const formText = norm(JSON.stringify(q.form ?? {}));
    const about = f.variants.filter((v) => formText.includes(norm(v.name)) || (norm(v.label).length >= 2 && formText.includes(norm(v.label))));
    if (about.length < 2) continue;
    if (q.status === "skipped") return { kind: "skipped" };
    const titles = optionTitles(q.form);
    const picked = Object.values(q.values ?? {})
      .flatMap((v) => (Array.isArray(v) ? v : [v]))
      .map((v) => `${String(v)} ${titles.get(String(v)) ?? ""}`)
      .join(" ");
    const hit = f.variants.filter((v) => norm(picked).includes(norm(v.name)) || variantNames(rt, f, v).some((x) => norm(picked).includes(x)));
    if (hit.length === 1) return { kind: "answered", metric: hit[0].name };
    if (hit.length > 1) return { kind: "answered", metric: hit[0].name };
  }
  return null;
}

export type BasisResolution =
  | { kind: "declared"; metrics: string[] }
  | { kind: "answered"; metric: string }
  | { kind: "memory"; metric: string; memory: string }
  /** 团队定的口径（teamBasis） */
  | { kind: "team"; metric: string }
  | { kind: "skipped"; metric: string }
  | { kind: "nobody"; metric: string };

/**
 * 这个族这次能不能直接算：模型在 compute_metric 里声明的 basis（审计 #80 #112，与语言无关）→ 本会话的提问卡 → 团队定的口径 → 个人记忆；都没有返回 null（要先问）。
 * 团队定的口径排在个人记忆前面：纠正口径发布后全队都按新口径算（本体实测 2026-10-27 P0-2）；用户这次点名了别的口径照样按用户说的。
 * 不读用户这句话：用户指明了口径（任何语言）由模型写进 basis，服务端只核对取值在族内（basisGate 另核对 basisQuote）。
 */
export function resolveBasis(rt: OntologyRuntime, f: BasisFamily, o: { declared?: string[]; questions: AskedQuestion[]; memories: MemoryLike[]; nobody?: boolean }): BasisResolution | null {
  if (o.declared?.length) return { kind: "declared", metrics: o.declared };
  const q = basisFromQuestions(rt, f, o.questions);
  if (q?.kind === "answered") return q;
  if (q?.kind === "skipped") return { kind: "skipped", metric: f.fallback };
  const team = teamBasis(rt, f);
  if (team) return { kind: "team", metric: team };
  const mem = basisFromMemories(rt, f, o.memories);
  if (mem) return { kind: "memory", ...mem };
  if (o.nobody) return { kind: "nobody", metric: f.fallback };
  return null;
}

// ---------------------------------------------------------------- 提问表单（按界面语言：服务端渲染给人看的文字，不猜输入语言）

const Q_TITLE: Record<TermLang, (terms: string[]) => string> = {
  zh: (t) => `${t.join("、")}用哪个口径？`,
  en: (t) => `Which basis should ${t.join(" and ")} use?`,
  ja: (t) => `${t.join("・")}はどの基準で計算しますか？`,
};
const FIELD_TITLE: Record<TermLang, (term: string, where?: string) => string> = {
  zh: (t, w) => `${t}的口径${w ? `（${w}）` : ""}`,
  en: (t, w) => `Basis for ${t}${w ? ` (${w})` : ""}`,
  ja: (t, w) => `${t}の基準${w ? `（${w}）` : ""}`,
};

/** 一个族的单选字段：选项值是指标全名，显示名是口径名（按语言），说明是业务说明的第一句 */
export function basisField(f: BasisFamily, lang: TermLang): Record<string, unknown> {
  const first = (s: string) => (s.split(/[。.!?！？\n]/)[0] ?? "").trim();
  return {
    type: "string",
    title: FIELD_TITLE[lang](displayName(f.term, lang), f.scenarioTitle ? displayName(f.scenarioTitle, lang) : undefined),
    "x-kumi-widget": "choice",
    oneOf: f.variants.map((v) => {
      const d = first(v.description);
      // 英日：业务说明多半只有中文，翻不全会在卡片上留下中文残句（门槛 K05），不带说明
      return { const: v.name, title: displayName(v.label, lang), ...(d && lang === "zh" ? { description: d } : {}) };
    }),
  };
}

/** 现成的提问（ask_user 的 title + form）：一个族一个字段，一张卡问完 */
export function basisQuestion(fs: BasisFamily[], lang: TermLang): { title: string; form: Record<string, unknown> } {
  const properties: Record<string, unknown> = {};
  fs.forEach((f, i) => (properties[fs.length === 1 ? "basis" : `basis_${i + 1}`] = basisField(f, lang)));
  return { title: Q_TITLE[lang](fs.map((f) => displayName(f.term, lang))), form: { type: "object", properties, required: Object.keys(properties) } };
}

// ---------------------------------------------------------------- 给模型的说明

const label = (f: BasisFamily, name: string, lang: TermLang) => displayName(f.variants.find((v) => v.name === name)?.label ?? name, lang);

/** 被闸住时的说明（中文给模型；表单按界面语言） */
export function blockedNote(f: BasisFamily): string {
  return (
    `「${f.term}」在本体里有 ${f.variants.length} 个口径（${f.variants.map((v) => v.label).join(" / ")}），用户没指明、会话里没选过、个人记忆里也没有偏好：先调用 ask_user 问一次再算。` +
    "title 与 form 原样用 question 里的（选项已经按用户的界面语言写好，原样用，不要改写，也不要加推荐项）；用户选了哪个就只算哪个。" +
    `用户在卡片上跳过时按「${f.variants.find((v) => v.name === f.fallback)?.label}」算，${basisPlacement(`按${f.variants.find((v) => v.name === f.fallback)?.label}，你没指定`)}。不要两个口径都算，也不要自己挑一个。`
  );
}

/** 能算时写进 answerNotes 的一句：用的是哪个口径、为什么 */
export function resolvedNote(f: BasisFamily, r: BasisResolution, metric: string, lang: TermLang, remembered?: string | null): string {
  const l = label(f, metric, lang);
  switch (r.kind) {
    case "declared":
      return r.metrics.length > 1
        ? `用户要几个口径并列：用一张卡片（两列或两项，每个数字用 $ref 引用各自口径的 compute_metric 结果），每个数字旁边写它的口径名（${r.metrics.map((n) => label(f, n, lang)).join(" / ")}）。回答文字里只写各口径的值和谁高谁低；不要写分子分母（转化价值、花费）、差额、百分比差距这类拼出来或自己算的数，口径的算法用文字说`
        : `用户指明了口径：回答里写明用的是「${l}」${remembered ? `；用户要以后都这样，已记成偏好（个人记忆「${remembered}」），回答末尾用一句话告诉用户、不对可以在个性化里改` : ""}`;
    case "answered":
      return `用户在提问卡上选了「${l}」：回答里写明用的是这个口径${remembered ? `；已记成用户的偏好（个人记忆「${remembered}」），回答末尾用一句话告诉用户以后默认用它、不对可以在个性化里改` : ""}`;
    case "memory":
      return `按用户个人记忆里的偏好「${r.memory}」用了「${l}」，没有再问：${basisPlacement(`按${l}，你之前说过默认用它`)}`;
    case "team":
      return `团队把「${f.term}」定成了「${l}」（团队发布过的口径），没有再问：${basisPlacement(`按团队口径「${l}」`)}`;
    case "skipped":
      return `用户跳过了口径的选择：按「${l}」算，${basisPlacement(`按${l}，你没指定`)}，并说一句另一个口径也能算`;
    case "nobody":
      return `这次没人能回答提问：按「${l}」算，${basisPlacement(`按${l}，没有指定口径，默认用它`)}`;
  }
}

/**
 * 口径说明放哪儿（门槛 H01「先给结论」与 A03 / A10「写明口径」同时成立，2026-10-14 主线定）：结论永远在第一句，
 * 口径说明放进这一句的括注，或紧跟的第二句；不拿口径说明开头。
 */
export function basisPlacement(phrase: string): string {
  return `回答第一句先给结论，把「${phrase}」放进这一句的括注（例如「上周 ROAS 2.3（${phrase}）」）或紧跟的第二句；不要拿口径说明开头`;
}

/**
 * 只有一个口径的指标：直接算。口径写在卡片的来源行和「怎么算的」里，正文不复述（乔布斯评审 2026-10-17 P0-3：
 * 以前要求「回答里写明用的是这个口径」，正文就成了「（花费 · 平台口径 v1 · 实时 · 只含 Meta …）」的元数据朗读）
 */
export function singleBasisNote(m: RuntimeMetric, lang: TermLang): string {
  return `这个指标只有一个口径「${displayName(m.def.title, lang)}」：直接算（口径卡片上会写，正文不用复述）`;
}

/** 写进个人记忆的那句偏好（按界面语言） */
export function basisMemoryText(f: BasisFamily, metric: string, lang: TermLang): string {
  const l = label(f, metric, lang);
  const t = displayName(f.term, lang);
  if (lang === "en") return `Use ${l} for ${t} by default`;
  if (lang === "ja") return `${t} はデフォルトで${l}を使う`;
  return `说 ${f.term} 默认用${f.variants.find((v) => v.name === metric)?.label ?? l}`;
}

// ---------------------------------------------------------------- 运行里用（compute_metric 的闸、一条消息开始时的提示）

/**
 * 服务端渲染给人看的文字（口径 / 场景提问卡的标题与选项、写进个人记忆的偏好、「连接 X」按钮）用什么语言：发送人的界面语言，
 * 没有时（应用、API 发起）是中文。不看用户这句话是什么字——我们没法确定输入语言（fix/reply-language）；回答本身的语言交给模型。
 */
export async function basisLang(tc: Pick<ToolContext, "runId">): Promise<TermLang> {
  const { runOf } = await import("../engine/run-context.ts");
  return ((runOf(tc.runId)?.locale as TermLang | undefined) ?? "zh") as TermLang;
}

/** 发起人自己的个人记忆（带写入时的结构；开关关着就是空的） */
async function ownMemoryEntries(tc: Pick<ToolContext, "ctx">): Promise<MemoryEntry[]> {
  if (!tc.ctx.userId) return [];
  const { activeMemoryEntries } = await import("../memory/store.ts");
  return activeMemoryEntries({ workspaceId: tc.ctx.workspaceId, userId: tc.ctx.userId });
}

export type BasisInputs = { questions: AskedQuestion[]; memories: MemoryLike[]; nobody: boolean; lang: TermLang };

export async function basisInputs(tc: ToolContext): Promise<BasisInputs> {
  const questions = await sessionQuestions(tc.ctx.workspaceId, tc.sessionId).catch(() => [] as AskedQuestion[]);
  return { questions, memories: await ownMemoryEntries(tc), nobody: tc.askUser !== "on" || !!tc.noOneToAnswer, lang: await basisLang(tc) };
}

/**
 * 记住口径（compute_metric 声明 remember: true + rememberQuote，审计 #145）：个人记忆开着、还没有同样的偏好时写一条（来源是这个会话；
 * 结构写 preference + rule = 口径全名，下次按结构认，不按文字）。返回写进去的那句；没写返回 null。
 */
export async function rememberBasis(tc: ToolContext, rt: OntologyRuntime, f: BasisFamily, metric: string, lang: TermLang, memories: MemoryLike[]): Promise<string | null> {
  if (!tc.ctx.userId || basisFromMemories(rt, f, memories)?.metric === metric) return null;
  try {
    const { memoryActive, writeMemory } = await import("../memory/store.ts");
    const o = { workspaceId: tc.ctx.workspaceId, userId: tc.ctx.userId };
    if (!(await memoryActive(o)).memory) return null;
    const content = basisMemoryText(f, metric, lang);
    const r = await writeMemory(o, { content, category: "preference", sourceSessionId: tc.sessionId, origin: "agent", confidence: 100, structure: { kind: "preference", term: f.term, rule: metric } }, Date.now());
    return r.ok ? content : null;
  } catch (e) {
    console.warn("[ontology] 口径偏好写进个人记忆失败：" + (e instanceof Error ? e.message : String(e)));
    return null;
  }
}

/** trust：替用户选了口径（按记忆里的偏好、用户跳过、没人能回答、按资产里的标准）——只给界面的「我替你做了这些选择」 */
export type BasisGate =
  | { blocked: { needsBasis: true; term: string; question: { title: string; form: Record<string, unknown> }; note: string } }
  /** 声明没通过（basis 不在族内、metric 不在声明的口径里、basisQuote 不在用户的话里）：工具退回原因码 */
  | { refused: DeclaredError[] }
  /** metric：这次按哪个口径算（声明了一个口径时就是它） */
  | { note: string; trust?: TrustBasis; metric?: string };

/** compute_metric 里和口径有关的声明（审计 #80 #112 #145） */
export type BasisDeclared = { basis?: unknown; basisQuote?: unknown; remember?: unknown; rememberQuote?: unknown; /** 声明了按读过的资产里写的标准算（basisAsset，已核对读过；审计 #78） */ asset?: boolean };

/** 族里替用户选了 metric 这个口径：选中的与其余能换的口径（口径名） */
function basisTrust(f: BasisFamily, metric: string, why: TrustBasis["why"]): TrustBasis | undefined {
  const chosen = f.variants.find((v) => v.name === metric);
  if (!chosen) return undefined;
  return { why, term: f.term, chosen: { name: chosen.name, label: chosen.label }, alternatives: f.variants.filter((v) => v.name !== metric).map((v) => ({ name: v.name, label: v.label })) };
}

/**
 * compute_metric 的口径闸（与语言无关）：这个指标有多个口径时——
 *   - 声明了 basis：取值要在族内、metric 要是其中之一；和本会话提问卡的选择 / 跳过、个人记忆里的偏好、「没人能回答」时的默认口径一致的直接算，
 *     否则要有 basisQuote（用户原话里指明口径的那几个字，fold 后是用户消息的子串）——模型不能替用户挑口径；
 *   - 没声明：本会话的提问卡、个人记忆能定就按它；都不能定就不算，返回现成的提问（needs_choice）。「没声明」不当成「用户没指明」以外的任何事。
 * remember: true 只在这次是用户自己定的口径（声明 + 原话，或提问卡上选的）、rememberQuote 对得上时才写进个人记忆。
 */
export async function basisGate(tc: ToolContext, rt: OntologyRuntime, metricName: string, inputs?: BasisInputs, decl: BasisDeclared = {}, /** 这次调用要按哪些维度拆 / 筛（groupBy、filters 的键）：团队口径拆不了时不换，照旧先问 */ need: string[] = []): Promise<BasisGate> {
  const m = rt.metrics.get(metricName);
  const f = familyOf(rt, metricName);
  const i = inputs ?? (await basisInputs(tc));
  if (!f) return { note: m ? singleBasisNote(m, i.lang) : "" };
  const { heard } = await import("./fetch-declared.ts");
  let declared: string[] | undefined;
  if (decl.basis !== undefined && decl.basis !== null && !(Array.isArray(decl.basis) && !decl.basis.length)) {
    const d = declaredBasis(f, decl.basis);
    if ("code" in d) return { refused: [d] };
    // 声明了一个口径：就按它算（metric 写的是族里别的口径或族的叫法时也一样）；几个口径并列时 metric 要是其中之一（每个口径各调一次）
    if (d.metrics.length === 1) metricName = d.metrics[0];
    else if (!d.metrics.includes(metricName))
      return { refused: [declaredError("mismatch", "metric", `metric is ${metricName}, which is not in basis (${d.metrics.join(", ")}). For several bases call compute_metric once per basis, with metric set to each.`)] };
    // 和用户已经定下的一致（提问卡上选的 / 跳过、记忆里的偏好、没人能回答时的默认）不要原话；否则要用户原话里指明口径的那几个字
    const settled = resolveBasis(rt, f, { questions: i.questions, memories: i.memories, nobody: i.nobody });
    // 按读过的资产里写的口径算：口径来自资产，不是用户的原话
    const backed = decl.asset === true || (!!settled && settled.kind !== "declared" && d.metrics.length === 1 && d.metrics[0] === settled.metric);
    if (!backed) {
      const bad = await heard(tc, "basisQuote", decl.basisQuote);
      if (bad)
        return {
          refused: [
            bad.code === "missing"
              ? declaredError("missing", "basisQuote", "basis is set but the user has not picked a basis in this conversation: copy the words in the user's message that name the basis (their language) into basisQuote. If the user did not name one, omit basis — the server will ask them.")
              : bad,
          ],
        };
    }
    declared = d.metrics;
  }
  let r = resolveBasis(rt, f, { ...(declared ? { declared } : {}), questions: i.questions, memories: i.memories, nobody: i.nobody });
  // 团队口径拆不了这次要的维度（团队口径是 MER，只按日期；问的是「各平台的 ROAS」）：不硬换，照旧先问
  if (r?.kind === "team" && r.metric !== metricName) {
    const dims = rt.metrics.get(r.metric)?.def.dimensions ?? [];
    if (need.some((d) => d !== "segment" && !dims.includes(d))) r = null;
  }
  if (!r) {
    // 问的是资产里写的标准（「按复盘里的及格线」）：模型声明了 basisAsset（读过那份资产），资产里一般写明了口径，照资产的口径算，不再问（门槛 B04 / I01；审计 #78）
    // i18n-ignore：给模型看的说明
    if (decl.asset === true) {
      const trust = basisTrust(f, metricName, "doc");
      return { note: `用户问的是资产里写的标准：按资产里写明的口径算（资产没写就按「${f.variants.find((v) => v.name === f.fallback)?.label}」并写明）`, ...(trust ? { trust } : {}) };
    }
    return { blocked: { needsBasis: true, term: f.term, question: basisQuestion([f], i.lang), note: blockedNote(f) } };
  }
  // 卡片上的选择只管这一次（会话里接着问也按它）；用户明确要以后都这样（remember + rememberQuote）才写进个人记忆（稳定性 S1：一次性选择被写成长期偏好）
  const chosen = r.kind === "answered" ? r.metric : r.kind === "declared" && r.metrics.length === 1 ? r.metrics[0] : null;
  let remembered: string | null = null;
  let rememberNote = "";
  if (decl.remember === true && chosen === metricName) {
    const bad = await heard(tc, "rememberQuote", decl.rememberQuote);
    if (bad) rememberNote = `（没有记成偏好：${bad.hint}）`;
    else remembered = await rememberBasis(tc, rt, f, metricName, i.lang, i.memories);
  }
  const metric = r.kind === "declared" ? metricName : r.metric;
  // 团队口径：模型写的可能是族里别的口径（「platform_roas」），选择与说明按实际算的那个写
  const shown = metric;
  const trust = r.kind === "memory" || r.kind === "skipped" || r.kind === "nobody" || r.kind === "team" ? basisTrust(f, shown, r.kind) : undefined;
  return { note: resolvedNote(f, r, shown, i.lang, remembered) + rememberNote, ...(trust ? { trust } : {}), metric };
}

/** 这句话里说到了这个族的叫法（快路：本体里的叫法原样出现；没出现只会少一个提示，口径闸照样按指标名先问） */
function familySaid(rt: OntologyRuntime, f: BasisFamily, hay: string): boolean {
  return familyTerms(rt, f).some((t) => hay.includes(t));
}

/**
 * 这句话提到、按个人记忆里的偏好就能定口径的族（门槛 A03）：隐藏提示点明「按记忆里的口径算、不要再问」。
 * 只靠系统提示词里的记忆一行时，模型查到「有两个口径」会自己出提问卡。
 */
export function memoryResolvedFamilies(rt: OntologyRuntime, text: string, inputs: Omit<BasisInputs, "lang">, ontologyIds?: Set<string>): { family: BasisFamily; label: string; memory: string }[] {
  const hay = norm(text);
  if (!hay) return [];
  return basisFamilies(rt).flatMap((f) => {
    if (ontologyIds && !ontologyIds.has(f.ontologyId)) return [];
    if (!familySaid(rt, f, hay)) return [];
    const r = resolveBasis(rt, f, inputs);
    return r?.kind === "memory" ? [{ family: f, label: f.variants.find((v) => v.name === r.metric)?.label ?? r.metric, memory: r.memory }] : [];
  });
}

/** 这句话提到、按团队定的口径就能定的族（没被提问卡定下）：隐藏提示点明按团队口径算、不要再问（同 memoryResolvedFamilies） */
export function teamResolvedFamilies(rt: OntologyRuntime, text: string, inputs: Omit<BasisInputs, "lang">, ontologyIds?: Set<string>): { family: BasisFamily; label: string }[] {
  const hay = norm(text);
  if (!hay) return [];
  return basisFamilies(rt).flatMap((f) => {
    if (ontologyIds && !ontologyIds.has(f.ontologyId)) return [];
    if (!familySaid(rt, f, hay)) return [];
    const r = resolveBasis(rt, f, inputs);
    return r?.kind === "team" ? [{ family: f, label: f.variants.find((v) => v.name === r.metric)?.label ?? r.metric }] : [];
  });
}

/**
 * 这句话提到、本会话的提问卡和个人记忆都定不了口径的族：隐藏提示附上现成的提问卡，并说明用户已经指明口径时直接声明 basis。
 * 不判断用户这句话有没有指明口径（任何语言都由模型判断、写进 basis）；except 里的口径（指标全名：快速通道 / 推测取数自己认出的）所在的族不算。
 */
export function unresolvedFamilies(rt: OntologyRuntime, text: string, inputs: Omit<BasisInputs, "lang">, ontologyIds?: Set<string>, except?: Set<string>): BasisFamily[] {
  const hay = norm(text);
  if (!hay) return [];
  return basisFamilies(rt).filter((f) => {
    if ((ontologyIds && !ontologyIds.has(f.ontologyId)) || f.variants.some((v) => except?.has(v.name))) return false;
    return familySaid(rt, f, hay) && !resolveBasis(rt, f, inputs);
  });
}

/** 叫法在这句话里出现了没有：纯英文 / 数字的叫法按整词认（「ROI」不认「ROIC」），其余按规范化后的子串 */
function termIn(term: string, text: string): boolean {
  const t = term.trim();
  if (t.length < 2) return false;
  if (/^[A-Za-z0-9 ._-]+$/.test(t)) {
    const esc = t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s*");
    return new RegExp(`(^|[^A-Za-z0-9])${esc}(?![A-Za-z0-9])`, "i").test(text.normalize("NFKC"));
  }
  return norm(text).includes(norm(t));
}

/**
 * 用户用本体登记的同义词（标题里没有的叫法）说出的指标（门槛 J02：「618 的 ROI」——ROI 是 618「ROAS（平台口径）」的同义词，
 * 本体大时摘要只列名字、看不到同义词，模型以为没有这个指标就出提问卡）。只看给定的几套本体；一个叫法只对上一个能算的指标、
 * 且这个指标没有别的口径（有就交给口径先问）时才算点名。
 * 同义词含本体保存后生成的多语言叫法（韩文、西语……没登记成同义词的也认，审计 #147；server/ontology/name-labels.ts）。
 */
export function metricsNamedBySynonym(rt: OntologyRuntime, text: string, ontologyIds: Set<string>): { term: string; metric: RuntimeMetric }[] {
  if (!text?.trim()) return [];
  const byTerm = new Map<string, RuntimeMetric[]>();
  for (const m of rt.metrics.values()) {
    if (!ontologyIds.has(m.ontologyId) || !basisAvailable(rt, m)) continue;
    for (const s of namesWith(m.def.synonyms ?? [], metricLabels(rt, m))) {
      if (norm(m.def.title).includes(norm(s)) || !termIn(s, text)) continue;
      const k = s.trim();
      if (!(byTerm.get(k) ?? []).includes(m)) byTerm.set(k, [...(byTerm.get(k) ?? []), m]);
    }
  }
  const out: { term: string; metric: RuntimeMetric }[] = [];
  for (const [term, ms] of byTerm) {
    if (ms.length !== 1 || familyOf(rt, ms[0].name) || out.some((x) => x.metric === ms[0])) continue;
    out.push({ term, metric: ms[0] });
  }
  return out;
}

/** 这句话提到了某个指标（标题主干、标题或同义词）：运行保护判断「问的是数」用 */
export function metricMentioned(rt: OntologyRuntime | null | undefined, text: string | undefined): boolean {
  if (!rt || !text?.trim()) return false;
  for (const m of rt.metrics.values()) for (const t of [baseTitle(m.def.title), m.def.title, ...(m.def.synonyms ?? [])]) if (t && termIn(t, text)) return true;
  return false;
}

/**
 * 问的是比率指标的分子 / 分母（「转化价值」「花费」本身不是指标，只是 ROAS 的分子 / 分母）：门槛重跑 ds H03-2「双 11 的转化价值是多少」
 * 找不到转化价值指标，绕去查明细、开沙箱求和。返回这句话里提到的度量（去掉括注的叫法，或它的词典译名）、它是哪个比率指标的分子还是分母；
 * 叫法本身就是某个指标（标题主干或同义词）的不算。最多 4 个。
 * 只作快路提示（审计 #81）：认不出（叫法是别的语言）时模型照样可以在 compute_metric 里声明 part 取分子 / 分母，服务端按声明给。
 */
export function measuresAsMetricParts(rt: OntologyRuntime, text: string, ontologyIds?: Set<string>): { measure: string; metric: string; metricName: string; part: "numerator" | "denominator" }[] {
  if (!text?.trim()) return [];
  // 叫法本身就是这几套里的某个指标：照常按指标算（只看给定的几套：公共本体另有同名指标时，场景里的问法仍按场景的分子 / 分母）
  const metricWords = new Set([...rt.metrics.values()].filter((m) => !ontologyIds || ontologyIds.has(m.ontologyId)).flatMap((m) => [baseTitle(m.def.title), m.def.title, ...(m.def.synonyms ?? [])].map(norm)));
  const out: { measure: string; metric: string; metricName: string; part: "numerator" | "denominator" }[] = [];
  for (const m of rt.metrics.values()) {
    if (!basisAvailable(rt, m) || (ontologyIds && !ontologyIds.has(m.ontologyId))) continue;
    const def = m.def as { type?: string; numerator?: string; denominator?: string };
    if (def.type !== "ratio") continue;
    for (const part of ["numerator", "denominator"] as const) {
      const name = def[part];
      const ms = name ? measureOf(rt, m, name) : null;
      const title = String((ms as { title?: string } | null)?.title ?? "");
      const short = baseTitle(title);
      if (!short || metricWords.has(norm(short)) || out.some((x) => x.measure === title)) continue;
      const names = [...new Set([short, translateTerms(short, "en"), translateTerms(short, "ja")])];
      if (!names.some((x) => x && termIn(x, text))) continue;
      out.push({ measure: title, metric: m.def.title, metricName: m.name, part });
    }
  }
  return out.slice(0, 4);
}

/** 给模型的提示：分子 / 分母用 compute_metric 算比率指标并声明 part，结果的 part 就是它 */
export function metricPartsHint(parts: { measure: string; metric: string; metricName: string; part: "numerator" | "denominator" }[]): string {
  // i18n-ignore：给模型看的提示
  return parts
    .map((p) => `「${p.measure}」不是单独的指标，是「${p.metric}」（${p.metricName}）的${p.part === "numerator" ? "分子" : "分母"}：用 compute_metric 算「${p.metric}」并写 part: "${p.part}"，结果里的 part.value（卡片 $ref 写 #/part/value）就是它，直接用这个数回答；不要去查明细自己加总。`)
    .join("\n");
}

/**
 * 纠正之后存成个人记忆能不能真的改变下次的算法（T 可信与可控「纠正即沉淀」）：
 * - 叫法不是本体里的指标（时间范围、活动范围这类说法）：记忆进提示词，模型下次照着理解 → true；
 * - 是某个有几种口径的指标、「意思」对得上其中一种口径（和口径闸认记忆的同一套 basisFromMemories）→ true；
 * - 是指标但只有一种口径、或意思对不上现有口径（要新口径）：记忆改不了算法，只能改本体 → false。
 */
export function memoryCanApply(rt: OntologyRuntime | null | undefined, term: string, expected: string): boolean {
  if (!rt || !metricMentioned(rt, term)) return true;
  const t = norm(term);
  const f = basisFamilies(rt).find((x) => familyTerms(rt, x).some((w) => w === t || t.includes(w)));
  if (!f) return false;
  return !!basisFromMemories(rt, f, [`${term} ${expected}`]);
}
