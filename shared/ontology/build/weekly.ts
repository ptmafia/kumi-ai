/**
 * 周报列映射的校验（计划 M2-3 checkColumnMapping；设计 §3.4 第 4 步、§3.5）：搭建模式用 propose_mapping 提出「周报列 → 指标 / 分组方式」，
 * 这里确定性地检查：
 * - 候选必须在受限词表里（reportVocabulary：模板里的指标名和分组方式），不在的拒绝；
 * - 列的值类型要合得上；
 * - 数值一致性：周报里的数字 vs 本体口径试算（previewMetric）的数字，默认 ±1%。
 *   比哪一个数：给了 where（例如 { 渠道: "Meta" }）就比那几行；没给时用合计行，没有合计行就把各行加起来（比率、百分比不能加，要给 where）。
 */
import { msg } from "../../i18n/index.ts";
import { kindWord, normalizeHeader, type BuildNote, type TableProfile } from "./profile.ts";
import { typeFit, typeWord, type MappingCandidate } from "./column-map.ts";
import { parseDateLike, parseNumberLike, type Cell } from "./values.ts";

export type ReportProposal = { column: string; candidate: string; reason?: string; confidence?: number };

/** 一个候选的试算结果；where 的键是周报的列名 */
export type PreviewValue = { candidate: string; value: number | null; where?: Record<string, string | number> };

export type ProposalStatus = "ok" | "unchecked" | "needs_review" | "mismatch" | "type_conflict" | "not_in_vocabulary" | "unknown_column";

/**
 * 缺省的置信度不算可信（Semantica 建议 3）：模型没给、或给的是常见的缺省值（0 / 0.5 / 1），或低于 MAPPING_CONFIDENCE_MIN，
 * 而这一列又没有别的佐证（数字核对一致、按列名对上词表的建议）时，状态是 needs_review：不算对上，要出题请用户确认。
 */
export const MAPPING_CONFIDENCE_MIN = 0.7;
const DEFAULT_CONFIDENCES = new Set([0, 0.5, 1]);
export const confidenceTrusted = (c: number | undefined) => typeof c === "number" && Number.isFinite(c) && !DEFAULT_CONFIDENCES.has(c) && c >= MAPPING_CONFIDENCE_MIN;

export type ProposalCheck = {
  column: string;
  candidate: string;
  title?: string;
  status: ProposalStatus;
  /** 数值一致性（每个试算一项） */
  consistency?: { report: number; preview: number; diffPct: number | null; within: boolean; basis: "total_row" | "row" | "sum"; where?: Record<string, string | number> }[];
  notes: BuildNote[];
};

export type ColumnMappingCheck = {
  checks: ProposalCheck[];
  /** 接受的列数（ok + unchecked） */
  matched: number;
  /** 数字核对过且一致的列数 */
  verified: number;
  /** 周报的列数 */
  columns: number;
  notes: BuildNote[];
};

export const REPORT_TOLERANCE = 0.01;

type Report = { table: { columns: string[]; rows: Record<string, Cell>[] }; profile: TableProfile };

const pct = (r: number) => `${Math.round(r * 1000) / 10}%`;

/** 周报里一格和 where 的值是不是同一个（大小写、空白不计；日期按日期比） */
function sameCell(cell: Cell, want: string | number): boolean {
  if (cell === null) return false;
  const a = parseDateLike(cell);
  const b = parseDateLike(want);
  if (a && b) return a.ymd === b.ymd && (a.to ?? a.ymd) === (b.to ?? b.ymd);
  const na = parseNumberLike(cell);
  const nb = parseNumberLike(want);
  if (na && nb && typeof want === "number") return na.value === nb.value;
  return normalizeHeader(String(cell)) === normalizeHeader(String(want));
}

