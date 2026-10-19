/**
 * 单元格取值的识别（计划 M2-3，构建用的确定性能力）：上传的表格、周报、平台样本里一个值「看起来是什么」。
 * 只做确定性的识别，不调模型：千分位、货币符号、百分比、括号负数、全角数字；常见日期写法；邮箱、网址、UTM、点击 ID、
 * 币种代码、时区、电话、真假。画像（profile.ts）按列汇总这些结果，映射建议（column-map.ts）用它判断类型对不对得上。
 */
import { isPhoneNumber, nationalIdOf } from "../../pii-formats.ts";
import { CURRENCY_PREFIX, CURRENCY_SUFFIX, inferDecimal, isTotalLabel, parseDecimal, type ColumnDecimal, type Decimal } from "../../locale-numbers.ts";
import { fold } from "../../text/fold.ts";

export type { ColumnDecimal, Decimal };
export type Cell = string | number | boolean | null;

// ---------------------------------------------------------------- 空值

// i18n-ignore：快路——符号占位与中英的「无」；别的语言的占位（없음、k.A.、ninguno、không có）由模型按列声明 blankTokens（WP11，#120），服务端核对它们在那一列出现过
const BLANK_WORDS = new Set(["", "-", "--", "—", "n/a", "na", "null", "none", "无", "（空）", "(空)", "#n/a"]);
/**
 * 空单元格：空串、空白，以及表格里常见的占位「- / — / N/A / null / 无」（画像算空值；上传导入当没填）。
 * extra：这一列声明的占位（blankTokens，已经 fold 过：大小写、重音、全角都不区分，blankTokenSet 生成）
 */
export const isBlankCell = (v: Cell | undefined, extra?: ReadonlySet<string>): boolean =>
  v === null || v === undefined || (typeof v === "string" && (BLANK_WORDS.has(v.trim().toLowerCase()) || (!!extra?.size && extra.has(fold(v)))));
/** 声明的占位 → 比较用的集合（fold：大小写、重音、全角、空白都不区分） */
export const blankTokenSet = (tokens: readonly string[] | undefined): ReadonlySet<string> | undefined => (tokens?.length ? new Set(tokens.map(fold).filter(Boolean)) : undefined);

// ---------------------------------------------------------------- 数字

export type NumberLike = {
  value: number;
  /** plain：纯数字；thousands：带千分位；currency：带货币符号 / 单位；percent：百分比（value 是小数，12% → 0.12） */
  kind: "plain" | "thousands" | "currency" | "percent";
  /** 从符号或单位认出来的币种（ISO 代码） */
  currency?: string;
};

/** 全角数字与符号 → 半角 */
export const halfWidth = (s: string) =>
  s.replace(/[０-９．，－＋％（）]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/　/g, " ");

/**
 * 「¥1,234.50」「1,234円」「-$12」「(1,234)」「12.5%」「１２３」「1.234,56 €」「12,5 %」「R$ 1.234,56」「Rp 150.000」→ 数字。认不出来返回 null。
 * 小数点按 shared/locale-numbers.ts：decimal 给了（整列推断的结果）就按它读；没给时只有一种读法的照读（「12,5」「1.234,56」），
 * 两种读法的（「1.234」「1,234」）按「.」作小数读——单独一个值看不出来，表格要按整列推断后传 decimal。
 */
