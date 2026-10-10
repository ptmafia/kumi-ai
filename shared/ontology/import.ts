/**
 * 上传文件导入成人工维护的实例（计划 §F.2「缺什么传什么」，M2-10）：纯函数部分，前后端共用。
 * - 列的概况（profileColumns）：只有聚合统计与格式标签；像个人信息的列，样例值打码。
 * - 「列 → 属性」的映射建议（suggestMapping）：按列名对属性名、标题、同义词，再看值的类型对不对得上。
 *   M2-3 的通用映射建议（server/ontology/build/）提交后由服务端换成它的实现；这里的签名是两边的约定。
 * - 脏数据的整理（coerceCell）：去空白、千分位与货币符号、百分号、多种日期写法与 Excel 日期序号、是 / 否、选项按标题对上。
 *   整理后的值再交给服务端的 normalizeObject 做最终校验（类型、必填、长度、范围、格式）。
 * - 个人信息（piiColumnsOf）：映射到 contact / personal 属性的列，或者映射了、但值像个人信息（邮箱、手机号）的列。
 *   这些列导入前要工作空间所有者同意（onto_consents）。
 */
import { msg } from "../i18n/index.ts";
import { nameLooksPersonal, samplesLookPersonal } from "./classify.ts";
import { maskPii } from "./pii.ts";
import type { ObjectTypeDef, PiiLevel, PropertyDef } from "./types.ts";

/** 一次导入最多多少行（超出的拒绝，提示拆成几个文件） */
export const IMPORT_MAX_ROWS = 5000;
/** 预览给多少行（转换后的值 + 每行的校验结果） */
export const IMPORT_PREVIEW_ROWS = 20;
/** 每批写多少行（每批之后记下进度，失败从下一批续传） */
export const IMPORT_BATCH_ROWS = 200;
/** 错误样例最多留几条 */
export const IMPORT_ERROR_SAMPLES = 50;

/** 要导入的文件：首页 / 本体页上传的（POST /uploads）、会话附件、资产库里的表格文件 */
export type ImportFileRef = { kind: "upload"; id: string } | { kind: "attachment"; id: string; sessionId?: string } | { kind: "asset"; id: string };

/** 列名 → 属性名；null / 空串 = 这一列不导入 */
export type ImportMapping = Record<string, string | null>;

export type Cell = string | number | boolean | null;

export type ColumnFormat = "email" | "phone" | "url" | "number" | "currency" | "percent" | "date" | "datetime" | "boolean" | "text";

export type ColumnProfile = {
  column: string;
  /** 有值的行数 / 空的行数 */
  filled: number;
  empty: number;
  /** 不同值的个数（最多数到 1000） */
  distinct: number;
  /** 最常见的格式 */
  format: ColumnFormat | "empty";
  maxLength: number;
  /** 像个人信息（列名像姓名 / 邮箱 / 电话…，或值像邮箱、手机号） */
  looksPersonal: boolean;
  /** 最多 3 个样例：像个人信息的打码 */
  samples: string[];
};

export type MappingSuggestion = { column: string; property: string | null; confidence: "high" | "medium" | "low"; reason: string };

/** 映射建议的约定（M2-3 提供通用实现后替换）：列的概况 + 目标类型 → 每列一条建议 */
export type MappingSuggester = (columns: ColumnProfile[], type: Pick<ObjectTypeDef, "name" | "title" | "properties" | "primaryKey">) => MappingSuggestion[];

// ---------------------------------------------------------------- 值的格式

const EMPTY_WORDS = new Set(["", "-", "--", "—", "n/a", "na", "null", "none", "无", "（空）", "(空)", "#n/a"]);
/** 空单元格：空串、空白，以及「- / N/A / null / 无 / —」这类占位 */
export const isBlank = (v: Cell | undefined): boolean => v === null || v === undefined || (typeof v === "string" && EMPTY_WORDS.has(v.trim().toLowerCase()));

const EMAIL = /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i;
const PHONE = /^(\+?\d[\d\s\-()]{6,18}\d)$/;
const URL_RE = /^https?:\/\/\S+$/i;
const MONEY_CHARS = /[¥￥$€£,\s]|元|円|CNY|USD|JPY|RMB/gi;
const NUM = /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/;

