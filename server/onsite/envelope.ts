/**
 * 站内触达的创意 → Ptengine 弹窗信封（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 27，检查点 CP-21 / CP-22；设计 §9.6）。
 *
 * 与 Ptengine 可视化编辑器写出的信封同形（backend src/components/engagev5/creative-popup.adapter.ts 的 PopupLayout 与 creativeToPopupLayout，
 * experience 仓库 src/popup-editor/popup/popupExport.ts 的 html / css 规则；夹具测试 tests/onsite-creative.test.ts 对照）：
 * - widgetNodes.html：成品 body 内容外套 `[data-engage-block="engage"]`（遮罩，内联 style）+ `[data-menu-action="insert.popup"]`（位置 / 尺寸 / 盒子样式内联）；
 *   popup:close 翻成 Engage 关闭元素（data-engage-action-close / data-engage-block="button-close"）。
 * - widgetNodes.css：同一条编译链（server/landing-pages/compile.ts compilePopupSource，Tailwind 按用到的 class 现编的子集）；
 *   SDK 的 scopedCSS 会给每条选择器加 `#engage_<popupId>` 前缀，`:root` / `:host` 改写成弹窗根，`@layer` 声明行与 `@property` 删掉、`@layer properties` 拆壳。
 * - widgetNodes.commonStyle 恒为空串（SDK 见它非空就改走 shadow-host 渲染，Ptengine creativesApi.ts 头注）。
 * - widgetSettings：position / showMask / stickyMode / height / hideShadow / clickMaskClosePopup（只在有遮罩时为真）。
 * - 悬浮条与弹窗同一种落法：popupType popup、popupId popup_…、stickyMode float、position pos-sticky-top / bottom——依据是 adapter 的编辑器产物分支
 *   （`fromEditor`：「编辑器产物的吸顶 / 吸底仍是 popup：盒子的 fixed 定位与遮罩都画在 html 里，SDK 按 popup 渲染（stickyMode 'float'）」，
 *   spec「keeps pos-sticky-* as a float popup instead of a stickybar」）。Kumi 的 html 就是自画 fixed 盒子的编辑器产物，4.0 / 5.0 两代都这样落；
 *   只有不带编辑器源文档的历史 AI 创意才走 stickybar + inject（推开页面，v1 不做，设计 §9.3）。
 * - widgetLayout：恒为空串（站内触达只走 4.0；5.0 的编辑器源文档等 PQ-22 / 23 答复、开放 5.0 纯投放后再加）。
 * - 两端各一份（4.0 的 PC / 手机两个 terminal）：手机端用手机的位置与遮罩（shared/onsite/creative.ts frameFor），其余同一份成品。
 *
 * Kumi 自己的改写：Kumi 表单（库组件 kumi-form）写成表单页的 iframe（地址带 onsite=<这条的 id>，CP-22）；图片资产地址换成 Kumi 的公开地址
 * `<公开地址>/o/<这条的 id>/img/<sha>.<扩展名>`（server/onsite/creative.ts handleOnsiteImage 只出登记在这条名下的图）。
 *
 * 发布前检查（shared/onsite/creative.ts OnsiteCheckItem）：信封大小上限（CP-21 常量 128KB）、图片都在 Kumi 公开地址、没有脚本、有关闭动作、
 * 只用弹窗组件集、文字对比度（静态按 class 与主题算）、手机端不许全屏遮罩；弹窗里内嵌表单在 CP-22 验证前只提醒（可改成按钮）。
 */
import { JSDOM } from "jsdom";
import type { Context } from "../store";
import { publicBaseUrl } from "../oauth.ts";
import { compilePopupSource } from "../landing-pages/compile.ts";
import { componentDeps, FORM_COMPONENT_ID, FORM_POPUP_ENTRY } from "../landing-pages/components.ts";
import { core } from "../landing-pages/core.ts";
import { referencedShas } from "../images/service.ts";
import { imageRefsIn } from "../../shared/images.ts";
import {
  CLOSE_SELECTOR,
  ENGAGE_POSITIONS,
  ONSITE_ENVELOPE_MAX_BYTES,
  POPUP_GUTTER,
  POSITION_STICKY_TOP,
  boxRadius,
  boxShadow,
  contrastProblems,
  frameFor,
  hasCloseButton,
  isStickyPosition,
  maskFill,
  maskShown,
  onsiteFormSrc,
  onsiteStructureProblem,
  type OnsiteCheck,
  type OnsiteCheckItem,
  type OnsiteCreativeDoc,
  type OnsiteFrame,
} from "../../shared/onsite/creative.ts";
import type { OnsiteForm } from "../../shared/onsite/schema.ts";

