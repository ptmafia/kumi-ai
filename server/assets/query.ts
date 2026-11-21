// 资产列表的数据库侧过滤与游标分页（docs/superpowers/specs/2026-10-07-asset-governance-design.md §3）。
// 「看得到」「能管理」翻译成 SQL：与 acl.ts 的内存规则等价（tests/assets-scale.test.ts 用随机目录树逐条对照），
// 当前页再用 permissionsOf 精确计算权限级别——SQL 负责把范围缩到一页，内存规则负责最终结论，两道保险。
import type { SelectQueryBuilder } from "typeorm";
import { getDataSource, repo } from "../db/data-source.ts";
import { Assets, type AssetRow } from "../db/entities.ts";
import { fail, type Context } from "../store";
import { CONFIG_LIKE, OWNER_MANAGED, roleCap } from "./acl";

export type ListScope = "all" | "mine" | "shared" | "trash";
/**
 * need = "edit"：只列我能编辑的（新建应用「选素材」等，规模化审查 S-48）；
 * publishable：只列能发布成应用的素材——HTML 页面与项目包（mimeType 为 application/zip 的文件）。
 */
export type ListFilter = {
  kinds?: string[];
  parentId?: string | null;
  scope?: ListScope;
  q?: string;
  ids?: string[];
  need?: "edit";
  publishable?: boolean;
  /** 资产库列表不列的：Kumi 系统 Agent 行、工具（在技能里管）、内置技能（一致性审查附录 A-1 / A-10 / A-24） */
  hideSystem?: { agentIds: string[] };
  /**
   * 只列图片（mime 为图片的 file 资产，资产库「图片」视图，设计 2026-11-19 §3）：origins 按来源（summary.origin；没记来源的旧文件算上传）、
   * unused 没被任何资产引用、usedBy 被这份资产引用。搜索词另外比对替代文字 / 标签与用着它的资产的名字。
   */
  image?: { origins?: string[]; unused?: boolean; usedBy?: string };
  /** 「全部」默认不列自动入库的图片（外链下载、Figma、AI 生成、迁移；设计 §10-2：只是筛选，在「图片」视图里能看到） */
  hideAutoImages?: boolean;
};

/** asset_files.image（JSON）里的一个字段的文本：alt 是字符串，tags 是数组的 JSON 文本 */
const imageField = (key: "alt" | "tags") =>
  getDataSource().options.type === "postgres" ? (key === "alt" ? `("qi"."image"::json->>'alt')` : `("qi"."image"::json->'tags')::text`) : `json_extract("qi"."image", '$.${key}')`;

/** 图片 mime（与 shared/images.ts IMAGE_EXT 一致）在列表冗余 summary 里的写法 */
const IMAGE_MIME_LIKE = ["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"].map((m) => `%"mimeType":"${m}"%`);
const AUTO_ORIGIN_LIKE = ["figma", "url", "ai", "migrated", "import"].map((o) => `%"origin":"${o}"%`);
const likeAny = (col: string, prefix: string, patterns: string[]) => ({
  sql: `(${patterns.map((_, i) => `${col} LIKE :${prefix}${i}`).join(" OR ")})`,
  params: Object.fromEntries(patterns.map((p, i) => [`${prefix}${i}`, p])),
});

const VISIBLE = ["view", "edit"];

/** 不检查权限的读取：系统维护全部；运行内部只对配置类 */
const skipsAll = (ctx: Context, kinds?: string[]) => !!ctx.system || (!!ctx.trusted && !!kinds?.length && kinds.every((k) => CONFIG_LIKE.includes(k)));

/** 搜索词转 LIKE 模式：转义 ! % _（转义符用 !，两种数据库写法一致） */
const likePattern = (q: string) => `%${q.toLowerCase().replace(/[!%_]/g, (c) => "!" + c)}%`;

