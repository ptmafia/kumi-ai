/**
 * 上传的表哪些列是个人信息（计划 WP3；语言无关设计 §3.1 列 pii、§3.4 pii_columns；发布门槛 I07）。
 * 规则（列名词表 + 值的格式，快路）、决策服务 pii_columns、模型声明三方取并集，只升不降（shared/pii-columns.ts）。
 *
 * piiOfColumns：一张表问一次决策服务（每列一道题，只给表头和样本形状，不给原值；超过 40 列分几次同时问）。
 *   - 结果按「表头 + 形状」逐列缓存（进程内，最多 4000 列）；只缓存答出来的列，没答的下次再问；同一张表同时问只发一次。
 *   - 开关 KUMI_DECIDE_PII_COLUMNS：on（默认）按结论升档；shadow 照常问、只记录，行为和关掉一样；off 不问。
 *   - 未判定（unverified）：开关 on、决策服务这次没答（超时 / 出错 / 取消 / 这一列没答案），规则和声明也都没说是。
 *     没有分类器（这个部署没有决策服务）不算未判定——和原来一样只看规则与声明。
 *   决策服务的结论只会让列变得更严，不会让规则或声明判为个人信息的列降级。
 *
 * 用在：上传导入（server/ontology/import.ts，未判定的列要所有者同意）、propose_type_from_data（scratch-tools.ts，带模型声明）、
 * 读附件 / 读资产里的表格（server/engine/tools.ts → readMasks：按列打码，未判定的列逐格按格式打码）、
 * 自动应用前核对新加的属性（auto-apply.ts → piiLooksForAdds：像个人信息或未判定的不自动应用，改为评审）。
 */
import { decideMode, decideOnce, type DecideScope, type DecideStatus } from "../engine/decide/index.ts";
import { PII_MAX_COLUMNS, type PiiColumn } from "../engine/decide/kinds/pii-columns.ts";
import type { DeclaredPiiLevel } from "../../shared/declared/types.ts";
import type { ChangeOp, PropertyDef } from "../../shared/ontology/types.ts";
import { columnShapes, isPersonal, maxPii, readMaskOf, type ColumnPii } from "../../shared/pii-columns.ts";
import { personalColumn, type ColumnMask } from "../../shared/pii-text.ts";

const CACHE_MAX = 4000;
const cache = new Map<string, DeclaredPiiLevel>();
const inflight = new Map<string, Promise<Asked>>();

const keyOf = (c: PiiColumn) => JSON.stringify([c.header.normalize("NFKC").trim(), c.shapes]);
const remember = (k: string, v: DeclaredPiiLevel) => {
  cache.delete(k);
  cache.set(k, v);
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
};

/** 测试用：清空缓存 */
export function _clearPiiCacheForTests(): void {
  cache.clear();
  inflight.clear();
}

export type PiiTableInput = { header: string; values: unknown[] }[];
export type PiiOfColumns = {
  /** 列名 → 档位（决策服务 ∪ 声明 ∪ 规则；未判定见上） */
  levels: Record<string, ColumnPii>;
  /** 每列的样本形状（读附件按形状区分名字和证件号） */
  shapes: Record<string, string[]>;
  /** 决策服务这一次：decided / cached（全部命中缓存）/ 其余同 Decision.status；没问是 off / shadow 时照样是问的结果 */
  status: DecideStatus | "cached";
  mode: ReturnType<typeof decideMode>;
};

type Asked = { values: Record<string, DeclaredPiiLevel | null>; status: DecideStatus | "cached" };

