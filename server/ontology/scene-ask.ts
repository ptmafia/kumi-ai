// 多个场景都相关时先问用户（发布门槛 J01 / J04；设计 §1.5 J 类）。
//
// Kumi 的目录模式（server/ontology/kumi-scope.ts）按触发词算出「这句话可能相关的场景」。多于一个、用户没点名（名称没直接说中）、
// 这次对话还没用过其中哪一个、本会话也没在提问卡上选过时：先用 ask_user 让用户选——单选，选项是场景名（按用户的语言，
// 保留原名）加一句说明，另有「都看（对比）」。两处落实：一条消息开始时的隐藏提示带上现成的表单（sceneQuestionField）；
// compute_metric / query_objects 的服务端闸（sceneGate）：没选就不在这几个场景上取数，返回同一张表单。
import { normalizeText } from "../../shared/ontology/normalize-text.ts";
import { displayName, translateTerms, type TermLang } from "../../shared/ontology/term-dictionary.ts";
import type { AskedQuestion } from "./basis.ts";
import type { RankedEntry } from "./kumi-scope.ts";
import type { ToolContext } from "../engine/tools.ts";

export const SCENE_ALL = "all";
const ALL_TITLE: Record<TermLang, string> = { zh: "都看（对比）", en: "Both (compare them)", ja: "両方（比較する）" };
const FIELD_TITLE: Record<TermLang, string> = { zh: "用哪个场景的数据？", en: "Which scenario should I use?", ja: "どのシナリオのデータを使いますか？" };

/** 场景的单选字段：值是场景标识，显示名按语言（翻不了保留原名），说明是场景说明的第一句 */
export function sceneQuestionField(relevant: RankedEntry[], lang: TermLang): Record<string, unknown> {
  return {
    type: "string",
    title: FIELD_TITLE[lang],
    "x-kumi-widget": "choice",
    oneOf: [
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
export const nowIntent = (text: string | undefined): boolean => NOW_INTENT.test(text ?? "");

/** 要不要先问场景：相关的多于一个、这次对话还没用过其中哪一个、本会话没问过、有人能回答、不是改在投广告的写操作 */
export function needsSceneAsk(tc: Pick<ToolContext, "ontologyCatalog" | "ontologyInUse" | "askUser" | "noOneToAnswer"> & { userText?: string }, questions: AskedQuestion[]): RankedEntry[] | null {
  const relevant = tc.ontologyCatalog?.relevant ?? [];
  if (relevant.length < 2 || tc.askUser !== "on" || tc.noOneToAnswer || writeIntent(tc.userText) || nowIntent(tc.userText)) return null;
  if (relevant.some((e) => tc.ontologyInUse?.has(e.id))) return null;
  if (sceneAsked(relevant, questions)) return null;
  return relevant;
}

/** 给模型的说明（中文；表单按用户的语言） */
export const sceneNote = (relevant: RankedEntry[]): string =>
  `这一条可能和多个场景本体有关：${relevant
    .slice(0, 4)
    .map((e) => `场景·${e.title}（${e.slug}）`)
    .join("、")}。用户没说用哪个：先用 ask_user 让用户选（title 与 form 原样用，选项已按用户的语言写好），选了再取数；选「都看」就各算一遍并排列出。不要自己挑一个，也不要几个场景都算完再问。`;

/**
 * compute_metric / query_objects 的场景闸：要在相关的场景上取数、却还没问过时，返回现成的提问（不取数）；不用问时 null。
 * 用户在这句话里点名了某个场景（名称直接说中）时目录只认那一个，不会走到这里。
 */
export function sceneGate(tc: ToolContext, entryId: string, questions: AskedQuestion[], lang: TermLang): { needsScene: true; question: { title: string; form: Record<string, unknown> }; note: string } | null {
  const relevant = needsSceneAsk(tc, questions);
  if (!relevant || !relevant.some((e) => e.id === entryId)) return null;
  return { needsScene: true, question: { title: FIELD_TITLE[lang], form: { type: "object", properties: { scene: sceneQuestionField(relevant, lang) }, required: ["scene"] } }, note: sceneNote(relevant) };
}