/** 周报这一列要拿来比的数 */
function reportValue(report: Report, column: string, cand: MappingCandidate, where?: Record<string, string | number>): { value: number; basis: "total_row" | "row" | "sum" } | { note: BuildNote } {
  const totals = new Set(report.profile.totalRows);
  const additive = cand.format !== "ratio" && cand.format !== "percent";
  const data = report.table.rows.filter((_, i) => !totals.has(i + 1));
  const num = (r: Record<string, Cell>) => parseNumberLike(r[column] ?? null)?.value ?? null;
  if (!where || !Object.keys(where).length) {
    const t = report.profile.totals?.[column];
    if (t !== undefined) return { value: t, basis: "total_row" };
    if (data.length === 1 && num(data[0]) !== null) return { value: num(data[0])!, basis: "row" };
    if (!additive) return { note: { message: msg("「{column}」是比率，不能把各行加起来比：指明要核对哪一行（例如某个渠道）"), params: { column } } };
    const vals = data.map(num).filter((v): v is number => v !== null);
    if (!vals.length) return { note: { message: msg("「{column}」里没有能读成数字的值"), params: { column } } };
    return { value: Math.round(vals.reduce((a, b) => a + b, 0) * 1e6) / 1e6, basis: "sum" };
  }
  for (const k of Object.keys(where)) if (!report.table.columns.includes(k)) return { note: { message: msg("周报里没有「{column}」这一列，没法按它找行"), params: { column: k } } };
  const rows = data.filter((r) => Object.entries(where).every(([k, v]) => sameCell(r[k] ?? null, v)));
  const vals = rows.map(num).filter((v): v is number => v !== null);
  if (!vals.length) return { note: { message: msg("周报里没有符合条件的行（{where}）"), params: { where: whereText(where) } } };
  if (vals.length === 1) return { value: vals[0], basis: "row" };
  if (!additive) return { note: { message: msg("「{column}」是比率，符合条件的有 {n} 行，不能加起来比"), params: { column, n: vals.length } } };
  return { value: Math.round(vals.reduce((a, b) => a + b, 0) * 1e6) / 1e6, basis: "sum" };
}

const whereText = (w: Record<string, string | number>) =>
  Object.entries(w)
    .map(([k, v]) => `${k} = ${v}`)
    .join("，");

/**
 * 校验搭建模式提出的周报列映射。vocabulary 用 reportVocabulary(def)；previews 是 previewMetric 算出来的数字。
 */
