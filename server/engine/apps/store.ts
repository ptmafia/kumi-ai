// 应用商店（spec 2026-10-06 §7）：平台管理员把应用上架成快照，任何空间的成员都能安装。
//
// 平台管理员：.env 的 PLATFORM_ADMIN_USER_IDS（逗号分隔的用户 ID）。
// 上架 = 快照：从源应用当前版本的构建产物（bundleSha）重新发布成独立脚本 s-<短 id>，快照 zip 另存在
// DATA_DIR/artifacts/__store__/<sha>（下架会把脚本换成墓碑，重新上架要从快照恢复）。创建者之后再发布不影响商店，
// 直到管理员「更新上架版本」。源应用被删除后商店版本照常可用。
import { zipSync } from "fflate";
import { isUniqueViolation, repo } from "../../db/data-source.ts";
import { AppInstalls, StoreListings, Users, type StoreListingRow } from "../../db/entities.ts";
import { audit, fail, id, now, sha, type Context } from "../../store";
import { readStoredBytes, storeAssetBytes } from "../assets";
import { everyoneVisibility } from "../../assets/repo";
import { platformPublishConfig } from "../cloudflare-platform";
import { publishedUrl, publishStaticSite, readAppBundle, unpublishScript, type AppAssetData } from "../cloudflare-publish";
import { unzipSync } from "fflate";
import type { AppManifest } from "./manifest";
import { checkTablesForPublish } from "../tables/store";
import type { Resource } from "../../../shared/types";
import { msg } from "../../../shared/i18n/index.ts";

export type StoreListing = Omit<StoreListingRow, "manifest" | "iconData" | "status"> & {
  manifest: AppManifest;
  iconData?: string;
  status: "listed" | "delisted" | "pending";
};

/** 快照 zip 的存放处：平台级，不属于任何工作空间 */
const STORE_CTX: Context = { workspaceId: "__store__", userId: "system", role: "owner" };

const unpack = (r: StoreListingRow): StoreListing => ({
  ...r,
  manifest: JSON.parse(r.manifest) as AppManifest,
  ...(r.iconData ? { iconData: r.iconData } : { iconData: undefined }),
  status: r.status === "listed" ? "listed" : r.status === "pending" ? "pending" : "delisted",
});

/**
 * 平台管理员按用户 ID 指定（PLATFORM_ADMIN_USER_IDS，逗号分隔；用户 ID 在「个人菜单 → 账号设置」里能看到）。
 * 不按邮箱：Kumi 不验证邮箱，空间所有者能用任意邮箱建成员、开放注册时任何人能注册任意邮箱（审查 I1）。
 */
const adminIds = () =>
  new Set(
    String(process.env.PLATFORM_ADMIN_USER_IDS ?? "")
      .split(",")
      .map((e) => e.trim())
      .filter(Boolean),
  );

export async function isPlatformAdmin(userId: string): Promise<boolean> {
  return adminIds().has(userId);
}

export async function requirePlatformAdmin(ctx: Context): Promise<void> {
  if (ctx.apiKeyId || !(await isPlatformAdmin(ctx.userId))) fail(403, "只有平台管理员可以管理应用商店");
}

function publishCfg() {
  const cfg = platformPublishConfig();
  if (!cfg) fail(400, "还没有开通应用发布，商店暂不可用，请联系平台管理员");
  return cfg!;
}

/** 放弃一个上架项：删掉它，以及这期间可能产生的安装记录（上架失败回滚用） */
async function abandonListing(listingId: string): Promise<void> {
  await repo(StoreListings).delete({ id: listingId });
  await repo(AppInstalls).delete({ appRef: `store:${listingId}` });
}
export const _abandonListingForTests = abandonListing;

export async function getListing(listingId: string): Promise<StoreListing> {
  const r = await repo(StoreListings).findOneBy({ id: listingId });
  if (!r) fail(404, "商店里没有这个应用");
  return unpack(r!);
}

export async function listStore(o: { includeDelisted?: boolean }): Promise<StoreListing[]> {
  const rows = await repo(StoreListings).find({ ...(o.includeDelisted ? {} : { where: { status: "listed" } }), order: { listedAt: "DESC" } });
  return rows.map(unpack);
}

/** 读源应用当前版本：用作者在源空间里的身份（管理员可能在别的空间）。 */
async function sourceSnapshot(sourceWorkspaceId: string, ownerId: string, appId: string) {
  const owner: Context = { workspaceId: sourceWorkspaceId, userId: ownerId, role: "owner" };
  const { resource } = await import("../../store");
  let app: Resource<AppAssetData>;
  try {
    app = (await resource(owner, appId, "artifact", { includeHidden: true })) as Resource<AppAssetData>;
  } catch {
    fail(404, "源应用已删除，不能再更新上架版本");
  }
  if (app!.data.format !== "app") fail(400, "这不是应用");
  const files = await readAppBundle(owner, app!.id);
  return { app: app!, files };
}