function formatOf(v: Cell): ColumnFormat {
  if (typeof v === "boolean") return "boolean";
  if (typeof v === "number") return "number";
  const s = String(v).trim();
  if (EMAIL.test(s)) return "email";
  if (URL_RE.test(s)) return "url";
  if (/^\d+(\.\d+)?\s*%$/.test(s)) return "percent";
  if (/^[¥￥$€£]/.test(s) || /(元|円)$/.test(s)) return "currency";
  if (parseDate(s)) return "date";
  if (parseDatetime(s, "UTC")) return "datetime";
  if (PHONE.test(s) && s.replace(/\D/g, "").length >= 7 && /[\s\-()+]/.test(s)) return "phone";
  if (/^1[3-9]\d{9}$/.test(s)) return "phone";
  if (NUM.test(s.replace(/,/g, ""))) return "number";
  if (BOOL_TRUE.has(s.toLowerCase()) || BOOL_FALSE.has(s.toLowerCase())) return "boolean";
  return "text";
}

/** 列的概况：只有聚合统计；像个人信息的列，样例打码 */
export function profileColumns(columns: string[], rows: Record<string, Cell>[]): ColumnProfile[] {
  return columns.map((column) => {
    let filled = 0;
    let maxLength = 0;
    const values = new Set<string>();
    const formats = new Map<ColumnFormat, number>();
    const samples: string[] = [];
    const personalSamples: string[] = [];
    for (const r of rows) {
      const v = r[column];
      if (isBlank(v)) continue;
      filled++;
      const s = String(v).trim();
      maxLength = Math.max(maxLength, [...s].length);
      if (values.size < 1000) values.add(s);
      const f = formatOf(v);
      formats.set(f, (formats.get(f) ?? 0) + 1);
      if (samples.length < 3 && !samples.includes(s)) samples.push(s);
      if (personalSamples.length < 20) personalSamples.push(s);
    }
    const format = [...formats].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "empty";
    const looksPersonal = nameLooksPersonal(column) || looksPersonalTitle(column) || format === "email" || format === "phone" || samplesLookPersonal(personalSamples);
    const pii: PiiLevel = format === "email" || format === "phone" ? "contact" : "personal";
    return {
      column,
      filled,
      empty: rows.length - filled,
      distinct: values.size,
      format,
      maxLength,
      looksPersonal,
      samples: looksPersonal ? samples.map((s) => String(maskPii({ pii, type: format === "email" ? "email" : format === "phone" ? "phone" : "text" }, s))) : samples.map((s) => s.slice(0, 60)),
    };
  });
}

/** 中日文列名里像个人信息的词（英文的交给 nameLooksPersonal） */
const PERSONAL_TITLE = /(姓名|名字|真实姓名|联系人|收件人|邮箱|电邮|邮件地址|e-?mail|手机|电话|手机号|联系电话|地址|住址|收货地址|生日|出生|身份证|微信|openid|氏名|お名前|名前|メール|電話|携帯|住所|誕生日)/i;
export const looksPersonalTitle = (title: string) => PERSONAL_TITLE.test(title);

// ---------------------------------------------------------------- 映射建议

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[\s_\-·.（）()【】[\]：:／/]+/g, "")
    .trim();

const FORMAT_FITS: Record<string, PropertyDef["type"][]> = {
  email: ["email", "text"],
  phone: ["phone", "text", "identifier"],
  url: ["link", "text"],
  number: ["number", "currency", "percentage", "identifier", "text"],
  currency: ["currency", "number"],
  percent: ["percentage", "number"],
  date: ["date", "datetime", "text"],
  datetime: ["datetime", "date", "text"],
  boolean: ["boolean", "text"],
  text: ["text", "long_text", "identifier", "single_select", "multi_select", "email", "phone", "link"],
  empty: [],
};

/**
 * 简单的映射建议（M2-3 的通用实现提交前顶上）：列名与属性名 / 标题 / 同义词规范化后相同 → high；
 * 互相包含 → medium；再看值的格式能不能放进这个属性的类型，放不进降一档。每个属性只配一列（先到先得、分高的优先）。
 */