export function parseNumberLike(v: Cell, o: { decimal?: Decimal | null } = {}): NumberLike | null {
  if (typeof v === "number") return Number.isFinite(v) ? { value: v, kind: "plain" } : null;
  if (typeof v !== "string") return null;
  let s = halfWidth(v).trim();
  if (!s) return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) (negative = true), (s = s.slice(1, -1).trim());
  if (s.startsWith("-") || s.startsWith("−")) (negative = !negative), (s = s.slice(1).trim());
  else if (s.startsWith("+")) s = s.slice(1).trim();
  let currency: string | null | undefined;
  for (const [re, code] of CURRENCY_PREFIX) {
    const m = re.exec(s);
    if (m) {
      currency = code;
      s = s.slice(m[0].length).trim();
      break;
    }
  }
  if (currency === undefined)
    for (const [re, code] of CURRENCY_SUFFIX) {
      const m = re.exec(s);
      if (m) {
        currency = code;
        s = s.slice(0, m.index).trim();
        break;
      }
    }
  if ((s.startsWith("-") || s.startsWith("−")) && currency !== undefined) (negative = !negative), (s = s.slice(1).trim());
  let percent = false;
  if (currency === undefined && s.endsWith("%")) (percent = true), (s = s.slice(0, -1).trim());
  if (!/^[\d.,' \u00a0\u202f\u2009’]+$/.test(s) || s.replace(/[^\d]/g, "").length > 17) return null;
  const r = parseDecimal(s, o.decimal);
  if (!r) return null;
  let value = r.value;
  if (negative) value = -value;
  if (percent) return { value: round(value / 100), kind: "percent" };
  if (currency !== undefined) return { value, kind: "currency", ...(currency ? { currency } : {}) };
  return { value, kind: r.grouped ? "thousands" : "plain" };
}

/**
 * 一列值的小数点（shared/locale-numbers.ts inferDecimal）：数字已经是数的格子不算，只看文字形式的。
 * 表格画像、上传导入、读表都按它读这一列。
 */
export function columnDecimal(values: Iterable<Cell | undefined>): ColumnDecimal {
  const texts: string[] = [];
  for (const v of values) if (typeof v === "string" && v.trim()) texts.push(halfWidth(v));
  return inferDecimal(texts);
}

const round = (n: number) => Math.round(n * 1e12) / 1e12;

// ---------------------------------------------------------------- 日期

export type DateFormat = "iso" | "slash_ymd" | "cjk" | "compact" | "month_first" | "day_first" | "excel_serial" | "iso_datetime" | "named";
export type DateLike = {
  /** YYYY-MM-DD */
  ymd: string;
  format: DateFormat;
  /** 带时刻 */
  time?: boolean;
  /** 2026-11-01 ~ 2026-11-07 这种区间：结束日 */
  to?: string;
  /** 月 / 日都 ≤ 12，分不清哪个在前 */
  ambiguous?: boolean;
};

const pad = (n: number | string) => String(n).padStart(2, "0");

function ymdOf(y: number, m: number, d: number): string | null {
  // 佛历（泰国）：2567 = 公历 2024。业务数据里不会有 2400 年以后的公历日期，按年份本身认，不看语言
  if (y >= 2400 && y <= 2800) y -= 543;
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? `${y}-${pad(m)}-${pad(d)}` : null;
}

/** Excel 的日期序号（1900 日期系统；25569 = 1970-01-01）→ YYYY-MM-DD */
export function excelSerialDate(n: number): string | null {
  if (!Number.isFinite(n) || n < 20000 || n > 80000) return null;
  const d = new Date(Math.round((Math.floor(n) - 25569) * 86400000));
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------- 月份名（Intl，与语言无关）

/** 拿月份名的语言：Intl 自带的写法，不手写词表 */
const MONTH_LOCALES = ["en", "es", "pt", "de", "fr", "it", "nl", "ca", "ro", "id", "ms", "tl", "tr", "pl", "cs", "sk", "hr", "sl", "hu", "sv", "da", "nb", "fi", "et", "lv", "lt", "ru", "uk", "el", "th"];
type MonthNames = { names: [string, number][]; words: Set<string> };
let monthNames: MonthNames | null = null;
/** 各语言的月份名（长 / 短、独立形式与日期里的形式，都 fold 过）→ 第几月；日期里夹着的连接词（de、del、ที่）和星期 */
function monthNameTable(): MonthNames {
  if (monthNames) return monthNames;
  const byName = new Map<string, number | null>();
  const words = new Set<string>();
  const add = (raw: string, m: number) => {
    const n = fold(raw).replace(/\.$/, "");
    if (!n || /\d/.test(n)) return;
    byName.set(n, byName.has(n) && byName.get(n) !== m ? null : m);
  };
  const wordsOf = (raw: string) => {
    for (const w of fold(raw).split(/[\s,./-]+/)) if (w && !/\d/.test(w)) words.add(w);
  };
  for (const l of MONTH_LOCALES) {
    let fmts: Intl.DateTimeFormat[];
    try {
      fmts = [
        new Intl.DateTimeFormat(l, { month: "long", timeZone: "UTC" }),
        new Intl.DateTimeFormat(l, { month: "short", timeZone: "UTC" }),
        new Intl.DateTimeFormat(l, { day: "numeric", month: "long", timeZone: "UTC" }),
        new Intl.DateTimeFormat(l, { day: "numeric", month: "short", timeZone: "UTC" }),
      ];
    } catch {
      continue;
    }
    for (let m = 0; m < 12; m++) {
      const d = new Date(Date.UTC(2024, m, 15));
      for (const f of fmts)
        for (const p of f.formatToParts(d))
          if (p.type === "month") {
            add(p.value, m + 1);
            // 「de març」：月份名前面带连接词时，最后一个词也算
            const parts = p.value.trim().split(/\s+/);
            if (parts.length > 1) (add(parts[parts.length - 1], m + 1), wordsOf(parts.slice(0, -1).join(" ")));
          }
      if (m === 2)
        for (const style of ["full", "long", "medium"] as const)
          try {
            for (const p of new Intl.DateTimeFormat(l, { dateStyle: style, timeZone: "UTC" }).formatToParts(d)) if (p.type === "literal" || p.type === "weekday") wordsOf(p.value);
          } catch {
            /* 不支持的写法 */
          }
    }
    // 星期（「Friday, March 15, 2024」）
    const wf = new Intl.DateTimeFormat(l, { weekday: "long", timeZone: "UTC" });
    const ws = new Intl.DateTimeFormat(l, { weekday: "short", timeZone: "UTC" });
    for (let i = 0; i < 7; i++) for (const f of [wf, ws]) wordsOf(f.format(new Date(Date.UTC(2024, 0, 1 + i))));
  }
  const names = [...byName].filter((e): e is [string, number] => e[1] !== null).sort((a, b) => b[0].length - a[0].length);
  monthNames = { names, words };
  return monthNames;
}

const LETTER = /[\p{L}\p{M}]/u;
/** 「15 de marzo de 2024」「15. März 2024」「Mar 15, 2024」「15 มีนาคม 2567」：一个月份名 + 日 + 四位年，别的只能是日期里常见的连接词和星期 */
function namedMonthDate(s: string): string | null {
  if (s.length > 48 || !LETTER.test(s) || !/\d{4}/.test(s)) return null;
  const t = fold(s);
  const { names, words } = monthNameTable();
  let month = 0;
  let rest = t;
  for (const [name, m] of names) {
    const i = rest.indexOf(name);
    if (i < 0) continue;
    const before = rest[i - 1];
    const after = rest[i + name.length];
    if ((before && LETTER.test(before)) || (after && after !== "." && LETTER.test(after))) continue;
    month = m;
    rest = `${rest.slice(0, i)} ${rest.slice(i + name.length)}`;
    break;
  }
  if (!month) return null;
  const nums: string[] = [];
  for (const tok of rest.split(/[\s,./-]+/).filter(Boolean)) {
    if (/^\d+$/.test(tok)) nums.push(tok);
    else if (/^\d+(?:st|nd|rd|th|er|º|ª)$/.test(tok)) nums.push(tok.replace(/\D+$/, ""));
    else if (!words.has(tok)) return null;
  }
  if (nums.length !== 2) return null;
  const year = nums.find((x) => x.length === 4);
  const day = nums.find((x) => x.length <= 2);
  return year && day ? ymdOf(+year, month, +day) : null;
}

/** 写成「月/日/年」的地区（其余地区写「日/月/年」）：表里全是 03/04/2024 这种分不清的值时按工作空间地区读 */
const MONTH_FIRST_REGIONS = new Set(["US", "PH", "BZ", "FM", "MH", "PW", "GU", "PR", "AS", "VI", "UM", "MP"]);
/** 地区（ISO 两位）写日期时月在前吗；不知道地区返回 undefined */
export const monthFirstOfRegion = (region?: string): boolean | undefined => (region ? MONTH_FIRST_REGIONS.has(region.toUpperCase()) : undefined);

/**
 * 一个值能不能读成日期。monthFirst 决定 11/01/2026 这种写法按「月/日」还是「日/月」读（列级判断后再传进来）。
 * 纯数字只认 20261101（8 位）；Excel 序号只在 allowSerial 时认（列声明成时间、或要导入到日期属性；xlsx 里设了日期格式的格子读表时已经转成日期）。
 */
export function parseDateLike(v: Cell, o: { monthFirst?: boolean; allowSerial?: boolean } = {}): DateLike | null {
  if (typeof v === "number") {
    if (Number.isInteger(v) && v >= 19000101 && v <= 22001231) {
      const r = ymdOf(Math.floor(v / 10000), Math.floor(v / 100) % 100, v % 100);
      return r ? { ymd: r, format: "compact" } : null;
    }
    if (o.allowSerial) {
      const r = excelSerialDate(v);
      return r ? { ymd: r, format: "excel_serial", ...(Number.isInteger(v) ? {} : { time: true }) } : null;
    }
    return null;
  }
  if (typeof v !== "string") return null;
  const s = halfWidth(v).trim();
  if (!s) return null;
  // 区间：2026-11-01 ~ 2026-11-07 / 2026/11/01-2026/11/07 / 2026-11-01 至 2026-11-07
  const range = /^(.+?)\s*(?:~|〜|～|–|—|至|到|to|\s-\s)\s*(.+)$/i.exec(s);
  if (range && !/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const a = parseDateLike(range[1], o);
    const b = parseDateLike(range[2], o);
    if (a && b && !a.to && !b.to) return { ...a, to: b.ymd };
  }
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) {
    const r = ymdOf(+m[1], +m[2], +m[3]);
    return r ? { ymd: r, format: "iso" } : null;
  }
  m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/i.exec(s);
  if (m) {
    const r = ymdOf(+m[1], +m[2], +m[3]);
    return r ? { ymd: r, format: "iso_datetime", time: true } : null;
  }
  m = /^(\d{4})[/.](\d{1,2})[/.](\d{1,2})(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?$/.exec(s);
  if (m) {
    const r = ymdOf(+m[1], +m[2], +m[3]);
    return r ? { ymd: r, format: "slash_ymd", ...(/:/.test(s) ? { time: true } : {}) } : null;
  }
  // 2024. 3. 15.（韩文常见的点分写法，带空格、末尾带点）
  m = /^(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})\.?$/.exec(s);
  if (m) {
    const r = ymdOf(+m[1], +m[2], +m[3]);
    return r ? { ymd: r, format: "slash_ymd" } : null;
  }
  // 2024年3月15日 / 2024년 3월 15일（年月日写法：汉字与谚文）
  m = /^(\d{4})\s*[年년]\s*(\d{1,2})\s*[月월]\s*(\d{1,2})\s*[日号일]?$/.exec(s);
  if (m) {
    const r = ymdOf(+m[1], +m[2], +m[3]);
    return r ? { ymd: r, format: "cjk" } : null;
  }
  m = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (m) {
    const r = ymdOf(+m[1], +m[2], +m[3]);
    return r ? { ymd: r, format: "compact" } : null;
  }
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?$/.exec(s);
  if (m) {
    const a = +m[1];
    const b = +m[2];
    const ambiguous = a <= 12 && b <= 12 && a !== b;
    const monthFirst = a > 12 ? false : b > 12 ? true : o.monthFirst !== false;
    const r = monthFirst ? ymdOf(+m[3], a, b) : ymdOf(+m[3], b, a);
    return r ? { ymd: r, format: monthFirst ? "month_first" : "day_first", ...(ambiguous ? { ambiguous: true } : {}), ...(/:/.test(s) ? { time: true } : {}) } : null;
  }
  const named = namedMonthDate(s);
  return named ? { ymd: named, format: "named" } : null;
}

// ---------------------------------------------------------------- 格式标签

export type FormatTag = "email" | "url" | "utm" | "click_id" | "currency_code" | "timezone" | "phone" | "national_id";

const EMAIL = /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i;
const URL_RE = /^https?:\/\/[^\s]+$/i;
const UTM = /(?:^|[?&])utm_(?:source|medium|campaign|content|term|id)=/i;
const CLICK_ID = /^(?:fb\.\d\.\d{10,}\.[\w-]+|(?:Cj0|EAIa|CjwK)[\w-]{20,}|IwAR[\w-]{20,})$/;

let currencyCodes: Set<string> | null = null;
let timeZones: Set<string> | null = null;
const intlValues = (key: string): string[] => {
  const f = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf;
  try {
    return f ? f(key) : [];
  } catch {
    return [];
  }
};
const isCurrencyCode = (s: string) => (currencyCodes ??= new Set([...intlValues("currency"), "CNY", "USD", "JPY", "EUR", "GBP", "HKD", "TWD", "KRW", "SGD", "AUD", "CAD"])).has(s);
const isTimeZone = (s: string) => (timeZones ??= new Set([...intlValues("timeZone"), "UTC", "Etc/UTC"])).has(s);

/**
 * 一个文字值的格式标签（没有返回 null）。电话、证件号按值的结构认（shared/pii-formats.ts：libphonenumber 与校验位，和语言无关）；
 * region 是工作空间所在地区（ISO 两位），本地写法的电话先按它认。
 */
export function formatOf(v: Cell, o: { region?: string } = {}): FormatTag | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!s) return null;
  if (EMAIL.test(s)) return "email";
  if (UTM.test(s)) return "utm";
  if (URL_RE.test(s)) return "url";
  if (CLICK_ID.test(s)) return "click_id";
  if (/^[A-Z]{3}$/.test(s) && isCurrencyCode(s)) return "currency_code";
  if (/^[A-Za-z_]+\/[A-Za-z_\-+0-9/]+$/.test(s) && isTimeZone(s)) return "timezone";
  if (/\d/.test(s)) {
    // 带分隔的证件号、16–18 位的证件号先认；不带分隔的 11 / 13 位数字先当电话（大陆手机号也可能碰巧合 CPF 的校验位）
    const id = nationalIdOf(s);
    if (id && (id === "cn_id" || id === "id_nik" || /[.-]/.test(s))) return "national_id";
    if (isPhoneNumber(s, o.region)) return "phone";
    if (id) return "national_id";
  }
  return null;
}

