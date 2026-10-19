// 表格类文件 → 结构化的行（read_attachment、read_reference 共用；spec 2026-10-08-interactive-ui-design.md §16.1 第 8 条）。
// 不需要沙箱：CSV / TSV 按 RFC 4180 解析，XLSX 限量解压（safe-zip.ts）后读 sharedStrings 与工作表 XML，JSON 直接解析。
// 结果是 { columns, rows: [{ 列名: 值 }] }，模型用 $ref 精确引用（`<id>#/rows/3/revenue`）。行数、字节数都有上限，截断时明写。
// 在主进程里同步执行、所有租户共用（安全审计 F-1 / F-2）：解压按实际字节限量，XML 用 indexOf 线性扫描（不用会回溯的正则），整体有时限。
import { strFromU8 } from "fflate";
import { personalColumn } from "../../shared/pii-text.ts";
import { detectTotalRows, evidenceOf, inferDecimal, parseDecimal, resolveTableDecimals, stripNumberText, type ColumnDecimal, type Decimal } from "../../shared/locale-numbers.ts";
import { safeUnzip } from "./safe-zip.ts";
import { decodeText } from "./text-encoding.ts";

/** 一次最多返回的行数（默认）与上限；单次结果的 JSON 字节上限 */
export const TABLE_DEFAULT_ROWS = 200;
export const TABLE_MAX_ROWS = 500;
export const TABLE_MAX_BYTES = 64 * 1024;
/** 列数上限（更多的列丢掉并注明） */
export const TABLE_MAX_COLUMNS = 60;
/** 解析的文件大小上限 */
export const TABLE_MAX_FILE_BYTES = 20 * 1024 * 1024;
const envInt = (k: string, d: number) => {
  const n = Number(process.env[k]);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : d;
};
/** XLSX 里要读的部分（工作簿、关系、共享字符串、工作表）解压后的合计上限：默认是文件上限的 5 倍 */
export const TABLE_MAX_EXPANDED_BYTES = envInt("TABLE_MAX_EXPANDED_BYTES", 5 * TABLE_MAX_FILE_BYTES);
/** 解析一个表格文件的整体时限 */
export const TABLE_PARSE_TIMEOUT_MS = envInt("TABLE_PARSE_TIMEOUT_MS", 15_000);

/** 整体时限：循环里隔一阵查一次钟，过了就报错（同步解析没法从外面打断） */
type Deadline = () => void;
function deadlineOf(timeoutMs: number): Deadline {
  const end = Date.now() + timeoutMs;
  let n = 0;
  return () => {
    if ((++n & 255) === 0 && Date.now() > end) throw new Error(`表格解析超时（超过 ${Math.round(timeoutMs / 1000)} 秒）：文件太大或格式异常`);
  };
}

export type TableFormat = "csv" | "tsv" | "xlsx" | "json";
export type Cell = string | number | boolean | null;
/**
 * decimals：每列文字形式的数按什么小数点读（shared/locale-numbers.ts 整列推断，拿不准的参考别的列）；
 * ambiguous：拿不准的列（只有「1.234」这种两种读法都通的值）——不自动转换、不算统计，要问用户
 */
export type ParsedTable = { columns: string[]; rows: Record<string, Cell>[]; sheet?: string; sheets?: string[]; decimals?: Record<string, Decimal | null>; ambiguous?: { column: string; example: string }[] };

/** 按文件名 / 类型判断是哪种表格文件；不是返回 null */
export function tableFormatOf(f: { name: string; mimeType: string }): TableFormat | null {
  const name = f.name.toLowerCase();
  const mime = f.mimeType.toLowerCase();
  if (name.endsWith(".tsv") || mime.includes("tab-separated")) return "tsv";
  if (name.endsWith(".csv") || mime === "text/csv" || mime === "application/csv") return "csv";
  if (name.endsWith(".xlsx") || mime.includes("spreadsheetml.sheet")) return "xlsx";
  if (name.endsWith(".json") || mime === "application/json") return "json";
  return null;
}

/** 单元格文字：去掉首尾空白，空的当 null（转不转成数字按整列定，见 numberColumns） */
function cellText(s: string): Cell {
  const t = s.trim();
  return t === "" ? null : t;
}

const PLAIN_NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

/** XLSX 数字格子（t="n"）里存的值：总是「.」作小数的纯数字 */
function cellValue(s: string): Cell {
  const t = s.trim();
  if (t === "") return null;
  return PLAIN_NUMBER.test(t) && t.length <= 17 ? Number(t) : t;
}

/**
 * 按整列推断小数点（审计 2026-10-17 第 2 项：「1.234」在德 / 西 / 葡 / 印尼的表里是一千二百三十四），再把文字形式的数转成数字：
 * - 「.」作小数的列（以及没有分隔符的列）：和以前一样，只转纯数字（不带千分位、货币符号；"1,234"、"12%" 原样，核对时也认得）；
 * - 「,」作小数的列：不带币种、百分号的数（「12,5」「1.234,56」「-3.500」）都转成数字；
 * - 拿不准的列：只转没有歧义的数，「1.234」原样留着，记进 ambiguous。
 * convert = false 时只推断（XLSX：格子本来就分数字和文字）。
 */
