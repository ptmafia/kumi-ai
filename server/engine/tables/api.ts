// 资产库里的数据表（docs/superpowers/specs/2026-10-09-app-tables-design.md §6）：结构、查询、行的增删改、导出 CSV。
// 权限按资产：查看权限能看、能导出；编辑权限能增删改行；rowPolicy: creator 的表只有管理者（manage）能改别人的行。
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { audit, fail, parse, type Context } from "../../store";
import { getAsset } from "../../assets/repo";
import { atLeast } from "../../assets/acl";
import { csvCell } from "../../audit-view";
import { requestLocale } from "../../locale";
import { translate } from "../../../shared/i18n/index.ts";
import { activeColumns, displayValue } from "../../../shared/tables.ts";
import { countRows, deleteRow, insertRows, maxRows, openTableById, queryRows, tableRetired, toRow, updateRow, userNames, type TableHandle } from "./store";
import { scanRaw, tableTarget } from "./query";

type Helpers = { send(res: ServerResponse, body: unknown, status?: number): void; json(req: IncomingMessage, max?: number): Promise<unknown> };

const querySchema = z
  .object({
    where: z.record(z.string(), z.unknown()).optional(),
    sort: z.union([z.string().max(60), z.object({ column: z.string().max(60), direction: z.enum(["asc", "desc"]).optional() }).strict()]).optional(),
    limit: z.number().int().optional(),
    cursor: z.string().max(2000).nullable().optional(),
  })
  .strict();

async function openAsset(ctx: Context, id: string, need: "view" | "edit" = "view") {
  const a = await getAsset(ctx, id, { kinds: ["table"], need, withData: false });
  const h = await openTableById(a.locatorId!);
  if (!h) fail(400, "这是应用的键值存储，没有表结构");
  return { a, h: h! };
}

/** 资产库、Agent 共用的表描述 */
export function describeTable(h: TableHandle) {
  return {
    name: h.name,
    title: h.schema.title,
    description: h.schema.description,
    scope: h.scope,
    primaryKey: h.schema.primaryKey ?? null,
    rowPolicy: h.schema.rowPolicy,
    columns: activeColumns(h.schema).map(({ slot: _s, ...c }) => c),
    /** 组合唯一（单列唯一在列上：unique: true） */
    unique: (h.schema.uniques ?? []).map((u) => u.columns),
  };
}

export async function handleTableApi(req: IncomingMessage, res: ServerResponse, ctx: Context, id: string, rest: string[], method: string, url: URL, h: Helpers): Promise<boolean> {
  // GET /assets/:id/table：结构、行数、权限、应用是否还在用
  if (method === "GET" && rest.length === 0) {
    const a = await getAsset(ctx, id, { kinds: ["table"], withData: false });
    const t = await openTableById(a.locatorId!);
    if (!t) {
      h.send(res, { kind: "kv", appRef: (a.summary as { appRef?: string })?.appRef ?? "", canEdit: false });
      return true;
    }
    h.send(res, {
      kind: "table",
      appRef: t.appRef,
      ...describeTable(t),
      rows: await countRows(t),
      maxRows: await maxRows(t.workspaceId),
      retired: await tableRetired(t),
      canEdit: atLeast(a.permission, "edit") && ctx.role !== "viewer",
      canEditAll: atLeast(a.permission, "manage") || ctx.role === "owner",
    });
    return true;
  }
  // POST /assets/:id/table/query
  if (method === "POST" && rest[0] === "query" && rest.length === 1) {
    const { h: t } = await openAsset(ctx, id);
    const q = parse(querySchema, await h.json(req, 20_000));
    const r = await queryRows(t, q);
    h.send(res, { ...r, total: await countRows(t, q.where) });
    return true;
  }
  // POST /assets/:id/table/rows：新增一行
  if (method === "POST" && rest[0] === "rows" && rest.length === 1) {
    const { a, h: t } = await openAsset(ctx, id, "edit");
    if (ctx.role === "viewer") fail(403, "你是查看者，不能这样做；需要编辑权限请联系所有者。");
    const b = parse(z.object({ row: z.record(z.string(), z.unknown()) }).strict(), await h.json(req, 200_000));
    const [row] = await insertRows(t, { ctx, canEditAll: atLeast(a.permission, "manage") || ctx.role === "owner" }, [b.row]);
    await audit(ctx, "table.row.insert", a.id, { table: t.name, row: row._id });
    h.send(res, { row, users: await userNames(t.schema, [row]) });
    return true;
  }
  // PATCH / DELETE /assets/:id/table/rows/:rowId
  if (rest[0] === "rows" && rest.length === 2 && (method === "PATCH" || method === "DELETE")) {
    const { a, h: t } = await openAsset(ctx, id, "edit");
    if (ctx.role === "viewer") fail(403, "你是查看者，不能这样做；需要编辑权限请联系所有者。");
    const actor = { ctx, canEditAll: atLeast(a.permission, "manage") || ctx.role === "owner" };
    const rowId = decodeURIComponent(rest[1]);
    if (method === "PATCH") {
      const b = parse(z.object({ patch: z.record(z.string(), z.unknown()), expectedUpdatedAt: z.number().optional() }).strict(), await h.json(req, 200_000));
      const row = await updateRow(t, actor, rowId, b.patch, { expectedUpdatedAt: b.expectedUpdatedAt });
      await audit(ctx, "table.row.update", a.id, { table: t.name, row: row._id, columns: Object.keys(b.patch).slice(0, 50) });
      h.send(res, { row, users: await userNames(t.schema, [row]) });
    } else {
      const deleted = await deleteRow(t, actor, rowId);
      if (!deleted) fail(404, "找不到这一行");
      await audit(ctx, "table.row.delete", a.id, { table: t.name, row: rowId });
      h.send(res, { deleted });
    }
    return true;
  }
  // GET /assets/:id/table/export.csv?q=<JSON：where、sort>：当前筛选与排序下的全部行，列头用标题，UTF-8 带 BOM
  if (method === "GET" && rest[0] === "export.csv" && rest.length === 1) {
    const { a, h: t } = await openAsset(ctx, id);
    let q: { where?: Record<string, unknown>; sort?: string | { column: string; direction?: "asc" | "desc" } } = {};
    try {
      q = parse(querySchema.pick({ where: true, sort: true }), JSON.parse(url.searchParams.get("q") || "{}"));
    } catch (e) {
      if ((e as { status?: number }).status) throw e;
      fail(400, "导出条件不是合法的 JSON");
    }
    const lang = requestLocale(req);
    const cols = activeColumns(t.schema);
    const lines: string[] = [];
    const header = [...cols.map((c) => c.title || c.name), translate(lang, "创建时间"), translate(lang, "创建人")];
    const raws = [];
    const cap = await maxRows(t.workspaceId);
    for await (const r of scanRaw(tableTarget(t.id, t.schema), q, cap)) raws.push(toRow(t.schema, r));
    const users = await userNames(t.schema, raws);
    for (const r of raws) lines.push([...cols.map((c) => displayValue(c, r[c.name], users)), new Date(r._createdAt).toISOString(), users[r._createdBy] ?? r._createdBy].map(csvCell).join(","));
    await audit(ctx, "table.export", a.id, { table: t.name, rows: raws.length });
    const body = "﻿" + header.map(csvCell).join(",") + "\r\n" + lines.map((l) => l + "\r\n").join("");
    const file = encodeURIComponent(`${a.name}.csv`);
    res.writeHead(200, {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="table.csv"; filename*=UTF-8''${file}`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(body);
    return true;
  }
  return false;
}
