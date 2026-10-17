// 一个指标有多个口径时先问（发布门槛 A01 / A04 / A10 / H04 / K05；设计 docs/superpowers/specs/2026-10-13-reliability-coherence-share-trust-design.md §1.5 A 类）。
//
// 「口径族」：同一套本体里说的是同一件事、算法不同的几个指标——互相是 counterpart / variantOf，或标题去掉括号后相同
// （「ROAS（平台口径）」「ROAS（归因口径）」），或有共同的同义词（都叫「人均订单金额」）。暂不可算的不算一个口径。
//
// 用户问到这个族、却没指明用哪个口径时，必须先用 ask_user 问一次（单选，选项是各口径名 + 一句说明，按界面语言写）：
//   - 「指明了」：这句话里说了某个口径（「平台口径」「归因 ROAS」「platform」），或说「两种口径都要」；
//     本会话之前的提问卡选过（会话偏好，从 actions 表里读，重启也在）；个人记忆里有「说 ROAS 默认用平台口径」这类偏好。
//   - 用户在卡片上跳过：按默认口径算（平台口径优先，否则族里第一个），回答写明「按X（你没指定）」（结论在第一句，口径放括注或第二句，basisPlacement）。
//   - 没人能回答（API、应用、评估）：同样按默认口径算并写明。
// 两处落实：一条消息开始时的隐藏提示（basisHintText，模型在算之前就拿到现成的提问表单）；compute_metric 的服务端闸
// （basisGate：没指明就不算，返回同一张表单）。用户在卡片上选了以后，记成会话偏好（只管这个会话）；
// 用户明确说了「以后都按这个」才写进个人记忆（persistIntent，稳定性 S1）。
import { In } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Actions, Runs } from "../db/entities.ts";
import { normalizeText } from "../../shared/ontology/normalize-text.ts";
import { displayName, translateTerms, type TermLang } from "../../shared/ontology/term-dictionary.ts";
import { measureOf, type OntologyRuntime, type RuntimeMetric } from "./runtime.ts";
import type { ToolContext } from "../engine/tools.ts";
import type { TrustBasis } from "../../shared/ontology/trust.ts";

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
const available = (m: RuntimeMetric) => !(m.def.availability && m.def.availability.live === false);
const variantLabel = (m: RuntimeMetric) => (m.def as { variantLabel?: string }).variantLabel?.trim() || parenLabel(m.def.title) || m.def.title;

/** 族里两个指标是不是在说同一件事 */
function related(a: RuntimeMetric, b: RuntimeMetric): boolean {
  const short = (n: string) => n.split(".").pop() ?? n;
  const refs = (m: RuntimeMetric) => [m.def.counterpart, (m.def as { variantOf?: string }).variantOf].filter((x): x is string => !!x).map(short);
  if (refs(a).includes(short(b.name)) || refs(b).includes(short(a.name))) return true;
  const ba = norm(baseTitle(a.def.title));
  if (ba.length >= 2 && ba === norm(baseTitle(b.def.title)) && norm(a.def.title) !== norm(b.def.title)) return true;
  const sa = new Set((a.def.synonyms ?? []).map(norm).filter((x) => x.length >= 2));
  return (b.def.synonyms ?? []).some((s) => sa.has(norm(s)));
}

