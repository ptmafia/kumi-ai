// 上传文件导入成团队维护的对象（计划 §F.2「缺什么传什么」，M2-10）。
// 管线：读文件（上传的 / 会话附件 / 资产库里的表格，CSV / TSV / XLSX / JSON）→ 列概况与映射建议 → 用户确认或改映射
//   → 预览（前 N 行转换后的值、逐行校验、按主键统计新增 / 更新 / 不变 / 错误）→ 确认后分批写入（失败可续传，整次一条审计）。
// - 只做一次性导入，不做定时同步；单次最多 IMPORT_MAX_ROWS 行。目标只能是团队维护（native）的已发布类型。
// - 个人信息：要导入的列里有个人信息（映射到 contact / personal 属性，或值像个人信息）时，导入前要工作空间所有者同意（consents.ts）。
//   所有者自己导入：确认即同意（写一条 onto_consents，带文件、列、行数）；别人导入：记一条等待同意的导入，站内通知所有者，
//   所有者在通知 / 本体页上同意后按发起人的身份继续导入，拒绝则作废。
// - 导入记录存在 onto_sync_runs（source = import:<类型>，counts 是 JSON：文件、映射、计数、错误样例、进度）。
// - 预览与结果里个人信息一律打码；错误信息只写列名与原因，不写原值。
import { In } from "typeorm";
import { ApiError, audit, fail, id as newId, now, type Context } from "../store";
import { interpolate, msg, type Params } from "../../shared/i18n/index.ts";
import { repo } from "../db/data-source.ts";
import { Memberships, OntoObjects, OntoSyncRuns, Users, type OntoSyncRunRow } from "../db/entities.ts";
import { getAsset } from "../assets/repo";
import { requestOwnerSetup } from "../assets/notifications.ts";
import { readAssetFile, readStoredBytes, storeAssetBytes } from "../engine/assets";
import { releaseBlob } from "../engine/retention";
import { readHomeUpload, readUpload } from "../engine/uploads";
import { parseTableFile, tableFormatOf, TABLE_MAX_FILE_BYTES } from "../engine/tabular";
import { objectId, keyOf } from "../../shared/ontology/ids.ts";
import { isPiiProperty, maskRecord } from "../../shared/ontology/pii.ts";
import { isBlankCell } from "../../shared/ontology/build/values.ts";
import { AUTO_KEY, type ObjectTypeDef, type PropertyDef } from "../../shared/ontology/types.ts";
import {
  IMPORT_BATCH_ROWS,
  IMPORT_ERROR_SAMPLES,
  IMPORT_MAX_ROWS,
  IMPORT_PREVIEW_ROWS,
  activeMapping,
  consentText,
  convertRow,
  isBlank,
  isBlockingProblem,
  isBareCnMobile,
  piiColumnsOf,
  sensitiveColumns,
  type Cell,
  type ConsentScope,
  type ConsentText,
  type ImportFileRef,
  type ImportMapping,
  type NumberFormats,
  type PiiColumn,
} from "../../shared/ontology/import.ts";
import type { Decimal } from "../../shared/locale-numbers.ts";
import { checkMapping, suggestColumnMapping, type ColumnSuggestion, type MappingProblem } from "../../shared/ontology/build/column-map.ts";
import { profileTable, type BuildNote, type TableProfile } from "../../shared/ontology/build/profile.ts";
import { regionOfTimezone } from "../../shared/pii-formats.ts";
import { columnRuleErrors, rulesForProfile, type ColumnRules } from "../../shared/ontology/build/column-decl.ts";
import { refuseDeclared } from "../../shared/declared/index.ts";
import { tablePii } from "./pii-columns.ts";
import { getOntology } from "./defs.ts";
import { catalogOf, loadInstanceRuntime, type Catalog, type CatType, type InstanceRuntime } from "./catalog.ts";
import { checkObject, insertObject, typeOrFail, updateObject } from "./objects.ts";
import { normalizeObject, valueHash } from "./normalize.ts";
import { CONTEXT_SOURCE_PROP } from "../../shared/ontology/context.ts";
import { consentCoverage, grantConsent, isConsentOwner } from "./consents.ts";

// ---------------------------------------------------------------- 读文件

export type LoadedFile = { name: string; sheet?: string; sheets?: string[]; columns: string[]; rows: Record<string, Cell>[]; total: number };

const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });

/** 读要导入的文件（全部行，最多 IMPORT_MAX_ROWS + 1 行，超出由调用方拒绝）。sessionId：会话附件所在的会话（工具里是当前会话） */
export async function readImportFile(ctx: Context, ref: ImportFileRef, o: { sheet?: string; sessionId?: string } = {}): Promise<LoadedFile> {
  return parseImportBytes(await importFileBytes(ctx, ref, o), o);
}

/** 要导入的文件的原始字节（等所有者同意期间转存时用） */
async function importFileBytes(ctx: Context, ref: ImportFileRef, o: { sessionId?: string } = {}): Promise<{ name: string; mimeType: string; bytes: Uint8Array }> {
  let file: { name: string; mimeType: string; bytes: Uint8Array };
  if (ref.kind === "stored") {
    file = { name: ref.name, mimeType: ref.mimeType, bytes: await readStoredBytes(ctx, ref.sha, msg("等待同意的导入文件已经不在了，请发起人重新上传")) };
  } else if (ref.kind === "upload") {
    const { meta, bytes } = await readHomeUpload(ctx, ref.id);
    file = { name: meta.name, mimeType: meta.mimeType, bytes };
  } else if (ref.kind === "attachment") {
    const sessionId = ref.sessionId ?? o.sessionId;
    if (!sessionId) fail(400, "会话附件要指明会话");
    const { meta, bytes } = await readUpload(ctx, sessionId!, ref.id);
    file = { name: meta.name, mimeType: meta.mimeType, bytes };
  } else {
    const a = await getAsset(asUser(ctx), ref.id, { need: "view", withData: true });
    if (a.kind !== "file") fail(400, "「{name}」不是文件，只能导入 CSV、Excel 表格", { name: a.name });
    const name = String(a.data?.fileName || a.name || "file");
    const mimeType = String(a.data?.mimeType || "application/octet-stream").toLowerCase();
    if (!tableFormatOf({ name, mimeType })) fail(400, "「{name}」不是表格文件：只能导入 CSV、Excel（.xlsx）或 JSON 表格", { name });
    if ((Number(a.data?.size) || 0) > TABLE_MAX_FILE_BYTES) fail(400, "文件超过 {mb} MB，请拆小一点再导入", { mb: TABLE_MAX_FILE_BYTES / 1024 / 1024 });
    const { bytes } = await readAssetFile(asUser(ctx), a.id);
    file = { name, mimeType, bytes };
  }
  return file;
}

