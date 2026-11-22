// 所有权转移与成员离职交接（docs/superpowers/specs/2026-10-07-asset-governance-design.md §4–§6）。
import { In, IsNull, Not } from "typeorm";
import { repo } from "../db/data-source.ts";
import { ApiKeys, AssetApps, AssetGrants, AssetLinks, Assets, Memberships, Sessions, Users, type AssetRow } from "../db/entities.ts";
import { log } from "../log";
import { fail, now, transaction, type Context } from "../store";
import { permissionOf } from "./acl";
import { dropMemberGrants, purgeAsset, rowOf } from "./repo";
import { moveSubtree, subtree } from "./paths";
import { notify } from "./notifications";

const CHUNK = 500;

/** 接收人：本空间成员、不是查看者 */
async function assertSuccessor(workspaceId: string, userId: string): Promise<void> {
  const m = await repo(Memberships).findOneBy({ workspaceId, userId });
  if (!m) fail(400, "接收人不是当前工作空间的成员");
  if (m!.role === "viewer") fail(400, "不能转给查看者：查看者无法管理资产");
  if (m!.role === "member") fail(400, "不能转给成员：成员不能修改配置类资产");
}

/** 应用按「作者 + 规范化的名字」认同一个应用（发布时据此更新已有应用）：接收人已有同名应用就冲突 */
async function appConflicts(workspaceId: string, apps: AssetRow[], toUserId: string): Promise<string[]> {
  if (!apps.length) return [];
  const mine = await repo(AssetApps).find({ where: { id: In(apps.map((a) => a.locatorId!).filter(Boolean)) }, select: { id: true, nameKey: true } });
  const keys = new Map(mine.map((d) => [d.id, d.nameKey]));
  const theirs = await repo(Assets)
    .createQueryBuilder("a")
    .innerJoin("asset_apps", "d", "d.id = a.locatorId")
    .select(["d.nameKey AS \"nameKey\""])
    .where("a.workspaceId = :ws AND a.kind = 'app' AND a.ownerId = :to", { ws: workspaceId, to: toUserId })
    .getRawMany<{ nameKey: string }>();
  const taken = new Set(theirs.map((r) => r.nameKey));
  return apps.filter((a) => a.locatorId && taken.has(keys.get(a.locatorId) ?? "")).map((a) => a.name);
}

/** 改所有者：接收人不再需要单独的授权；keepAccess 时原所有者保留「可编辑」 */
async function reassign(workspaceId: string, ids: string[], from: string, to: string, by: string, keepAccess: boolean): Promise<void> {
  const t = now();
  for (let i = 0; i < ids.length; i += CHUNK) {
    const c = ids.slice(i, i + CHUNK);
    await repo(Assets).update({ id: In(c), workspaceId }, { ownerId: to, updatedBy: by, updatedAt: t });
    await repo(AssetGrants).delete({ assetId: In(c), userId: to });
    if (keepAccess) {
      await repo(AssetGrants).delete({ assetId: In(c), userId: from });
      await repo(AssetGrants).insert(c.map((assetId) => ({ assetId, userId: from, permission: "edit", grantedBy: by, createdAt: t })));
    }
  }
}

/**
 * 转移一个资产的所有权（目录可连同里面原所有者的内容一起转）。
 * 谁能转：所有者本人；工作空间所有者角色（管理操作——可以转任何资产，但不因此获得查看权）。API Key 不能转。
 */
