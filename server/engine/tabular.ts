// 表格类文件 → 结构化的行（read_attachment、read_reference 共用；spec 2026-10-08-interactive-ui-design.md §16.1 第 8 条）。
// 不需要沙箱：CSV / TSV 按 RFC 4180 解析，XLSX 用 fflate 解压后读 sharedStrings 与工作表 XML，JSON 直接解析。
// 结果是 { columns, rows: [{ 列名: 值 }] }，模型用 $ref 精确引用（`<id>#/rows/3/revenue`）。行数、字节数都有上限，截断时明写。
import { unzipSync, strFromU8 } from "fflate";
import { personalColumn } from "../../shared/pii-text.ts";

/** 一次最多返回的行数（默认）与上限；单次结果的 JSON 字节上限 */
export const TABLE_DEFAULT_ROWS = 200;
export const TABLE_MAX_ROWS = 500;
export const TABLE_MAX_BYTES = 64 * 1024;
/** 列数上限（更多的列丢掉并注明） */
export const TABLE_MAX_COLUMNS = 60;
/** 解析的文件大小上限 */
export const TABLE_MAX_FILE_BYTES = 20 * 1024 * 1024;

export type TableFormat = "csv" | "tsv" | "xlsx" | "json";
export type Cell = string | number | boolean | null;
export type ParsedTable = { columns: string[]; rows: Record<string, Cell>[]; sheet?: string; sheets?: string[] };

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

/** 单元格文字 → 值：纯数字（不带千分位、货币符号）转成数字，其余原样（"1,234"、"12%" 在核对时也认得） */
function cellValue(s: string): Cell {
  const t = s.trim();
  if (t === "") return null;
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(t) && t.length <= 17) return Number(t);
  return t;
}

