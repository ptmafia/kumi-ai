/**
 * 会话里 @ 资产（引用）：用户消息末尾的引用块（server/engine/references.ts 的 referencesBlock 生成）前后端共用的解析。
 * 纯函数，不依赖 node / 浏览器 API。
 *
 * 用户消息正文 = 用户原文 + "\n\n<references>…</references>"（有引用时）+ "\n\n<attachments>…</attachments>"（有附件时）。
 * 先剥附件块（shared/attachments.ts），再剥引用块。
 */
import { stripEditorContextBlock, type EditorContext } from "./editor-context.ts";
import { stripAttachmentsBlock, type AttachmentRef } from "./attachments";
import { stripSyncDoneBlock, type SyncDoneInfo } from "./sync-done";
import { stripCardActionBlock, type CardActionBlock } from "./card-action";
import { stripAppMessageBlock, type AppMessageSource } from "./app-message";
import { stripReviewResultBlock, type ReviewResultBlock } from "./reviews";
import { stripMentionBlock, type MentionRef } from "./mention";

/** 能被引用的资产类型：内容类（页面、文件、消息）、数据表（docs/superpowers/specs/2026-10-09-app-tables-design.md §7）与目录（一组内容的范围） */
export const REFERENCE_KINDS = ["page", "file", "message", "table", "folder"] as const;
export type ReferenceKind = (typeof REFERENCE_KINDS)[number];
export const isReferenceKind = (k: unknown): k is ReferenceKind => (REFERENCE_KINDS as readonly unknown[]).includes(k);

/** 一条消息最多引用几项 */
export const REFERENCE_MAX_COUNT = 10;

export type ReferenceRef = { id: string; kind: ReferenceKind; name: string };

const BLOCK_START = "\n\n<references>\n";
const BLOCK_END = "</references>";
const unattr = (s: string) => s.replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");

/** 从（已剥掉附件块的）用户消息正文里剥掉引用块，返回用户原文与引用清单。 */
export function stripReferencesBlock(text: string): { text: string; refs: ReferenceRef[] } {
  const i = text.lastIndexOf(BLOCK_START);
  if (i < 0 || !text.trimEnd().endsWith(BLOCK_END)) return { text, refs: [] };
  const block = text.slice(i + 2);
  const refs: ReferenceRef[] = [];
  const seen = new Set<string>();
  const re = /^<ref id="([A-Za-z0-9_-]{1,64})" kind="([a-z]+)" name="([^"]*)"/gm;
  for (const m of block.matchAll(re)) {
    if (seen.has(m[1]) || !isReferenceKind(m[2])) continue;
    seen.add(m[1]);
    refs.push({ id: m[1], kind: m[2], name: unattr(m[3]) });
  }
  return { text: text.slice(0, i), refs };
}

/** 用户消息正文 → 用户原文 + 附件 + 引用 + 卡片动作（shared/card-action.ts）+ 应用界面的来源（shared/app-message.ts）+ 评审结论（shared/reviews.ts）+ 点名的 Agent（shared/mention.ts） */
export function splitUserContent(content: string): { text: string; files: AttachmentRef[]; refs: ReferenceRef[]; cardAction?: CardActionBlock; appMessage?: AppMessageSource; reviewResult?: ReviewResultBlock; mention?: MentionRef; syncDone?: SyncDoneInfo; editor?: EditorContext } {
  // 回填完接着回答（shared/sync-done.ts）：块在最末尾，先剥
  const sd = stripSyncDoneBlock(content);
  const a = stripAttachmentsBlock(sd.text);
  const r = stripReferencesBlock(a.text);
  // 编辑器上下文（shared/editor-context.ts）：服务端拼在引用块之前
  const ec = stripEditorContextBlock(r.text);
  // 评审结论写回会话（shared/reviews.ts）、应用界面发来的消息（shared/app-message.ts）、卡片动作：都是消息末尾的 JSON 块，不会同时出现
  const v = stripReviewResultBlock(ec.text);
  const am = stripAppMessageBlock(v.text);
  const c = stripCardActionBlock(am.text);
  const m = stripMentionBlock(c.text);
  return { text: m.text, files: a.files, refs: r.refs, ...(c.action ? { cardAction: c.action } : {}), ...(am.source ? { appMessage: am.source } : {}), ...(v.result ? { reviewResult: v.result } : {}), ...(m.mention ? { mention: m.mention } : {}), ...(sd.info ? { syncDone: sd.info } : {}), ...(ec.editor ? { editor: ec.editor } : {}) };
}