function parseImportBytes(file: { name: string; mimeType: string; bytes: Uint8Array }, o: { sheet?: string }): LoadedFile {
  if (!tableFormatOf(file)) fail(400, "「{name}」不是表格文件：只能导入 CSV、Excel（.xlsx）或 JSON 表格", { name: file.name });
  let parsed: ReturnType<typeof parseTableFile>;
  try {
    parsed = parseTableFile(file, { sheet: o.sheet });
  } catch (e) {
    throw new ApiError(400, msg("「{name}」读不出来：{reason}"), { params: { name: file.name, reason: (e as Error).message.slice(0, 200) }, code: "import_unreadable" });
  }
  if (parsed.type === "json") fail(400, "「{name}」不是表格：JSON 要是一组对象（每个对象一行）", { name: file.name });
  const t = (parsed as { type: "table"; table: { columns: string[]; rows: Record<string, Cell>[]; sheet?: string; sheets?: string[] } }).table;
  if (!t.columns.length || !t.rows.length) fail(400, "「{name}」里没有数据：第一行要是列名，下面每行一条", { name: file.name });
  return { name: file.name, ...(t.sheet ? { sheet: t.sheet } : {}), ...(t.sheets ? { sheets: t.sheets } : {}), columns: t.columns, rows: t.rows.slice(0, IMPORT_MAX_ROWS + 1), total: t.rows.length };
}

// ---------------------------------------------------------------- 目标类型

export type ImportTarget = { rt: InstanceRuntime; cat: Catalog; ct: CatType; ontologyTitle: string; timezone: string };

/** 目标类型：已发布、团队维护；发起人对它所在的本体有编辑权限 */
export async function importTarget(ctx: Context, type: string): Promise<ImportTarget> {
  const rt = await loadInstanceRuntime(ctx.workspaceId);
  const cat = catalogOf(rt);
  const ct = typeOrFail(cat, type);
  if (ct.def.origin !== "native") throw new ApiError(400, msg("「{type}」的数据来自集成，不能上传文件导入：在来源系统里维护"), { params: { type: ct.def.title || ct.name }, code: "source_readonly" });
  const a = await getOntology(asUser(ctx), ct.ontologyId, { need: "edit" });
  return { rt, cat, ct, ontologyTitle: a.name, timezone: cat.timezone };
}

const activeProps = (t: ObjectTypeDef) => t.properties.filter((p) => !p.retired);
const isAuto = (t: ObjectTypeDef) => t.primaryKey.length === 1 && t.primaryKey[0] === AUTO_KEY;

// ---------------------------------------------------------------- 画像与映射（M2-3 的 build/：profileTable / suggestColumnMapping / checkMapping）

export type ImportProblem = MappingProblem & { blocking: boolean };
type Analysis = { profile: TableProfile; columns: ColumnSuggestion[]; notes: BuildNote[]; mapping: ImportMapping; problems: ImportProblem[]; pii: PiiColumn[]; skip: Set<number>; decimals: Record<string, Decimal | null>; rules: ColumnRules };

const NUMERIC_TYPES = new Set(["number", "currency", "percentage"]);

/**
 * 数字列的小数点：用户确认的（numberFormats）优先，其次画像整列推断的（「1.234,56」「12,5」这一列按「,」读）。
 * 映射到数字属性、画像又拿不准的列（只有「1.234」这种值）：挡住导入，要用户选（不猜，读错就差 1000 倍写进库）。
 */
function numberDecimals(tg: ImportTarget, profile: TableProfile, mapping: ImportMapping, formats: NumberFormats = {}): { decimals: Record<string, Decimal | null>; problems: MappingProblem[] } {
  const decimals: Record<string, Decimal | null> = {};
  const problems: MappingProblem[] = [];
  for (const c of profile.columns) {
    const chosen = formats[c.column];
    if (chosen === "." || chosen === ",") decimals[c.column] = chosen;
    else if (c.numberFormat) decimals[c.column] = c.numberFormat.decimal;
    const prop = mapping[c.column] ? tg.ct.def.properties.find((x) => x.name === mapping[c.column] && !x.retired) : undefined;
    if (!prop || !NUMERIC_TYPES.has(prop.type) || !c.numberFormat?.ambiguous || decimals[c.column]) continue;
    const example = c.numberFormat.example ?? "1.234";
    const comma = Number(example.replace(/[^\d.,]/g, "").replace(/\./g, "").replace(",", "."));
    problems.push({
      column: c.column,
      property: prop.name,
      severity: "error",
      code: "number_format",
      note: { message: msg("「{column}」的数字写法分不清：「{example}」是 {asDot} 还是 {asComma}？选一下这一列的小数点再导入"), params: { column: c.column, example, asDot: example.replace(/[^\d.]/g, ""), asComma: Number.isFinite(comma) ? String(comma) : example } },
    });
  }
  return { decimals, problems };
}

/** 映射里空串当「不导入」；没写到的列也当不导入 */
const cleanMapping = (columns: string[], m: ImportMapping): ImportMapping => ({ ...Object.fromEntries(columns.map((c) => [c, null])), ...Object.fromEntries(Object.entries(m).map(([k, v]) => [k, typeof v === "string" && v.trim() ? v.trim() : null])) });

/**
 * 一份文件对一个类型：画像、映射建议（没给映射就用建议的）、映射检查、个人信息列。
 * 画像认出的敏感信息列（健康、宗教……）不管映射成什么都不导入；合计行跳过。
 */
