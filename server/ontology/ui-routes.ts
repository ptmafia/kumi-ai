/**
 * 本体界面 B 用的接口（计划 M1-10）：指标试算、实时查询（对象浏览与关联选择器）、对象的关系与违反、验证规则的违反数。
 * 由 server/ontology/routes.ts 的 M1-10 段调用；都只读，按「定义这个类型 / 指标的本体」的查看权限。
 * 实时查询与试算用当前用户自己的凭据（ctx 就是这个用户），结果里个人信息已经打码（live.ts）。
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { In, IsNull } from "typeorm";
import { ApiError, fail, parse, type Context } from "../store";
import { requestLocale } from "../locale";
import { msg } from "../../shared/i18n/index.ts";
import { PERIOD_PRESETS } from "../../shared/ontology/time.ts";
import { repo } from "../db/data-source.ts";
import { OntoObjects, OntoViolations } from "../db/entities.ts";
import { getOntology } from "./defs.ts";
import { catalogOf, loadInstanceRuntime, type Catalog, type InstanceRuntime } from "./catalog.ts";
import { queryObjects, typeOrFail } from "./objects.ts";
import { linksOf } from "./links.ts";
import { violators } from "./constraints.ts";
import { fetchLive, LIVE_MAX_ROWS } from "./live.ts";
import { attachOwnersForUi } from "./owners.ts";
import { computeMetric } from "./metrics.ts";
import { loadRuntime } from "./runtime.ts";
import { objectsByIds, peerRecords, LIVE_STEP_MAX } from "./traverse.ts";
import { recordOf } from "./target.ts";
import { segmentMembersCached, segmentWhere } from "./segments.ts";

type Helpers = {
  send: (res: ServerResponse, data: unknown, status?: number) => void;
  json: (req: IncomingMessage, max?: number) => Promise<any>;
};

/** 验证规则页签每条验证规则最多列这么多个违反的对象 */
export const VIOLATORS_SHOWN = 20;
/** 选择器默认取这么多条 */
/** 分群试算的条件（确认卡上改门槛、期间时）：不给 where 就按已发布的分群算 */
const segmentTrySchema = z.object({ on: z.string().max(200).optional(), where: z.string().max(1000).optional(), window: z.enum(PERIOD_PRESETS as unknown as [string, ...string[]]).optional(), title: z.string().max(200).optional() });

