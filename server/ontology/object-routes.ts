/**
 * 本体对象与关系的接口（/api/ontology/objects、/api/ontology/links；计划 M1-5）。由 server/ontology/routes.ts 的 M1-5 段调用。
 * 权限按定义这个类型（或关系）的本体资产：查看权限能读、能导出；编辑权限能增删改。场景扩展属性的写入要场景的编辑权限。
 * 对象按已发布定义读写（loadInstanceRuntime）；只有团队维护（native）的类型能写。
 * 负责人（P1 N2）：列表与单个对象带 owner（成员 id）与 _ownerVia；where 里可以写 { owner: "me" }；PUT /objects/:oid/owner 改负责人。
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { IsNull } from "typeorm";
import { audit, fail, parse, type Context } from "../store";
import { requestLocale } from "../locale";
import { translate } from "../../shared/i18n/index.ts";
import { displayValue } from "../../shared/tables.ts";
import { csvCell } from "../audit-view";
import { repo } from "../db/data-source.ts";
import { OntoLinks, OntoObjects, OntoObjectVersions } from "../db/entities.ts";
import { scanRaw } from "../engine/tables/query.ts";
import { getOntology } from "./defs.ts";
import { catalogOf, loadInstanceRuntime, type Catalog, type InstanceRuntime } from "./catalog.ts";
import { assertPiiQuery, deleteObject, extensionProps, getObject, insertObject, queryObjects, scenarioOrFail, storedQuery, typeOrFail, updateObject } from "./objects.ts";
import { attachOwnersForUi, setOwner } from "./owners.ts";
import { link, linkOrFail, linksOf, unlink } from "./links.ts";
import { columnTypeOf } from "./target.ts";
import { segmentMembersCached, segmentWhere } from "./segments.ts";
import "./instance-hooks.ts";
// 场景发布后生成候选英文写法（注册发布后钩子）
import "./candidate-en.ts";

type Helpers = { send: (res: ServerResponse, data: unknown, status?: number) => void; json: (req: IncomingMessage, max?: number) => Promise<any> };

export const EXPORT_MAX_ROWS = 50_000;
const BODY_MAX = 64_000;

const querySchema = z
  .object({
    where: z.record(z.string(), z.unknown()).optional(),
    sort: z.union([z.string().max(80), z.object({ column: z.string().max(80), direction: z.enum(["asc", "desc"]).optional() }).strict()]).optional(),
    limit: z.number().int().optional(),
    cursor: z.string().max(2000).nullable().optional(),
  })
  .strict();

function jsonParam(url: URL, name: string): unknown {
  const raw = url.searchParams.get(name);
  if (raw === null || raw === "") return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return fail(400, "{name} 不是合法的 JSON", { name });
  }
}

/** 查询参数：where（JSON）、sort（列名，或 JSON 的 { column, direction }）、cursor、limit */
function queryOf(url: URL) {
  const sortRaw = url.searchParams.get("sort");
  const sort = sortRaw && sortRaw.trim().startsWith("{") ? jsonParam(url, "sort") : sortRaw || undefined;
  const limitRaw = url.searchParams.get("limit");
  return parse(querySchema, { where: jsonParam(url, "where"), sort, cursor: url.searchParams.get("cursor") || undefined, limit: limitRaw ? Number(limitRaw) : undefined });
}

const need = (ctx: Context, ontologyId: string, level: "view" | "edit") => getOntology(ctx, ontologyId, { need: level });

async function runtime(ctx: Context): Promise<{ rt: InstanceRuntime; cat: Catalog }> {
  const rt = await loadInstanceRuntime(ctx.workspaceId);
  return { rt, cat: catalogOf(rt) };
}

/** 读一个类型：类型所在本体的查看权限；给了场景时还要场景的查看权限 */
async function readable(ctx: Context, cat: Catalog, type: string, scenarioRef: string | null) {
  const ct = typeOrFail(cat, type);
  await need(ctx, ct.ontologyId, "view");
  const scenario = scenarioOrFail(cat, scenarioRef);
  if (scenario) await need(ctx, scenario.id, "view");
  return { ct, scenario };
}

/** 写：value 里有公共属性要类型所在本体的编辑权限，有扩展属性要场景的编辑权限 */
async function writable(ctx: Context, cat: Catalog, type: string, scenarioRef: string | null, value: unknown) {
  const ct = typeOrFail(cat, type);
  const scenario = scenarioOrFail(cat, scenarioRef);
  const ext = new Set(extensionProps(cat, scenario, ct.name).map((p) => p.name));
  const keys = value && typeof value === "object" && !Array.isArray(value) ? Object.keys(value) : [];
  const touchesExt = keys.some((k) => ext.has(k));
  const touchesCore = !touchesExt || keys.some((k) => !ext.has(k));
  if (touchesCore) await need(ctx, ct.ontologyId, "edit");
  else await need(ctx, ct.ontologyId, "view");
  if (scenario && touchesExt) await need(ctx, scenario.id, "edit");
  return { ct, scenario };
}

