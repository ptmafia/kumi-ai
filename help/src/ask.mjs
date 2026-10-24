// 「问 Kumi」与站内搜索没有结果时的兜底。页头 / 文末 / 搜索框的脚本和 scripts/search-test.mjs 共用（纯函数，浏览器与 Node 都能跑）。

/** 产品首页带着问题打开：#/?ask=<问题>，产品把问题预填进输入框、不自动发送（产品侧限长 500 字、去掉控制字符） */
export function askHref(appUrl, question) {
  const q = (question ?? "").trim();
  const base = `${appUrl.replace(/\/+$/, "")}/#/`;
  return q ? `${base}?ask=${encodeURIComponent(q)}` : base;
}

// 搜索兜底只在帮助站前端用：原词没有结果时，去掉问法里常见的虚词再搜一次（不涉及产品里的理解）。
// 中文没有空格，只去多字的问法词和句末语气词；日文的单字助词只在两个实词之间去（「招待リンクの期限」→「招待リンク 期限」）。
const ZH = ["是什么意思", "什么意思", "是什么", "是啥", "怎么样", "怎么办", "怎么", "怎样", "如何", "为什么", "为啥", "什么", "在哪里", "在哪儿", "在哪", "哪里", "哪儿", "有什么", "的区别", "区别", "不同", "请问", "我想", "我要", "帮我", "给我", "一下", "能不能", "可不可以", "可以吗", "是不是"];
/** 两个词之间的「和 / 与 / 跟 / 及 / 把」（两边各至少两个汉字，避免拆开「总和」这类词） */
const ZH_JOIN = /(?<=\p{Script=Han}{2})[和与跟及把](?=\p{Script=Han}{2})/gu;
const ZH_TAIL = /[的了吗呢吧啊呀？?。！!]+$/u;
const JA = ["どうやって", "どうすれば", "どうしたら", "ですか", "ますか", "でしょうか", "について", "とは", "どこ", "どう", "なぜ", "何", "方法", "やり方", "したい", "教えて", "ください"];
const JA_PARTICLE = /(?<=[\p{Script=Han}\p{Script=Katakana}A-Za-z0-9ー])[のはがをにでへともや](?=[\p{Script=Han}\p{Script=Katakana}A-Za-z0-9ー]|\s|$)/gu;
const WORDS = [...ZH, ...JA].sort((a, b) => b.length - a.length);
const EN = ["how", "to", "do", "does", "did", "can", "could", "i", "my", "we", "what", "whats", "is", "are", "the", "a", "an", "of", "for", "in", "on", "where", "why", "when", "which", "with", "and", "vs", "versus", "difference", "between", "please", "kumi"];
const EN_RE = new RegExp(`\\b(${EN.join("|")})\\b`, "giu");

/** 去掉常见虚词后的搜索词；去完是空的（整句都是虚词）时返回空串 */
export function stripFillers(query) {
  let s = ` ${(query ?? "").normalize("NFKC")} `;
  for (const w of WORDS) s = s.split(w).join(" ");
  s = s.replace(ZH_JOIN, " ").replace(JA_PARTICLE, " ");
  s = s.replace(EN_RE, " ");
  s = s
    .split(/\s+/)
    .map((w) => w.replace(ZH_TAIL, "").replace(/^的+/u, "").replace(/^[、，,.。:：「」"']+|[、，,.。:：「」"']+$/gu, ""))
    .filter(Boolean)
    .join(" ");
  return s.trim();
}