function numberColumns(table: ParsedTable, convert: boolean): ParsedTable {
  const raw = Object.fromEntries(table.columns.map((c) => [c, inferDecimal(table.rows.map((r) => r[c]).filter((v): v is string => typeof v === "string"))])) as Record<string, ColumnDecimal>;
  const cols = resolveTableDecimals(raw);
  const decimals: Record<string, Decimal | null> = {};
  const ambiguous: { column: string; example: string }[] = [];
  for (const c of table.columns) {
    decimals[c] = cols[c].decimal;
    if (cols[c].ambiguous) ambiguous.push({ column: c, example: cols[c].example ?? "" });
  }
  if (convert)
    for (const r of table.rows)
      for (const c of table.columns) {
        const v = r[c];
        if (typeof v !== "string") continue;
        const d = cols[c];
        if (d.decimal === ",") {
          const m = /^(-|−)?\s*([\d.,' \u00a0\u202f\u2009]+)$/.exec(v);
          const n = m ? parseDecimal(m[2], ",") : null;
          if (n && m![2].replace(/\D/g, "").length <= 17) r[c] = m![1] ? -n.value : n.value;
        } else if (PLAIN_NUMBER.test(v) && v.length <= 17 && !(d.ambiguous && evidenceOf(v.replace(/^-/, "")) === "ambiguous")) r[c] = Number(v);
      }
  return { ...table, decimals, ...(ambiguous.length ? { ambiguous } : {}) };
}

/** RFC 4180：引号包起来的字段可以有分隔符、换行、"" 转义 */
export function parseDelimited(text: string, delimiter: string, tick?: Deadline): string[][] {
  const out: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < s.length; i++) {
    if (tick && (i & 255) === 0) tick();
    const c = s[i];
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') (field += '"'), i++;
        else quoted = false;
      } else field += c;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === delimiter) row.push(field), (field = "");
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(field), out.push(row), (row = []), (field = "");
    } else field += c;
  }
  if (field !== "" || row.length) row.push(field), out.push(row);
  return out.filter((r) => r.some((x) => x.trim() !== ""));
}

/** 第一行是表头：空的叫「列 N」，重名的加 _2、_3 */
function headerOf(cells: unknown[]): string[] {
  const seen = new Map<string, number>();
  return cells.slice(0, TABLE_MAX_COLUMNS).map((c, i) => {
    let name = String(c ?? "").trim() || `col_${i + 1}`;
    const n = (seen.get(name) ?? 0) + 1;
    seen.set(name, n);
    if (n > 1) name = `${name}_${n}`;
    return name;
  });
}

function fromMatrix(m: Cell[][]): ParsedTable {
  const [head = [], ...body] = m;
  const columns = headerOf(head);
  const rows = body.map((r) => Object.fromEntries(columns.map((c, i) => [c, r[i] ?? null])) as Record<string, Cell>);
  return { columns, rows };
}

// ---------------------------------------------------------------- XLSX

const XML_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unxml = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) =>
    e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : (XML_ENTITIES[e] ?? m),
  );
const isWordChar = (c: number) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;

/**
 * 线性扫描 `<tag …>内容</tag>` 与 `<tag …/>`（tag 后面紧跟的不能是字母数字，同正则的 `\b`）。
 * 不用 `/<row\b[^>]*>([\s\S]*?)<\/row>/g` 这类正则：只有开头没有结尾时，每个开头都要扫到文件末尾，耗时随长度平方增长（审计 F-2）。
 * 这里某个开头找不到结尾时，后面的开头也不可能找到，记下来不再找；开头标签没写完（没有 >）直接结束。
 */
function eachElement(xml: string, tag: string, fn: (attrs: string, inner: string) => void, tick?: Deadline) {
  const open = `<${tag}`;
  const close = `</${tag}>`;
  let i = 0;
  let noClose = false;
  for (;;) {
    tick?.();
    const s = xml.indexOf(open, i);
    if (s < 0) return;
    const a = s + open.length;
    if (a < xml.length && isWordChar(xml.charCodeAt(a))) {
      i = a;
      continue;
    }
    const gt = xml.indexOf(">", a);
    if (gt < 0) return;
    if (gt > a && xml.charCodeAt(gt - 1) === 47 /* / */) {
      fn(xml.slice(a, gt - 1), "");
      i = gt + 1;
      continue;
    }
    const e = noClose ? -1 : xml.indexOf(close, gt + 1);
    if (e < 0) {
      noClose = true;
      i = gt + 1;
      continue;
    }
    fn(xml.slice(a, gt), xml.slice(gt + 1, e));
    i = e + close.length;
  }
}

