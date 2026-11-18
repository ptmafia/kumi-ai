/**
 * 编辑器中间的预览（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §7「编辑器」）：
 *   GET /api/forms/:id/preview-html → { html, rev }
 * 草稿用填写端同一个渲染器画出来（预览模式：不发请求、提交不保存），外加选中协议（runtime/src/editor.ts）。
 * 以 JSON 返回、由前端放进 AssetFrame（只给 allow-scripts 的沙箱）：不在 Kumi 的源下直接渲染这段 HTML。
 * 登录、能查看这份表单即可（查看者也能看预览）。之后的改动由编辑器用 postMessage 推给预览，不再重取。
 */
import { tx, type FormDef, type Locale } from "../../shared/forms/form.ts";
import type { Context } from "../store";
import { EDITOR_JS } from "./runtime.generated.ts";
import { draftOf, loadForm } from "./service.ts";

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** 嵌进 <script type="application/json"> 的 JSON：`<`、行分隔符都转义，撑不破 script 标签 */
const scriptJson = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

/** 预览不需要答卷转发（地址与请求头可能是对方接口的凭据） */
function previewDef(def: FormDef): FormDef {
  const { forward: _forward, ...collect } = def.settings;
  return { ...def, settings: collect as FormDef["settings"] };
}

export function editorPreviewHtml(def: FormDef, locale?: Locale): string {
  const title = tx(def.title, def.defaultLocale, def.defaultLocale) || "Form";
  const config = { def: previewDef(def), ...(locale ? { locale } : {}) };
  return `<!doctype html>
<html lang="${escapeHtml(locale ?? def.defaultLocale)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
</head>
<body>
<div id="app"></div>
<script id="kumi-form-config" type="application/json">${scriptJson(config)}</script>
<script>${EDITOR_JS}</script>
</body>
</html>`;
}

export async function formPreviewHtml(ctx: Context, id: string): Promise<{ html: string; rev: number }> {
  const { row } = await loadForm(ctx, id);
  return { html: editorPreviewHtml(draftOf(row)), rev: row.draftRev };
}
