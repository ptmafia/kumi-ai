// 多个场景都相关时先问用户（发布门槛 J01 / J04；设计 §1.5 J 类）。
//
// Kumi 的目录模式（server/ontology/kumi-scope.ts）按触发词算出「这句话可能相关的场景」。多于一个、用户没点名（名称没直接说中）、
// 这次对话还没用过其中哪一个、本会话也没在提问卡上选过时：先用 ask_user 让用户选——单选，选项是场景名（按用户的语言，
// 保留原名）加一句说明，另有「都看（对比）」。两处落实：一条消息开始时的隐藏提示带上现成的表单（sceneQuestionField）；
// compute_metric / query_objects 的服务端闸（sceneGate）：没选就不在这几个场景上取数，返回同一张表单。
import { normalizeText } from "../../shared/ontology/normalize-text.ts";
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
 * 有公共本体时第一项是「最近的实时数据（公共本体）」（值 core）；o.recommendCore 时标成推荐（问的不是某次大促时）。
 */
export function sceneQuestionField(relevant: RankedEntry[], lang: TermLang, o: { core?: boolean; recommendCore?: boolean } = {}): Record<string, unknown> {
  return {
    type: "string",
    title: FIELD_TITLE[lang],
    "x-kumi-widget": "choice",
    oneOf: [
      ...(o.core ? [{ const: SCENE_CORE, title: CORE_TITLE[lang], description: CORE_DESC[lang], ...(o.recommendCore ? { "x-kumi-recommended": true } : {}) }] : []),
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

/** 改当前在投广告的说法（暂停、恢复、改预算）：操作的是公共本体里的实时对象，不是某次大促的复盘场景（门槛 E01 / E07） */
// i18n-ignore：按用户的话认意图（三语）
const WRITE_INTENT = /暂停|停掉|停了|停一下|先停|关掉|恢复投放|开启投放|改预算|调预算|加预算|降预算|\b(pause|resume|turn off|switch off)\b|\b(raise|lower|change|increase|decrease)\b[^.?!]{0,20}\bbudgets?\b|一時停止|停止して|再開して|予算を(変更|上げ|下げ)/i;
export const writeIntent = (text: string | undefined): boolean => WRITE_INTENT.test(text ?? "");
/** 问的是当下（今天、昨天、本周、最近、现在）：场景本体是某次大促的复盘，当下的数在公共本体的实时数据里，不用问场景（门槛 B07） */
// i18n-ignore：按用户的话认意图（三语）
const NOW_INTENT = /今天|今日|昨天|本周|这周|这个月|本月|最近|当前|现在|实时|到现在|\b(today|yesterday|this week|this month|right now|so far today|recent|lately|currently)\b|本日|昨日|今週|今月|現在|リアルタイム/i;
/**
 * 相对于今天往回数的时段（上周、上个月、前天、近 7 天）：同样是实时数据里的一段，不是某次大促的复盘（稳定性 S1）。
 * 「去年」不算（「去年双 11」说的就是那次大促）；话里泛指大促 / 活动（「上个月的大促」）时也不算，照旧问场景。
 */
// i18n-ignore：同上
const RECENT_PAST = /上周|上星期|上个?礼拜|上个?月|上月|前天|前两天|前几天|(近|过去|最近)\s*(\d+|[一二两三四五六七八九十]+)\s*(天|日|周|个?星期|个?月)|\b(last|past|previous)\s+(week|month|\d+\s+(days|weeks|months)|few days|seven days|thirty days)\b|\bday before yesterday\b|先週|先月|一昨日|おととい|(過去|直近)\s*\d+\s*(日|週間|か月|ヶ月)/i;
export const nowIntent = (text: string | undefined): boolean => NOW_INTENT.test(text ?? "") || (RECENT_PAST.test(text ?? "") && !GENERIC_PROMO.test(text ?? ""));

/** 问的是资产里写的东西（「复盘里定的及格线」）：先读资产，不问场景和口径（门槛 I01 / B04） */
// i18n-ignore：按用户的话认意图（三语）
const DOC_INTENT = /(复盘|报告|周报|月报|指南|手册|文档|方案|纪要|表格|页面)(里|中|上|内)\s*(说|写|定|提|讲|列|的)|\b(in|from) the (recap|report|guide|doc|brief|playbook)\b|(レポート|ガイド|資料|振り返り)(に|で)(書|あ|決)/i;
export const docIntent = (text: string | undefined): boolean => DOC_INTENT.test(text ?? "");

/** 泛指大促 / 活动、又没点名哪一次的说法：「大促」「哪次活动」「哪个大促」「our promotions」「セール」 */
// i18n-ignore：同上
const GENERIC_PROMO = /大促|哪(次|个|场)(活动|大促|促销)|促销活动|\b(promotions?|big sales?|the sales?)\b|セール/i;

/** 用户在话里点名了这个场景：名称、标识或一个不是泛指词的触发词（「618」算、「大促」不算）出现在话里（英日说法先换成中文叫法） */
export function sceneNamed(e: Pick<RankedEntry, "title" | "slug" | "triggers">, userText: string | undefined): boolean {
  const said = normalizeText(withZhTerms(userText));
  return said.includes(normalizeText(e.title)) || said.includes(normalizeText(e.slug)) || (e.triggers ?? []).some((t) => !GENERIC_PROMO.test(t) && t.length >= 2 && said.includes(normalizeText(t)));
}

/**
 * 可能相关的场景：目录按触发词算出的那一档；只命中一个、而用户说的是泛指的「大促」「哪次活动」时，
 * 把说明或名称里同样带着这个泛指词的场景也算上（「618 投放」的说明是「618 大促的广告投放复盘」，用户问「大促」时同样相关，门槛 J01）。
 */
export function candidateScenes(tc: Pick<ToolContext, "ontologyCatalog"> & { userText?: string }): RankedEntry[] {
  const cat = tc.ontologyCatalog;
  if (!cat) return [];
  const relevant = cat.relevant ?? [];
  // 意图判断已经按整句话选出了场景（server/ontology/ontology-pick.ts）：照它，不再按泛指词补；它判「都不相关」时照旧补（泛指「大促」仍先问）
  if (cat.pick?.applied && relevant.length) return relevant;
  // 交给模型判断时（意图判断拿不准）：不再按泛指词补场景、不出服务端场景闸
  if (cat.pick?.handoff) return relevant;
  // 用户点名了某个场景（名称或标识出现在话里）才只认它；「大促」这类泛指词凑够的分不算点名（门槛 J01）
  if (relevant.some((e) => sceneNamed(e, tc.userText)) || !GENERIC_PROMO.test(tc.userText ?? "")) return relevant;
  const scen = cat.entries.filter((e) => e.layer === "scenario");
  const promo = scen.filter((e) => /大促|促销|sale|promotion|セール/i.test(`${e.title} ${e.description ?? ""} ${e.triggers.join(" ")}`));
  const out = [...relevant];
  for (const e of promo) if (!out.some((x) => x.id === e.id)) out.push(e);
  return out;
}

/** 要不要先问场景：相关的多于一个、这次对话还没用过其中哪一个、本会话没问过、有人能回答、不是改在投广告的写操作 */
export function needsSceneAsk(tc: Pick<ToolContext, "ontologyCatalog" | "ontologyInUse" | "askUser" | "noOneToAnswer"> & { userText?: string }, questions: AskedQuestion[]): RankedEntry[] | null {
  const relevant = candidateScenes(tc);
  if (relevant.length < 2 || tc.askUser !== "on" || tc.noOneToAnswer || writeIntent(tc.userText) || nowIntent(tc.userText) || docIntent(tc.userText)) return null;
  if (relevant.some((e) => tc.ontologyInUse?.has(e.id))) return null;
  if (sceneAsked(relevant, questions)) return null;
  return relevant;
}

/** 给模型的说明（中文；表单按用户的语言） */
export const sceneNote = (relevant: RankedEntry[], core = false): string =>
  `这一条可能和多个场景本体有关：${relevant
    .slice(0, 4)
    .map((e) => `场景·${e.title}（${e.slug}）`)
    .join("、")}。用户没说用哪个：先用 ask_user 让用户选（title 与 form 原样用，选项已按用户的语言写好），选了再取数；选「都看」就各算一遍并排列出${core ? "；选「最近的实时数据」（值 core）就用公共本体（core）取数，按用户问的时间段算" : ""}。不要自己挑一个，也不要几个场景都算完再问。`;

/** 场景题要不要带「最近的实时数据（公共本体）」、要不要推荐它：有公共本体就带；问的不是泛指的大促 / 活动时推荐 */
export function coreOption(tc: Pick<ToolContext, "ontology"> & { userText?: string }): { core: boolean; recommendCore: boolean } {
  const core = !!tc.ontology?.core;
  return { core, recommendCore: core && !GENERIC_PROMO.test(tc.userText ?? "") };
}

/**
 * compute_metric / query_objects 的场景闸：要在相关的场景上取数、却还没问过时，返回现成的提问（不取数）；不用问时 null。
 * 用户在这句话里点名了某个场景（名称直接说中）时目录只认那一个，不会走到这里。
 */
export function sceneGate(tc: ToolContext, entryId: string, questions: AskedQuestion[], lang: TermLang): { needsScene: true; question: { title: string; form: Record<string, unknown> }; note: string } | null {
  const relevant = needsSceneAsk(tc, questions);
  if (!relevant || !relevant.some((e) => e.id === entryId)) return null;
  const co = coreOption(tc);
  return { needsScene: true, question: { title: FIELD_TITLE[lang], form: { type: "object", properties: { scene: sceneQuestionField(relevant, lang, co) }, required: ["scene"] } }, note: sceneNote(relevant, co.core) };
}
