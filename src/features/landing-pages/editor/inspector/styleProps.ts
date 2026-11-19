/**
 * 样式页签的属性表（参照 frontend-base style-panel/styleProperties.ts）：一张表驱动全部单项控件。
 * name 是 lp-editor 的面板属性名；prefix 是任意值 `<prefix>[<值>]` 与主题色 `<prefix><token>` 共用的前缀；steps 是建议档位
 * （最终能不能编译由包判，PANEL_VALUE_INVALID 时提示）；unit：只填数字时补的单位。
 */
import type { FontFamilyView, InspectorSection } from "@ptengine/lp-editor";
import { t } from "@/lib/i18n";
import { INSPECTOR_SECTIONS, SECTION_PROPS } from "../../../../../shared/landing-pages/editorStyle.ts";

export type StyleKind = "steps" | "choice" | "color";
export type StyleProp = { name: string; label: string; kind: StyleKind; prefix: string; steps: { cls: string; label: string }[]; unit?: "px"; fraction?: boolean };

const scale = (prefix: string, values: string[]) => values.map((v) => ({ cls: `${prefix}${v}`, label: v }));
const SPACING = ["0", "1", "2", "3", "4", "6", "8", "10", "12", "16", "20", "24"];

/** fonts：本页字体（左栏「字体」加的），出现在字体下拉里（class font-<token>） */
export function styleProps(fonts: FontFamilyView[] = []): Record<string, StyleProp> {
  const steps = (name: string, label: string, prefix: string, list: { cls: string; label: string }[], unit?: "px"): StyleProp => ({ name, label, kind: "steps", prefix, steps: list, unit });
  const choice = (name: string, label: string, prefix: string, list: { cls: string; label: string }[]): StyleProp => ({ name, label, kind: "choice", prefix, steps: list });
  const color = (name: string, label: string, prefix: string): StyleProp => ({ name, label, kind: "color", prefix, steps: [] });
  return {
    "font-family": choice("font-family", t("字体"), "font-", [
      { cls: "font-sans", label: t("无衬线") },
      { cls: "font-serif", label: t("衬线") },
      { cls: "font-mono", label: t("等宽") },
      ...fonts.map((f) => ({ cls: `font-${f.token}`, label: f.family })),
    ]),
    "font-size": steps("font-size", t("字号"), "text-", scale("text-", ["xs", "sm", "base", "lg", "xl", "2xl", "3xl", "4xl", "5xl", "6xl", "7xl", "8xl"]), "px"),
    "font-weight": choice("font-weight", t("字重"), "font-", [
      { cls: "font-light", label: "300" },
      { cls: "font-normal", label: "400" },
      { cls: "font-medium", label: "500" },
      { cls: "font-semibold", label: "600" },
      { cls: "font-bold", label: "700" },
      { cls: "font-extrabold", label: "800" },
      { cls: "font-black", label: "900" },
    ]),
    "line-height": steps("line-height", t("行高"), "leading-", scale("leading-", ["none", "tight", "snug", "normal", "relaxed", "loose"])),
    "letter-spacing": steps("letter-spacing", t("字间距"), "tracking-", scale("tracking-", ["tighter", "tight", "normal", "wide", "wider", "widest"]), "px"),
    color: color("color", t("文字颜色"), "text-"),
    "text-align": choice("text-align", t("对齐"), "text-", [
      { cls: "text-left", label: t("左") },
      { cls: "text-center", label: t("中") },
      { cls: "text-right", label: t("右") },
      { cls: "text-justify", label: t("两端") },
    ]),
    background: color("background", t("背景色"), "bg-"),
    "border-radius": steps("border-radius", t("圆角"), "rounded-", [{ cls: "rounded-none", label: "0" }, ...scale("rounded-", ["sm", "md", "lg", "xl", "2xl", "3xl", "full"])], "px"),
    "border-width": steps("border-width", t("边框粗细"), "border-", [{ cls: "border-0", label: "0" }, { cls: "border", label: "1" }, ...scale("border-", ["2", "4", "8"])], "px"),
    "border-color": color("border-color", t("边框颜色"), "border-"),
    "box-shadow": choice("box-shadow", t("阴影"), "shadow-", [{ cls: "shadow-none", label: t("无") }, ...scale("shadow-", ["sm", "md", "lg", "xl", "2xl"])]),
    opacity: { name: "opacity", label: t("不透明度"), kind: "steps", prefix: "opacity-", steps: scale("opacity-", ["0", "25", "50", "75", "90", "100"]), fraction: true },
    width: steps("width", t("宽度"), "w-", [...scale("w-", ["full", "auto", "1/2", "1/3", "2/3", "fit"])], "px"),
    "max-width": steps("max-width", t("最大宽度"), "max-w-", scale("max-w-", ["none", "sm", "md", "lg", "xl", "2xl", "3xl", "4xl", "5xl", "6xl", "7xl", "full"]), "px"),
    height: steps("height", t("高度"), "h-", scale("h-", ["auto", "full", "screen"]), "px"),
    "min-height": steps("min-height", t("最小高度"), "min-h-", scale("min-h-", ["0", "screen"]), "px"),
    padding: steps("padding", t("内边距"), "p-", scale("p-", SPACING), "px"),
    "padding-x": steps("padding-x", t("左右内边距"), "px-", scale("px-", SPACING), "px"),
    "padding-y": steps("padding-y", t("上下内边距"), "py-", scale("py-", SPACING), "px"),
    margin: steps("margin", t("外边距"), "m-", scale("m-", SPACING), "px"),
    gap: steps("gap", t("间距"), "gap-", scale("gap-", SPACING), "px"),
    "justify-content": choice("justify-content", t("主轴对齐"), "justify-", [
      { cls: "justify-start", label: t("起点") },
      { cls: "justify-center", label: t("居中") },
      { cls: "justify-end", label: t("终点") },
      { cls: "justify-between", label: t("两端") },
    ]),
    "align-items": choice("align-items", t("交叉轴对齐"), "items-", [
      { cls: "items-start", label: t("起点") },
      { cls: "items-center", label: t("居中") },
      { cls: "items-end", label: t("终点") },
      { cls: "items-stretch", label: t("拉伸") },
    ]),
    "object-fit": choice("object-fit", t("填充方式"), "object-", [
      { cls: "object-cover", label: t("裁切铺满") },
      { cls: "object-contain", label: t("完整显示") },
      { cls: "object-fill", label: t("拉伸") },
    ]),
    "aspect-ratio": choice("aspect-ratio", t("比例"), "aspect-", [
      { cls: "aspect-auto", label: t("原始") },
      { cls: "aspect-square", label: "1:1" },
      { cls: "aspect-video", label: "16:9" },
      { cls: "aspect-[4/3]", label: "4:3" },
      { cls: "aspect-[3/4]", label: "3:4" },
    ]),
  };
}

