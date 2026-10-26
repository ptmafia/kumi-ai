// 学一下的原文（docs/superpowers/specs/2026-10-26-l-design.md §1）：按模型声明的来源取出原文，用来核对每条的原话、算段号、存进资产库。
//   - conversation：这个对话里用户说过的话（粘贴的聊天记录、纪要；server/engine/user-quote.ts sessionUserTexts，不含 Kumi 注入的块）；
//   - attachment：这个会话里的附件（文本类原文、.docx 正文；PDF / 图片读不出文字）；
//   - asset：资产库里的页面 / 文件（按当前用户的权限读，原文就是它，不复制）；
//   - integration：已接集成的读动作读一页（与 sync_context 文档模式同一条：callIntegration + documentText），写动作拒绝。
// 公开网页没有现成的读法（设计 §1），这里不支持。出错一律 CallRefused（原因交给模型，照实告诉用户怎么补）。
import type { ToolContext } from "../engine/tools.ts";
import { CallRefused } from "../engine/approval.ts";
import { ApiError, type Context } from "../store";
import { translate } from "../../shared/i18n/index.ts";
import { maskPersonalText } from "../../shared/pii-text.ts";
import { stripAttachmentsBlock } from "../../shared/attachments.ts";
import { paragraphsOf } from "../../shared/learn.ts";

export type LearnSource =
  | { kind: "conversation" }
  | { kind: "attachment"; id: string }
  | { kind: "asset"; id: string }
  | { kind: "integration"; integration: string; action: string; input?: Record<string, unknown> };

export type SourceText = {
  kind: LearnSource["kind"];
  /** 原话要整句落在其中一段里（对话里是每条用户消息，别的来源是每一段；不跨段拼） */
  texts: string[];
  /** 存进资产库的全文 */
  full: string;
  /** 来源本来就是资产库里的东西：原文就是它 */
  assetId?: string;
  /** 资产 / 附件 / 页面的名字（模型没给材料名时用） */
  name?: string;
};

type Tc = Pick<ToolContext, "ctx" | "sessionId" | "runId" | "userText">;
const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });
const zh = (e: unknown) => (e instanceof ApiError ? translate("zh", e.message, e.params) : e instanceof Error ? e.message : String(e));
/** 原文最多存多少字（够一份几十页的纪要；更长的只核对、只存前面） */
const FULL_MAX_CHARS = 200_000;

export async function sourceTexts(tc: Tc, s: LearnSource): Promise<SourceText> {
  if (!s || typeof s !== "object") throw new CallRefused("source 要写清原文在哪：conversation（对话里粘贴的）、attachment（附件 id）、asset（资产 id）或 integration（已接集成的读动作）。");
  if (s.kind === "conversation") {
    const { sessionUserTexts } = await import("../engine/user-quote.ts");
    const texts = (await sessionUserTexts(tc).catch(() => (tc.userText ? [tc.userText] : []))).map((t) => stripAttachmentsBlock(t).text).filter((t) => t.trim());
    if (!texts.length) throw new CallRefused("这个对话里没有用户粘贴的内容：原文在附件里用 attachment，在资产库里用 asset。");
    // 存档按先后：最长的几条（粘贴的正文）放在前面没意义，原样按出现顺序
    return { kind: "conversation", texts, full: texts.join("\n\n").slice(0, FULL_MAX_CHARS) };
  }
  if (s.kind === "attachment") {
    const { readUpload, isTextLike } = await import("../engine/uploads.ts");
    const { docxText, isDocx } = await import("../engine/docx-text.ts");
    let up: Awaited<ReturnType<typeof readUpload>>;
    try {
      up = await readUpload(tc.ctx, tc.sessionId, String(s.id ?? ""));
    } catch (e) {
      throw new CallRefused(`附件不存在：${zh(e)}。用附件清单里的 id。`);
    }
    const text = isDocx(up.meta) ? docxText(up.bytes) : isTextLike(up.meta) ? up.bytes.toString("utf8") : null;
    if (!text?.trim())
      throw new CallRefused(`「${up.meta.name}」读不出文字（PDF、图片、扫描件这类现在读不了）：请用户把正文复制粘贴过来，或者存成 Word（.docx）/ 文本文件再传。不要调用 save_learnings。`);
    const full = maskPersonalText(text).slice(0, FULL_MAX_CHARS);
    return { kind: "attachment", texts: paragraphsOf(full), full, name: up.meta.name.replace(/\.[^.]+$/, "") };
  }
  if (s.kind === "asset") {
    const { workspaceAsset } = await import("../engine/workspace-assets.ts");
    const { referenceContent } = await import("../engine/references.ts");
    let a: Awaited<ReturnType<typeof workspaceAsset>>;
    try {
      a = await workspaceAsset(tc.ctx, String(s.id ?? ""));
    } catch (e) {
      throw new CallRefused(zh(e));
    }
    const c = await referenceContent(tc.ctx, a);
    if (c.type !== "text" || !c.text.trim()) throw new CallRefused(`「${a.name}」读不出文字：请用户把要学的内容粘贴过来。不要调用 save_learnings。`);
    const full = maskPersonalText(c.text).slice(0, FULL_MAX_CHARS);
    return { kind: "asset", texts: paragraphsOf(full), full, assetId: a.id, name: a.name };
  }
  if (s.kind === "integration") {
    const { integrationOf, documentText } = await import("../ontology/context/tools.ts");
    const { callIntegration, engineMaxResponseBytes } = await import("../integrations/engine.ts");
    let integ: Awaited<ReturnType<typeof integrationOf>>;
    try {
      integ = await integrationOf(tc.ctx, String(s.integration ?? ""));
    } catch (e) {
      throw new CallRefused(zh(e));
    }
    const act = integ.data.actions?.find((x) => x.name === s.action);
    if (!act) throw new CallRefused(`集成「${integ.name}」没有动作「${s.action}」：读页面的动作是 ${(integ.data.actions ?? []).filter((x) => x.effect !== "write").map((x) => x.name).join("、") || "—"}。`);
    if (act.effect === "write") throw new CallRefused(`「${s.action}」是写操作：学一下只用读动作读页面。`);
    const res = await callIntegration(asUser(tc.ctx), integ, act.name, s.input ?? {}, { maxBytes: engineMaxResponseBytes() });
    if (!res.ok) throw new CallRefused(`读「${integ.name}」失败（HTTP ${res.status}）：先确认已连接、页面 id 对；要登录才能看的页面请用户接上后再试，或把正文粘贴过来。`);
    const text = documentText(res.data);
    if (!text.trim()) throw new CallRefused(`「${integ.name}」这一页没读到文字：确认动作返回的是页面内容。`);
    const full = maskPersonalText(text).slice(0, FULL_MAX_CHARS);
    return { kind: "integration", texts: paragraphsOf(full), full, name: full.split("\n")[0].slice(0, 80) };
  }
  throw new CallRefused("source.kind 只能是 conversation、attachment、asset、integration。公开网页现在读不了：请用户把正文粘贴过来。");
}