const PICKER_LIMIT = 200;

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const trySchema = z
  .object({
    /** 指标所在的本体（id 或 core）；不给 = 公共本体 */
    ontology: z.string().max(80).optional(),
    period: z.union([z.enum(PERIOD_PRESETS), z.object({ from: ymd, to: ymd }).strict()]),
    groupBy: z.array(z.string().max(120)).max(3).optional(),
    grain: z.enum(["day", "week", "month"]).optional(),
    filters: z.record(z.string(), z.unknown()).optional(),
    compare: z.enum(["previous_period", "counterpart"]).optional(),
    /** 按草稿试算（草稿里新加或改过的指标） */
    draft: z.boolean().optional(),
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

async function instanceCatalog(ctx: Context): Promise<{ rt: InstanceRuntime; cat: Catalog }> {
  const rt = await loadInstanceRuntime(ctx.workspaceId);
  return { rt, cat: catalogOf(rt) };
}

/** 对象的标题：标题属性，没有时用键 */
const titleOf = (titleProperty: string, r: Record<string, unknown>) => {
  const v = r[titleProperty];
  return v === null || v === undefined || v === "" ? String(r._key ?? r._oid ?? "") : String(v);
};

export async function handleOntologyUiApi(req: IncomingMessage, res: ServerResponse, ctx: Context, parts: string[], method: string, url: URL, h: Helpers): Promise<boolean> {
  // POST /ontology/metrics/:name/try { ontology?, period, groupBy?, grain?, filters?, compare?, draft? }
  if (parts[1] === "metrics" && parts.length === 4 && parts[3] === "try" && method === "POST") {
    const name = decodeURIComponent(parts[2]);
    const b = parse(trySchema, await h.json(req, 20_000));
    const asset = await getOntology(ctx, b.ontology || "core", {
      need: "view",
    });
    const rt = await loadRuntime(ctx, { ids: [asset.id] }, { draft: !!b.draft });
    if (!rt.core && !rt.scenarios.length) throw new ApiError(400, b.draft ? msg("草稿还是空的，没有可以试算的指标") : msg("还没有发布，发布后才能试算"), { code: "not_published" });
    const signal = AbortSignal.timeout(60_000);
    h.send(
      res,
      await computeMetric(ctx, rt, {
        metric: name,
        period: b.period,
        groupBy: b.groupBy,
        grain: b.grain,
        filters: b.filters,
        compare: b.compare,
        signal,
        locale: requestLocale(req),
      }),
    );
    return true;
  }

  // POST /ontology/:id/segments/:name/count：分群现在命中几个（类型抽屉、确认卡）；查看权限；按查看的人缓存 5 分钟。
  // body 带 { on, where, window? }：按还没保存的条件试算（确认卡上改了门槛、期间，当场重算命中人数，走查 11 严重 4），按草稿算、不缓存
  if (parts.length === 5 && parts[2] === "segments" && parts[4] === "count" && method === "POST") {
    const asset = await getOntology(ctx, parts[1], { need: "view" });
    const name = decodeURIComponent(parts[3]).slice(0, 120);
    const b = parse(segmentTrySchema, await h.json(req, 20_000).catch(() => ({})));
    if (b.where) {
      const { ontologyData } = await import("./defs.ts");
      const { segmentMembers } = await import("./segments.ts");
      const def = structuredClone(ontologyData(asset).draft);
      const prev = (def.segments ?? []).find((g) => g.name === name);
      const on = b.on ?? prev?.on;
      if (!on) fail(400, "试算分群要写它圈的是哪个类型（on）");
      const seg = { ...prev, name, title: b.title ?? prev?.title ?? name, on: on!, where: b.where, ...(b.window ? { window: b.window } : {}) };
      def.segments = [...(def.segments ?? []).filter((g) => g.name !== name), seg as never];
      const rt = await loadRuntime(ctx, { ids: [asset.id] }, { draft: true, drafts: { [asset.id]: def } });
      const r = await segmentMembers(ctx, rt, name, { userId: ctx.userId, signal: AbortSignal.timeout(60_000) });
      h.send(res, { segment: r.segment, count: r.count, truncated: r.truncated, sample: r.sample });
      return true;
    }
    const r = await segmentMembersCached(ctx, asset.id, name, { signal: AbortSignal.timeout(60_000) });
    h.send(res, { segment: r.segment, count: r.count, truncated: r.truncated, sample: r.sample });
    return true;
  }

  // GET /ontology/live/:type?where=&from=&to=&q=&limit=：实时查询一个来源类型（对象页签、关联选择器）
  if (parts[1] === "live" && parts.length === 3 && method === "GET") {
    const type = decodeURIComponent(parts[2]);
    const { cat } = await instanceCatalog(ctx);
    const ct = typeOrFail(cat, type);
    await getOntology(ctx, ct.ontologyId, { need: "view" });
    if (ct.def.origin === "native")
      throw new ApiError(400, msg("「{type}」是团队维护的类型，不用实时查询"), {
        params: { type: ct.def.title || ct.name },
        code: "not_live",
      });
    const rt = await loadRuntime(ctx, { ids: [ct.ontologyId] });
    const where = (jsonParam(url, "where") ?? {}) as Record<string, unknown>;
    if (!where || typeof where !== "object" || Array.isArray(where)) fail(400, "where 要是对象");
    // ?segment=<分群名>：只列这个分群里的对象（P1 N1）
    const segment = url.searchParams.get("segment");
    if (segment) Object.assign(where, segmentWhere(await segmentMembersCached(ctx, ct.ontologyId, segment.slice(0, 120))));
    const q = (url.searchParams.get("q") ?? "").trim().slice(0, 100);
    if (q) where[ct.def.titleProperty] = { contains: q };
    const from = url.searchParams.get("from");
    const to = url.searchParams.get("to");
    const range = from && to ? parse(z.object({ from: ymd, to: ymd }), { from, to }) : undefined;
    const limitRaw = Number(url.searchParams.get("limit") || PICKER_LIMIT);
    const limit = Math.max(1, Math.min(LIVE_MAX_ROWS, Number.isFinite(limitRaw) ? Math.floor(limitRaw) : PICKER_LIMIT));
    const live = await fetchLive(ctx, rt, type, {
      where,
      range,
      limit,
      signal: AbortSignal.timeout(60_000),
    });
    // 负责人（P1 N2）：每行带 owner 与出处
    await attachOwnersForUi(ctx, rt, type, live.rows);
    h.send(res, live);
    return true;
  }

  // GET /ontology/same-name/:type?title=&oid=：同名的其他几件（回答里「我替你做了这些选择」点「改」时才取，feat/trust-explain）。
  // 查看权限；只读、限时（server/ontology/trust.ts sameNameAlternatives），取不到就是空列表，不报错
  if (parts[1] === "same-name" && parts.length === 3 && method === "GET") {
    const type = decodeURIComponent(parts[2]);
    const { cat } = await instanceCatalog(ctx);
    const ct = typeOrFail(cat, type);
    await getOntology(ctx, ct.ontologyId, { need: "view" });
    const title = (url.searchParams.get("title") ?? "").trim().slice(0, 300);
    const oid = (url.searchParams.get("oid") ?? "").slice(0, 80);
    const rt = await loadRuntime(ctx, { ids: [ct.ontologyId] });
    const { sameNameAlternatives } = await import("./trust.ts");
    h.send(res, { alternatives: title ? await sameNameAlternatives(ctx, rt, { oid, title, type: ct.name }) : [] });
    return true;
  }

  // GET /ontology/objects/:type/:oid/related：按关系分组的关联对象（带对端标题；对端是来源类型时实时取标题）
  if (parts[1] === "objects" && parts.length === 5 && parts[4] === "related" && method === "GET") {
    const type = decodeURIComponent(parts[2]);
    const oid = parts[3];
    const { cat } = await instanceCatalog(ctx);
    const ct = typeOrFail(cat, type);
    await getOntology(ctx, ct.ontologyId, { need: "view" });
    h.send(res, { groups: await relatedGroups(ctx, cat, type, oid) });
    return true;
  }

  // GET /ontology/objects/:type/:oid/violations：这个对象还没解决的违反（提醒级的验证规则、发布后才加的拒绝级验证规则）
  if (parts[1] === "objects" && parts.length === 5 && parts[4] === "violations" && method === "GET") {
    const type = decodeURIComponent(parts[2]);
    const oid = parts[3];
    const { cat } = await instanceCatalog(ctx);
    const ct = typeOrFail(cat, type);
    await getOntology(ctx, ct.ontologyId, { need: "view" });
    const rows = await repo(OntoViolations).find({
      where: {
        workspaceId: ctx.workspaceId,
        objectId: oid,
        resolvedAt: IsNull(),
      },
      order: { firstSeenAt: "DESC" },
      take: 50,
    });
    const rules = new Map(cat.rules.map((r) => [r.name, r]));
    h.send(res, {
      violations: rows.map((v) => {
        const detail = safeJson(v.detail);
        const rule = rules.get(v.constraintName);
        return {
          constraint: rule?.def?.name ?? v.constraintName,
          message: rule?.message ?? String(detail.message ?? v.constraintName),
          severity: rule?.severity ?? (detail.severity === "error" ? "error" : "warn"),
          firstSeenAt: Number(v.firstSeenAt),
        };
      }),
    });
    return true;
  }

  // GET /ontology/:id/violations：这个本体每条验证规则现在有多少个已存对象违反（按已发布定义全量检查）
  if (parts.length === 3 && parts[2] === "violations" && method === "GET" && parts[1] !== "objects") {
    const asset = await getOntology(ctx, parts[1], { need: "view" });
    const { cat } = await instanceCatalog(ctx);
    const out: {
      name: string;
      fullName: string;
      on: string;
      severity: "error" | "warn";
      count: number | null;
      items: { oid: string; title: string }[];
    }[] = [];
    for (const rule of cat.rules) {
      if (rule.kind !== "constraint" || rule.ontologyId !== asset.id) continue;
      const t = cat.types.get(rule.on);
      // 来源类型不存对象：不做全量检查（实时数据在来源系统里）
      const v = t && t.def.origin === "native" ? await violators(ctx.workspaceId, cat, rule, VIOLATORS_SHOWN) : null;
      let items: { oid: string; title: string }[] = [];
      if (v?.ids.length && t) {
        const rows = await repo(OntoObjects).find({
          where: { workspaceId: ctx.workspaceId, id: In(v.ids) },
        });
        const byId = new Map(rows.map((r) => [r.id, recordOf(t.def, [], r as never)]));
        items = v.ids.map((id) => ({
          oid: id,
          title: byId.has(id) ? titleOf(t.def.titleProperty, byId.get(id)!) : id,
        }));
      }
      out.push({
        name: rule.def?.name ?? rule.name,
        fullName: rule.name,
        on: rule.on,
        severity: rule.severity,
        count: v ? v.count : null,
        items,
      });
    }
    h.send(res, { constraints: out });
    return true;
  }
  return false;
}

const safeJson = (s: unknown): Record<string, unknown> => {
  try {
    const v = JSON.parse(String(s ?? "{}"));
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
};

export type RelatedItem = {
  linkId: string;
  oid: string;
  title: string;
  found: boolean;
};
export type RelatedGroup = {
  link: string;
  /** 从这个对象看过去的名字（出方向用 title，入方向用 inverseTitle） */
  title: string;
  dir: "out" | "in";
  basis: string;
  peerType: string;
  peerTitle: string;
  peerOrigin: "native" | "source";
  /** 只有手动关联能在界面上解除 */
  manual: boolean;
  items: RelatedItem[];
  /** 对端是来源类型、标题没取全（超过一次取的上限或来源出错） */
  partial?: boolean;
};

/** 一个对象的关系（两个方向），按关系分组，补上对端的标题 */
async function relatedGroups(ctx: Context, cat: Catalog, type: string, oid: string): Promise<RelatedGroup[]> {
  const records = await linksOf(ctx, oid);
  const groups = new Map<string, RelatedGroup>();
  for (const r of records) {
    const l = cat.links.get(r.link);
    if (!l) continue;
    const dir: "out" | "in" = r.fromId === oid && l.from === type ? "out" : "in";
    const peerType = dir === "out" ? l.to : l.from;
    const peer = cat.types.get(peerType);
    const key = `${r.link}\n${dir}`;
    let g = groups.get(key);
    if (!g) {
      g = {
        link: r.link,
        title: dir === "out" ? l.def.title : l.def.inverseTitle || l.def.title,
        dir,
        basis: l.def.basis,
        peerType,
        peerTitle: peer?.def.title || peerType,
        peerOrigin: peer?.def.origin === "native" ? "native" : "source",
        manual: l.def.basis === "manual",
        items: [],
      };
      groups.set(key, g);
    }
    const peerId = dir === "out" ? r.toId : r.fromId;
    g.items.push({ linkId: r.id, oid: peerId, title: peerId, found: false });
  }
  // 补标题：团队维护的直接读库；来源类型按 _oid 实时取（每组最多 LIVE_STEP_MAX 个）
  const runtimes = new Map<string, Awaited<ReturnType<typeof loadRuntime>>>();
  // 外键关系不写进 onto_links（按键算出来）：团队维护的类型按键找对端（走查 11 X3：门店抽屉写「这个类型没有关系」）
  if (cat.types.get(type)?.def.origin === "native") {
    for (const cl of cat.links.values()) {
      if (cl.def.basis !== "foreign_key" || (cl.from !== type && cl.to !== type)) continue;
      try {
        let rt = runtimes.get(cl.ontologyId);
        if (!rt) runtimes.set(cl.ontologyId, (rt = await loadRuntime(ctx, { ids: [cl.ontologyId] })));
        const l = rt.links.get(cl.name);
        if (!l || !rt.types.has(type)) continue;
        const { rows } = await queryObjects(ctx, rt, type, { where: { _oid: oid }, limit: 1 });
        if (!rows[0]) continue;
        for (const dir of [...(cl.from === type ? ["out" as const] : []), ...(cl.to === type ? ["in" as const] : [])]) {
          const peerType = dir === "out" ? cl.to : cl.from;
          const peer = cat.types.get(peerType);
          const { peers } = await peerRecords(ctx, rt, l, rows, dir, { signal: AbortSignal.timeout(30_000) });
          const list = peers.get(oid) ?? [];
          if (!list.length) continue;
          groups.set(`${cl.name}\n${dir}`, {
            link: cl.name,
            title: dir === "out" ? cl.def.title : cl.def.inverseTitle || cl.def.title,
            dir,
            basis: cl.def.basis,
            peerType,
            peerTitle: peer?.def.title || peerType,
            peerOrigin: peer?.def.origin === "native" ? "native" : "source",
            manual: false,
            items: list.slice(0, LIVE_STEP_MAX).map((r) => ({ linkId: "", oid: String(r._oid), title: peer ? titleOf(peer.def.titleProperty, r as never) : String(r._oid), found: true })),
            ...(list.length > LIVE_STEP_MAX ? { partial: true } : {}),
          });
        }
      } catch (e) {
        if (!(e instanceof ApiError)) throw e;
      }
    }
  }
  for (const g of groups.values()) {
    const peer = cat.types.get(g.peerType);
    if (!peer) continue;
    const ids = g.items.map((x) => x.oid);
    if (peer.def.origin === "native") {
      const rows = await repo(OntoObjects).find({
        where: {
          workspaceId: ctx.workspaceId,
          id: In(ids),
          deletedAt: IsNull(),
        },
      });
      const byId = new Map(rows.map((r) => [r.id, recordOf(peer.def, [], r as never)]));
      for (const it of g.items) {
        const rec = byId.get(it.oid);
        if (rec)
          Object.assign(it, {
            title: titleOf(peer.def.titleProperty, rec),
            found: true,
          });
      }
      continue;
    }
    try {
      let rt = runtimes.get(peer.ontologyId);
      if (!rt) runtimes.set(peer.ontologyId, (rt = await loadRuntime(ctx, { ids: [peer.ontologyId] })));
      const got = await objectsByIds(ctx, rt, g.peerType, ids, {
        limit: LIVE_STEP_MAX,
        signal: AbortSignal.timeout(30_000),
      });
      for (const it of g.items) {
        const rec = got.objects.get(it.oid);
        if (rec)
          Object.assign(it, {
            title: titleOf(peer.def.titleProperty, rec),
            found: true,
          });
      }
      if (got.truncated || g.items.some((x) => !x.found)) g.partial = true;
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      g.partial = true;
    }
  }
  return [...groups.values()].sort((a, b) => a.title.localeCompare(b.title));
}
