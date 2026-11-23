/**
 * 「看改动」的预览画布（Task 16 评审 Minor 1 / 2）：在编辑器画布上面另开一个只读的编辑器实例，载入现在的源再应用建议的 op。
 * 用户的编辑器一点不动——草稿、撤销 / 重做历史、选区都原样；退出就销毁这一层。预览层的相机对齐用户画布的焦点帧与缩放，
 * 改到的地方加独有的强调描边与「改后」角标，切到哪一处就上下移到对照条下面（不横移，帧始终和数据条对齐）。
 */
import type { LpEditorHandle } from "@ptengine/lp-editor";
import { landingComponentsCatalog } from "../../api";
import { openEditor } from "../editorHost";
import { FORM_COMPONENT_ID, createKumiFormPreviewHost, kumiFormCanvasEntry } from "../kumiFormComponent";

export type PreviewCanvas = {
  handle: LpEditorHandle;
  /** 带进可视区并强调这一处；topInset：画布上方被对照条压住的高度（px） */
  focusOn(id: string | null, topInset: number): void;
  destroy(): void;
};

/** 打开预览层的函数（测试里换成替身） */
export type PreviewOpener = (o: { host: HTMLElement; main: LpEditorHandle; pageId: string; ops: unknown[]; changed: string[]; label: string; focusOnly?: string | null }) => Promise<PreviewCanvas | null>;

const sel = (id: string) => `[data-pt-id="${id.replace(/["\\]/g, "\\$&")}"]`;
const MARK = "data-kumi-preview-changed";

/** 在画布视口上发一次滚轮平移（编辑器没有平移接口，与人在画布上滚动同一条路） */
function panBy(mount: HTMLElement, dx: number, dy: number) {
  const viewport = mount.querySelector("[data-pt-viewport]");
  if (viewport && (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5)) viewport.dispatchEvent(new WheelEvent("wheel", { deltaX: -dx, deltaY: -dy, deltaMode: 0, bubbles: true, cancelable: true }));
}

export const openPreviewCanvas: PreviewOpener = async ({ host, main, pageId, ops, changed, label, focusOnly }) => {
  const box = document.createElement("div");
  box.setAttribute("data-lp-preview-canvas", "");
  if (focusOnly) box.setAttribute("data-lp-focus-only", focusOnly);
  // 盖住用户画布（编辑器自己的层在它下面），对照条（z-30）在它上面
  Object.assign(box.style, { position: "absolute", inset: "0", zIndex: "25", background: "var(--color-canvas)", isolation: "isolate" });
  // 编辑器挂载时会把自己的容器改成 position: relative：外层负责盖住画布，里面一层给编辑器
  const inner = document.createElement("div");
  Object.assign(inner.style, { width: "100%", height: "100%" });
  box.appendChild(inner);
  host.appendChild(box);
  let handle: LpEditorHandle | null = null;
  // 这一层画布里的 Kumi 表单预览：监听在建帧之前装好，句柄到手后 sync（与编辑器页同一套握手）
  const forms = createKumiFormPreviewHost(() => handle);
  const offForms = forms.install();
  const r = await openEditor(inner, main.getHtml(), {
    onLibraryNeeded: (ids) =>
      void landingComponentsCatalog(pageId, ids).then(
        (a) => {
          const entries = { ...a.entries };
          if (entries[FORM_COMPONENT_ID]) entries[FORM_COMPONENT_ID] = kumiFormCanvasEntry();
          handle?.provideLibraryComponents({ entries, missing: a.missing });
        },
        () => handle?.provideLibraryComponents({ entries: {}, missing: ids }),
      ),
  });
  if ("rejection" in r) {
    offForms();
    box.remove();
    return null;
  }
  handle = r.session.handle;
  forms.sync();
  const h = handle;
  // 只读：锁住，应用这组 op（这一层的历史无所谓，退出就销毁）
  h.aiStartTurn();
  const applied = h.aiApplyBlock({ baseVersion: h.aiRequestContext()?.baseVersion ?? h.history().version, ops: ops as never }).applied;
  if (!applied) {
    offForms();
    r.session.destroy();
    box.remove();
    return null;
  }
  // 相机对齐用户画布：同一焦点帧、同一缩放、帧在同一位置
  const focus = main.focusFrame();
  h.setFocusFrame(focus);
  h.setZoom(main.zoom().level);
  // 布局要几帧才稳定：对齐到位为止（最多几次）
  for (let i = 0; i < 4; i++) {
    await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(() => res(null))));
    const a = main.frame(focus)?.element.getBoundingClientRect();
    const b = h.frame(focus)?.element.getBoundingClientRect();
    if (!a || !b || (Math.abs(a.left - b.left) < 1 && Math.abs(a.top - b.top) < 1)) break;
    panBy(inner, a.left - b.left, a.top - b.top);
  }
  // 改到的地方：独有的强调描边 +「改后」角标（只在预览层的帧里）
  const root = getComputedStyle(document.documentElement);
  const accent = root.getPropertyValue("--color-accent-ink").trim() || "currentColor";
  const onAccent = root.getPropertyValue("--color-ink-inverse").trim() || "Canvas";
  for (const d of ["pc", "mobile"] as const) {
    const fr = h.frame(d);
    const doc = fr?.document;
    if (!fr || !doc?.head) continue;
    // 帧是缩放显示的：描边与角标按缩放放大，屏幕上始终约 2px / 11px
    const scale = fr.width ? Math.max(0.1, fr.element.getBoundingClientRect().width / fr.width) : 1;
    const px = (n: number) => `${Math.round((n / scale) * 10) / 10}px`;
    const style = doc.createElement("style");
    style.textContent =
      `[${MARK}]{outline:${px(2)} solid ${accent} !important;outline-offset:${px(3)};position:relative}` +
      `[${MARK}]::after{content:attr(${MARK});position:absolute;top:0;left:0;z-index:2147483646;padding:${px(1)} ${px(6)};border-radius:0 0 ${px(4)} 0;background:${accent};color:${onAccent};font:600 ${px(11)}/${px(16)} system-ui,sans-serif;pointer-events:none}`;
    doc.head.appendChild(style);
    for (const id of changed) doc.querySelector(sel(id))?.setAttribute(MARK, label);
  }
  return {
    handle: h,
    focusOn(id, topInset) {
      h.highlight(id);
      if (!id) return;
      // 只上下移（编辑器的 reveal 会把比视野宽的区块横向居中，帧就和数据条、用户画布错开了）：
      // 这一处不在对照条下面的可视区里时，把它的顶移到对照条下面
      requestAnimationFrame(() => {
        const fr = h.frame(h.focusFrame());
        const el = fr?.document?.querySelector(sel(id));
        if (!fr || !el) return;
        const scale = fr.width ? fr.element.getBoundingClientRect().width / fr.width : 1;
        const er = el.getBoundingClientRect();
        const top = fr.element.getBoundingClientRect().top + er.top * scale;
        const bottom = top + er.height * scale;
        const b = box.getBoundingClientRect();
        const want = b.top + topInset + 16;
        if (top < want || bottom > b.bottom - 16) panBy(inner, 0, want - top);
      });
    },
    destroy() {
      offForms();
      r.session.destroy();
      box.remove();
    },
  };
};
