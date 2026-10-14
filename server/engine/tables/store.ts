// 数据表的存储（docs/superpowers/specs/2026-10-09-app-tables-design.md §3、§4、§5）：建表、读写、首访迁移、发布时检查。
// 应用（能力调用）、资产库、Agent 三个入口都经这里；权限（谁能读、谁能写）由入口检查，这里只管数据与表结构。
import { In } from "typeorm";
import { getDataSource, isSerializationFailure, isUniqueViolation, repo, tx } from "../../db/data-source.ts";
import { AssetApps, Assets, AssetTables, Memberships, StoreListings, TableRows, Users, type TableDetailRow, type TableRowRow } from "../../db/entities.ts";
import { ApiError, audit, fail, now, type Context } from "../../store";
import { createAsset, workspaceOwner } from "../../assets/repo";
import { msg, type Params } from "../../../shared/i18n/index.ts";
import { activeColumns, uniqueConstraints, type StoredSchema, type TableRow, type TableSpec } from "../../../shared/tables.ts";
import { buildRow, initialSchema, keyFromId, keyOf, newRowKey, planSchema, ROW_MAX_BYTES, schemaHash, slotValues, transformRow, usersOf, type RowProblem, type ValueEnv } from "./schema";
import { aggregateRaw, countRaw, dialect, queryRaw, tableTarget, type AggregateInput, type QueryInput, type RawRow } from "./query";
import { planLimitError, quotaOf } from "../../billing/limits.ts";

// 配额按套餐（计费 B4，设计 5.3）：套餐的 appTableRows / appDataBytes 与环境变量取小；环境变量是「内部」套餐的值与全局上限。
// 上限来自套餐时到了 402 plan_required，来自环境变量时照旧 413。
const envMaxRows = () => Math.max(1, Number(process.env.APP_TABLE_MAX_ROWS) || 50_000);
export const envTotalMax = () => Math.max(1024, Number(process.env.APP_DATA_MAX_BYTES) || 20 * 1024 * 1024);
/** 这个工作空间每张表的行数上限 */
export const maxRows = async (workspaceId: string) => (await quotaOf(workspaceId, "appTableRows", envMaxRows())).limit;
/** 这个工作空间每个应用的数据总量上限（字节） */
export const totalMax = async (workspaceId: string) => (await quotaOf(workspaceId, "appDataBytes", envTotalMax())).limit;
export const INSERT_MANY_MAX = 500;

/** 一张已打开（已按 manifest 迁移好）的结构化数据表 */
export type TableHandle = {
  id: string;
  workspaceId: string;
  appRef: string;
  name: string;
  scope: "user" | "shared";
  userId: string;
  schema: StoredSchema;
  hash: string;
};

const parseSchema = (s: string | null): StoredSchema | null => {
  if (!s) return null;
  try {
    return JSON.parse(s) as StoredSchema;
  } catch {
    return null;
  }
};
const handleOf = (r: TableDetailRow): TableHandle | null => {
  const schema = parseSchema(r.schema);
  if (!schema) return null;
  return { id: r.id, workspaceId: r.workspaceId, appRef: r.appRef, name: r.name, scope: r.scope === "shared" ? "shared" : "user", userId: r.userId, schema, hash: r.schemaHash };
};
const sysCtx = (workspaceId: string): Context => ({ workspaceId, userId: "", role: "owner", system: true }) as Context;

// ---------------------------------------------------------------- manifest 查询（系统身份）

