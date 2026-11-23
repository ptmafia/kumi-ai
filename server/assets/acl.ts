// 资产权限（docs/superpowers/specs/2026-10-07-asset-model-design.md §2.3）：权限只看资产，业务代码不再自己判断可见性。
//
// 有效权限 = 以下取最大，再按角色封顶：
//   1. 资产的所有者：manage；
//   2. 工作空间所有者角色（非 API Key）：配置类资产与非私有内容 manage——别人的私有内容同样看不到（隐私优先）；
//   3. visibility（对全体成员）：view / edit；
//   4. 本资产及所有上级目录上给这个用户的授权；上级目录的所有者、上级目录的可见性同样向下生效。
// 例外：A/B 测试（ab_test）的权限就是它的来源落地页的权限（设计 2026-11-22-ptengine-native §4.5「可见范围跟随页面」）——看不到页面就看不到测试，
// 能改页面才能改测试；页面在回收站里时测试谁也看不到（系统维护除外）。测试自己的所有者、可见性、授权都不起作用（分享被拦，server/assets/repo.ts）。
// 封顶：查看者（viewer）最多 view；API Key 按其角色（editor 最多 edit），限定了 Agent 的 Key 只能看到范围内的 Agent 及其会话。
//
// 上级目录来自闭包表 asset_paths（server/assets/paths.ts）：一批资产的权限固定 2 次查询（祖先 + 授权），与资产数、目录深度无关。
// 列表的数据库侧过滤（server/assets/query.ts）与这里是同一套规则的 SQL 版本，tests/assets-scale.test.ts 逐条对照。
import { In, IsNull } from "typeorm";
import { repo } from "../db/data-source.ts";
import { AbTests, AssetGrants, AssetPaths, Assets, type AssetRow } from "../db/entities.ts";
import type { Context } from "../store";

export const LEVELS = ["none", "view", "edit", "manage"] as const;
export type Level = (typeof LEVELS)[number];
export const rank = (l: Level) => LEVELS.indexOf(l);
export const atLeast = (have: Level, need: Level) => rank(have) >= rank(need);
const maxLevel = (a: Level, b: Level): Level => (rank(a) >= rank(b) ? a : b);
const minLevel = (a: Level, b: Level): Level => (rank(a) <= rank(b) ? a : b);

/** 配置类资产：工作空间所有者总能管理（团队的 Agent、技能、连接、模型、记忆、系统集成、本体） */
export const CONFIG_LIKE = ["agent", "skill", "tool", "mcp", "provider", "memory", "integration", "ontology"];

export type AclAsset = Pick<AssetRow, "id" | "kind" | "ownerId" | "visibility"> & { summary: string | Record<string, unknown> };

export function roleCap(ctx: Context, kind?: string): Level {
  if (ctx.role === "viewer") return "view";
  // 成员只能使用配置（Agent、技能、工具、MCP、模型连接、系统集成），不能修改——自己名下的也一样（K-23）
  if (ctx.role === "member" && kind && OWNER_MANAGED_SET.has(kind)) return "view";
  if (ctx.apiKeyId) return ctx.role === "owner" ? "manage" : "edit";
  return "manage";
}

/** 所有者角色总能管理的配置类：记忆除外——Agent 级记忆是个人的（私有），工作空间级记忆本来就对全员可编辑 */
export const OWNER_MANAGED = CONFIG_LIKE.filter((k) => k !== "memory");
const OWNER_MANAGED_SET = new Set(OWNER_MANAGED);

/** 工作空间所有者角色的管理规则是否适用于这个资产（只看资产自身，不向下继承） */
export const ownerRoleManages = (ctx: Context, a: Pick<AssetRow, "kind" | "visibility">) =>
  ctx.role === "owner" && !ctx.apiKeyId && (OWNER_MANAGED_SET.has(a.kind) || a.visibility !== "private");

/** API Key 的 Agent 范围：范围外的 Agent、以及范围外 Agent 的会话一律不可见 */
function outOfAgentScope(ctx: Context, a: AclAsset): boolean {
  if (!ctx.agentScope?.length) return false;
  if (a.kind === "agent") return !ctx.agentScope.includes(a.id);
  if (a.kind === "conversation") {
    // summary 可能是库里的 JSON 文本，也可能是 metaOf 解析过的对象
    try {
      const summary: any = typeof a.summary === "string" ? JSON.parse(a.summary || "{}") : a.summary;
      return !ctx.agentScope.includes(String(summary?.agentId || ""));
    } catch {
      return true;
    }
  }
  return false;
}

type Ancestor = { assetId: string; ancestorId: string; depth: number; ownerId: string; visibility: string };

