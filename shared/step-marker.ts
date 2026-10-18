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

// ---------------------------------------------------------------- 短步骤编号（feat/card-speed，OpenUI 调研第 1 项）
// 给模型看的编号不用真实调用号（call_01a11b99… 这类 30 多个字符，卡片里每个 $ref 都要抄一遍，也容易抄成相邻的另一次），
// 改用一个会话内按工具结果先后分配的短编号 s1、s2…：唯一、稳定（写在结果开头的步骤标记里，重启后从会话记录还原），
// 能映射回真实调用号（server/engine/step-ids.ts）。卡片、评审收到的编号先换回真实调用号再核对、保存，审计和界面照旧用真实调用号；
// 长编号作为输入照样认。

const SHORT = /^s[1-9]\d{0,6}$/;
/** 短步骤编号的写法（s1、s23） */
export const isShortStepId = (id: unknown): id is string => typeof id === "string" && SHORT.test(id);
export const shortStepId = (n: number) => `s${n}`;
/** 短编号的序号（s12 → 12）；不是短编号时 0 */
export const shortStepNumber = (id: string): number => (isShortStepId(id) ? Number(id.slice(1)) : 0);

/** 一条工具结果开头的步骤标记里的编号（只认独立的文本块 [step:x]）；没有时 undefined */
export function markerIdOf(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined;
  for (const b of content as Block[]) if (b && b.type === "text" && isStepMarker(b.text)) return String(b.text).trim().slice(6, -1);
  return undefined;
}

/**
 * 文字里出现的真实调用号换成短编号（给模型看的说明、退回原因：卡片按真实调用号核对，模型看到的是它认识的短编号）。
 * pairs：真实调用号 → 短编号。只换完整的编号（前后不是字母、数字、_、-），长的先换
 */
export function shortenIds(text: string, pairs: Iterable<readonly [string, string]>): string {
  let out = text;
  const list = [...pairs].filter(([long, short]) => long && long !== short && out.includes(long)).sort((a, b) => b[0].length - a[0].length);
  for (const [long, short] of list) out = out.replace(new RegExp(`(?<![A-Za-z0-9_-])${long.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9_-])`, "g"), short);
  return out;
}
