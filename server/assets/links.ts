// 链接分享（docs/superpowers/specs/2026-10-07-asset-governance-design.md §9.1）。
//   - 空间内链接（workspace）：持链接的本空间成员打开时获得「可查看」授权（写进分享设置，可撤销）。所有类型可用。
//   - 公开链接（public）：任何人无需登录、只读。只用于能独立呈现的内容（页面、文件、存下来的消息）；
//     需要工作空间所有者在设置里开启「允许公开链接」，关闭后已有公开链接立即失效。
// 令牌 32 字节随机数：库里存 SHA-256 用于查找、另存一份主密钥加密的原文给管理者再次复制。
import { randomBytes, randomUUID } from "node:crypto";
import { In, IsNull, LessThan } from "typeorm";
import { isUniqueViolation, repo } from "../db/data-source.ts";
import { AssetGrants, AssetLinks, Assets, Memberships, Workspaces, type AssetLinkRow } from "../db/entities.ts";
import { decrypt, encrypt, fail, now, sha, type Context } from "../store";
import { assertAppAuthor, getAsset } from "./repo";

export type Audience = "workspace" | "public";
export const PUBLIC_KINDS = new Set(["page", "file", "message"]);
const DAY = 86_400_000;

async function publicLinksAllowed(workspaceId: string): Promise<boolean> {
  const w = await repo(Workspaces).findOne({ where: { id: workspaceId }, select: { id: true, settings: true } });
  try {
    return JSON.parse(w?.settings || "{}")?.sharing?.publicLinks === true;
  } catch {
    return false;
  }
}

const view = (l: AssetLinkRow) => ({
  id: l.id,
  audience: l.audience as Audience,
  token: safeDecrypt(l.secret),
  createdBy: l.createdBy,
  createdAt: Number(l.createdAt),
  expiresAt: l.expiresAt == null ? null : Number(l.expiresAt),
});
const safeDecrypt = (s: string) => {
  try {
    return decrypt(s);
  } catch {
    return "";
  }
};
const active = (l: AssetLinkRow, at = now()) => !l.revokedAt && (l.expiresAt == null || Number(l.expiresAt) > at);

/** 新建链接（需要管理权限）：expiresInDays 为空表示不过期 */
export async function createLink(ctx: Context, assetId: string, o: { audience: Audience; expiresInDays?: number | null }) {
  if (ctx.apiKeyId) fail(403, "API Key 不能创建分享链接");
  const a = await getAsset(ctx, assetId, { need: "manage", withData: false });
  // 应用的分享只有作者能做（与改名、分享设置、删除同一规则）：被授予管理权限的别人也不能建链接（产品稳定性审查 M6）
  assertAppAuthor(ctx, a);
  if (o.audience === "public") {
    if (!PUBLIC_KINDS.has(a.kind)) fail(400, "只有页面、文件和存下来的消息可以公开分享");
    if (!(await publicLinksAllowed(ctx.workspaceId))) fail(403, "工作空间未开启公开链接，请联系工作空间所有者");
  }
  const days = o.expiresInDays == null ? null : Math.min(Math.max(Math.floor(o.expiresInDays), 1), 365);
  const token = randomBytes(32).toString("base64url");
  const row: AssetLinkRow = {
    id: `lnk_${randomUUID().replaceAll("-", "")}`,
    tokenHash: sha(token),
    secret: encrypt(token),
    assetId,
    workspaceId: ctx.workspaceId,
    audience: o.audience,
    createdBy: ctx.userId,
    createdAt: now(),
    expiresAt: days == null ? null : now() + days * DAY,
    revokedAt: null,
  };
  await repo(AssetLinks).insert(row);
  return view(row);
}

/** 这个资产当前有效的链接（需要管理权限） */
export async function listLinks(ctx: Context, assetId: string) {
  await getAsset(ctx, assetId, { need: "manage", withData: false });
  const rows = await repo(AssetLinks).find({ where: { assetId, workspaceId: ctx.workspaceId, revokedAt: IsNull() }, order: { createdAt: "DESC" } });
  return rows.filter((l) => active(l)).map(view);
}

export async function revokeLink(ctx: Context, assetId: string, linkId: string): Promise<void> {
  assertAppAuthor(ctx, await getAsset(ctx, assetId, { need: "manage", withData: false }));
  const r = await repo(AssetLinks).update({ id: linkId, assetId, workspaceId: ctx.workspaceId, revokedAt: IsNull() }, { revokedAt: now() });
  if (!r.affected) fail(404, "链接不存在或已撤销");
}

