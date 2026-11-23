/**
 * 落地页编辑器宿主：包 @ptengine/lp-editor 的 createEditor（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §8「编辑器宿主」，
 * 参照 frontend-base views/landing-pages/v4/editor-host/index.ts）。
 *
 * - 帧：PC 1920 / 手机 375（两个交互帧共享一份源，样式按 基线 / md: / max-md: 三槽）。
 * - 四个 uiSlots（toolbar / contextMenu / rteToolbar / frameBar，封闭集合）与 inspectorSlot：槽函数只返回一个常驻的容器节点，
 *   并把上下文写进 slots 小仓库；容器里的内容由编辑器页面用 React portal 画（同一棵树，共享主题、提示与状态），
 *   包频繁重调槽函数时不重建节点（不闪）。
 * - 编辑器的各种事件统一折成 tick（任何变化 +1），页面用 useSyncExternalStore 订阅后重读 handle；悬停单独一个仓库（频繁）。
 * - 打开时拒绝不是 v4 格式的内容（缺格式标记、内联样式、脚本），不渲染画布、不改写内容。
 */
import { replaceAttrs } from "./quick-image/describe";
import {
  createEditor,
  type ContextMenuSlotContext,
  type Device,
  type EditBlockedView,
  type EditorErrorView,
  type FontFamilyView,
  type FrameBarSlotContext,
  type FrameSpec,
  type LpEditorHandle,
  type RteToolbarSlotContext,
  type ToolbarSlotContext,
} from "@ptengine/lp-editor";
import { locale } from "@/lib/i18n";

// ── 小仓库 ─────────────────────────────────────────────────────────────

export type Store<T> = { get: () => T; set: (v: T | ((prev: T) => T)) => void; subscribe: (fn: () => void) => () => void };

export function createStore<T>(initial: T): Store<T> {
  let value = initial;
  const subs = new Set<() => void>();
  return {
    get: () => value,
    set: (v) => {
      const next = typeof v === "function" ? (v as (p: T) => T)(value) : v;
      if (Object.is(next, value)) return;
      value = next;
      for (const fn of [...subs]) fn();
    },
    subscribe: (fn) => {
      subs.add(fn);
      return () => void subs.delete(fn);
    },
  };
}

// ── 槽 ─────────────────────────────────────────────────────────────────

export type SlotState = {
  toolbar: ToolbarSlotContext | null;
  /** 每次右键都是新的对象（nonce 让菜单重新挂载、焦点回到第一项） */
  contextMenu: (ContextMenuSlotContext & { nonce: number }) | null;
  rte: RteToolbarSlotContext | null;
  frameBars: Partial<Record<Device, { frame: FrameSpec; ctx: FrameBarSlotContext }>>;
  inspector: string | null;
};

export type SlotNodes = {
  toolbar: HTMLDivElement;
  contextMenu: HTMLDivElement;
  rte: HTMLDivElement;
  inspector: HTMLDivElement;
  frameBars: Record<Device, HTMLDivElement>;
};

/** 宿主声明的两帧：PC 1920 / 手机 375（PC 帧宽与预览的 PC 视口相同） */
export const FRAME_SPECS: FrameSpec[] = [
  { device: "pc", width: 1920 },
  { device: "mobile", width: 375 },
];

/** Kumi 的界面语言 → 编辑器包的 locale（包里的图层名、提示按它出） */
export function editorLocale(): "zh-CN" | "en-US" | "ja-JP" {
  const l = locale();
  return l === "ja" ? "ja-JP" : l === "en" ? "en-US" : "zh-CN";
}

export type EditorEvents = {
  /** 文档变了（history 的 version 变了）：页面读 getHtml() 交给草稿 */
  onDocChange?: (version: number) => void;
  onError?: (e: EditorErrorView) => void;
  onBlocked?: (e: EditBlockedView) => void;
  onLibraryNeeded?: (ids: string[]) => void;
  onFontsChange?: (families: FontFamilyView[]) => void;
  onCtaBadgeClick?: (ptId: string) => void;
};

export type EditorSession = {
  handle: LpEditorHandle;
  /** 任何编辑器事件 +1（选区、历史、焦点帧、缩放、检视面板、预览帧、工具模式、富文本、字体） */
  tick: Store<number>;
  hover: Store<string | null>;
  slots: Store<SlotState>;
  nodes: SlotNodes;
  destroy: () => void;
};

export type OpenResult = { session: EditorSession } | { rejection: { rule: string; message: string } };

/** 打开就拒绝的规则（内容不是 v4 格式）：发布态门槛（占位图等）不在这里，交给页面检查 */
const OPEN_REJECTING_RULES = new Set(["INLINE_STYLE", "SCRIPT_FORBIDDEN"]);

const div = (attr: string) => {
  const el = document.createElement("div");
  el.setAttribute(attr, "");
  return el;
};

