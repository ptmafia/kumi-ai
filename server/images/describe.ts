/**
 * 图片的替代文字（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §3：替代文字是资产属性，上传后 AI 识图写一版，可改；发布时缺 alt 的 img 用它补）。
 * describeImage：completeOnce 带图片；模型不收图片（图片被去掉）、没有模型、出错时不写。只在替代文字还空着时写（不覆盖人改过的）。
 * 写进文件明细 asset_files.image 与资产 summary（不出新版本：替代文字不是文件内容）。
 */
import { repo } from "../db/data-source.ts";
import { AssetFiles, Assets } from "../db/entities.ts";
import { readStoredBytes } from "../engine/assets.ts";
import type { Context } from "../store";
import type { ImageMeta } from "../../shared/images.ts";

const ALT_MAX = 250;
/** 交给模型的图片上限（更大的不识，留空等人填） */
const DESCRIBE_MAX_BYTES = 5 * 1024 * 1024;

const LANG_NAME: Record<string, string> = { zh: "Simplified Chinese", en: "English", ja: "Japanese" };

/** 改图片附加属性（只改给了的字段）；不是图片资产时什么也不做 */
export async function setImageMeta(workspaceId: string, assetId: string, patch: Partial<Pick<ImageMeta, "alt" | "tags">>, o: { onlyIfEmptyAlt?: boolean } = {}): Promise<boolean> {
  const a = await repo(Assets).findOne({ where: { id: assetId, workspaceId }, select: { id: true, kind: true, locatorId: true, summary: true } });
  if (!a || a.kind !== "file" || !a.locatorId) return false;
  const f = await repo(AssetFiles).findOne({ where: { id: a.locatorId }, select: { id: true, image: true } });
  let image: ImageMeta | null = null;
  try {
    image = f?.image ? (JSON.parse(f.image) as ImageMeta) : null;
  } catch {
    image = null;
  }
  if (!image) return false;
  if (o.onlyIfEmptyAlt && image.alt?.trim()) return false;
  const next: ImageMeta = { ...image, ...patch };
  let summary: Record<string, unknown> = {};
  try {
    summary = JSON.parse(a.summary || "{}");
  } catch {
    /* 坏数据重写 */
  }
  await repo(AssetFiles).update({ id: a.locatorId }, { image: JSON.stringify(next) });
  await repo(Assets).update({ id: a.id, workspaceId }, { summary: JSON.stringify({ ...summary, alt: next.alt, tags: next.tags }) });
  return true;
}

/** 让 AI 看图写替代文字并存上；写了返回文字，没写返回 null */
export async function describeImage(ctx: Context, assetId: string): Promise<string | null> {
  const a = await repo(Assets).findOne({ where: { id: assetId, workspaceId: ctx.workspaceId }, select: { id: true, kind: true, locatorId: true } });
  if (!a || a.kind !== "file" || !a.locatorId) return null;
  const f = await repo(AssetFiles).findOne({ where: { id: a.locatorId }, select: { id: true, sha: true, mimeType: true, size: true, image: true } });
  if (!f?.image || Number(f.size) > DESCRIBE_MAX_BYTES) return null;
  const bytes = await readStoredBytes(ctx, f.sha);
  const { userLocale } = await import("../forms/service.ts");
  const lang = LANG_NAME[await userLocale(ctx.userId)] ?? "English";
  const { completeOnce } = await import("../engine/complete.ts");
  let r: { text: string; imagesDropped: boolean };
  try {
    r = await completeOnce(
      ctx,
      {
        // i18n-ignore：提示词（给模型看，不是界面文案）
        system: `You write alt text for images used on marketing landing pages. Reply with the alt text only: one plain sentence in ${lang}, at most 120 characters, describing what the image shows (products, people, text in the image). No quotes, no "image of".`,
        user: [
          // i18n-ignore：提示词（给模型看，不是界面文案）
          { type: "text", text: "Write the alt text for this image." },
          { type: "image", data: Buffer.from(bytes).toString("base64"), mimeType: f.mimeType },
        ],
      },
      { source: "image_alt", sourceRef: assetId, maxTokens: 300, timeoutMs: 30_000, requireImages: true },
    );
  } catch {
    return null;
  }
  if (r.imagesDropped) return null;
  const alt = r.text
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^["'“「]+|["'”」]+$/g, "")
    .slice(0, ALT_MAX);
  if (!alt) return null;
  return (await setImageMeta(ctx.workspaceId, assetId, { alt }, { onlyIfEmptyAlt: true })) ? alt : null;
}
