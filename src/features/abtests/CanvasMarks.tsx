/**
 * 画布上的「B 改了」标记（设计 §4.1，静态稿 p3-01：紫框 + 右上角角标；Task 20 评审 I5）：画在画布外面的一层覆盖层上，不往画布帧里放任何东西——
 * 与数据层的数据条（block-data/BlockDataBar.tsx useBlockBoxes）同一套宿主定位：按帧的屏幕位置 × 缩放量出每块，
 * 相机（帧的 transform）、帧内容、窗口大小变了一帧内重新量。版本 B 里改过的块实线框、新增的虚线框；原版里被 B 改过的块点线框写「B 有另一版」。
 * 测试进行中（Task 23）原版里锁定的块用提醒色框与角标「测试中 · 停止或推全后可改」。
 * 覆盖层不接收指针（点到的仍是画布）；选中的块不画角标，免得和浮动工具条叠在一起。
 */
import { useCallback, useEffect, useState } from "react";
import type { LpEditorHandle } from "@ptengine/lp-editor";
import { cn } from "@/lib/utils";

/** locked：测试进行中原版里锁定的块（Task 23：测试中 · 停止或推全后可改） */
export type AbMark = { id: string; label: string; tone: "changed" | "added" | "other" | "locked" | "anchor"; /** 悬停说明（默认同 label） */ title?: string; /** 图层里的短说法（默认同 label：图层一行窄，长说法会把块名挤没） */ short?: string };
type Box = { id: string; frame: "pc" | "mobile"; left: number; top: number; width: number; height: number };

const sel = (id: string) => `[data-pt-id="${id.replace(/["\\]/g, "\\$&")}"]`;

/** 两端帧里各块相对覆盖层的屏幕位置（隐藏的帧不量） */
function useMarkBoxes(handle: LpEditorHandle | null, marks: readonly AbMark[], host: HTMLElement | null): { boxes: Box[]; measure: () => void } {
  const [boxes, setBoxes] = useState<Box[]>([]);
  const measure = useCallback(() => {
    if (!handle || !host) return;
    const base = host.getBoundingClientRect();
    const next: Box[] = [];
    for (const d of ["pc", "mobile"] as const) {
      const fr = handle.frame(d);
      if (!fr?.document?.body) continue;
      const ir = fr.element.getBoundingClientRect();
      if (!ir.width || getComputedStyle(fr.element).visibility === "hidden" || getComputedStyle(fr.element).display === "none") continue;
      const scale = fr.width ? ir.width / fr.width : 1;
      for (const m of marks) {
        const r = fr.document.querySelector(sel(m.id))?.getBoundingClientRect();
        if (r && r.height > 0) next.push({ id: m.id, frame: d, left: Math.round(ir.left + r.left * scale - base.left), top: Math.round(ir.top + r.top * scale - base.top), width: Math.round(r.width * scale), height: Math.round(r.height * scale) });
      }
    }
    setBoxes((cur) => (JSON.stringify(cur) === JSON.stringify(next) ? cur : next));
  }, [handle, marks, host]);
  useEffect(() => {
    if (!handle || !host) return;
    let raf = 0;
    const schedule = () => {
      if (!raf)
        raf = requestAnimationFrame(() => {
          raf = 0;
          measure();
        });
    };
    schedule();
    const mo = new MutationObserver(schedule);
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    for (const d of ["pc", "mobile"] as const) {
      const fr = handle.frame(d);
      if (!fr) continue;
      mo.observe(fr.element, { attributes: true, attributeFilter: ["style", "class"] });
      if (fr.document?.body) mo.observe(fr.document.body, { subtree: true, childList: true, attributes: true, characterData: true });
      if (fr.document?.documentElement) ro?.observe(fr.document.documentElement);
    }
    // 焦点帧切换、只看焦点帧（data-lp-focus-only）改的是外层的属性
    const mount = handle.frame("pc")?.element.closest("[data-lp-canvas-mount]");
    if (mount) mo.observe(mount, { attributes: true, subtree: false });
    ro?.observe(host);
    window.addEventListener("resize", schedule);
    return () => {
      mo.disconnect();
      ro?.disconnect();
      window.removeEventListener("resize", schedule);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [handle, host, measure]);
  return { boxes, measure };
}

export function CanvasMarks({ handle, marks, selected, tick }: { handle: LpEditorHandle | null; marks: readonly AbMark[]; selected: string | null; tick: number }) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const { boxes, measure } = useMarkBoxes(handle, marks, host);
  // 编辑器自己的事件（缩放、平移、选中……，tick）：下一帧也重新量一次
  useEffect(() => {
    const r = requestAnimationFrame(measure);
    return () => cancelAnimationFrame(r);
  }, [tick, measure]);
  const tone = new Map(marks.map((m) => [m.id, m]));
  return (
    <div ref={setHost} aria-hidden className="pointer-events-none absolute inset-0 z-10 overflow-hidden" data-abtest-marks={marks.length}>
      {boxes.map((b) => {
        const m = tone.get(b.id);
        if (!m) return null;
        return (
          <div
            key={`${b.frame}:${b.id}`}
            data-abtest-mark={b.id}
            data-abtest-mark-frame={b.frame}
            className={cn("absolute rounded-xs border-2 border-accent-ink", m.tone === "added" && "border-dashed", m.tone === "other" && "border-dotted border-accent-ink/70", m.tone === "locked" && "border-warn-fg/70 bg-warn-surface/20", m.tone === "anchor" && "border-dotted border-warn-fg/60")}
            style={{ left: b.left, top: b.top, width: b.width, height: b.height }}
          >
            {selected !== b.id && b.height >= 20 && b.width >= 60 && (
              <span title={m.title ?? m.label} className={cn("absolute top-1 right-1 max-w-[calc(100%-8px)] truncate rounded-full px-1.5 text-micro leading-4 font-medium whitespace-nowrap", m.tone === "locked" || m.tone === "anchor" ? "border border-warn-fg/50 bg-warn-surface text-warn-fg" : m.tone === "other" ? "border border-accent-ink/40 bg-surface text-accent-ink" : "border border-accent-ink bg-accent-soft text-accent-ink")}>{m.label}</span>
            )}
          </div>
        );
      })}
    </div>
  );
}