/** 线性扫描开头标签 `<tag …>`，回调拿到整个标签文字（属性用小正则在这一段里取） */
function eachOpenTag(xml: string, tag: string, fn: (tagText: string) => void) {
  const open = `<${tag}`;
  let i = 0;
  for (;;) {
    const s = xml.indexOf(open, i);
    if (s < 0) return;
    const a = s + open.length;
    if (a < xml.length && isWordChar(xml.charCodeAt(a))) {
      i = a;
      continue;
    }
    const gt = xml.indexOf(">", a);
    if (gt < 0) return;
    fn(xml.slice(s, gt + 1));
    i = gt + 1;
  }
}

/** 第一个 <v>…</v> 的内容；没有返回 undefined */
function firstValue(inner: string): string | undefined {
  const s = inner.indexOf("<v>");
  if (s < 0) return undefined;
  const e = inner.indexOf("</v>", s + 3);
  return e < 0 ? undefined : inner.slice(s + 3, e);
}

/** <si> / <is> 里所有 <t> 的文字（富文本有多段） */
function textRuns(xml: string): string {
  let out = "";
  eachElement(xml, "t", (_, inner) => (out += unxml(inner)));
  return out;
}

/** "BC12" → 列序号 54（从 0 开始） */
function columnIndex(ref: string): number {
  const letters = /^[A-Z]+/.exec(ref)?.[0] ?? "A";
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

// ---------------------------------------------------------------- 日期格式（numFmt）

/** 内置的日期 / 时间格式编号（ECMA-376 18.8.30；27–36、50–58 是东亚版本的日期格式） */
const BUILTIN_DATE_FMTS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
const BUILTIN_TIME_FMTS = new Set([18, 19, 20, 21, 45, 46, 47]);

/**
 * 自定义格式（「yyyy/mm/dd」「[$-ko-KR]yyyy"년" m"월" d"일"」）是不是日期：去掉引号里的文字、转义、[…] 里的区域与颜色后，
 * 有年 / 日，或者有月却没有时分秒（「mm:ss」里的 m 是分）。time：带时刻
 */
export function dateFormatKind(code: string): "date" | "datetime" | "time" | null {
  const c = code.replace(/"[^"]*"/g, "").replace(/\\./g, "").replace(/\[[^\]]*\]/g, "").replace(/_.|\*./g, "");
  const s = c.split(";")[0];
  if (/general/i.test(s)) return null;
  const date = /[yd]/i.test(s) || (/m/i.test(s) && !/[hs]/i.test(s));
  const time = /[hs]/i.test(s);
  return date && time ? "datetime" : date ? "date" : time ? "time" : null;
}

/** 样式（cellXfs 的序号）→ 日期 / 日期时间；不是日期格式的不在里面 */
function dateStyles(stylesXml: string): Map<number, "date" | "datetime"> {
  const custom = new Map<number, string>();
  eachOpenTag(stylesXml, "numFmt", (t) => {
    const id = Number(/\bnumFmtId="(\d+)"/.exec(t)?.[1]);
    const code = /\bformatCode="([^"]*)"/.exec(t)?.[1];
    if (Number.isFinite(id) && code !== undefined) custom.set(id, unxml(code));
  });
  const out = new Map<number, "date" | "datetime">();
  let xfs = "";
  eachElement(stylesXml, "cellXfs", (_, inner) => (xfs ||= inner));
  let i = 0;
  eachOpenTag(xfs, "xf", (t) => {
    const id = Number(/\bnumFmtId="(\d+)"/.exec(t)?.[1] ?? 0);
    const code = custom.get(id);
    const kind = code !== undefined ? dateFormatKind(code) : BUILTIN_DATE_FMTS.has(id) ? (BUILTIN_TIME_FMTS.has(id) ? "datetime" : "date") : null;
    if (kind === "date" || kind === "datetime") out.set(i, kind);
    i++;
  });
  return out;
}

const pad2 = (n: number) => String(n).padStart(2, "0");
/** 日期序号 → 「YYYY-MM-DD」或「YYYY-MM-DD HH:MM[:SS]」（1904 日期系统多 1462 天） */
function serialText(n: number, kind: "date" | "datetime", date1904: boolean): string | null {
  if (!Number.isFinite(n) || n < 1 || n > 2958465) return null;
  const days = Math.floor(n) + (date1904 ? 1462 : 0);
  const d = new Date(Math.round((days - 25569) * 86400000));
  const ymd = d.toISOString().slice(0, 10);
  const secs = Math.round((n - Math.floor(n)) * 86400);
  if (kind === "date" && !secs) return ymd;
  const hms = `${pad2(Math.floor(secs / 3600) % 24)}:${pad2(Math.floor((secs % 3600) / 60))}`;
  return `${ymd} ${hms}${secs % 60 ? `:${pad2(secs % 60)}` : ""}`;
}