/** 运行时里全部口径族（同一套本体里、都能算、至少两个口径） */
export function basisFamilies(rt: OntologyRuntime | null | undefined): BasisFamily[] {
  if (!rt) return [];
  const ms = [...rt.metrics.values()].filter(available);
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
    // 叫法：共同的标题主干，否则共同的同义词里最短的那个
    const bases = new Set(g.map((m) => baseTitle(m.def.title)));
    let term = bases.size === 1 ? [...bases][0] : "";
    if (!term) {
      const common = (g[0].def.synonyms ?? []).filter((s) => g.every((m) => (m.def.synonyms ?? []).some((x) => norm(x) === norm(s))));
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

/** 族的叫法（规范化）：主干标题、共同的同义词 */
export function familyTerms(rt: OntologyRuntime, f: BasisFamily): string[] {
  const ms = f.variants.map((v) => rt.metrics.get(v.name)).filter((m): m is RuntimeMetric => !!m);
  const out = new Set<string>([norm(f.term), ...ms.map((m) => norm(baseTitle(m.def.title)))]);
  const syn = ms.map((m) => new Set((m.def.synonyms ?? []).map(norm)));
  for (const s of syn[0] ?? []) if (syn.every((x) => x.has(s))) out.add(s);
  return [...out].filter((x) => x.length >= 2);
}

/** 「人均兑换积分」也认「平均每人兑换了多少积分」「每人平均…」：人均类叫法拆成「人均」+ 头两个字 + 末两个字（门槛 A04） */
function perCapitaHit(terms: string[], hay: string): boolean {
  if (!/人均|平均每人|每人平均|每人/.test(hay)) return false;
  return terms.some((t) => {
    if (!t.startsWith("人均") || t.length < 6) return false;
    const rest = t.slice(2);
    return hay.includes(rest.slice(0, 2)) && hay.includes(rest.slice(-2));
  });
}

/** 一个口径自己的叫法（规范化）：口径名、全名、标题、只属于它的同义词，加上口径名的英日写法与常见说法 */
function variantForms(rt: OntologyRuntime, f: BasisFamily, v: BasisVariant): string[] {
  const others = f.variants.filter((x) => x.name !== v.name).map((x) => rt.metrics.get(x.name));
  const theirs = new Set(others.flatMap((m) => (m ? [m.def.title, ...(m.def.synonyms ?? [])] : [])).map(norm));
  const m = rt.metrics.get(v.name);
  const own = (m?.def.synonyms ?? []).filter((s) => !theirs.has(norm(s)));
  const extra: string[] = [];
  // 「按平台看」「by platform」「プラットフォーム別」说的是渠道分组，不是口径：只认带口径意思的说法
  if (/平台/.test(v.label)) extra.push("platform roas", "platform-reported", "platform basis", "プラットフォーム基準", "媒体基準", "平台 ROAS");
  if (/归因/.test(v.label)) extra.push("attribut", "アトリビューション", "帰属", "归因 ROAS");
  if (/自有|我方/.test(v.label)) extra.push("ourown", "自社");
  return [v.label, v.title, v.name.split(".").pop() ?? v.name, translateTerms(v.label, "en"), translateTerms(v.label, "ja"), ...own, ...extra].map(norm).filter((x) => x.length >= 2);
}

/** 「两种口径都要」这类说法 */
const BOTH = /(两|二|2|兩)\s*(种|个|套|種|個|つ)|都(给|要|看|算|列)|并排|分别|both|side[- ]by[- ]side|each basis|両方|それぞれ/i;
const BASIS_WORD = /口径|口徑|basis|bases|definition|基準|定義/i;

/** 这段文字指明了哪些口径（全名）；「都要」返回全部；没指明返回空数组 */
export function basisFromText(rt: OntologyRuntime, f: BasisFamily, text: string | undefined): string[] {
  const raw = text ?? "";
  const hay = norm(raw);
  if (!hay) return [];
  const hit = f.variants.filter((v) => variantForms(rt, f, v).some((x) => hay.includes(x))).map((v) => v.name);
  if (hit.length) return hit;
  if (BOTH.test(raw) && BASIS_WORD.test(raw)) return f.variants.map((v) => v.name);
  return [];
}

/** 个人记忆里的口径偏好：同时提到这个族的叫法和某一个口径 */
export function basisFromMemories(rt: OntologyRuntime, f: BasisFamily, memories: string[]): { metric: string; memory: string } | null {
  const terms = familyTerms(rt, f);
  for (const mem of memories) {
    const hay = norm(mem);
    if (!terms.some((t) => hay.includes(t))) continue;
    const hit = f.variants.filter((v) => variantForms(rt, f, v).some((x) => hay.includes(x)));
    if (hit.length === 1) return { metric: hit[0].name, memory: mem };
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
    const about = f.variants.filter((v) => formText.includes(norm(v.name)) || variantForms(rt, f, v).slice(0, 1).some((x) => formText.includes(x)));
    if (about.length < 2) continue;
    if (q.status === "skipped") return { kind: "skipped" };
    const titles = optionTitles(q.form);
    const picked = Object.values(q.values ?? {})
      .flatMap((v) => (Array.isArray(v) ? v : [v]))
      .map((v) => `${String(v)} ${titles.get(String(v)) ?? ""}`)
      .join(" ");
    const hit = f.variants.filter((v) => norm(picked).includes(norm(v.name)) || variantForms(rt, f, v).some((x) => norm(picked).includes(x)));
    if (hit.length === 1) return { kind: "answered", metric: hit[0].name };
    if (hit.length > 1) return { kind: "answered", metric: hit[0].name };
  }
  return null;
}

export type BasisResolution =
  | { kind: "said"; metrics: string[] }
  | { kind: "answered"; metric: string }
  | { kind: "memory"; metric: string; memory: string }
  | { kind: "skipped"; metric: string }
  | { kind: "nobody"; metric: string };

/** 这个族这次能不能直接算：用户这句话 → 本会话的提问卡 → 个人记忆；都没有返回 null（要先问） */
export function resolveBasis(rt: OntologyRuntime, f: BasisFamily, o: { text?: string; questions: AskedQuestion[]; memories: string[]; nobody?: boolean }): BasisResolution | null {
  const said = basisFromText(rt, f, o.text);
  if (said.length) return { kind: "said", metrics: said };
  const q = basisFromQuestions(rt, f, o.questions);
  if (q?.kind === "answered") return q;
  if (q?.kind === "skipped") return { kind: "skipped", metric: f.fallback };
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
    case "said":
      return r.metrics.length > 1
        ? `用户要几个口径并列：用一张卡片（两列或两项，每个数字用 $ref 引用各自口径的 compute_metric 结果），每个数字旁边写它的口径名（${r.metrics.map((n) => label(f, n, lang)).join(" / ")}）。回答文字里只写各口径的值和谁高谁低；不要写分子分母（转化价值、花费）、差额、百分比差距这类拼出来或自己算的数，口径的算法用文字说`
        : `用户指明了口径：回答里写明用的是「${l}」${remembered ? `；用户要以后都这样，已记成偏好（个人记忆「${remembered}」），回答末尾用一句话告诉用户、不对可以在个性化里改` : ""}`;
    case "answered":
      return `用户在提问卡上选了「${l}」：回答里写明用的是这个口径${remembered ? `；已记成用户的偏好（个人记忆「${remembered}」），回答末尾用一句话告诉用户以后默认用它、不对可以在个性化里改` : ""}`;
    case "memory":
      return `按用户个人记忆里的偏好「${r.memory}」用了「${l}」，没有再问：${basisPlacement(`按${l}，你之前说过默认用它`)}`;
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

/** 发起人自己的个人记忆（开关关着就是空的） */
async function ownMemoryTexts(tc: Pick<ToolContext, "ctx">): Promise<string[]> {
  if (!tc.ctx.userId) return [];
  try {
    const { memoryActive, ownMemories } = await import("../memory/store.ts");
    const o = { workspaceId: tc.ctx.workspaceId, userId: tc.ctx.userId };
    if (!(await memoryActive(o)).memory) return [];
    return (await ownMemories(o)).map((m) => m.content);
  } catch {
    return [];
  }
}

export type BasisInputs = { questions: AskedQuestion[]; memories: string[]; nobody: boolean; lang: TermLang };

export async function basisInputs(tc: ToolContext): Promise<BasisInputs> {
  const questions = await sessionQuestions(tc.ctx.workspaceId, tc.sessionId).catch(() => [] as AskedQuestion[]);
  return { questions, memories: await ownMemoryTexts(tc), nobody: tc.askUser !== "on" || !!tc.noOneToAnswer, lang: await basisLang(tc) };
}

/** 用户明确要求以后都这样（「以后都按平台口径」「默认用…」「from now on」「今後は」）：只有这时才把口径写成长期偏好 */
// i18n-ignore：按用户的话认意图（三语）
const PERSIST_INTENT = /(以后|今后|往后|从今往后)[^。？?！!]{0,12}(都|一律|默认|统一|就按|就用)|默认(用|按|都)|都按这个|记住|\b(from now on|going forward|by default|always use|remember)\b|今後|これから(は|も)|デフォルトで|いつも|覚えて/i;
export const persistIntent = (text: string | undefined): boolean => PERSIST_INTENT.test(text ?? "");

/**
 * 用户选了 / 说了口径、并明确要以后都这样：个人记忆开着、还没有同样的偏好时写一条（来源是这个会话）。返回写进去的那句；没写返回 null。
 */
export async function rememberBasis(tc: ToolContext, rt: OntologyRuntime, f: BasisFamily, metric: string, lang: TermLang, memories: string[]): Promise<string | null> {
  if (!tc.ctx.userId || basisFromMemories(rt, f, memories)?.metric === metric) return null;
  try {
    const { memoryActive, writeMemory } = await import("../memory/store.ts");
    const o = { workspaceId: tc.ctx.workspaceId, userId: tc.ctx.userId };
    if (!(await memoryActive(o)).memory) return null;
    const content = basisMemoryText(f, metric, lang);
    const r = await writeMemory(o, { content, category: "preference", sourceSessionId: tc.sessionId, origin: "agent", confidence: 100 }, Date.now());
    return r.ok ? content : null;
  } catch (e) {
    console.warn("[ontology] 口径偏好写进个人记忆失败：" + (e instanceof Error ? e.message : String(e)));
    return null;
  }
}

/** trust：替用户选了口径（按记忆里的偏好、用户跳过、没人能回答、按资产里的标准）——只给界面的「我替你做了这些选择」 */
export type BasisGate = { blocked: { needsBasis: true; term: string; question: { title: string; form: Record<string, unknown> }; note: string } } | { note: string; trust?: TrustBasis };

/** 族里替用户选了 metric 这个口径：选中的与其余能换的口径（口径名） */
function basisTrust(f: BasisFamily, metric: string, why: TrustBasis["why"]): TrustBasis | undefined {
  const chosen = f.variants.find((v) => v.name === metric);
  if (!chosen) return undefined;
  return { why, term: f.term, chosen: { name: chosen.name, label: chosen.label }, alternatives: f.variants.filter((v) => v.name !== metric).map((v) => ({ name: v.name, label: v.label })) };
}

/**
 * compute_metric 的口径闸：这个指标有多个口径、用户没指明时不算，返回现成的提问；能算时返回写进 answerNotes 的一句。
 * 用户在卡片上选了的，记进个人记忆（会话偏好本身就是 actions 表里那张卡，不另存）。
 */
export async function basisGate(tc: ToolContext, rt: OntologyRuntime, metricName: string, inputs?: BasisInputs): Promise<BasisGate> {
  const m = rt.metrics.get(metricName);
  const f = familyOf(rt, metricName);
  const i = inputs ?? (await basisInputs(tc));
  if (!f) return { note: m ? singleBasisNote(m, i.lang) : "" };
  const r = resolveBasis(rt, f, { text: tc.userText, questions: i.questions, memories: i.memories, nobody: i.nobody });
  if (!r) {
    // 问的是资产里写的标准（「按复盘里的及格线」）：资产里一般写明了口径，照资产的口径算，不再问（门槛 B04 / I01）
    const { docIntent } = await import("./scene-ask.ts");
    // i18n-ignore：给模型看的说明
    if (docIntent(tc.userText)) {
      const trust = basisTrust(f, metricName, "doc");
      return { note: `用户问的是资产里写的标准：按资产里写明的口径算（资产没写就按「${f.variants.find((v) => v.name === f.fallback)?.label}」并写明）`, ...(trust ? { trust } : {}) };
    }
    return { blocked: { needsBasis: true, term: f.term, question: basisQuestion([f], i.lang), note: blockedNote(f) } };
  }
  // 卡片上的选择只管这一次（会话里接着问也按它）；用户明确说了「以后都按这个」才写进个人记忆（稳定性 S1：一次性选择被写成长期偏好）
  const chosen = r.kind === "answered" ? r.metric : r.kind === "said" && r.metrics.length === 1 ? r.metrics[0] : null;
  const remembered = chosen === metricName && persistIntent(tc.userText) ? await rememberBasis(tc, rt, f, metricName, i.lang, i.memories) : null;
  const trust = r.kind === "memory" || r.kind === "skipped" || r.kind === "nobody" ? basisTrust(f, metricName, r.kind) : undefined;
  return { note: resolvedNote(f, r, metricName, i.lang, remembered), ...(trust ? { trust } : {}) };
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
    const terms = familyTerms(rt, f);
    if (!terms.some((t) => hay.includes(t)) && !perCapitaHit(terms, hay)) return [];
    const r = resolveBasis(rt, f, { text, ...inputs });
    return r?.kind === "memory" ? [{ family: f, label: f.variants.find((v) => v.name === r.metric)?.label ?? r.metric, memory: r.memory }] : [];
  });
}

/** 这句话提到、但没指明口径的族（用户的话里出现了族的叫法） */
export function unresolvedFamilies(rt: OntologyRuntime, text: string, inputs: Omit<BasisInputs, "lang">, ontologyIds?: Set<string>): BasisFamily[] {
  const hay = norm(text);
  if (!hay) return [];
  return basisFamilies(rt).filter((f) => {
    if (ontologyIds && !ontologyIds.has(f.ontologyId)) return false;
    const terms = familyTerms(rt, f);
    return (terms.some((t) => hay.includes(t)) || perCapitaHit(terms, hay)) && !resolveBasis(rt, f, { text, ...inputs });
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
 */
export function metricsNamedBySynonym(rt: OntologyRuntime, text: string, ontologyIds: Set<string>): { term: string; metric: RuntimeMetric }[] {
  if (!text?.trim()) return [];
  const byTerm = new Map<string, RuntimeMetric[]>();
  for (const m of rt.metrics.values()) {
    if (!ontologyIds.has(m.ontologyId) || !available(m)) continue;
    for (const s of m.def.synonyms ?? []) {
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
 * 找不到转化价值指标，绕去查明细、开沙箱求和。返回这句话里提到的度量（去掉括注的叫法）、它是哪个比率指标的分子还是分母；
 * 叫法本身就是某个指标（标题主干或同义词）的不算。最多 4 个。
 */
export function measuresAsMetricParts(rt: OntologyRuntime, text: string, ontologyIds?: Set<string>): { measure: string; metric: string; metricName: string; part: "numerator" | "denominator" }[] {
  if (!text?.trim()) return [];
  // 叫法本身就是这几套里的某个指标：照常按指标算（只看给定的几套：公共本体另有同名指标时，场景里的问法仍按场景的分子 / 分母）
  const metricWords = new Set([...rt.metrics.values()].filter((m) => !ontologyIds || ontologyIds.has(m.ontologyId)).flatMap((m) => [baseTitle(m.def.title), m.def.title, ...(m.def.synonyms ?? [])].map(norm)));
  const out: { measure: string; metric: string; metricName: string; part: "numerator" | "denominator" }[] = [];
  for (const m of rt.metrics.values()) {
    if (!available(m) || (ontologyIds && !ontologyIds.has(m.ontologyId))) continue;
    const def = m.def as { type?: string; numerator?: string; denominator?: string };
    if (def.type !== "ratio") continue;
    for (const part of ["numerator", "denominator"] as const) {
      const name = def[part];
      const ms = name ? measureOf(rt, m, name) : null;
      const title = String((ms as { title?: string } | null)?.title ?? "");
      const short = baseTitle(title);
      if (!short || metricWords.has(norm(short)) || !termIn(short, text) || out.some((x) => x.measure === title)) continue;
      out.push({ measure: title, metric: m.def.title, metricName: m.name, part });
    }
  }
  return out.slice(0, 4);
}

/** 给模型的提示：分子 / 分母用 compute_metric 算比率指标，取结果里的 numerator / denominator */
export function metricPartsHint(parts: { measure: string; metric: string; metricName: string; part: "numerator" | "denominator" }[]): string {
  // i18n-ignore：给模型看的提示
  return parts
    .map((p) => `「${p.measure}」不是单独的指标，是「${p.metric}」（${p.metricName}）的${p.part === "numerator" ? "分子" : "分母"}：用 compute_metric 算「${p.metric}」，结果里的 ${p.part}（total.${p.part}、rows[].${p.part}）就是它，直接用这个数回答；不要去查明细自己加总。`)
    .join("\n");
}
