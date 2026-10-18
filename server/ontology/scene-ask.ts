// 多个场景都相关时先问用户（发布门槛 J01 / J04；设计 §1.5 J 类）。场景闸看结构，不看用户原话（语言无关设计 WP9，审计 #19 #77 #78 #79）。
//
// Kumi 的目录模式（server/ontology/kumi-scope.ts）按触发词算出「这句话可能相关的场景」，意图判断（server/ontology/ontology-pick.ts）按整句话改它。
// 两处落实：
//   - 一条消息开始时的隐藏提示（server/engine/intent-hints.ts）：意图判断按整句话判定「几个都可能」时带现成的提问表单（sceneQuestionField），
//     要先问；意图判断拿不准 / 没有意图判断时，把候选和现成的表单交给模型判断（submitSceneAsk 为 null）——不按原话猜「问的是当下」「是写操作」「问的是资产」。
//   - compute_metric / query_objects 的服务端闸（sceneGate）：要在几个都可能的场景之一上取数、用户还没选时不取数，返回同一张表单。
//     看的是这次调用的结构：期间是相对今天的预设（today、last_week、last_N_days……）就是「当下」，不拦；
//     声明了按某份资产里写的标准算（basisAsset，本轮确实读过）不拦；改在投广告是本体动作（effect=write），动作上没有场景闸。
import { normalizeText } from "../../shared/ontology/normalize-text.ts";
import { isPeriodName } from "../../shared/ontology/time.ts";
import { displayName, translateTerms, withZhTerms, type TermLang } from "../../shared/ontology/term-dictionary.ts";
import type { AskedQuestion } from "./basis.ts";
import type { RankedEntry } from "./kumi-scope.ts";
import type { ToolContext } from "../engine/tools.ts";

export const SCENE_ALL = "all";
const ALL_TITLE: Record<TermLang, string> = { zh: "都看（对比）", en: "Both (compare them)", ja: "両方（比較する）" };
/** 场景题里「用公共本体的实时数据」那一项（稳定性 S1：「上周 ROAS」被当成大促复盘去问，卡上没有实时数据可选） */
export const SCENE_CORE = "core";
const CORE_TITLE: Record<TermLang, string> = { zh: "最近的实时数据（公共本体）", en: "Latest live data (shared ontology)", ja: "最新のリアルタイムデータ（共通オントロジー）" };
const CORE_DESC: Record<TermLang, string> = { zh: "正在投放的广告与店铺数据，按你问的时间段算", en: "Current ads and store data, for the period you asked about", ja: "配信中の広告とストアのデータを、指定の期間で集計" };
const FIELD_TITLE: Record<TermLang, string> = { zh: "用哪个场景的数据？", en: "Which scenario should I use?", ja: "どのシナリオのデータを使いますか？" };

/**
 * 场景的单选字段：值是场景标识，显示名按语言（翻不了保留原名），说明是场景说明的第一句。
 * 有公共本体时第一项是「最近的实时数据（公共本体）」（值 core）。不标推荐：出这张卡时系统不知道用户问的是哪段时间（不按原话猜）。
 */
export function sceneQuestionField(relevant: RankedEntry[], lang: TermLang, o: { core?: boolean } = {}): Record<string, unknown> {
  return {
    type: "string",
    title: FIELD_TITLE[lang],
    "x-kumi-widget": "choice",
    oneOf: [
      ...(o.core ? [{ const: SCENE_CORE, title: CORE_TITLE[lang], description: CORE_DESC[lang] }] : []),
      ...relevant.slice(0, 4).map((e) => {
        const name = displayName(e.title, lang);
        // 译名里没有原名时注上原名（「Double 11 (Singles' Day) campaigns · 双 11 投放」），用户对得上本体里的名字
        const title = lang === "zh" || name.includes(e.title) ? name : `${name} · ${e.title}`;
        const d = e.description ? (lang === "zh" ? e.description : translateTerms(e.description, lang)) : "";
        return { const: e.slug, title, ...(d ? { description: d.slice(0, 80) } : {}) };
      }),
      { const: SCENE_ALL, title: ALL_TITLE[lang] },
    ],
  };
}

/** 本会话的提问卡里有没有问过这几个场景（选项里出现了至少两个场景的标识或名称）：选了 / 跳过都算问过 */
export function sceneAsked(relevant: RankedEntry[], questions: AskedQuestion[]): boolean {
  return questions.some((q) => {
    const text = normalizeText(JSON.stringify(q.form ?? {}));
    return relevant.filter((e) => text.includes(normalizeText(e.slug)) || text.includes(normalizeText(e.title))).length >= 2;
  });
}