/** 一批资产的全部上级目录（不含自身），按资产分组 */
async function ancestorsOf(ids: string[]): Promise<Map<string, Ancestor[]>> {
  const out = new Map<string, Ancestor[]>();
  for (let i = 0; i < ids.length; i += 500) {
    const rows: Ancestor[] = await repo(AssetPaths)
      .createQueryBuilder("p")
      .innerJoin("assets", "f", "f.id = p.ancestorId")
      .select(["p.assetId AS \"assetId\"", "p.ancestorId AS \"ancestorId\"", "p.depth AS \"depth\"", "f.ownerId AS \"ownerId\"", "f.visibility AS \"visibility\""])
      .where("p.assetId IN (:...ids)", { ids: ids.slice(i, i + 500) })
      .andWhere("p.depth > 0")
      .getRawMany();
    for (const r of rows) out.set(r.assetId, [...(out.get(r.assetId) ?? []), { ...r, depth: Number(r.depth) }]);
  }
  return out;
}

/** 当前用户在这些资产上的授权 */
async function grantsOn(ctx: Context, ids: string[]): Promise<Map<string, Level>> {
  const out = new Map<string, Level>();
  if (!ctx.userId || !ids.length) return out;
  for (let i = 0; i < ids.length; i += 500) {
    const rows = await repo(AssetGrants).find({ where: { userId: ctx.userId, assetId: In(ids.slice(i, i + 500)) }, select: { assetId: true, permission: true } });
    for (const r of rows) out.set(r.assetId, r.permission as Level);
  }
  return out;
}

/** 一批 A/B 测试各自来源落地页上的权限（页面不在、在回收站里 → none） */
async function abTestLevels(ctx: Context, tests: AclAsset[]): Promise<Map<string, Level>> {
  const out = new Map<string, Level>();
  const pageOf = new Map<string, string>();
  for (let i = 0; i < tests.length; i += 500)
    for (const t of await repo(AbTests).find({ where: { id: In(tests.slice(i, i + 500).map((x) => x.id)) }, select: { id: true, pageId: true } })) pageOf.set(t.id, t.pageId);
  const pageIds = [...new Set(pageOf.values())];
  const pages: AclAsset[] = [];
  for (let i = 0; i < pageIds.length; i += 500)
    pages.push(...(await repo(Assets).find({ where: { id: In(pageIds.slice(i, i + 500)), kind: "landing_page", deletedAt: IsNull() }, select: { id: true, kind: true, ownerId: true, visibility: true, summary: true } })));
  const levels = await permissionsOf(ctx, pages);
  for (const t of tests) {
    const page = pageOf.get(t.id);
    out.set(t.id, page ? (levels.get(page) ?? "none") : "none");
  }
  return out;
}

/** 批量计算：列表、bootstrap、分页的当前页 */
export async function permissionsOf(ctx: Context, rows: AclAsset[]): Promise<Map<string, Level>> {
  const out = new Map<string, Level>();
  if (!rows.length) return out;
  // A/B 测试：权限跟随来源落地页（见文件头），其余资产按下面的规则
  const tests = rows.filter((r) => r.kind === "ab_test");
  if (tests.length) {
    for (const [id, l] of await abTestLevels(ctx, tests)) out.set(id, l);
    rows = rows.filter((r) => r.kind !== "ab_test");
    if (!rows.length) return out;
  }
  const ancestors = await ancestorsOf(rows.map((r) => r.id));
  const grants = await grantsOn(ctx, [...new Set([...rows.map((r) => r.id), ...[...ancestors.values()].flat().map((a) => a.ancestorId)])]);
  for (const a of rows) {
    const cap = roleCap(ctx, a.kind);
    if (outOfAgentScope(ctx, a)) {
      out.set(a.id, "none");
      continue;
    }
    let level: Level = "none";
    if (ctx.userId && a.ownerId === ctx.userId) level = "manage";
    else if (ownerRoleManages(ctx, a)) level = "manage";
    else {
      if (a.visibility === "view" || a.visibility === "edit") level = a.visibility;
      const own = grants.get(a.id);
      if (own) level = maxLevel(level, own);
      for (const f of ancestors.get(a.id) ?? []) {
        const g = grants.get(f.ancestorId);
        if (g) level = maxLevel(level, g);
        if (ctx.userId && f.ownerId === ctx.userId) level = maxLevel(level, "manage");
        else if (f.visibility === "view" || f.visibility === "edit") level = maxLevel(level, f.visibility as Level);
      }
    }
    out.set(a.id, minLevel(level, cap));
  }
  return out;
}

export async function permissionOf(ctx: Context, a: AclAsset): Promise<Level> {
  return (await permissionsOf(ctx, [a])).get(a.id) ?? "none";
}
