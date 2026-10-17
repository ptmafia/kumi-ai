/**
 * 各地数字写法（审计 2026-10-17 第 2 项）：小数点是「.」还是「,」不看界面语言、也不猜输入语言，只按数据本身推断。
 * - 一个数（「1.234,56」「12,5」「1 234,56」「1'234.50」「1,234.56」）有几种读法：readingsOf。分隔符从 Intl.NumberFormat 取各地写法，
 *   再补上手打的普通空格、撇号。只有一种读法的（「12,5」只能是 12.5，「0.125」只能是 0.125）就是证据；两种读法不一样的（「1.234」
 *   可能是 1.234，也可能是一千二百三十四）是歧义。
 * - 表格整列推断（inferDecimal）：列里出现只能按「,」作小数读的值，这一列就按「,」读，反之按「.」；两种都有、或只有歧义值时拿不准。
 *   拿不准的列先看同一张表别的列（resolveTableDecimals）；还是拿不准就不自动转换，交给调用方标「待确认」。
 *   只有「1,234」这种逗号三位的歧义按千分位读（中英日数据里极常见；欧式数据里三位小数极少，表里别的列是欧式写法时照样改按小数读）。
 * - 回答核对（textNumberReadings）：正文里的数按所有读法去对，对得上任何一种就不算不一致；对不上才报。
 * - 合计行（detectTotalRows）：先按结构判断（末行或首行的数值等于其余行之和、维度列为空），关键词（各语言的「合计」）只作辅助。
 * 纯函数，前后端共用。
 */

export type Decimal = "." | ",";
export type Reading = { value: number; decimals: number; decimal: Decimal; grouped: boolean };
/** 一个值对小数点写法的证据：dot / comma 只能按这种读；ambiguous 两种读法数值不同；neutral 两种读法一样（整数、空格分组） */
export type DecimalEvidence = "dot" | "comma" | "ambiguous" | "neutral";

const SPACE_LIKE = /[\u00a0\u202f\u2009\u2007 ]/g;

/** 各地写法里「小数点 → 千分位分隔符」：从 Intl 取（en 1,234.5；de 1.234,5；fr 1 234,5；de-CH 1'234.5；pl 1 234,5），再补手打的空格 */
const GROUPS: Record<Decimal, Set<string>> = (() => {
  const out: Record<Decimal, Set<string>> = { ".": new Set([" "]), ",": new Set([" "]) };
  const locales = ["en-US", "de-DE", "fr-FR", "es-ES", "pt-BR", "it-IT", "id-ID", "vi-VN", "de-CH", "pl-PL", "ru-RU", "nl-NL", "tr-TR", "ko-KR", "ja-JP", "zh-CN", "th-TH"];
  for (const l of locales) {
    try {
      const parts = new Intl.NumberFormat(l).formatToParts(1234567.5);
      const g = parts.find((p) => p.type === "group")?.value;
      const d = parts.find((p) => p.type === "decimal")?.value;
      if ((d === "." || d === ",") && g) out[d].add(g.replace(SPACE_LIKE, " ").replace(/’/g, "'"));
    } catch {
      /* 没有这个地区的数据 */
    }
  }
  // Intl 数据不全时的兜底
  out["."].add(",");
  out[","].add(".");
  return out;
})();

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const PATTERNS: Record<Decimal, RegExp[]> = {
  ".": [...GROUPS["."]].map((g) => new RegExp(`^(?:[1-9]\\d{0,2}(?:${escape(g)}\\d{3})+|\\d+)(?:\\.(\\d+))?$|^\\.(\\d+)$`)),
  ",": [...GROUPS[","]].map((g) => new RegExp(`^(?:[1-9]\\d{0,2}(?:${escape(g)}\\d{3})+|\\d+)(?:,(\\d+))?$|^,(\\d+)$`)),
};