/** 取数的期间是相对今天的预设（today、yesterday、this / last_week、this / last_month、last_N_days）：说的是当下或最近一段，用公共本体的实时数据（审计 #19） */
export const relativePeriod = (period: unknown): boolean => isPeriodName(period);

/** 场景是某次促销活动的复盘（kind: "promo"；字段由本体补齐前先认模板里的标记：行业模板「大促复盘」的标识 promo） */
export const isPromoScene = (e: Pick<RankedEntry, "slug"> & { kind?: string }): boolean => e.kind === "promo" || e.slug === "promo";

type SceneLike = Pick<RankedEntry, "id" | "title" | "slug" | "triggers"> & Partial<Pick<RankedEntry, "layer" | "description" | "terms">>;

/** 这个场景以外的场景（名称、说明、触发词、叫法）里也出现了这个词：它不是这个场景独有的叫法（「大促」在两个大促的说明里都有） */
function sharedWord(word: string, e: SceneLike, all: readonly SceneLike[]): boolean {
  const w = normalizeText(word);
  return all.some((o) => o.id !== e.id && o.layer !== "core" && normalizeText([o.title, o.slug, o.description ?? "", ...(o.triggers ?? []), ...(o.terms ?? []).map(([t]) => t)].join(" ")).includes(w));
}

/**
 * 用户在话里点名了这个场景（快路：命中即确定，没命中只是多问一次意图判断）：名称、标识，或这个场景独有的触发词出现在话里
 * （英日说法先换成中文叫法）。触发词在别的场景里也出现（「大促」）就不算点名——按目录的内容认，不按词表认（审计 #79）。
 */
export function sceneNamed(e: SceneLike, userText: string | undefined, all: readonly SceneLike[]): boolean {
  const said = normalizeText(withZhTerms(userText));
  if (!said) return false;
  if (said.includes(normalizeText(e.title)) || said.includes(normalizeText(e.slug))) return true;
  return (e.triggers ?? []).some((t) => t.length >= 2 && said.includes(normalizeText(t)) && !sharedWord(t, e, all));
}

/**
 * 可能相关的场景：
 *   - 意图判断按整句话判定了（server/ontology/ontology-pick.ts）：照它。判定「几个都可能」、其中有促销复盘时，其余促销复盘也算上（泛指「大促」时候选扩大）；
 *   - 意图判断拿不准、交给了模型：空（不出服务端场景闸）；
 *   - 只有关键词：命中的场景都只靠「别的场景里也有」的叫法命中（「大促」「ROAS」）时，同样写着这些叫法的场景也算上（门槛 J01）；有独有叫法命中就只认命中的。
 */
export function candidateScenes(tc: Pick<ToolContext, "ontologyCatalog"> & { userText?: string }): RankedEntry[] {
  const cat = tc.ontologyCatalog;
  if (!cat) return [];
  const relevant = cat.relevant ?? [];
  const scen = (cat.entries ?? []).filter((e) => e.layer === "scenario");
  if (cat.pick?.applied) {
    if (relevant.length < 2 || !relevant.some(isPromoScene)) return relevant;
    const out = [...relevant];
    for (const e of scen) if (isPromoScene(e) && !out.some((x) => x.id === e.id)) out.push(e);
    return out;
  }
  if (cat.pick?.handoff) return relevant;
  if (!relevant.length) return relevant;
  const said = normalizeText(withZhTerms(tc.userText));
  const hit = (e: RankedEntry) => [...(e.triggers ?? []), ...(e.terms ?? []).map(([w]) => w)].filter((w) => normalizeText(w).length >= 2 && said.includes(normalizeText(w)));
  if (relevant.some((e) => sceneNamed(e, tc.userText, scen) || hit(e).some((w) => !sharedWord(w, e, scen)))) return relevant;
  const words = [...new Set(relevant.flatMap(hit))].map(normalizeText);
  const out = [...relevant];
  for (const e of scen)
    if (!out.some((x) => x.id === e.id) && words.some((w) => normalizeText([e.title, e.description, ...(e.triggers ?? []), ...(e.terms ?? []).map(([t]) => t)].join(" ")).includes(w))) out.push(e);
  return out;
}

/** 这次取数调用的结构（期间、是否按资产里写的标准算） */
export type SceneCall = { period?: unknown; asset?: boolean };

/**
 * 要不要先问场景：可能相关的场景多于一个、这次对话还没用过其中哪一个、本会话没问过、有人能回答；
 * 给了这次调用的结构时，期间是相对今天的预设（当下）或按读过的资产里的标准算，都不问。
 */
