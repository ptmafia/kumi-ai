/**
 * 上传列的声明（语言无关设计 3.1、WP11，审计 #34 #66 #67 #84 #86 #118 #120 #121 #126 #152 #22）：列是什么角色、哪个周期的数、
 * 什么币种、哪些写法当没填、是 / 否各怎么写、渠道值对哪个选项，由模型在 propose_type_from_data（columns[]）或导入（columnRules）里声明；
 * 服务端只做确定性核对，和语言无关：
 * - 列在表里；角色、周期、币种在封闭集合里；属性名合规（ONTO_NAME）；
 * - role：identifier 整列没有空、没有重复；event_time 八成以上读得成日期；measure 八成以上读得成数；currency 的列也要读得成数；
 * - blankTokens：每个写法都在这一列里出现过；boolMap：列里每个（非空的）值都在声明的是 / 否里，声明的写法都出现过、两边不重叠；
 * - optionMap：原值在这一列里出现过，目标是那个属性的选项；
 * - 声明的合计行：行号在表里，至少一个数字列等于其余行（或上一个合计行之后那几行）之和。
 * 不通过就退回原因码 + 一句英文修正说明（shared/declared/validate.ts），不按列名猜，也不把「没声明」当成「否」。
 */
import { COLUMN_ROLES, PERIOD_GRAINS, type ColumnRole, type DeclaredError, type PeriodGrain } from "../../declared/types.ts";
import { checkEnum, declaredError } from "../../declared/validate.ts";
import { fold } from "../../text/fold.ts";
import { ONTO_NAME } from "../types.ts";
import type { SelectOption } from "../../tables.ts";
import { isIsoCurrency, type ColumnDeclared } from "./profile.ts";
import { blankTokenSet, columnDecimal, isBlankCell, parseDateLike, parseNumberLike, type BoolMap, type Cell, type Decimal } from "./values.ts";

/** 导入时逐格用的声明（也存进构建记录，发布后导入时原样带上） */
export type ColumnRule = { blankTokens?: string[]; boolMap?: BoolMap; optionMap?: Record<string, string> };
/** 列名 → 声明 */
export type ColumnRules = Record<string, ColumnRule>;
/** propose_type_from_data 的 columns[] 里和列画像有关的声明 */
export type ColumnDecl = ColumnRule & { column: string; name?: string; role?: ColumnRole; periodGrain?: PeriodGrain; currency?: string; skip?: boolean };

type Table = { columns: string[]; rows: Record<string, Cell>[] };

/** 八成以上读得成才算这一类 */
const MAJ = 0.8;
const short = (v: unknown) => String(v ?? "").trim().slice(0, 24);

/** 一列里非空的值（声明的 blankTokens 也算空） */
function presentValues(table: Table, column: string, blankTokens?: string[]): Cell[] {
  const blanks = blankTokenSet(blankTokens);
  return table.rows.map((r) => r[column] ?? null).filter((v) => !isBlankCell(v, blanks));
}

/** 这一列里出现过的值（fold 过，比较用） */
const foldedValues = (table: Table, column: string) => new Set(table.rows.map((r) => r[column]).filter((v) => v !== null && v !== undefined).map((v) => fold(String(v))));

function blankErrors(table: Table, column: string, tokens: unknown, field: string): DeclaredError[] {
  if (tokens === undefined) return [];
  if (!Array.isArray(tokens) || tokens.some((t) => typeof t !== "string" || !t.trim())) return [declaredError("missing", field, `${field} must be a list of the exact placeholder texts in column "${column}".`)];
  const seen = foldedValues(table, column);
  const missing = tokens.filter((t) => !seen.has(fold(t)));
  return missing.length ? [declaredError("mismatch", field, `${missing.map((t) => `"${short(t)}"`).join(", ")} never appears in column "${column}"; list only placeholders that occur in it.`)] : [];
}

