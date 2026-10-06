# 应用即扩展 · 阶段 2（应用商店）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 平台管理员把应用上架到平台级商店（快照），任何空间的成员都能从「探索应用 → 商店」安装到自己的空间，数据与能力只作用于安装方空间。

**Architecture:** 每次发布把构建产物打成 zip 存进资产文件库（`bundleSha`）。上架 = 从源应用当前版本的 bundle 重新发布成独立脚本 `s-<上架短 id>`，记在新表 `store_listings`。`appRef` 增加 `store:<上架 id>`；`LoadedApp` 从「绑定空间资产」泛化为「来源 = 空间资产 | 商店上架」，安装、能力调用、目录、菜单全部复用。平台管理员由 `PLATFORM_ADMIN_EMAILS` 指定。

**Spec:** `docs/superpowers/specs/2026-10-06-apps-as-extensions-design.md` §7

## Global Constraints

- 阶段 1 的全部约束仍然有效（精确路径提交、不写凭据、不做兼容、全量测试与构建通过）。
- 商店只由平台管理员上架；上架即快照，创建者之后的更新不影响商店版本，直到管理员「更新上架版本」。
- 下架 = 商店脚本改墓碑；安装者打开时显示「已下架」，安装与数据保留。
- 商店应用的数据、资产、Agent 能力只作用于安装方空间；作者看不到安装方数据。
- 商店应用不出现在安装方的资产库。

## Review Focus

1. 非管理员调用上架 / 下架 / 更新接口 → 403（Task 2/4 测试）。
2. 空间 B 安装商店应用后，`data.shared` 与空间 A 的安装互不可见（Task 3 测试）。
3. 创建者更新源应用后，商店里跑的仍是上架时的版本（Task 2 测试：商店脚本内容不变）。
4. 下架后安装者调用被拒「已下架」，重新上架恢复（Task 3 测试）。
5. 源应用被删除后，已上架的商店版本照常可用（Task 2 测试）。

---

### Task 1: 发布时保存构建产物（bundleSha）
- Files: `server/studio/cloudflare-publish.ts`（`publishFilesAsApp` 把 files 打 zip → `storeAssetBytes` → `data.bundleSha`）、`server/store.ts`（schema 加 `bundleSha`）、`shared/types.ts`；Test：`tests/studio-cloudflare-publish.test.ts`。
- Produces: `readAppBundle(ctx, assetId): Promise<Record<string, Uint8Array>>`。
- 测试：发布后 `readAppBundle` 还原出同样的文件集合。

### Task 2: 平台管理员与 store_listings
- Files: `server/db/migrations/1758000010000-StoreListings.ts`、`server/db/entities.ts`、`server/db/data-source.ts`、`tests/helpers/db.ts`、`tests/db-entities.test.ts`；`server/studio/apps/store.ts`；Test：`tests/apps-store.test.ts`。
- Produces: `isPlatformAdmin(userId): Promise<boolean>`、`requirePlatformAdmin(ctx)`；`StoreListing` 类型；`listStore({ includeDelisted })`、`createListing(ctx, ref: res:)`、`updateListing(ctx, id)`（重新快照源应用当前版本）、`delistListing(ctx, id)`、`relistListing(ctx, id)`、`getListing(id)`。
- 表 `store_listings`：`id, sourceAppId, sourceWorkspaceId, sourceVersion, name, description, manifest, iconData, scriptName, url, ownerId, ownerName, status(listed|delisted), listedBy, listedAt, updatedAt`。
- 测试：非管理员 403；上架生成 `s-` 脚本，内容等于源 bundle；源应用再发布后商店脚本不变，`updateListing` 后变；下架墓碑 410，重新上架恢复；删除源应用后上架仍在。

### Task 3: appRef 支持 store:，安装与能力复用
- Files: `server/studio/apps/installs.ts`（`AppRef = res:… | store:…`；`LoadedApp` 泛化：`source`、`assetId?`、`listingId?`、`ownerName`；`loadApp` 分支；`catalog` 合并商店条目（`source:"store"`）；`pinnedApps`、`install` 等不变）、`server/studio/apps/capabilities.ts`（不依赖 asset）、`server/studio/apps/routes.ts`、`shared/types.ts`；Test：`tests/apps-store.test.ts` 续。
- 测试：两个空间各装同一商店应用，`data.shared` 互相隔离、`agents.chat` 用各自绑定的 Agent；下架后调用 403「已下架」；`catalog` 里商店条目对所有空间可见、`installs` 跨空间计数。

### Task 4: HTTP 路由与 bootstrap
- `GET /store/listings`（管理员看全部，普通用户只看 listed）、`POST /store/listings {ref}`、`POST /store/listings/:id/update|delist|relist`；bootstrap 加 `isPlatformAdmin`；Test：`tests/integration.test.ts`。

### Task 5: 前端
- 探索页「推荐」分两块：商店 / 本空间分享；卡片显示来源；管理员在应用栏 ⋯ 与「我的」卡片上有「上架到商店」；新页面「商店管理」`#/store`（侧边栏只对管理员显示）：列出上架项、更新上架版本、下架 / 重新上架；Test：`tests/apps-ui.test.ts`、`tests/routes.test.ts`。

### Task 6: 真实环境验收、文档、合并
- 两个空间：A 的作者发布 → 管理员上架 → B 的成员从商店安装、调用、数据隔离；下架后不可用；清理。`docs/APPS.md` 补商店一节。
