/**
 * 画布上的「B 改了」标记（设计 §4.1，静态稿 p3-01：紫框 + 右上角角标）：往两端画布帧的 <head> 放一段只按 data-pt-id 选中的样式——
 * 不碰文档（getHtml() 逐字不变，不进历史、不触发保存），帧重新载入后再放一次即可。版本 B 里改过的块实线框、新增的虚线框；
 * 原版里被 B 改过的块淡一些的虚线框写「B 有另一版」。描边与角标按帧的缩放放大，屏幕上始终约 2px / 11px。
 */
import type { LpEditorHandle } from "@ptengine/lp-editor";

export type AbMark = { id: string; label: string; tone: "changed" | "added" | "other" };

const ATTR = "data-kumi-ab-marks";
const sel = (id: string) => `[data-pt-id="${id.replace(/["\\]/g, "\\$&")}"]`;

export function applyAbMarks(handle: LpEditorHandle | null, marks: readonly AbMark[]): void {
  if (!handle) return;
  const root = getComputedStyle(document.documentElement);
  const accent = root.getPropertyValue("--color-accent-ink").trim() || "currentColor";
  const onAccent = root.getPropertyValue("--color-ink-inverse").trim() || "Canvas";
  for (const d of ["pc", "mobile"] as const) {
    const fr = handle.frame(d);
    const doc = fr?.document;
    if (!fr || !doc?.head) continue;
    const scale = fr.width ? Math.max(0.1, fr.element.getBoundingClientRect().width / fr.width) : 1;
    const px = (n: number) => `${Math.round((n / scale) * 10) / 10}px`;
    const css = marks
      .map((m) => {
        const s = sel(m.id);
        const el = doc.querySelector(s);
        if (!el) return "";
        // 角标要一个定位祖先：块本身是 static 时才补 position: relative（只在画布里，不进文档）
        const pos = doc.defaultView?.getComputedStyle(el).position === "static" ? "position:relative;" : "";
        const line = m.tone === "added" ? "dashed" : m.tone === "other" ? "dotted" : "solid";
        const label = JSON.stringify(m.label);
        return (
          `${s}{outline:${px(2)} ${line} ${accent} !important;outline-offset:${px(-2)};${pos}}` +
          `${s}::after{content:${label};position:absolute;top:${px(6)};right:${px(6)};z-index:2147483646;padding:${px(1)} ${px(7)};border-radius:${px(999)};` +
          `background:${m.tone === "other" ? onAccent : accent};color:${m.tone === "other" ? accent : onAccent};border:${px(1)} solid ${accent};font:600 ${px(11)}/${px(16)} system-ui,sans-serif;pointer-events:none}`
        );
      })
      .join("");
    let style = doc.head.querySelector<HTMLStyleElement>(`style[${ATTR}]`);
    if (!css) {
      style?.remove();
      continue;
    }
    if (!style) {
      style = doc.createElement("style");
      style.setAttribute(ATTR, "");
      doc.head.appendChild(style);
    }
    if (style.textContent !== css) style.textContent = css;
  }
}