async function resolve(token: string): Promise<AssetLinkRow> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) fail(404, "链接无效或已失效");
  const l = await repo(AssetLinks).findOneBy({ tokenHash: sha(token) });
  if (!l || !active(l)) fail(404, "链接无效或已失效");
  // 链接跟着创建者走：创建者已离开空间、或对这个资产不再有管理权限（被降级、授权被收回、资产转走了）时失效，
  // 并顺手撤销，之后不再查
  // 应用的链接只有作者建的作数（M6 收紧前别人建的，打开时失效）
  const creator = await repo(Memberships).findOneBy({ workspaceId: l!.workspaceId, userId: l!.createdBy });
  const still =
    !!creator &&
    (await getAsset({ workspaceId: l!.workspaceId, userId: l!.createdBy, role: creator.role as Context["role"] }, l!.assetId, { need: "manage", withData: false }).then(
      (a) => a.kind !== "app" || a.ownerId === l!.createdBy,
      () => false,
    ));
  if (!still) {
    await repo(AssetLinks).update({ id: l!.id, revokedAt: IsNull() }, { revokedAt: now() });
    fail(404, "链接无效或已失效");
  }
  return l!;
}

/**
 * 空间内链接：登录的本空间成员打开时，若还看不到这个资产，就获得「可查看」授权（由创建链接的人授予）。
 * 不是成员（或链接属于别的空间）一律 404，不暴露存在性。
 */
export async function openWorkspaceLink(userId: string, token: string): Promise<{ workspaceId: string; assetId: string; kind: string }> {
  const l = await resolve(token);
  if (l.audience !== "workspace") fail(404, "链接无效或已失效");
  const member = await repo(Memberships).findOneBy({ workspaceId: l.workspaceId, userId });
  if (!member) fail(404, "链接无效或已失效");
  const a = await repo(Assets).findOne({ where: { id: l.assetId, workspaceId: l.workspaceId, deletedAt: IsNull() }, select: { id: true, kind: true, ownerId: true, visibility: true, summary: true, name: true } });
  if (!a) fail(404, "链接无效或已失效");
  const ctx: Context = { workspaceId: l.workspaceId, userId, role: member!.role as Context["role"] };
  const seen = await getAsset(ctx, a!.id, { withData: false }).then(
    () => true,
    () => false,
  );
  if (!seen) {
    await repo(AssetGrants)
      .insert({ assetId: a!.id, userId, permission: "view", grantedBy: l.createdBy, createdAt: now() })
      .catch((e) => {
        // 并发打开同一链接：授权已存在，算成功；其他数据库错误照常报出
        if (!isUniqueViolation(e)) throw e;
      });
  }
  return { workspaceId: l.workspaceId, assetId: a!.id, kind: a!.kind };
}

/** 公开链接：任何人只读。工作空间关闭公开链接、资产进了回收站、类型不允许时一律失效 */
export async function openPublicLink(token: string) {
  const l = await resolve(token);
  if (l.audience !== "public" || !(await publicLinksAllowed(l.workspaceId))) fail(404, "链接无效或已失效");
  const system: Context = { workspaceId: l.workspaceId, userId: "", role: "owner", system: true };
  const a = await getAsset(system, l.assetId).catch(() => null);
  if (!a || !PUBLIC_KINDS.has(a.kind)) fail(404, "链接无效或已失效");
  return { link: l, asset: a! };
}

/**
 * 最高暴露程度（资产库列表、资产页头、分享对话框显示用）：
 * public = 有有效的公开链接（且工作空间允许公开链接）> members = 全体成员可见（可见性不是私有）
 * > link = 有有效的空间内链接（拿到链接的成员可以打开）> private。
 * 一页资产一次 IN 查询；链接创建者是否仍有管理权限不在这里复查（打开时 resolve() 会复查并撤销）。
 */
export type Exposure = "public" | "members" | "link" | "folder" | "private";
export async function exposureOf(workspaceId: string, assets: { id: string; visibility: string; parentId?: string | null }[]): Promise<Map<string, Exposure>> {
  const out = new Map<string, Exposure>();
  if (!assets.length) return out;
  const at = now();
  const ids = [...new Set(assets.map((a) => a.id))];
  const rows: AssetLinkRow[] = [];
  for (let i = 0; i < ids.length; i += 500) {
    rows.push(
      ...(await repo(AssetLinks).find({
        where: { workspaceId, assetId: In(ids.slice(i, i + 500)), revokedAt: IsNull() },
        select: { id: true, assetId: true, audience: true, expiresAt: true, revokedAt: true },
      })),
    );
  }
  const live = rows.filter((l) => active(l, at));
  const publicOk = live.some((l) => l.audience === "public") && (await publicLinksAllowed(workspaceId));
  const has = (id: string, audience: Audience) => live.some((l) => l.assetId === id && l.audience === audience);
  for (const a of assets) {
    // 在目录里、自己私有：跟随目录（谁能看由目录决定）
    out.set(a.id, publicOk && has(a.id, "public") ? "public" : a.visibility !== "private" ? "members" : has(a.id, "workspace") ? "link" : a.parentId ? "folder" : "private");
  }
  return out;
}

/** 保留期：撤销或过期超过 30 天的链接删除 */
export async function pruneLinks(at = now()): Promise<number> {
  const a = (await repo(AssetLinks).delete({ revokedAt: LessThan(at - 30 * DAY) })).affected ?? 0;
  const b = (await repo(AssetLinks).delete({ expiresAt: LessThan(at - 30 * DAY) })).affected ?? 0;
  return Number(a) + Number(b);
}