export function needsSceneAsk(tc: Pick<ToolContext, "ontologyCatalog" | "ontologyInUse" | "askUser" | "noOneToAnswer"> & { userText?: string }, questions: AskedQuestion[], call: SceneCall = {}): RankedEntry[] | null {
  const relevant = candidateScenes(tc);
  if (relevant.length < 2 || tc.askUser !== "on" || tc.noOneToAnswer) return null;
  if (relativePeriod(call.period) || call.asset) return null;
  // 用户把这几个都点了名（「双 11 和 618 比一比」）：不用问
  const scen = (tc.ontologyCatalog?.entries ?? []).filter((e) => e.layer === "scenario");
  if (relevant.every((e) => sceneNamed(e, tc.userText, scen))) return null;
  if (relevant.some((e) => tc.ontologyInUse?.has(e.id))) return null;
  if (sceneAsked(relevant, questions)) return null;
  return relevant;
}

/**
 * 一条消息开始时要不要让模型先问场景：只在意图判断按整句话判定「几个都可能」时（Jev 读的是整句话，任何语言）。
 * 只有关键词、或意图判断拿不准时不预判（问的是不是当下、是不是写操作、是不是资产里的标准，交给模型）：返回 null，由隐藏提示把候选交给模型。
 */
export function submitSceneAsk(tc: Parameters<typeof needsSceneAsk>[0], questions: AskedQuestion[]): RankedEntry[] | null {
  return tc.ontologyCatalog?.pick?.applied ? needsSceneAsk(tc, questions) : null;
}

/**
 * 口径题看哪几套本体：已经定下的场景（这次对话在用的、只剩一个的、意图判断给出的几个）加公共本体；
 * 场景还没定（交给模型判断、或都不相关）时只看公共本体——没选场景就问场景里的口径，会把模型带到那个场景（多语言基线 ML-rank：
 * 「上周最差的 3 个」的口径卡写着「ROAS（双 11 投放）」，模型就去双 11 里取上周的数）。不是目录模式时 undefined（看全部）。
 */
export function basisScopeIds(tc: Pick<ToolContext, "ontologyCatalog" | "ontologyInUse" | "ontology"> & { userText?: string }): Set<string> | undefined {
  const cat = tc.ontologyCatalog;
  if (!cat) return undefined;
  const coreId = tc.ontology?.core?.id;
  const inUse = cat.entries.filter((e) => e.layer === "scenario" && tc.ontologyInUse?.has(e.id));
  const cands = candidateScenes(tc);
  const decided = inUse.length ? inUse : cands.length === 1 || cat.pick?.applied ? cands : [];
  if (decided.length) return new Set([...decided.map((e) => e.id), ...(coreId ? [coreId] : [])]);
  return coreId ? new Set([coreId]) : undefined;
}

/** 给模型的说明（中文；表单按界面语言） */
export const sceneNote = (relevant: RankedEntry[], core = false): string =>
  // i18n-ignore：给模型看的提示
  `这一条可能和多个场景本体有关：${relevant
    .slice(0, 4)
    .map((e) => `场景·${e.title}（${e.slug}）`)
    .join("、")}。用户没说用哪个：先用 ask_user 让用户选（title 与 form 原样用，选项已按用户的界面语言写好），选了再取数；选「都看」就各算一遍并排列出${core ? "；选「最近的实时数据」（值 core）就用公共本体（core）取数，按用户问的时间段算" : ""}。不要自己挑一个，也不要几个场景都算完再问。${core ? "用户问的是相对今天的一段时间（任何语言的今天、上周、最近 N 天这类说法）或要改在投广告时不用问，直接用公共本体。" : ""}`;

/** 场景题要不要带「最近的实时数据（公共本体）」：有公共本体就带 */
export function coreOption(tc: Pick<ToolContext, "ontology">): { core: boolean } {
  return { core: !!tc.ontology?.core };
}

/**
 * compute_metric / query_objects 的场景闸：要在几个都可能的场景之一上取数、却还没问过时，返回现成的提问（不取数）；不用问时 null。
 * call：这次调用的期间（相对今天的预设不拦）、是否声明了按读过的资产里的标准算。
 */
export function sceneGate(tc: ToolContext, entryId: string, questions: AskedQuestion[], lang: TermLang, call: SceneCall = {}): { needsScene: true; question: { title: string; form: Record<string, unknown> }; note: string } | null {
  const relevant = needsSceneAsk(tc, questions, call);
  if (!relevant || !relevant.some((e) => e.id === entryId)) return null;
  const co = coreOption(tc);
  return { needsScene: true, question: { title: FIELD_TITLE[lang], form: { type: "object", properties: { scene: sceneQuestionField(relevant, lang, co) }, required: ["scene"] } }, note: sceneNote(relevant, co.core) };
}