async function analyze(ctx: Context, tg: ImportTarget, f: LoadedFile, given?: ImportMapping, formats?: NumberFormats, rules: ColumnRules = {}): Promise<Analysis> {
  const table = { columns: f.columns, rows: f.rows.slice(0, IMPORT_MAX_ROWS) };
  // 个人信息列：规则（画像里）∪ 决策服务（这里问，按表头 + 形状缓存）；决策服务没答的列标未判定，导入前要所有者同意（WP3）
  const pii = await tablePii({ ctx }, table);
  const region = regionOfTimezone(tg.timezone);
  // 模型给各列的声明（WP11：空值写法、是 / 否写法、原值 → 选项）：先按值核对，不对就退回（原因码 + 修正说明）
  const declared = rulesForProfile(rules);
  const profile = profileTable(table, { samples: 3, typeName: tg.ct.name, pii, ...(region ? { region } : {}), ...(Object.keys(declared).length ? { declared } : {}) });
  const optionMaps = Object.fromEntries(Object.entries(rules).filter(([, r]) => r.optionMap).map(([c, r]) => [c, r.optionMap]));
  const suggestion = suggestColumnMapping(table, tg.ct.def, { samples: 3, profile, optionMaps });
  const mapping = cleanMapping(f.columns, given ?? suggestion.mapping);
  for (const c of sensitiveColumns(profile)) mapping[c] = null;
  const optionsOf = (c: string) => {
    const p = mapping[c] ? tg.ct.def.properties.find((x) => x.name === mapping[c] && !x.retired) : undefined;
    return p && (p.type === "single_select" || p.type === "multi_select") ? p.options : undefined;
  };
  refuseDeclared(columnRuleErrors(table, rules, optionsOf));
  const check = checkMapping(table, tg.ct.def, activeMapping(mapping), { profile, optionMaps });
  const nums = numberDecimals(tg, profile, mapping, formats);
  const problems = [...check.problems, ...nums.problems].map((p) => ({ ...p, blocking: isBlockingProblem(p) }));
  // 电话列里的大陆手机号没写国家码：导入时补 +86，预览里写明（真实模型走查 10）
  const notes = [...suggestion.notes];
  for (const [col, prop] of Object.entries(mapping)) {
    const p = prop ? tg.ct.def.properties.find((x) => x.name === prop && !x.retired) : undefined;
    if (p?.type !== "phone") continue;
    const n = table.rows.filter((r) => isBareCnMobile(r[col])).length;
    if (n) notes.push({ message: msg("「{column}」里有 {n} 个手机号没写国家码，按中国大陆号码自动补上 +86 再导入"), params: { column: col, n } });
  }
  // 像个人信息、但对应的属性没标成个人信息的列：导入后按原样保存，界面和 Agent 都能看到原值——样例也写原值，不显示 ***
  // （走查 12 S5：导入卡上是 ***，抽屉和回答里却是明文）。映射到标了个人信息的属性、或不导入的列照样打码
  const columns = suggestion.columns.map((c) => {
    const prop = mapping[c.column] ? tg.ct.def.properties.find((x) => x.name === mapping[c.column] && !x.retired) : undefined;
    if (!c.pii || !prop || isPiiProperty(prop)) return c;
    const raw = table.rows.map((r) => r[c.column]).filter((v) => !isBlankCell(v)).slice(0, 3).map((v) => String(v).trim().slice(0, 80));
    return { ...c, samples: raw };
  });
  return { profile, columns, notes, mapping, problems, pii: piiColumnsOf(mapping, tg.ct.def, profile), skip: new Set(profile.totalRows.map((n) => n - 1)), decimals: nums.decimals, rules };
}

// ---------------------------------------------------------------- 逐行评估（预览与执行共用）

export type RowError = { row: number; message: string; params?: Params; column?: string };
export type RowAction = "create" | "update" | "unchanged" | "skip" | "error";
export type RowEval = { row: number; action: RowAction; key: string | null; oid: string | null; value: Record<string, unknown>; errors: RowError[]; warnings: RowError[] };
export type ImportCounts = { create: number; update: number; unchanged: number; skip: number; error: number };

/** 文件里的行号（第 1 行是列名，数据从第 2 行开始，和 Excel 里看到的一致） */
const rowNo = (i: number) => i + 2;

function errorOf(i: number, e: unknown, props: Map<string, PropertyDef>): RowError {
  if (e instanceof ApiError) {
    const prop = (e.details as { property?: string; properties?: string[] } | undefined)?.property ?? (e.details as { properties?: string[] } | undefined)?.properties?.[0];
    return { row: rowNo(i), message: e.message, ...(e.params ? { params: e.params as Params } : {}), ...(prop ? { column: props.get(prop)?.title || prop } : {}) };
  }
  return { row: rowNo(i), message: msg("这一行写入失败：{reason}"), params: { reason: String((e as Error)?.message ?? e).slice(0, 200) } };
}

const emptyRow = (r: Record<string, Cell>) => Object.values(r).every((v) => isBlank(v));

/** 工作空间成员：id、名字 / 邮箱（小写）→ id；重名记 null */
type MemberIndex = { ids: Set<string>; byName: Map<string, string | null> };
async function memberIndex(workspaceId: string): Promise<MemberIndex> {
  const ms = await repo(Memberships).find({ where: { workspaceId }, select: { userId: true } });
  const users = ms.length ? await repo(Users).find({ where: { id: In(ms.map((m) => m.userId)) }, select: { id: true, name: true, email: true } }) : [];
  const byName = new Map<string, string | null>();
  const add = (k: string | null | undefined, id: string) => {
    const n = (k ?? "").trim().toLowerCase();
    if (!n) return;
    byName.set(n, byName.has(n) && byName.get(n) !== id ? null : id);
  };
  for (const u of users) {
    add(u.name, u.id);
    add(u.email, u.id);
  }
  return { ids: new Set(users.map((u) => u.id)), byName };
}

/**
 * 「成员」类属性（例如营销活动的负责人）：表格里写的是名字或邮箱，换成成员 id。
 * 对不上的（找不到或重名）这一格留空、整行照常导入，记一条提醒——负责人可以导入后在「对象」页签里指定（不因为一列名字让整行出错）。
 */
function resolveMemberCells(value: Record<string, unknown>, props: Map<string, PropertyDef>, members: MemberIndex | null, row: number): RowError[] {
  if (!members) return [];
  const out: RowError[] = [];
  for (const p of props.values()) {
    if (p.type !== "user") continue;
    const v = value[p.name];
    if (typeof v !== "string" || !v.trim() || members.ids.has(v)) continue;
    const id = members.byName.get(v.trim().toLowerCase());
    if (id) value[p.name] = id;
    else {
      delete value[p.name];
      out.push({ row, message: msg("「{column}」里的「{value}」对不上工作空间成员（找不到或重名），这一行先不填，导入后可以在「对象」页签里指定"), params: { column: p.title || p.name, value: v.trim().slice(0, 60) }, column: p.title || p.name });
    }
  }
  return out;
}

/**
 * 评估一批行（不写库）：转换 → 规范化与字段校验 → 主键 → 已有对象（按主键）→ 验证规则。
 * seenKeys：文件里已经出现过的主键（同一主键出现两次，后一行算错误）。
 */