/** 只解压要读的部分（xl/ 下的 .xml 与 .rels），条目数与解压后大小都限量；超了报「文件太大或格式异常」 */
const XLSX_PART = (f: { name: string }) => f.name.startsWith("xl/") && (f.name.endsWith(".xml") || f.name.endsWith(".rels"));

export function parseXlsx(bytes: Uint8Array, sheet?: string, o: { timeoutMs?: number } = {}): ParsedTable {
  const tick = deadlineOf(o.timeoutMs ?? TABLE_PARSE_TIMEOUT_MS);
  const files = safeUnzip(bytes, { filter: XLSX_PART, maxEntryBytes: TABLE_MAX_EXPANDED_BYTES, maxTotalBytes: TABLE_MAX_EXPANDED_BYTES });
  const read = (p: string) => (Object.hasOwn(files, p) ? strFromU8(files[p]) : "");
  const workbook = read("xl/workbook.xml");
  if (!workbook) throw new Error("不是有效的 XLSX 文件");
  const rels = new Map<string, string>();
  eachOpenTag(read("xl/_rels/workbook.xml.rels"), "Relationship", (t) => rels.set(/\bId="([^"]+)"/.exec(t)?.[1] ?? "", /\bTarget="([^"]+)"/.exec(t)?.[1] ?? ""));
  const sheets: { name: string; target: string }[] = [];
  eachOpenTag(workbook, "sheet", (t) => sheets.push({ name: unxml(/\bname="([^"]*)"/.exec(t)?.[1] ?? ""), target: rels.get(/\br:id="([^"]+)"/.exec(t)?.[1] ?? "") ?? "" }));
  if (!sheets.length) throw new Error("XLSX 里没有工作表");
  const pick = sheet === undefined ? sheets[0] : sheets.find((s) => s.name === sheet);
  if (!pick) throw new Error(`没有名为「${sheet}」的工作表。工作表：${sheets.map((s) => s.name).join("、")}`);
  const path = pick.target.startsWith("/") ? pick.target.slice(1) : `xl/${pick.target.replace(/^\.\//, "")}`;
  const xml = read(path);
  const shared: string[] = [];
  eachElement(read("xl/sharedStrings.xml"), "si", (_, inner) => shared.push(textRuns(inner)), tick);
  // 设了日期格式的数字格子（Excel 里的日期本质是序号 45566）：按格式转成日期文字，不看列名（审计 #85）
  const dates = dateStyles(read("xl/styles.xml"));
  const date1904 = /\bdate1904="(?:1|true)"/.test(workbook);
  const matrix: Cell[][] = [];
  eachElement(
    xml,
    "row",
    (_, rowXml) => {
      const row: Cell[] = [];
      eachElement(rowXml, "c", (attrs, inner) => {
        const ref = /\br="([A-Z]+\d+)"/.exec(attrs)?.[1];
        const idx = ref ? columnIndex(ref) : row.length;
        if (idx >= TABLE_MAX_COLUMNS) return;
        const type = /\bt="([^"]+)"/.exec(attrs)?.[1] ?? "n";
        const v = firstValue(inner);
        let value: Cell = null;
        if (type === "s") value = v !== undefined ? (shared[Number(v)] ?? null) : null;
        else if (type === "inlineStr") value = textRuns(inner);
        else if (type === "b") value = v === "1";
        else if (type === "str" || type === "e") value = v !== undefined ? unxml(v) : null;
        else {
          value = v !== undefined ? cellValue(unxml(v)) : null;
          const style = dates.size ? dates.get(Number(/\bs="(\d+)"/.exec(attrs)?.[1] ?? -1)) : undefined;
          if (style && typeof value === "number") value = serialText(value, style, date1904) ?? value;
        }
        while (row.length < idx) row.push(null);
        row[idx] = typeof value === "string" ? (value.trim() === "" ? null : value) : value;
      });
      if (row.some((x) => x !== null && x !== "")) matrix.push(row);
    },
    tick,
  );
  return { ...fromMatrix(matrix), sheet: pick.name, ...(sheets.length > 1 ? { sheets: sheets.map((s) => s.name) } : {}) };
}

// ---------------------------------------------------------------- JSON

/** JSON：对象数组直接当行；对象里第一个「对象数组」属性当行；其余（标量、嵌套对象）返回 null，由调用方原样给出 */
function jsonTable(v: unknown): (ParsedTable & { path: string }) | null {
  const isRows = (x: unknown): x is Record<string, unknown>[] => Array.isArray(x) && x.length > 0 && x.every((r) => r && typeof r === "object" && !Array.isArray(r));
  let rows: Record<string, unknown>[] | null = null;
  let path = "";
  if (isRows(v)) rows = v;
  else if (v && typeof v === "object" && !Array.isArray(v))
    for (const [k, x] of Object.entries(v))
      if (isRows(x)) {
        rows = x;
        path = `/${k.replace(/~/g, "~0").replace(/\//g, "~1")}`;
        break;
      }
  if (!rows) return null;
  const columns: string[] = [];
  for (const r of rows) for (const k of Object.keys(r)) if (!columns.includes(k) && columns.length < TABLE_MAX_COLUMNS) columns.push(k);
  const cell = (x: unknown): Cell => (x === undefined ? null : x === null || typeof x === "string" || typeof x === "number" || typeof x === "boolean" ? x : JSON.stringify(x));
  return { columns, rows: rows.map((r) => Object.fromEntries(columns.map((c) => [c, cell(r[c])]))), path };
}