/** RFC 4180：引号包起来的字段可以有分隔符、换行、"" 转义 */
export function parseDelimited(text: string, delimiter: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < s.length; i++) {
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
/** <si> / <is> 里所有 <t> 的文字（富文本有多段） */
const textRuns = (xml: string) => [...xml.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((m) => unxml(m[1])).join("");

/** "BC12" → 列序号 54（从 0 开始） */
function columnIndex(ref: string): number {
  const letters = /^[A-Z]+/.exec(ref)?.[0] ?? "A";
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

export function parseXlsx(bytes: Uint8Array, sheet?: string): ParsedTable {
  const files = unzipSync(bytes, { filter: (f) => f.name.startsWith("xl/") && (f.name.endsWith(".xml") || f.name.endsWith(".rels")) });
  const read = (p: string) => (files[p] ? strFromU8(files[p]) : "");
  const workbook = read("xl/workbook.xml");
  if (!workbook) throw new Error("不是有效的 XLSX 文件");
  const rels = new Map([...read("xl/_rels/workbook.xml.rels").matchAll(/<Relationship\b[^>]*>/g)].map((m) => [/\bId="([^"]+)"/.exec(m[0])?.[1] ?? "", /\bTarget="([^"]+)"/.exec(m[0])?.[1] ?? ""]));
  const sheets = [...workbook.matchAll(/<sheet\b[^>]*>/g)].map((m) => ({
    name: unxml(/\bname="([^"]*)"/.exec(m[0])?.[1] ?? ""),
    target: rels.get(/\br:id="([^"]+)"/.exec(m[0])?.[1] ?? "") ?? "",
  }));
  if (!sheets.length) throw new Error("XLSX 里没有工作表");
  const pick = sheet === undefined ? sheets[0] : sheets.find((s) => s.name === sheet);
  if (!pick) throw new Error(`没有名为「${sheet}」的工作表。工作表：${sheets.map((s) => s.name).join("、")}`);
  const path = pick.target.startsWith("/") ? pick.target.slice(1) : `xl/${pick.target.replace(/^\.\//, "")}`;
  const xml = read(path);
  const shared = [...read("xl/sharedStrings.xml").matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((m) => textRuns(m[1]));
  const matrix: Cell[][] = [];
  for (const r of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row: Cell[] = [];
    for (const c of r[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1];
      const inner = c[2] ?? "";
      const ref = /\br="([A-Z]+\d+)"/.exec(attrs)?.[1];
      const idx = ref ? columnIndex(ref) : row.length;
      if (idx >= TABLE_MAX_COLUMNS) continue;
      const type = /\bt="([^"]+)"/.exec(attrs)?.[1] ?? "n";
      const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
      let value: Cell = null;
      if (type === "s") value = v !== undefined ? (shared[Number(v)] ?? null) : null;
      else if (type === "inlineStr") value = textRuns(inner);
      else if (type === "b") value = v === "1";
      else if (type === "str" || type === "e") value = v !== undefined ? unxml(v) : null;
      else value = v !== undefined ? cellValue(unxml(v)) : null;
      while (row.length < idx) row.push(null);
      row[idx] = typeof value === "string" ? (value.trim() === "" ? null : value) : value;
    }
    if (row.some((x) => x !== null && x !== "")) matrix.push(row);
  }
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
  | { type: "table"; columns: string[]; rows: Record<string, Cell>[]; totalRows: number; valueCounts?: Record<string, Record<string, number>>; offset: number; truncated: boolean; note?: string; sheet?: string; sheets?: string[]; droppedColumns?: number }
  | { type: "json"; value: unknown; truncated: boolean; note?: string };

/**
 * 解析表格类文件并取一页行（offset 起，limit 行，默认 200、最多 500），再按 64 KB 收紧。截断时 truncated=true，note 写明怎么继续读。
 * JSON 不是表格形状时返回 { type: "json", value }（超过 64 KB 截断成文字并注明）。
 */
export function readTable(file: { name: string; mimeType: string; bytes: Uint8Array }, o: { sheet?: string; offset?: number; limit?: number } = {}): TableResult {
  const parsed = parseTableFile(file, o);
  if (parsed.type === "json") return parsed.result;
  const { table, rawColumns } = parsed;
  return pageOf(table, rawColumns, o);
}

/**
 * 整个表格解析出来（不分页、不按字节收紧）：上传导入（server/ontology/import.ts）要读全部行。
 * JSON 不是表格形状时 type: "json"（readTable 原样给出）。
 */
export function parseTableFile(file: { name: string; mimeType: string; bytes: Uint8Array }, o: { sheet?: string } = {}): { type: "table"; table: ParsedTable; rawColumns: number } | { type: "json"; result: TableResult } {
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
    table = parseXlsx(file.bytes, o.sheet);
  } else {
    const text = Buffer.from(file.bytes).toString("utf8");
    const m = parseDelimited(text, format === "tsv" ? "\t" : text.split(/\r?\n/, 1)[0].split(";").length > text.split(/\r?\n/, 1)[0].split(",").length ? ";" : ",");
    rawColumns = m[0]?.length ?? 0;
    table = fromMatrix(m.map((r) => r.map(cellValue)));
  }
  return { type: "table", table, rawColumns };
}

/** 分类计数只给取值种类少的列：种类 ≤ 这个数，且不超过行数的一半（每行都不同的列——姓名、编号——没有意义） */
const COUNT_MAX_VALUES = 12;

/**
 * 全表（不只是这一页）的分类计数：{ 列名: { 取值: 行数 } }。只算文字 / 布尔取值的列；列名像个人信息的（手机、邮箱、证件号…，
 * shared/pii-text.ts personalColumn）一律不算，免得把原值带出去。没有这样的列返回 undefined。
 */
function valueCountsOf(table: ParsedTable): Record<string, Record<string, number>> | undefined {
  const total = table.rows.length;
  if (total < 2) return undefined;
  const out: Record<string, Record<string, number>> = {};
  for (const col of table.columns) {
    if (personalColumn(col)) continue;
    const counts = new Map<string, number>();
    let ok = true;
    for (const r of table.rows) {
      const v = r[col];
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
  const counts = valueCountsOf(table);
  return {
    type: "table",
    columns: table.columns,
    totalRows: total,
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