/** 应用当前 manifest 里声明的表与应用名（不看当前用户能不能看到应用：资产库、Agent 读表时用来迁移） */
export async function declaredTables(appRef: string): Promise<{ appName: string; tables: TableSpec[] } | null> {
  if (appRef.startsWith("store:")) {
    const l = await repo(StoreListings).findOne({ where: { id: appRef.slice(6) }, select: { id: true, name: true, manifest: true } });
    if (!l) return null;
    try {
      return { appName: l.name, tables: (JSON.parse(l.manifest)?.tables as TableSpec[]) ?? [] };
    } catch {
      return null;
    }
  }
  if (!appRef.startsWith("res:")) return null;
  const a = await repo(Assets).findOne({ where: { id: appRef.slice(4), kind: "app" }, select: { id: true, name: true, locatorId: true } });
  if (!a?.locatorId) return null;
  const d = await repo(AssetApps).findOne({ where: { id: a.locatorId }, select: { id: true, data: true } });
  try {
    return { appName: a.name, tables: (JSON.parse(d?.data ?? "{}")?.manifest?.tables as TableSpec[]) ?? [] };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- 建表与打开

async function findRow(workspaceId: string, appRef: string, name: string, userId: string) {
  return repo(AssetTables).findOneBy({ workspaceId, appRef, name, userId });
}

/**
 * 应用的一张表：没有就建成资产（个人表归这个用户、私有；共享表归工作空间所有者、成员可编辑），有就按 manifest 迁移好再返回。
 * userId：个人表是使用者，共享表是空串。
 */
export async function ensureAppTable(ctx: Context, app: { ref: string; name: string }, spec: TableSpec, userId: string): Promise<TableHandle> {
  let row = await findRow(ctx.workspaceId, app.ref, spec.name, userId);
  if (!row) {
    const schema = initialSchema(spec);
    const shared = spec.scope === "shared";
    try {
      await createAsset(
        { ...ctx, system: true },
        "table",
        `${app.name} · ${spec.title}`,
        { appRef: app.ref, scope: spec.scope, userId, name: spec.name, schema, schemaHash: schemaHash(schema), description: spec.description },
        // 发布前的预览（preview:…）只给预览者本人：共享表也归预览者、私有，不出现在别人的资产库里
        app.ref.startsWith("preview:") ? { ownerId: ctx.userId, visibility: "private" } : { ownerId: shared ? await workspaceOwner(ctx.workspaceId) : userId },
      );
    } catch (e) {
      // 并发首用：唯一约束 (workspaceId, appRef, name, userId) 让后到的失败，读回先建好的那张
      if (!isUniqueViolation(e)) throw e;
    }
    row = await findRow(ctx.workspaceId, app.ref, spec.name, userId);
    if (!row) fail(500, "数据表暂时不可用，请稍后重试");
  }
  return reconcile(row!, spec);
}

/** 按明细 id 打开（资产库、Agent）：键值存储返回 null；应用还在时按它当前的 manifest 迁移 */
export async function openTableById(tableId: string): Promise<TableHandle | null> {
  const row = await repo(AssetTables).findOneBy({ id: tableId });
  if (!row || !row.name) return null;
  const declared = await declaredTables(row.appRef);
  const spec = declared?.tables.find((t) => t.name === row.name) ?? null;
  return spec ? reconcile(row, spec) : handleOf(row);
}

/** 这张表的应用是否还声明着它（「应用已不再使用」） */
export async function tableRetired(h: Pick<TableHandle, "appRef" | "name">): Promise<boolean> {
  const declared = await declaredTables(h.appRef);
  return !declared?.tables.some((t) => t.name === h.name);
}

async function lockTable(id: string, mode: "share" | "update"): Promise<TableDetailRow | null> {
  if (dialect() === "sqlite") return repo(AssetTables).findOneBy({ id });
  return repo(AssetTables)
    .createQueryBuilder("t")
    .where("t.id = :id", { id })
    .setLock(mode === "share" ? "pessimistic_read" : "pessimistic_write")
    .getOne();
}

/**
 * 首访迁移（§5）：存储的结构与 manifest 不同时，一个事务里改写全部行并更新结构；pg 先锁住这张表的明细行，
 * 并发的访问只有一个真正迁移。转不了的值清空（发布时已经检查过，这里只兜住检查之后才写进来的行），记审计。
 */
export async function reconcile(row: TableDetailRow, spec: TableSpec): Promise<TableHandle> {
  const current = handleOf(row);
  if (!current) {
    // 明细行还没有结构（理论上不会出现：建表时就写了）：按 manifest 补上
    const schema = initialSchema(spec);
    await repo(AssetTables).update({ id: row.id }, { schema: JSON.stringify(schema), schemaHash: schemaHash(schema) });
    return { ...handleOf({ ...row, schema: JSON.stringify(schema), schemaHash: schemaHash(schema) })! };
  }
  const plan = planSchema(current.schema, spec);
  const hash = schemaHash(plan.next);
  if (hash === current.hash) return current;
  if (plan.refused.length) return current; // 发布时会拒绝；万一漏网，保持原结构不动
  const lost: RowProblem[] = [];
  let migrated = 0;
  let applied = false;
  const done = await withRetry(() =>
    tx(async () => {
      const locked = await lockTable(row.id, "update");
      if (!locked) fail(404, "数据表不存在");
      const fresh = handleOf(locked!)!;
      if (fresh.hash === hash) return fresh;
      const p = fresh.hash === current.hash ? plan : planSchema(fresh.schema, spec);
      const next = p.next;
      if (p.rewrite) {
        const rows = await repo(TableRows).find({ where: { tableId: row.id }, select: { key: true, value: true, createdBy: true, createdAt: true } });
        // 先清空槽位：槽位重新分配时逐行写不会撞上别的列留下的旧值
        await repo(TableRows).update({ tableId: row.id }, { t1: null, t2: null, t3: null, t4: null, n1: null, n2: null, n3: null, n4: null, u1: null, u2: null });
        const seen = new Map<string, Set<string>>();
        for (const r of rows) {
          let value: Record<string, unknown>;
          try {
            value = JSON.parse(r.value);
          } catch {
            value = {};
          }
          const t = transformRow(p, value, { createdBy: r.createdBy, createdAt: r.createdAt });
          lost.push(...t.problems);
          const slots = slotValues(next, t.value);
          // 唯一槽位撞了（检查之后写进来的重复值）：值留着，槽位空着
          for (const s of ["u1", "u2"] as const) {
            if (slots[s] === null) continue;
            const set = seen.get(s) ?? seen.set(s, new Set()).get(s)!;
            if (set.has(String(slots[s]))) slots[s] = null;
            else set.add(String(slots[s]));
          }
          const text = JSON.stringify(t.value);
          await repo(TableRows).update({ tableId: row.id, key: r.key }, { value: text, size: Buffer.byteLength(text), ...slots });
          migrated++;
        }
      }
      await repo(AssetTables).update({ id: row.id }, { schema: JSON.stringify(next), schemaHash: hash });
      await repo(Assets).update({ locatorId: row.id, kind: "table" }, { description: spec.description });
      applied = true;
      return { ...fresh, schema: next, hash };
    }),
  );
  if (applied)
    await audit(sysCtx(row.workspaceId), "table.migrate", row.id, { appRef: row.appRef, table: spec.name, changes: plan.changes.slice(0, 50), rows: migrated, cleared: lost.length });
  if (migrated) await refreshSummary(row.id).catch(() => undefined);
  return done;
}

async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (attempt >= 4 || !isSerializationFailure(e)) throw e;
      await new Promise((r) => setTimeout(r, 10 * 2 ** attempt + Math.random() * 10));
    }
  }
}