export function checkColumnMapping(report: Report, proposals: ReportProposal[], o: { vocabulary: MappingCandidate[]; previews?: PreviewValue[]; tolerance?: number; /** 按列名对词表的建议（readWeeklyReport 的 suggestion.mapping）：和它一致算有佐证 */ suggested?: Record<string, string> }): ColumnMappingCheck {
  const tol = o.tolerance ?? REPORT_TOLERANCE;
  const vocab = new Map(o.vocabulary.map((c) => [c.id, c]));
  const checks: ProposalCheck[] = [];
  for (const p of proposals) {
    const col = report.profile.columns.find((c) => c.column === p.column);
    const cand = vocab.get(p.candidate);
    if (!col) {
      checks.push({ column: p.column, candidate: p.candidate, status: "unknown_column", notes: [{ message: msg("周报里没有「{column}」这一列"), params: { column: p.column } }] });
      continue;
    }
    if (!cand) {
      checks.push({ column: p.column, candidate: p.candidate, status: "not_in_vocabulary", notes: [{ message: msg("「{candidate}」不是模板里的指标或分组方式：只能从可选的里面选，对不上就留空，交给人决定"), params: { candidate: p.candidate } }] });
      continue;
    }
    const title = cand.title;
    if (typeFit(col.kind, cand.type) === "bad") {
      checks.push({ column: p.column, candidate: p.candidate, title, status: "type_conflict", notes: [{ message: msg("「{column}」里是{kind}，「{title}」要的是{want}"), params: { column: p.column, kind: kindWord(col.kind), title, want: typeWord(cand.type) } }] });
      continue;
    }
    const previews = (o.previews ?? []).filter((x) => x.candidate === p.candidate);
    // 没有数字可核对时看佐证：按列名对上词表的建议，或模型给了明确的高置信度
    const corroborated = o.suggested?.[p.column] === p.candidate || confidenceTrusted(p.confidence);
    const lowTrust = { column: p.column, candidate: p.candidate, title, status: "needs_review" as const, notes: [{ message: msg("「{column}」对到「{title}」没有把握（没给置信度或是缺省值，也没有数字核对）：出题请用户确认，不要当作已对上"), params: { column: p.column, title } }] };
    if (cand.kind !== "metric" || !previews.length) {
      if (!corroborated) {
        checks.push(lowTrust);
        continue;
      }
      const notes: BuildNote[] = [{ message: cand.kind === "metric" ? msg("「{column}」对上「{title}」（还没有试算数字可核对）") : msg("「{column}」对上「{title}」"), params: { column: p.column, title } }];
      checks.push({ column: p.column, candidate: p.candidate, title, status: cand.kind === "metric" ? "unchecked" : "ok", notes });
      continue;
    }
    const consistency: NonNullable<ProposalCheck["consistency"]> = [];
    const notes: BuildNote[] = [];
    for (const pv of previews) {
      const r = reportValue(report, p.column, cand, pv.where);
      if ("note" in r) {
        notes.push(r.note);
        continue;
      }
      if (pv.value === null) {
        notes.push({ message: msg("「{title}」试算没有结果{where}，没法核对"), params: { title, where: pv.where ? `（${whereText(pv.where)}）` : "" } });
        continue;
      }
      const diffPct = pv.value === 0 ? (r.value === 0 ? 0 : null) : Math.round(((r.value - pv.value) / Math.abs(pv.value)) * 1e6) / 1e6;
      const within = diffPct !== null && Math.abs(diffPct) <= tol + 1e-9;
      consistency.push({ report: r.value, preview: pv.value, diffPct, within, basis: r.basis, ...(pv.where ? { where: pv.where } : {}) });
      const params = { column: p.column, title, report: r.value, preview: pv.value, pct: diffPct === null ? "—" : pct(Math.abs(diffPct)), tol: pct(tol), where: pv.where ? `（${whereText(pv.where)}）` : "" };
      notes.push(within ? { message: msg("「{column}」{where}：周报 {report}，按「{title}」的口径算出 {preview}，一致（差 {pct}）"), params } : { message: msg("「{column}」{where}：周报 {report}，按「{title}」的口径算出 {preview}，差 {pct}，超过 ±{tol}：口径可能不一样"), params });
    }
    const status: ProposalStatus = !consistency.length ? "unchecked" : consistency.every((c) => c.within) ? "ok" : "mismatch";
    if (status === "unchecked" && !corroborated) {
      checks.push({ ...lowTrust, notes: [...lowTrust.notes, ...notes] });
      continue;
    }
    checks.push({ column: p.column, candidate: p.candidate, title, status, consistency, notes });
  }
  const matched = checks.filter((c) => c.status === "ok" || c.status === "unchecked").length;
  const verified = checks.filter((c) => c.status === "ok" && c.consistency?.length).length;
  const columns = report.profile.columns.length;
  const notes: BuildNote[] = [{ message: msg("周报 {total} 列中 {matched} 列对上，其中 {verified} 列的数字核对一致"), params: { total: columns, matched, verified } }];
  const accepted = new Set(checks.filter((c) => c.status === "ok" || c.status === "unchecked").map((c) => c.column));
  const left = report.profile.columns.filter((c) => !accepted.has(c.column)).map((c) => c.column);
  const review = checks.filter((c) => c.status === "needs_review").map((c) => c.column);
  const leftOver = left.filter((c) => !review.includes(c));
  if (leftOver.length) notes.push({ message: msg("还没对上的列：{columns}"), params: { columns: leftOver.join("、") } });
  if (review.length) notes.push({ message: msg("要你确认的列：{columns}"), params: { columns: review.join("、") } });
  return { checks, matched, verified, columns, notes };
}