// ---------------------------------------------------------------- 入口

export type TableResult =
  | { type: "table"; columns: string[]; rows: Record<string, Cell>[]; totalRows: number; columnStats?: Record<string, ColumnStat>; statsNote?: string; totalRowsInFile?: number[]; numberFormatNote?: string; valueCounts?: Record<string, Record<string, number>>; offset: number; truncated: boolean; note?: string; sheet?: string; sheets?: string[]; droppedColumns?: number }
  | { type: "json"; value: unknown; truncated: boolean; note?: string };

/**
 * 解析表格类文件并取一页行（offset 起，limit 行，默认 200、最多 500），再按 64 KB 收紧。截断时 truncated=true，note 写明怎么继续读。
 * JSON 不是表格形状时返回 { type: "json", value }（超过 64 KB 截断成文字并注明）。
 */
export function readTable(file: { name: string; mimeType: string; bytes: Uint8Array }, o: { sheet?: string; offset?: number; limit?: number } = {}): TableResult {
  return pageOfParsed(parseTableFile(file, o), o);
}

export type ParsedTableFile = { type: "table"; table: ParsedTable; rawColumns: number } | { type: "json"; result: TableResult };

/** 已经解析好的表格取一页（与 readTable 同样的结果）：要连着读很多页的（本体建模读整张表）只解析一次 */
export function pageOfParsed(parsed: ParsedTableFile, o: { offset?: number; limit?: number } = {}): TableResult {
  if (parsed.type === "json") return parsed.result;
  return pageOf(parsed.table, parsed.rawColumns, o);
}

/**
 * 整个表格解析出来（不分页、不按字节收紧）：上传导入（server/ontology/import.ts）要读全部行。
 * JSON 不是表格形状时 type: "json"（readTable 原样给出）。
 */
export function parseTableFile(file: { name: string; mimeType: string; bytes: Uint8Array }, o: { sheet?: string; timeoutMs?: number } = {}): ParsedTableFile {
  const format = tableFormatOf(file);
  if (!format) throw new Error("不是表格类文件（CSV / TSV / XLSX / JSON）");
  if (file.bytes.length > TABLE_MAX_FILE_BYTES) throw new Error(`文件超过 ${TABLE_MAX_FILE_BYTES / 1024 / 1024} MB，没法直接解析`);
  let table: ParsedTable;
  let rawColumns = 0;
  if (format === "json") {
    let value: unknown;
    try {
      value = JSON.parse(Buffer.from(file.bytes).toString("utf8").replace(/^﻿/, ""));
    } catch (e) {
      throw new Error(`JSON 解析失败：${(e as Error).message}`);
    }
    const t = jsonTable(value);
    if (!t) {
      const text = JSON.stringify(value);
      if (text.length <= TABLE_MAX_BYTES) return { type: "json", result: { type: "json", value, truncated: false } };
      return { type: "json", result: { type: "json", value: text.slice(0, TABLE_MAX_BYTES), truncated: true, note: `内容超过 ${TABLE_MAX_BYTES / 1024} KB，这里只有开头一段（文字形式）` } };
    }
    table = t;
  } else if (format === "xlsx") {
    table = numberColumns(parseXlsx(file.bytes, o.sheet, o), false);
  } else {
    // 编码按内容认（UTF-8 / UTF-16 / GBK / Shift_JIS / CP949 / Windows-1252…，server/engine/text-encoding.ts）
    const text = decodeText(file.bytes);
    const tick = deadlineOf(o.timeoutMs ?? TABLE_PARSE_TIMEOUT_MS);
    const m = parseDelimited(text, format === "tsv" ? "\t" : text.split(/\r?\n/, 1)[0].split(";").length > text.split(/\r?\n/, 1)[0].split(",").length ? ";" : ",", tick);
    rawColumns = m[0]?.length ?? 0;
    table = numberColumns(fromMatrix(m.map((r) => r.map(cellText))), true);
  }
  return { type: "table", table, rawColumns };
}

/** 分类计数只给取值种类少的列：种类 ≤ 这个数，且不超过行数的一半（每行都不同的列——姓名、编号——没有意义） */
const COUNT_MAX_VALUES = 12;

/**
 * 全表（不只是这一页）的分类计数：{ 列名: { 取值: 行数 } }。只算文字 / 布尔取值的列；列名像个人信息的（手机、邮箱、证件号…，
 * shared/pii-text.ts personalColumn）一律不算，免得把原值带出去。没有这样的列返回 undefined。
 */
