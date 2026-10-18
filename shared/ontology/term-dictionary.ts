/**
 * 本体常用叫法的三语词典（发布门槛 K 类：日文 / 英文回答里不夹中文口径名）。
 * 本体自己的名字优先用本体保存后生成的多语言叫法（TermDict，任何语言；server/ontology/name-labels.ts 的 termDict，审计 #150），
 * 这张中英日小词表只在叫法还没生成、或名字不是本体里的时候补位。
 *
 * 本体里的类型、指标、口径名多数只有中文（团队自己起的名字）。给英文 / 日文用户看的地方（提问卡选项、compute_metric 结果里的
 * 显示名、出处标签）按这张表换成对应语言；表里没有的词原样保留——调用方再在旁边注上原名（「会员积分（会员积分）」不重复写）。
 * 只做整词替换，长词优先（「ROAS（平台口径）」先于「平台口径」），不猜意思。
 */
export type TermLang = "zh" | "en" | "ja";

/** [中文, 英文, 日文]：营销与本体常用词；口径名的英日写法与门槛题的期望一致（Platform / Attributed、プラットフォーム / アトリビューション） */
const TERMS: [string, string, string][] = [
  ["平台口径", "platform-reported basis", "プラットフォーム基準（媒体の自己申告）"],
  ["归因口径", "attributed basis (last click)", "アトリビューション基準（帰属）"],
  ["自有口径", "our own basis", "自社基準"],
  ["店铺口径", "store basis", "ストア基準"],
  ["有订单的会员人数", "members with orders", "注文のある会員数"],
  ["有兑换的会员人数", "members who redeemed", "ポイント交換した会員数"],
  ["全部会员人数", "all members", "全会員数"],
  ["人均订单金额", "average order amount per member", "一人あたり注文金額"],
  ["人均兑换积分", "average points redeemed per member", "一人あたり交換ポイント"],
  ["转化价值", "conversion value", "コンバージョン値"],
  ["广告花费", "ad spend", "広告費"],
  ["花费", "spend", "広告費"],
  ["消耗", "spend", "消化額"],
  ["净销售额", "net sales", "純売上"],
  ["订单金额", "order amount", "注文金額"],
  ["订单数", "orders", "注文数"],
  ["兑换积分", "points redeemed", "交換ポイント"],
  ["获得积分", "points earned", "獲得ポイント"],
  ["会员人数", "members", "会員数"],
  ["会员等级", "member tier", "会員ランク"],
  ["广告活动", "campaign", "キャンペーン"],
  ["营销活动", "marketing initiative", "マーケティング施策"],
  ["高潜活动", "high-potential campaigns", "高ポテンシャルキャンペーン"],
  ["渠道", "channel", "チャネル"],
  ["平台", "platform", "プラットフォーム"],
  ["日期", "date", "日付"],
  ["双 11 投放", "Double 11 (Singles' Day) campaigns", "双11（独身の日）キャンペーン"],
  ["618 投放", "618 sale campaigns", "618 セールキャンペーン"],
  ["会员积分", "member points", "会員ポイント"],
  ["公共本体", "shared ontology", "共通オントロジー"],
  ["场景本体", "scenario ontology", "シナリオオントロジー"],
  ["场景", "scenario", "シナリオ"],
  ["团队维护", "team-maintained", "チーム管理"],
  ["实时查询", "live query", "リアルタイム取得"],
  ["实时", "live", "リアルタイム"],
  ["会员", "member", "会員"],
  ["普通", "regular", "一般"],
  ["银卡", "silver", "シルバー"],
  ["金卡", "gold", "ゴールド"],
];

const SORTED = [...TERMS].sort((a, b) => b[0].length - a[0].length);

/** 给模型的对照里，本体自己的叫法最多补几条 */
export const GLOSSARY_OWN_MAX = 12;
/** 本体里的名字 → 某种语言的叫法（本体保存后由模型生成）；lang 可以是任何语言 */
export type TermDict = { lang: string; pairs: [string, string][] };
const dictPairs = (dict: TermDict | undefined, lang: string): [string, string][] =>
  dict && dict.lang === lang ? [...dict.pairs].filter(([a, b]) => a && b && a !== b).sort((a, b) => b[0].length - a[0].length) : [];
const staticLang = (lang: string): lang is TermLang => lang === "zh" || lang === "en" || lang === "ja";
const HAN = /[㐀-鿿]/;

/** 一个中文叫法的译名（先看本体的叫法，再看词表）；都没有返回 null */
export function termIn(zh: string, lang: TermLang | string, dict?: TermDict): string | null {
  const own = dictPairs(dict, lang).find(([a]) => a === zh.trim());
  if (own) return own[1];
  if (lang === "zh") return zh;
  if (!staticLang(lang)) return null;
  const hit = TERMS.find((t) => t[0] === zh.trim());
  return hit ? (lang === "en" ? hit[1] : hit[2]) : null;
}

