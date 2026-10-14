// 应用设置（#/apps/<ref>/settings，docs/APPS.md「应用设置」）：基本信息（图标、名称、一句话介绍）、谁能用、停用与重新启用。
// 「它能做什么」（每个人自己的授权）走 PATCH /apps/:ref/install 与 POST /apps/:ref/permissions；版本走 versions / rollback；删除走 DELETE /assets/:id。
//
// 规则沿用应用资产的不变量：只有作者能改基本信息、改谁能用、停用 / 启用、删除（server/assets/repo.ts 的 assertAppAuthor、store.ts 的 guardAppUpdate）；
// 改名只改显示名，地址标识、脚本、数据、安装与固定都不变。保存在应用的发布锁里做（与发布、回滚、下线同一把锁），不和正在进行的发布互相覆盖；
// 带了 baseUpdatedAt 时，应用在别处改过（另一个窗口保存过、刚发布了新版本）就 409，不悄悄覆盖。
import { In } from "typeorm";
import { repo } from "../../db/data-source.ts";
import { AssetGrants, AssetTables, Memberships, Users } from "../../db/entities.ts";
import { audit, fail, requireEdit, resource, updateResource, type Context } from "../../store";
import { getAsset, shareAsset, sharingOf } from "../../assets/repo";
import { notify } from "../../assets/notifications";
import { iconDataOf, readAppBundle, withAppLock, type AppAssetData } from "../cloudflare-publish";
import { loadApp, parseAppRef, refOf, type AppRef } from "./installs";
import { sanitizeIconImage } from "./icon-image";
import { appIconDataUrl, isValidIconChoice, type AppIconChoice } from "../../../shared/app-icon-custom.ts";
import type { AppDetail, AppSettings, AppAccessMode, Resource } from "../../../shared/types";

export const APP_NAME_MAX = 80;
export const APP_DESCRIPTION_MAX = 200;

export type AppIconInput = AppIconChoice | { kind: "image"; data: string };
export type AppSettingsPatch = {
  baseUpdatedAt?: number;
  name?: string;
  description?: string;
  /** null：不用设置里换的图标，回到应用自带的（构建产物里 manifest.icon，没有就是首字） */
  icon?: AppIconInput | null;
  access?: { mode: AppAccessMode; userIds?: string[]; notifyMembers?: boolean };
};

const appAsset = async (ctx: Context, assetId: string) => {
  const a = (await resource(ctx, assetId, "artifact", { includeHidden: true })) as Resource<AppAssetData>;
  if (a.data.format !== "app") fail(404, "找不到这个应用");
  return a;
};

/** 显示用的一句话介绍：与应用目录同一个取法（server/engine/apps/installs.ts fromAsset） */
const descriptionOf = (d: AppAssetData) => d.manifest.description || d.description || "";

/** 名称：去掉首尾空白，不能空、不能有换行等控制字符，最多 APP_NAME_MAX 个字符 */
export function cleanAppName(raw: string): string {
  const name = String(raw ?? "").trim();
  if (!name) fail(400, "名称不能为空");
  if (/[\u0000-\u001f\u007f]/.test(name)) fail(400, "名称里不能有换行或控制字符");
  if (Array.from(name).length > APP_NAME_MAX) fail(400, "名称最多 {max} 个字符", { max: APP_NAME_MAX });
  return name;
}