function valueCountsOf(table: ParsedTable, totals: ReadonlySet<number> = new Set()): Record<string, Record<string, number>> | undefined {
  const total = table.rows.length - totals.size;
  if (total < 2) return undefined;
  const out: Record<string, Record<string, number>> = {};
  for (const col of table.columns) {
    if (personalColumn(col)) continue;
    const counts = new Map<string, number>();
    let ok = true;
    for (let i = 0; i < table.rows.length; i++) {
      if (totals.has(i)) continue;
      const v = table.rows[i][col];
      if (v === null || v === undefined || v === "") continue;
      if (typeof v !== "string" && typeof v !== "boolean") {
        ok = false;
        break;
      }
      const k = String(v);
      counts.set(k, (counts.get(k) ?? 0) + 1);
      if (counts.size > COUNT_MAX_VALUES) {
        ok = false;
        break;
      }
    }
    if (!ok || !counts.size || counts.size > Math.floor(total / 2)) continue;
    out[col] = Object.fromEntries(counts);
  }
  return Object.keys(out).length ? out : undefined;
}

// ---------------------------------------------------------------- 数值列统计（全表）

/** 一个数值列的全表统计：count 是参与统计的数字个数；blank 空格子数；skipped 不是数字、没算进去的格子数 */
export type ColumnStat = { count: number; sum: number; avg: number; min: number; max: number; blank?: number; skipped?: number };

const DECIMAL = /^(\d+)(?:\.(\d+))?$/;
/** 一位小数精度上限：再多的位数（浮点噪声）四舍五入掉 */
const MAX_DECIMALS = 10;

/** 精确的十进制数：digits 是去掉小数点后的整数，scale 是小数位数（value = digits / 10^scale） */
type Dec = { digits: bigint; scale: number };

/**
 * 格子 → 精确十进制数；不是数字返回 null（日期、百分比、编号以外的文字都不算）。
 * 认得前后的币种符号 / 代码（$ € ¥ R$ Rp ₫ ₩ CHF 元 円…）、各地的千分位与小数点、负号（- / − / 括号记账写法）。
 * decimal：这一列的小数点（整列推断的结果）；不给时只有一种读法的照读，「1.234」「1,234」这种按「.」作小数。
 */
export function numericCell(v: Cell, decimal?: Decimal | null): Dec | null {
  if (typeof v === "number") {
    if (!Number.isFinite(v)) return null;
    // 浮点噪声（0.1 + 0.2 存成 0.30000000000000004）按 15 位有效数字收掉，再按十进制读
    const s = Number(v.toPrecision(15)).toLocaleString("en-US", { useGrouping: false, maximumFractionDigits: MAX_DECIMALS });
    return numericCell(s);
  }
  if (typeof v !== "string") return null;
  let t = v.normalize("NFKC").trim().replace(/\s+/g, " ");
  if (!t || t.length > 40) return null;
  let neg = false;
  if (/^\(.*\)$/.test(t)) (neg = true), (t = t.slice(1, -1).trim());
  if (/^[-−]/.test(t)) (neg = !neg), (t = t.slice(1).trim());
  else if (t.startsWith("+")) t = t.slice(1).trim();
  if (/^[-−]/.test(t.replace(/^\D{1,4}?\s*(?=[-−])/, ""))) {
    // 「$-12」「€ −3,5」：币种在负号前面
    neg = !neg;
    t = t.replace(/[-−]/, "");
  }
  if (/[%％]/.test(t)) return null;
  const core = stripNumberText(t);
  if (core === null) return null;
  const r = parseDecimal(core, decimal);
  if (!r) return null;
  // 去掉千分位、小数点统一成「.」，再按十进制精确读
  const canon = core.replace(r.decimal === "," ? /[.' ]/g : /[,' ]/g, "").replace(",", ".");
  const m = DECIMAL.exec(canon.startsWith(".") ? `0${canon}` : canon);
  if (!m) return null;
  let frac = (m[2] ?? "").replace(/0+$/, "");
  let digits = BigInt(m[1] + frac);
  if (frac.length > MAX_DECIMALS) {
    // 四舍五入到 MAX_DECIMALS 位
    const cut = frac.length - MAX_DECIMALS;
    const p = 10n ** BigInt(cut);
    digits = (digits + p / 2n) / p;
    frac = frac.slice(0, MAX_DECIMALS);
  }
  return { digits: neg ? -digits : digits, scale: frac.length };
}

const decNumber = (digits: bigint, scale: number): number => Number(digits) / 10 ** scale;
const rescale = (d: Dec, scale: number): bigint => d.digits * 10n ** BigInt(scale - d.scale);

/** 一列算不算数值列：非空格子里至少 80% 是数字（混着「—」「待定」这类的也算，不是数字的格子不算进去、写明个数） */
const NUMERIC_SHARE = 0.8;

