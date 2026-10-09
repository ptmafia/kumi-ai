// tables.*（docs/superpowers/specs/2026-10-09-app-tables-design.md §4.1）：应用按 manifest 声明的表读写结构化数据。
// 权限并入 data.user / data.shared（§1 D2）：个人表要 data.user，共享表要 data.shared；共享表的写入要成员以上；
// rowPolicy: creator 的共享表只能改删自己建的行（工作空间所有者除外）。表在第一次用到时建好（安装时已为安装者建过）。
import { z } from "zod";
import { ApiError, requireRun } from "../../store";
import { msg } from "../../../shared/i18n/index.ts";
import type { TableSpec } from "../../../shared/tables.ts";
import { aggregateRows, countRows, deleteRow, ensureAppTable, getRow, insertRows, INSERT_MANY_MAX, queryRows, updateRow, type Actor, type TableHandle } from "../tables/store";
import { effectiveScopes, type LoadedApp } from "./installs";
import type { Capability, InvokeContext } from "./capabilities";

const tableName = z.string().min(1).max(40);
const id = z.union([z.string().min(1).max(200), z.number()]);
const where = z.record(z.string(), z.unknown()).optional();
const sort = z.union([z.string().max(60), z.object({ column: z.string().max(60), direction: z.enum(["asc", "desc"]).optional() }).strict()]).optional();

export function specOf(app: Pick<LoadedApp, "manifest">, name: string): TableSpec {
  const spec = (app.manifest.tables ?? []).find((t) => t.name === name);
  if (!spec) throw new ApiError(404, msg("应用没有声明数据表「{table}」：先在 kumi-app.json 的 tables 里声明，再重新发布"), { params: { table: name.slice(0, 40) }, code: "table_not_found", details: { table: name.slice(0, 40) } });
  return spec;
}
const scopeOf = (a: { table: string }, app: LoadedApp) => (specOf(app, a.table).scope === "user" ? "data.user" : "data.shared");

async function open(c: InvokeContext, name: string, write: boolean): Promise<{ h: TableHandle; actor: Actor }> {
  const spec = specOf(c.app, name);
  if (write && spec.scope === "shared") requireRun(c.ctx);
  const h = await ensureAppTable(c.ctx, c.app, spec, spec.scope === "user" ? c.ctx.userId : "");
  return { h, actor: { ctx: c.ctx, canEditAll: c.ctx.role === "owner" } };
}

type Cap<A> = Capability<A>;
const caps: Cap<any>[] = [
  {
    name: "tables.list",
    // 只返回 manifest 里的声明（应用自己的信息），不需要权限；按已生效的权限过滤
    scope: () => "",
    schema: z.object({}).strict(),
    async handler(c) {
      const scopes = effectiveScopes(c.app, c.install);
      return (c.app.manifest.tables ?? [])
        .filter((t) => scopes.includes(t.scope === "user" ? "data.user" : "data.shared"))
        .map((t) => ({ name: t.name, title: t.title, description: t.description, scope: t.scope, primaryKey: t.primaryKey ?? null, rowPolicy: t.rowPolicy, columns: t.columns.map(({ renamedFrom: _r, ...col }) => col), unique: t.unique ?? [] }));
    },
  } satisfies Cap<Record<string, never>>,
  {
    name: "tables.insert",
    write: true,
    scope: scopeOf,
    schema: z.object({ table: tableName, row: z.record(z.string(), z.unknown()) }).strict(),
    async handler(c, a: { table: string; row: Record<string, unknown> }) {
      const { h, actor } = await open(c, a.table, true);
      return (await insertRows(h, actor, [a.row]))[0];
    },
  },
  {
    name: "tables.insertMany",
    write: true,
    scope: scopeOf,
    schema: z.object({ table: tableName, rows: z.array(z.record(z.string(), z.unknown())).min(1).max(INSERT_MANY_MAX) }).strict(),
    async handler(c, a: { table: string; rows: Record<string, unknown>[] }) {
      const { h, actor } = await open(c, a.table, true);
      return { rows: await insertRows(h, actor, a.rows) };
    },
  },
  {
    name: "tables.get",
    scope: scopeOf,
    schema: z.object({ table: tableName, id }).strict(),
    async handler(c, a: { table: string; id: string | number }) {
      const { h } = await open(c, a.table, false);
      return getRow(h, a.id);
    },
  },
  {
    name: "tables.update",
    write: true,
    scope: scopeOf,
    schema: z.object({ table: tableName, id, patch: z.record(z.string(), z.unknown()), expectedUpdatedAt: z.number().optional() }).strict(),
    async handler(c, a: { table: string; id: string | number; patch: Record<string, unknown>; expectedUpdatedAt?: number }) {
      const { h, actor } = await open(c, a.table, true);
      return updateRow(h, actor, a.id, a.patch, { expectedUpdatedAt: a.expectedUpdatedAt });
    },
  },
  {
    name: "tables.delete",
    write: true,
    scope: scopeOf,
    schema: z.object({ table: tableName, id }).strict(),
    async handler(c, a: { table: string; id: string | number }) {
      const { h, actor } = await open(c, a.table, true);
      return { deleted: await deleteRow(h, actor, a.id) };
    },
  },
  {
    name: "tables.query",
    scope: scopeOf,
    schema: z.object({ table: tableName, where, sort, limit: z.number().int().optional(), cursor: z.string().max(2000).nullable().optional() }).strict(),
    async handler(c, a: { table: string; where?: Record<string, unknown>; sort?: string; limit?: number; cursor?: string | null }) {
      const { h } = await open(c, a.table, false);
      return queryRows(h, a);
    },
  },
  {
    name: "tables.count",
    scope: scopeOf,
    schema: z.object({ table: tableName, where }).strict(),
    async handler(c, a: { table: string; where?: Record<string, unknown> }) {
      const { h } = await open(c, a.table, false);
      return countRows(h, a.where);
    },
  },
  {
    name: "tables.aggregate",
    scope: scopeOf,
    schema: z
      .object({
        table: tableName,
        where,
        groupBy: z.union([z.string().max(60), z.object({ column: z.string().max(60), bucket: z.enum(["day", "month", "year"]).optional() }).strict()]).optional(),
        metrics: z.array(z.object({ op: z.enum(["count", "sum", "avg", "min", "max"]), column: z.string().max(60).optional(), as: z.string().max(41).optional() }).strict()).max(10).optional(),
        sort: z.string().max(60).optional(),
        limit: z.number().int().optional(),
      })
      .strict(),
    async handler(c, a) {
      const { h } = await open(c, a.table, false);
      const r = await aggregateRows(h, a);
      return { groups: r.groups, ...(r.truncated ? { truncated: true } : {}) };
    },
  },
];

export const tableCapabilities = caps;
