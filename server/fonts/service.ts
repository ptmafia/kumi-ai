/**
 * 字体资产（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §1、§7「字体」）：字体文件是 `file` 资产（mime font/*），
 * 与图片同一套存法（storeAssetBytes 按哈希存进对象存储）、同一个读接口（GET /api/files/<id>/<sha>.<ext>）、同一套页面引用（module_media）。
 *
 * - 存（storeFont）：ttf / otf / woff / woff2、≤ 20MB，按文件头认格式（不看扩展名），服务端再解析一次元信息（家族名、字重、样式、字形数），
 *   上传对话框里改过的家族名 / 字重 / 样式以用户的为准（多个文件归成一个家族）。同一个人再传同一份字节复用他已有的资产。
 *   字体资产归上传人，可见范围、分享、回收站与其它资产一样。
 * - 列（listFonts）：调用人看得到的字体资产（不含回收站），给字体选择器的「字体库」与 Agent。按家族归并在 libraryFamilies。
 * - 地址：绝对地址（KUMI_PUBLIC_URL 下），编辑器包的字体声明只收 https 的 face 地址（shared/fonts/files.ts）。
 */
import { In, IsNull } from "typeorm";
import { repo } from "../db/data-source.ts";
import { AssetFiles, Assets } from "../db/entities.ts";
import { storeAssetBytes } from "../engine/assets.ts";
import { atLeast, permissionsOf } from "../assets/acl.ts";
import { fail, type Context } from "../store";
import { publicBaseUrl } from "../oauth.ts";
import { FONT_MAX_BYTES, FONT_MIME, isFontMime, safeFamilyName, sfntMeta, sniffFont, type FontKind } from "../../shared/fonts/sfnt.ts";
import { FONT_EXT_OF_MIME, fontUrl } from "../../shared/fonts/files.ts";
import { FONT_WEIGHTS, sameFamilyName } from "../../shared/fonts/declaration.ts";
import { libraryFamiliesOf, type LibraryFamily } from "../../shared/fonts/usage.ts";

/** origin：import = 导入网页时自动入库（资产库「所有类型」不列，同自动入库的图片；按「文件」筛、字体选择器照常有）；人传的不记 */
export type FontMetaStored = { family: string; weight: number; style: "normal" | "italic"; glyphs: number; kind: FontKind; origin?: "import" };
export type StoredFont = FontMetaStored & { assetId: string; name: string; url: string; sha: string; bytes: number; reused: boolean };
export type FontItem = FontMetaStored & { assetId: string; name: string; url: string; sha: string; bytes: number; ownerId: string; updatedAt: number; mine: boolean };

const tooLarge = () => fail(413, "字体文件不能超过 20MB", undefined, { code: "font_too_large" });