/**
 * 弹窗画布（mode: "onsite"，计划 2026-11-22-ptengine-native Task 27）：帧换成 PC 1440 / 手机 375、带信封（弹窗设置，commitEnvelope 进撤销栈），
 * renderEnvelope 在帧里画遮罩与弹窗盒子（editor/onsite/onsiteHost.ts）。不给时与落地页完全一样。
 */
export type EnvelopeHost = { frames: FrameSpec[]; envelope: unknown; renderEnvelope: (documentNode: HTMLElement, frame: FrameSpec, envelope: unknown) => Node };

/** 挂一个编辑器到 container：source 是 v4 源；拒开时不挂（container 保持空） */
export async function openEditor(container: HTMLElement, source: string, events: EditorEvents = {}, envelopeHost: EnvelopeHost | null = null): Promise<OpenResult> {
  const tick = createStore(0);
  const bump = () => queueMicrotask(() => tick.set((n) => n + 1));
  const hover = createStore<string | null>(null);
  const slots = createStore<SlotState>({ toolbar: null, contextMenu: null, rte: null, frameBars: {}, inspector: null });
  const nodes: SlotNodes = {
    toolbar: div("data-lp-slot-toolbar"),
    contextMenu: div("data-lp-slot-context-menu"),
    rte: div("data-lp-slot-rte"),
    inspector: div("data-lp-slot-inspector"),
    frameBars: { pc: div("data-lp-slot-frame-bar"), mobile: div("data-lp-slot-frame-bar") },
  };
  // 检视面板的内容占满包的浮层（标题栏是我们自己画的，带 data-pt-panel-handle 可拖）
  nodes.inspector.style.display = "flex";
  nodes.inspector.style.flexDirection = "column";
  nodes.inspector.style.minHeight = "0";
  nodes.inspector.style.height = "100%";
  let menuNonce = 0;
  let lastVersion = -1;
  // 包有时在读状态的方法里顺手刷新槽（页面渲染期间读 handle 时也会）：槽的上下文放到微任务里再写，不在别人的渲染里改状态
  const setSlots = (fn: (s: SlotState) => SlotState) => queueMicrotask(() => slots.set(fn));

  const handle = createEditor({
    ...(envelopeHost ? { envelope: envelopeHost.envelope } : {}),
    host: {
      frames: envelopeHost?.frames ?? FRAME_SPECS,
      ...(envelopeHost ? { renderEnvelope: envelopeHost.renderEnvelope } : {}),
      uiSlots: {
        toolbar: (ctx: ToolbarSlotContext) => {
          setSlots((s) => (s.toolbar && JSON.stringify(s.toolbar) === JSON.stringify(ctx) ? s : { ...s, toolbar: ctx }));
          return nodes.toolbar;
        },
        contextMenu: (ctx: ContextMenuSlotContext) => {
          menuNonce += 1;
          const nonce = menuNonce;
          setSlots((s) => ({ ...s, contextMenu: { ...ctx, nonce } }));
          return nodes.contextMenu;
        },
        rteToolbar: (ctx: RteToolbarSlotContext) => {
          setSlots((s) => (s.rte && JSON.stringify(s.rte) === JSON.stringify(ctx) ? s : { ...s, rte: ctx }));
          return nodes.rte;
        },
        frameBar: (frame: FrameSpec, ctx: FrameBarSlotContext) => {
          setSlots((s) => {
            const cur = s.frameBars[frame.device];
            if (cur && cur.frame.width === frame.width && cur.ctx.focused === ctx.focused) return s;
            return { ...s, frameBars: { ...s.frameBars, [frame.device]: { frame, ctx } } };
          });
          return nodes.frameBars[frame.device];
        },
      },
      inspectorSlot: (targetId: string | null) => {
        // panel() 每次读都会调一次这个槽：值没变时不写（否则 写 → 重画 → panel() → 写 … 停不下来）
        setSlots((s) => (s.inspector === targetId ? s : { ...s, inspector: targetId }));
        return nodes.inspector;
      },
    },
    locale: editorLocale(),
    onSelectionChange: bump,
    onFocusFrameChange: bump,
    onHistoryChange: (v) => {
      bump();
      if (v.version !== lastVersion) {
        lastVersion = v.version;
        events.onDocChange?.(v.version);
      }
    },
    onDirty: bump,
    onZoomChange: bump,
    onInspectorChange: bump,
    onPreviewFramesChange: bump,
    onToolModeChange: bump,
    onInteractionModeChange: bump,
    onRteChange: (v) => {
      // 退出富文本：工具条不再显示
      if (!v.active) setSlots((s) => (s.rte === null ? s : { ...s, rte: null }));
      bump();
    },
    onHoverChange: (v) => hover.set(v.ptId),
    onEditBlocked: (v) => events.onBlocked?.(v),
    onFontFamiliesChange: (c) => {
      events.onFontsChange?.(c.families);
      bump();
    },
    onCtaBadgeClick: (v) => events.onCtaBadgeClick?.(v.ptId),
    onLibraryComponentsNeeded: (v) => events.onLibraryNeeded?.(v.ids),
    onError: (e) => {
      events.onError?.(e);
      bump();
    },
  });

  handle.load(source);
  // 校验里「class 编不编得出样式」依赖异步排队的编译缓存：不等它，合法的自定义 token 会被误判
  await handle.whenSettled();
  const formatMissing = handle.errors().find((e) => e.code === "FORMAT_MISSING");
  if (formatMissing) {
    handle.destroy();
    return { rejection: { rule: formatMissing.code, message: formatMissing.message } };
  }
  const validation = handle.validate();
  const bad = validation.issues.findIndex((i) => OPEN_REJECTING_RULES.has(i.rule));
  if (bad !== -1) {
    const message = handle.issueMessages()[bad] ?? validation.issues[bad]!.rule;
    const rule = validation.issues[bad]!.rule;
    handle.destroy();
    return { rejection: { rule, message } };
  }
  handle.mount(container);
  lastVersion = handle.history().version;
  return {
    session: {
      handle,
      tick,
      hover,
      slots,
      nodes,
      destroy: () => {
        handle.destroy();
        container.replaceChildren();
      },
    },
  };
}