/** 看得到的资产（按 f 筛选）的查询骨架：资产库列表与 Agent 的工作空间资产检索（server/engine/workspace-assets.ts）共用同一套权限 SQL */
export function scopedBase(ctx: Context, f: ListFilter): SelectQueryBuilder<AssetRow> {
  const scope = f.scope ?? "all";
  const qb = repo(Assets).createQueryBuilder("a").where("a.workspaceId = :ws", { ws: ctx.workspaceId });
  qb.andWhere(scope === "trash" ? "a.deletedAt IS NOT NULL" : "a.deletedAt IS NULL");
  if (f.kinds?.length) qb.andWhere("a.kind IN (:...kinds)", { kinds: f.kinds });
  if (f.ids) qb.andWhere("a.id IN (:...ids)", { ids: f.ids.length ? f.ids : ["-"] });
  if (f.parentId !== undefined) qb.andWhere(f.parentId === null ? "a.parentId IS NULL" : "a.parentId = :parentId", { parentId: f.parentId });
  if (scope === "mine") qb.andWhere("a.ownerId = :me", { me: ctx.userId });
  if (scope === "shared") qb.andWhere("a.ownerId <> :me", { me: ctx.userId });
  const q = f.q?.trim();
  // 名称、描述，以及文件名、页面正文（正文在对象存储里，比对库里留的可搜索文字 searchText）、存下的消息正文（产品稳定性审查 M4）：明细表按 locatorId 关联，只在有搜索词时比对；
  // 名称再按「去掉空格」比一次：「双11」找得到「双 11 投放」，「双 11」也找得到「双11复盘」（界面扫描 I3，与 shared/match.ts 的归一化一致）
  if (q) {
    const detail = (table: string, alias: string, col: string) =>
      qb.subQuery().select("1").from(table, alias).where(`${alias}.id = a.locatorId`).andWhere(`LOWER(${alias}.${col}) LIKE :q ESCAPE '!'`).getQuery();
    qb.andWhere(
      `(LOWER(a.name) LIKE :q ESCAPE '!' OR LOWER(a.description) LIKE :q ESCAPE '!' OR REPLACE(LOWER(a.name), ' ', '') LIKE :qc ESCAPE '!'` +
        ` OR (a.kind = 'file' AND EXISTS ${detail("asset_files", "qf", "fileName")})` +
        ` OR (a.kind = 'page' AND EXISTS ${detail("asset_pages", "qp", "searchText")})` +
        ` OR (a.kind = 'message' AND EXISTS ${detail("asset_messages", "qm", "content")})` +
        // 图片：替代文字、标签（明细 asset_files.image 里的 alt 与 tags 两个字段，不比键名、来源、宽高），以及用着它的资产的名字（「出现在哪」）
        (f.image
          ? ` OR EXISTS ${qb.subQuery().select("1").from("asset_files", "qi").where("qi.id = a.locatorId").andWhere(`(LOWER(${imageField("alt")}) LIKE :q ESCAPE '!' OR LOWER(${imageField("tags")}) LIKE :q ESCAPE '!')`).getQuery()}` +
            ` OR EXISTS ${qb.subQuery().select("1").from("module_media", "qmm").innerJoin("assets", "qo", "qo.id = qmm.ownerAssetId").where("qmm.fileAssetId = a.id").andWhere("qo.deletedAt IS NULL").andWhere("LOWER(qo.name) LIKE :q ESCAPE '!'").getQuery()}`
          : "") +
        `)`,
      { q: likePattern(q), qc: likePattern(q.replace(/\s+/g, "")) },
    );
  }
  if (f.image) {
    const mime = likeAny("a.summary", "imime", IMAGE_MIME_LIKE);
    qb.andWhere(`a.kind = 'file' AND ${mime.sql}`, mime.params);
    if (f.image.origins?.length) {
      // i18n-ignore：结构 · 来源标识只留小写字母（与语言无关）
      const o = likeAny("a.summary", "iorig", f.image.origins.map((x) => `%"origin":"${x.replace(/[^a-z]/g, "")}"%`));
      // 没记来源的旧图片文件（会话附件、以前上传的文件）算「上传」
      qb.andWhere(f.image.origins.includes("upload") ? `(${o.sql} OR a.summary NOT LIKE :anyOrigin)` : o.sql, { ...o.params, anyOrigin: '%"origin":"%' });
    }
    // 未使用：没有没进回收站的资产引用它（与 server/images/library.ts usesOf 同一口径）
    if (f.image.unused) qb.andWhere(`NOT EXISTS ${qb.subQuery().select("1").from("module_media", "um").innerJoin("assets", "uo", "uo.id = um.ownerAssetId").where("um.fileAssetId = a.id").andWhere("uo.deletedAt IS NULL").getQuery()}`);
    if (f.image.usedBy) qb.andWhere(`EXISTS ${qb.subQuery().select("1").from("module_media", "ub").where("ub.fileAssetId = a.id").andWhere("ub.ownerAssetId = :usedBy").getQuery()}`, { usedBy: f.image.usedBy });
  }
  if (f.hideAutoImages) {
    const auto = likeAny("a.summary", "hauto", AUTO_ORIGIN_LIKE);
    qb.andWhere(`NOT (a.kind = 'file' AND ${auto.sql})`, auto.params);
  }
  if (f.publishable) qb.andWhere(`(a.kind = 'page' OR (a.kind = 'file' AND a.summary LIKE :zip))`, { zip: '%"mimeType":"application/zip"%' });
  if (f.hideSystem) {
    qb.andWhere("a.kind <> 'tool'");
    qb.andWhere(`NOT (a.kind = 'skill' AND a.summary LIKE :builtinSkill)`, { builtinSkill: '%"builtin":true%' });
    if (f.hideSystem.agentIds.length) qb.andWhere("a.id NOT IN (:...hiddenAgents)", { hiddenAgents: f.hideSystem.agentIds });
  }
  if (skipsAll(ctx, f.kinds)) return qb;

  // 只读配置类免检（运行内部）：配置类直接放行，其余照常过滤
  const trustedConfig = ctx.trusted ? "a.kind IN (:...configKinds)" : "1 = 0";
  const ownerRole = ctx.role === "owner" && !ctx.apiKeyId ? "(a.kind IN (:...ownerKinds) OR a.visibility <> 'private')" : "1 = 0";
  const me = ctx.userId || "-"; // 没有用户（系统维护）时不会走到这里；占位不能用 NUL，pg 不接受
  if (scope === "trash") {
    // 回收站：只列能管理的。角色封顶低于 manage（查看者、编辑者 Key）时为空
    if (roleCap(ctx) !== "manage") qb.andWhere("1 = 0");
    const sub = qb
      .subQuery()
      .select("1")
      .from("asset_paths", "p")
      .innerJoin("assets", "f", "f.id = p.ancestorId")
      .leftJoin("asset_grants", "g", "g.assetId = p.ancestorId AND g.userId = :me")
      .where("p.assetId = a.id")
      .andWhere("(f.ownerId = :me OR g.permission = 'manage')")
      .getQuery();
    qb.andWhere(`(${ownerRole} OR EXISTS ${sub})`, { me, ownerKinds: OWNER_MANAGED });
  } else if (f.need === "edit") {
    // 能编辑：资产本身或上级目录归我、给我的授权是编辑 / 管理、对全员可编辑；所有者角色的管理规则同上。角色封顶只到查看（查看者）时为空。
    // 成员角色对配置类只能查看（acl.ts roleCap）：这里只用于内容类
    if (roleCap(ctx) === "view") qb.andWhere("1 = 0");
    const sub = qb
      .subQuery()
      .select("1")
      .from("asset_paths", "p")
      .innerJoin("assets", "f", "f.id = p.ancestorId")
      .leftJoin("asset_grants", "g", "g.assetId = p.ancestorId AND g.userId = :me")
      .where("p.assetId = a.id")
      .andWhere("(f.ownerId = :me OR g.permission IN ('edit', 'manage') OR f.visibility = 'edit')")
      .getQuery();
    qb.andWhere(`(${ownerRole} OR EXISTS ${sub})`, { me, ownerKinds: OWNER_MANAGED });
  } else {
    const sub = qb
      .subQuery()
      .select("1")
      .from("asset_paths", "p")
      .innerJoin("assets", "f", "f.id = p.ancestorId")
      .leftJoin("asset_grants", "g", "g.assetId = p.ancestorId AND g.userId = :me")
      .where("p.assetId = a.id")
      .andWhere("(f.ownerId = :me OR g.userId IS NOT NULL OR f.visibility IN (:...visible))")
      .getQuery();
    qb.andWhere(`(${trustedConfig} OR ${ownerRole} OR EXISTS ${sub})`, { me, visible: VISIBLE, configKinds: CONFIG_LIKE, ownerKinds: OWNER_MANAGED });
  }
  // API Key 限定了 Agent：范围外的 Agent、范围外 Agent 的会话不可见
  if (ctx.agentScope?.length) {
    const sessions = qb.subQuery().select("1").from("sessions", "s").where("s.id = a.id").andWhere("s.agentId IN (:...agentScope)").getQuery();
    qb.andWhere(`(a.kind NOT IN ('agent', 'conversation') OR (a.kind = 'agent' AND a.id IN (:...agentScope)) OR (a.kind = 'conversation' AND EXISTS ${sessions}))`, { agentScope: ctx.agentScope });
  }
  return qb;
}