/** 应用的全部声明表：安装时为这个人建好（共享表 + 他的个人表） */
export async function ensureDeclaredTables(ctx: Context, app: { ref: string; name: string; manifest: { tables?: TableSpec[] } }): Promise<void> {
  for (const spec of app.manifest.tables ?? []) await ensureAppTable(ctx, app, spec, spec.scope === "user" ? ctx.userId : "");
}

// ---------------------------------------------------------------- 发布时检查

/** 发布时报告重复：每个约束最多列几组、每组最多几行 */
const DUP_GROUPS_SHOWN = 3;
const DUP_ROWS_SHOWN = 5;

/**
 * 新的 manifest 对已存在的表（这个应用在所有空间、所有人的表）能不能生效：结构上不允许的（改 scope、改主键）、
 * 数据转不了 / 不满足新约束 / 加唯一（单列或组合）时有重复的，一律拒绝（400，逐条写明）。
 * 重复写明是哪些行（值与 _id）——只对发布者自己看得到的表（同一工作空间的共享表、他自己的个人表）；
 * 别人的个人表、别的工作空间（商店应用）里的只给数量，不把别人的数据带进错误信息。
 */
export async function checkTablesForPublish(appRef: string, tables: TableSpec[], viewer?: { workspaceId: string; userId: string }): Promise<void> {
  const problems: { message: string; params: Params; duplicate?: boolean }[] = [];
  const duplicates: { table: string; columns: string[]; values: unknown[]; rows: string[] }[] = [];
  const rows = await repo(AssetTables).find({ where: { appRef } });
  for (const spec of tables) {
    for (const r of rows.filter((x) => x.name === spec.name)) {
      const h = handleOf(r);
      if (!h) continue;
      const plan = planSchema(h.schema, spec);
      for (const x of plan.refused) if (!problems.some((p) => p.message === x.message && JSON.stringify(p.params) === JSON.stringify(x.params))) problems.push(x);
      if (plan.refused.length || !plan.rewrite) continue;
      const visible = !!viewer && r.workspaceId === viewer.workspaceId && (r.scope === "shared" || r.userId === viewer.userId);
      const counts = new Map<string, { n: number; reason: string; params?: Params }>();
      const constraints = uniqueConstraints(plan.next).filter((u) => u.slot);
      // 每个约束：槽位值 → 这些行（key 与参与比较的值）
      const groups = constraints.map(() => new Map<string, { keys: string[]; values: unknown[] }>());
      const data = await repo(TableRows).find({ where: { tableId: r.id }, select: { key: true, value: true, createdBy: true, createdAt: true }, order: { createdAt: "ASC", key: "ASC" } });
      for (const d of data) {
        let value: Record<string, unknown>;
        try {
          value = JSON.parse(d.value);
        } catch {
          continue;
        }
        const t = transformRow(plan, value, { createdBy: d.createdBy, createdAt: d.createdAt });
        for (const p of t.problems) {
          const k = `${p.column}\0${p.reason}`;
          const c = counts.get(k) ?? counts.set(k, { n: 0, reason: p.reason, params: p.params }).get(k)!;
          c.n++;
        }
        const slots = slotValues(plan.next, t.value);
        constraints.forEach((u, i) => {
          const v = slots[u.slot!];
          if (v === null) return;
          const g = groups[i].get(String(v)) ?? groups[i].set(String(v), { keys: [], values: u.columns.map((c) => t.value[c]) }).get(String(v))!;
          g.keys.push(d.key);
        });
      }
      for (const [k, c] of counts) {
        const column = k.split("\0")[0];
        const col = plan.next.columns.find((x) => x.name === column);
        problems.push({ message: msg("表「{table}」：{n} 行不符合新的结构——{reason}"), params: { table: spec.name, n: c.n, reason: interpolateReason(c.reason, { ...c.params, column: col?.title || column }) } });
      }
      constraints.forEach((u, i) => {
        const dup = [...groups[i].values()].filter((g) => g.keys.length > 1);
        if (!dup.length) return;
        const label = u.columns.map((n) => `「${plan.next.columns.find((c) => c.name === n)?.title || n}」`).join("+");
        if (!visible) {
          problems.push({ message: msg("表「{table}」：{columns} 要设为唯一，但已有 {n} 组重复的值（在其他人的个人表或其他工作空间里，看不到具体内容）"), params: { table: spec.name, columns: label, n: dup.length }, duplicate: true });
          return;
        }
        const shown = dup.slice(0, DUP_GROUPS_SHOWN).map((g) => {
          const ids = g.keys.slice(0, DUP_ROWS_SHOWN).join(", ") + (g.keys.length > DUP_ROWS_SHOWN ? ` …(${g.keys.length})` : "");
          return `${g.values.map((v) => (typeof v === "string" ? v : JSON.stringify(v))).join(" / ")}（${ids}）`;
        });
        for (const g of dup.slice(0, 20)) duplicates.push({ table: spec.name, columns: u.columns, values: g.values, rows: g.keys.slice(0, 20) });
        problems.push({
          message: msg("表「{table}」：{columns} 要设为唯一，但已有 {n} 组重复的值：{groups}"),
          params: { table: spec.name, columns: label, n: dup.length, groups: shown.join("；") + (dup.length > DUP_GROUPS_SHOWN ? " …" : "") },
          duplicate: true,
        });
      });
    }
  }
  if (problems.length) {
    const first = problems[0];
    // 只有重复：要做的是去重，不是改结构
    const onlyDuplicates = problems.every((p) => p.duplicate);
    const message = onlyDuplicates
      ? msg("数据表已有重复的数据，加不了唯一约束，没有发布：{details}。先在资产库的这张表里删掉或改掉重复的行（括号里是行的 _id），再重新发布")
      : msg("数据表结构的变更会让已有数据不合法，没有发布：{details}。请保留原来的列与类型，改用新加一列或新的表名");
    throw new ApiError(400, message, {
      params: { details: problems.slice(0, 8).map((p) => interpolateReason(p.message, p.params)).join("；") },
      code: "schema_change_refused",
      details: { problems: problems.slice(0, 20).map((p) => interpolateReason(p.message, p.params)), first: interpolateReason(first.message, first.params), ...(duplicates.length ? { duplicates } : {}) },
    });
  }
}
const interpolateReason = (s: string, params?: Params) => s.replace(/\{(\w+)\}/g, (m, k: string) => (params?.[k] === undefined || params[k] === null ? m : String(params[k])));