async function evaluate(ctx: Context, tg: ImportTarget, mapping: ImportMapping, rows: Record<string, Cell>[], offset: number, seenKeys: Map<string, number>, skip: Set<number> = new Set(), decimals: Record<string, Decimal | null> = {}, rules: ColumnRules = {}): Promise<RowEval[]> {
  const def = tg.ct.def;
  const props = new Map(activeProps(def).map((p) => [p.name, p]));
  const out: RowEval[] = [];
  const members = [...props.values()].some((p) => p.type === "user") ? await memberIndex(ctx.workspaceId) : null;
  const memberWarnings = new Map<number, RowError[]>();
  const prepared: { i: number; value: Record<string, unknown>; key: string | null; oid: string | null }[] = [];
  for (let j = 0; j < rows.length; j++) {
    const i = offset + j;
    if (emptyRow(rows[j]) || skip.has(i)) {
      out[j] = { row: rowNo(i), action: "skip", key: null, oid: null, value: {}, errors: [], warnings: [] };
      continue;
    }
    const value = convertRow(rows[j], mapping, props, tg.timezone, decimals, rules);
    const mw = resolveMemberCells(value, props, members, rowNo(i));
    if (mw.length) memberWarnings.set(i, mw);
    let key: string | null = null;
    if (!isAuto(def)) {
      try {
        key = keyOf(def, normalizeObject({ properties: activeProps(def).filter((p) => def.primaryKey.includes(p.name)) }, Object.fromEntries(def.primaryKey.map((k) => [k, value[k]])), { mode: "insert" }));
      } catch (e) {
        out[j] = { row: rowNo(i), action: "error", key: null, oid: null, value, errors: [errorOf(i, e, props)], warnings: [] };
        continue;
      }
      if (key === null) {
        out[j] = { row: rowNo(i), action: "error", key: null, oid: null, value, errors: [{ row: rowNo(i), message: msg("主键「{properties}」是空的：这一行没法判断是新增还是更新"), params: { properties: def.primaryKey.map((k) => props.get(k)?.title || k).join("、") } }], warnings: [] };
        continue;
      }
      const first = seenKeys.get(key);
      if (first !== undefined && first !== i) {
        out[j] = { row: rowNo(i), action: "error", key, oid: null, value, errors: [{ row: rowNo(i), message: msg("和第 {first} 行的主键重复：同一条数据只能出现一次"), params: { first: rowNo(first) } }], warnings: [] };
        continue;
      }
      seenKeys.set(key, i);
    }
    prepared.push({ i, value, key, oid: key === null ? null : objectId(ctx.workspaceId, tg.ct.name, key) });
  }
  // 已有对象（按主键）：一次查出来
  const oids = prepared.map((p) => p.oid).filter((x): x is string => !!x);
  const existing = new Map<string, { value: Record<string, unknown>; valueHash: string; deleted: boolean; version: number }>();
  for (let k = 0; k < oids.length; k += 500)
    for (const r of await repo(OntoObjects).find({ where: { workspaceId: ctx.workspaceId, id: In(oids.slice(k, k + 500)) }, select: { id: true, value: true, valueHash: true, deletedAt: true, version: true } }))
      existing.set(r.id, { value: JSON.parse(r.value || "{}"), valueHash: r.valueHash, deleted: r.deletedAt !== null && r.deletedAt !== undefined, version: Number(r.version) });
  for (const p of prepared) {
    const j = p.i - offset;
    const old = p.oid ? existing.get(p.oid) : undefined;
    const live = old && !old.deleted ? old : undefined;
    try {
      const core = live ? normalizeObject(def, p.value, { mode: "patch", existing: live.value, userId: ctx.userId }) : normalizeObject(def, p.value, { mode: "insert", userId: ctx.userId });
      if (live && valueHash(core) === live.valueHash) {
        out[j] = { row: rowNo(p.i), action: "unchanged", key: p.key, oid: p.oid, value: core, errors: [], warnings: memberWarnings.get(p.i) ?? [] };
        continue;
      }
      const sys = { _oid: p.oid ?? "", _key: p.key ?? "", _type: tg.ct.name, _origin: "native" };
      const check = await checkObject(tg.cat, ctx.workspaceId, tg.ct.name, { ...core, ...sys }, live ? { ...live.value, ...sys } : null, null);
      if (check.errors.length) {
        const h = check.errors[0];
        out[j] = { row: rowNo(p.i), action: "error", key: p.key, oid: p.oid, value: core, errors: [{ row: rowNo(p.i), message: h.message, ...(h.params ? { params: h.params as Params } : {}) }], warnings: [] };
        continue;
      }
      out[j] = { row: rowNo(p.i), action: live ? "update" : "create", key: p.key, oid: p.oid, value: core, errors: [], warnings: [...(memberWarnings.get(p.i) ?? []), ...check.warnings.map((w) => ({ row: rowNo(p.i), message: w.message, ...(w.params ? { params: w.params as Params } : {}) }))] };
    } catch (e) {
      out[j] = { row: rowNo(p.i), action: "error", key: p.key, oid: p.oid, value: p.value, errors: [errorOf(p.i, e, props)], warnings: [] };
    }
  }
  return out;
}

const tally = (list: RowEval[], c: ImportCounts = { create: 0, update: 0, unchanged: 0, skip: 0, error: 0 }): ImportCounts => {
  for (const r of list) c[r.action]++;
  return c;
};

// ---------------------------------------------------------------- 预览

/** numberFormats：画像拿不准小数点的列，用户选的「.」或「,」；columnRules：模型给各列的声明（空值写法、是 / 否写法、原值 → 选项；WP11） */
export type ImportInput = { file: ImportFileRef; type: string; mapping?: ImportMapping; sheet?: string; numberFormats?: NumberFormats; columnRules?: ColumnRules };

export type PiiInfo = {
  /** 要所有者同意的个人信息列（已经被同意覆盖的属性不再列，见 covered） */
  columns: PiiColumn[];
  /** 已经同意过保存的个人信息列（类型级同意或以前的导入）：这次不再问（真实模型走查 8：同一列前后同意 3 次） */
  covered: PiiColumn[];
  /** 要所有者同意（要导入的列里有还没被同意覆盖的个人信息；同意书写明这次的文件与行数） */
  needsConsent: boolean;
  /** 发起人就是所有者（确认即同意） */
  owner: boolean;
  ownerName: string;
  text: ConsentText;
  /**
   * 像个人信息、但属性没标成个人信息的列（不管同意过没有）：按原样保存，界面和 Agent 都能看到原值（走查 12 S5）。
   * markChanges 是把这些属性标成个人信息的变更（交给 save_ontology；公共类型会拆进公共本体的待处理）
   */
  unmarked: PiiColumn[];
  markChanges: { op: "update"; kind: "property"; type: string; name: string; before: Omit<PropertyDef, "synonyms" | "description">; value: Omit<PropertyDef, "synonyms" | "description"> }[];
};

export type ImportPreview = {
  file: { name: string; sheet?: string; sheets?: string[]; rows: number; columns: string[] };
  type: { name: string; title: string; ontologyId: string; ontologyTitle: string; primaryKey: string[]; titleProperty: string; properties: { name: string; title: string; type: string; required: boolean; pii: string; key: boolean }[] };
  /** 每一列：画像出来的类型、候选属性（得分与理由）、建议、问题、像不像个人信息、样例（个人信息已打码）——M2-3 的 ColumnSuggestion */
  columns: ColumnSuggestion[];
  notes: BuildNote[];
  mapping: ImportMapping;
  /** 映射的问题（M2-3 的 checkMapping）；blocking 的挡住整次导入，其余只提醒 */
  problems: ImportProblem[];
  preview: { row: number; action: RowAction; value: Record<string, unknown>; errors: RowError[]; warnings: RowError[] }[];
  counts: ImportCounts;
  errors: RowError[];
  pii: PiiInfo;
  tooMany: boolean;
  limits: { maxRows: number; previewRows: number };
  /** 给 import_objects 的参数（映射确认后原样传） */
  importArgs: ImportInput;
};