function boolErrors(table: Table, column: string, map: unknown, blankTokens: string[] | undefined, field: string): DeclaredError[] {
  if (map === undefined) return [];
  const m = map as Partial<BoolMap>;
  if (!m || typeof m !== "object" || !Array.isArray(m.true) || !Array.isArray(m.false) || ![...m.true, ...m.false].every((x) => typeof x === "string" && x.trim()) || !m.true.length || !m.false.length)
    return [declaredError("missing", field, `${field} must be { "true": [texts meaning yes], "false": [texts meaning no] }, using the exact texts in column "${column}".`)];
  const t = new Set(m.true.map(fold));
  const f = new Set(m.false.map(fold));
  if ([...t].some((x) => f.has(x))) return [declaredError("mismatch", field, `${field}: the same text is listed as both true and false.`)];
  const seen = foldedValues(table, column);
  const unseen = [...m.true, ...m.false].filter((x) => !seen.has(fold(x)));
  if (unseen.length) return [declaredError("mismatch", field, `${unseen.map((x) => `"${short(x)}"`).join(", ")} never appears in column "${column}".`)];
  const other = [...new Set(presentValues(table, column, blankTokens).filter((v) => typeof v !== "boolean" && !t.has(fold(String(v))) && !f.has(fold(String(v)))).map((v) => short(v)))];
  return other.length ? [declaredError("mismatch", field, `Column "${column}" also has ${other.slice(0, 3).map((x) => `"${x}"`).join(", ")}${other.length > 3 ? "…" : ""}: a yes/no column may only hold the declared texts (declare placeholders in blankTokens).`)] : [];
}

/** 声明的角色和这一列的值对不对得上 */
function roleErrors(table: Table, column: string, role: ColumnRole, blankTokens: string[] | undefined, field: string): DeclaredError[] {
  const all = table.rows.map((r) => r[column] ?? null);
  const present = presentValues(table, column, blankTokens);
  if (!present.length) return [declaredError("mismatch", field, `Column "${column}" is empty; it cannot be the ${role}.`)];
  if (role === "identifier") {
    const empty = all.length - present.length;
    const keys = present.map((v) => String(v).trim());
    const dup = keys.length - new Set(keys).size;
    if (empty || dup) return [declaredError("mismatch", field, `Column "${column}" has ${dup ? `${dup} repeated value(s)` : ""}${dup && empty ? " and " : ""}${empty ? `${empty} empty cell(s)` : ""}, so it cannot identify each row; declare identifier only for a column whose every value is present and different.`)];
  }
  if (role === "event_time") {
    const ok = present.filter((v) => parseDateLike(v, { allowSerial: true }) || parseDateLike(v, { allowSerial: true, monthFirst: false })).length;
    if (ok / present.length < MAJ) return [declaredError("mismatch", field, `Only ${ok} of ${present.length} values in column "${column}" read as dates; event_time must be a date or datetime column.`)];
  }
  if (role === "measure") {
    const dec = columnDecimal(present);
    const ok = present.filter((v) => parseNumberLike(v, { decimal: dec.decimal })).length;
    if (ok / present.length < MAJ) return [declaredError("mismatch", field, `Only ${ok} of ${present.length} values in column "${column}" read as numbers; a measure must be numeric.`)];
  }
  return [];
}

