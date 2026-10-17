/**
 * 中文、日文里的粗体 / 斜体（走查 12 N10）：CommonMark 的 flanking 规则下，「**规则内容：**每天」的结尾 ** 前面是全角标点、
 * 后面是汉字——不算右侧定界符，星号原样显示。这是 CommonMark 的已知 CJK 问题。
 *
 * 泰文、老挝文、高棉文、缅甸文同样不用空格分词（「**สรุป:**ยอดขาย」），谚文的粗体也常紧贴文字，一并处理——按 Unicode 文字系统判断
 * （shared/text/script.ts），不按语言（审计 #98）。
 *
 * 做法（渲染前预处理）：** / * / ~~ 一侧挨着标点、另一侧挨着文字，且其中一侧是这些文字或全角标点时，在标点和定界符之间插一个零宽空格（U+200B）。
 * 零宽空格既不是空白也不是标点：定界符两侧都「像文字」，既能开也能关。渲染后由 rehypeStripZwsp 把插进去的零宽空格删掉，复制出来的文字不带它。
 * 代码块、行内代码不动。
 */
import { UNSPACED } from "../../../shared/text/script.ts";

const ZWSP = "​";

/** 不靠空格分词的文字（汉字、假名、泰文…）、谚文、中日韩标点与全角形式：定界符旁边没有空格可借 */
const TIGHT_EXTRA = /[\p{Script=Hangul}⺀-⿿　-〿︰-﹏＀-￯]/u;
const isTight = (c: string) => !!c && (UNSPACED.test(c) || TIGHT_EXTRA.test(c));
const PUNCT = /[\p{P}\p{S}]/u;
const SPACE = /\s/u;

const isPunct = (c: string) => !!c && PUNCT.test(c);
const isWordish = (c: string) => !!c && !SPACE.test(c) && !PUNCT.test(c);

/** 一段不含代码的文字 */
function fixText(s: string): string {
  // 定界符串：** 、* 、~~（_ 在中文里少见，且规则更严，不处理）
  return s.replace(/(\*{1,3}|~~)/g, (run, _m, i: number) => {
    const before = s[i - 1] ?? "";
    const after = s[i + run.length] ?? "";
    // 转义的星号、行首列表符号（「* 」后面是空白）不碰
    if (before === "\\") return run;
    // 再往里看一个字：「**ช่องทาง:**Meta」的「:」前是泰文（粗体里的文字），后面接拉丁字母也要插
    const inner = isPunct(before) ? (s[i - 2] ?? "") : isPunct(after) ? (s[i + run.length + 1] ?? "") : "";
    if (!isTight(before) && !isTight(after) && !isTight(inner)) return run;
    // 结尾：标点在前、文字在后（「：**每」）→ 标点和定界符之间插零宽空格
    if (isPunct(before) && isWordish(after)) return ZWSP + run;
    // 开头：文字在前、标点在后（「看**「」）→ 定界符和标点之间插零宽空格
    if (isWordish(before) && isPunct(after)) return run + ZWSP;
    return run;
  });
}

/** 预处理一段 Markdown：跳过围栏代码块和行内代码 */
export function fixCjkEmphasis(md: string): string {
  if (!md || !/[*~]/.test(md)) return md;
  const out: string[] = [];
  let fence: string | null = null;
  for (const line of md.split("\n")) {
    const m = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      out.push(line);
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length) fence = null;
      continue;
    }
    if (m) {
      fence = m[1];
      out.push(line);
      continue;
    }
    // 行内代码：按反引号串切开，只改代码外面的部分
    out.push(line.split(/(`+[^`]*`+)/).map((part, k) => (k % 2 ? part : fixText(part))).join(""));
  }
  return out.join("\n");
}

type HastNode = { type: string; value?: string; children?: HastNode[] };

/** rehype 插件：删掉预处理插进去的零宽空格（复制、读屏都不带它） */
export function rehypeStripZwsp() {
  const walk = (n: HastNode) => {
    if (n.type === "text" && typeof n.value === "string" && n.value.includes(ZWSP)) n.value = n.value.split(ZWSP).join("");
    for (const c of n.children ?? []) walk(c);
  };
  return (tree: HastNode) => walk(tree);
}