async function ownerName(workspaceId: string): Promise<string> {
  const m = await repo(Memberships).findOne({ where: { workspaceId, role: "owner" }, select: { userId: true } });
  if (!m) return "";
  return (await repo(Users).findOne({ where: { id: m.userId }, select: { id: true, name: true } }))?.name ?? "";
}

/** 个人信息列分成还要同意的、已经被同意覆盖的（looks 列的属性没标成个人信息，同意记录里也有它时同样算覆盖） */
async function splitCovered(ctx: Context, tg: ImportTarget, pii: PiiColumn[]): Promise<{ uncovered: PiiColumn[]; covered: PiiColumn[] }> {
  if (!pii.length) return { uncovered: [], covered: [] };
  const cov = await consentCoverage(ctx.workspaceId);
  const hit = (c: PiiColumn) => cov.covers(tg.ct.ontologyId, tg.ct.name, c.property);
  return { uncovered: pii.filter((c) => !hit(c)), covered: pii.filter(hit) };
}

async function piiInfo(ctx: Context, tg: ImportTarget, all: PiiColumn[], file: string, rows: number, profile: TableProfile): Promise<PiiInfo> {
  const { uncovered: columns, covered } = await splitCovered(ctx, tg, all);
  const needsConsent = columns.length > 0;
  const scope = consentScopeOf(tg, columns, { file, rows });
  const unmarked = all.filter((c) => c.level === "looks");
  const markChanges = unmarked.flatMap((c) => {
    const p = tg.ct.def.properties.find((x) => x.name === c.property);
    if (!p) return [];
    const { synonyms: _s, description: _d, ...shell } = p;
    const level = profile.columns.find((x) => x.column === c.column)?.pii?.level === "contact" ? "contact" : "personal";
    return [{ op: "update" as const, kind: "property" as const, type: tg.ct.name, name: p.name, before: shell, value: { ...shell, pii: level as PropertyDef["pii"] } }];
  });
  return { columns, covered, needsConsent, owner: isConsentOwner(ctx), ownerName: needsConsent ? await ownerName(ctx.workspaceId) : "", text: needsConsent ? consentText(scope, columns, tg.ontologyTitle) : [], unmarked, markChanges };
}

function consentScopeOf(tg: ImportTarget, columns: PiiColumn[], o: { file: string; rows: number; importId?: string }): ConsentScope {
  return {
    kind: "upload_import",
    ontologyId: tg.ct.ontologyId,
    type: tg.ct.name,
    typeTitle: tg.ct.def.title || tg.ct.name,
    properties: [...new Set(columns.map((c) => c.property))],
    file: o.file,
    columns: columns.map((c) => c.column),
    rows: o.rows,
    ...(o.importId ? { importId: o.importId } : {}),
  };
}

const usedFormats = (f: NumberFormats | undefined): f is NumberFormats => !!f && Object.keys(f).length > 0;
const usedRules = (r: ColumnRules | undefined): r is ColumnRules => !!r && Object.keys(r).length > 0;

/** 文件超过行数上限：拒绝，提示拆开 */
function assertRowLimit(f: LoadedFile) {
  if (f.total > IMPORT_MAX_ROWS) throw new ApiError(400, msg("「{name}」有 {rows} 行，一次最多导入 {max} 行：请拆成几个文件分别导入"), { params: { name: f.name, rows: f.total, max: IMPORT_MAX_ROWS }, code: "import_too_many_rows" });
}

/**
 * 预览：读文件、列概况、映射（没给就用建议）、映射问题、前 N 行转换后的值（个人信息打码）与逐行校验，
 * 全部行按主键统计新增 / 更新 / 不变 / 跳过 / 错误，以及要不要所有者同意。
 */
export async function previewImport(ctx: Context, input: ImportInput, o: { sessionId?: string; previewRows?: number } = {}): Promise<ImportPreview> {
  const tg = await importTarget(ctx, input.type);
  const f = await readImportFile(ctx, input.file, { sheet: input.sheet, sessionId: o.sessionId });
  const tooMany = f.total > IMPORT_MAX_ROWS;
  const rows = f.rows.slice(0, IMPORT_MAX_ROWS);
  const a = await analyze(ctx, tg, f, input.mapping, input.numberFormats, input.columnRules);
  const mapping = a.mapping;
  const blocking = a.problems.some((x) => x.blocking);
  const evals = blocking ? [] : await evaluate(ctx, tg, mapping, rows, 0, new Map(), a.skip, a.decimals, a.rules);
  const def = tg.ct.def;
  const props = activeProps(def);
  const n = Math.min(Math.max(1, o.previewRows ?? IMPORT_PREVIEW_ROWS), 100);
  return {
    file: { name: f.name, ...(f.sheet ? { sheet: f.sheet } : {}), ...(f.sheets ? { sheets: f.sheets } : {}), rows: f.total, columns: f.columns },
    type: {
      name: tg.ct.name,
      title: def.title || tg.ct.name,
      ontologyId: tg.ct.ontologyId,
      ontologyTitle: tg.ontologyTitle,
      primaryKey: def.primaryKey,
      titleProperty: def.titleProperty,
      properties: props.map((p) => ({ name: p.name, title: p.title || p.name, type: p.type, required: !!p.required, pii: p.pii ?? "none", key: def.primaryKey.includes(p.name) })),
    },
    columns: a.columns,
    notes: a.notes,
    mapping,
    problems: a.problems,
    preview: evals.slice(0, n).map((r) => ({ row: r.row, action: r.action, value: maskRecord(props, r.value), errors: r.errors, warnings: r.warnings })),
    counts: tally(evals),
    errors: evals.flatMap((r) => r.errors).slice(0, IMPORT_ERROR_SAMPLES),
    pii: await piiInfo(ctx, tg, a.pii, f.name, Math.min(f.total, IMPORT_MAX_ROWS), a.profile),
    tooMany,
    limits: { maxRows: IMPORT_MAX_ROWS, previewRows: n },
    importArgs: { file: input.file, type: tg.ct.name, mapping, ...(input.sheet ? { sheet: input.sheet } : {}), ...(usedFormats(input.numberFormats) ? { numberFormats: input.numberFormats } : {}), ...(usedRules(input.columnRules) ? { columnRules: input.columnRules } : {}) },
  };
}

// ---------------------------------------------------------------- 导入记录

export type ImportStatus = "pending_consent" | "running" | "done" | "failed" | "rejected";