/** propose_type_from_data 的 columns[] 核对（field 前缀：columns[i]） */
export function columnDeclErrors(table: Table, decls: ColumnDecl[] | undefined, o: { field?: string } = {}): DeclaredError[] {
  const out: DeclaredError[] = [];
  const base = o.field ?? "columns";
  const cols = new Set(table.columns);
  (decls ?? []).forEach((d, i) => {
    const at = (k: string) => `${base}[${i}].${k}`;
    if (!d || typeof d.column !== "string" || !cols.has(d.column)) {
      out.push(declaredError("ref_unresolved", `${base}[${i}].column`, `Column "${short(d?.column)}" is not in the table; copy the header exactly as it appears.`));
      return;
    }
    if (d.skip) return;
    if (d.name !== undefined && (typeof d.name !== "string" || !ONTO_NAME.test(d.name))) out.push(declaredError("enum", at("name"), `name "${short(d.name)}" must be lowercase English snake_case (a–z, 0–9, _), starting with a letter, at most 40 characters, e.g. ad_spend.`));
    const roleErr = checkEnum(at("role"), d.role, COLUMN_ROLES, { optional: true });
    if (roleErr) out.push(roleErr);
    const grainErr = checkEnum(at("periodGrain"), d.periodGrain, PERIOD_GRAINS, { optional: true });
    if (grainErr) out.push(grainErr);
    if (d.periodGrain && d.role === "event_time") out.push(declaredError("mismatch", at("periodGrain"), `periodGrain is for a number that covers one period (e.g. "this week's sales"); column "${d.column}" is declared as the event time.`));
    if (d.currency !== undefined) {
      if (typeof d.currency !== "string" || !/^[A-Z]{3}$/.test(d.currency) || !isIsoCurrency(d.currency)) out.push(declaredError("enum", at("currency"), `currency must be an ISO 4217 code in capitals, e.g. KRW, EUR, BRL.`));
      else if (!d.role || d.role === "measure") out.push(...roleErrors(table, d.column, "measure", d.blankTokens, at("currency")));
      else out.push(declaredError("mismatch", at("currency"), `currency only applies to a numeric measure column; column "${d.column}" is declared as ${d.role}.`));
    }
    out.push(...blankErrors(table, d.column, d.blankTokens, at("blankTokens")));
    out.push(...boolErrors(table, d.column, d.boolMap, d.blankTokens, at("boolMap")));
    if (!roleErr && d.role) out.push(...roleErrors(table, d.column, d.role, d.blankTokens, at("role")));
  });
  return out;
}

/** 声明 → 画像用的形状（列名 → { role, currency, blankTokens, boolMap }） */
export function declaredForProfile(decls: ColumnDecl[] | undefined): Record<string, ColumnDeclared> {
  const out: Record<string, ColumnDeclared> = {};
  for (const d of decls ?? []) {
    if (!d || d.skip) continue;
    const x: ColumnDeclared = { ...(d.role ? { role: d.role } : {}), ...(d.currency ? { currency: d.currency } : {}), ...(d.blankTokens?.length ? { blankTokens: d.blankTokens } : {}), ...(d.boolMap ? { boolMap: d.boolMap } : {}) };
    if (Object.keys(x).length) out[d.column] = x;
  }
  return out;
}

/** 声明 → 导入逐格用的规则（只有 blankTokens / boolMap / optionMap；发布后导入时原样带上） */
export function rulesOfDecls(decls: ColumnDecl[] | undefined): ColumnRules {
  const out: ColumnRules = {};
  for (const d of decls ?? []) {
    if (!d || d.skip) continue;
    const r: ColumnRule = { ...(d.blankTokens?.length ? { blankTokens: d.blankTokens } : {}), ...(d.boolMap ? { boolMap: d.boolMap } : {}), ...(d.optionMap && Object.keys(d.optionMap).length ? { optionMap: d.optionMap } : {}) };
    if (Object.keys(r).length) out[d.column] = r;
  }
  return out;
}

/** 规则 → 画像用的形状 */
export const rulesForProfile = (rules: ColumnRules | undefined): Record<string, ColumnDeclared> =>
  Object.fromEntries(Object.entries(rules ?? {}).map(([c, r]) => [c, { ...(r.blankTokens?.length ? { blankTokens: r.blankTokens } : {}), ...(r.boolMap ? { boolMap: r.boolMap } : {}) }]));

/**
 * 导入的 columnRules 核对：列在表里；blankTokens / boolMap 同上；optionMap 的原值在这一列出现过、目标是映射到的那个属性的选项
 * （optionsOf(column) 给那个属性的选项；不是选项属性返回 undefined）
 */