/** popup 级触发条件（Task 28 的规则翻译出来，Task 29 发布时传进来）；不给 = 空占位，同 Ptengine 编辑器产物 */
export type PopupTrigger = { start: unknown[]; stop: unknown[]; frequency?: unknown };

/** 与 Ptengine creative-popup.adapter.ts 的 PopupLayout 同形（顶层 8 个键、widgetSettings、widgetNodes 三个键锁步） */
export type PopupLayout = {
  popupId: string;
  popupName: string;
  popupHasError: boolean;
  popupHasForm: boolean;
  widgetLayout: string;
  widgets: Array<{
    widgetId: string;
    widgetSettings: { position: string; showMask: boolean; stickyMode: string; height: number; hideShadow: string; clickMaskClosePopup?: boolean };
    widgetNodes: { html: string; css: string; commonStyle: string };
    widgetHasForm: boolean;
    widgetHasError: boolean;
  }>;
  trigger: PopupTrigger;
  code: Array<{ type: "css" | "javascript"; code: string }>;
};

export type OnsiteEnvelope = {
  /** Ptengine 的 engageType 与 terminal 里的列表名：两种形式都是 POPUP / popup（编辑器产物，见文件头） */
  engageType: "POPUP";
  popupType: "popup";
  /** PC / 手机两个 terminal 各一份；拼不出成品时为 null（检查里有 COMPILE_FAILED 等阻止项） */
  layouts: { pc: PopupLayout; mobile: PopupLayout } | null;
  /** 两份里较大那一份的 JSON 字节数（与上限比） */
  bytes: number;
  check: OnsiteCheck;
};

/** 弹窗总在页面最上层（同 Ptengine 线上样本的 z-index） */
const Z_TOP = "2147483646";
const escapeAttr = (v: string) => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const styleText = (style: Record<string, string>) =>
  Object.entries(style)
    .map(([k, v]) => `${k}: ${escapeAttr(String(v))}`)
    .join("; ");

/** 盒子：位置 + 尺寸 + 背景 / 圆角 / 内边距 / 阴影，全部内联（SDK 不读位置属性）；同 Ptengine popupExport boxStyle */
function boxStyle(s: OnsiteFrame, device: "pc" | "mobile"): Record<string, string> {
  const style: Record<string, string> = {
    position: "fixed",
    "z-index": Z_TOP,
    "box-sizing": "border-box",
    background: s.bg,
    "border-radius": `${boxRadius(s)}px`,
    padding: `${s.padding}px`,
    "box-shadow": boxShadow(s),
    "max-height": "100vh",
    "overflow-y": "auto",
  };
  if (isStickyPosition(s.position)) {
    style.left = "0";
    style.right = "0";
    style.width = "100%";
    style[s.position === POSITION_STICKY_TOP ? "top" : "bottom"] = "0";
    return style;
  }
  const row = Math.floor(s.position / 3);
  const col = s.position % 3;
  const gutter = `${POPUP_GUTTER}px`;
  style.width = `${device === "mobile" && s.mobileWidth !== null ? s.mobileWidth : s.pcWidth}px`;
  style["max-width"] = `calc(100vw - ${2 * POPUP_GUTTER}px)`;
  if (col === 0) style.left = gutter;
  else if (col === 1) style.left = "50%";
  else style.right = gutter;
  if (row === 0) style.top = gutter;
  else if (row === 1) style.top = "50%";
  else style.bottom = gutter;
  if (col === 1 || row === 1) style.transform = `translate(${col === 1 ? "-50%" : "0"}, ${row === 1 ? "-50%" : "0"})`;
  return style;
}

export function shellHtml(s: OnsiteFrame, device: "pc" | "mobile", content: string): string {
  const mask = maskShown(s) ? styleText({ position: "fixed", top: "0", right: "0", bottom: "0", left: "0", "z-index": Z_TOP, "background-color": maskFill(s) }) : "";
  return `<div data-engage-block="engage"${mask ? ` style="${mask}"` : ""}><div data-menu-action="insert.popup" style="${styleText(boxStyle(s, device))}">${content}</div></div>`;
}

