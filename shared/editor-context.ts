/**
 * 编辑器上下文（计划 2026-11-22-ptengine-native Task 20 评审第 1 点）：落地页编辑器的 AI 面板每条消息带上「人现在看的是原版还是 A/B 测试的版本 B」。
 * 前后端共用的纯函数：结构、给模型看的块的生成 / 解析 / 剥离。
 *
 * 前端在发消息的请求里带结构化的 editorContext（不拼进正文）；服务端校验后拼一个只给模型看的块到这条用户消息里
 * （与附件 / 引用同一条路：ToolContext.messageBlocks，回复语言提醒附上用户原话），并记在这次运行上——
 * module_read / module_edit / module_undo 对这一页没写 variant 时按它默认（确定性默认，不猜意图）。
 *   <editor_context page="lp_…" view="b" test="ab_…">…给模型的一句英文说明…</editor_context>
 * 会话里不显示这个块：前端剥掉后按属性在这条消息上显示「在版本 B 里」小标签（原版不显示）。
 * 用户自己打的同名标签在发送时被 scrubEditorContext 去掉，所以消息里出现的块都是服务端写的。
 * 站内触达的弹窗画布（计划 Task 32）同样带：kind onsite_message，view b = 在看 A/B「两版创意」的版本 B（版本 B 在这条自己的创意文档里，不另带测试 id）。
 */
import { z } from "zod";

// i18n-ignore：结构 · 资产 id 的字符集（与语言无关；没命中就是不合规的 id，请求 400）
const assetId = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
export const editorContextSchema = z
  .object({
    module: z.literal("landing_page"),
    /** 落地页（默认）/ 站内触达的创意（弹窗画布） */
    kind: z.literal("onsite_message").optional(),
    assetId,
    view: z.enum(["original", "b"]),
    abTestId: assetId.optional(),
  })
  .strict()
  .refine((v) => v.view === "original" || !!v.abTestId || v.kind === "onsite_message", { message: "view b needs abTestId" });
export type EditorContext = z.infer<typeof editorContextSchema>;

const attr = (s: string) => s.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** 给模型看的块（英文、语言无关的系统说明；用户看不到） */
export function editorContextBlock(c: EditorContext): string {
  const head = `<editor_context page="${attr(c.assetId)}" view="${c.view}"${c.abTestId ? ` test="${attr(c.abTestId)}"` : ""}${c.kind ? ` kind="${c.kind}"` : ""}>`;
  // i18n-ignore：给模型看的说明
  const body =
    c.kind === "onsite_message"
      ? c.view === "b"
        ? `The user is viewing version B of the two-creative A/B test of on-site message ${c.assetId} in the editor. module_read / module_edit / module_undo on it default to version B; pass variant "original" only if the user explicitly asks to change the original.`
        : `The user is viewing the original creative of on-site message ${c.assetId} in the editor. module_read / module_edit / module_undo on it default to the original; pass variant "b" only if the user explicitly asks to change version B.`
      : c.view === "b"
        ? `The user is viewing version B of the A/B test on landing page ${c.assetId} in the editor. module_read / module_edit / module_undo on this page default to version B; pass variant "original" only if the user explicitly asks to change the original.`
        : `The user is viewing the original of landing page ${c.assetId} in the editor. module_read / module_edit / module_undo on this page default to the original${c.abTestId ? `; pass variant "b" only if the user explicitly asks to change version B of the A/B test` : ""}.`;
  return `${head}${body}</editor_context>`;
}

// i18n-ignore：结构 · 服务端写的块（标签与属性，与语言无关；没命中就是这条消息没带编辑器上下文，原文照常显示）
const BLOCK_RE = /(?:\n\n)?<editor_context page="([A-Za-z0-9_-]{1,80})" view="(original|b)"(?: test="([A-Za-z0-9_-]{1,80})")?(?: kind="(onsite_message)")?>[^<]*<\/editor_context>/;

/** 去掉用户自己打的同名标签（完整块与零散的开闭标签） */
export function scrubEditorContext(text: string): string {
  // i18n-ignore：结构 · 标签（没命中就是用户没打这个标签，原文不动）
  return text.replace(/<editor_context\b[^>]*>[^<]*<\/editor_context>\n*/g, "").replace(/<\/?editor_context\b[^>]*>/g, "");
}

/** 剥掉块，返回原文与上下文（没有块时原样返回） */
export function stripEditorContextBlock(text: string): { text: string; editor?: EditorContext } {
  const m = BLOCK_RE.exec(text);
  if (!m) return { text };
  return { text: text.slice(0, m.index) + text.slice(m.index + m[0].length), editor: { module: "landing_page", ...(m[4] ? { kind: "onsite_message" as const } : {}), assetId: m[1], view: m[2] as "original" | "b", ...(m[3] ? { abTestId: m[3] } : {}) } };
}