export const suggestMapping: MappingSuggester = (columns, type) => {
  const props = type.properties.filter((p) => !p.retired);
  const scored: { column: string; prop: PropertyDef; score: number; reason: string }[] = [];
  for (const c of columns) {
    const cn = norm(c.column);
    if (!cn) continue;
    for (const p of props) {
      const names = [p.name, p.title, ...(p.synonyms ?? [])].map(norm).filter(Boolean);
      let score = 0;
      let reason = "";
      if (names.includes(cn)) (score = 3), (reason = msg("列名与属性的名称相同"));
      else if (names.some((n) => n.length >= 2 && (cn.includes(n) || n.includes(cn)))) (score = 2), (reason = msg("列名包含属性的名称"));
      if (!score) continue;
      const fits = c.format === "empty" || (FORMAT_FITS[c.format] ?? []).includes(p.type);
      if (!fits) (score -= 1), (reason = reason === msg("列名与属性的名称相同") ? msg("列名与属性的名称相同；值的格式和属性类型不太一致") : msg("列名包含属性的名称；值的格式和属性类型不太一致"));
      scored.push({ column: c.column, prop: p, score, reason });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  const usedCols = new Set<string>();
  const usedProps = new Set<string>();
  const pick = new Map<string, (typeof scored)[number]>();
  for (const s of scored) {
    if (usedCols.has(s.column) || usedProps.has(s.prop.name) || s.score < 1) continue;
    usedCols.add(s.column);
    usedProps.add(s.prop.name);
    pick.set(s.column, s);
  }
  return columns.map((c) => {
    const s = pick.get(c.column);
    if (!s) return { column: c.column, property: null, confidence: "low" as const, reason: msg("没有找到对应的属性，先不导入") };
    return { column: c.column, property: s.prop.name, confidence: s.score >= 3 ? ("high" as const) : s.score === 2 ? ("medium" as const) : ("low" as const), reason: s.reason };
  });
};

/** 建议 → 映射（只取有属性的） */
export const mappingOf = (list: MappingSuggestion[]): ImportMapping => Object.fromEntries(list.map((s) => [s.column, s.property]));

// ---------------------------------------------------------------- 脏数据整理

const BOOL_TRUE = new Set(["true", "yes", "y", "1", "是", "对", "有", "✓", "✔", "√", "はい", "on"]);
const BOOL_FALSE = new Set(["false", "no", "n", "0", "否", "不是", "错", "无", "✗", "×", "いいえ", "off"]);

const pad = (n: number) => String(n).padStart(2, "0");
const validYmd = (y: number, m: number, d: number) => {
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1900 || y > 2200) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCMonth() === m - 1 ? `${y}-${pad(m)}-${pad(d)}` : null;
};

/** 日期的几种写法 → YYYY-MM-DD：2026-11-11、2026/11/11、2026.11.11、2026年11月11日、20261111 */
export function parseDate(s: string): string | null {
  const t = s.trim();
  let m = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/.exec(t);
  if (m) return validYmd(+m[1], +m[2], +m[3]);
  m = /^(\d{4})(\d{2})(\d{2})$/.exec(t);
  if (m) return validYmd(+m[1], +m[2], +m[3]);
  return null;
}

/** Excel 的日期序号（1900 日期系统）→ YYYY-MM-DD；只认 1990–2100 之间的 */
export function excelSerialDate(n: number): string | null {
  if (!Number.isFinite(n) || n < 32874 || n > 73051) return null;
  const ms = Math.round((n - 25569) * 86400_000);
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** 时区在某一刻的偏移（分钟） */
function zoneOffset(tz: string, utcMs: number): number {
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(utcMs));
    const get = (k: string) => Number(parts.find((p) => p.type === k)?.value);
    const local = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"), get("second"));
    return Math.round((local - utcMs) / 60_000);
  } catch {
    return 0;
  }
}
const offsetText = (min: number) => (min === 0 ? "Z" : `${min < 0 ? "-" : "+"}${pad(Math.floor(Math.abs(min) / 60))}:${pad(Math.abs(min) % 60)}`);

/** 时间：带时区的 ISO 原样；没带时区的「2026-11-11 10:00」按本体时区 */
export function parseDatetime(s: string, tz: string): string | null {
  const t = s.trim();
  const m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*(Z|[+-]\d{2}:?\d{2})?$/i.exec(t);
  if (!m) return null;
  const ymd = validYmd(+m[1], +m[2], +m[3]);
  if (!ymd || +m[4] > 23 || +m[5] > 59 || +(m[6] ?? 0) > 59) return null;
  const hms = `${pad(+m[4])}:${m[5]}:${pad(+(m[6] ?? 0))}`;
  if (m[7]) return `${ymd}T${hms}${m[7].toUpperCase() === "Z" ? "Z" : m[7].includes(":") ? m[7] : `${m[7].slice(0, 3)}:${m[7].slice(3)}`}`;
  const naive = Date.parse(`${ymd}T${hms}Z`);
  const off = zoneOffset(tz, naive - zoneOffset(tz, naive) * 60_000);
  return `${ymd}T${hms}${offsetText(off)}`;
}

/**
 * 一个单元格 → 属性值（整理脏数据，最终校验交给服务端 normalizeObject）：
 * 空白与「- / N/A / 无」当空；数字去千分位与货币符号；百分号转小数；日期认几种写法与 Excel 序号；
 * 是 / 否；选项按值或标题（不分大小写）对上；多选按逗号、顿号、分号拆；标识与电话里的数字原样当文字。
 * 整理不了的原样返回（由服务端给出「要是数字」之类的错误）。
 */
