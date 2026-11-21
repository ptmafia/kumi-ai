/**
 * 图片 = `file` 资产（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §1、§3、§10-2）。
 *
 * - 存（storeImage）：只收 png / jpeg / gif / webp / avif、≤ 10MB（SVG 不收：能带脚本）。字节按哈希只存一份（storeAssetBytes，已有机制）；
 *   资产按人各一份——同一用户再存同一张图复用他已有的那份，别人存同一张图得到自己的资产。
 *   用户自己传的（upload）归调用人；粘贴地址（paste）也归调用人；自动入库的（外链下载 url、Figma 导出 figma、AI 生成 ai、迁移 migrated）
 *   归引用它的资产（ownerAssetId）的所有者，可见性跟随该资产（经下面的引用规则），summary.origin 标出来源。
 *   服务端来源（paste / url / figma / ai）先转 WebP（server/images/convert.ts，纯 wasm；转不了保留原格式）。新建的图片资产在后台由 AI 写一版替代文字。
 * - 引用（module_media：拥有资产 → 图片，(ownerAssetId, sha256) 唯一，fileAssetId 记图片资产）：
 *   保存草稿 / AI 改动 / 存版本时按源重算（syncReferences）。
 *   新出现的引用要求调用人能读到这份字节（canReadImage）。源里不再出现、也不在 keep 里（落地页 = 各版本与修订快照用到的）、
 *   最后一次出现（seenAt）超过一天的引用删掉（上传后还没插进页面的图有一天的余地）。
 * - 读（canReadImage）：能看这张图片资产，或能看任一引用这份字节的资产。
 * - 字体文件（server/fonts/service.ts）是同一套 file 资产：页面引用、读权限都走这里（syncReferences 同时认字体地址）。
 */
import { randomUUID } from "node:crypto";
import { In, IsNull, Not } from "typeorm";
import { repo } from "../db/data-source.ts";
import { AssetFiles, Assets, ModuleMedia, type AssetRow } from "../db/entities.ts";
import { storeAssetBytes } from "../engine/assets.ts";
import { atLeast, permissionOf, permissionsOf } from "../assets/acl.ts";
import { historyShas } from "../assets/blobs.ts";
import { fail, now, type Context } from "../store";
import { AUTO_ORIGINS, IMAGE_EXT, imageRefsIn, imageSize, imageUrl, isImageMime, sniffImage, type ImageMeta, type ImageOrigin } from "../../shared/images.ts";
import { convertForStore } from "./convert.ts";
import { FONT_EXT_OF_MIME, fontFileRefsIn } from "../../shared/fonts/files.ts";
import { mimeOfFontSha } from "../fonts/service.ts";

export const IMAGE_MAX_BYTES = 10 * 1024 * 1024;
/** 源里不再出现的引用登记多久之后才删（上传了还没插进页面、Figma 读了还没写进页面） */
const REFERENCE_GRACE_MS = 24 * 60 * 60_000;
/** 服务端来源：先转 WebP */
const SERVER_ORIGINS: ReadonlySet<ImageOrigin> = new Set(["paste", "url", "figma", "ai", "import"]);

export type StoredImage = { assetId: string; url: string; sha: string; ext: string; mime: string; width: number; height: number; bytes: number; reused: boolean };
export type StoreImageInput = ({ bytes: Uint8Array; url?: undefined } | { url: string; bytes?: undefined }) & {
  origin: ImageOrigin;
  ownerAssetId?: string;
  name?: string;
  /** 浏览器压缩之前的大小（上传；资产库显示「压缩前后」） */
  originalBytes?: number;
};

const tooLarge = () => fail(413, "图片不能超过 10MB", undefined, { code: "media_too_large" });

/** 取一张外链图片的字节（只走 safeFetch：不连内网、不跟随跳转；超过 10MB 中止）；失败抛出 */
/** max：字节上限（默认 10MB，超了中止连接、报图片太大）；signal：调用方的中止信号 */
export async function fetchImageBytes(url: string, timeoutMs: number, o: { max?: number; signal?: AbortSignal } = {}): Promise<Uint8Array> {
  const { safeFetch } = await import("../network.ts");
  const max = o.max ?? IMAGE_MAX_BYTES;
  const res = await safeFetch(url, { timeoutMs, headers: { accept: "image/png,image/jpeg,image/gif,image/webp,image/avif" }, ...(o.signal ? { signal: o.signal } : {}) });
  if (!res.ok || !res.body) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error(`HTTP ${res.status}`);
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      tooLarge();
    }
    chunks.push(value);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

