/**
 * 把回答者的名字放进中文 / 日文句子（T 可信与可控复核）：模板里名字两侧不留空格（「让{name}重改」），
 * 名字是拉丁字母（Kumi）时补上两侧空格、贴着中日文标点的那一侧去掉（「让 Kumi 重改」「投放助手に作り直してもらう」）。英文模板照常。
 */
import { locale } from "@/lib/i18n";

const CJK = /[぀-ヿ㐀-鿿가-힯]/;
const PUNCT = "，。、：；！？「」『』（）・"; // i18n-ignore：中日文标点（排版用），不是界面文案

/** 名字的写法：英文原样；中日文里非中日文名字两侧加空格 */
export const nameIn = (name: string, loc = locale()): string => (loc === "en" || CJK.test(name) ? name : ` ${name} `);

/** 整句收尾：去掉开头结尾、中日文标点旁边多出的空格 */
export const tidyName = (text: string): string =>
  text
    .replace(new RegExp(`\\s+([${PUNCT}])`, "g"), "$1")
    .replace(new RegExp(`([${PUNCT}])\\s+`, "g"), "$1")
    .replace(/ {2,}/g, " ")
    .trim();
