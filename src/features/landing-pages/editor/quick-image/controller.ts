/**
 * 快捷出图卡片的动作（纯函数，测试可直接调）：画布预览这一步怎么做、应用 / 撤回、什么时候能生成 / 应用、收起时撤掉预览。
 * 画布预览只走包的瞬态预览（previewReplace / clearPreview：不改文档、不进历史），应用是一笔 applyOps（⌘Z 一步）。
 */
import type { LpEditorHandle } from "@ptengine/lp-editor";
import { replaceMedia } from "../editorHost";
import { previewFragment } from "./describe";

type PreviewHandle = Pick<LpEditorHandle, "getHtml" | "previewReplace" | "clearPreview">;

/** 画布上显示哪一张：没选（原图）→ 撤掉预览；选了 → 预览片段；元素收不了片段（带 style 等）→ 撤掉预览、说明看缩略图 */
export function showOnCanvas(handle: PreviewHandle, imageId: string, url: string | null): "original" | "preview" | "unavailable" {
  if (!url) {
    handle.clearPreview();
    return "original";
  }
  const fragment = previewFragment(handle.getHtml(), imageId, url);
  if (!fragment) {
    handle.clearPreview();
    return "unavailable";
  }
  handle.previewReplace(imageId, fragment);
  return "preview";
}

/** 收起卡片（选区变了、Esc、关闭、离开编辑器）：画布回到文档里的样子 */
export const leaveCard = (handle: Pick<LpEditorHandle, "clearPreview">) => handle.clearPreview();

/** 「用这张」：先撤掉预览，再一笔改动换上；返回改动后的历史版本号（撤回时核对） */
export function applyCandidate(handle: LpEditorHandle, imageId: string, url: string): number {
  handle.clearPreview();
  replaceMedia(handle, url, imageId);
  return handle.history().version;
}

/** 提示里的「撤回」：之后没再改过才撤这一步；改过了交给 ⌘Z 一步步撤 */
export function undoApplied(handle: Pick<LpEditorHandle, "history" | "undo">, after: number): "undone" | "changed" {
  if (handle.history().version !== after) return "changed";
  handle.undo();
  return "undone";
}

/** AI 正在改页面（或只能看）时锁定：不能生成、不能应用、不能重试 */
export const canGenerate = (s: { prompt: string; busy: boolean; locked: boolean; imageId: string | null }) => !!s.prompt.trim() && !s.busy && !s.locked && !!s.imageId;
export const canApply = (s: { url: string | null; locked: boolean }) => !!s.url && !s.locked;