/**
 * 把一段文字里认得的中文叫法换成 lang（长词优先，整词替换）。英文把全角括号、间隔号换成半角。
 * zh 原样返回。
 */
export function translateTerms(text: string, lang: TermLang | string, dict?: TermDict): string {
  if (!text) return text;
  let out = text;
  // 本体自己的名字先换（整名，长的先），再用词表补
  for (const [from, to] of dictPairs(dict, lang)) if (out.includes(from)) out = out.split(from).join(to);
  if (lang === "zh" || !staticLang(lang)) return out;
  for (const [zh, en, ja] of SORTED) if (out.includes(zh)) out = out.split(zh).join(lang === "en" ? en : ja);
  if (lang === "en") out = out.replace(/（/g, " (").replace(/）/g, ")").replace(/：/g, ": ").replace(/，/g, ", ").replace(/ +/g, " ").trim();
  return out;
}

/** 显示名：翻得出来就用译名；还带着中文（词典里没有）时在后面注上原名，让用户对得上本体里的叫法 */
export function displayName(zh: string, lang: TermLang | string, dict?: TermDict): string {
  if (lang === "zh" && !dictPairs(dict, lang).length) return zh;
  const t = translateTerms(zh, lang, dict);
  if (t === zh) return zh;
  // 英文里还剩中文：词典没认全，注上原名；日文本来就有汉字，换过就算翻了
  return lang === "en" && HAN.test(t) ? `${t} (${zh})` : t;
}

/** 文字里还有没有中文（日文的汉字也算，只给英文判断用） */
export const hasHan = (s: string): boolean => HAN.test(s);

/** 一段文字里出现的、词典认得的中文叫法 → 译名（给模型的对照表；长词优先、去重） */
export function glossaryFor(texts: string[], lang: TermLang | string, dict?: TermDict): [string, string][] {
  if (lang === "zh") return [];
  const hay = texts.join("\n");
  const out: [string, string][] = [];
  // 词表先（营销常用词与场景名，调用方按条数截断时留着它们），再补本体自己的叫法里词表没有的
  if (staticLang(lang)) for (const [zh, en, ja] of SORTED) if (hay.includes(zh) && !out.some(([z]) => z.includes(zh))) out.push([zh, lang === "en" ? en : ja]);
  // 本体的叫法最多补 GLOSSARY_OWN_MAX 条（长名字优先；对照只是参考，太长反而把重点淹掉）
  let own = 0;
  for (const [from, to] of dictPairs(dict, lang)) {
    if (own >= GLOSSARY_OWN_MAX) break;
    if (hay.includes(from) && !out.some(([z]) => z.includes(from) || from.includes(z))) {
      out.push([from, to]);
      own++;
    }
  }
  return out;
}

/**
 * 给模型的说明：本体里的名字是中文，回答不是中文时不要在给用户看的文字里引用中文原名（门槛 K05）。语言无关（fix/reply-language）：
 * 不判断用户用的是什么语言，写成「回答不是中文时……」，由模型按自己回答的语言照办；pairs 是界面语言（英文 / 日文）的参考译名。
 */
// i18n-ignore：给模型看的说明
export function foreignReplyNamesNote(pairs: [string, string][], refLang: TermLang): string {
  const base = "Names in this workspace's ontology (metrics, bases, types, properties, scenarios) are written in Chinese. When your reply is not in Chinese, do not quote these Chinese names anywhere the user sees them (the answer, the line before a tool call, cards): write them in the language of your reply.";
  if (!pairs.length) return base;
  return `${base} ${refLang === "ja" ? "Japanese" : "English"} names for reference: ${pairs.map(([z, t]) => `${z} → ${t}`).join("; ")}.`;
}

/** 英日说法 → 本体里常见的中文叫法（只用来给目录排序、判断哪个场景相关；门槛 J04 的英日题）。中文的「光棍节」不在这里：中文叫法对不上要先问（门槛 C04） */
const TO_ZH: [RegExp, string][] = [
  [/double ?11|singles'? ?day|独身の日|双11/i, "双 11"],
  [/\b618\b/i, "618"],
  [/mid-?year sale|年中セール|年中の(大型)?セール/i, "年中大促"],
  [/high-?potential|高ポテンシャル/i, "高潜活动"],
  [/\bpoints?\b|ポイント/i, "积分"],
  [/\b(member|tier)s?\b|会員/i, "会员"],
];
/** 一段英日文字里认得的说法换成的中文叫法（追加在后面给目录打分用；中文原样返回） */
export function withZhTerms(text: string | undefined): string {
  const t = text ?? "";
  const extra = TO_ZH.filter(([re]) => re.test(t)).map(([, zh]) => zh);
  return extra.length ? `${t} ${extra.join(" ")}` : t;
}