const fileNameOf = (name: string | undefined, sha: string, ext: string) => {
  // i18n-ignore：结构 · 文件名里的非法字符与字体扩展名（与语言无关；没命中就原样当文件名）
  const base = (name ?? "").replace(/[\\/:*?"<>|\r\n]+/g, " ").trim().slice(0, 100).replace(/\.(ttf|otf|woff2?)$/i, "");
  return `${base || `font-${sha.slice(0, 8)}`}.${ext}`;
};

/** 用户在上传对话框里改过的元信息 */
export type FontOverride = { family?: string; weight?: number; style?: "normal" | "italic" };

/** 存一个字体文件成字体资产（规则见文件头） */
export async function storeFont(ctx: Context, input: { bytes: Uint8Array; name?: string; override?: FontOverride; base?: string; origin?: "import" }): Promise<StoredFont> {
  if (ctx.role === "viewer") fail(403, "查看者不能上传字体");
  // 地址与当前请求同源（publicBaseUrl(req)；配了 KUMI_PUBLIC_URL 时就是它）
  const base = input.base ?? publicBaseUrl();
  const bytes = input.bytes;
  if (bytes.byteLength > FONT_MAX_BYTES) tooLarge();
  const kind = sniffFont(bytes);
  if (!kind) fail(415, "只支持 TTF、OTF、WOFF、WOFF2 字体文件", undefined, { code: "font_type" });
  let meta: ReturnType<typeof sfntMeta>;
  try {
    // WOFF / WOFF2 在 worker 里解开（有上限与超时，server/fonts/subset.ts）；主线程只读解开后的几张表
    const sf = await (await import("./subset.ts")).sfntInWorker(bytes);
    if (!sf) throw new Error("not decodable");
    meta = sfntMeta(sf.sfnt, sf.kind);
  } catch {
    fail(400, "这个字体文件读不出来（可能已损坏），换一个文件试试", undefined, { code: "font_invalid" });
  }
  const o = input.override ?? {};
  const family = safeFamilyName(o.family?.trim() || meta!.family);
  if (!family) fail(400, "字体名不能为空", undefined, { code: "font_invalid" });
  const weight = o.weight !== undefined ? o.weight : meta!.weight;
  if (!(FONT_WEIGHTS as number[]).includes(weight)) fail(400, "字重要是 100–900 之间的整百", undefined, { code: "font_invalid" });
  const style = o.style ?? meta!.style;
  const font: FontMetaStored = { family, weight, style, glyphs: meta!.glyphs, kind: kind!, ...(input.origin ? { origin: input.origin } : {}) };
  const mime = FONT_MIME[kind!];
  const sha = await storeAssetBytes(ctx, bytes);
  const { createAsset, updateAsset } = await import("../assets/repo.ts");
  const ownerId = ctx.userId;
  // 同一个人再传同一份字节：复用（元信息按这次的改）
  const found = await ownFont(ctx.workspaceId, ownerId, sha);
  const fileName = fileNameOf(input.name, sha, kind!);
  if (found) {
    // 来源：人自己再传一次导入来的字体 → 算人传的（在「所有类型」里列出来）；导入碰上人传过的 → 不改成自动入库
    const origin = found.font?.origin === "import" && input.origin === "import" ? "import" : undefined;
    const next: FontMetaStored = { family, weight, style, glyphs: meta!.glyphs, kind: kind!, ...(origin ? { origin } : {}) };
    const same = found.font && found.font.family === family && found.font.weight === weight && found.font.style === style && found.font.origin === next.origin;
    if (!same) await updateAsset(ctx, found.id, { data: { format: "file", fileName: found.fileName, mimeType: mime, size: bytes.byteLength, sha, agentId: "", sessionId: "", font: next } });
    return { assetId: found.id, name: found.fileName, url: fontUrl(base, found.id, sha, kind!), sha, bytes: bytes.byteLength, reused: true, ...next };
  }
  const a = await createAsset(ctx, "file", fileName, { format: "file", fileName, mimeType: mime, size: bytes.byteLength, sha, agentId: "", sessionId: "", font }, { ownerId });
  return { assetId: a.id, name: fileName, url: fontUrl(base, a.id, sha, kind!), sha, bytes: bytes.byteLength, reused: false, ...font };
}

async function ownFont(workspaceId: string, ownerId: string, sha: string): Promise<{ id: string; fileName: string; font: FontMetaStored | null } | null> {
  const r = await repo(Assets)
    .createQueryBuilder("a")
    .innerJoin("asset_files", "f", "f.id = a.locatorId")
    .select(["a.id AS \"id\"", "f.fileName AS \"fileName\"", "f.mimeType AS \"mime\"", "f.font AS \"font\""])
    .where("a.workspaceId = :ws AND a.ownerId = :owner AND a.kind = 'file' AND a.deletedAt IS NULL AND f.sha = :sha", { ws: workspaceId, owner: ownerId, sha })
    .orderBy("a.createdAt", "ASC")
    .getRawOne<{ id: string; fileName: string; mime: string; font: string | null }>();
  if (!r || !isFontMime(r.mime)) return null;
  return { id: r.id, fileName: r.fileName, font: parseFont(r.font) };
}

function parseFont(text: string | null | undefined): FontMetaStored | null {
  if (!text) return null;
  try {
    const f = JSON.parse(text) as FontMetaStored;
    return f && typeof f.family === "string" ? f : null;
  } catch {
    return null;
  }
}

/** 调用人看得到的字体资产（不含回收站；按修改时间新的在前，最多 500 个） */
export async function listFonts(ctx: Context, base = publicBaseUrl()): Promise<FontItem[]> {
  const rows = await repo(Assets)
    .createQueryBuilder("a")
    .innerJoin("asset_files", "f", "f.id = a.locatorId")
    .select(["a.id AS \"id\"", "a.ownerId AS \"ownerId\"", "a.visibility AS \"visibility\"", "a.parentId AS \"parentId\"", "a.kind AS \"kind\"", "a.updatedAt AS \"updatedAt\"", "a.name AS \"name\"", "f.sha AS \"sha\"", "f.size AS \"size\"", "f.mimeType AS \"mime\"", "f.font AS \"font\""])
    .where("a.workspaceId = :ws AND a.kind = 'file' AND a.deletedAt IS NULL AND f.mimeType IN (:...mimes)", { ws: ctx.workspaceId, mimes: Object.values(FONT_MIME) })
    .orderBy("a.updatedAt", "DESC")
    .limit(500)
    .getRawMany<{ id: string; ownerId: string; visibility: string; parentId: string | null; kind: string; updatedAt: number; name: string; sha: string; size: number; mime: string; font: string | null }>();
  if (!rows.length) return [];
  const full = await repo(Assets).find({ where: { workspaceId: ctx.workspaceId, id: In(rows.map((r) => r.id)), deletedAt: IsNull() } });
  const perms = await permissionsOf(ctx, full);
  const out: FontItem[] = [];
  for (const r of rows) {
    if (!atLeast(perms.get(r.id) ?? "none", "view")) continue;
    const font = parseFont(r.font);
    const ext = FONT_EXT_OF_MIME[r.mime];
    if (!font || !ext) continue;
    out.push({ ...font, assetId: r.id, name: r.name, url: fontUrl(base, r.id, r.sha, ext), sha: r.sha, bytes: Number(r.size), ownerId: r.ownerId, updatedAt: Number(r.updatedAt), mine: r.ownerId === ctx.userId });
  }
  return out;
}

/** 字体库按家族归并 */
export const libraryFamilies = (items: FontItem[]): LibraryFamily[] => libraryFamiliesOf(items);

/** 按家族名在字体库里找（解析级联用） */
export async function libraryLookup(ctx: Context): Promise<(family: string) => LibraryFamily | null> {
  const fams = libraryFamilies(await listFonts(ctx));
  return (family: string) => fams.find((f) => sameFamilyName(f.family, family)) ?? null;
}

/** 字体文件的类型：当前或历史版本里的；不是这个字体资产的字节 null */
export async function mimeOfFontSha(row: { id: string; workspaceId: string; kind: string; locatorId?: string | null }, sha: string): Promise<string | null> {
  if (row.kind !== "file" || !row.locatorId) return null;
  const f = await repo(AssetFiles).findOne({ where: { id: row.locatorId }, select: { id: true, sha: true, mimeType: true } });
  let mime = f?.sha === sha ? f.mimeType : null;
  if (!mime) {
    const { historyShas } = await import("../assets/blobs.ts");
    mime = ((await historyShas(row.workspaceId, row.id)).get(sha)?.mimeType as string | undefined) ?? null;
  }
  return mime && isFontMime(mime) ? mime : null;
}
