/**
 * 资产库「图片」视图的服务端（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §3、§10-2；界面 src/features/images）。
 * 图片仍是 file 资产：列表走资产库同一套权限 SQL（server/assets/query.ts 的 image 筛选），引用来自 module_media（Task 2）。
 *
 * - listImages：一页图片 + 每张被谁用着（看得到的资产；看不到的只给个数）；第一页带各来源的数量。
 * - imageGroups：按引用分组（每份用着图片的资产一组 + 未使用），只回每组的数量与前几张预览；点开一组 = listImages(usedBy)。
 * - imageDetail：一张图 + 每处引用的状态（草稿里还有没有、发布过没有、你能不能改）。
 * - updateImage：改替代文字、标签（编辑权限；不出新版本）。
 * - replaceImage：整体替换——把每份「草稿里用着、你能改」的资产里这张图（任一版本的地址）换成另一张，每份资产一笔修订（module_revisions，可撤回）；
 *   已发布的版本不变，要重新发布才生效。dryRun 只回影响清单。undoReplace 按修订号撤回（之后又改过的不撤）。
 * - 进回收站（onTrash("file")）：草稿里还用着的图挡住（409 image_in_use，列出引用）；只在已发布版本 / 历史里用着的可以删，已发布页面不受影响。
 */
import { In, IsNull } from "typeorm";
import { repo } from "../db/data-source.ts";
import { getBlobText } from "../blobs/store.ts";
import { AssetFiles, Assets, Forms, LandingPages, ModuleMedia, ModuleRevisions, Plans, type AssetRow } from "../db/entities.ts";
import { atLeast, permissionsOf } from "../assets/acl.ts";
import { countVisible, findVisible, type ListFilter, type ListScope, type ListSort } from "../assets/query.ts";
import { getAsset, onTrash, pageAssets, type AssetMeta } from "../assets/repo.ts";
import { fail, now, ROLE_RANK, type Context } from "../store";
import { msg, translate } from "../../shared/i18n/index.ts";
import { adapterFor } from "../modules/adapter.ts";
import { recordRevision, revisionSnapshot, UNDO_LABEL_PREFIX } from "../modules/revisions.ts";
import type { ModuleId } from "../../shared/modules/registry.ts";
import {
  IMAGE_EXT, SOURCE_ORIGINS, groupByReference, imageUrl, isImageMime, replaceImageRefs, replaceImpact, trashImpact,
  type ImageGroup, type ImageItem, type ImageMeta, type ImageOrigin, type ImageOwnerRef, type ImageSource, type ImageUse,
} from "../../shared/images.ts";
import { canReadImage } from "./service.ts";

export type ListImagesInput = { scope?: ListScope; q?: string; source?: ImageSource; usedBy?: string; cursor?: string | null; limit?: number; sort?: ListSort };

/** 来源筛选 → 资产列表的 image 筛选 */
function imageFilter(o: ListImagesInput): ListFilter {
  const source = o.source ?? "all";
  const image: NonNullable<ListFilter["image"]> = {};
  if (source === "unused") image.unused = true;
  else if (source !== "all") image.origins = SOURCE_ORIGINS[source];
  if (o.usedBy) image.usedBy = o.usedBy;
  return { kinds: ["file"], scope: o.scope ?? "all", image, ...(o.q?.trim() ? { q: o.q.trim().slice(0, 200) } : {}) };
}

const parseJson = <T>(s: string | null | undefined, fallback: T): T => {
  try {
    return s ? (JSON.parse(s) as T) : fallback;
  } catch {
    return fallback;
  }
};

type FileInfo = { sha: string; mime: string; size: number; image: ImageMeta | null };
async function filesOf(rows: Pick<AssetRow, "id" | "locatorId">[]): Promise<Map<string, FileInfo>> {
  const loc = rows.filter((r) => r.locatorId);
  if (!loc.length) return new Map();
  const files = await repo(AssetFiles).find({ where: { id: In(loc.map((r) => r.locatorId!)) }, select: { id: true, sha: true, mimeType: true, size: true, image: true } });
  const byId = new Map(files.map((f) => [f.id, f]));
  const out = new Map<string, FileInfo>();
  for (const r of loc) {
    const f = byId.get(r.locatorId!);
    if (f) out.set(r.id, { sha: f.sha, mime: f.mimeType, size: Number(f.size) || 0, image: parseJson<ImageMeta | null>(f.image, null) });
  }
  return out;
}