export async function handleOntologyObjectsApi(req: IncomingMessage, res: ServerResponse, ctx: Context, parts: string[], method: string, url: URL, h: Helpers): Promise<boolean> {
  // ── 负责人（P1 N2）──
  // PUT /ontology/objects/:oid/owner { type, userId | null, ontology? }：编辑者随便改；成员只能改自己负责的或认领没人负责的
  if (parts[1] === "objects" && parts.length === 4 && parts[3] === "owner" && method === "PUT") {
    const b = parse(z.object({ type: z.string().min(1).max(120), userId: z.string().max(64).nullable(), ontology: z.string().max(80).optional() }), await h.json(req, 4000));
    h.send(res, await setOwner(ctx, { type: b.type, objectId: decodeURIComponent(parts[2]).slice(0, 40), userId: b.userId, ...(b.ontology ? { ontologyId: b.ontology } : {}) }));
    return true;
  }

  // ── 对象 ──
  if (parts[1] === "objects" && parts.length >= 3) {
    const type = decodeURIComponent(parts[2]);
    const scenarioRef = url.searchParams.get("scenario");
    // GET /ontology/objects/:type?where=&sort=&cursor=&limit=&scenario=
    if (parts.length === 3 && method === "GET") {
      const { rt, cat } = await runtime(ctx);
      await readable(ctx, cat, type, scenarioRef);
      const q = queryOf(url);
      // ?segment=<分群名>：只列这个分群里的对象（P1 N1；分群在定义这个类型的本体里）
      const segment = url.searchParams.get("segment");
      if (segment) {
        const r = await segmentMembersCached(ctx, typeOrFail(cat, type).ontologyId, segment.slice(0, 120));
        q.where = { ...(q.where ?? {}), ...segmentWhere(r) };
      }
      const page = await queryObjects(ctx, rt, type, { ...q, scenario: scenarioRef });
      await attachOwnersForUi(ctx, rt, type, page.rows);
      h.send(res, page);
      return true;
    }
    // POST /ontology/objects/:type { value, scenario? }
    if (parts.length === 3 && method === "POST") {
      const b = parse(z.object({ value: z.record(z.string(), z.unknown()), scenario: z.string().max(80).nullable().optional() }), await h.json(req, BODY_MAX));
      const { rt, cat } = await runtime(ctx);
      await writable(ctx, cat, type, b.scenario ?? scenarioRef, b.value);
      h.send(res, await insertObject(ctx, rt, type, b.value, { scenario: b.scenario ?? scenarioRef }), 201);
      return true;
    }
    // GET /ontology/objects/:type/export.csv?where=&sort=&scenario=：当前筛选与排序下的全部对象，列头用标题，UTF-8 带 BOM
    if (parts.length === 4 && parts[3] === "export.csv" && method === "GET") {
      const { rt, cat } = await runtime(ctx);
      const { ct, scenario } = await readable(ctx, cat, type, scenarioRef);
      const q = queryOf(url);
      const segment = url.searchParams.get("segment");
      if (segment) q.where = { ...(q.where ?? {}), ...segmentWhere(await segmentMembersCached(ctx, ct.ontologyId, segment.slice(0, 120))) };
      const lang = requestLocale(req);
      const props = [...ct.def.properties, ...extensionProps(cat, scenario, ct.name)].filter((p) => !p.retired);
      const header = [...props.map((p) => p.title || p.name), translate(lang, "创建时间")];
      const lines: string[] = [];
      const sq = await storedQuery(ctx, rt, type, q.where, { scenario: scenarioRef, via: "export" });
      assertPiiQuery(rt, type, { where: sq.where, sort: q.sort }, scenarioRef);
      for await (const r of scanRaw(sq.target, { where: sq.where, sort: q.sort }, EXPORT_MAX_ROWS))
        lines.push([...props.map((p) => displayValue({ type: columnTypeOf(p.type), options: p.options, currency: p.currency }, r[p.name])), new Date(r._createdAt).toISOString()].map(csvCell).join(","));
      await audit(ctx, "ontology.export", ct.ontologyId, { type: ct.name, rows: lines.length, ...(scenario ? { scenario: scenario.slug } : {}) });
      const body = "﻿" + header.map(csvCell).join(",") + "\r\n" + lines.map((l) => l + "\r\n").join("");
      res.writeHead(200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="objects.csv"; filename*=UTF-8''${encodeURIComponent(`${ct.def.title || ct.name}.csv`)}`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(body);
      return true;
    }
    if (parts.length >= 4) {
      const oid = parts[3];
      // GET /ontology/objects/:type/:oid?scenario=
      if (parts.length === 4 && method === "GET") {
        const { rt, cat } = await runtime(ctx);
        await readable(ctx, cat, type, scenarioRef);
        const o = await getObject(ctx, rt, oid, { scenario: scenarioRef });
        if (!o || o._type !== type) fail(404, "找不到这个对象，可能已被删除", undefined, { code: "object_not_found" });
        await attachOwnersForUi(ctx, rt, type, [o]);
        h.send(res, o);
        return true;
      }
      // PATCH /ontology/objects/:type/:oid { value, expectedVersion?, scenario? }
      if (parts.length === 4 && method === "PATCH") {
        const b = parse(z.object({ value: z.record(z.string(), z.unknown()), expectedVersion: z.number().int().min(1).optional(), scenario: z.string().max(80).nullable().optional() }), await h.json(req, BODY_MAX));
        const { rt, cat } = await runtime(ctx);
        await writable(ctx, cat, type, b.scenario ?? scenarioRef, b.value);
        await assertType(ctx, oid, type);
        h.send(res, await updateObject(ctx, rt, oid, b.value, { expectedVersion: b.expectedVersion, scenario: b.scenario ?? scenarioRef }));
        return true;
      }
      // DELETE /ontology/objects/:type/:oid
      if (parts.length === 4 && method === "DELETE") {
        const { rt, cat } = await runtime(ctx);
        const ct = typeOrFail(cat, type);
        await need(ctx, ct.ontologyId, "edit");
        await assertType(ctx, oid, type);
        const deleted = await deleteObject(ctx, rt, oid);
        if (!deleted) fail(404, "找不到这个对象，可能已被删除", undefined, { code: "object_not_found" });
        h.send(res, { deleted });
        return true;
      }
      // GET /ontology/objects/:type/:oid/links：这个对象的关系（两个方向）
      if (parts.length === 5 && parts[4] === "links" && method === "GET") {
        const { cat } = await runtime(ctx);
        await readable(ctx, cat, type, null);
        h.send(res, { links: await linksOf(ctx, oid) });
        return true;
      }
      // GET /ontology/objects/:type/:oid/versions：变更历史（新的在前，最多 100 条）
      if (parts.length === 5 && parts[4] === "versions" && method === "GET") {
        const { cat } = await runtime(ctx);
        await readable(ctx, cat, type, null);
        await assertType(ctx, oid, type);
        const rows = await repo(OntoObjectVersions).find({ where: { workspaceId: ctx.workspaceId, objectId: oid }, order: { version: "DESC" }, take: 100 });
        h.send(res, { versions: rows.map((r) => ({ version: Number(r.version), diff: JSON.parse(r.diff), by: r.by, at: Number(r.at) })) });
        return true;
      }
    }
  }

  // ── 关系 ──
  // POST /ontology/links { link, fromId, toId, evidence? }
  if (parts[1] === "links" && parts.length === 2 && method === "POST") {
    const b = parse(z.object({ link: z.string().min(1).max(120), fromId: z.string().min(1).max(40), toId: z.string().min(1).max(40), evidence: z.record(z.string(), z.unknown()).optional() }), await h.json(req, 20_000));
    const { rt, cat } = await runtime(ctx);
    const l = linkOrFail(cat, b.link);
    await need(ctx, l.ontologyId, "edit");
    h.send(res, await link(ctx, rt, l.name, b.fromId, b.toId, { evidence: b.evidence }), 201);
    return true;
  }
  // DELETE /ontology/links/:id
  if (parts[1] === "links" && parts.length === 3 && method === "DELETE") {
    const row = await repo(OntoLinks).findOne({ where: { workspaceId: ctx.workspaceId, id: parts[2], deletedAt: IsNull() } });
    if (!row) fail(404, "找不到这条关系", undefined, { code: "link_not_found" });
    const { rt, cat } = await runtime(ctx);
    await need(ctx, cat.links.get(row!.link)?.ontologyId ?? row!.ontologyId, "edit");
    h.send(res, { deleted: await unlink(ctx, rt, row!.id) });
    return true;
  }
  return false;
}

/** 路径里的类型要与对象的类型一致（防止借 A 类型的权限改 B 类型的对象） */
async function assertType(ctx: Context, oid: string, type: string) {
  const row = await repo(OntoObjects).findOne({ where: { workspaceId: ctx.workspaceId, id: oid }, select: { id: true, type: true } });
  if (!row || row.type !== type) fail(404, "找不到这个对象，可能已被删除", undefined, { code: "object_not_found" });
}