export function coerceCell(p: Pick<PropertyDef, "type" | "options">, raw: Cell | undefined, tz = "UTC"): unknown {
  if (isBlank(raw ?? null)) return null;
  const s = typeof raw === "string" ? raw.trim() : raw;
  switch (p.type) {
    case "number":
    case "currency":
    case "percentage": {
      if (typeof s === "number") return s;
      const str = String(s);
      const pct = /%$/.test(str);
      let t = str.replace(/%$/, "").replace(MONEY_CHARS, "");
      const neg = /^\(.*\)$/.test(t);
      if (neg) t = t.slice(1, -1);
      if (!NUM.test(t)) return s;
      const n = Number(t) * (neg ? -1 : 1);
      return p.type === "percentage" && pct ? Number((n / 100).toPrecision(12)) : n;
    }
    case "boolean": {
      if (typeof s === "boolean") return s;
      const k = String(s).toLowerCase();
      if (BOOL_TRUE.has(k)) return true;
      if (BOOL_FALSE.has(k)) return false;
      return s;
    }
    case "date": {
      if (typeof s === "number") return excelSerialDate(s) ?? String(s);
      const str = String(s);
      return parseDate(str) ?? parseDate(str.split(/[T\s]/)[0]) ?? str;
    }
    case "datetime": {
      if (typeof s === "number") {
        const d = excelSerialDate(Math.floor(s));
        if (!d) return String(s);
        const secs = Math.round((s - Math.floor(s)) * 86400);
        return parseDatetime(`${d} ${pad(Math.floor(secs / 3600))}:${pad(Math.floor((secs % 3600) / 60))}:${pad(secs % 60)}`, tz) ?? d;
      }
      const str = String(s);
      const date = parseDate(str);
      if (date) return parseDatetime(`${date} 00:00`, tz);
      return parseDatetime(str, tz) ?? str;
    }
    case "single_select": {
      const str = String(s);
      return matchOption(p.options, str) ?? str;
    }
    case "multi_select": {
      const parts = String(s)
        .split(/[,，;；、|]/)
        .map((x) => x.trim())
        .filter(Boolean);
      return parts.map((x) => matchOption(p.options, x) ?? x);
    }
    case "email":
      return String(s).toLowerCase();
    case "phone":
    case "identifier":
    case "text":
    case "long_text":
    case "link":
      return typeof s === "number" ? String(s) : s;
    default:
      return s;
  }
}

function matchOption(options: PropertyDef["options"], v: string): string | null {
  const k = v.trim().toLowerCase();
  const hit = (options ?? []).find((o) => o.value.toLowerCase() === k || (o.label ?? "").toLowerCase() === k);
  return hit ? hit.value : null;
}

/** 一行 → 属性值（按映射；没映射的列丢掉；空值不写，按「没给」处理） */
export function convertRow(row: Record<string, Cell>, mapping: ImportMapping, props: Map<string, PropertyDef>, tz = "UTC"): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [col, prop] of Object.entries(mapping)) {
    if (!prop) continue;
    const p = props.get(prop);
    if (!p) continue;
    const v = coerceCell(p, row[col] ?? null, tz);
    if (v === null || v === undefined || (Array.isArray(v) && !v.length)) continue;
    out[prop] = v;
  }
  return out;
}

// ---------------------------------------------------------------- 映射校验与个人信息

export type MappingIssue = { column?: string; property?: string; code: "unknown_column" | "unknown_property" | "duplicate_property" | "missing_key" | "missing_required" | "nothing_mapped"; message: string; params?: Record<string, string> };

/** 映射本身的问题（导入前就能看出来的）：列不存在、属性不存在、两列映到同一属性、主键 / 必填属性没有列 */
export function mappingIssues(columns: string[], mapping: ImportMapping, t: Pick<ObjectTypeDef, "properties" | "primaryKey">): MappingIssue[] {
  const out: MappingIssue[] = [];
  const props = new Map(t.properties.filter((p) => !p.retired).map((p) => [p.name, p]));
  const seen = new Map<string, string>();
  for (const [col, prop] of Object.entries(mapping)) {
    if (!columns.includes(col)) out.push({ column: col, code: "unknown_column", message: msg("文件里没有列「{column}」"), params: { column: col } });
    if (!prop) continue;
    const p = props.get(prop);
    if (!p) {
      out.push({ column: col, property: prop, code: "unknown_property", message: msg("「{column}」对应的属性「{property}」不存在"), params: { column: col, property: prop } });
      continue;
    }
    if (seen.has(prop)) out.push({ column: col, property: prop, code: "duplicate_property", message: msg("「{a}」和「{b}」都对应到了「{property}」：一个属性只能对应一列"), params: { a: seen.get(prop)!, b: col, property: p.title || p.name } });
    else seen.set(prop, col);
  }
  if (!seen.size) out.push({ code: "nothing_mapped", message: msg("还没有任何一列对应到属性") });
  const auto = t.primaryKey.length === 1 && t.primaryKey[0] === "_auto";
  if (!auto)
    for (const k of t.primaryKey)
      if (!seen.has(k)) out.push({ property: k, code: "missing_key", message: msg("要有一列对应主键「{property}」：按它判断是新增还是更新"), params: { property: props.get(k)?.title || k } });
  for (const p of props.values())
    if (p.required && !seen.has(p.name) && !t.primaryKey.includes(p.name)) out.push({ property: p.name, code: "missing_required", message: msg("必填的「{property}」没有对应的列：新增的行会因为缺它而失败"), params: { property: p.title || p.name } });
  return out;
}