/** 拆掉 `@layer properties { @supports (…) { 规则 } }` 的两层外壳（同 Ptengine unwrapPropertiesLayer） */
function unwrapPropertiesLayer(css: string): string {
  const head = "@layer properties {";
  let start = css.indexOf(head);
  while (start !== -1) {
    let depth = 0;
    let end = start + head.length - 1;
    for (; end < css.length; end += 1) {
      if (css[end] === "{") depth += 1;
      else if (css[end] === "}" && --depth === 0) break;
    }
    let body = css.slice(start + head.length, end).trim();
    if (body.startsWith("@supports")) body = body.slice(body.indexOf("{") + 1, body.lastIndexOf("}")).trim();
    css = css.slice(0, start) + body + css.slice(end + 1);
    start = css.indexOf(head, start + body.length);
  }
  return css;
}

/** 同 Ptengine rewritePopupCss：scopedCSS 加前缀后 :root / :host / html 永远匹配不到，改写成弹窗根 */
export function rewritePopupCss(css: string): string {
  return unwrapPropertiesLayer(css)
    .replace(/@layer[^{;]*;\s*/g, "")
    .replace(/@property\s+[^{]+\{[^}]*\}\s*/g, "")
    // i18n-ignore：结构 · CSS 选择器 :root / :host / html（与语言无关；没命中就是没有这类选择器，原样不改）
    .replace(/(^|[}\s])(?::root,\s*:host|html,\s*:host|:root|:host)\s*\{/g, '$1[data-engage-block="engage"] {');
}

/** 「关闭弹窗」动作 → Engage 关闭元素（同 Ptengine rewriteCloseButtons） */
function rewriteCloseButtons(root: Element): void {
  for (const el of Array.from(root.querySelectorAll(CLOSE_SELECTOR))) {
    el.removeAttribute("data-pt-href");
    el.removeAttribute("data-pt-target");
    el.removeAttribute("href");
    el.removeAttribute("target");
    el.setAttribute("data-silex-type", "text-element");
    el.setAttribute("data-engage-action-close", "true");
    el.setAttribute("data-engage-block", "button-close");
  }
}

/** 表单页 iframe 的高度：标题 + 每道题 + 提交（内嵌页不跟着内容长高：没有宿主脚本） */
const formHeight = (questions: number) => Math.min(640, Math.max(240, 120 + 88 * Math.max(1, questions)));

const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });
const seedOf = (id: string) => id.replace(/^onsite_message_/, "").slice(0, 16);

/**
 * 编译一份创意：成品 + 两端信封 + 发布前检查。只读（不写库、不调 Ptengine）；按调用者的可见性取表单。
 * o.trigger：Task 29 发布时传 Task 28 规则翻出的触发条件。
 */