/** 全部符合条件的行（不分页）：bootstrap 的配置类、应用列表、引用检查等——范围本身有界的场景 */
export async function findVisible(ctx: Context, f: ListFilter): Promise<AssetRow[]> {
  return scopedBase(ctx, f).orderBy("a.updatedAt", "DESC").addOrderBy("a.id", "DESC").getMany();
}

/** 资产库的排序：更新时间（新的在前，默认）/ 名称（A→Z，不分大小写）/ 大小（大的在前）。目录总在最前 */
export const LIST_SORTS = ["updated", "name", "size"] as const;
export type ListSort = (typeof LIST_SORTS)[number];
const SORT_SQL: Record<ListSort, { expr: string; dir: "ASC" | "DESC" }> = {
  updated: { expr: "a.updatedAt", dir: "DESC" },
  name: { expr: "LOWER(a.name)", dir: "ASC" },
  size: { expr: "a.size", dir: "DESC" },
};

/** 游标：目录在前（phase f），其余在后（phase o）；同一段内按 (排序键, id) 翻页；k 缺省表示从这一段开头开始 */
type Cursor = { phase: "f" | "o"; s: ListSort; k?: number | string; id?: string };
export const encodeCursor = (c: Cursor) => Buffer.from(JSON.stringify(c)).toString("base64url");
function decodeCursor(s: string | undefined | null, sort: ListSort): Cursor | null {
  if (!s) return null;
  try {
    const c = JSON.parse(Buffer.from(s, "base64url").toString("utf8"));
    const keyOk = c.k === undefined || (sort === "name" ? typeof c.k === "string" : Number.isFinite(c.k));
    if ((c.phase === "f" || c.phase === "o") && c.s === sort && keyOk && (c.k === undefined || typeof c.id === "string")) return c;
  } catch {
    /* 落到下面报错 */
  }
  fail(400, "翻页参数无效，请刷新后重试");
}