// ---------------------------------------------------------------- 读

/** 行 → 返回给调用方的形状：生效列（空 = null）+ 系统字段 */
export function toRow(schema: StoredSchema, r: Pick<RawRow, "key" | "value" | "createdAt" | "updatedAt" | "createdBy" | "updatedBy">): TableRow {
  let value: Record<string, unknown> = {};
  try {
    value = JSON.parse(r.value);
  } catch {
    value = {};
  }
  const out: Record<string, unknown> = { _id: r.key };
  for (const c of activeColumns(schema)) out[c.name] = value[c.name] ?? null;
  return { ...out, _createdAt: Number(r.createdAt), _updatedAt: Number(r.updatedAt), _createdBy: r.createdBy, _updatedBy: r.updatedBy } as TableRow;
}

/** 结果里出现的用户（user 列、创建人、修改人）→ 名字 */
export async function userNames(schema: StoredSchema, rows: TableRow[]): Promise<Record<string, string>> {
  const ids = new Set<string>();
  const userCols = activeColumns(schema).filter((c) => c.type === "user");
  for (const r of rows) {
    for (const c of userCols) if (typeof r[c.name] === "string") ids.add(r[c.name] as string);
    if (r._createdBy) ids.add(r._createdBy);
    if (r._updatedBy) ids.add(r._updatedBy);
  }
  if (!ids.size) return {};
  const users = await repo(Users).find({ where: { id: In([...ids].slice(0, 1000)) }, select: { id: true, name: true } });
  return Object.fromEntries(users.map((u) => [u.id, u.name]));
}