/** 问决策服务（缓存过的不问）：返回每列的答案（null = 没答） */
async function ask(scope: DecideScope, cols: PiiColumn[]): Promise<Asked> {
  const values: Record<string, DeclaredPiiLevel | null> = {};
  const todo: PiiColumn[] = [];
  for (const c of cols) {
    const hit = cache.get(keyOf(c));
    if (hit) values[c.header] = hit;
    else if (!todo.some((x) => keyOf(x) === keyOf(c))) todo.push(c);
  }
  if (!todo.length) return { values, status: "cached" };
  const tableKey = JSON.stringify(todo.map(keyOf));
  let p = inflight.get(tableKey);
  if (!p) {
    p = (async (): Promise<Asked> => {
      const chunks: PiiColumn[][] = [];
      for (let i = 0; i < todo.length; i += PII_MAX_COLUMNS) chunks.push(todo.slice(i, i + PII_MAX_COLUMNS));
      const ds = await Promise.all(chunks.map((columns) => decideOnce(scope, "pii_columns", { columns })));
      const got: Record<string, DeclaredPiiLevel | null> = {};
      chunks.forEach((chunk, i) => {
        const d = ds[i];
        for (const c of chunk) {
          const v = d.status === "decided" ? (d.value?.[c.header] ?? null) : null;
          got[c.header] = v;
          if (v) remember(keyOf(c), v);
        }
      });
      const bad = ds.find((d) => d.status !== "decided");
      return { values: got, status: bad ? bad.status : "decided" };
    })().finally(() => inflight.delete(tableKey));
    inflight.set(tableKey, p);
  }
  const r = await p;
  for (const c of cols) if (!(c.header in values)) values[c.header] = r.values[c.header] ?? null;
  return { values, status: r.status };
}

/** 决策服务这次没答、按安全一侧标未判定的情况（没有分类器 = 部署里没有决策服务，不算） */
const MISSED: ReadonlySet<string> = new Set(["timeout", "error", "aborted", "unsure", "decided", "cached"]);

/**
 * 一张表每列的档位。rule：列名 / 值的规则（快路，命中即确定）；declared：模型声明（列名 → 档位）。
 * 决策服务结论只升不降；开关 on 而决策服务没答的列，规则和声明也都没说是 → unverified。
 */
export async function piiOfColumns(
  scope: DecideScope,
  table: PiiTableInput,
  o: { declared?: Record<string, DeclaredPiiLevel | undefined>; rule?: (header: string, values: unknown[]) => ColumnPii | null } = {},
): Promise<PiiOfColumns> {
  const mode = decideMode("pii_columns");
  const shapes: Record<string, string[]> = {};
  const cols: PiiColumn[] = [];
  for (const c of table) {
    if (!c.header || c.header in shapes) continue;
    shapes[c.header] = columnShapes(c.values);
    cols.push({ header: c.header, shapes: shapes[c.header] });
  }
  const asked: Asked = mode === "off" || !cols.length ? { values: {}, status: "off" } : await ask(scope, cols);
  const levels: Record<string, ColumnPii> = {};
  for (const c of table) {
    if (!c.header || c.header in levels) continue;
    let level: ColumnPii = maxPii(o.rule?.(c.header, c.values) ?? "none", o.declared?.[c.header] ?? "none");
    if (mode === "on") {
      const v = asked.values[c.header];
      if (v) level = maxPii(level, v);
      // 开关 on、这次没答：规则和声明也没说是 → 未判定（声明过「不是」的算模型答过）
      else if (MISSED.has(asked.status) && !isPersonal(level) && !o.declared?.[c.header]) level = maxPii(level, "unverified");
    }
    levels[c.header] = level;
  }
  return { levels, shapes, status: asked.status, mode };
}

// ---------------------------------------------------------------- 读附件 / 资产表格的打码

/**
 * 读出来的表格（{ columns, rows }）每列的打法（shared/pii-text.ts maskPersonalValues 的 masks）：
 * 联系方式留一小段；身份信息里数字形状的（证件号、生日）与敏感信息全打，名字形状的不打（与列名规则「姓名不打」一致）；未判定逐格按格式打。
 * 不是表格、没有列时返回 undefined。不抛错。
 */
