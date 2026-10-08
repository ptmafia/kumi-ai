// 会话标题截断（日文评审 #32）：服务端的临时标题（第一条输入）与模型生成的标题共用；前端判断「名字仍是临时名」也用它。
// 超长时在词组边界（空格、标点、括号）处截断并加「…」，总长度不超过 max（含「…」）。

/** 可以在它之后断开的字符：空白与中日英标点、右括号 / 右引号 */
const BREAK_AFTER = /[\s、。，,.!！?？:：;；)）」』】〉》\]]/u;

/** 临时标题的长度上限（按字） */
export const PROVISIONAL_TITLE_MAX = 32;

export function clipTitle(text: string, max: number): string {
  const t = (text || "").replace(/\s+/g, " ").trim();
  const chars = Array.from(t);
  if (chars.length <= max) return t;
  const room = chars.slice(0, max - 1);
  // 在后半段里找最后一个断开点；找不到（一整段没有标点的中日文、超长单词）就按字截断
  let cut = room.length;
  for (let i = room.length - 1; i >= Math.floor(max / 2); i--) {
    if (BREAK_AFTER.test(room[i])) {
      cut = i + 1;
      break;
    }
  }
  const head = room
    .slice(0, cut)
    .join("")
    .replace(/[\s、。，,.:：;；]+$/u, "");
  return head + "…";
}

/**
 * 标题里的 Markdown 符号去掉（走查 K-41：模型把正文的「## 结论」当标题返回，侧栏就显示成「## 结论」）。
 * 只去掉确定是格式的：行首的 #、>、列表符号，成对的 ** __ * _ `，链接 [文字](地址) 留文字。行中的 #、不成对的 * 不动。
 */
export function plainTitle(text: string): string {
  return (text || "")
    .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)+/, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(^|[^\w*])\*(?!\s)([^*]+?)\*(?!\w)/g, "$1$2")
    .replace(/(^|[^\w_])_(?!\s)([^_]+?)_(?!\w)/g, "$1$2")
    .replace(/`([^`]+)`/g, "$1")
    .trim();
}

/** 「新会话」第一次运行时的临时名：第一条输入去掉 Markdown 符号、按词组边界截到 32 字 */
export const provisionalTitle = (input: string) => clipTitle(plainTitle(input), PROVISIONAL_TITLE_MAX);