export async function getRow(h: TableHandle, id: unknown): Promise<TableRow | null> {
  const key = keyFromId(h.schema, id);
  if (key === null) return null;
  const r = await repo(TableRows).findOneBy({ tableId: h.id, key });
  return r ? toRow(h.schema, r) : null;
}

export async function queryRows(h: TableHandle, q: QueryInput): Promise<{ rows: TableRow[]; nextCursor: string | null; users: Record<string, string> }> {
  const r = await queryRaw(tableTarget(h.id, h.schema), q);
  const rows = r.rows.map((x) => toRow(h.schema, x));
  return { rows, nextCursor: r.nextCursor, users: await userNames(h.schema, rows) };
}

export const countRows = (h: TableHandle, where?: unknown) => countRaw(tableTarget(h.id, h.schema), where);
export async function aggregateRows(h: TableHandle, a: AggregateInput) {
  const r = await aggregateRaw(tableTarget(h.id, h.schema), a);
  return r;
}

// ---------------------------------------------------------------- 写

export type Actor = { ctx: Context; /** 能改删任何一行（rowPolicy: creator 时）：工作空间所有者、表的管理者 */ canEditAll: boolean };

async function checkMembers(workspaceId: string, schema: StoredSchema, values: Record<string, unknown>[]) {
  const ids = [...new Set(values.flatMap((v) => usersOf(schema, v)))];
  if (!ids.length) return;
  const found = new Set((await repo(Memberships).find({ where: { workspaceId, userId: In(ids) }, select: { userId: true } })).map((m) => m.userId));
  for (const v of values)
    for (const c of activeColumns(schema).filter((c) => c.type === "user"))
      if (typeof v[c.name] === "string" && !found.has(v[c.name] as string))
        throw new ApiError(400, msg("「{column}」要是工作空间成员的用户 id"), { params: { column: c.title || c.name }, code: "invalid_row", details: { column: c.name } });
}