export async function readMasks(scope: DecideScope, out: unknown): Promise<Record<string, ColumnMask> | undefined> {
  if (!out || typeof out !== "object") return undefined;
  const o = out as { columns?: unknown; rows?: unknown };
  if (!Array.isArray(o.columns) || !Array.isArray(o.rows) || !o.columns.length) return undefined;
  const cols = o.columns.map((c, i) => ({ i, h: typeof c === "string" ? c : c && typeof c === "object" ? String((c as { key?: unknown; name?: unknown }).key ?? (c as { name?: unknown }).name ?? "") : "" })).filter((c) => c.h);
  const headers = cols.map((c) => c.h);
  const rows = o.rows as unknown[];
  const valuesOf = (h: string, i: number) => rows.map((r) => (Array.isArray(r) ? r[i] : r && typeof r === "object" ? (r as Record<string, unknown>)[h] : undefined));
  try {
    const r = await piiOfColumns(
      scope,
      cols.map((c) => ({ header: c.h, values: valuesOf(c.h, c.i) })),
      { rule: (h) => (personalColumn(h) === "personal" ? "identity" : personalColumn(h) ? "contact" : null) },
    );
    const masks: Record<string, ColumnMask> = {};
    for (const h of headers) {
      const m = readMaskOf(r.levels[h], r.shapes[h] ?? []);
      if (m) masks[h] = m;
    }
    return masks;
  } catch (e) {
    console.warn("[pii] 读表格时判断个人信息列失败，只按列名与格式打码：" + (e instanceof Error ? e.message : String(e)));
    return undefined;
  }
}

/**
 * 给画像用（build/profile.ts profileTable 的 pii 选项）：一张 { columns, rows } 表每列的决策服务 / 声明档位。
 * 规则由画像自己算（命中了就不会再标未判定）。
 */
export async function tablePii(scope: DecideScope, table: { columns: string[]; rows: Record<string, unknown>[] }, declared?: Record<string, DeclaredPiiLevel | undefined>): Promise<Record<string, ColumnPii>> {
  const rows = table.rows.slice(0, 200);
  const r = await piiOfColumns(
    scope,
    table.columns.map((h) => ({ header: h, values: rows.map((x) => x[h]) })),
    declared ? { declared } : {},
  );
  return r.levels;
}

/** 自动应用核对时一个新属性的键：类型 + 属性名 */
export const addKey = (type: string | undefined, prop: string) => JSON.stringify([type ?? "", prop]);

/**
 * 自动应用前核对新加的属性（计划 WP3 #104：机器名「nombre_cliente」这类规则认不出的个人信息属性不能跳过评审）：
 * 新增、没标 pii 的属性按「标题（名字）+ 样例形状」问决策服务；像个人信息或这次没能确认的，返回它们的 addKey。
 * 规则认出的（nameLooksPersonal、样例像电话 / 邮箱 / 证件号）classify 自己会挡，这里不重复。
 */
export async function piiLooksForAdds(scope: DecideScope, changes: ChangeOp[]): Promise<Set<string>> {
  const adds = changes.filter((c) => (c.kind === "property" || c.kind === "extension") && c.op === "add" && c.value && !(c.value as PropertyDef).pii);
  if (!adds.length) return new Set();
  const headerOf = (c: ChangeOp) => {
    const p = c.value as PropertyDef;
    return p.title && p.title !== p.name ? `${p.title} (${p.name})` : p.name;
  };
  const samples = (c: ChangeOp): unknown[] => c.evidence?.samples ?? (Array.isArray(c.evidence?.preview) ? (c.evidence?.preview as unknown[]) : []);
  const r = await piiOfColumns(scope, adds.map((c) => ({ header: headerOf(c), values: samples(c) })));
  const out = new Set<string>();
  for (const c of adds) {
    const l = r.levels[headerOf(c)];
    if (l && l !== "none") out.add(addKey(c.type, (c.value as PropertyDef).name));
  }
  return out;
}