async function saveSnapshot(files: Record<string, Uint8Array>): Promise<string> {
  return storeAssetBytes(STORE_CTX, zipSync(Object.fromEntries(Object.entries(files).map(([p, b]) => [p.replace(/^\//, ""), b])), { level: 6 }));
}
async function loadSnapshot(bundleSha: string): Promise<Record<string, Uint8Array>> {
  const zip = await readStoredBytes(STORE_CTX, bundleSha, msg("商店快照丢失"));
  return Object.fromEntries(Object.entries(unzipSync(zip)).filter(([p]) => !p.endsWith("/")).map(([p, b]) => [`/${p}`, b]));
}

/** 上架：管理员能看到的应用（自己的或空间里分享的）。同一个应用只能有一个上架项。 */
export async function createListing(ctx: Context, ref: `res:${string}`): Promise<StoreListing> {
  await requirePlatformAdmin(ctx);
  const cfg = publishCfg();
  const { loadApp } = await import("./installs");
  const app = await loadApp(ctx, ref);
  if (!app.available || app.source !== "workspace") {
    if (app.unavailableReason) fail(400, app.unavailableReason);
    fail(400, "只能上架工作空间里的应用");
  }
  if (await repo(StoreListings).findOneBy({ sourceAppId: app.assetId! })) fail(409, "这个应用已经上架过了；要换成新版本请用「更新上架版本」");
  const { files } = await sourceSnapshot(ctx.workspaceId, app.ownerId, app.assetId!);
  const listingId = id("listing");
  const scriptName = `s-${sha(listingId).slice(0, 12)}`;
  const owner = await repo(Users).findOne({ where: { id: app.ownerId }, select: { id: true, name: true } });
  const t = now();
  const row: StoreListingRow = {
    id: listingId,
    sourceAppId: app.assetId!,
    sourceWorkspaceId: ctx.workspaceId,
    sourceVersion: app.version,
    name: app.name,
    description: app.description,
    manifest: JSON.stringify(app.manifest),
    iconData: app.iconData ?? null,
    bundleSha: await saveSnapshot(files),
    scriptName,
    url: publishedUrl(cfg, scriptName),
    ownerId: app.ownerId,
    ownerName: owner?.name ?? "",
    // 先以「待上架」占位：发布完成前对外不可见
    status: "pending",
    listedBy: ctx.userId,
    listedAt: t,
    updatedAt: t,
  };
  // 先占位再发布：sourceAppId 唯一，并发上架只有一个能插进去；发布失败就删掉占位，不留下指向不存在脚本的上架项
  try {
    await repo(StoreListings).insert(row);
  } catch (e) {
    if (isUniqueViolation(e)) fail(409, "这个应用已经上架过了；要换成新版本请用「更新上架版本」");
    throw e;
  }
  try {
    await publishStaticSite(cfg, scriptName, files, { spa: true });
  } catch (e) {
    await abandonListing(listingId);
    throw e;
  }
  await repo(StoreListings).update({ id: listingId }, { status: "listed", updatedAt: now() });
  row.status = "listed";
  await audit(ctx, "store.list", listingId, { sourceAppId: app.assetId, version: app.version });
  return unpack(row);
}

/** 更新上架版本：重新快照源应用的当前版本。 */
export async function updateListing(ctx: Context, listingId: string): Promise<StoreListing> {
  await requirePlatformAdmin(ctx);
  const cfg = publishCfg();
  const l = await getListing(listingId);
  const { app, files } = await sourceSnapshot(l.sourceWorkspaceId, l.ownerId, l.sourceAppId);
  // 作者下线或取消分享后不再把它的最新版本推上商店（审查 M5）
  if (app.data.unpublishedAt) fail(400, "源应用已下线，不能更新上架版本");
  // 跟随目录的应用：目录链对全体成员可见才算分享到空间
  const shared = app.data.visibility === "workspace" || (app.data.visibility === "folder" && (await everyoneVisibility({ workspaceId: l.sourceWorkspaceId, userId: l.ownerId, role: "owner" }, { visibility: "private", parentId: app.parentId ?? null })) !== "private");
  if (!shared) fail(400, "源应用已不再分享，不能更新上架版本");
  // 装了商店应用的空间里已有的数据表：会让数据不合法的结构变更不更新（spec 2026-10-09-app-tables §5）
  if (app.data.manifest.tables?.length) await checkTablesForPublish(l.id.startsWith("store:") ? l.id : `store:${l.id}`, app.data.manifest.tables);
  if (l.status === "listed") await publishStaticSite(cfg, l.scriptName, files, { spa: true });
  await repo(StoreListings).update(
    { id: l.id },
    {
      sourceVersion: app.data.version,
      name: app.name || app.data.manifest.name,
      description: app.data.manifest.description || app.data.description,
      manifest: JSON.stringify(app.data.manifest),
      iconData: app.data.iconData ?? null,
      bundleSha: await saveSnapshot(files),
      updatedAt: now(),
    },
  );
  await audit(ctx, "store.update", l.id, { version: app.data.version });
  return getListing(l.id);
}

export async function delistListing(ctx: Context, listingId: string): Promise<StoreListing> {
  await requirePlatformAdmin(ctx);
  const l = await getListing(listingId);
  await unpublishScript(publishCfg(), l.scriptName);
  await repo(StoreListings).update({ id: l.id }, { status: "delisted", updatedAt: now() });
  await audit(ctx, "store.delist", l.id, {});
  return getListing(l.id);
}

export async function relistListing(ctx: Context, listingId: string): Promise<StoreListing> {
  await requirePlatformAdmin(ctx);
  const l = await getListing(listingId);
  await publishStaticSite(publishCfg(), l.scriptName, await loadSnapshot(l.bundleSha), { spa: true });
  await repo(StoreListings).update({ id: l.id }, { status: "listed", updatedAt: now() });
  await audit(ctx, "store.relist", l.id, {});
  return getListing(l.id);
}
