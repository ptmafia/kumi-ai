/**
 * 弹窗画布的宿主（计划 2026-11-22-ptengine-native Task 27）：照 Ptengine 5.0 弹窗编辑器的 popupHost（experience 仓库 src/popup-editor/popup/popupHost.ts），
 * 帧 PC 1440 / 手机 375，renderEnvelope 在帧里画遮罩与弹窗盒子（与成品外壳 server/onsite/envelope.ts 同一套取值：位置、宽度、背景、圆角、内边距、阴影；
 * 手机端用手机的位置与遮罩）。外壳是纯函数：同样的入参永远画出同样的结果，宿主不自存信封——撤销时编辑器把值换回去，画布跟着换。
 * 帧本身透明（src/styles/base.css [data-lp-onsite-canvas]），底下是目标页面的底图（OnsiteBackdrop）：弹窗按真实尺寸叠在页面上。
 */
import type { FrameSpec } from "@ptengine/lp-editor";
import type { EnvelopeHost } from "../editorHost";
import {
  ONSITE_FRAME_HEIGHT,
  ONSITE_FRAME_SPECS,
  POPUP_GUTTER,
  POSITION_STICKY_TOP,
  boxRadius,
  boxShadow,
  frameFor,
  isStickyPosition,
  maskFill,
  maskShown,
  popupWidthOf,
  resolveFrame,
  type OnsiteFrame,
} from "../../../../../shared/onsite/creative.ts";

const ALIGN = ["flex-start", "center", "flex-end"];
export const POPUP_BOX_ATTR = "data-pt-popup";

function paint(mask: HTMLElement, box: HTMLElement, frame: OnsiteFrame, spec: FrameSpec) {
  const s = frameFor(frame, spec.device);
  const sticky = isStickyPosition(s.position);
  Object.assign(mask.style, {
    position: "relative",
    display: "flex",
    boxSizing: "border-box",
    minHeight: `${ONSITE_FRAME_HEIGHT[spec.device]}px`,
    padding: sticky ? "0" : `${POPUP_GUTTER}px`,
    background: maskShown(s) ? maskFill(s) : "transparent",
    alignItems: sticky ? (s.position === POSITION_STICKY_TOP ? "flex-start" : "flex-end") : ALIGN[Math.floor(s.position / 3)],
    justifyContent: sticky ? "stretch" : ALIGN[s.position % 3],
  });
  Object.assign(box.style, {
    position: "relative",
    boxSizing: "border-box",
    flexShrink: "0",
    width: sticky ? "100%" : `${popupWidthOf(s, spec.device, spec.width)}px`,
    maxWidth: sticky ? "none" : `${spec.width - 2 * POPUP_GUTTER}px`,
    background: s.bg,
    borderRadius: `${boxRadius(s)}px`,
    padding: `${s.padding}px`,
    boxShadow: boxShadow(s),
  });
}

/** 点在弹窗空白处（遮罩 / 盒子内边距 / 根 / 合成层），不是点在某个元素上 */
function isBlankHit(target: EventTarget | null): boolean {
  const el = target as Element | null;
  if (!el?.closest) return false;
  const hit = el.closest("[data-pt-id]");
  return !hit || hit.getAttribute("data-pt-id") === "root" || hit.hasAttribute("data-pt-wrap");
}

/**
 * 位置不在信封里（投放规则 rules.placement）：宿主自己记着现在的位置，画外壳时用它；规则改了就地重画外壳（setPosition），
 * 不经 commitEnvelope——不进撤销栈、不重开编辑器，⌘Z 只撤创意本身的改动。
 */
export type OnsiteHost = EnvelopeHost & { setPosition: (position: number) => void };

export function onsiteEnvelopeHost(envelope: unknown, onBlankClick: () => void): OnsiteHost {
  let position = resolveFrame(envelope).position;
  /** 每一帧画出来的外壳（重画用）：帧换了内容、撤销重做时编辑器会重新调 renderEnvelope，这里跟着换 */
  const painted = new Map<string, { mask: HTMLElement; box: HTMLElement; spec: FrameSpec; value: unknown }>();
  const repaint = (p: { mask: HTMLElement; box: HTMLElement; spec: FrameSpec; value: unknown }) => paint(p.mask, p.box, resolveFrame({ ...(p.value as object), position }), p.spec);
  return {
    frames: ONSITE_FRAME_SPECS,
    envelope,
    setPosition(next) {
      if (next === position) return;
      position = next;
      for (const p of painted.values()) repaint(p);
    },
    renderEnvelope(documentNode, spec, value) {
      const owner = documentNode.ownerDocument;
      if (!owner) return documentNode;
      // 帧里的页面底色透明：底下的目标页面底图要透出来
      owner.documentElement.style.background = "transparent";
      if (owner.body) owner.body.style.background = "transparent";
      const mask = owner.createElement("div");
      mask.setAttribute("data-pt-popup-mask", "");
      const box = owner.createElement("div");
      box.setAttribute(POPUP_BOX_ATTR, "");
      box.appendChild(documentNode);
      mask.appendChild(box);
      // wrap() 合成的 section / container 两层只在画布里有；成品 unwrap 掉它们。画布里让这两层不占盒子，根上的布局才与线上一致
      const unboxWrap = owner.createElement("style");
      unboxWrap.textContent = `[${POPUP_BOX_ATTR}] [data-pt-wrap] { display: contents; }`;
      mask.appendChild(unboxWrap);
      const entry = { mask, box, spec, value };
      painted.set(spec.device, entry);
      repaint(entry);
      mask.addEventListener("click", (e) => {
        if (isBlankHit(e.target)) onBlankClick();
      });
      return mask;
    },
  };
}