export type PiiColumn = {
  column: string;
  property: string;
  propertyTitle: string;
  /** contact / personal：属性标了个人信息（Agent 只看到打码后的值）；looks：属性没标，但这一列像个人信息（会按原样保存） */
  level: "contact" | "personal" | "looks";
};

/** 要导入的列里哪些是个人信息（映射了的才算；没映射的不保存，不需要同意） */
export function piiColumnsOf(mapping: ImportMapping, t: Pick<ObjectTypeDef, "properties">, profiles: ColumnProfile[]): PiiColumn[] {
  const props = new Map(t.properties.filter((p) => !p.retired).map((p) => [p.name, p]));
  const out: PiiColumn[] = [];
  for (const [col, prop] of Object.entries(mapping)) {
    if (!prop) continue;
    const p = props.get(prop);
    if (!p) continue;
    const prof = profiles.find((x) => x.column === col);
    if (p.pii === "contact" || p.pii === "personal") out.push({ column: col, property: p.name, propertyTitle: p.title || p.name, level: p.pii });
    else if (prof?.looksPersonal) out.push({ column: col, property: p.name, propertyTitle: p.title || p.name, level: "looks" });
  }
  return out;
}

/** 同意书的范围（写进 onto_consents.scope）：上传导入或类型定义；哪个本体、哪个类型、哪些属性 */
export type ConsentScope = {
  kind: "upload_import" | "type";
  ontologyId: string;
  type: string;
  typeTitle: string;
  /** 同意存的属性（个人信息属性 + 看起来像个人信息的属性） */
  properties: string[];
  /** 上传导入：文件名、列、行数、导入记录 id */
  file?: string;
  columns?: string[];
  rows?: number;
  importId?: string;
};

/** 同意书正文（写进 onto_consents.text 的快照，中文源文案 + 参数；界面按语言翻译） */
export type ConsentText = { key: string; params?: Record<string, string | number> }[];

export function consentText(s: ConsentScope, columns: PiiColumn[], ontologyTitle: string): ConsentText {
  const masked = columns.filter((c) => c.level !== "looks").map((c) => `「${c.column}」→「${c.propertyTitle}」`);
  const looks = columns.filter((c) => c.level === "looks").map((c) => `「${c.column}」→「${c.propertyTitle}」`);
  const out: ConsentText = [];
  if (s.kind === "upload_import") out.push({ key: msg("把文件「{file}」的 {rows} 行导入「{type}」"), params: { file: s.file ?? "", rows: s.rows ?? 0, type: s.typeTitle } });
  else out.push({ key: msg("允许「{type}」保存个人信息"), params: { type: s.typeTitle } });
  if (masked.length) out.push({ key: msg("含个人信息的列：{list}"), params: { list: masked.join("、") } });
  if (looks.length) out.push({ key: msg("看起来像个人信息、但对应的属性没标成个人信息的列：{list}。这些值会按原样保存，Agent 能看到原值；要打码，请先在类型里把属性标成个人信息"), params: { list: looks.join("、") } });
  out.push({ key: msg("存在哪里：Kumi 的数据库，本体「{ontology}」里的「{type}」"), params: { ontology: ontologyTitle, type: s.typeTitle } });
  out.push({ key: msg("谁能看：能查看这个本体的工作空间成员；个人信息在界面、导出和 Agent 里都只显示打码后的值") });
  out.push({ key: msg("Agent 只能看到打码后的值（例如 a***@example.com、手机只留后 4 位）") });
  out.push({ key: msg("撤回同意后：这些属性的值立即从全部实例里清掉，Agent 再也看不到；其余业务数据保留") });
  return out;
}