export async function buildEnvelope(
  ctx: Context,
  id: string,
  doc: OnsiteCreativeDoc,
  o: { rev: number; name: string; form: OnsiteForm; trigger?: PopupTrigger; base?: string },
): Promise<OnsiteEnvelope> {
  const base = (o.base ?? publicBaseUrl()).replace(/\/+$/, "");
  const frame = doc.envelope;
  const sticky = isStickyPosition(frame.position);
  const items: OnsiteCheckItem[] = [];
  const block = (rule: string, extra: Omit<OnsiteCheckItem, "rule" | "severity"> = {}) => items.push({ rule, severity: "block", ...extra });
  const warn = (rule: string, extra: Omit<OnsiteCheckItem, "rule" | "severity"> = {}) => items.push({ rule, severity: "warn", ...extra });

  const srcDoc = core.parse(doc.source);
  if (!hasCloseButton(srcDoc.body)) block("ONSITE_CLOSE_MISSING");
  const structure = onsiteStructureProblem(srcDoc);
  if (structure) block(structure.rule, { ...(structure.ptId ? { ptId: structure.ptId } : {}), params: { what: structure.what } });
  if (!sticky && frame.mobileMask) block("ONSITE_MOBILE_MASK");
  for (const p of contrastProblems(srcDoc, frame.bg)) warn("ONSITE_CONTRAST", { ptId: p.ptId, params: { ratio: p.ratio, min: p.min, text: p.text, fg: p.fg, bg: p.bg } });

  const deps = await componentDeps(asUser(ctx), doc.source, base);
  deps.catalog = { ...deps.catalog, [FORM_COMPONENT_ID]: FORM_POPUP_ENTRY };
  const c = await compilePopupSource(doc.source, deps);
  for (const i of c.issues) if (i.blocking) block(i.rule, { ...(i.ptId ? { ptId: i.ptId } : {}), ...(i.params ? { params: i.params as Record<string, string | number> } : {}) });
  // 两种形式都按编辑器产物落：popup + stickyMode float（盒子的 fixed 定位与遮罩都画在 html 里），同 Ptengine creative-popup.adapter.ts 的 fromEditor 分支
  const engageType = "POPUP" as const;
  const popupType = "popup" as const;
  const done = (layouts: OnsiteEnvelope["layouts"], bytes: number): OnsiteEnvelope => ({ engageType, popupType, layouts, bytes, check: { rev: o.rev, items: dedupe(items), bytes, max: ONSITE_ENVELOPE_MAX_BYTES } });
  if (!c.html) return done(null, 0);

  const dom = new JSDOM(c.html);
  const body = dom.window.document.body;
  rewriteCloseButtons(body);
  // 脚本：成品里不该有（弹窗组件集里没有带脚本的组件；Kumi 表单的弹窗目录项不带脚本）
  // 兜底：编出来的成品里再查一遍可执行地址（javascript: / vbscript: / data:text/html，与保存时同一条 execUrlInTree）
  const { execUrlInTree } = await import("../landing-pages/ops.ts");
  if (c.js.trim() || body.querySelector("script") || execUrlInTree(body) || Array.from(body.querySelectorAll("*")).some((el) => Array.from(el.attributes).some((a) => /^on/i.test(a.name)))) block("ONSITE_SCRIPT");
  // Kumi 表单 → 表单页 iframe（带这条站内触达的 id）
  const { Forms } = await import("../db/entities.ts");
  const { repo } = await import("../db/data-source.ts");
  let hasForm = false;
  for (const el of Array.from(body.querySelectorAll(".kumi-form-embed"))) {
    const code = el.getAttribute("data-form");
    if (!code) continue;
    hasForm = true;
    let questions = 3;
    let title = "";
    const row = await repo(Forms).findOne({ where: { code, workspaceId: ctx.workspaceId } });
    if (row) {
      const { publishedDef } = await import("../forms/service.ts");
      const { allQuestions, tx } = await import("../../shared/forms/form.ts");
      const pub = await publishedDef(row).catch(() => null);
      if (pub) {
        questions = allQuestions(pub.def).length;
        title = tx(pub.def.title, pub.def.defaultLocale, pub.def.defaultLocale);
      }
    }
    const frameEl = dom.window.document.createElement("iframe");
    frameEl.setAttribute("src", onsiteFormSrc(base, code, id));
    frameEl.setAttribute("title", title || "Form");
    frameEl.setAttribute("loading", "lazy");
    frameEl.setAttribute("style", `display: block; width: 100%; height: ${formHeight(questions)}px; border: 0`);
    el.replaceChildren(frameEl);
  }
  if (hasForm) warn("ONSITE_FORM_IFRAME");
  // 图片：资产库地址 → Kumi 公开地址（要登记在这条名下）；别的外链一律拦
  const have = await referencedShas(ctx.workspaceId, id);
  const publicImg = (sha: string, ext: string) => `${base}/o/${encodeURIComponent(id)}/img/${sha}.${ext}`;
  let html = body.innerHTML.trim();
  let css = c.css;
  for (const r of imageRefsIn(`${html}\n${css}`)) if (!have.has(r.sha)) block("ONSITE_IMAGE_NOT_PUBLIC", { params: { file: `${r.sha}.${r.ext}` } });
  // i18n-ignore：结构 · 图片资产地址（与语言无关；没命中就是没有引用资产库图片，不改写）
  const REF = /(?:https?:\/\/[^\s"'()<>]*?)?\/api\/files\/[A-Za-z0-9_-]{1,80}\/([a-f0-9]{64})\.(png|jpg|gif|webp|avif)/g;
  html = html.replace(REF, (_m, sha: string, ext: string) => publicImg(sha, ext));
  css = css.replace(REF, (_m, sha: string, ext: string) => publicImg(sha, ext));
  const kumiImg = `${base}/o/`;
  const check = new JSDOM(`<body>${html}</body>`).window.document;
  // 访客那边能加载的图只有 Kumi 的公开地址（与 data:image）：http(s)、协议相对（//…）、相对路径都算外链；src 与 srcset 的每个候选都看
  const publicOk = (u: string) => u.startsWith(kumiImg) || u.startsWith("data:image/");
  for (const el of Array.from(check.querySelectorAll("img, source"))) {
    const urls = [el.getAttribute("src") ?? "", ...(el.getAttribute("srcset") ?? "").split(",").map((c) => c.trim().split(/\s+/)[0] ?? "")].map((u) => u.trim()).filter(Boolean);
    const bad = urls.find((u) => !publicOk(u));
    if (bad) block("ONSITE_IMAGE_NOT_PUBLIC", { ...(el.closest("[data-pt-id]")?.getAttribute("data-pt-id") ? { ptId: el.closest("[data-pt-id]")!.getAttribute("data-pt-id")! } : {}), params: { file: bad.slice(0, 200) } });
  }
  // CSS 里的图：样式表、页面里的 <style>、每个元素的内联 style 都看——url() 只收 Kumi 公开地址、data:image 与页内引用（#…），@import 一律拦（会从别处拉整份样式）
  const cssSources: { text: string; ptId?: string }[] = [
    { text: css },
    ...Array.from(check.querySelectorAll("style")).map((el) => ({ text: el.textContent ?? "" })),
    ...Array.from(check.querySelectorAll("[style]")).map((el) => ({ text: el.getAttribute("style") ?? "", ptId: el.closest("[data-pt-id]")?.getAttribute("data-pt-id") ?? undefined })),
  ];
  for (const src of cssSources) {
    const where = src.ptId ? { ptId: src.ptId } : {};
    const text = cssUnescape(src.text);
    // i18n-ignore：结构 · CSS @import（与语言无关）
    if (/@import\b/i.test(text)) block("ONSITE_IMAGE_NOT_PUBLIC", { ...where, params: { file: "@import" } });
    // i18n-ignore：结构 · CSS url()（与语言无关；没命中就是没有背景图）
    for (const m of text.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/gi)) {
      const u = m[2]!.trim();
      if (u && !publicOk(u) && !u.startsWith("#")) block("ONSITE_IMAGE_NOT_PUBLIC", { ...where, params: { file: u.slice(0, 200) } });
    }
    // i18n-ignore：结构 · CSS image-set() 里直接写字符串的地址（不经 url()）
    for (const m of text.matchAll(/image-set\(([^)]*)\)/gi))
      // i18n-ignore：结构 · CSS 带引号的字符串
      for (const q of m[1]!.matchAll(/(['"])(.*?)\1/g)) if (q[2]!.trim() && !publicOk(q[2]!.trim())) block("ONSITE_IMAGE_NOT_PUBLIC", { ...where, params: { file: q[2]!.trim().slice(0, 200) } });
  }

  const css2 = rewritePopupCss(css);
  const seed = seedOf(id);
  const layoutFor = (device: "pc" | "mobile"): PopupLayout => {
    const s = frameFor(frame, device);
    const showMask = maskShown(s);
    return {
      popupId: `${popupType}_${seed}`,
      popupName: o.name.trim().slice(0, 200) || "Kumi",
      popupHasError: false,
      popupHasForm: false,
      widgetLayout: "",
      widgets: [
        {
          widgetId: `pt_${seed}`,
          widgetSettings: { position: ENGAGE_POSITIONS[s.position]!, showMask, stickyMode: "float", height: 0, hideShadow: "show", clickMaskClosePopup: showMask && s.maskCloseOnClick },
          widgetNodes: { html: shellHtml(s, device, html), css: css2, commonStyle: "" },
          widgetHasForm: false,
          widgetHasError: false,
        },
      ],
      trigger: o.trigger ?? { start: [], stop: [] },
      code: [
        { type: "css", code: "" },
        { type: "javascript", code: "" },
      ],
    };
  };
  const layouts = { pc: layoutFor("pc"), mobile: layoutFor("mobile") };
  const bytes = Math.max(Buffer.byteLength(JSON.stringify(layouts.pc)), Buffer.byteLength(JSON.stringify(layouts.mobile)));
  if (bytes > ONSITE_ENVELOPE_MAX_BYTES) block("ONSITE_TOO_LARGE", { params: { bytes, max: ONSITE_ENVELOPE_MAX_BYTES } });
  return done(layouts, bytes);
}

/** 同一规则同一处只报一次 */
function dedupe(items: OnsiteCheckItem[]): OnsiteCheckItem[] {
  const seen = new Set<string>();
  return items.filter((i) => {
    const k = `${i.rule}\n${i.ptId ?? ""}\n${JSON.stringify(i.params ?? {})}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** CSS 转义还原（\75 rl( → url(、\@import 之类），检查按还原后的文本看，转义绕不过去 */
function cssUnescape(text: string): string {
  // i18n-ignore：结构 · CSS 转义（十六进制 1–6 位可带一个空白 / 单个字符），与语言无关
  return text.replace(/\\([0-9a-f]{1,6})\s?|\\(.)/gi, (_m, hex: string | undefined, ch: string | undefined) => {
    if (hex) {
      const cp = parseInt(hex, 16);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "\ufffd";
    }
    return ch ?? "";
  });
}