/** 按键串行执行（同一进程内）：前一个跑完再跑下一个，跑完的键自动清掉 */
const running = new Map<string, Promise<unknown>>();
async function serially<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = running.get(key) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(fn);
  running.set(key, next);
  try {
    return await next;
  } finally {
    if (running.get(key) === next) running.delete(key);
  }
}

/** 这个人在这个工作空间里、内容是这份字节的图片资产（不含回收站里的） */
async function ownImage(workspaceId: string, ownerId: string, sha: string): Promise<{ id: string; mime: string } | null> {
  const r = await repo(Assets)
    .createQueryBuilder("a")
    .innerJoin("asset_files", "f", "f.id = a.locatorId")
    .select(["a.id AS \"id\"", "f.mimeType AS \"mime\""])
    .where("a.workspaceId = :ws AND a.ownerId = :owner AND a.kind = 'file' AND a.deletedAt IS NULL AND f.sha = :sha", { ws: workspaceId, owner: ownerId, sha })
    .orderBy("a.createdAt", "ASC")
    .getRawOne<{ id: string; mime: string }>();
  return r && isImageMime(r.mime) ? r : null;
}

const fileNameOf = (name: string | undefined, sha: string, ext: string) => {
  // i18n-ignore：结构 · 文件名里的非法字符与图片扩展名（与语言无关）；没命中就原样当文件名
  const base = (name ?? "").replace(/[\\/:*?"<>|\r\n]+/g, " ").trim().slice(0, 100).replace(/\.(png|jpe?g|gif|webp|avif)$/i, "");
  return `${base || `image-${sha.slice(0, 8)}`}.${ext}`;
};

/** 后台写替代文字的任务（测试等它们跑完再拆库） */
const pending = new Set<Promise<unknown>>();
export async function _waitImageTasks(): Promise<void> {
  while (pending.size) await Promise.allSettled([...pending]);
}
let autoDescribe = true;
/** 测试用：关掉新建后的自动写替代文字 */
export function _setAutoDescribeForTests(on: boolean): void {
  autoDescribe = on;
}

/** 存一张图成图片资产（规则见文件头）；给了 ownerAssetId 时同时登记引用 */
export async function storeImage(ctx: Context, input: StoreImageInput): Promise<StoredImage> {
  let raw: Uint8Array;
  if (input.url !== undefined) {
    if (!/^https:\/\/[^\s]+$/i.test(input.url)) fail(400, "图片地址要以 https:// 开头", undefined, { code: "media_invalid" });
    try {
      raw = await fetchImageBytes(input.url, 8_000);
    } catch (e) {
      if ((e as { status?: number })?.status) throw e;
      fail(400, "没能取到这张图片，换个地址或者下载后上传", undefined, { code: "media_fetch_failed" });
    }
  } else raw = input.bytes;
  if (raw!.byteLength > IMAGE_MAX_BYTES) tooLarge();
  if (!raw!.byteLength) fail(400, "图片是空的", undefined, { code: "media_invalid" });
  const sniffed = sniffImage(raw!);
  if (!sniffed) fail(415, "只支持 PNG、JPEG、GIF、WebP、AVIF 图片", undefined, { code: "media_type" });
  const conv = SERVER_ORIGINS.has(input.origin) ? await convertForStore(ctx.workspaceId, raw!, sniffed!) : { bytes: raw!, mime: sniffed!, ...(imageSize(raw!) ?? { width: 0, height: 0 }), converted: false };
  const ext = IMAGE_EXT[conv.mime]!;
  const sha = await storeAssetBytes(ctx, conv.bytes);
  const ownerRow = input.ownerAssetId ? await repo(Assets).findOne({ where: { id: input.ownerAssetId, workspaceId: ctx.workspaceId }, select: { id: true, ownerId: true } }) : null;
  if (input.ownerAssetId && !ownerRow) fail(404, "找不到资产，或资产不属于当前工作空间");
  const { workspaceOwner, createAsset } = await import("../assets/repo.ts");
  const ownerId = AUTO_ORIGINS.has(input.origin) && ownerRow ? ownerRow.ownerId : ctx.userId || (await workspaceOwner(ctx.workspaceId));
  // 同一个人同一张图并发存（Figma 一次导出多张、编辑器连点上传）：进程内按 (人, sha) 串行，第二个复用第一个建的资产
  const { assetId, reused } = await serially(`${ctx.workspaceId}\n${ownerId}\n${sha}`, async () => {
    const found = await ownImage(ctx.workspaceId, ownerId, sha);
    if (found) return { assetId: found.id, reused: true };
    const image: ImageMeta = { width: conv.width, height: conv.height, alt: "", tags: [], origin: input.origin, ...(conv.converted ? { originalBytes: raw!.byteLength } : input.originalBytes && input.originalBytes > conv.bytes.byteLength ? { originalBytes: Math.round(input.originalBytes) } : {}) };
    const fileName = fileNameOf(input.name, sha, ext);
    const a = await createAsset(ctx, "file", fileName, { format: "file", fileName, mimeType: conv.mime, size: conv.bytes.byteLength, sha, agentId: "", sessionId: "", image }, { ownerId });
    return { assetId: a.id, reused: false };
  });
  if (ownerRow) await addReference(ctx.workspaceId, ownerRow.id, { sha, mime: conv.mime, bytes: conv.bytes.byteLength, fileAssetId: assetId });
  if (!reused && autoDescribe) {
    const task = import("./describe.ts").then((D) => D.describeImage(ctx, assetId)).catch(() => undefined);
    pending.add(task);
    void task.finally(() => pending.delete(task));
  }
  return { assetId, url: imageUrl(assetId, sha, ext), sha, ext, mime: conv.mime, width: conv.width, height: conv.height, bytes: conv.bytes.byteLength, reused };
}

/** 登记「这份资产引用这张图」；同一份资产同一份字节只登记一行（唯一索引兜底，冲突忽略；旧行没记图片资产时补上） */
export async function addReference(workspaceId: string, ownerAssetId: string, r: { sha: string; mime: string; bytes: number; fileAssetId: string }): Promise<void> {
  await repo(ModuleMedia)
    .createQueryBuilder()
    .insert()
    .values({ id: `mm_${randomUUID()}`, workspaceId, ownerAssetId, sha256: r.sha, mime: r.mime, bytes: r.bytes, fileAssetId: r.fileAssetId, createdAt: now(), seenAt: now() })
    .orIgnore()
    .execute();
  await repo(ModuleMedia).update({ workspaceId, ownerAssetId, sha256: r.sha, fileAssetId: IsNull() }, { fileAssetId: r.fileAssetId });
}

/** 图片资产某一份字节的类型：当前版本或历史版本里的；不是这张图的字节返回 null */
async function mimeOfImageSha(row: AssetRow, sha: string): Promise<string | null> {
  if (row.kind !== "file" || !row.locatorId) return null;
  const f = await repo(AssetFiles).findOne({ where: { id: row.locatorId }, select: { id: true, sha: true, mimeType: true } });
  const mime = f?.sha === sha ? f.mimeType : ((await historyShas(row.workspaceId, row.id)).get(sha)?.mimeType as string | undefined);
  return mime && isImageMime(mime) ? mime : null;
}

/**
 * 按源重算这份资产引用的图片：新出现的、调用人看得到的图片资产登记上；不再出现的按文件头的规则删掉。
 * keep：还要留着的字节（例如落地页各版本里用到的图，托管与回滚要用）；只在有可删的行时才调用。
 */
export async function syncReferences(ctx: Context, ownerAssetId: string, source: string, o: { keep?: () => Promise<Set<string>> } = {}): Promise<void> {
  const ws = ctx.workspaceId;
  // 图片与字体文件（字体是同一套 file 资产与引用，shared/fonts/files.ts）
  const refs = [...imageRefsIn(source).map((r) => ({ ...r, font: false })), ...fontFileRefsIn(source).map((r) => ({ ...r, font: true }))];
  const rows = await repo(ModuleMedia).find({ where: { workspaceId: ws, ownerAssetId } });
  const have = new Map(rows.map((r) => [r.sha256, r]));
  const wanted = new Set(refs.map((r) => r.sha));
  // 源里还在的：记下最后一次出现的时间（删除的余地按它算，不按第一次登记）
  const seen = rows.filter((r) => wanted.has(r.sha256)).map((r) => r.id);
  if (seen.length) await repo(ModuleMedia).update({ workspaceId: ws, id: In(seen) }, { seenAt: now() });
  const fresh = refs.filter((r) => !have.get(r.sha)?.fileAssetId);
  if (fresh.length) {
    const assets = await repo(Assets).find({ where: { workspaceId: ws, id: In([...new Set(fresh.map((r) => r.assetId))]), kind: "file", deletedAt: IsNull() } });
    const byId = new Map(assets.map((a) => [a.id, a]));
    for (const r of fresh) {
      const a = byId.get(r.assetId);
      // 调用人要能读到这份字节（直接看得到图片资产，或经任一引用它的资产）：协作者撤销 / 恢复、复制带别人图片的页面都能重新登记；
      // 读不到的不登记（防止借页面把看不到的图分享出去）
      if (!a || !(await canReadImage(ctx, a, r.sha))) continue;
      const mime = r.font ? await mimeOfFontSha(a, r.sha) : await mimeOfImageSha(a, r.sha);
      if (!mime || (r.font ? FONT_EXT_OF_MIME[mime] : IMAGE_EXT[mime]) !== r.ext) continue;
      const f = a.locatorId ? await repo(AssetFiles).findOne({ where: { id: a.locatorId }, select: { id: true, size: true } }) : null;
      await addReference(ws, ownerAssetId, { sha: r.sha, mime, bytes: Number(f?.size ?? 0), fileAssetId: a.id });
    }
  }
  const stale = rows.filter((r) => !wanted.has(r.sha256) && (r.seenAt ?? r.createdAt) < now() - REFERENCE_GRACE_MS);
  if (!stale.length) return;
  // 要保留的（历史版本、修订快照里用到的）算不出来时（对象存储读失败）：这次只登记新引用、不删任何旧引用，下次重算再删。
  // 少算了会把还在用的图删掉、线上页图片 404；整笔报错又会让保存 / 存版本 / 发布失败
  let keep: Set<string>;
  try {
    keep = o.keep ? await o.keep() : new Set<string>();
  } catch (e) {
    console.warn("[images] 读历史内容失败，这次不删旧的图片引用：" + (e instanceof Error ? e.message : String(e)));
    return;
  }
  const drop = stale.filter((r) => !keep.has(r.sha256)).map((r) => r.id);
  if (drop.length) await repo(ModuleMedia).delete({ workspaceId: ws, id: In(drop) });
}

/** 这份资产登记着的图片字节（sha；图片资产已彻底删除的不算）：发布带上的、页面检查认得的 */
export async function referencedShas(workspaceId: string, ownerAssetId: string): Promise<Set<string>> {
  const rows = await repo(ModuleMedia).find({ where: { workspaceId, ownerAssetId, fileAssetId: Not(IsNull()) }, select: { id: true, sha256: true } });
  return new Set(rows.map((r) => r.sha256));
}

/** 这份资产引用的图片的替代文字（按 sha；发布时给缺 alt 的 <img> 补上） */
export async function altsOf(workspaceId: string, ownerAssetId: string): Promise<Map<string, string>> {
  const rows = await repo(ModuleMedia).find({ where: { workspaceId, ownerAssetId }, select: { id: true, sha256: true, fileAssetId: true } });
  const ids = [...new Set(rows.map((r) => r.fileAssetId).filter((x): x is string => !!x))];
  const out = new Map<string, string>();
  if (!ids.length) return out;
  const assets = await repo(Assets).find({ where: { workspaceId, id: In(ids) }, select: { id: true, summary: true } });
  const alt = new Map<string, string>();
  for (const a of assets) {
    try {
      const s = JSON.parse(a.summary || "{}") as { alt?: unknown };
      if (typeof s.alt === "string" && s.alt.trim()) alt.set(a.id, s.alt.trim());
    } catch {
      /* 坏数据当没有 */
    }
  }
  for (const r of rows) if (r.fileAssetId && alt.has(r.fileAssetId)) out.set(r.sha256, alt.get(r.fileAssetId)!);
  return out;
}

/** 图片能不能读（GET /api/files）：能看这张图片资产，或能看任一引用这份字节的资产 */
export async function canReadImage(ctx: Context, row: AssetRow, sha: string): Promise<boolean> {
  if (ctx.system) return true;
  if (!row.deletedAt && atLeast(await permissionOf(ctx, row), "view")) return true;
  const refs = await repo(ModuleMedia).find({ where: { workspaceId: ctx.workspaceId, sha256: sha }, select: { id: true, ownerAssetId: true } });
  if (!refs.length) return false;
  const owners = await repo(Assets).find({ where: { workspaceId: ctx.workspaceId, id: In([...new Set(refs.map((r) => r.ownerAssetId))]), deletedAt: IsNull() } });
  const perms = await permissionsOf(ctx, owners);
  return owners.some((o) => atLeast(perms.get(o.id) ?? "none", "view"));
}

export { mimeOfImageSha };