/** 唯一槽位 → 它对应的唯一约束（列上的 unique 或组合唯一）的列 */
function constraintOfSlot(schema: StoredSchema, slot: "u1" | "u2"): string[] | null {
  return uniqueConstraints(schema).find((u) => u.slot === slot)?.columns ?? null;
}

/**
 * 撞了唯一约束 → 409 unique_violation，details.columns 是这个约束的列（主键是 [主键列] 或 ["_id"]）。
 * 应用的前端按 code 判断、按 columns 决定提示哪个输入框；message 已经是给人看的话。
 */
function duplicate(h: TableHandle, columns: string[] | null): never {
  const cols = (columns ?? []).map((n) => h.schema.columns.find((c) => c.name === n)).filter(Boolean) as StoredSchema["columns"];
  if (!cols.length) throw new ApiError(409, msg("已经有相同主键的行"), { code: "unique_violation", details: { columns: [h.schema.primaryKey ?? "_id"] } });
  const names = cols.map((c) => c.name);
  if (cols.length === 1) throw new ApiError(409, msg("「{column}」已经有相同的值"), { params: { column: cols[0].title || cols[0].name }, code: "unique_violation", details: { columns: names } });
  throw new ApiError(409, msg("已经有一行的{columns}与这一行相同"), { params: { columns: cols.map((c) => `「${c.title || c.name}」`).join("+") }, code: "unique_violation", details: { columns: names } });
}

/** 唯一冲突是哪个约束（数据库报错里带索引名 / 列名） */
function duplicateColumnsOf(h: TableHandle, e: unknown): string[] | null {
  const text = String((e as { message?: unknown })?.message ?? "") + String((e as { constraint?: unknown; driverError?: { constraint?: unknown } })?.driverError?.constraint ?? "");
  for (const s of ["u1", "u2"] as const) if (new RegExp(`uq_table_rows_${s}|table_rows\\.${s}\\b`).test(text)) return constraintOfSlot(h.schema, s);
  return null;
}

/** 写入前查重：主键与唯一约束（数据库的唯一索引兜底并发） */
async function precheck(h: TableHandle, items: { key: string; slots: Record<string, unknown> }[], exceptKey?: string) {
  const keys = items.map((i) => i.key);
  if (new Set(keys).size !== keys.length) duplicate(h, null);
  const hit = await repo(TableRows).find({ where: { tableId: h.id, key: In(keys) }, select: { key: true } });
  if (hit.some((x) => x.key !== exceptKey)) duplicate(h, null);
  for (const s of ["u1", "u2"] as const) {
    const vals = items.map((i) => i.slots[s]).filter((v) => v !== null && v !== undefined) as string[];
    if (!vals.length) continue;
    const columns = constraintOfSlot(h.schema, s);
    if (new Set(vals).size !== vals.length) duplicate(h, columns);
    const found = await repo(TableRows).find({ where: { tableId: h.id, [s]: In(vals) }, select: { key: true } });
    if (found.some((x) => x.key !== exceptKey)) duplicate(h, columns);
  }
}

/** 配额：这张表的行数、这个应用在本空间所有表合计的大小 */
async function checkQuota(h: TableHandle, addRows: number, addBytes: number, exceptKey?: string) {
  if (addRows > 0) {
    const q = await quotaOf(h.workspaceId, "appTableRows", envMaxRows());
    const n = await repo(TableRows).count({ where: { tableId: h.id } });
    if (n + addRows > q.limit) {
      if (q.fromPlan) throw await planLimitError(h.workspaceId, "appTableRows", { limit: q.limit, used: n });
      throw new ApiError(413, msg("这张表已经有 {n} 行，达到上限（{max} 行）"), { params: { n, max: q.limit }, code: "row_limit" });
    }
  }
  const ids = (await repo(AssetTables).find({ where: { workspaceId: h.workspaceId, appRef: h.appRef }, select: { id: true } })).map((r) => r.id);
  const qb = repo(TableRows).createQueryBuilder("d").select("COALESCE(SUM(d.size), 0)", "total").where("d.tableId IN (:...ids)", { ids: ids.length ? ids : [h.id] });
  if (exceptKey) qb.andWhere("NOT (d.tableId = :t AND d.key = :k)", { t: h.id, k: exceptKey });
  const row = await qb.getRawOne<{ total: string | number }>();
  const q = await quotaOf(h.workspaceId, "appDataBytes", envTotalMax());
  const limit = q.limit;
  if (Number(row?.total ?? 0) + addBytes > limit) {
    if (q.fromPlan) throw await planLimitError(h.workspaceId, "appDataBytes", { limit, used: Number(row?.total ?? 0) });
    throw new ApiError(413, msg("应用数据总量超过上限（{mb} MB）"), { params: { mb: Math.round(limit / 1024 / 1024) || 1 }, code: "quota_exceeded" });
  }
}