/** 控件组的显示名（与 shared 里 INSPECTOR_SECTIONS 同序） */
export function sectionLabel(s: InspectorSection): string {
  const labels = [t("文字"), t("媒体"), t("布局"), t("填充与边框"), t("尺寸与间距"), t("区块背景")];
  return labels[INSPECTOR_SECTIONS.indexOf(s)] ?? s;
}

export { SECTION_PROPS };

/** 用户填的值 → class：档位原样；只填数字补单位（`48` → `text-[48px]`）；不透明度 0–1 或百分数；其余包成任意值 */
export function toClass(p: StyleProp, raw: string): string | null {
  const v = raw.trim();
  if (!v) return null;
  const step = p.steps.find((s) => s.label === v || s.cls === v);
  if (step) return step.cls;
  if (p.fraction) {
    const n = Number(v.replace(/%$/, ""));
    if (!Number.isFinite(n)) return null;
    const pct = n > 1 || v.endsWith("%") ? n : n * 100;
    return `${p.prefix}[${Math.max(0, Math.min(100, pct)) / 100}]`;
  }
  if (/^-?\d+(\.\d+)?$/.test(v) && p.unit) return `${p.prefix}[${v}${p.unit}]`;
  return `${p.prefix}[${v.replace(/\s+/g, "_")}]`;
}
