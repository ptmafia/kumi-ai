/**
 * 任务标题的兜底（工作卡片，docs/ui-patterns.md「工作卡片」）：模型第一次调用取数类工具却没调 set_task_title 时，
 * 服务端按这次的用户请求规则化地给一个标题（不调模型），免得卡片标题只写「正在处理」。
 * - 在搭建 / 修某个对象（会话的搭建状态里有名字）：修「图谱浏览器」/ 搭建「…」/ 接入「…」；
 * - 搭建已结束、但会话搭过这个对象：抱怨（「不显式了」「还是看不到」）写修「X」，很短的话（「继续」「好」）写接着改「X」，
 *   说清楚了要做什么的照旧用原话（3008 2026-10-14 21:01，Ontology Atlas 会话：标题直接成了用户原话「不显式了」）；
 * - 否则截用户请求的第一句，去掉「请 / 帮我 / 能不能」这类客套，太长截断；很短的抱怨说不出在做什么，不当标题。
 * 只给结构，句式由界面按当前语言写（src/features/conversation/autoTask.ts）。纯函数，测试直接加载。
 */
import { graphemeLength, graphemes, sentences, words } from "./text/segment.ts";
import { scriptOf, type TextScript } from "./text/script.ts";

/** fix：修某个对象 · build：搭建 · connect：接入数据 / 服务 · request：用户请求的那句话本身 */
export type AutoTaskTitle = { kind: "fix" | "build" | "connect" | "continue"; target: string } | { kind: "request"; text: string };

export const TASK_TITLE_EVENT = "task_title";

// i18n-ignore：按用户请求里的词认
const FIX = /修|坏了|空白|白屏|报错|出错|错误|不显示|显示不出|打不开|不能用|用不了|不工作|有问题|不对|异常|失败|bug|\bfix|broken|\berror|not working|blank|crash|直し|直す|修正|壊れ|エラー|表示されない|動かない|おかしい/i;
// i18n-ignore：抱怨 / 还是不行（不一定写出「修」，也不一定写对字：「不显式了」）
const COMPLAINT = /不显式|没显示|没有显示|看不到|看不见|没反应|没出来|没了|不行|没用|不动|还是|又(?:是|没|不|空|白|出)|空的|一片空|什么都没有|nothing|still|again|doesn'?t work|not show|消えた|まだ|また|見えない/i;
// i18n-ignore：接着做
const CONTINUE = /^(?:继续|接着|再改|再来|再试|go on|continue|keep going|続けて|もう一度)/i;
// i18n-ignore：客套话
const LEAD = /^(?:请你?|麻烦你?|劳驾|帮我们?|帮忙|你能不能|能不能|能否|你可以|可以|可不可以|给我|我想要?|我要|我需要|想要|please|pls|can you|could you|would you|will you|help me|i want to|i'd like to|i need to|let's|すみません|ちょっと)[\s,，、:：]*/i;
// i18n-ignore：句尾语气
const TAIL = /(?:好吗|可以吗|行吗|谢谢|吗|呢|吧|啊|呀|一下吧|してください|してくれますか|ください|お願いします|をお願い|please|thanks|thank you)[\s.。!！?？~～]*$/i;


/**
 * 长短按文字系统、按字素算（审计 #106 #133；shared/text/script.ts）：汉字 / 假名一个字约一个语素；谚文音节块、泰文等的字素约半个；
 * 其余字母按词。标题上限：汉字 / 假名 18 个字、谚文 / 泰文等 30 个字素、其余 48 个字素。
 */
const TITLE_MAX: Record<TextScript, number> = { dense: 18, syllabic: 30, alphabetic: 48 };
/** 「很短」（说不出在做什么）：汉字 / 假名 ≤ 6 个字、谚文 / 泰文等 ≤ 12 个字素、其余 ≤ 3 个词 */
function isShort(text: string): boolean {
  const kind = scriptOf(text);
  if (kind === "alphabetic") return words(text).length <= 3;
  return graphemeLength(text.replace(/\s+/g, "")) <= (kind === "dense" ? 6 : 12);
}
// 首尾的句末 / 分句标点（Unicode Terminal_Punctuation：. , ! ? ; : 。 ， 、 ！ ？ ؟ । 等，与语言无关）
const EDGE_PUNCT = /^[\s\p{Term}]+|[\s\p{Term}]+$/gu;

/** 用户请求的第一句，去掉客套与句尾语气；按字素截到 TITLE_MAX（超了加「…」）；没有可用的字时空串 */
export function requestPhrase(text: string): string {
  const firstLine =
    (text ?? "")
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/https?:\/\/\S+/g, " ")
      .split("\n")
      .map((x) => x.trim())
      .find(Boolean) ?? "";
  // 第一句：Intl.Segmenter 断句（「v2.1」「3.5」里的点不断，泰文、印地文等的句末也认得）
  let s = sentences(firstLine)[0] ?? "";
  for (let prev = ""; prev !== s; ) {
    prev = s;
    s = s.replace(LEAD, "").replace(TAIL, "").replace(EDGE_PUNCT, "").trim();
  }
  if (!s) return "";
  const kind = scriptOf(s);
  const max = TITLE_MAX[kind];
  const gs = graphemes(s);
  if (gs.length > max) {
    let cut = gs.slice(0, max - 1).join("");
    // 写空格的文字按词截（汉字 / 假名按字截）
    if (kind !== "dense" && /\s/.test(cut)) cut = cut.replace(/\s+\S*$/, "");
    s = cut.replace(/[\s\p{Term}]+$/u, "") + "…";
  }
  return kind === "alphabetic" ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

/**
 * 兜底标题。request：这次的用户输入；build：会话的搭建状态（进行中、有对象名字时按对象写）。
 * 什么都给不出时 null（界面仍写「正在处理」）。
 */
export function autoTaskTitle(request: string | undefined, build?: { kind?: string; active?: boolean; target?: { name?: string } } | null): AutoTaskTitle | null {
  const req = request ?? "";
  const target = build?.target?.name?.trim() ?? "";
  const text = requestPhrase(req);
  const complaint = FIX.test(req) || COMPLAINT.test(req);
  // 很短（「不显式了」「又没了」「still blank」「그래도 화면이 비어 있어요」）：见 isShort
  const short = !text || isShort(text);
  if (target && build?.active) {
    if (complaint) return { kind: "fix", target };
    return { kind: build?.kind === "integration" || build?.kind === "mcp" ? "connect" : "build", target };
  }
  if (target) {
    if (complaint) return { kind: "fix", target };
    if (short || CONTINUE.test(req.trim())) return { kind: "continue", target };
  }
  if (complaint && short) return null;
  return text ? { kind: "request", text } : null;
}

/** 事件 / 运行记录里的兜底标题（不认得的形状 → null） */
export function parseAutoTaskTitle(v: unknown): AutoTaskTitle | null {
  const a = (v ?? {}) as { kind?: unknown; target?: unknown; text?: unknown };
  if ((a.kind === "fix" || a.kind === "build" || a.kind === "connect" || a.kind === "continue") && typeof a.target === "string" && a.target.trim()) return { kind: a.kind, target: a.target.trim() };
  if (a.kind === "request" && typeof a.text === "string" && a.text.trim()) return { kind: "request", text: a.text.trim() };
  return null;
}