// ---------------------------------------------------------------- 真假

// i18n-ignore：快路——中英日与符号；别的语言的是 / 否（Sí/No、예/아니오、Ja/Nein、Có/Không）由模型按列声明 boolMap（WP11，#121），服务端核对
const TRUE_WORDS = new Set(["true", "yes", "y", "是", "对", "有", "はい", "有り", "あり", "✓", "✔", "√"]);
const FALSE_WORDS = new Set(["false", "no", "n", "否", "不是", "无", "没有", "いいえ", "無し", "なし", "✗", "×"]);

/** 列声明的是 / 否写法：true、false 各是哪几个值（原样，比较时 fold） */
export type BoolMap = { true: string[]; false: string[] };

export function parseBooleanLike(v: Cell, map?: BoolMap): boolean | null {
  if (typeof v === "boolean") return v;
  if (typeof v !== "string") return null;
  if (map) {
    const f = fold(v);
    if (map.true.some((x) => fold(x) === f)) return true;
    if (map.false.some((x) => fold(x) === f)) return false;
  }
  const s = v.trim().toLowerCase();
  if (TRUE_WORDS.has(s)) return true;
  if (FALSE_WORDS.has(s)) return false;
  return null;
}

/**
 * 合计行的标记（一格整格写着「合计 / Total / 합계 / Gesamt / Total general / Totale…」，shared/locale-numbers.ts）。
 * 只是辅助：画像按 detectTotalRows 的结构判断（数值等于其余行之和、维度列为空）认合计行，关键词写什么语言都不影响。
 */
export const TOTAL_LABEL = { test: (s: string) => isTotalLabel(s) };
