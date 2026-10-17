/**
 * 比较用的规范化文本（P1 从 server/ontology/resolve.ts 挪来，实体解析、改进建议的键、别名的 aliasNorm、前端共用）：
 * 先 fold()（shared/text/fold.ts：NFKC 全角转半角、大小写折叠、只对拉丁字母去重音——「Promocion」=「Promoción」、
 * 「Ha Noi」=「Hà Nội」，泰文等的组合符号不去；审计 #88），再把中文数字转阿拉伯数字（十一 → 11）、去掉空白与标点（# 保留一个）。
 */
import { fold } from "../text/fold.ts";

const DIGIT: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

/** 一段中文数字（< 1000）→ 数字 */
export function cnNumber(s: string): number | null {
  let total = 0;
  let cur = 0;
  let seen = false;
  for (const ch of s) {
    if (ch in DIGIT) {
      cur = cur * 10 + DIGIT[ch];
      seen = true;
    } else if (ch === "十") {
      total += (cur || 1) * 10;
      cur = 0;
      seen = true;
    } else if (ch === "百") {
      total += (cur || 1) * 100;
      cur = 0;
      seen = true;
    } else return null;
  }
  return seen ? total + cur : null;
}

/** 比较用的规范化文本 */
export function normalizeText(s: string): string {
  return fold(s)
    .replace(/[零〇一二两三四五六七八九十百]+/g, (m) => {
      const n = cnNumber(m);
      return n === null ? m : String(n);
    })
    .replace(/[\s\p{P}\p{S}]+/gu, (m) => (m.includes("#") ? "#" : ""));
}

