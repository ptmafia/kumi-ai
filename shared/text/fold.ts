/**
 * 比较用的折叠（设计 3.1「userQuote 匹配」、审计 #88；与语言无关）：
 * 1. NFKC：全角 → 半角、半角片假名 → 全角、兼容字符合成；
 * 2. 大小写折叠：toLowerCase，另把 ß / ẞ 折成 ss（「STRASSE」=「Straße」）；
 * 3. 只对拉丁字母去重音：NFD 后去掉紧跟在拉丁字母后面的组合符号（Promoción → promocion、Hà Nội → ha noi），
 *    NFD 分解不了的拉丁字母（đ ø ł æ œ ı ħ þ）按字形折成基本字母。泰文元音 / 声调、日文浊点、谚文字母、
 *    西里尔 й、希腊重音这类组合符号属于别的文字系统，**不去**（去了就会把不同的词变成同一个）；
 * 4. 最后 NFC 合成回去，空白（含全角空格、换行）合并成一个半角空格并去掉首尾。
 *
 * 不做按语言的转写（德语 ue → ü 之类）：那是语言规则，不是文字规则（设计 0 非目标「不给正则补新语言的词表」）。
 */

/** NFD 分解不出基本字母的拉丁字母（小写后） */
const LATIN_EXTRA: Record<string, string> = { ß: "ss", đ: "d", ø: "o", ł: "l", æ: "ae", œ: "oe", ı: "i", ħ: "h", þ: "th", ŧ: "t", ŀ: "l" };
const LATIN_EXTRA_RE = /[ßđøłæœıħþŧŀ]/g;
// 拉丁字母后面跟着的一串组合符号（Unicode 属性，与语言无关）
const LATIN_MARKS = /(\p{Script=Latin})\p{M}+/gu;

export function fold(s: string): string {
  return String(s ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(LATIN_EXTRA_RE, (c) => LATIN_EXTRA[c] ?? c)
    .normalize("NFD")
    .replace(LATIN_MARKS, "$1")
    .normalize("NFC")
    .replace(/\s+/gu, " ")
    .trim();
}