function sized(value: Record<string, unknown>): { text: string; size: number } {
  const text = JSON.stringify(value);
  const size = Buffer.byteLength(text);
  if (size > ROW_MAX_BYTES) throw new ApiError(413, msg("一行不能超过 {kb} KB"), { params: { kb: ROW_MAX_BYTES / 1024 }, code: "row_too_large" });
  return { text, size };
}

/** 写事务：锁住表的明细行（共享锁），核对结构没在这期间变；撞唯一约束 → duplicate；并发冲突重试 */
async function write<T>(h: TableHandle, fn: () => Promise<T>): Promise<T> {
  try {
    return await withRetry(() =>
      tx(async () => {
        const locked = await lockTable(h.id, "share");
        if (!locked) fail(404, "数据表不存在");
        if (locked!.schemaHash !== h.hash) throw new ApiError(409, msg("数据表的结构刚刚更新，请重试"), { code: "conflict" });
        return fn();
      }),
    );
  } catch (e) {
    if (isUniqueViolation(e)) duplicate(h, duplicateColumnsOf(h, e));
    throw e;
  }
}

export async function insertRows(h: TableHandle, actor: Actor, inputs: unknown[]): Promise<TableRow[]> {
  if (!Array.isArray(inputs) || !inputs.length) fail(400, "要插入的行不能为空");
  if (inputs.length > INSERT_MANY_MAX) fail(400, "一次最多插入 {n} 行", { n: INSERT_MANY_MAX });
  const t = now();
  const env: ValueEnv = { now: t, userId: actor.ctx.userId };
  const items = inputs.map((input, i) => {
    try {
      const value = buildRow(h.schema, input, { mode: "insert", env });
      const key = keyOf(h.schema, value) ?? newRowKey();
      return { key, value, slots: slotValues(h.schema, value), ...sized(value) };
    } catch (e) {
      if (e instanceof ApiError && inputs.length > 1) e.details = { ...e.details, index: i };
      throw e;
    }
  });
  await checkMembers(h.workspaceId, h.schema, items.map((x) => x.value));
  const userId = actor.ctx.userId || "";
  await write(h, async () => {
    await precheck(h, items);
    await checkQuota(h, items.length, items.reduce((n, x) => n + x.size, 0));
    await repo(TableRows).insert(items.map((x) => ({ tableId: h.id, key: x.key, value: x.text, size: x.size, createdAt: t, updatedAt: t, createdBy: userId, updatedBy: userId, ...x.slots }) as TableRowRow));
  });
  await refreshSummary(h.id).catch(() => undefined);
  return items.map((x) => toRow(h.schema, { key: x.key, value: x.text, createdAt: t, updatedAt: t, createdBy: userId, updatedBy: userId }));
}

function checkPolicy(h: TableHandle, actor: Actor, createdBy: string) {
  if (h.scope === "shared" && h.schema.rowPolicy === "creator" && !actor.canEditAll && createdBy !== actor.ctx.userId)
    throw new ApiError(403, msg("这张表只能改、删自己添加的行"), { code: "not_row_creator" });
}

