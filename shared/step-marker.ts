// 工具结果的步骤标记（spec §3.4.1）：after_tool 钩子在每个成功的工具结果前加一个独立的文本块 `[step:<toolCallId>]`，
// 模型据此在 show_card 里引用出处（sources[].stepId、$ref）。这是给模型的约定格式：前端显示、评估、来源核对读结果
// 文本前都先剥掉（与 <references> 块同一种处理）。修改后执行的说明（§3.7.3 第 5 步）也是一个独立的文本块，同样剥掉。

export const stepMarker = (toolCallId: string) => `[step:${toolCallId}]`;
const MARKER = /^\[step:[^\]\s]{1,200}\]$/;
export const isStepMarker = (text: unknown): boolean => typeof text === "string" && MARKER.test(text.trim());

/** 修改后执行时加在结果前的说明（给模型；中文，与其他给模型的固定句子一致） */
// i18n-ignore：给模型看的说明
export const EDIT_NOTE_PREFIX = "用户在确认前修改了参数：";
export const isEditNote = (text: unknown): boolean => typeof text === "string" && text.startsWith(EDIT_NOTE_PREFIX);

type Block = { type?: string; text?: unknown };
/** 去掉内容块里的步骤标记与修改说明（只认独立的文本块，不改工具自己的正文） */
export function stripMarkerBlocks<T extends Block>(content: T[]): T[] {
  return content.filter((b) => !(b && b.type === "text" && (isStepMarker(b.text) || isEditNote(b.text))));
}

/** 工具结果的正文：只取文本块，去掉步骤标记与修改说明 */
export function resultText(content: unknown): string {
  if (!Array.isArray(content)) return typeof content === "string" ? content : "";
  return content
    .filter((b: any) => b && b.type === "text" && !isStepMarker(b.text) && !isEditNote(b.text))
    .map((b: any) => String(b.text ?? ""))
    .join("\n")
    .trim();
}