/** 整理成可读的样子：全角转半角、各种空格当普通空格、弯撇号当直撇号 */
export const numberCore = (s: string) =>
  s
    .replace(/[０-９．，]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(SPACE_LIKE, " ")
    .replace(/’/g, "'")
    .trim();

function readAs(core: string, decimal: Decimal): Reading | null {
  for (const re of PATTERNS[decimal]) {
    const m = re.exec(core);
    if (!m) continue;
    const frac = m[1] ?? m[2] ?? "";
    const intPart = m[2] !== undefined ? "0" : core.slice(0, frac ? core.length - frac.length - 1 : core.length).replace(/[^\d]/g, "");
    const value = Number(`${intPart}${frac ? `.${frac}` : ""}`);
    if (!Number.isFinite(value)) return null;
    return { value, decimals: frac.length, decimal, grouped: /[^\d.,]/.test(core) || (decimal === "." ? core.includes(",") : core.includes(".")) };
  }
  return null;
}

/** 一个不带符号、币种的数（只有数字和分隔符）的全部读法；不是数返回 [] */
export function readingsOf(raw: string): Reading[] {
  const core = numberCore(raw);
  if (!core || core.length > 40 || !/^[\d.,' ]+$/.test(core) || !/\d/.test(core)) return [];
  const out: Reading[] = [];
  for (const d of [".", ","] as Decimal[]) {
    const r = readAs(core, d);
    if (r) out.push(r);
  }
  return out;
}

export function evidenceOf(raw: string): DecimalEvidence | null {
  const rs = readingsOf(raw);
  if (!rs.length) return null;
  if (rs.length === 1) return rs[0].decimal === "." ? "dot" : "comma";
  return rs[0].value === rs[1].value ? "neutral" : "ambiguous";
}

/** 「1,234」这种逗号三位：按千分位读的先验（见文件头）。「1.234」不算，拿不准 */
const commaGroupPrior = (raw: string) => !numberCore(raw).includes(".");

/**
 * 按指定的小数点读一个数；没指定时：只有一种读法就用它，两种读法（歧义）按「.」作小数读并标 ambiguous。
 * 只有数字和分隔符（符号、币种、百分号由调用方去掉）。
 */
export function parseDecimal(raw: string, decimal?: Decimal | null): (Reading & { ambiguous?: true }) | null {
  const rs = readingsOf(raw);
  if (!rs.length) return null;
  if (decimal) return rs.find((r) => r.decimal === decimal) ?? null;
  if (rs.length === 1 || rs[0].value === rs[1].value) return rs[0];
  return { ...rs.find((r) => r.decimal === ".")!, ...(commaGroupPrior(raw) ? {} : { ambiguous: true as const }) };
}

// ---------------------------------------------------------------- 整列推断

export type ColumnDecimal = {
  /** 这一列的小数点；null = 拿不准（ambiguous）或者用不着（全是整数） */
  decimal: Decimal | null;
  /** 有歧义值、又没有证据：要人确认 */
  ambiguous: boolean;
  /** 怎么定的：values 本列的值；prior 「1,234」按千分位的先验；table 同一张表别的列 */
  by?: "values" | "prior" | "table";
  dot: number;
  comma: number;
  ambiguousValues: number;
  /** 一个歧义值的原文（给人看「1.234」是什么意思） */
  example?: string;
};

/** 一列里文字形式的数（符号、币种、百分号已由 strip 去掉）按整列推断小数点 */
export function inferDecimal(samples: Iterable<string>, strip: (s: string) => string | null = stripNumberText): ColumnDecimal {
  let dot = 0;
  let comma = 0;
  let amb = 0;
  let allCommaGroup = true;
  let example: string | undefined;
  for (const s of samples) {
    const core = strip(s);
    if (core === null) continue;
    const e = evidenceOf(core);
    if (e === "dot") dot++;
    else if (e === "comma") comma++;
    else if (e === "ambiguous") {
      amb++;
      example ??= s.trim();
      if (!commaGroupPrior(core)) allCommaGroup = false;
    }
  }
  const base = { dot, comma, ambiguousValues: amb, ...(example ? { example } : {}) };
  const evidence = dot + comma;
  if (evidence) {
    const major: Decimal = dot >= comma ? "." : ",";
    // 两种证据都有：九成以上是一种才按它读（少数几个打错的值不影响），否则拿不准
    if (Math.max(dot, comma) / evidence >= 0.9) return { decimal: major, ambiguous: false, by: "values", ...base };
    return { decimal: null, ambiguous: true, ...base };
  }
  if (!amb) return { decimal: null, ambiguous: false, ...base };
  if (allCommaGroup) return { decimal: ".", ambiguous: false, by: "prior", ...base };
  return { decimal: null, ambiguous: true, ...base };
}

/**
 * 同一张表里拿不准的列（以及只靠「1,234」先验定下来的列）参考别的列：有证据的列都是同一种写法时按它读。
 * 返回新的对象，不改传进来的。
 */
export function resolveTableDecimals<K extends string>(cols: Record<K, ColumnDecimal>): Record<K, ColumnDecimal> {
  const decided = new Set(Object.values<ColumnDecimal>(cols).filter((c) => c.by === "values" && c.decimal).map((c) => c.decimal!));
  const out = { ...cols };
  if (decided.size !== 1) return out;
  const d = [...decided][0];
  for (const k of Object.keys(cols) as K[]) {
    const c = cols[k];
    if ((c.ambiguous && c.comma + c.dot === 0) || (c.by === "prior" && c.decimal !== d)) out[k] = { ...c, decimal: d, ambiguous: false, by: "table" };
  }
  return out;
}

// ---------------------------------------------------------------- 符号、币种

/** 货币符号 / 代码（前缀）→ ISO 代码；null = 有歧义（¥ 人民币和日元都写，kr 瑞典 / 挪威 / 丹麦） */
// i18n-ignore：币种符号与 ISO 代码（结构：与语言无关的格式规则；没命中这个格子就不算数，原样当文字，由导入校验报「要是数字」）
export const CURRENCY_PREFIX: [RegExp, string | null][] = [
  [/^(?:US\$|USD)/i, "USD"],
  [/^(?:HK\$|HKD)/i, "HKD"],
  [/^(?:NT\$|TWD)/i, "TWD"],
  [/^(?:S\$|SGD)/i, "SGD"],
  [/^(?:A\$|AUD)/i, "AUD"],
  [/^(?:C\$|CAD)/i, "CAD"],
  [/^(?:R\$|BRL)/i, "BRL"],
  [/^(?:MX\$|MXN)/i, "MXN"],
  [/^(?:RMB|CNY|CN¥|人民币)/i, "CNY"],
  [/^(?:JPY|JP¥)/i, "JPY"],
  [/^(?:EUR|€)/i, "EUR"],
  [/^(?:GBP|£)/i, "GBP"],
  [/^(?:KRW|₩)/i, "KRW"],
  [/^(?:IDR|Rp\.?)(?![a-z])/i, "IDR"],
  [/^(?:VND|₫)/i, "VND"],
  [/^(?:THB|฿)/i, "THB"],
  [/^(?:INR|₹|Rs\.?)(?![a-z])/i, "INR"],
  [/^(?:PHP|₱)/i, "PHP"],
  [/^(?:MYR|RM)(?![a-z])/i, "MYR"],
  [/^(?:CHF|Fr\.)(?![a-z])/i, "CHF"],
  [/^(?:PLN)/i, "PLN"],
  [/^(?:TRY|₺)/i, "TRY"],
  [/^(?:RUB|₽)/i, "RUB"],
  [/^\$/, "USD"],
  [/^[¥￥]/, null],
];
// i18n-ignore：写在数后面的币种单位（结构：与语言无关的格式规则；没命中这个格子就不算数，原样当文字，由导入校验报「要是数字」）
export const CURRENCY_SUFFIX: [RegExp, string | null][] = [
  [/(?:元|块|人民币|RMB|CNY)$/i, "CNY"],
  [/(?:円|日元|JPY)$/i, "JPY"],
  [/(?:美元|USD)$/i, "USD"],
  [/(?:EUR|€|euros?)$/i, "EUR"],
  [/(?:GBP|£)$/i, "GBP"],
  [/(?:KRW|원|₩)$/i, "KRW"],
  [/(?:VND|₫|đ|đồng)$/i, "VND"],
  [/(?:THB|฿|บาท)$/i, "THB"],
  [/(?:zł|PLN)$/i, "PLN"],
  [/(?:CHF|Fr\.)$/i, "CHF"],
  [/(?:BRL|IDR|INR|MXN|MYR|PHP|TRY|₺|RUB|₽|руб\.?)$/i, null],
  [/(?:kr\.?|SEK|NOK|DKK)$/i, null],
];

/** 文字里的数去掉正负号、括号、币种、百分号，只剩数字和分隔符；剩下的不像数返回 null（给整列推断用） */
export function stripNumberText(v: string): string | null {
  let s = numberCore(String(v));
  if (!s) return null;
  if (/^\(.*\)$/.test(s)) s = s.slice(1, -1).trim();
  s = s.replace(/^[-−+]\s*/, "");
  for (const [re] of CURRENCY_PREFIX) {
    const m = re.exec(s);
    if (m) {
      s = s.slice(m[0].length).trim();
      break;
    }
  }
  for (const [re] of CURRENCY_SUFFIX) {
    const m = re.exec(s);
    if (m) {
      s = s.slice(0, m.index).trim();
      break;
    }
  }
  s = s.replace(/^[-−]\s*/, "").replace(/\s*[%％]$/, "");
  return /^[\d.,' ]+$/.test(s) && /\d/.test(s) ? s : null;
}

// ---------------------------------------------------------------- 正文里的数

/**
 * 正文里一个数的写法（正则源码，没有捕获组）：千分位分组（, . 空格 撇号，组内同一种）后可带小数；
 * 普通空格分组只在后面跟「,dd」时算（「1 234,56」）——中文里「3 100」常是两个数；不分组的数可带「.」或「,」小数。
 */
export const TEXT_NUMBER_SOURCE = String.raw`(?:[1-9]\d{0,2}(?:,\d{3})+(?:\.\d+)?|[1-9]\d{0,2}(?:\.\d{3})+(?:,\d+)?|[1-9]\d{0,2}(?:['’]\d{3})+(?:\.\d+)?|[1-9]\d{0,2}(?:[\u00a0\u202f\u2009]\d{3})+(?:[.,]\d+)?|[1-9]\d{0,2}(?: \d{3})+,\d+|\d+(?:[.,]\d+)?)(?!\d|[.,]\d)`;

/**
 * 正文里一个数（只有数字和分隔符）的读法，主读法在前：只有一种读法的就是它；两种读法时「,」三位按千分位、「.」三位按小数排第一，
 * 另一种放后面。核对时任何一种对得上都算对。
 */
export function textNumberReadings(raw: string): Reading[] {
  const rs = readingsOf(raw);
  if (rs.length < 2 || rs[0].value === rs[1].value) return rs.slice(0, 1);
  return rs.sort((a, b) => (a.decimal === "." ? -1 : 0) - (b.decimal === "." ? -1 : 0));
}

/**
 * 正文里写的一个数（可带负号，不带币种、单位）→ 全部读法，主读法在前（见 textNumberReadings）。
 * 不是数返回 []。回答核对用：任何一种读法对得上都算对。
 */
export function writtenReadings(raw: string): Reading[] {
  const s = numberCore(raw);
  const neg = /^[-−]/.test(s);
  const rs = textNumberReadings(neg ? s.replace(/^[-−]\s*/, "") : s);
  return neg ? rs.map((r) => ({ ...r, value: -r.value })) : rs;
}

// ---------------------------------------------------------------- 合计行

/** 各语言里「整格就是合计」的写法（辅助判断；结构判断见 detectTotalRows） */
export const TOTAL_WORDS = [
  "合计", "总计", "小计", "总和", "合計", "総計", "小計", "總計", "共计",
  "grand total", "subtotal", "sub-total", "sub total", "total", "totals", "sum", "overall",
  "합계", "총계", "소계", "총합", "합",
  "gesamt", "gesamtsumme", "summe", "insgesamt", "zwischensumme", "gesamtergebnis",
  "total general", "total général", "total geral", "totale", "totale generale", "totaal", "somma", "suma", "razem", "итого", "всего", "toplam",
  "tổng", "tổng cộng", "tổng số", "jumlah", "total keseluruhan", "รวม", "รวมทั้งหมด", "ยอดรวม",
];
const TOTAL_EXACT = new Set(TOTAL_WORDS.map((w) => w.toLowerCase()));
const TOTAL_PREFIX = new RegExp(`^(?:${TOTAL_WORDS.slice().sort((a, b) => b.length - a.length).map(escape).join("|")})(?:[\\s:：(（\\-–]|$)`, "i");

/** 一格整格写的就是合计（「合计」「Total:」「Gesamt」「합계」） */
export const isTotalLabel = (v: unknown): boolean => typeof v === "string" && TOTAL_EXACT.has(v.trim().replace(/\s*[:：]\s*$/, "").replace(/\s+/g, " ").toLowerCase());
/** 以合计词开头（「Total campañas」「Gesamt (alle Kanäle)」「合计（全部）」）：只和结构判断一起用 */
export const startsWithTotal = (v: unknown): boolean => typeof v === "string" && TOTAL_PREFIX.test(v.trim());

type Row = Record<string, unknown>;
const blank = (v: unknown) => v === null || v === undefined || (typeof v === "string" && v.trim() === "");

/**
 * 合计行（下标，从 0 开始）：
 * 1. 有一格整格写着合计词的行；
 * 2. 结构：首行或末行，数值列里它的数等于其余行之和（至少一列对上、且对上的不少于一半），并且满足其一：两列以上对上；
 *    以合计词开头；文字列全空；表里有两列以上文字列、这一行只填了一格（维度列为空）。
 * num：按列把一格读成数（读不出返回 null，由调用方按整列的小数点读）。
 */
export function detectTotalRows(columns: readonly string[], rows: readonly Row[], num: (column: string, v: unknown) => number | null): number[] {
  const out = new Set<number>();
  rows.forEach((r, i) => {
    if (columns.some((c) => isTotalLabel(r[c]))) out.add(i);
  });
  const data = rows.map((_, i) => i).filter((i) => !out.has(i));
  if (data.length < 3) return [...out].sort((a, b) => a - b);
  // 数值列：其余行里八成以上能读成数
  const numeric = columns.filter((c) => {
    let n = 0;
    let ok = 0;
    for (const i of data) {
      const v = rows[i][c];
      if (blank(v)) continue;
      n++;
      if (num(c, v) !== null) ok++;
    }
    return n >= 2 && ok / n >= 0.8;
  });
  if (!numeric.length) return [...out].sort((a, b) => a - b);
  const textCols = columns.filter((c) => !numeric.includes(c));
  const filledText = (i: number) => textCols.filter((c) => !blank(rows[i][c])).length;
  const check = (cand: number) => {
    const others = data.filter((i) => i !== cand);
    let compared = 0;
    let matched = 0;
    for (const c of numeric) {
      const v = num(c, rows[cand][c]);
      if (v === null) continue;
      compared++;
      let sum = 0;
      let n = 0;
      for (const i of others) {
        const x = num(c, rows[i][c]);
        if (x !== null) (sum += x), n++;
      }
      if (n < 2) continue;
      const dec = (/\.(\d+)/.exec(String(v))?.[1].length ?? 0);
      const tol = Math.max(0.5 * 10 ** -dec, Math.abs(sum) * 1e-6) + 1e-9;
      if (Math.abs(v - sum) <= tol && sum !== 0) matched++;
    }
    if (!matched || matched * 2 < compared) return false;
    if (matched >= 2) return true;
    if (textCols.some((c) => startsWithTotal(rows[cand][c]))) return true;
    if (textCols.length && filledText(cand) === 0) return true;
    if (textCols.length >= 2 && filledText(cand) === 1) {
      const full = others.filter((i) => filledText(i) >= 2).length;
      return full / others.length >= 0.8;
    }
    return false;
  };
  const last = data[data.length - 1];
  if (check(last)) out.add(last);
  else if (check(data[0])) out.add(data[0]);
  return [...out].sort((a, b) => a - b);
}