export async function updateRow(h: TableHandle, actor: Actor, id: unknown, patch: unknown, o: { expectedUpdatedAt?: number } = {}): Promise<TableRow> {
  const key = keyFromId(h.schema, id);
  if (key === null) throw new ApiError(404, msg("找不到这一行"), { code: "row_not_found" });
  if (h.schema.primaryKey && patch && typeof patch === "object" && Object.prototype.hasOwnProperty.call(patch, h.schema.primaryKey)) {
    const before = await repo(TableRows).findOneBy({ tableId: h.id, key });
    const v = (patch as Record<string, unknown>)[h.schema.primaryKey];
    const same = before && keyFromId(h.schema, v) === key;
    if (!same) throw new ApiError(400, msg("主键「{column}」不能修改"), { params: { column: h.schema.primaryKey }, code: "primary_key_immutable", details: { column: h.schema.primaryKey } });
  }
  const t = now();
  const userId = actor.ctx.userId || "";
  let result: TableRow | null = null;
  // 成员检查要在事务外（不在事务里等别的查询之外的事），先粗算一遍 patch 里的 user 列
  if (patch && typeof patch === "object") await checkMembers(h.workspaceId, h.schema, [patch as Record<string, unknown>].map((p) => Object.fromEntries(Object.entries(p).filter(([, v]) => typeof v === "string"))));
  await write(h, async () => {
    const qb = repo(TableRows).createQueryBuilder("r").where("r.tableId = :t AND r.key = :k", { t: h.id, k: key });
    if (dialect() !== "sqlite") qb.setLock("pessimistic_write");
    const before = await qb.getOne();
    if (!before) throw new ApiError(404, msg("找不到这一行"), { code: "row_not_found" });
    checkPolicy(h, actor, before.createdBy);
    if (o.expectedUpdatedAt !== undefined && Number(before.updatedAt) !== Number(o.expectedUpdatedAt))
      throw new ApiError(409, msg("这一行刚被别人改过，请刷新后再改"), { code: "conflict", details: { updatedAt: Number(before.updatedAt) } });
    let existing: Record<string, unknown> = {};
    try {
      existing = JSON.parse(before.value);
    } catch {
      existing = {};
    }
    const value = buildRow(h.schema, patch, { mode: "patch", existing, env: { now: t, userId } });
    const slots = slotValues(h.schema, value);
    const s = sized(value);
    await precheck(h, [{ key, slots }], key);
    if (s.size > before.size) await checkQuota(h, 0, s.size, key);
    await repo(TableRows).update({ tableId: h.id, key }, { value: s.text, size: s.size, updatedAt: t, updatedBy: userId, ...slots });
    result = toRow(h.schema, { key, value: s.text, createdAt: before.createdAt, updatedAt: t, createdBy: before.createdBy, updatedBy: userId });
  });
  await refreshSummary(h.id).catch(() => undefined);
  return result!;
}

export async function deleteRow(h: TableHandle, actor: Actor, id: unknown): Promise<boolean> {
  const key = keyFromId(h.schema, id);
  if (key === null) return false;
  let deleted = false;
  await write(h, async () => {
    const before = await repo(TableRows).findOne({ where: { tableId: h.id, key }, select: { key: true, createdBy: true } });
    if (!before) return;
    checkPolicy(h, actor, before.createdBy);
    const r = await repo(TableRows).delete({ tableId: h.id, key });
    deleted = !!r.affected;
  });
  if (deleted) await refreshSummary(h.id).catch(() => undefined);
  return deleted;
}

/** 数据表资产的冗余字段：行数与大小 */
export async function refreshSummary(tableId: string) {
  const agg = await repo(TableRows).createQueryBuilder("r").select("COUNT(*)", "n").addSelect("COALESCE(SUM(r.size), 0)", "bytes").where("r.tableId = :t", { t: tableId }).getRawOne<{ n: string | number; bytes: string | number }>();
  const asset = await repo(Assets).findOne({ where: { locatorId: tableId, kind: "table" }, select: { id: true, summary: true } });
  if (!asset) return;
  let summary: Record<string, unknown> = {};
  try {
    summary = JSON.parse(asset.summary || "{}");
  } catch {
    /* 坏数据当空 */
  }
  await repo(Assets).update({ id: asset.id }, { summary: JSON.stringify({ ...summary, rows: Number(agg?.n ?? 0) }), size: Number(agg?.bytes ?? 0), updatedAt: now() });
}

export { getDataSource };