/** 每张图被哪些（没进回收站的）资产引用：看得到的给名字，看不到的只计数 */
type Uses = { uses: ImageOwnerRef[]; hidden: number; owners: AssetRow[]; perms: Map<string, string> };
async function usesOf(ctx: Context, imageIds: string[]): Promise<Map<string, Uses>> {
  const out = new Map<string, Uses>();
  for (const id of imageIds) out.set(id, { uses: [], hidden: 0, owners: [], perms: new Map() });
  if (!imageIds.length) return out;
  const refs: { ownerAssetId: string; fileAssetId: string | null }[] = [];
  for (let i = 0; i < imageIds.length; i += 500)
    refs.push(...(await repo(ModuleMedia).find({ where: { workspaceId: ctx.workspaceId, fileAssetId: In(imageIds.slice(i, i + 500)) }, select: { id: true, ownerAssetId: true, fileAssetId: true } })));
  const ownerIds = [...new Set(refs.map((r) => r.ownerAssetId))];
  const owners: AssetRow[] = [];
  for (let i = 0; i < ownerIds.length; i += 500) owners.push(...(await repo(Assets).find({ where: { workspaceId: ctx.workspaceId, id: In(ownerIds.slice(i, i + 500)), deletedAt: IsNull() } })));
  const byId = new Map(owners.map((o) => [o.id, o]));
  const perms = await permissionsOf(ctx, owners);
  const seen = new Set<string>();
  for (const r of refs) {
    const o = byId.get(r.ownerAssetId);
    const slot = r.fileAssetId ? out.get(r.fileAssetId) : undefined;
    if (!o || !slot || seen.has(`${r.fileAssetId}\n${o.id}`)) continue;
    seen.add(`${r.fileAssetId}\n${o.id}`);
    slot.owners.push(o);
    slot.perms.set(o.id, perms.get(o.id) ?? "none");
    if (atLeast(perms.get(o.id) ?? "none", "view")) slot.uses.push({ id: o.id, kind: o.kind, name: o.name });
    else slot.hidden++;
  }
  for (const v of out.values()) v.uses.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

/** 资产 + 文件明细 → 图片视图的一项 */
async function toItems(ctx: Context, metas: (AssetMeta & { permission: string })[], rows: Pick<AssetRow, "id" | "locatorId">[]): Promise<ImageItem[]> {
  const { present } = await import("../assets/api.ts");
  const [presented, files, uses] = await Promise.all([present(ctx, metas), filesOf(rows), usesOf(ctx, metas.map((m) => m.id))]);
  const out: ImageItem[] = [];
  for (const p of presented) {
    const f = files.get(p.id);
    if (!f || !isImageMime(f.mime)) continue;
    const u = uses.get(p.id)!;
    const meta = f.image;
    out.push({
      id: p.id,
      name: p.name,
      url: imageUrl(p.id, f.sha, IMAGE_EXT[f.mime]!),
      sha: f.sha,
      mime: f.mime,
      width: meta?.width ?? 0,
      height: meta?.height ?? 0,
      bytes: f.size,
      ...(meta?.originalBytes && meta.originalBytes > f.size ? { originalBytes: meta.originalBytes } : {}),
      alt: meta?.alt ?? "",
      tags: meta?.tags ?? [],
      origin: (meta?.origin ?? "upload") as ImageOrigin,
      ownerId: p.ownerId,
      ownerName: p.ownerName,
      visibility: p.visibility,
      permission: p.permission,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
      deletedAt: p.deletedAt,
      purgeAt: p.purgeAt,
      uses: u.uses,
      hiddenUses: u.hidden,
    });
  }
  return out;
}

const SOURCES_COUNTED: ImageSource[] = ["all", "unused", "upload", "page", "figma", "ai"];

export async function listImages(ctx: Context, o: ListImagesInput): Promise<{ items: ImageItem[]; nextCursor: string | null; total?: number; counts?: Partial<Record<ImageSource, number>> }> {
  const filter = imageFilter(o);
  const page = await pageAssets(ctx, { ...filter, cursor: o.cursor ?? null, limit: Math.min(Math.max(Number(o.limit) || 60, 1), 120), sort: o.sort ?? "updated" });
  const rows = page.items.length ? await repo(Assets).find({ where: { workspaceId: ctx.workspaceId, id: In(page.items.map((i) => i.id)) }, select: { id: true, locatorId: true } }) : [];
  const items = await toItems(ctx, page.items, rows);
  // 第一页：各来源的数量（同一范围、同一搜索词；按引用分组点开的一组里不给）
  let counts: Partial<Record<ImageSource, number>> | undefined;
  if (!o.cursor && !o.usedBy) {
    counts = {};
    for (const s of SOURCES_COUNTED) counts[s] = await countVisible(ctx, imageFilter({ ...o, source: s, usedBy: undefined }));
  }
  return { items, nextCursor: page.nextCursor, ...(page.total !== undefined ? { total: page.total } : {}), ...(counts ? { counts } : {}) };
}

/** 按引用分组：最多看 5000 张（再多只按前 5000 张分组，truncated 标出来） */
const GROUP_SCAN = 5000;
export async function imageGroups(ctx: Context, o: ListImagesInput): Promise<{ groups: ImageGroup[]; truncated: boolean }> {
  const rows = await findVisible(ctx, imageFilter({ ...o, usedBy: undefined }));
  const truncated = rows.length > GROUP_SCAN;
  const scan = rows.slice(0, GROUP_SCAN);
  const [files, uses] = await Promise.all([filesOf(scan), usesOf(ctx, scan.map((r) => r.id))]);
  const lite = scan
    .filter((r) => files.has(r.id) && isImageMime(files.get(r.id)!.mime))
    .map((r) => {
      const f = files.get(r.id)!;
      return { id: r.id, name: r.name, url: imageUrl(r.id, f.sha, IMAGE_EXT[f.mime]!), uses: uses.get(r.id)!.uses };
    });
  const groups = groupByReference(lite).map((g) => ({ owner: g.owner, count: g.images.length, previews: g.images.slice(0, 4).map(({ id, url, name }) => ({ id, url, name })) }));
  return { groups, truncated };
}

/** 能改哪类资产的草稿：官方模块（走适配器）；别的类型（以后的设计规范）按引用存在算「草稿里有」 */
type DraftInfo = { draft: string; published: boolean };
async function draftsOf(owners: AssetRow[]): Promise<Map<string, DraftInfo>> {
  const out = new Map<string, DraftInfo>();
  const ids = (kind: string) => owners.filter((o) => o.kind === kind).map((o) => o.id);
  const lp = ids("landing_page");
  // 落地页 / 表单的草稿在对象存储里（按 sha 有缓存）；读失败直接抛，不能当作空草稿而漏报「草稿在用」
  const text = (ws: string, sha: string) => getBlobText(ws, sha);
  if (lp.length) for (const r of await repo(LandingPages).find({ where: { id: In(lp) }, select: { id: true, workspaceId: true, draftSha: true, publishedVersion: true } })) out.set(r.id, { draft: await text(r.workspaceId, r.draftSha), published: r.publishedVersion != null });
  const fm = ids("form");
  if (fm.length) for (const r of await repo(Forms).find({ where: { id: In(fm) }, select: { id: true, workspaceId: true, draftSha: true, publishedVersion: true } })) out.set(r.id, { draft: await text(r.workspaceId, r.draftSha), published: r.publishedVersion != null });
  const pl = ids("plan");
  if (pl.length) for (const r of await repo(Plans).find({ where: { id: In(pl) }, select: { id: true, workspaceId: true, draftSha: true } })) out.set(r.id, { draft: await text(r.workspaceId, r.draftSha), published: false });
  return out;
}

/** 草稿里还有这张图（任一版本的地址） */
const draftHas = (draft: string, imageId: string) => draft.includes(`/api/files/${encodeURIComponent(imageId)}/`);

/** 各模块的编辑层适配器在 server/modules/tools.ts 加载时登记（整体替换、撤回走它们） */
const loadAdapters = () => import("../modules/tools.ts");

/** 一张图的每处引用（看得到的）+ 看不到的引用数（其中草稿里还用着的有几份） */
/**
 * forEdit：要算 canEdit（整体替换、详情）时先确保模块适配器已登记；进回收站的钩子（在事务与目录锁里）不需要，
 * 也不能在事务里动态 import——它只看「草稿里还有没有」。引用、拥有资产、权限、草稿各一次批量查询。
 */
async function imageUses(ctx: Context, imageId: string, o: { forEdit?: boolean } = { forEdit: true }): Promise<{ uses: ImageUse[]; hidden: number; hiddenInDraft: number }> {
  if (o.forEdit) await loadAdapters();
  const u = (await usesOf(ctx, [imageId])).get(imageId)!;
  const drafts = await draftsOf(u.owners);
  const perms = u.perms;
  const canWriteRole = ROLE_RANK[ctx.role] >= ROLE_RANK.editor;
  const uses: ImageUse[] = [];
  let hiddenInDraft = 0;
  for (const o of u.owners) {
    const d = drafts.get(o.id);
    const inDraft = d ? draftHas(d.draft, imageId) : true;
    const perm = (perms.get(o.id) ?? "none") as Parameters<typeof atLeast>[0];
    if (!atLeast(perm, "view")) {
      if (inDraft) hiddenInDraft++;
      continue;
    }
    uses.push({ id: o.id, kind: o.kind, name: o.name, inDraft, published: d?.published ?? false, canEdit: canWriteRole && atLeast(perm, "edit") && !!adapterFor(o.kind as ModuleId) && d !== undefined });
  }
  uses.sort((a, b) => Number(b.inDraft) - Number(a.inDraft) || a.name.localeCompare(b.name));
  return { uses, hidden: u.hidden, hiddenInDraft };
}

/** 读一张图片资产（要能看；回收站里的也能看，给回收站的详情用）；不是图片 404 */
async function loadImage(ctx: Context, id: string, need: "view" | "edit" = "view") {
  const a = await getAsset(ctx, id, { need, includeDeleted: true, withData: false });
  const row = await repo(Assets).findOne({ where: { id: a.id, workspaceId: ctx.workspaceId }, select: { id: true, locatorId: true } });
  const f = row ? (await filesOf([row])).get(row.id) : undefined;
  if (a.kind !== "file" || !f || !isImageMime(f.mime)) fail(404, "图片不存在");
  return { asset: a, row: row!, file: f! };
}

export async function imageDetail(ctx: Context, id: string): Promise<ImageItem & { uses: ImageOwnerRef[]; refs: ImageUse[]; hiddenInDraft: number }> {
  const { asset, row } = await loadImage(ctx, id);
  const [item] = await toItems(ctx, [asset as AssetMeta & { permission: string }], [row]);
  const r = await imageUses(ctx, id);
  return { ...item!, refs: r.uses, hiddenUses: r.hidden, hiddenInDraft: r.hiddenInDraft };
}

const ALT_MAX = 250;
export async function updateImage(ctx: Context, id: string, patch: { alt?: string; tags?: string[] }): Promise<ImageItem> {
  const { asset, row, file } = await loadImage(ctx, id, "edit");
  if (asset.deletedAt) fail(409, "图片在回收站里，先恢复再改");
  const tags = patch.tags ? [...new Set(patch.tags.map((x) => x.trim().slice(0, 40)).filter(Boolean))].slice(0, 20) : undefined;
  const alt = patch.alt !== undefined ? patch.alt.replace(/\s+/g, " ").trim().slice(0, ALT_MAX) : undefined;
  const { setImageMeta } = await import("./describe.ts");
  // 以前存下的图片文件没有图片属性：先按文件头补一份（宽高读不出时记 0）
  if (!file.image) {
    const { readStoredBytes } = await import("../engine/assets.ts");
    const { imageSize } = await import("../../shared/images.ts");
    const size = imageSize(await readStoredBytes(ctx, file.sha).catch(() => new Uint8Array())) ?? { width: 0, height: 0 };
    const image: ImageMeta = { ...size, alt: "", tags: [], origin: "upload" };
    await repo(AssetFiles).update({ id: row.locatorId! }, { image: JSON.stringify(image) });
    const a = await repo(Assets).findOneByOrFail({ id: row.id });
    await repo(Assets).update({ id: row.id }, { summary: JSON.stringify({ ...parseJson<Record<string, unknown>>(a.summary, {}), ...size, alt: "", tags: [], origin: "upload" }) });
  }
  await setImageMeta(ctx.workspaceId, id, { ...(alt !== undefined ? { alt } : {}), ...(tags ? { tags } : {}) });
  await repo(Assets).update({ id: row.id, workspaceId: ctx.workspaceId }, { updatedAt: now() });
  const fresh = await loadImage(ctx, id);
  return (await toItems(ctx, [fresh.asset as AssetMeta & { permission: string }], [fresh.row]))[0]!;
}

export type ReplacePlan = { change: ImageUse[]; noEdit: ImageUse[]; historyOnly: ImageUse[]; republish: ImageUse[]; hidden: number };
export type ReplaceResult = { changed: { id: string; kind: string; name: string; rev: number; count: number }[]; failed: { id: string; name: string; error: string }[]; plan: ReplacePlan };

/** 整体替换：dryRun 只回影响清单；否则逐份资产各写一笔修订（可撤回） */
export async function replaceImage(ctx: Context, id: string, withId: string, o: { dryRun?: boolean; ui: Parameters<typeof translate>[0] }): Promise<ReplaceResult> {
  if (ROLE_RANK[ctx.role] < ROLE_RANK.editor) fail(403, "你没有编辑权限，不能替换图片");
  const from = await loadImage(ctx, id);
  if (id === withId) fail(400, "换成的是同一张图");
  const to = await loadImage(ctx, withId);
  if (to.asset.deletedAt) fail(409, "要换成的图片在回收站里，先恢复");
  const toRow = await repo(Assets).findOneByOrFail({ id: withId, workspaceId: ctx.workspaceId });
  if (!(await canReadImage(ctx, toRow, to.file.sha))) fail(404, "图片不存在");
  const r = await imageUses(ctx, id);
  const plan: ReplacePlan = { ...replaceImpact(r.uses), hidden: r.hidden };
  if (o.dryRun) return { changed: [], failed: [], plan };
  const toUrl = imageUrl(withId, to.file.sha, IMAGE_EXT[to.file.mime]!);
  const label = translate(o.ui, msg("整体替换图片「{from}」为「{to}」"), { from: from.asset.name, to: to.asset.name });
  const changed: ReplaceResult["changed"] = [];
  const failed: ReplaceResult["failed"] = [];
  for (const u of plan.change) {
    try {
      const adapter = adapterFor(u.kind as ModuleId)!;
      const before = await adapter.snapshot(ctx, u.id);
      const next = replaceImageRefs(before.snapshot, id, toUrl);
      if (!next.count) continue;
      const res = await adapter.restore(ctx, u.id, next.source, before.rev);
      await recordRevision(ctx, { assetId: u.id, rev: res.rev, label, source: "user", snapshot: before.snapshot });
      changed.push({ id: u.id, kind: u.kind, name: u.name, rev: res.rev, count: next.count });
    } catch (e) {
      failed.push({ id: u.id, name: u.name, error: (e as Error).message });
    }
  }
  return { changed, failed, plan };
}

/** 撤回整体替换：每份资产只在替换之后没人再改过（修订号还是那一笔）时换回去，也记一笔修订 */
export async function undoReplace(ctx: Context, items: { id: string; rev: number }[], ui: Parameters<typeof translate>[0]): Promise<{ undone: string[]; skipped: { id: string; name: string; reason: string }[] }> {
  await loadAdapters();
  const undone: string[] = [];
  const skipped: { id: string; name: string; reason: string }[] = [];
  for (const it of items.slice(0, 200)) {
    const asset = await repo(Assets).findOne({ where: { id: it.id, workspaceId: ctx.workspaceId }, select: { id: true, kind: true, name: true } });
    const adapter = asset ? adapterFor(asset.kind as ModuleId) : undefined;
    const rev = asset ? await repo(ModuleRevisions).findOne({ where: { workspaceId: ctx.workspaceId, assetId: it.id, rev: it.rev } }) : null;
    if (!asset || !adapter || !rev) {
      skipped.push({ id: it.id, name: asset?.name ?? "", reason: translate(ui, msg("找不到这笔修改")) });
      continue;
    }
    try {
      const cur = await adapter.snapshot(ctx, it.id);
      if (cur.rev !== it.rev) {
        skipped.push({ id: it.id, name: asset.name, reason: translate(ui, msg("之后又改过，没有撤回")) });
        continue;
      }
      const res = await adapter.restore(ctx, it.id, await revisionSnapshot(rev), cur.rev);
      await recordRevision(ctx, { assetId: it.id, rev: res.rev, label: UNDO_LABEL_PREFIX + rev.label, source: "user", snapshot: cur.snapshot });
      undone.push(it.id);
    } catch (e) {
      skipped.push({ id: it.id, name: asset.name, reason: (e as Error).message });
    }
  }
  return { undone, skipped };
}

/** 进回收站前：草稿里还用着的图挡住（列出看得到的引用、看不到的个数） */
onTrash("file", async (ctx, a) => {
  if (!isImageMime((a.summary as { mimeType?: string } | undefined)?.mimeType)) return;
  const r = await imageUses(ctx, a.id, { forEdit: false });
  const { blocking } = trashImpact(r.uses);
  if (!blocking.length && !r.hiddenInDraft) return;
  fail(409, "「{name}」还在 {count} 份资产的草稿里用着，先在那里换掉或删掉，或者用「整体替换」换成别的图", { name: a.name, count: blocking.length + r.hiddenInDraft }, {
    code: "image_in_use",
    details: { uses: blocking, hidden: r.hiddenInDraft },
  });
});
