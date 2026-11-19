/**
 * 编辑器中间的预览（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §7「编辑器」）：
 *   GET /api/forms/:id/preview-html → { html, rev }
 *   GET /api/forms/:id/preview-image?url= → { dataUrl }（草稿里用到的 https 图片，见 formPreviewImage）
 * 草稿用填写端同一个渲染器画出来（预览模式：不发请求、提交不保存），外加选中协议（runtime/src/editor.ts）。
 * 以 JSON 返回、由前端放进 AssetFrame（只给 allow-scripts 的沙箱）：不在 Kumi 的源下直接渲染这段 HTML。
 * 登录、能查看这份表单即可（查看者也能看预览）。之后的改动由编辑器用 postMessage 推给预览，不再重取。
 */
import { tx, type FormDef, type Locale } from "../../shared/forms/form.ts";
import { fail, type Context } from "../store";
import { EDITOR_JS } from "./runtime.generated.ts";
import { draftOf, loadForm } from "./service.ts";

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** 嵌进 <script type="application/json"> 的 JSON：`<`、行分隔符都转义，撑不破 script 标签 */
const scriptJson = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

/**
 * 预览不需要答卷转发（地址与请求头可能是对方接口的凭据）和推送到 Shopify 的配置；外链图片先拿掉（预览帧画不了，编辑器随后推来换成 data: 的版本）
 */
function previewDef(def: FormDef): FormDef {
  const { forward: _forward, shopify: _shopify, ...collect } = def.settings;
  const d = structuredClone({ ...def, settings: collect as FormDef["settings"] });
  for (const s of d.steps) for (const it of s.items) if (it.kind === "question" && "options" in it) for (const o of it.options) delete o.image;
  if (d.welcome) d.welcome.image = null;
  for (const e of d.endings) e.image = null;
  return d;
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

const IMAGE_MAX = 3 * 1024 * 1024;
// i18n-ignore：结构（MIME 类型，不是自然语言）；没命中 = 当作不是图片拒收（415）
const IMAGE_TYPES = /^image\/(png|jpe?g|gif|webp|avif|svg\+xml)$/i;

/**
 * GET /api/forms/:id/preview-image?url=<https 地址> → { dataUrl }
 * 预览帧（沙箱 srcdoc）继承主应用的 img-src（'self' data: blob:），外链图片画不出来：编辑器把草稿里用到的 https 图片换成 data: 地址再推给预览。
 * 只取这份草稿里真的写着的地址（不是通用代理）；走 safeFetch（不连内网、不跟随跳转）；只收图片类型、最多 3MB。能查看这份表单即可。
 */
export async function formPreviewImage(ctx: Context, id: string, url: string): Promise<{ dataUrl: string }> {
  const { row } = await loadForm(ctx, id);
  if (!/^https:\/\/\S+$/i.test(url) || url.length > 2000) fail(400, "只支持 https 开头的图片地址");
  if (!row.draft.includes(JSON.stringify(url).slice(1, -1))) fail(400, "这份表单里没有这张图片");
  const { safeFetch } = await import("../network.ts");
  const res = await safeFetch(url, { timeoutMs: 15_000, headers: { accept: "image/*" } }).catch(() => null);
  if (!res || !res.ok || !res.body) fail(502, "图片没取到");
  const type = (res.headers.get("content-type") ?? "").split(";")[0]!.trim();
  if (!IMAGE_TYPES.test(type)) fail(415, "这个地址不是图片");
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > IMAGE_MAX) {
      await reader.cancel();
      fail(413, "图片超过 3MB，预览里先不显示");
    }
    chunks.push(value);
  }
  return { dataUrl: `data:${type};base64,${Buffer.concat(chunks).toString("base64")}` };
}