// ── 源的小工具 ─────────────────────────────────────────────────────────

/**
 * 服务端保存时把外链图片下载进媒体库、改写成同源地址（PUT /draft 带回改写后的 source）：
 * 对比编辑器里的文档，找出 src 变了的 img / video / source，生成 set 操作（只改地址，不整份重载、不丢撤销栈）。
 * 结构对不上（不只是地址不同）时返回 null，调用方整份载入。
 */
export function mediaRewriteOps(current: string, rewritten: string): { op: "set"; id: string; attrs: Record<string, string> }[] | null {
  const parse = (s: string) => new DOMParser().parseFromString(s, "text/html");
  const a = parse(current);
  const b = parse(rewritten);
  const ops: { op: "set"; id: string; attrs: Record<string, string> }[] = [];
  for (const el of Array.from(b.querySelectorAll("[data-pt-id][src], [data-pt-id][poster]"))) {
    const id = el.getAttribute("data-pt-id")!;
    const before = a.querySelector(`[data-pt-id="${CSS.escape(id)}"]`);
    if (!before) return null;
    const attrs: Record<string, string> = {};
    for (const name of ["src", "poster"]) {
      const v = el.getAttribute(name);
      if (v !== null && v !== before.getAttribute(name)) attrs[name] = v;
    }
    if (Object.keys(attrs).length) ops.push({ op: "set", id, attrs });
  }
  return ops;
}

/** 图片 / 视频的默认样式（与包的插入模板同尺寸；底色不写，免得盖住透明图） */
const MEDIA_CLASS: Record<string, string> = {
  image: "w-[320px] max-w-full aspect-[16/10] rounded-xl object-cover",
  gif: "w-[240px] max-w-full aspect-[4/3] rounded-xl object-cover",
};

/**
 * 插入图片 / 动图 / 视频：https 地址走包的 insertAt；Kumi 媒体库的同源地址（/api/landing-pages/:id/media/…，包只收 https）
 * 用片段插入（同一个落点、一步撤销）。
 */
export function insertMedia(handle: LpEditorHandle, kind: "image" | "gif" | "video", url: string): string | null {
  if (/^https:\/\//i.test(url) || kind === "video") return handle.insertAt(kind, { src: url });
  return handle.insertFragment(`<img data-pt-type="media" src="${escapeAttr(url)}" alt="" class="${MEDIA_CLASS[kind]}">`);
}

/**
 * 替换图片（默认是选中的那张）：https 走 replaceImage；同源地址（资产库的图）直接改 src（同样去掉 srcset / sizes，一步撤销），
 * 是占位图时一并去掉占位标记（与包的 replaceImage 一致，不然发布检查仍当它是占位）
 */
export function replaceMedia(handle: LpEditorHandle, url: string, id: string | undefined = handle.selection()): void {
  if (/^https:\/\//i.test(url) && id === handle.selection()) return handle.replaceImage(url);
  if (id) handle.applyOps([{ op: "set", id, attrs: replaceAttrs(handle.getHtml(), id, url) }]);
}

const escapeAttr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/** 库组件空壳（insertFragment 用）：只有 data-pt-component="lib"、组件 id 与默认设置，渲染时由宿主交付目录项 */
export function libShellHtml(componentId: string, settings?: Record<string, unknown>): string {
  const s = settings && Object.keys(settings).length ? ` data-pt-component-settings="${escapeAttr(JSON.stringify(settings))}"` : "";
  return `<div data-pt-component="lib" data-pt-component-id="${escapeAttr(componentId)}"${s}></div>`;
}
