/**
 * 按 Unicode 文字系统（script）分类（设计 1.3、计划 WP20；审计 #98 #106 #125 #127 #133 #135 #155）：判断的是「用什么字写的」，
 * 不是「什么语言」——谚文、泰文、天城文、阿拉伯文这些新文字不用再一处处补进 CJK 字符范围。全部走 Unicode 属性（\p{Script=…}），
 * 运行时（Node / 浏览器）自带，和语言无关。
 *
 * 三类粗分（够这些规则用）：
 * - dense：一个字大致就是一个词 / 语素（汉字、假名、注音）——按字数衡量长短，19 个字已经是一句完整的话；
 * - unspaced：词与词之间不写空格的文字（dense 加上泰文、老挝文、高棉文、缅甸文）——Markdown 定界符旁边没有空格可借；
 * - 其余字母：按词（空格 / Intl.Segmenter）衡量。谚文虽然写空格，但一个音节块比一个拉丁字母信息多得多，长短单独算（syllabic）。
 */

/** 汉字、假名、注音（一个字 ≈ 一个语素） */
export const DENSE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Bopomofo}]/u;
/** 词与词之间不写空格的文字 */
export const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Bopomofo}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\p{Script=Tibetan}]/u;
/** 音节块 / 元音附标文字：一个字素约半个词（谚文、泰文、老挝文、高棉文、缅甸文、天城文等印度系文字） */
export const SYLLABIC = /[\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\p{Script=Tibetan}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Gujarati}\p{Script=Gurmukhi}\p{Script=Oriya}\p{Script=Sinhala}]/u;
/** 全宽显示的字（东亚宽字：汉字、假名、谚文、注音、中日韩标点、全角形式；emoji 也按全宽） */
export const WIDE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}\u3000-\u303F\uFF01-\uFF60\uFFE0-\uFFE6\uFE30-\uFE4F\p{Emoji_Presentation}\uFE0F]/u;

/** 是不是用拉丁字母以外的字母写的（数字、标点、空白、符号不算字母，不影响判断） */
export const NON_LATIN_LETTER = /(?=[\p{L}])[^\p{Script=Latin}]/u;
export const hasNonLatinLetter = (s: string): boolean => NON_LATIN_LETTER.test(s);

export type TextScript = "dense" | "syllabic" | "alphabetic";

/**
 * 一段文字主要用哪类文字写（按字母个数多数决；没有字母时 alphabetic）。
 * 中英混写「看看双 11 各渠道的 ROAS」里汉字多 → dense。
 */
export function scriptOf(s: string): TextScript {
  let dense = 0;
  let syllabic = 0;
  let other = 0;
  for (const ch of String(s ?? "")) {
    if (!/\p{L}/u.test(ch)) continue;
    if (DENSE.test(ch)) dense++;
    else if (SYLLABIC.test(ch)) syllabic++;
    else other++;
  }
  if (!dense && !syllabic) return "alphabetic";
  // 拉丁字母按「几个字母一个字」折算：一个 ROAS 不该比两个汉字分量大
  const latinWords = other / 5;
  if (dense >= syllabic && dense >= latinWords) return "dense";
  if (syllabic >= latinWords) return "syllabic";
  return "alphabetic";
}
