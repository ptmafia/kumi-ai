import { useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { EditorSession } from "../editorHost";
import { Inspector } from "../inspector/Inspector";
import type { HostActions } from "./actions";
import { ContextMenu } from "./ContextMenu";
import { FrameBar } from "./FrameBar";
import { RteToolbar } from "./RteToolbar";
import { Toolbar } from "./Toolbar";

/**
 * 把四个 uiSlots 与 inspectorSlot 的内容用 portal 画进包挂好的常驻节点里（editorHost.ts）：
 * 与编辑器页面同一棵 React 树（主题、提示、状态共用）；tick 变了（选区、历史、焦点帧……）就按 handle 重读。
 */
export function CanvasSlots({
  session,
  host,
  locked,
  busy,
  readOnly,
  inspectorTop,
  toolbarExtra,
}: {
  session: EditorSession;
  host: HostActions;
  locked: boolean;
  busy: boolean;
  /** 只能查看（查看者、冲突待重载）：帧栏不写「正在改」 */ readOnly: boolean;
  /** 检视面板页签内容上方的一块（数据层的「这块的数据」） */
  inspectorTop?: ReactNode;
  /** 浮动工具条「⋯」前面的宿主按钮（A/B 测试：对照线上版本 / 还原） */
  toolbarExtra?: ReactNode;
}) {
  const tick = useSyncExternalStore(session.tick.subscribe, session.tick.get);
  const slots = useSyncExternalStore(session.slots.subscribe, session.slots.get);
  const { handle, nodes } = session;
  const zoom = handle.zoom().level;
  const hasSelection = handle.selectedIds().length > 0;
  return (
    <>
      {slots.toolbar && hasSelection && !handle.rteActive() && createPortal(<Toolbar handle={handle} ctx={slots.toolbar} host={host} locked={locked} extra={toolbarExtra} />, nodes.toolbar)}
      {slots.contextMenu && createPortal(<ContextMenu key={slots.contextMenu.nonce} handle={handle} ctx={slots.contextMenu} host={host} locked={locked} />, nodes.contextMenu)}
      {slots.rte && handle.rteActive() && createPortal(<RteToolbar handle={handle} />, nodes.rte)}
      {(["pc", "mobile"] as const).map((d) => {
        const bar = slots.frameBars[d];
        return bar ? <FrameBarPortal key={d} node={nodes.frameBars[d]} bar={bar} zoom={zoom} focused={handle.focusFrame() === d} readOnly={readOnly} /> : null;
      })}
      {createPortal(<Inspector handle={handle} locked={locked} readOnly={readOnly} busy={busy} tick={tick} top={inspectorTop} />, nodes.inspector)}
    </>
  );
}

function FrameBarPortal({ node, bar, zoom, focused, readOnly }: { node: HTMLElement; bar: NonNullable<ReturnType<EditorSession["slots"]["get"]>["frameBars"]["pc"]>; zoom: number; focused: boolean; readOnly: boolean }) {
  return createPortal(<FrameBar frame={bar.frame} ctx={{ ...bar.ctx, focused }} zoom={zoom} readOnly={readOnly} />, node);
}
