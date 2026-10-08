/**
 * 用户消息里的附件清单块（server/engine/uploads.ts 的 attachmentsBlock 生成）：前后端共用的解析与格式化。
 * 纯函数，不依赖 node / 浏览器 API。
 */
export type AttachmentRef = { id: string; name: string; mimeType: string; size: number };

const BLOCK_START = "\n\n<attachments>\n";
const unattr = (s: string) => s.replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");

/** 从用户消息正文里剥掉附件块，返回用户原文与附件清单。 */
export function stripAttachmentsBlock(text: string): { text: string; files: AttachmentRef[] } {
  const i = text.lastIndexOf(BLOCK_START);
  if (i < 0 || !text.trimEnd().endsWith("</attachments>")) return { text, files: [] };
  const block = text.slice(i + 2);
  const files: AttachmentRef[] = [];
  const seen = new Set<string>();
  const re = /^<file id="(up_[a-f0-9]{20})" name="([^"]*)" type="([^"]*)" size="(\d+)"/gm;
  for (const m of block.matchAll(re)) {
    if (seen.has(m[1])) continue;
    seen.add(m[1]);
    files.push({ id: m[1], name: unattr(m[2]), mimeType: unattr(m[3]), size: Number(m[4]) });
  }
  return { text: text.slice(0, i), files };
}

export function formatBytes(n: number): string {
  return n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** 浏览器里能直接显示缩略图的位图类型（与服务端只内联这几种的规则一致；svg 等可执行内容不算） */
export const PREVIEW_IMAGE_TYPES: ReadonlySet<string> = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
export const isPreviewImage = (mimeType: string) => PREVIEW_IMAGE_TYPES.has(mimeType.toLowerCase());