export async function transferAsset(ctx: Context, id: string, o: { toUserId: string; keepAccess?: boolean; includeContents?: boolean }): Promise<{ transferred: number }> {
  if (ctx.apiKeyId) fail(403, "API Key 不能转移所有权");
  const row = await rowOf(ctx, id, true);
  if (!row) fail(404, "找不到资产，或资产不属于当前工作空间");
  // A/B 测试的可见范围跟随它的落地页（server/assets/acl.ts）：所有者不决定谁能看、谁能改，转移没有意义，请转移落地页
  if (row!.kind === "ab_test") {
    if ((await permissionOf(ctx, row!)) === "none") fail(404, "找不到资产，或资产不属于当前工作空间");
    fail(400, "A/B 测试的可见范围跟随它的落地页：要交给别人，请转移落地页", undefined, { code: "abtest_visibility_follows_page" });
  }
  const isOwner = row!.ownerId === ctx.userId;
  if (!isOwner && ctx.role !== "owner") {
    // 看不到的不暴露存在性
    if ((await permissionOf(ctx, row!)) === "none") fail(404, "找不到资产，或资产不属于当前工作空间");
    fail(403, "只有资产所有者或工作空间所有者可以转移所有权");
  }
  if (o.toUserId === row!.ownerId) fail(400, "接收人已经是所有者");
  // 工作空间所有者替别人转移是管理操作，不能借此把别人的内容转给自己（转了就能看到——违背隐私优先）
  if (!isOwner && o.toUserId === ctx.userId) fail(403, "不能把别人的资产转给自己");
  // 成员的私有内容（工作空间所有者看不到的）不能由所有者转给别人：转了第三人就能看到，等于借转移绕过隐私（产品稳定性审查 I6）。
  // 只能作者本人转；成员离开工作空间时在「移出成员」的交接里转（removeMember）
  if (!isOwner && (await permissionOf(ctx, row!)) === "none") fail(403, "成员的私有内容只能由作者本人转移；成员离开工作空间时，在「移出成员」里交接", undefined, { code: "private_transfer_author_only" });
  // 个人 Agent 记忆按用户隔离，不能转给别人
  if (row!.kind === "memory" && (await personalMemoryIds(ctx.workspaceId, row!.ownerId)).includes(row!.id)) fail(400, "个人的 Agent 记忆不能转移");
  await assertSuccessor(ctx.workspaceId, o.toUserId);
  const from = row!.ownerId;
  let targets: AssetRow[] = [row!];
  if (o.includeContents && row!.kind === "folder") {
    const ids = (await subtree(row!.id)).filter((n) => n.depth > 0).map((n) => n.assetId);
    for (let i = 0; i < ids.length; i += CHUNK) targets.push(...(await repo(Assets).find({ where: { id: In(ids.slice(i, i + CHUNK)), workspaceId: ctx.workspaceId, ownerId: from } })));
  }
  targets = targets.filter((a) => a.ownerId === from);
  // 所有者替别人转目录：目录里所有者看不到的私有内容不跟着转（同上）
  if (!isOwner) {
    const seen: AssetRow[] = [];
    for (const a of targets) if (a.id === row!.id || (await permissionOf(ctx, a)) !== "none") seen.push(a);
    targets = seen;
  }
  const conflicts = await appConflicts(ctx.workspaceId, targets.filter((a) => a.kind === "app"), o.toUserId);
  if (conflicts.length) fail(409, "接收人已有同名应用：{names}。请先改名再转移", { names: conflicts.join("、") });
  // 原所有者已经不是成员时（离职交接后的补转）不保留访问
  const fromIsMember = await repo(Memberships).existsBy({ workspaceId: ctx.workspaceId, userId: from });
  await transaction(() => reassign(ctx.workspaceId, targets.map((a) => a.id), from, o.toUserId, ctx.userId, o.keepAccess !== false && fromIsMember));
  await notify({ workspaceId: ctx.workspaceId, userId: o.toUserId, actorId: ctx.userId, kind: "transfer", assetId: row!.id, data: { name: row!.name, assetKind: row!.kind, count: targets.length } });
  return { transferred: targets.length };
}

/** 这个成员在本空间的个人 Agent 记忆（scope = agent） */
async function personalMemoryIds(workspaceId: string, userId: string): Promise<string[]> {
  const rows = await repo(Assets).find({ where: { workspaceId, ownerId: userId, kind: "memory" }, select: { id: true, summary: true } });
  return rows
    .filter((m) => {
      try {
        return JSON.parse(m.summary || "{}").scope === "agent";
      } catch {
        return false;
      }
    })
    .map((m) => m.id);
}

/** 移出成员前的交接情况：他名下的资产（按类型，含回收站）、他创建的有效 API Key、他的资产里正在运行的会话 */
export async function handoverSummary(ctx: Context, userId: string) {
  const byKind = await repo(Assets)
    .createQueryBuilder("a")
    .select(["a.kind AS \"kind\"", "COUNT(*) AS \"n\""])
    .where("a.workspaceId = :ws AND a.ownerId = :u", { ws: ctx.workspaceId, u: userId })
    .groupBy("a.kind")
    .getRawMany<{ kind: string; n: string | number }>();
  const apiKeys = await repo(ApiKeys).countBy({ workspaceId: ctx.workspaceId, userId, revokedAt: IsNull() });
  const running = await repo(Sessions)
    .createQueryBuilder("s")
    .innerJoin("assets", "a", "a.id = s.id")
    .where("s.workspaceId = :ws AND a.ownerId = :u AND s.activeRun IS NOT NULL", { ws: ctx.workspaceId, u: userId })
    .getCount();
  // 个人 Agent 记忆随人删除、不交接：按类型的统计只列要交接的，单独给出个人记忆数
  const personalMemories = (await personalMemoryIds(ctx.workspaceId, userId)).length;
  const assets: Record<string, number> = Object.fromEntries(byKind.map((r) => [r.kind, Number(r.n)]));
  if (assets.memory) assets.memory -= personalMemories;
  if (!assets.memory) delete assets.memory;
  // 会话不交接：归档、只留给离开的人（K-26），单独给出数量
  const conversations = assets.conversation ?? 0;
  delete assets.conversation;
  const transferable = Object.values(assets).reduce((a, b) => a + b, 0);
  return { assets, total: transferable + personalMemories + conversations, personalMemories, conversations, transferable, apiKeys, running };
}

