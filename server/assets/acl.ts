// 资产权限（docs/superpowers/specs/2026-10-07-asset-model-design.md §2.3）：权限只看资产，业务代码不再自己判断可见性。
//
// 有效权限 = 以下取最大，再按角色封顶：
//   1. 工作空间所有者角色：manage；
//   2. 资产的所有者：manage；
//   3. visibility（对全体成员）：view / edit；
//   4. 本资产及所有上级目录上给这个用户的授权（目录授权对其中所有内容生效）。
// 封顶：查看者（viewer）最多 view；API Key 按其角色（editor 最多 edit），限定了 Agent 的 Key 只能看到范围内的 Agent 及其会话。
import { In } from "typeorm";
import { repo } from "../db/data-source.ts";
import { AssetGrants, Assets, type AssetRow } from "../db/entities.ts";
import type { Context } from "../store";

export const LEVELS = ["none", "view", "edit", "manage"] as const;
export type Level = (typeof LEVELS)[number];
export const rank = (l: Level) => LEVELS.indexOf(l);
export const atLeast = (have: Level, need: Level) => rank(have) >= rank(need);
const maxLevel = (a: Level, b: Level): Level => (rank(a) >= rank(b) ? a : b);
const minLevel = (a: Level, b: Level): Level => (rank(a) <= rank(b) ? a : b);

/** 配置类资产：工作空间所有者总能管理（团队的 Agent、技能、连接、模型、记忆） */
const CONFIG_LIKE = new Set(["agent", "skill", "tool", "mcp", "provider", "memory"]);

export type AclAsset = Pick<AssetRow, "id" | "kind" | "parentId" | "ownerId" | "visibility"> & { summary: string | Record<string, unknown> };

/** 一次计算里复用的数据：上级目录与当前用户的授权 */
export type AclCache = { assets: Map<string, AclAsset | null>; grants: Map<string, Level> | null };
export const newAclCache = (): AclCache => ({ assets: new Map(), grants: null });

/** 这个用户在本空间收到的全部授权（assetId → 权限） */
async function grantsFor(ctx: Context, cache: AclCache): Promise<Map<string, Level>> {
  if (cache.grants) return cache.grants;
  const rows = ctx.userId ? await repo(AssetGrants).find({ where: { userId: ctx.userId }, select: { assetId: true, permission: true } }) : [];
  cache.grants = new Map(rows.map((r) => [r.assetId, r.permission as Level]));
  return cache.grants;
}

async function parentOf(ctx: Context, id: string, cache: AclCache): Promise<AclAsset | null> {
  if (cache.assets.has(id)) return cache.assets.get(id)!;
  const row = await repo(Assets).findOne({
    where: { id, workspaceId: ctx.workspaceId },
    select: { id: true, kind: true, parentId: true, ownerId: true, visibility: true, summary: true },
  });
  cache.assets.set(id, row ?? null);
  return row ?? null;
}

/** 预先放入一批资产（列表时一次查完，避免逐个查上级目录） */
export function primeAcl(cache: AclCache, rows: AclAsset[]): void {
  for (const r of rows) cache.assets.set(r.id, r);
}

function roleCap(ctx: Context): Level {
  if (ctx.role === "viewer") return "view";
  if (ctx.apiKeyId) return ctx.role === "owner" ? "manage" : "edit";
  return "manage";
}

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

export async function permissionOf(ctx: Context, a: AclAsset, cache: AclCache = newAclCache()): Promise<Level> {
  if (outOfAgentScope(ctx, a)) return "none";
  let level: Level = "none";
  if (ctx.userId && a.ownerId === ctx.userId) level = "manage";
  // 工作空间所有者：管理所有配置类资产与对全体成员可见的内容；别人的私有内容（会话、文件……）同样看不到——隐私优先
  else if (ctx.role === "owner" && !ctx.apiKeyId && (CONFIG_LIKE.has(a.kind) || a.visibility !== "private")) level = "manage";
  else {
    if (a.visibility === "view" || a.visibility === "edit") level = a.visibility;
    const grants = await grantsFor(ctx, cache);
    // 本资产与上级目录上的授权（深度有上限，防止数据异常时成环）
    let cur: AclAsset | null = a;
    for (let depth = 0; cur && depth < 64; depth++) {
      const g = grants.get(cur.id);
      if (g) level = maxLevel(level, g);
      // 上级目录的所有者 / 可见性同样向下生效：能管理目录的人能管理里面的内容
      if (cur !== a) {
        if (ctx.userId && cur.ownerId === ctx.userId) level = maxLevel(level, "manage");
        else if (cur.visibility === "view" || cur.visibility === "edit") level = maxLevel(level, cur.visibility as Level);
      }
      cur = cur.parentId ? await parentOf(ctx, cur.parentId, cache) : null;
    }
  }
  return minLevel(level, roleCap(ctx));
}

/** 批量：列表 / bootstrap 用 */
export async function permissionsOf(ctx: Context, rows: AclAsset[], cache: AclCache = newAclCache()): Promise<Map<string, Level>> {
  primeAcl(cache, rows);
  const out = new Map<string, Level>();
  for (const r of rows) out.set(r.id, await permissionOf(ctx, r, cache));
  return out;
}

/** 某个目录（及其上级）是否在 ids 里：移动目录时防止成环 */
export async function isDescendant(ctx: Context, folderId: string, of: string): Promise<boolean> {
  const cache = newAclCache();
  let cur = await parentOf(ctx, folderId, cache);
  for (let depth = 0; cur && depth < 64; depth++) {
    if (cur.id === of) return true;
    cur = cur.parentId ? await parentOf(ctx, cur.parentId, cache) : null;
  }
  return false;
}

/** 一批资产的授权列表（分享对话框用） */
export async function grantsOfAssets(ids: string[]) {
  if (!ids.length) return [];
  return repo(AssetGrants).find({ where: { assetId: In(ids) } });
}
