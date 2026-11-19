/**
 * 落地页编辑器里要写进页面的 Tailwind 取值（src/features/landing-pages/editor 用）：这些是落地页自己的样式，不是 Kumi 界面的样式，
 * 放在 shared 里（界面代码的设计规范检查 tests/design-lint.test.ts 只管 src 里 Kumi 自己的界面）。
 *   - INSPECTOR_SECTIONS / SECTION_PROPS：样式页签的控件组（编辑器包的 InspectorSection）与每组放哪些属性；
 *   - HOVER_EFFECTS 等：动画页签的效果取值（编辑器包的 PhaseSpec.effect）；
 *   - RTE_FONT_SIZES：富文本工具条的字号档；
 *   - KUMI_FORM_CANVAS_CSS：Kumi 表单组件在画布里的静态预览样式（跑在组件沙箱里）。
 */
export const INSPECTOR_SECTIONS = ["text", "media", "layout", "fill-border", "size", "section-background"] as const;
export type InspectorSectionId = (typeof INSPECTOR_SECTIONS)[number];

export const SECTION_PROPS: Record<InspectorSectionId, string[]> = {
  text: ["font-family", "font-size", "font-weight", "line-height", "letter-spacing", "color", "text-align"],
  media: ["object-fit", "aspect-ratio"],
  layout: ["gap", "justify-content", "align-items", "padding-x", "padding-y"],
  "fill-border": ["background", "border-width", "border-color", "border-radius", "box-shadow", "opacity"],
  size: ["width", "max-width", "height", "min-height", "margin"],
  "section-background": ["background", "padding-y", "min-height"],
};

export const ENTRANCE_EFFECTS = ["fade", "slide-up", "slide-down", "slide-left", "slide-right", "zoom"] as const;
export const EMPHASIS_EFFECTS = ["scale", "shake", "flash", "heartbeat"] as const;
export const LOOP_EFFECTS = ["float-y", "float-x", "scale", "rotate"] as const;
export const HOVER_EFFECTS = ["grow", "lift", "shadow", "bright"] as const;

export const RTE_FONT_SIZES = ["text-xs", "text-sm", "text-base", "text-lg", "text-xl", "text-2xl", "text-3xl", "text-4xl", "text-5xl", "text-6xl"];

export const KUMI_FORM_CANVAS_CSS = [
  ".kumi-form-embed{min-height:160px;font-family:system-ui,-apple-system,sans-serif;color:#1f2933}",
  ".kf-card{border:1px solid #e3e5e8;border-radius:10px;padding:20px;background:#fff}",
  ".kf-title{font-size:18px;font-weight:600;margin-bottom:14px}",
  ".kf-q{margin-bottom:12px}.kf-label{font-size:13px;margin-bottom:6px}",
  ".kf-input{height:34px;border:1px solid #d5d8dc;border-radius:6px;background:#fafbfb}",
  ".kf-btn{margin-top:6px;height:38px;border-radius:6px;background:#1f2933;color:#fff;font-size:14px;display:flex;align-items:center;justify-content:center}",
  ".kf-note{margin-top:10px;font-size:12px;color:#8a6d1d}",
  ".kf-empty{min-height:160px;display:flex;align-items:center;justify-content:center;text-align:center;padding:16px;border:1px dashed #c9cdd2;border-radius:10px;font-size:13px;color:#5f6b76;background:#f7f8f9}",
].join("");
