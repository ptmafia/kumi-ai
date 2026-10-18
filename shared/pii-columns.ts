/**
 * 列的个人信息档位（语言无关设计 §3.1「列 pii」、§3.4 pii_columns；计划 WP3，审计 #6 #11 #65 #104；发布门槛 I07）。
 * 三个来源取并集、只升不降：
 *   1. 规则（快路）：列名词表（build/profile.ts piiByName、pii-text.ts personalColumn）与值的格式（电话、邮箱、证件号，shared/pii-formats.ts）——
 *      命中即确定是个人信息；没命中不代表不是，交给另外两个来源；
 *   2. 决策服务 pii_columns（server/ontology/pii-columns.ts piiOfColumns）：每张表一次，只给表头和样本形状（不给原值）；
 *   3. 模型声明（propose_type_from_data 的 columns[].pii）。
 * 「未判定」（unverified）：决策服务这一次没答（超时、出错、这一列没答案），规则和声明也都没说是——按安全一侧处理：
 * 导入前照常要所有者同意并列出这些列；读附件时这些列逐格按格式打码。
 * 这里只有纯函数（前后端共用）；问决策服务在服务端。
 */
import { DECLARED_PII_LEVELS, type DeclaredPiiLevel } from "./declared/types.ts";
import type { PiiLevel } from "./ontology/types.ts";
import type { ColumnMask } from "./pii-text.ts";

export type ColumnPii = DeclaredPiiLevel | "unverified";

/** 档位高低：未判定比「不是」高，比任何一档个人信息低 */
const RANK: Record<ColumnPii, number> = { none: 0, unverified: 1, contact: 2, identity: 3, sensitive: 4 };
export const piiRank = (p: ColumnPii | null | undefined): number => (p ? RANK[p] : 0);
/** 取更严的一档（只升） */
export const maxPii = (a: ColumnPii | null | undefined, b: ColumnPii | null | undefined): ColumnPii => (piiRank(b) > piiRank(a) ? b! : (a ?? "none"));
/** 是不是个人信息（未判定不算「是」，由调用方按安全一侧另外处理） */
export const isPersonal = (p: ColumnPii | null | undefined): p is "contact" | "identity" | "sensitive" => piiRank(p) >= RANK.contact;

export const isDeclaredPii = (v: unknown): v is DeclaredPiiLevel => typeof v === "string" && (DECLARED_PII_LEVELS as readonly string[]).includes(v);

/** 列的档位 → 本体属性的 pii（identity 存成 personal） */
export const ontologyPiiOf = (p: ColumnPii): PiiLevel | null => (p === "contact" ? "contact" : p === "identity" ? "personal" : p === "sensitive" ? "sensitive" : null);
/** 本体属性的 pii → 列的档位 */
export const columnPiiOf = (p: PiiLevel | null | undefined): ColumnPii => (p === "contact" ? "contact" : p === "personal" ? "identity" : p === "sensitive" ? "sensitive" : "none");

// ---------------------------------------------------------------- 样本形状（给决策服务看，不给原值）

const SCRIPT_GLYPH: [RegExp, string][] = [
  [/\p{Script=Han}/u, "中"],
  [/\p{Script=Hangul}/u, "한"],
  [/[\p{Script=Hiragana}\p{Script=Katakana}]/u, "カ"],
  [/\p{Script=Thai}/u, "ก"],
  [/\p{Script=Cyrillic}/u, "Ж"],
  [/\p{Script=Arabic}/u, "ع"],
];
const SHAPE_MAX = 24;

/**
 * 一个值的形状：数字 → #，拉丁字母按大小写 → A / a（同一个词里连着的小写字母并成一个 a，「Aaaa Aaaa」写成「Aa Aa」），
 * 其他文字按文字系统写一个代表字（谚文「한」、汉字「中」……，每个字一个，最多 6 个），标点和空格原样；最长 24 个字符。
 */
export function valueShape(v: unknown): string {
  const s = String(v ?? "").trim();
  if (!s) return "";
  let out = "";
  let run = 0;
  for (const ch of s) {
    if (/\d/.test(ch)) {
      out += "#";
      run = 0;
    } else if (/\p{Lu}/u.test(ch) && /\p{Script=Latin}/u.test(ch)) {
      out += "A";
      run = 0;
    } else if (/\p{Ll}/u.test(ch) && /\p{Script=Latin}/u.test(ch)) {
      if (!out.endsWith("a")) out += "a";
      run = 0;
    } else if (/\p{L}/u.test(ch)) {
      const g = SCRIPT_GLYPH.find(([re]) => re.test(ch))?.[1] ?? "x";
      if (run < 6) out += g;
      else if (run === 6) out += "…";
      run++;
    } else {
      out += /\s/.test(ch) ? " " : ch;
      run = 0;
    }
    if (out.length >= SHAPE_MAX) break;
  }
  return out.slice(0, SHAPE_MAX);
}

/** 一列的样本形状：前 50 个非空值里最常见的 3 种（并列按字典序，结果稳定，翻页读也大多相同） */
export function columnShapes(values: unknown[], n = 3): string[] {
  const counts = new Map<string, number>();
  let seen = 0;
  for (const v of values) {
    if (v === null || v === undefined || String(v).trim() === "") continue;
    const sh = valueShape(v);
    if (sh) counts.set(sh, (counts.get(sh) ?? 0) + 1);
    if (++seen >= 50) break;
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, n)
    .map(([s]) => s);
}

/** 形状里大多是数字（证件号、生日这类），不是名字这类文字 */
export const shapesMostlyDigits = (shapes: string[]): boolean => {
  const all = shapes.join("");
  const digits = (all.match(/#/g) ?? []).length;
  const letters = (all.match(/[^#\s\p{P}\p{S}]/gu) ?? []).length;
  return digits >= 4 && digits > letters;
};

/**
 * 读附件 / 资产表格时一列的打法（shared/pii-text.ts maskPersonalValues 的 masks）：联系方式留一小段；
 * 身份信息里数字形状的（证件号、生日）与敏感信息全打，名字形状的不打（与列名规则「姓名不打」一致：问「金卡会员是谁」要用到）；
 * 未判定逐格按格式打。
 */
export function readMaskOf(level: ColumnPii | null | undefined, shapes: string[]): ColumnMask | null {
  if (level === "contact") return "contact";
  if (level === "sensitive") return "full";
  if (level === "identity") return shapesMostlyDigits(shapes) ? "full" : null;
  if (level === "unverified") return "format";
  return null;
}