export function columnRuleErrors(table: Table, rules: ColumnRules | undefined, optionsOf: (column: string) => SelectOption[] | undefined = () => undefined): DeclaredError[] {
  const out: DeclaredError[] = [];
  const cols = new Set(table.columns);
  for (const [column, r] of Object.entries(rules ?? {})) {
    const at = (k: string) => `columnRules["${short(column)}"].${k}`;
    if (!cols.has(column)) {
      out.push(declaredError("ref_unresolved", `columnRules["${short(column)}"]`, `Column "${short(column)}" is not in the file; copy the header exactly.`));
      continue;
    }
    if (!r || typeof r !== "object") continue;
    out.push(...blankErrors(table, column, r.blankTokens, at("blankTokens")));
    out.push(...boolErrors(table, column, r.boolMap, r.blankTokens, at("boolMap")));
    if (r.optionMap !== undefined) {
      const map = r.optionMap;
      if (!map || typeof map !== "object" || Object.values(map).some((v) => typeof v !== "string")) {
        out.push(declaredError("missing", at("optionMap"), `optionMap must map each raw value in column "${column}" to an option value of the mapped property.`));
        continue;
      }
      const options = optionsOf(column);
      if (!options?.length) {
        out.push(declaredError("mismatch", at("optionMap"), `Column "${column}" is not mapped to a single- or multi-select property, so optionMap does not apply.`));
        continue;
      }
      const seen = foldedValues(table, column);
      const unseen = Object.keys(map).filter((k) => !seen.has(fold(k)));
      if (unseen.length) out.push(declaredError("mismatch", at("optionMap"), `${unseen.slice(0, 3).map((x) => `"${short(x)}"`).join(", ")} never appears in column "${column}".`));
      const valid = new Set(options.flatMap((o) => [o.value, ...(o.label ? [o.label] : [])]));
      const bad = [...new Set(Object.values(map).filter((v) => !valid.has(v)))];
      if (bad.length) out.push(declaredError("enum", at("optionMap"), `${bad.slice(0, 3).map((x) => `"${short(x)}"`).join(", ")} is not an option; use one of: ${options.slice(0, 12).map((o) => o.value).join(", ")}.`));
    }
  }
  return out;
}

/**
 * 声明的合计行（数据行号，从 1 开始；审计 #22，locale-numbers 按结构认合计之外的补充）：行号在表里，
 * 并且至少一个数字列的值等于其余行之和，或等于上一个声明的合计行之后那几行之和（小计）
 */
export function totalRowErrors(table: Table, rowNos: unknown, decimals: Record<string, Decimal | null | undefined> = {}, field = "totalRows"): DeclaredError[] {
  if (rowNos === undefined) return [];
  if (!Array.isArray(rowNos) || rowNos.some((n) => !Number.isInteger(n))) return [declaredError("missing", field, `${field} must be a list of 1-based data row numbers (the header is not counted).`)];
  const out: DeclaredError[] = [];
  const declared = new Set((rowNos as number[]).map((n) => n - 1));
  const sorted = [...declared].sort((a, b) => a - b);
  const numOf = (c: string, v: Cell | undefined) => (v === null || v === undefined ? null : (parseNumberLike(v, { decimal: decimals[c] ?? undefined })?.value ?? null));
  const close = (a: number, b: number) => Math.abs(a - b) <= Math.max(0.01, Math.abs(b) * 0.005);
  for (const n of rowNos as number[]) {
    const i = n - 1;
    if (i < 0 || i >= table.rows.length) {
      out.push(declaredError("range", field, `Row ${n} is not in the table (it has ${table.rows.length} data rows).`));
      continue;
    }
    const prev = sorted.filter((x) => x < i).pop() ?? -1;
    const ok = table.columns.some((c) => {
      const v = numOf(c, table.rows[i][c]);
      if (v === null) return false;
      let all = 0;
      let block = 0;
      let seen = 0;
      table.rows.forEach((r, j) => {
        if (declared.has(j)) return;
        const x = numOf(c, r[c]);
        if (x === null) return;
        seen++;
        all += x;
        if (j > prev && j < i) block += x;
      });
      return seen >= 2 && (close(v, all) || (block !== 0 && close(v, block)));
    });
    if (!ok) out.push(declaredError("mismatch", field, `Row ${n} is not a total: none of its numbers equals the sum of the other rows (or of the rows since the previous total).`));
  }
  return out;
}

/** 选项属性的导入：先按声明的 optionMap（原值 fold 后对上）找，找到就是那个选项的值 */
export function optionFromMap(map: Record<string, string> | undefined, v: string): string | null {
  if (!map) return null;
  const f = fold(v);
  for (const [k, target] of Object.entries(map)) if (fold(k) === f) return target;
  return null;
}
