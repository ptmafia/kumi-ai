/**
 * 周报读取（计划 M2-3 readWeeklyReport；设计 §3.4 第 1、4 步）：团队上传的周报 / 投放表 → 整张表 + 列画像 + 报告期间，
 * 给了本体定义时再按受限词表（指标 + 分组方式）给每列提出候选。搭建模式在这个基础上用 propose_mapping 补充判断，
 * 再用 checkColumnMapping 校验（候选必须在词表内、类型合得上、数字与 previewMetric 一致 ±1%）。
 */
import { msg } from "../../../shared/i18n/index.ts";
import { profileTable, type BuildNote, type TableProfile } from "../../../shared/ontology/build/profile.ts";
import { reportVocabulary, suggestColumnMapping, type MappingCandidate, type MappingSuggestion } from "../../../shared/ontology/build/column-map.ts";
import type { OntologyDef } from "../../../shared/ontology/types.ts";
import type { DateRange } from "../../../shared/ontology/time.ts";
import { readFullTable, type FullTable, type UploadedFile } from "./read-table.ts";

export { checkColumnMapping, type ColumnMappingCheck, type PreviewValue, type ReportProposal } from "../../../shared/ontology/build/weekly.ts";

export type WeeklyReport = {
  table: FullTable;
  profile: TableProfile;
  /** 周报覆盖的日期（第一列日期类的列：最早到最晚；区间写法取两端） */
  period?: DateRange & { column: string };
  /** 给了 def 时：受限词表与按词表的列建议 */
  vocabulary?: MappingCandidate[];
  suggestion?: MappingSuggestion;
  notes: BuildNote[];
};

export function readWeeklyReport(file: UploadedFile, o: { sheet?: string; def?: Pick<OntologyDef, "metrics" | "types" | "links" | "measures">; samples?: number } = {}): WeeklyReport {
  const table = readFullTable(file, { sheet: o.sheet });
  const profile = profileTable(table, { samples: o.samples });
  const notes: BuildNote[] = [...profile.notes];
  if (table.encoding && table.encoding !== "utf-8") notes.push({ message: msg("文件是 {encoding} 编码，已经按它读出来了"), params: { encoding: ENCODING_LABEL[table.encoding] } });
  if (table.truncated) notes.push({ message: msg("文件有 {total} 行，只读了前 {n} 行"), params: { total: table.totalRows, n: table.rows.length } });
  if (table.sheets) notes.push({ message: msg("读的是工作表「{sheet}」；其他工作表：{sheets}"), params: { sheet: table.sheet ?? "", sheets: table.sheets.filter((s) => s !== table.sheet).join("、") } });
  const dateCol = profile.columns.find((c) => c.dates);
  const period = dateCol?.dates ? { from: dateCol.dates.from, to: dateCol.dates.to, column: dateCol.column } : undefined;
  if (period) notes.push({ message: msg("周报覆盖 {from} 到 {to}（按「{column}」列）"), params: { from: period.from, to: period.to, column: period.column } });
  if (!o.def) return { table, profile, ...(period ? { period } : {}), notes };
  const vocabulary = reportVocabulary(o.def);
  const suggestion = suggestColumnMapping(table, { name: "report", candidates: vocabulary }, { profile });
  return { table, profile, ...(period ? { period } : {}), vocabulary, suggestion, notes };
}

const ENCODING_LABEL: Record<NonNullable<FullTable["encoding"]>, string> = { "utf-8": "UTF-8", "utf-16le": "UTF-16", "utf-16be": "UTF-16", gb18030: "GBK", shift_jis: "Shift_JIS", "euc-kr": "CP949 (EUC-KR)", "windows-1252": "Windows-1252", "windows-874": "Windows-874" };
