/**
 * 答卷导出（设计 §7「分析」）：CSV（UTF-8 带 BOM，Excel 直接打开不乱码）与 XLSX。列按题目 key（开了追加填写的选项多一列 key_选项值），
 * 后面是来源信息（页面地址、来源页、utm_*）。答案翻成文字（照 survey-form 1.16）：按这份答卷填写时的那一版和语言取选项文字，
 * 选项后来改名或删掉，导出的仍是当时的说法；查不到才回落原始值。同意条款仍是 true / false，多值用「; 」分隔（shared/forms/answerText.ts exportCell）。按与列表相同的筛选读答卷（最多 EXPORT_MAX_ROWS 份，超过 400 请缩小范围）。
 * XLSX 用仓库已有的 fflate 打包最小的 OOXML（一个工作表、行内字符串），不另引表格库。
 */
import type { ServerResponse } from "node:http";
import { zipSync, strToU8 } from "fflate";
import { fail, type Context } from "../store";
import { detailValue, hasOptions, resolvedQuestion, tx, type Answers } from "../../shared/forms/form.ts";
import { asFilledLookup, exportCell, filledLocale } from "../../shared/forms/answerText.ts";
import type { ResponseFilter } from "../../shared/forms/api.ts";
import { draftOf, loadForm } from "./service.ts";
import type { ImportFile } from "../../shared/forms/api.ts";
import { FORM_EXPORT_KIND } from "../../shared/forms/api.ts";
import { IMPORT_MAX_RESPONSES } from "./import.ts";
import { loadDefs, rangeOf, selectRows, type Loaded } from "./analytics.ts";

/** 一次最多导出多少份（超过时 400，请缩小日期范围分几次导出；不静默截断） */
export const EXPORT_MAX_ROWS = 100_000;