export type ImportRun = {
  id: string;
  status: ImportStatus;
  ontologyId: string;
  type: string;
  typeTitle: string;
  file: { ref: ImportFileRef; name: string; sheet?: string };
  mapping: ImportMapping;
  /** 用户确认的数字小数点（画像拿不准的列） */
  numberFormats?: NumberFormats;
  /** 模型给各列的声明（WP11） */
  columnRules?: ColumnRules;
  rows: number;
  /** 下一批从第几行（0 起）开始：续传用 */
  cursor: number;
  counts: ImportCounts;
  errors: RowError[];
  pii: PiiColumn[];
  requestedBy: string;
  requestedByName?: string;
  approvedBy?: string;
  consentId?: string;
  sessionId?: string;
  startedAt: number;
  finishedAt: number | null;
  heartbeatAt: number;
  error?: string;
};

type Stored = Omit<ImportRun, "id" | "status" | "ontologyId" | "startedAt" | "finishedAt" | "cursor" | "error" | "requestedByName">;

const runOf = (r: OntoSyncRunRow): ImportRun => {
  const s = JSON.parse(r.counts || "{}") as Stored;
  return {
    ...s,
    id: r.id,
    status: r.status as ImportStatus,
    ontologyId: r.ontologyId,
    cursor: Number(r.cursorAfter ?? 0) || 0,
    startedAt: Number(r.startedAt),
    finishedAt: r.finishedAt === null || r.finishedAt === undefined ? null : Number(r.finishedAt),
    ...(r.error ? { error: r.error } : {}),
  };
};

async function saveRun(run: ImportRun, workspaceId: string, insert = false): Promise<void> {
  const { id, status, ontologyId, startedAt, finishedAt, cursor, error, requestedByName: _n, ...rest } = run;
  const row = { workspaceId, ontologyId, source: `import:${run.type}`.slice(0, 120), status, counts: JSON.stringify(rest), calls: cursor, cursorBefore: null, cursorAfter: String(cursor), error: error ?? null, startedAt, finishedAt };
  if (insert) await repo(OntoSyncRuns).insert({ id, ...row });
  else await repo(OntoSyncRuns).update({ id, workspaceId }, row);
}

export async function getImport(ctx: Context, id: string): Promise<ImportRun> {
  const r = await repo(OntoSyncRuns).findOne({ where: { workspaceId: ctx.workspaceId, id } });
  if (!r || !r.source.startsWith("import:")) fail(404, "找不到这次导入");
  const run = runOf(r!);
  // 只有发起人和所有者能看到这次导入（等待同意期间转存的文件只经它读）
  if (run.requestedBy !== ctx.userId && ctx.role !== "owner") fail(404, "找不到这次导入");
  return withNames([run]).then((x) => x[0]);
}

