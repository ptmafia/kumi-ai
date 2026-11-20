/**
 * 线框的服务端部分（设计 §5.1、§5.2；照 mastra agents/lpx/wireframe-designer/wireframe-template.ts 与 routes/wireframe-design/routes/sanitize-section.ts）：
 *   - 公共骨架由服务端生成（模型不写 CSS）：v4 格式标记 + 主题块（九个中性色 token + 字体栈）+ body 上的两三个工具类，每份企划都一样；
 *   - 每块 HTML 用 lp-editor-core 校验（和落地页同一份 core，server/landing-pages/core.ts）：恰好一个顶层 <section>、没有脚本 / 事件属性 / 内联样式 /
 *     不允许的响应式前缀等结构错误；存之前做两处确定性修正（sm: → md:；只有文字的元素没写 data-pt-type 时补 text、裸 <button> 补 button）。
 *     不写 data-pt-id（那是编辑器分配的；存进去复制区块时会撞）。占位图（data-pt-placeholder）在线框里是正常的，不算问题。
 */
import { core } from "../landing-pages/core.ts";
import { execUrlInTree } from "../landing-pages/ops.ts";

/** 九个中性色 token（值与 mastra NEUTRAL_TOKENS 逐字一致，编辑器的 migrateNativePalette 用同一套名字） */
export const NEUTRAL_TOKENS: Record<string, string> = {
  "ink-strong": "oklch(13% 0.028 261.692)",
  ink: "oklch(21% 0.034 264.665)",
  "ink-soft": "oklch(37.3% 0.034 259.733)",
  muted: "oklch(55.1% 0.027 264.364)",
  "muted-soft": "oklch(70.7% 0.022 261.325)",
  line: "oklch(87.2% 0.01 258.338)",
  "line-soft": "oklch(92.8% 0.006 264.531)",
  surface: "oklch(96.7% 0.003 264.542)",
  "surface-soft": "oklch(98.5% 0.002 247.839)",
};
const FONT_STACK = "-apple-system, BlinkMacSystemFont, 'Hiragino Kaku Gothic ProN', 'Hiragino Sans', 'PingFang SC', 'Yu Gothic Medium', Meiryo, 'Noto Sans JP', sans-serif";
export const WF_THEME_CSS = `@theme {\n${Object.entries(NEUTRAL_TOKENS)
  .map(([n, v]) => `  --color-${n}: ${v};`)
  .join("\n")}\n  --font-sans: ${FONT_STACK};\n}`;
export const WF_BODY_CLASS = "font-sans leading-[normal] antialiased";

const LANG_ATTR: Record<string, string> = { zh: "zh-CN", en: "en", ja: "ja" };
const escAttr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/** 公共骨架 + 各块（按顺序）拼成一份完整的 v4 文档（导出 HTML、交接给落地页用）；body 为空时就是骨架本身 */
export function wireframeDocument(sections: { html: string }[], o: { lang?: string; title?: string } = {}): string {
  return [
    "<!doctype html>",
    `<html lang="${LANG_ATTR[o.lang ?? ""] ?? "en"}">`,
    "<head>",
    '<meta charset="UTF-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="lpx-format" content="4">',
    ...(o.title ? [`<title>${escAttr(o.title)}</title>`] : []),
    `<style type="text/tailwindcss" data-pt-id="theme">\n${WF_THEME_CSS}\n</style>`,
    "</head>",
    `<body class="${WF_BODY_CLASS}">${sections.map((s) => s.html).join("\n")}</body>`,
    "</html>",
  ].join("\n");
}

/** 行内标签：属于所在文字的一部分，自己不是叶子（mastra INLINE_TAGS） */
const INLINE_TAGS = new Set(["a", "abbr", "b", "bdi", "bdo", "big", "br", "cite", "code", "data", "del", "dfn", "em", "font", "i", "ins", "kbd", "mark", "q", "rp", "rt", "ruby", "s", "samp", "small", "strike", "strong", "sub", "sup", "time", "u", "var", "wbr", "span"]);
/** 只放文字的块级元素：没写 data-pt-type 时补 text */
const TEXT_TAGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6", "p", "li", "dt", "dd", "blockquote", "figcaption", "label", "caption", "th", "td", "summary"]);
/** 线框里不算问题的规则：没有 id（编辑器打开时分配）、占位图没换（线框本来就是占位） */
const IGNORED = new Set(["ID_FORMAT", "ID_DUPLICATE", "ID_CONFLICT", "PLACEHOLDER_UNRESOLVED"]);

export type SectionCheck = { html: string; issues: { rule: string; params?: Record<string, unknown> }[] };

/** 只有文字与行内标签（没有已标类型的子孙、表单控件、按钮、链接以外的块） */
function pureText(el: Element): boolean {
  for (const c of Array.from(el.children)) {
    const tag = c.tagName.toLowerCase();
    if (c.hasAttribute("data-pt-type") || !INLINE_TAGS.has(tag) || tag === "a") return false;
    if (!pureText(c)) return false;
  }
  return (el.textContent ?? "").trim().length > 0;
}

/**
 * 校验一块线框并做确定性修正；issues 为空才能存。
 * 返回的 html 是修正后的那一段（不含 id）。
 */
export function checkWireframeSection(raw: string): SectionCheck {
  const fixed = raw.replace(/(^|[\s"'])sm:/g, "$1md:");
  const doc = core.parse(wireframeDocument([{ html: fixed }]));
  const body = doc.body;
  const roots = Array.from(body.children);
  const issues: SectionCheck["issues"] = [];
  if (roots.length !== 1 || roots[0].tagName.toLowerCase() !== "section") issues.push({ rule: "ONE_SECTION", params: { roots: roots.map((r) => r.tagName.toLowerCase()).join(",") } });
  const root = roots[0];
  if (root) {
    if (!root.hasAttribute("data-pt-type")) root.setAttribute("data-pt-type", "section");
    for (const el of Array.from(root.querySelectorAll("*"))) {
      if (el.hasAttribute("data-pt-type")) continue;
      const tag = el.tagName.toLowerCase();
      if (tag === "button") el.setAttribute("data-pt-type", "button");
      else if (TEXT_TAGS.has(tag) && pureText(el) && !el.closest("button, a, svg")) el.setAttribute("data-pt-type", "text");
    }
  }
  const exec = core.guards.rejectExecutableContent(doc) ?? (execUrlInTree(doc) ? { code: "SCRIPT_FORBIDDEN", params: { attr: "href" } } : null);
  if (exec) issues.push({ rule: exec.code, ...(exec.params ? { params: exec.params as Record<string, unknown> } : {}) });
  const html = root ? root.outerHTML : fixed;
  // 校验在补过 id 的一份副本上做（不存那份）
  const probe = core.parse(wireframeDocument([{ html }]));
  core.normalize(probe);
  for (const i of core.validate(probe).issues) if (i.severity === "error" && !IGNORED.has(i.rule) && !issues.some((x) => x.rule === i.rule)) issues.push({ rule: i.rule, ...(i.params ? { params: i.params as Record<string, unknown> } : {}) });
  return { html, issues };
}
