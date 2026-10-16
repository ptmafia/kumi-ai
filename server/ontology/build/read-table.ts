/**
 * 读整张上传的表格（计划 M2-3；§F.2 上传导入复用）：复用 server/engine/tabular.ts 的解析与分页（只解析一次），补两件事：
 * - 编码：CSV / TSV 不一定是 UTF-8。Excel「另存为 CSV」在中文 Windows 上是 GBK、日文 Windows 上是 Shift_JIS，
 *   「Unicode 文字」是 UTF-16。按 BOM → 严格 UTF-8 → GB18030 / Shift_JIS 打分的顺序认出来，转成 UTF-8 再解析。
 * - 整张读：一页最多 500 行、64 KB；这里按 offset 接着读，最多 maxRows 行（默认 10,000），超出标 truncated。
 * 读不了时抛 ApiError（业务语言，三语）。
 */
import { fail } from "../../store";
import { ZipLimitError } from "../../engine/safe-zip.ts";
import { pageOfParsed, parseTableFile, tableFormatOf, TABLE_MAX_FILE_BYTES, TABLE_MAX_ROWS, type Cell, type ParsedTableFile } from "../../engine/tabular.ts";

export type TableEncoding = "utf-8" | "utf-16le" | "utf-16be" | "gb18030" | "shift_jis";
export type UploadedFile = { name: string; mimeType: string; bytes: Uint8Array };
export type FullTable = {
  columns: string[];
  rows: Record<string, Cell>[];
  /** 文件里的数据行数（可能大于 rows.length） */
  totalRows: number;
  truncated: boolean;
  format: "csv" | "tsv" | "xlsx" | "json";
  encoding?: TableEncoding;
  sheet?: string;
  sheets?: string[];
  droppedColumns?: number;
};

export const FULL_TABLE_MAX_ROWS = 10_000;

/** 解码后不像话的程度：替换符、半角片假名（GBK 当 Shift_JIS 读时满屏都是）、私用区 */
function badness(text: string): number {
  let bad = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    if (c === 0xfffd) bad += 10;
    else if (c >= 0xff61 && c <= 0xff9f) bad += 2;
    else if (c >= 0xe000 && c <= 0xf8ff) bad += 5;
  }
  return bad;
}

/** 认出文字文件的编码 */
export function detectEncoding(bytes: Uint8Array): TableEncoding {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return "utf-8";
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le";
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return "utf-8";
  } catch {
    /* 不是 UTF-8 */
  }
  const head = bytes.subarray(0, 64 * 1024);
  const gb = new TextDecoder("gb18030").decode(head);
  const sj = new TextDecoder("shift_jis").decode(head);
  const kana = (s: string) => (s.match(/[ぁ-ゖァ-ヺ]/g) ?? []).length;
  const g = badness(gb);
  const j = badness(sj) - kana(sj);
  return j < g ? "shift_jis" : "gb18030";
}

/** 文字文件 → UTF-8 字节（BOM 去掉） */
export function toUtf8(bytes: Uint8Array, encoding: TableEncoding): Uint8Array {
  if (encoding === "utf-8") return bytes;
  const text = new TextDecoder(encoding).decode(bytes).replace(/^﻿/, "");
  return new TextEncoder().encode(text);
}

/** 读整张表。sheet：Excel 的工作表名（不给读第一个） */
export function readFullTable(file: UploadedFile, o: { sheet?: string; maxRows?: number } = {}): FullTable {
  const format = tableFormatOf(file);
  if (!format) fail(400, "「{name}」不是表格文件：请上传 CSV、TSV 或 Excel（.xlsx）", { name: file.name }, { code: "not_a_table" });
  if (file.bytes.length > TABLE_MAX_FILE_BYTES) fail(400, "文件超过 {mb} MB，请拆成几个小文件再上传", { mb: TABLE_MAX_FILE_BYTES / 1024 / 1024 }, { code: "file_too_large" });
  let bytes = file.bytes;
  let encoding: TableEncoding | undefined;
  if (format === "csv" || format === "tsv") {
    encoding = detectEncoding(bytes);
    bytes = toUtf8(bytes, encoding);
  }
  const src = { ...file, bytes };
  const max = Math.max(1, Math.floor(o.maxRows ?? FULL_TABLE_MAX_ROWS));
  const rows: Record<string, Cell>[] = [];
  // 只解析一次（以前每页都重新解析整个文件，安全审计 F-1），再按页取
  let parsed: ParsedTableFile;
  try {
    parsed = parseTableFile(src, { sheet: o.sheet });
  } catch (e) {
    const m = (e as Error).message;
    if (/工作表/.test(m) && o.sheet) fail(400, "「{name}」里没有工作表「{sheet}」", { name: file.name, sheet: o.sheet }, { code: "no_sheet" });
    // 超过解压上限 / 解析超时才算「太大」；ZIP 目录读不懂（不是 ZIP、损坏）照旧按读不出来
    if ((e instanceof ZipLimitError && e.reason !== "format") || /表格解析超时/.test(m)) fail(400, "「{name}」太大或格式异常，没法读取：请拆成几个小文件，或另存为标准的 .xlsx / .csv 再上传", { name: file.name }, { code: "file_too_large" });
    fail(400, "「{name}」读不出来：文件可能损坏，或者不是它的扩展名所说的格式", { name: file.name }, { code: "unreadable" });
  }
  const first = pageOfParsed(parsed!, { limit: TABLE_MAX_ROWS });
  if (first.type === "json") fail(400, "「{name}」不是表格形状：JSON 要是一组记录（对象数组）", { name: file.name }, { code: "not_a_table" });
  rows.push(...first.rows);
  let offset = first.offset + first.rows.length;
  while (offset < first.totalRows && rows.length < max) {
    const next = pageOfParsed(parsed!, { offset, limit: TABLE_MAX_ROWS });
    if (next.type !== "table" || !next.rows.length) break;
    rows.push(...next.rows);
    offset += next.rows.length;
  }
  const kept = rows.slice(0, max);
  return {
    columns: first.columns,
    rows: kept,
    totalRows: first.totalRows,
    truncated: kept.length < first.totalRows,
    format,
    ...(encoding ? { encoding } : {}),
    ...(first.sheet ? { sheet: first.sheet } : {}),
    ...(first.sheets ? { sheets: first.sheets } : {}),
    ...(first.droppedColumns ? { droppedColumns: first.droppedColumns } : {}),
  };
}