/**
 * 全表（不只是这一页）的数值列统计：{ 列名: { count, sum, avg, min, max } }。合计用十进制精确加（0.1 + 0.2 = 0.3），
 * 认得千分位、币种符号、负数；个人信息列（手机、证件号…）不算。没有数值列返回 undefined。
 */
export function columnStatsOf(table: ParsedTable, totals: ReadonlySet<number> = totalRowsOf(table)): Record<string, ColumnStat> | undefined {
  if (!table.rows.length) return undefined;
  const out: Record<string, ColumnStat> = {};
  const unsure = new Set((table.ambiguous ?? []).map((a) => a.column));
  for (const col of table.columns) {
    // 个人信息列不算；小数点拿不准的列不算（算出来可能差 1000 倍），结果里写明要问用户
    if (personalColumn(col) || unsure.has(col)) continue;
    const nums: Dec[] = [];
    let blank = 0;
    let skipped = 0;
    for (let i = 0; i < table.rows.length; i++) {
      // 表里自带的合计行不算（不然合计翻倍）
      if (totals.has(i)) continue;
      const v = table.rows[i][col];
      if (v === null || v === undefined || (typeof v === "string" && v.trim() === "")) {
        blank++;
        continue;
      }
      const d = numericCell(v, table.decimals?.[col]);
      if (d) nums.push(d);
      else skipped++;
    }
    if (!nums.length || nums.length < (nums.length + skipped) * NUMERIC_SHARE) continue;
    const scale = Math.max(...nums.map((d) => d.scale));
    let sum = 0n;
    let min = rescale(nums[0], scale);
    let max = min;
    for (const d of nums) {
      const x = rescale(d, scale);
      sum += x;
      if (x < min) min = x;
      if (x > max) max = x;
    }
    // 平均：精确商再按 (小数位 + 2) 位四舍五入（至少 2 位）
    const avgScale = Math.max(2, scale + 2);
    const q = sum * 10n ** BigInt(avgScale - scale) * 2n;
    const n = BigInt(nums.length);
    const avg = (q / n + (q / n >= 0n ? 1n : -1n)) / 2n;
    out[col] = {
      count: nums.length,
      sum: decNumber(sum, scale),
      avg: decNumber(avg, avgScale),
      min: decNumber(min, scale),
      max: decNumber(max, scale),
      ...(blank ? { blank } : {}),
      ...(skipped ? { skipped } : {}),
    };
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * 表里自带的合计行（下标）：结构判断（首行 / 末行的数等于其余行之和、维度列为空）加各语言的「合计」关键词，shared/locale-numbers.ts。
 * 数按这一列推断的小数点读；小数点拿不准的列不参与判断。
 */
export function totalRowsOf(table: ParsedTable): Set<number> {
  const unsure = new Set((table.ambiguous ?? []).map((a) => a.column));
  const num = (c: string, v: unknown) => {
    if (unsure.has(c) || (typeof v !== "string" && typeof v !== "number")) return null;
    const d = numericCell(v, table.decimals?.[c]);
    return d ? Number(d.digits) / 10 ** d.scale : null;
  };
  return new Set(detectTotalRows(table.columns, table.rows, num));
}

/** 写给模型的统计说明：统计永远是全表；只读了一页时明写这一页的行加起来不是全表合计；表里自带合计行、小数点拿不准的列都写明 */
function statsNote(total: number, partial: boolean, totals: number[] = []): string {
  return (
    `columnStats 是全表 ${total} 行的数值列统计（count 个数字的 sum 合计、avg 平均、min、max；空格子和不是数字的格子不算，个数见 blank / skipped）。` +
    (totals.length ? `第 ${totals.map((i) => i + 1).join("、")} 个数据行是表里自带的合计行（totalRowsInFile），统计没算它。` : "") +
    "回答里的合计、平均、最大、最小直接用这里的数，不要自己把行加起来" +
    (partial ? `；rows 只是其中一部分，把这些行加起来不是全表合计，说部分数时要写明是哪几行。` : "。")
  );
}

/** 小数点拿不准的列：写给模型，回答前先问用户（不猜） */
function numberFormatNote(ambiguous: { column: string; example: string }[]): string {
  const cols = ambiguous.map((a) => (a.example ? `「${a.column}」（例如「${a.example}」）` : `「${a.column}」`)).join("、");
  // i18n-ignore：给模型看的说明
  return `${cols}的数字写法分不清：「1.234」可能是 1.234，也可能是用「.」分千位的 1234，所以没有算统计。要用这一列的数时，先用 ask_user 问用户小数点是「.」还是「,」，不要自己猜。`;
}

function pageOf(table: ParsedTable, rawColumns: number, o: { offset?: number; limit?: number }): TableResult {
  const total = table.rows.length;
  const offset = Math.min(Math.max(0, Math.floor(Number(o.offset) || 0)), total);
  const limit = Math.min(Math.max(1, Math.floor(Number(o.limit) || TABLE_DEFAULT_ROWS)), TABLE_MAX_ROWS);
  let rows = table.rows.slice(offset, offset + limit);
  // 按字节再收紧：一行一行加，超过上限就停
  let bytes = JSON.stringify(table.columns).length;
  for (let i = 0; i < rows.length; i++) {
    bytes += JSON.stringify(rows[i]).length + 1;
    if (bytes > TABLE_MAX_BYTES) {
      rows = rows.slice(0, Math.max(1, i));
      break;
    }
  }
  const end = offset + rows.length;
  const truncated = offset > 0 || end < total;
  const dropped = Math.max(0, rawColumns - table.columns.length);
  const notes: string[] = [];
  if (end < total) notes.push(`只返回了第 ${offset + 1}–${end} 行（共 ${total} 行），用 offset=${end} 继续读`);
  else if (offset > 0) notes.push(`这是第 ${offset + 1}–${end} 行（共 ${total} 行）`);
  if (dropped) notes.push(`列太多，只保留了前 ${TABLE_MAX_COLUMNS} 列`);
  if (table.sheets) notes.push(`这是工作表「${table.sheet}」；其他工作表用 sheet 参数读`);
  const totals = totalRowsOf(table);
  const counts = valueCountsOf(table, totals);
  const stats = columnStatsOf(table, totals);
  const totalList = [...totals];
  return {
    type: "table",
    columns: table.columns,
    totalRows: total,
    // 全表的数值列统计（合计 / 平均 / 最大 / 最小）排在行前面：模型心算几十个数常加错（稳定性审查 I2：13 行合计 25467 答成 24646）
    ...(stats ? { columnStats: stats, statsNote: statsNote(total, end - offset < total, totalList) } : {}),
    ...(totalList.length && stats ? { totalRowsInFile: totalList.map((i) => i + 1) } : {}),
    ...(table.ambiguous ? { numberFormatNote: numberFormatNote(table.ambiguous) } : {}),
    // 全表的分类计数排在行前面：问「有几个金卡」时模型直接读数，不用自己在几十行里数（门槛 I07：deepseek 把 5 个数成 6 个）
    ...(counts ? { valueCounts: counts } : {}),
    rows,
    offset,
    truncated,
    ...(notes.length ? { note: notes.join("；") } : {}),
    ...(table.sheet ? { sheet: table.sheet } : {}),
    ...(table.sheets ? { sheets: table.sheets } : {}),
    ...(dropped ? { droppedColumns: dropped } : {}),
  };
}

/**
 * 内联的表格附件 / @ 的表格文件附一行全表统计（稳定性审查 I2：原文内联进消息时模型会自己把行加起来、加错）。
 * 返回给模型看的一行文字，与给运行保护核对用的统计（与 readTable 结果同形：name、totalRows、columnStats、valueCounts）；不是表格、解析不了或没有数值列返回 null。
 */
export function inlineTableStats(
  file: { name: string; mimeType: string; bytes: Uint8Array },
  o: { parsed?: ParsedTableFile; /** 打了码的个人信息列（决策服务判的，WP3）：不算统计，免得最小 / 最大把原值带出去 */ exclude?: ReadonlySet<string> } = {},
): { text: string; result: { name: string; totalRows: number; columnStats: Record<string, ColumnStat>; valueCounts?: Record<string, Record<string, number>> } } | null {
  if (!tableFormatOf(file)) return null;
  let parsed: ReturnType<typeof parseTableFile>;
  try {
    parsed = o.parsed ?? parseTableFile(file);
  } catch {
    return null;
  }
  if (parsed.type !== "table") return null;
  const totals = totalRowsOf(parsed.table);
  const keep = o.exclude?.size ? { ...parsed.table, columns: parsed.table.columns.filter((c) => !o.exclude!.has(c)) } : parsed.table;
  const stats = columnStatsOf(keep, totals);
  if (!stats) return null;
  const total = parsed.table.rows.length;
  const counts = valueCountsOf(keep, totals);
  const cols = Object.entries(stats).slice(0, 20).map(([c, s]) => `${c}：合计 ${s.sum}，平均 ${s.avg}，最小 ${s.min}，最大 ${s.max}（${s.count} 个数字）`);
  // 表里自带的合计行没算进统计、小数点拿不准的列没算：写明（审计 2026-10-17 第 2 项）
  const extra = [...(totals.size ? [`第 ${[...totals].map((i) => i + 1).join("、")} 个数据行是表里自带的合计行，没算进去`] : []), ...(parsed.table.ambiguous ? [numberFormatNote(parsed.table.ambiguous)] : [])];
  // i18n-ignore：给模型看的说明
  const text = `（全表 ${total} 行的数值列统计——${cols.join("；")}。${extra.length ? `${extra.join("；")}。` : ""}回答里的合计、平均直接用这些数，不要自己把行加起来）`;
  return { text, result: { name: file.name, totalRows: total, columnStats: stats, ...(counts ? { valueCounts: counts } : {}) } };
}