/** 一句话介绍：换行并成空格，最多 APP_DESCRIPTION_MAX 个字符；可以为空 */
export function cleanAppDescription(raw: string): string {
  const d = String(raw ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  if (Array.from(d).length > APP_DESCRIPTION_MAX) fail(400, "一句话介绍最多 {max} 个字符", { max: APP_DESCRIPTION_MAX });
  return d;
}

/** 现在的「谁能用」：对全体成员可见 → 工作空间所有人；有单独授权 → 指定的人；都没有 → 仅自己 */
function modeOf(visibility: string, grants: number): AppAccessMode {
  if (visibility === "view" || visibility === "edit") return "workspace";
  return grants > 0 ? "people" : "private";
}

/** 设置页要的全部（GET /apps/:ref/settings）。detail 由路由用 appDetail 算好传进来 */
export async function appSettingsOf(ctx: Context, detail: AppDetail): Promise<AppSettings> {
  const ref = detail.ref as AppRef;
  const canManage = detail.source === "workspace" && detail.ownerId === ctx.userId && !ctx.apiKeyId && ctx.role !== "viewer";
  if (detail.source !== "workspace" || (!detail.available && detail.unavailable !== "offline")) {
    return { detail, updatedAt: 0, icon: null, canManage: false, disabled: false, access: null, dataTables: 0 };
  }
  const a = await appAsset(ctx, ref.slice(4));
  const tables = await repo(AssetTables).count({ where: { workspaceId: ctx.workspaceId, appRef: ref } });
  let access: AppSettings["access"];
  if (canManage) {
    const s = await sharingOf(ctx, a.id);
    const ids = s.grants.map((g) => g.userId);
    const users = ids.length ? await repo(Users).find({ where: { id: In(ids) }, select: { id: true, name: true, email: true } }) : [];
    const byId = new Map(users.map((u) => [u.id, u]));
    access = {
      mode: modeOf(s.visibility, s.grants.length),
      visibility: s.visibility as "private" | "view" | "edit",
      people: s.grants.map((g) => ({ userId: g.userId, name: byId.get(g.userId)?.name ?? "", email: byId.get(g.userId)?.email ?? "", permission: g.permission as "view" | "edit" | "manage" })),
      folder: s.inherited?.folder ? { name: s.inherited.folder.name, visibility: s.inherited.visibility } : null,
    };
  } else {
    // 不是作者：只说是哪一种，不列出授权给了谁
    const grants = await repo(AssetGrants).count({ where: { assetId: a.id } });
    access = { mode: modeOf(a.visibility ?? "private", grants), visibility: (a.visibility ?? "private") as "private" | "view" | "edit", people: [], folder: null };
  }
  return {
    detail,
    updatedAt: a.updatedAt,
    icon: a.data.customIcon ?? null,
    canManage,
    disabled: !!a.data.unpublishedAt,
    access,
    dataTables: tables,
  };
}

const sameIcon = (a: AppAssetData["customIcon"], b: AppAssetData["customIcon"]) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** 保存设置（PATCH /apps/:ref/settings）：只改给了的字段；什么都没变时不写、不记审计（重复提交是空操作） */
export async function updateAppSettings(ctx: Context, refRaw: string, p: AppSettingsPatch): Promise<void> {
  const ref = parseAppRef(refRaw);
  if (!ref.startsWith("res:")) fail(400, "商店应用不能修改设置");
  requireEdit(ctx);
  const app = await loadApp(ctx, ref);
  if (app.ownerId !== ctx.userId) fail(403, "只有应用作者可以修改应用设置");
  // 先校验输入，再进锁
  const name = p.name !== undefined ? cleanAppName(p.name) : undefined;
  const description = p.description !== undefined ? cleanAppDescription(p.description) : undefined;
  let icon: { customIcon?: AppAssetData["customIcon"]; iconData?: string } | null | undefined;
  if (p.icon === null) icon = null;
  else if (p.icon) {
    if (p.icon.kind === "image") icon = { customIcon: { kind: "image" }, iconData: sanitizeIconImage(p.icon.data) };
    else {
      if (!isValidIconChoice(p.icon)) fail(400, "图标或颜色不在可选范围里");
      const choice: AppIconChoice = p.icon.kind === "glyph" ? { kind: "glyph", glyph: p.icon.glyph, color: p.icon.color } : { kind: "emoji", emoji: p.icon.emoji, color: p.icon.color };
      icon = { customIcon: choice, iconData: appIconDataUrl(choice) };
    }
  }
  let grants: string[] | undefined;
  if (p.access) {
    if (p.access.mode === "people") {
      grants = [...new Set(p.access.userIds ?? [])].filter((u) => u !== app.ownerId);
      if (!grants.length) fail(400, "请至少选一位同事");
      const members = new Set((await repo(Memberships).find({ where: { workspaceId: ctx.workspaceId }, select: { userId: true } })).map((m) => m.userId));
      if (grants.some((u) => !members.has(u))) fail(400, "只能选当前工作空间的成员");
    }
  }

  await withAppLock(ctx, ref.slice(4), async () => {
    const a = await appAsset(ctx, ref.slice(4));
    const d = a.data;
    const changes: Record<string, unknown> = {};
    const next: AppAssetData = { ...d, manifest: { ...d.manifest } };
    let nextName = a.name;
    if (name !== undefined && name !== a.name) {
      changes.name = { from: a.name, to: name };
      nextName = name;
      // 与发布时一致：manifest.name 跟显示名走（会话名、「由应用「…」保存」用它）
      next.manifest.name = name.slice(0, 60);
    }
    if (description !== undefined && description !== descriptionOf(d)) {
      changes.description = true;
      next.description = description;
      next.manifest.description = description;
      next.descriptionCustom = true;
    }
    if (icon === null && d.customIcon) {
      changes.icon = "default";
      delete next.customIcon;
      const own = iconDataOf(d.manifest, await readAppBundle(ctx, a.id).catch(() => ({}) as Record<string, Uint8Array>));
      if (own) next.iconData = own;
      else delete next.iconData;
    } else if (icon && (!sameIcon(icon.customIcon, d.customIcon) || icon.iconData !== d.iconData)) {
      changes.icon = icon.customIcon!.kind;
      next.customIcon = icon.customIcon;
      next.iconData = icon.iconData;
    }
    // 谁能用：现在的状态
    let share: { visibility?: "private" | "view" | "edit"; grants?: { userId: string; permission: "view" | "edit" | "manage" }[] } | undefined;
    let widened = false;
    if (p.access) {
      const s = await sharingOf(ctx, a.id);
      const cur = modeOf(s.visibility, s.grants.length);
      if (p.access.mode === "workspace" && cur !== "workspace") {
        // 已有的单独授权（例如给了某人「可以修改」）保留
        share = { visibility: "view" };
        widened = true;
      } else if (p.access.mode === "private" && (cur !== "private" || s.grants.length)) share = { visibility: "private", grants: [] };
      else if (p.access.mode === "people") {
        const had = new Map(s.grants.map((g) => [g.userId, g.permission as "view" | "edit" | "manage"]));
        const wanted = grants!.map((userId) => ({ userId, permission: had.get(userId) ?? ("view" as const) }));
        const same = s.visibility === "private" && wanted.length === s.grants.length && wanted.every((g) => had.get(g.userId) === g.permission);
        if (!same) share = { visibility: "private", grants: wanted };
      }
      if (share) changes.access = { from: cur, to: p.access.mode, ...(share.grants ? { people: share.grants.length } : {}) };
    }
    if (!Object.keys(changes).length) return;
    if (p.baseUpdatedAt !== undefined && p.baseUpdatedAt !== a.updatedAt) fail(409, "应用设置在别处改过了（另一个窗口保存过，或刚发布了新版本），请刷新后再改");
    if (changes.name || changes.description || changes.icon) await updateResource(ctx, a.id, nextName, next);
    if (share) {
      const before = await getAsset(ctx, a.id, { need: "manage", withData: false });
      await shareAsset(ctx, a.id, share);
      // 从「不对全员开放」变成对全员开放，且勾了通知：给除自己以外的每位成员发一条（与分享对话框同一条通知）
      if (widened && p.access?.notifyMembers && before.visibility === "private") {
        const members = await repo(Memberships).find({ where: { workspaceId: ctx.workspaceId }, select: { userId: true } });
        for (const m of members)
          if (m.userId !== ctx.userId)
            await notify({ workspaceId: ctx.workspaceId, userId: m.userId, actorId: ctx.userId, kind: "share", assetId: a.id, data: { name: nextName, assetKind: "app", permission: "view", workspace: true } });
      }
    }
    await audit(ctx, "app.settings", refOf(a.id), changes);
  });
}

/** 停用 = 下线（地址打不开，数据、安装、授权都保留）；只有作者 */
export async function disableAppSettings(ctx: Context, refRaw: string): Promise<void> {
  const ref = parseAppRef(refRaw);
  if (!ref.startsWith("res:")) fail(400, "商店应用不能停用");
  requireEdit(ctx);
  const app = await loadApp(ctx, ref);
  if (app.ownerId !== ctx.userId) fail(403, "只有应用作者可以停用或重新启用");
  const a = await appAsset(ctx, ref.slice(4));
  if (a.data.unpublishedAt) return;
  const { unpublishApp } = await import("../cloudflare-publish");
  await unpublishApp(ctx, a.id);
  await audit(ctx, "app.disable", ref, {});
}

/** 重新启用：当前版本原样回到原地址（不产生新版本） */
export async function enableAppSettings(ctx: Context, refRaw: string): Promise<void> {
  const ref = parseAppRef(refRaw);
  if (!ref.startsWith("res:")) fail(400, "商店应用不能停用");
  requireEdit(ctx);
  const app = await loadApp(ctx, ref);
  if (app.ownerId !== ctx.userId) fail(403, "只有应用作者可以停用或重新启用");
  const a = await appAsset(ctx, ref.slice(4));
  if (!a.data.unpublishedAt) return;
  const { enableApp } = await import("../cloudflare-publish");
  await enableApp(ctx, a.id);
  await audit(ctx, "app.enable", ref, {});
}