const CONTEXT_COLS = ["page_url", "referrer", "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "src"];

type Cell = string | number;

/** 表头 + 每份答卷一行 */
export async function exportTable(ctx: Context, id: string, filter: ResponseFilter): Promise<{ title: string; header: string[]; rows: Cell[][] }> {
  const f = await loadForm(ctx, id);
  const defs = await loadDefs(f);
  const { rows, truncated } = await selectRows(f, defs, filter, filter.status ?? "all", rangeOf(filter), EXPORT_MAX_ROWS);
  if (truncated) fail(400, "符合条件的答卷超过 {max} 份，请缩小日期范围分几次导出", { max: EXPORT_MAX_ROWS }, { code: "export_too_large" });
  const qcols: Array<{ header: string; get: (a: Answers, r: Loaded) => Cell }> = [];
  const asFilled = asFilledLookup(defs.byVersion);
  const dl = defs.current.defaultLocale;
  const defAt = (v: number) => defs.byVersion.get(v) ?? defs.current;
  for (const { q } of defs.questions) {
    qcols.push({
      header: q.key,
      get: (a, r) => {
        const v = a[q.key];
        if (typeof v === "number") return v;
        const loc = filledLocale(r.locale, dl);
        // 选项继承的题：先按这个人的作答解析出选项，否则导出的是原始值
        return exportCell(resolvedQuestion(defAt(r.version), asFilled(r.version, q), a, loc), a, loc, dl);
      },
    });
    if (hasOptions(q)) for (const o of q.options.filter((o) => o.allowOther)) qcols.push({ header: `${q.key}_${o.value}`, get: (a) => String(detailValue(a, q, o) ?? "") });
  }
  const header = ["response_id", "status", "submitted_at", "duration_s", "source", "locale", "device", "version", ...qcols.map((c) => c.header), ...CONTEXT_COLS];
  // 导出按时间正序
  const out = [...rows].reverse().map((r: Loaded): Cell[] => [
    r.id,
    r.status,
    new Date(r.updatedAt).toISOString(),
    r.durationMs ? Math.round(r.durationMs / 1000) : "",
    r.source,
    r.locale,
    r.device,
    r.version,
    ...qcols.map((c) => c.get(r.answers, r)),
    ...CONTEXT_COLS.map((k) => r.meta[k] ?? ""),
  ]);
  return { title: tx(defs.current.title, defs.current.defaultLocale, defs.current.defaultLocale) || f.asset.name, header, rows: out };
}

// ── 表单导出（JSON） ───────────────────────────────────────────────────

/**
 * 整份表单导出成 JSON（照 survey-form 1.11 表单导出）：文件就是 ImportFile 加上标记字段，拿去 POST /forms/import 能原样建回来（往返）。
 * 定义取当前草稿；答卷转发（地址与请求头可能是对方接口的凭据）和推送到 Shopify 的配置不导出。
 * responses：带上已完成的答卷（最新的 IMPORT_MAX_RESPONSES 份，按提交时间正序）；答卷按题目 key 存，导入时和题目对不上的答案跳过。
 */
export async function exportFormJson(ctx: Context, id: string, withResponses: boolean): Promise<{ name: string; file: ImportFile }> {
  const f = await loadForm(ctx, id);
  const def = draftOf(f.row);
  const { forward: _forward, shopify: _shopify, ...collect } = def.settings;
  const file: ImportFile = { kind: FORM_EXPORT_KIND, exportedAt: new Date().toISOString(), name: f.asset.name, form: { ...def, settings: collect as typeof def.settings }, responses: [] };
  if (withResponses) {
    const defs = await loadDefs(f);
    const { rows } = await selectRows(f, defs, {}, "complete", null, IMPORT_MAX_RESPONSES);
    file.responses = [...rows].reverse().map((r) => ({
      answers: r.answers,
      startedAt: new Date(r.createdAt).toISOString(),
      submittedAt: new Date(r.updatedAt).toISOString(),
      durationMs: r.durationMs,
      locale: r.locale as ImportFile["responses"][number]["locale"],
      device: r.device,
    }));
  }
  return { name: f.asset.name, file };
}

// ── CSV ────────────────────────────────────────────────────────────────

/** CSV：以 = + - @ 开头的单元格会被表格软件当公式执行，前面加 ' 关掉（XLSX 的行内字符串不会被当公式，不处理） */
const defuse = (s: string) => (/^[=+\-@\t\r]/.test(s) ? `'${s}` : s);

function csvCell(v: Cell): string {
  if (typeof v === "number") return String(v);
  const safe = defuse(v);
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function toCsv(header: string[], rows: Cell[][]): Uint8Array {
  const body = [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
  return strToU8(`﻿${body}`);
}

// ── XLSX ───────────────────────────────────────────────────────────────

const xmlEscape = (s: string) =>
  s
    // XML 1.0 不允许的控制字符去掉
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

function colName(i: number): string {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

function sheetXml(header: string[], rows: Cell[][]): string {
  const cell = (v: Cell, ref: string) =>
    typeof v === "number" && Number.isFinite(v) ? `<c r="${ref}"><v>${v}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(String(v).slice(0, 32_767))}</t></is></c>`;
  const lines = [header, ...rows].map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => cell(v, `${colName(ci)}${ri + 1}`)).join("")}</row>`);
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${lines.join("")}</sheetData></worksheet>`;
}

export function toXlsx(header: string[], rows: Cell[][]): Uint8Array {
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
    ),
    "_rels/.rels": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    ),
    "xl/workbook.xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="responses" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    ),
    "xl/_rels/workbook.xml.rels": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    ),
    "xl/worksheets/sheet1.xml": strToU8(sheetXml(header, rows)),
  };
  return zipSync(files, { level: 6 });
}

/** 写出下载：文件名用表单标题 + 日期（ASCII 兜底名 + UTF-8 名） */
export function sendFile(res: ServerResponse, bytes: Uint8Array, contentType: string, title: string, ext: string): void {
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const name = `${title}-${stamp}.${ext}`.replace(/[\\/:*?"<>|\r\n]/g, "_");
  res.writeHead(200, {
    "Content-Type": contentType,
    "Content-Length": bytes.byteLength,
    "Content-Disposition": `attachment; filename="form-${stamp}.${ext}"; filename*=UTF-8''${encodeURIComponent(name)}`,
    "Cache-Control": "no-store",
  });
  res.end(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
}