/** 一页：目录在前，其余按更新时间倒序；返回下一页游标（没有更多时为 null） */
/** 符合筛选、当前用户看得到的总数（资产库底部「已显示 x / 共 n 项」）；同一套权限 SQL，只第一页算 */
export async function countVisible(ctx: Context, f: ListFilter): Promise<number> {
  return scopedBase(ctx, f).getCount();
}

export async function pageVisible(ctx: Context, f: ListFilter, o: { cursor?: string | null; limit: number; sort?: ListSort }): Promise<{ rows: AssetRow[]; nextCursor: string | null }> {
  const sort = o.sort ?? "updated";
  const { expr, dir } = SORT_SQL[sort];
  const cursor = decodeCursor(o.cursor, sort);
  const wantFolders = !f.kinds?.length || f.kinds.includes("folder");
  const out: AssetRow[] = [];
  let next: Cursor | null = null;
  const phases: ("f" | "o")[] = cursor?.phase === "o" ? ["o"] : wantFolders ? ["f", "o"] : ["o"];
  for (const phase of phases) {
    const remaining = o.limit - out.length;
    if (remaining <= 0) break;
    const qb = scopedBase(ctx, f);
    qb.andWhere(phase === "f" ? "a.kind = 'folder'" : "a.kind <> 'folder'");
    const cmp = dir === "DESC" ? "<" : ">";
    if (cursor && cursor.phase === phase && cursor.k !== undefined) qb.andWhere(`(${expr} ${cmp} :ck OR (${expr} = :ck AND a.id ${cmp} :cid))`, { ck: cursor.k, cid: cursor.id });
    // 多取一条判断是否还有下一页
    const rows = await qb.orderBy(expr, dir).addOrderBy("a.id", dir).take(remaining + 1).getMany();
    if (rows.length > remaining) {
      out.push(...rows.slice(0, remaining));
      const last = out[out.length - 1];
      // 排序键由数据库算（LOWER 在各库的行为不同，不在 JS 里重算），保证和 ORDER BY 一致
      const raw = await repo(Assets).createQueryBuilder("a").select(expr, "k").where("a.id = :id", { id: last.id }).getRawOne<{ k: unknown }>();
      next = { phase, s: sort, k: sort === "name" ? String(raw?.k ?? "") : Number(raw?.k ?? 0), id: last.id };
      break;
    }
    out.push(...rows);
    // 这一段取完了：如果是目录段且还要继续，下一页从「其余」段开头开始
    if (phase === "f" && out.length >= o.limit) next = { phase: "o", s: sort };
  }
  return { rows: out, nextCursor: next ? encodeCursor(next) : null };
}