/**
 * 移出成员：名下有资产时必须指定接收人。一个事务里：先删成员关系（从此他发起的请求鉴权失败，不再新建资产），
 * 再在事务内重新读他名下的资产并全部转给接收人（不给离开的人保留访问）、撤销授权、吊销 API Key、撤销他建的分享链接。
 * 应用重名冲突、缺接收人时整体回滚，什么都不改。提交之后：删除他的个人 Agent 记忆、停止他名下正在运行的会话。
 */
export async function removeMember(ctx: Context, userId: string, transferTo: string | null): Promise<{ transferred: number; revokedKeys: number; archivedConversations: number }> {
  if (userId === ctx.userId) fail(400, "不能移除自己");
  const m = await repo(Memberships).findOneBy({ workspaceId: ctx.workspaceId, userId });
  if (!m) fail(404, "这个用户不是当前工作空间的成员");
  if (m!.role === "owner") fail(400, "不能移除工作空间所有者");
  if (transferTo) {
    if (transferTo === userId) fail(400, "接收人不能是被移出的成员");
    await assertSuccessor(ctx.workspaceId, transferTo);
  }
  // 他名下正在运行的会话：提交后停止（运行用的是他的身份）
  const running = (
    await repo(Sessions)
      .createQueryBuilder("s")
      .innerJoin("assets", "a", "a.id = s.id")
      .select(["s.activeRun AS \"runId\""])
      .where("s.workspaceId = :ws AND a.ownerId = :u AND s.activeRun IS NOT NULL", { ws: ctx.workspaceId, u: userId })
      .getRawMany<{ runId: string }>()
  )
    .map((r) => r.runId)
    .filter((id) => id && !id.startsWith("deleting:"));
  let transferred = 0;
  let revokedKeys = 0;
  let archivedConversations = 0;
  let personal: string[] = [];
  await transaction(async () => {
    await repo(Memberships).delete({ workspaceId: ctx.workspaceId, userId, role: Not("owner") });
    // 他在各 Agent 上的个人记忆不交接（按用户隔离的私人内容），提交后删除
    personal = await personalMemoryIds(ctx.workspaceId, userId);
    const personalIds = new Set(personal);
    const mine = (await repo(Assets).find({ where: { workspaceId: ctx.workspaceId, ownerId: userId } })).filter((a) => !personalIds.has(a.id));
    // 会话是私人对话，不交给接收人（K-26 方案 A）：归档、改为私有、移出目录、撤销授权与链接——只留在离开的人名下，谁都看不到
    const conversations = mine.filter((a) => a.kind === "conversation");
    const owned = mine.filter((a) => a.kind !== "conversation");
    if (conversations.length) {
      const ids = conversations.map((a) => a.id);
      for (const a of conversations) if (a.parentId) await moveSubtree(ctx.workspaceId, a.id, null);
      for (let i = 0; i < ids.length; i += CHUNK) {
        const c = ids.slice(i, i + CHUNK);
        await repo(Assets).update({ id: In(c), workspaceId: ctx.workspaceId }, { visibility: "private", parentId: null });
        await repo(AssetGrants).delete({ assetId: In(c) });
        await repo(AssetLinks).update({ assetId: In(c), revokedAt: IsNull() }, { revokedAt: now() });
        await repo(Sessions).update({ id: In(c), workspaceId: ctx.workspaceId }, { archived: true });
      }
      archivedConversations = conversations.length;
    }
    if (owned.length && !transferTo) fail(409, "这个成员名下还有 {n} 个资产，请先指定接收人", { n: owned.length });
    if (owned.length && transferTo) {
      const conflicts = await appConflicts(ctx.workspaceId, owned.filter((a) => a.kind === "app"), transferTo);
      if (conflicts.length) fail(409, "接收人已有同名应用：{names}。请先改名再移出成员", { names: conflicts.join("、") });
      await reassign(ctx.workspaceId, owned.map((a) => a.id), userId, transferTo, ctx.userId, false);
    }
    transferred = owned.length;
    await dropMemberGrants(ctx.workspaceId, userId);
    revokedKeys = Number((await repo(ApiKeys).update({ workspaceId: ctx.workspaceId, userId, revokedAt: IsNull() }, { revokedAt: now() })).affected ?? 0);
    await repo(AssetLinks).update({ workspaceId: ctx.workspaceId, createdBy: userId, revokedAt: IsNull() }, { revokedAt: now() });
  });
  for (const mid of personal) await purgeAsset({ ...ctx, system: true }, mid).catch((e) => log.warn("移出成员后删除个人记忆失败", { asset: mid, err: e }));
  if (running.length) {
    const { cancelKumiRun } = await import("../engine/wiring");
    for (const runId of running) await cancelKumiRun({ ...ctx, system: true }, runId).catch((e: unknown) => log.warn("移出成员后停止运行失败", { runId, err: e }));
  }
  if (transferred && transferTo) {
    const name = (await repo(Users).findOne({ where: { id: userId }, select: { name: true } }))?.name ?? "";
    await notify({ workspaceId: ctx.workspaceId, userId: transferTo, actorId: ctx.userId, kind: "handover", assetId: null, data: { name, count: transferred } });
  }
  return { transferred, revokedKeys, archivedConversations };
}