async function withNames(list: ImportRun[]): Promise<ImportRun[]> {
  const ids = [...new Set(list.map((r) => r.requestedBy))];
  if (!ids.length) return list;
  const names = new Map((await repo(Users).find({ where: { id: In(ids) }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  return list.map((r) => ({ ...r, requestedByName: names.get(r.requestedBy) ?? "" }));
}

/** 最近的导入（status 可选；所有者看全部，其余人看自己发起的） */
export async function listImports(ctx: Context, o: { status?: ImportStatus; type?: string; limit?: number } = {}): Promise<ImportRun[]> {
  const qb = repo(OntoSyncRuns).createQueryBuilder("r").where("r.workspaceId = :ws", { ws: ctx.workspaceId });
  if (o.type) qb.andWhere("r.source = :src", { src: `import:${o.type}` });
  else qb.andWhere("r.source LIKE :p", { p: "import:%" });
  if (o.status) qb.andWhere("r.status = :st", { st: o.status });
  const rows = await qb.orderBy("r.startedAt", "DESC").take(Math.min(Math.max(o.limit ?? 30, 1), 100)).getMany();
  const runs = rows.map(runOf).filter((r) => ctx.role === "owner" || r.requestedBy === ctx.userId);
  return withNames(runs);
}

// ---------------------------------------------------------------- 发起、同意、执行

export type StartInput = ImportInput & { consent?: boolean; sessionId?: string };
export type StartResult = { run: ImportRun; waiting: boolean; notified?: number };

/**
 * 发起导入：校验映射；有个人信息列时——所有者要 consent: true（确认即同意，写同意记录）；不是所有者 → 记成等待同意、通知所有者。
 * 返回导入记录（还没执行；调用方接着 runImport，或等所有者同意）。
 */
export async function startImport(ctx: Context, input: StartInput): Promise<StartResult> {
  const tg = await importTarget(ctx, input.type);
  const f = await readImportFile(ctx, input.file, { sheet: input.sheet, sessionId: input.sessionId });
  assertRowLimit(f);
  const a = await analyze(ctx, tg, f, input.mapping, input.numberFormats, input.columnRules);
  const mapping = a.mapping;
  const issues = a.problems.filter((x) => x.blocking);
  if (issues.length) throw new ApiError(400, issues[0].note.message, { params: issues[0].note.params, code: "import_mapping", details: { problems: issues } });
  // 已经被同意覆盖的个人信息列不再问（类型级同意、以前的导入）；只为还没同意的列写同意 / 等所有者同意
  const pii = (await splitCovered(ctx, tg, a.pii)).uncovered;
  const t = now();
  const run: ImportRun = {
    id: newId("oi"),
    status: "running",
    ontologyId: tg.ct.ontologyId,
    type: tg.ct.name,
    typeTitle: tg.ct.def.title || tg.ct.name,
    file: { ref: input.file.kind === "attachment" ? { ...input.file, sessionId: input.file.sessionId ?? input.sessionId } : input.file, name: f.name, ...(f.sheet ? { sheet: f.sheet } : {}) },
    mapping,
    ...(usedFormats(input.numberFormats) ? { numberFormats: input.numberFormats } : {}),
    ...(usedRules(input.columnRules) ? { columnRules: input.columnRules } : {}),
    rows: f.total,
    cursor: 0,
    counts: { create: 0, update: 0, unchanged: 0, skip: 0, error: 0 },
    errors: [],
    pii,
    requestedBy: ctx.userId,
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    startedAt: t,
    finishedAt: null,
    heartbeatAt: t,
  };
  if (pii.length) {
    if (isConsentOwner(ctx)) {
      if (input.consent !== true) throw new ApiError(400, msg("这次导入含个人信息：要你先同意保存（看清同意书后勾选同意）"), { code: "import_consent_required" });
      const consent = await grantConsent(ctx, consentScopeOf(tg, pii, { file: f.name, rows: f.total, importId: run.id }), consentText(consentScopeOf(tg, pii, { file: f.name, rows: f.total }), pii, tg.ontologyTitle));
      run.consentId = consent.id;
      run.approvedBy = ctx.userId;
    } else {
      run.status = "pending_consent";
      // 等所有者同意可能要好几天：文件转存进文件存储（与资产文件同一个内容寻址存储，不过期；只经这次导入读，发起人和所有者才能看到这次导入）
      const raw = await importFileBytes(ctx, input.file, { sessionId: input.sessionId });
      const sha = await storeAssetBytes(ctx, raw.bytes);
      run.file = { ...run.file, ref: { kind: "stored", sha, name: raw.name, mimeType: raw.mimeType } };
      await saveRun(run, ctx.workspaceId, true);
      await audit(ctx, "ontology.data_import.file_saved", tg.ct.ontologyId, { importId: run.id, file: f.name, bytes: raw.bytes.byteLength, sha: sha.slice(0, 12) });
      const notified = await requestOwnerSetup(ctx, { assetId: tg.ct.ontologyId, data: { topic: "ontology_consent", assetKind: "ontology", name: run.typeTitle, file: f.name, rows: f.total, importId: run.id } });
      await audit(ctx, "ontology.data_import.request", tg.ct.ontologyId, { importId: run.id, type: run.type, rows: f.total, columns: pii.map((c) => c.column) });
      return { run: (await withNames([run]))[0], waiting: true, notified };
    }
  }
  await saveRun(run, ctx.workspaceId, true);
  return { run, waiting: false };
}

/** 发起人的身份（所有者同意后按发起人继续导入）；已不是成员 → 403 */
async function requesterCtx(workspaceId: string, userId: string): Promise<Context> {
  const m = await repo(Memberships).findOne({ where: { workspaceId, userId }, select: { role: true } });
  if (!m) throw new ApiError(403, msg("发起这次导入的人已经不在工作空间里了"), { code: "import_requester_gone" });
  return { workspaceId, userId, role: m.role as Context["role"] };
}

/** 所有者同意一次等待中的导入：写同意记录，然后按发起人的身份执行 */
export async function approveImport(ctx: Context, id: string, o: { wait?: boolean } = {}): Promise<ImportRun> {
  if (!isConsentOwner(ctx)) throw new ApiError(403, msg("只有工作空间所有者可以同意保存个人信息"), { code: "owner_consent_required" });
  const run = await getImport(ctx, id);
  if (run.status !== "pending_consent") fail(409, "这次导入已经处理过了");
  const who = await requesterCtx(ctx.workspaceId, run.requestedBy);
  const tg = await importTarget(who, run.type);
  const f = await readImportFile(who, run.file.ref, { sheet: run.file.sheet });
  const pii = (await splitCovered(ctx, tg, (await analyze(ctx, tg, f, run.mapping, run.numberFormats, run.columnRules)).pii)).uncovered;
  const claimed = await repo(OntoSyncRuns).update({ workspaceId: ctx.workspaceId, id, status: "pending_consent" }, { status: "running" });
  if (!claimed.affected) fail(409, "这次导入已经处理过了");
  // 等待期间这些列已经被别的同意覆盖了（例如所有者在「待处理」里同意了类型）：不再写同意记录
  const consent = pii.length ? await grantConsent(ctx, consentScopeOf(tg, pii, { file: f.name, rows: f.total, importId: id }), consentText(consentScopeOf(tg, pii, { file: f.name, rows: f.total }), pii, tg.ontologyTitle)) : null;
  const next: ImportRun = { ...run, status: "running", pii, ...(consent ? { consentId: consent.id } : {}), approvedBy: ctx.userId, heartbeatAt: now() };
  await saveRun(next, ctx.workspaceId);
  const job = runImport(who, id);
  if (o.wait) return job;
  job.catch(() => {});
  return next;
}

/** 所有者拒绝一次等待中的导入 */
export async function rejectImport(ctx: Context, id: string): Promise<ImportRun> {
  if (!isConsentOwner(ctx)) throw new ApiError(403, msg("只有工作空间所有者可以同意保存个人信息"), { code: "owner_consent_required" });
  const run = await getImport(ctx, id);
  if (run.status !== "pending_consent") fail(409, "这次导入已经处理过了");
  const next: ImportRun = { ...run, status: "rejected", finishedAt: now(), approvedBy: ctx.userId };
  await saveRun(next, ctx.workspaceId);
  await audit(ctx, "ontology.data_import.reject", run.ontologyId, { importId: id, type: run.type });
  await dropStoredFile(ctx, next, "rejected");
  return next;
}

/** 同意或拒绝之后清理转存的文件（还被资产或别的导入引用时保留），记审计 */
async function dropStoredFile(ctx: Context, run: ImportRun, reason: "done" | "rejected"): Promise<void> {
  const ref = run.file.ref;
  if (ref.kind !== "stored") return;
  const removed = await releaseBlob(ctx.workspaceId, ref.sha);
  await audit(ctx, "ontology.data_import.file_removed", run.ontologyId, { importId: run.id, file: run.file.name, reason, removed });
}

/** 背景信息（shared/ontology/context.ts）没映射「来源」列时记上文件名：Kumi 引用时写「来源：上传 xxx.xlsx」 */
function withImportSource(def: { context?: unknown; properties: { name: string; retired?: boolean }[] }, value: Record<string, unknown>, file: string): Record<string, unknown> {
  if (!def.context || !def.properties.some((p) => p.name === CONTEXT_SOURCE_PROP && !p.retired)) return value;
  const cur = value[CONTEXT_SOURCE_PROP];
  // i18n-ignore：写进数据的来源说明（团队内容，和文件名一起显示）
  return cur === undefined || cur === null || cur === "" ? { ...value, [CONTEXT_SOURCE_PROP]: `上传：${file}`.slice(0, 200) } : value;
}

/** 还在跑但这么久没动静的导入，算中断了（可以续传） */
export const IMPORT_STALE_MS = 2 * 60_000;

/**
 * 执行（或续传）一次导入：从 cursor 起按批写入；每批之后记下进度。行的错误只记下、不中断；
 * 数据库出错等整批失败 → 状态 failed，下次从这批续传（已写入的按主键更新，不会重复）。
 */
export async function runImport(ctx: Context, id: string): Promise<ImportRun> {
  const row = await repo(OntoSyncRuns).findOne({ where: { workspaceId: ctx.workspaceId, id } });
  if (!row) fail(404, "找不到这次导入");
  let run = runOf(row!);
  if (run.status !== "running") fail(409, "这次导入现在不能执行");
  const tg = await importTarget(ctx, run.type);
  const f = await readImportFile(ctx, run.file.ref, { sheet: run.file.sheet });
  assertRowLimit(f);
  const def = tg.ct.def;
  // 个人信息：执行时再核一次（映射或类型可能变了）——有没被同意覆盖的个人信息列就停下。
  // 未判定的列不在这里挡：发起 / 同意时已经核过（那时决策服务答了才没算进去），执行时决策服务碰巧没答不该让导入中途停下
  const a = await analyze(ctx, tg, f, run.mapping, run.numberFormats, run.columnRules);
  const pii = a.pii.filter((c) => c.level !== "unverified");
  const cov = await consentCoverage(ctx.workspaceId);
  const uncovered = pii.filter((c) => !cov.covers(tg.ct.ontologyId, def.name, c.property));
  if (uncovered.length) {
    run = { ...run, status: "failed", error: interpolate(msg("这次导入含个人信息「{columns}」，还没有所有者的同意"), { columns: uncovered.map((c) => c.column).join("、") }), finishedAt: now() };
    await saveRun(run, ctx.workspaceId);
    return run;
  }
  // 已写过的主键（续传时，前面批次的主键要算进「文件里重复」的判断）
  const seen = new Map<string, number>();
  if (run.cursor > 0) await evaluate(ctx, tg, a.mapping, f.rows.slice(0, run.cursor), 0, seen, a.skip, a.decimals, a.rules).catch(() => []);
  try {
    for (let start = run.cursor; start < f.rows.length; start += IMPORT_BATCH_ROWS) {
      const batch = f.rows.slice(start, start + IMPORT_BATCH_ROWS);
      const evals = await evaluate(ctx, tg, a.mapping, batch, start, seen, a.skip, a.decimals, a.rules);
      for (const e of evals) {
        if (e.action === "create" || e.action === "update") {
          try {
            if (e.action === "update" && e.oid) {
              const props = new Map(activeProps(def).map((p) => [p.name, p]));
              const patch = convertRow(batch[e.row - 2 - start], a.mapping, props, tg.timezone, a.decimals, a.rules);
              // 成员列：和评估时一样换成成员 id，对不上的不改原值
              for (const p of props.values()) if (p.type === "user" && Object.hasOwn(patch, p.name)) { if (Object.hasOwn(e.value, p.name)) patch[p.name] = e.value[p.name]; else delete patch[p.name]; }
              await updateObject(ctx, tg.rt, e.oid, patch, { via: { import: id } });
            }
            else await insertObject(ctx, tg.rt, tg.ct.name, withImportSource(def, e.value, run.file.name), { via: { import: id } });
            run.counts[e.action]++;
          } catch (err) {
            if (!(err instanceof ApiError)) throw err;
            run.counts.error++;
            if (run.errors.length < IMPORT_ERROR_SAMPLES) run.errors.push(errorOf(e.row - 2, err, new Map(activeProps(def).map((p) => [p.name, p]))));
          }
        } else {
          run.counts[e.action]++;
          if (e.action === "error") for (const er of e.errors) if (run.errors.length < IMPORT_ERROR_SAMPLES) run.errors.push(er);
        }
      }
      run.cursor = Math.min(start + IMPORT_BATCH_ROWS, f.rows.length);
      run.heartbeatAt = now();
      await saveRun(run, ctx.workspaceId);
    }
    run = { ...run, status: "done", finishedAt: now() };
    await saveRun(run, ctx.workspaceId);
  } catch (e) {
    run = { ...run, status: "failed", error: String((e as Error)?.message ?? e).slice(0, 500), finishedAt: now() };
    await saveRun(run, ctx.workspaceId);
  }
  await audit(ctx, "ontology.data_import", run.ontologyId, {
    importId: id,
    type: run.type,
    file: run.file.name,
    rows: run.rows,
    status: run.status,
    ...run.counts,
    ...(run.consentId ? { consentId: run.consentId } : {}),
    ...(run.pii.length ? { piiColumns: run.pii.map((c) => c.column) } : {}),
  });
  if (run.status === "done") await dropStoredFile(ctx, run, "done");
  // 导入的是分组规则的目标或成员（例如营销活动）：按已发布的分组规则归类，发布后导入的清单马上能按营销活动算
  if (run.status === "done" && (run.counts.create || run.counts.update) && (await groupingTouches(ctx, run.type))) {
    const { applyPublishedGrouping } = await import("./publish.ts");
    await applyPublishedGrouping(ctx);
  }
  return (await withNames([run]))[0];
}

/** 公共本体已发布的分组规则用到这个类型（目标或成员）：按全名或去掉场景前缀的名字比；读不到公共本体时 false */
async function groupingTouches(ctx: Context, type: string): Promise<boolean> {
  const { getOntology, ontologyData } = await import("./defs.ts");
  const pub = await getOntology(ctx, "core", { need: "view" }).then((a) => ontologyData(a).published, () => null);
  if (!pub?.groupingRules?.length) return false;
  const bare = type.slice(type.lastIndexOf(".") + 1);
  return pub.groupingRules.some((r) => {
    const l = pub.links.find((x) => x.name === r.link);
    return [r.target.type, l?.from, l?.to].some((n) => n === type || n === bare);
  });
}

/** 续传：失败的、或中断了（运行中但很久没动静）的导入，从上次的进度接着写 */
export async function resumeImport(ctx: Context, id: string, o: { wait?: boolean } = {}): Promise<ImportRun> {
  const run = await getImport(ctx, id);
  if (run.requestedBy !== ctx.userId && ctx.role !== "owner") fail(403, "只有发起人或所有者可以续传这次导入");
  const stale = run.status === "running" && now() - run.heartbeatAt > IMPORT_STALE_MS;
  if (run.status !== "failed" && !stale) fail(409, "这次导入现在不能续传");
  const who = run.requestedBy === ctx.userId ? ctx : await requesterCtx(ctx.workspaceId, run.requestedBy);
  const claimed = await repo(OntoSyncRuns).update({ workspaceId: ctx.workspaceId, id, status: run.status }, { status: "running", error: null, finishedAt: null });
  if (!claimed.affected) fail(409, "这次导入现在不能续传");
  const job = runImport(who, id);
  if (o.wait) return job;
  job.catch(() => {});
  return { ...run, status: "running" };
}

/** 给模型的一句话结果（中文；工具结果用） */
export function importSummary(run: ImportRun): string {
  const c = run.counts;
  if (run.status === "pending_consent") return interpolate("这次导入含个人信息，已通知工作空间所有者确认；所有者同意后自动导入「{type}」（{rows} 行）。", { type: run.typeTitle, rows: run.rows });
  if (run.status === "rejected") return interpolate("所有者没有同意这次导入，没有写入任何数据。", {});
  if (run.status === "failed") return interpolate("导入中断：{error}。已写入 {done} 行，可以续传。", { error: run.error ?? "", done: c.create + c.update });
  return interpolate("已导入「{type}」：新增 {create}、更新 {update}、没变 {unchanged}、跳过空行 {skip}、出错 {error}。", { type: run.typeTitle, ...c });
}
