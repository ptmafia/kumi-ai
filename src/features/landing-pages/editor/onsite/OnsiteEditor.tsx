/**
 * 落地页编辑器的弹窗画布模式（mode: "onsite"；计划 2026-11-22-ptengine-native Task 27，设计 §9.6，静态稿 p5-03）：
 * 编辑站内触达的创意——同一套外壳（顶栏、图层、画布、浮动工具条与检视面板、AI 面板），换了的只有：
 *   - 画布：帧 PC 1440 / 手机 375，帧透明、底下是目标页面（Kumi 页现编的成品或客户站截图，OnsiteBackdrop），弹窗 / 悬浮条按真实尺寸叠在上面；
 *     遮罩与位置由信封决定（onsiteHost renderEnvelope），点弹窗空白处打开「弹窗设置」；
 *   - 组件：插入组只给弹窗组件集，左栏只有图层；关闭按钮删掉当场撤回并说明（服务端同样拒收）；
 *   - 右栏：AI 面板（顶上固定一行依据；芯片「出三版文案」「按画像换语气」，用 onsite-messaging 技能发）/「弹窗设置」/「检查」三者互斥；
 *   - 检视面板顶上：按钮「点了做什么」、Kumi 表单「改成按钮」、关闭按钮的说明。
 * 发布、投放规则、数据在站内触达的编辑页（Task 29 / 30 的外壳「创意 | 投放」）里接上；这里不放没接上的按钮。
 * A/B「两版创意」（Task 32）：外壳给了 variant 时顶栏页签旁出「原版 | 版本 B」（复用落地页的 VariantSwitch，⌥B 切换），看版本 B 时画布读写创意文档里的版本 B
 * （useLpEditor 的 variant），顶栏下一行说明「只改文案、图片和按钮；弹窗设置与位置两版共用」；AI 面板的消息带编辑器上下文（看哪一版，module_edit 默认改那一版）。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { OnsiteUpdateInput, OnsiteView } from "../../../../../shared/onsite/api.ts";
import { toast } from "sonner";
import { Megaphone, MessageSquareQuote, Sparkles } from "lucide-react";
import type { Bootstrap } from "../../../../../shared/types";
import type { LpEditorHandle } from "@ptengine/lp-editor";
import { go, replaceRoute } from "@/app/useRoute";
import { usePageTitle } from "@/app/pageTitle";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { AiPanel, type PanelChip } from "@/features/modules/AiPanel";
import { ONSITE_MESSAGING_NAME } from "../../../../../shared/builtin-skills.ts";
import { ONSITE_FRAME_SPECS, PLACEMENT_OF_POSITION, POSITION_BOTTOM_CENTER, POSITION_OF_PLACEMENT, POSITION_STICKY_TOP, isStickyPosition, resolveFrame } from "../../../../../shared/onsite/creative.ts";
import { EditorBanner } from "../EditorBanner";
import { insertMedia, replaceMedia } from "../editorHost";
import { useKumiFormPreview } from "../kumiFormComponent";
import { LeftPanel } from "../left/LeftPanel";
import { MediaDialog, uploadImage } from "../MediaDialog";
import { CanvasSlots } from "../slots/CanvasSlots";
import type { HostActions } from "../slots/actions";
import { kindLabel } from "../slots/actions";
import { OnsiteTopBar } from "../TopBar";
import { PublishControl } from "@/features/onsite/PublishControl";
import { useLpEditor } from "../useLpEditor";
import type { OnsiteInsertItem } from "../onsiteModel";
import { OnsiteBackdrop, useBackdrop } from "./OnsiteBackdrop";
import { BasisStrip, OnsiteCheckPanel, OnsiteElementCard, OnsiteSettingsPanel, PLACEMENT_OF, formButtonHtml, type Pos } from "./OnsitePanels";
import { getOnsite, setOnsiteTargeting } from "@/features/onsite/api";
import { OnsitePreview } from "../PreviewPane";
import { VariantBar, VariantSwitch } from "@/features/abtests/VariantSwitch";

const WIDE = 1180;
const COMPACT = 1500;
const INSPECTOR_W = 300;
const AI_W = 360;
const FOUR_COLUMNS = 1500;

type Side = "ai" | "settings" | "check" | null;

/** 弹窗画布的提示放在底部正中（画布上方），不压右栏的设置、检查与 AI 面板 */
export const ONSITE_TOAST = { position: "bottom-center" as const };

/** 画布的两种看法：聚焦弹窗（默认）/ 看整页 */
export type CanvasView = "popup" | "page";

/** 帧（或帧里某个元素）相对画布容器的位置；帧当前的缩放 */
function measure(handle: LpEditorHandle, el: HTMLElement, device: "pc" | "mobile", sel?: string) {
  const f = handle.frame(device);
  if (!f) return null;
  const fr = f.element.getBoundingClientRect();
  const cr = el.getBoundingClientRect();
  const scale = fr.width / f.width;
  if (!sel) return { left: fr.left - cr.left, top: fr.top - cr.top, width: fr.width, height: fr.height, scale };
  const r = f.document.querySelector(sel)?.getBoundingClientRect();
  if (!r) return null;
  return { left: fr.left - cr.left + r.left * scale, top: fr.top - cr.top + r.top * scale, width: r.width * scale, height: r.height * scale, scale, localW: r.width, localH: r.height };
}
/** 平移相机：交给编辑器自己的滚轮输入（不按 ⌘ / Ctrl 的滚轮就是平移，编辑器按像素移动相机） */
function pan(el: HTMLElement, dx: number, dy: number) {
  if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
  // 编辑器只认落在它视口里的滚轮（onCanvas）：发在视口元素上，冒泡到容器
  const target = el.querySelector("[data-pt-viewport]") ?? el;
  target.dispatchEvent(new WheelEvent("wheel", { deltaX: -dx, deltaY: -dy, deltaMode: 0, bubbles: true, cancelable: true }));
}
const FRAME_BAR = 60;
function placeCamera(handle: LpEditorHandle, el: HTMLElement, device: "pc" | "mobile", mode: CanvasView, position: number | null, inset = 0) {
  const cw = el.clientWidth - inset;
  const ch = el.clientHeight;
  const fw = device === "pc" ? ONSITE_FRAME_SPECS[0]!.width : ONSITE_FRAME_SPECS[1]!.width;
  if (mode === "page") {
    const fr0 = measure(handle, el, device);
    if (!fr0) return;
    const fh = fr0.height / fr0.scale;
    const z = Math.min(1, (cw - 96) / fw, (ch - FRAME_BAR - 48) / fh);
    if (z > 0.1) handle.setZoom(Math.floor(z * 100) / 100);
    const fr = measure(handle, el, device);
    if (!fr) return;
    // 放得下：水平、垂直都居中（帧顶至少留出帧栏）；放不下（缩到下限）：帧顶贴着帧栏下面
    const top = fr.height <= ch - FRAME_BAR - 24 ? Math.max(FRAME_BAR, (ch - fr.height) / 2) : FRAME_BAR;
    return pan(el, (cw - fr.width) / 2 - fr.left, top - fr.top);
  }
  const box0 = measure(handle, el, device, "[data-pt-popup]");
  if (!box0) return;
  const sticky = position !== null && isStickyPosition(position) && true;
  // 底图（目标页面）按宽度放得下：整页宽度都看得到、不裁，弹窗跟着按同一比例（复核 7）；弹窗本身太高时再缩到放得下
  const z = Math.min(1, (cw - 96) / fw, (ch - FRAME_BAR - 48) / box0.localH!);
  if (z > 0.1) handle.setZoom(Math.floor(z * 100) / 100);
  const fr = measure(handle, el, device);
  const box = measure(handle, el, device, "[data-pt-popup]");
  if (!box || !fr) return;
  // 帧水平居中；悬浮条贴着画布上沿 / 下沿，弹窗在画布正中
  const top = sticky ? (position === POSITION_STICKY_TOP ? FRAME_BAR : ch - 24 - box.height) : (ch - box.height) / 2;
  pan(el, (cw - fr.width) / 2 - fr.left, top - box.top);
}

/**
 * 站内触达编辑页的外壳（src/features/onsite/OnsiteEditorPage.tsx，Task 30）给的：顶栏页签「创意 | 投放 | 数据」、不在「创意」时盖在画布上的那一页（投放 / 数据），
 * 发布区要带上的「投放」页签里还没投出去的改动。画布一直挂着（换页签不重开编辑器、撤销历史还在），被盖住时不可聚焦（inert）。
 */
export type OnsiteShell = {
  tabs: ReactNode;
  pane: ReactNode | null;
  updateInput?: OnsiteUpdateInput | null;
  refreshKey?: number;
  onView?: (v: OnsiteView) => void;
  hideUpdate?: boolean;
  /** A/B「两版创意」（Task 32）：现在看哪一版、换版本（不给 = 没做两版创意，顶栏没有切换） */
  variant?: { view: "original" | "b"; onChange: (v: "original" | "b") => void };
};

export function OnsiteEditor({ id, preview, data, refresh, shell }: { id: string; preview: boolean; data: Bootstrap; refresh: () => Promise<void>; shell?: OnsiteShell }) {
  const variantB = shell?.variant?.view === "b";
  const edVariant = useMemo(() => (variantB ? { testId: "b", editable: true } : null), [variantB]);
  const ed = useLpEditor(id, data.workspace.role, edVariant, true);
  const { handle, session, draft } = ed;
  const view = ed.onsiteView;
  usePageTitle(view?.name);
  const root = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1440);
  useEffect(() => {
    const el = root.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [view === null]); // eslint-disable-line react-hooks/exhaustive-deps
  const wide = width >= WIDE;
  const compact = width < COMPACT;
  const [side, setSide] = useState<Side>(null);
  const [media, setMedia] = useState<"insert" | "replace" | null>(null);
  const backdrop = useBackdrop(id, view?.backdrop?.image ?? null);
  // 「投放 / 数据」页签盖在画布上：画布、图层、右栏都还在（换回「创意」不重开），只是不可聚焦；选中的元素与检视面板先收起
  const paneOpen = !!shell?.pane && !preview;
  const paneRef = useRef(paneOpen);
  paneRef.current = paneOpen;
  useEffect(() => {
    if (!paneOpen || !handle) return;
    handle.clearSelection();
    handle.closeInspector();
    setSide(null);
  }, [paneOpen, handle]);
  // 底图换了（客户站上传截图）：存下后取一次
  const [shotPick, setShotPick] = useState(false);

  // A/B「两版创意」换版本（Task 32）：先把这一版没存的改动存好（存不上就不切），收起选中与检视面板，再换路由（画布整份载入另一版）
  const switchBlocked = ed.aiRunning ? t("AI 正在改，等这一轮结束再切换版本") : null;
  const switchVariant = useCallback(
    async (v: "original" | "b") => {
      const sv = shell?.variant;
      if (!sv || v === sv.view || (ed.switching && !ed.switchFailed)) return;
      if (switchBlocked) return void toast.info(switchBlocked, { id: "onsite-variant-blocked", ...ONSITE_TOAST });
      if (draft.status !== "conflict" && !ed.switchFailed) {
        try {
          await draft.flush();
        } catch (e) {
          return void toast.error(t("你的修改还没存好，先不切换：{error}", { error: (e as Error).message }), ONSITE_TOAST);
        }
      }
      handle?.clearSelection();
      if (handle?.inspector().open) handle.closeInspector();
      sv.onChange(v);
    },
    [shell?.variant, ed.switching, ed.switchFailed, switchBlocked, draft, handle],
  );
  const switchRef = useRef(switchVariant);
  switchRef.current = switchVariant;
  // ⌥B：在原版 / 版本 B 之间切（与落地页编辑器同一个键；输入框、富文本里不抢）
  useEffect(() => {
    if (!shell?.variant || preview) return;
    const onKey = (e: KeyboardEvent) => {
      if (paneRef.current || !e.altKey || e.metaKey || e.ctrlKey || e.isComposing || e.code !== "KeyB" || e.repeat) return;
      const el = e.target as HTMLElement | null;
      if (el?.closest?.("input, textarea, select, [contenteditable='true'], [data-composer-root]") || handle?.rteActive()) return;
      e.preventDefault();
      void switchRef.current(shell.variant!.view === "b" ? "original" : "b");
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [shell?.variant, preview, handle]);

  // 点弹窗空白处：打开「弹窗设置」
  useEffect(() => ed.setBlankClick(() => !preview && setSide("settings")), [ed, preview]);
  // Kumi 表单组件的画布预览（与落地页同一套）
  useKumiFormPreview(handle);
  // 检查：草稿存好后重新算（服务端编译信封）
  const refreshCheck = ed.refreshCheck;
  useEffect(() => {
    if (draft.status !== "saved" || draft.loading) return;
    const timer = setTimeout(() => void refreshCheck(), 500);
    return () => clearTimeout(timer);
  }, [draft.rev, draft.status, draft.loading, refreshCheck]);

  // 画布外（图层、浮动工具条）按 Esc：退出选择（画布帧里的 Esc 是编辑器自己的「退一层」；输入框、对话框、菜单、右栏、AI 面板里的 Esc 各有各的用处）
  useEffect(() => {
    if (!handle || preview) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (paneRef.current) return;
      if (e.key !== "Escape" || e.defaultPrevented || el?.closest?.("input, textarea, select, [contenteditable='true'], [role='dialog'], [role='menu'], [data-composer-root], [data-pt-panel], [data-onsite-settings], [data-onsite-check], [data-lp-ai-drawer]")) return;
      if (!handle.selectedIds().length) return;
      e.preventDefault();
      handle.clearSelection();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [handle, preview]);

  /** 现在的位置（投放规则 rules.placement；改了就地重画，不进 ⌘Z） */
  const [position, setPositionState] = useState<number | null>(null);
  const positionNow = position ?? view?.envelope.position ?? null;
  // PC / 手机：只看焦点那一端（另一端隐藏，同数据层的专注布局）。两种看法（顶栏切换）：
  //   聚焦弹窗（默认）——弹窗按 100%（放不下时取放得下的最大比例）摆在画布中间，露出周围的页面局部；悬浮条贴着画布上沿 / 下沿；
  //   看整页——整个视口（帧）缩放到放得下，帧水平居中、帧顶可见。
  // 相机只按这几个时机摆一次（换端、换看法、画布变宽窄、重开编辑器），改内容时不动；平移用编辑器自己的滚轮输入（宿主驱动相机）
  const focus = handle?.focusFrame() ?? "pc";
  const [viewMode, setViewMode] = useState<CanvasView>("popup");
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const setContainer = ed.setContainer;
  const mountRef = useCallback(
    (el: HTMLDivElement | null) => {
      canvasRef.current = el;
      setContainer(el);
    },
    [setContainer],
  );
  useEffect(() => {
    if (!handle || preview) return;
    const el = canvasRef.current;
    if (!el) return;
    // 窄屏时右栏是盖在画布上的抽屉：摆相机按露出来的那一块算
    const inset = !(wide && (ed.canEdit || side === "settings" || side === "check")) && side !== null ? Math.min(360, el.clientWidth) : 0;
    const raf = requestAnimationFrame(() => placeCamera(handle, el, focus, viewMode, positionNow, inset));
    return () => cancelAnimationFrame(raf);
  }, [handle, focus, preview, width, side, viewMode, positionNow]); // eslint-disable-line react-hooks/exhaustive-deps

  // ⌘Z / ⇧⌘Z 在画布外也撤销编辑器自己的历史（同落地页）
  useEffect(() => {
    if (!handle || preview) return;
    const onKey = (e: KeyboardEvent) => {
      if (paneRef.current) return;
      if (e.defaultPrevented || !(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "z" || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el?.closest("input, textarea, [contenteditable='true'], [data-composer-root], [role='dialog'], [data-pt-panel], [data-lp-canvas-mount]")) return;
      e.preventDefault();
      if (e.shiftKey) handle.redo();
      else handle.undo();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [handle, preview]);

  // 粘贴图片：上传成图片资产，选中的是图片就替换，否则插一张
  useEffect(() => {
    if (!handle || preview || ed.locked) return;
    const onPaste = (e: ClipboardEvent) => {
      if (paneRef.current) return;
      const el = e.target as HTMLElement | null;
      if (el?.closest("input, textarea, [data-composer-root], [role='dialog']")) return;
      const file = Array.from(e.clipboardData?.files ?? []).find((f) => f.type.startsWith("image/"));
      if (!file) return;
      e.preventDefault();
      const replacing = handle.describe()[0]?.kind === "image" && handle.selectedIds().length === 1;
      void toast.promise(
        uploadImage(id, file).then((url) => (replacing ? replaceMedia(handle, url) : void insertMedia(handle, "image", url))),
        { loading: t("正在上传图片…"), success: replacing ? t("图片已替换") : t("图片已插入"), error: (err: Error) => err.message },
      );
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, [handle, preview, ed.locked, id]);

  const askAi = ed.askAi;
  const host: HostActions = useMemo(
    () => ({
      aiCopy: (info) => {
        if (!handle) return;
        const doc = new DOMParser().parseFromString(handle.getHtml(), "text/html");
        const text = (doc.querySelector(`[data-pt-id="${CSS.escape(info.ptId)}"]`)?.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
        const name = handle.generalSettings(info.ptId)?.name || kindLabel(info.kind);
        handle.closeInspector();
        askAi(t("给「{name}」这段文字三个更好的版本，让我挑一个再改上：「{text}」", { name, text }), false, ONSITE_MESSAGING_NAME);
        setSide("ai");
      },
      replaceImage: () => setMedia("replace"),
      aiImage: () => setMedia("replace"),
      saveComponent: () => undefined,
    }),
    [handle, askAi],
  );

  const onInsert = useCallback(
    (item: OnsiteInsertItem) => {
      if (!handle) return;
      if ("kind" in item) {
        if (item.needsSrc) return setMedia("insert");
        handle.insertAt(item.kind);
        return;
      }
      handle.insertFragment(item.fragment());
    },
    [handle],
  );
  const formToButton = useCallback(
    async (ptId: string) => {
      if (!handle) return;
      const html = await formButtonHtml(handle, ptId, id);
      if (!html) return void toast.error(t("这份表单还没选或还没发布：先在右侧「设置」里选一份已发布的表单"), ONSITE_TOAST);
      handle.applyOps([{ op: "replace", id: ptId, html }]);
      toast.success(t("已改成按钮：点了在新窗口打开表单页"), { ...ONSITE_TOAST, action: { label: t("undo::撤回"), onClick: () => handle.undo() } });
    },
    [handle, id],
  );
  const fixMobileMask = useCallback(() => {
    if (!handle) return;
    if (variantB) return void toast.info(t("弹窗设置与位置两版共用：切回「原版」改，两版一起生效"), ONSITE_TOAST);
    handle.commitEnvelope(resolveFrame({ ...resolveFrame(handle.envelope()), mobileMask: false, mobilePosition: POSITION_BOTTOM_CENTER }));
  }, [handle, variantB]);

  // 位置是投放规则的一项（rules.placement，Task 28）：选了就改规则（草稿 / 已停止时），再重新载入创意（信封里的位置跟着规则）
  const [placing, setPlacing] = useState(false);
  // 版本 B：弹窗设置、位置、底图两版共用（服务端版本 B 保存沿用原版的、AI 在版本 B 上改被拒）——这里也只读，说明指向原版
  const sharedLock = variantB ? t("弹窗设置与位置两版共用：切回「原版」改，两版一起生效") : null;
  const placementLock = sharedLock ?? (view && view.status !== "draft" && view.status !== "stopped" ? t("投放中的位置在「更新投放」里改") : null);
  const writePlacement = useCallback(
    async (placement: "center" | "bottom_right" | "top" | "bottom") => {
      const cur = await getOnsite(id);
      await setOnsiteTargeting(id, { baseUpdatedAt: cur.updatedAt, rules: { ...(cur.rules as Record<string, unknown>), placement } as never });
      const pos = POSITION_OF_PLACEMENT[placement]!;
      ed.setPosition(pos);
      setPositionState(pos);
    },
    [id, ed],
  );
  // AI 改了位置（写进投放规则）：同一句提示，撤回 = 把规则改回
  useEffect(
    () =>
      ed.setPlacementNotice((after, before) => {
        setPositionState(POSITION_OF_PLACEMENT[after] ?? null);
        toast.success(t("AI 改了位置"), {
          ...ONSITE_TOAST,
          id: "onsite-placement",
          description: t("位置随投放规则保存，不在 ⌘Z 里"),
          ...(before ? { action: { label: t("undo::撤回"), onClick: () => void writePlacement(before as "center").catch((e: Error) => toast.error(t("位置没改成：{error}", { error: e.message }), ONSITE_TOAST)) } } : {}),
        });
      }),
    [ed, writePlacement],
  );
  const pickPlacement = useCallback(
    async (p: Pos) => {
      const before = positionNow === null ? null : PLACEMENT_OF_POSITION[positionNow];
      setPlacing(true);
      try {
        await writePlacement(PLACEMENT_OF[p]);
        toast.success(t("位置改好了"), {
          ...ONSITE_TOAST,
          id: "onsite-placement",
          description: t("位置随投放规则保存，不在 ⌘Z 里"),
          ...(before
            ? { action: { label: t("undo::撤回"), onClick: () => void writePlacement(before).catch((e: Error) => toast.error(t("位置没改成：{error}", { error: e.message }))) } }
            : {}),
        });
      } catch (e) {
        toast.error(t("位置没改成：{error}", { error: (e as Error).message }), ONSITE_TOAST);
      } finally {
        setPlacing(false);
      }
    },
    [writePlacement, positionNow],
  );

  // 「跳到页面某块」能选的块：目标 Kumi 页成品里带 id 的区块（锚点）
  const anchors = useMemo(() => {
    if (!backdrop.html) return [];
    const doc = new DOMParser().parseFromString(backdrop.html, "text/html");
    return Array.from(doc.querySelectorAll("section[id], [data-pt-block][id]"))
      .map((el) => ({ id: el.id, label: el.getAttribute("data-pt-name") || el.id }))
      .filter((a) => /^[A-Za-z][\w-]*$/.test(a.id));
  }, [backdrop.html]);

  // 窄时检视面板打开就收起右边的抽屉
  const inspectorNow = !!handle?.inspector().open;
  useEffect(() => {
    if (inspectorNow && !wide) setSide(null);
  }, [inspectorNow, wide]);

  const sideToggle = (s: Exclude<Side, null>) => () => {
    if (side !== s && !wide && handle?.inspector().open) handle.closeInspector();
    setSide((cur) => (cur === s ? null : s));
  };

  if (ed.loadError)
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center px-6">
        <EmptyState
          icon={Megaphone}
          title={ed.loadError.status === 404 || ed.loadError.status === 403 ? t("找不到这条站内触达") : t("站内触达没打开")}
          description={ed.loadError.status === 404 || ed.loadError.status === 403 ? t("它可能已被删除，或者没有分享给你。") : ed.loadError.message}
          action={<Button onClick={() => go({ name: "assets" })}>{t("返回资产库")}</Button>}
        />
      </div>
    );
  if (!view)
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <Spinner label={t("正在加载…")} />
      </div>
    );

  const history = handle?.history();
  const insp = handle?.inspector();
  const inspectorOpen = !!insp?.open && !insp.hidden && !preview;
  const showAi = ed.canEdit && !preview;
  const panelOpen = side === "settings" || side === "check";
  const aiDocked = wide && (showAi || panelOpen);
  const reserve = inspectorOpen && (width >= FOUR_COLUMNS || !aiDocked || panelOpen);
  const frame = handle ? resolveFrame(handle.envelope()) : view.envelope;
  const formLabel = isStickyPosition(frame.position) ? t("悬浮条") : t("弹窗");
  const blocking = ed.onsiteCheck?.items.filter((i) => i.severity === "block").length ?? 0;
  const chips: PanelChip[] | undefined = ed.canEdit
    ? [
        { id: "three", label: t("出三版文案"), icon: Sparkles, onPick: () => (askAi(t("给这条站内触达出三版文案，按依据写，三版要有真正的差别，让我挑一个再改上"), true, ONSITE_MESSAGING_NAME), setSide("ai")) },
        { id: "tone", label: t("按画像换语气"), icon: MessageSquareQuote, onPick: () => (askAi(t("按依据里的画像换一下标题和正文的语气，其余不动"), true, ONSITE_MESSAGING_NAME), setSide("ai")) },
      ]
    : undefined;
  const aiPanel = showAi ? (
    <AiPanel
      assetId={id}
      assetName={view.name}
      module="landing_page"
      data={data}
      refresh={refresh}
      onBeforeSend={ed.beforeSend}
      onEdited={ed.onEdited}
      onRunStateChange={ed.setAiRunning}
      onSendFailed={ed.sendFailed}
      onDetached={ed.panelDetached}
      request={ed.aiRequest}
      chips={chips}
      sessionTitle={t("改站内触达「{name}」", { name: view.name })}
      editorContext={shell?.variant ? { module: "landing_page", kind: "onsite_message", assetId: id, view: variantB ? "b" : "original" } : null}
      copy={{ subtitle: t("这条站内触达的会话"), title: t("让 AI 改这条站内触达"), description: t("改文案、出三版、按画像换语气、调外观……说一句就改，改动当场出现在画布上，⌘Z 能撤回。"), placeholder: t("改哪一块，或者说想要的感觉…") }}
      extra={<BasisStrip basis={view.basis} />}
    />
  ) : null;
  const rightPanel =
    side === "settings" && handle && !preview ? (
      <OnsiteSettingsPanel handle={handle} editable={ed.canEdit && !ed.locked && !variantB} onClose={() => setSide(null)} placement={{ onPick: (p) => void pickPlacement(p), busy: placing, locked: placementLock, position: positionNow }} />
    ) : side === "check" && handle && !preview ? (
      <OnsiteCheckPanel check={ed.onsiteCheck} handle={handle} editable={ed.canEdit && !ed.locked} onClose={() => setSide(null)} onFixMobileMask={fixMobileMask} onFormToButton={(p) => void formToButton(p)} />
    ) : null;
  const drawerOpen = side !== null;

  return (
    // overflow-clip：与落地页编辑器同一条——外层永不滚动
    <div ref={root} data-lp-editor={id} data-lp-onsite-editor className="relative flex min-h-0 flex-1 flex-col overflow-clip">
      <OnsiteTopBar
        name={view.name}
        formLabel={formLabel}
        handle={handle}
        status={draft.status}
        saveError={draft.error}
        showSave={ed.canEdit}
        canUndo={!!history?.canUndo}
        canRedo={!!history?.canRedo}
        editable={!!handle && !ed.locked}
        preview={preview}
        compact={compact && !paneOpen}
        blocking={blocking}
        onBack={() => go({ name: "assets" })}
        onInsert={onInsert}
        settings={{ open: side === "settings", onToggle: sideToggle("settings") }}
        check={{ open: side === "check", onToggle: sideToggle("check") }}
        view={{ mode: viewMode, onChange: setViewMode }}
        onPreview={() => (preview ? replaceRoute({ name: "onsiteEdit", id }) : (void draft.flush().catch(() => {}), go({ name: "onsiteEdit", id, tab: "preview" })))}
        canEdit={ed.canEdit}
        aiToggle={showAi && !wide ? { open: side === "ai", onToggle: sideToggle("ai") } : undefined}
        publish={!preview ? <PublishControl id={id} canEdit={ed.canEdit} compact={false} updateInput={shell?.updateInput ?? null} refreshKey={shell?.refreshKey} onView={shell?.onView} hideUpdate={shell?.hideUpdate} /> : undefined}
        tabs={shell?.tabs}
        creative={!paneOpen}
        variant={shell?.variant ? <VariantSwitch view={shell.variant.view} changes={null} onChange={(v) => void switchVariant(v)} blocked={switchBlocked} /> : undefined}
      />
      <EditorBanner ed={ed} hasTest={!!shell?.variant} onOriginal={() => void switchVariant("original")} abLock={null} />
      {variantB && !paneOpen && !preview && <VariantBar onOriginal={() => void switchVariant("original")} note={t("：只改文案、图片和按钮，没改的地方两版一样；弹窗设置与位置两版共用，在原版里改。")} />}
      {paneOpen && <div className="absolute inset-x-0 top-12 bottom-0 z-50 flex min-h-0 flex-col bg-canvas" data-onsite-pane>{shell!.pane}</div>}
      <div className="relative flex min-h-0 flex-1" inert={paneOpen || undefined}>
        {session && !preview && <LeftPanel pageId={id} session={session} tab="layers" onTab={() => undefined} only={["layers"]} locked={ed.locked} busy={ed.aiRunning} componentsKey={0} onSaveSelection={() => undefined} onApplySource={() => null} className={compact ? "w-[232px]" : "w-[256px]"} />}
        <div className={cn("relative min-h-0 min-w-0 flex-1 bg-canvas", preview && "hidden")} data-lp-canvas>
          <div className="absolute inset-y-0 left-0" style={{ right: reserve ? INSPECTOR_W : 0 }}>
            {/* 底图在画布帧底下（帧透明）：弹窗按真实尺寸叠在页面上 */}
            <OnsiteBackdrop handle={handle} tick={ed.tick} data={backdrop} />
            <div
              ref={mountRef}
              className="relative h-full w-full"
              style={{ "--lp-inspector-w": `${reserve ? INSPECTOR_W : AI_W}px` } as React.CSSProperties}
              data-lp-canvas-mount
              data-lp-onsite-canvas
              data-lp-focus-only={focus}
            />
            {backdrop.view?.kind === "site" && ed.canEdit && !preview && !variantB && (
              <div className="pointer-events-auto absolute bottom-3 left-3 z-30 flex items-center gap-2 rounded-md border border-border-soft bg-surface px-2 py-1 shadow-pop" data-onsite-shot>
                <span className="text-micro text-ink-3">{view.backdrop?.image ? t("底图是你上传的网站截图") : t("底图是示意：上传一张网站截图，看弹窗在真实页面上的样子")}</span>
                <Button size="sm" variant="secondary" onClick={() => setShotPick(true)} data-onsite-shot-upload>
                  {view.backdrop?.image ? t("换截图") : t("上传网站截图")}
                </Button>
                {view.backdrop?.image && (
                  <Button size="sm" variant="ghost" onClick={() => (ed.setBackdrop(null), ed.setOnsiteView({ ...view, backdrop: { image: null } }))}>
                    {t("去掉")}
                  </Button>
                )}
              </div>
            )}
          </div>
          {!session && !ed.rejection && (
            <div className="absolute inset-0 flex items-center justify-center">
              <Spinner label={t("正在打开画布…")} />
            </div>
          )}
          {ed.rejection && (
            <div className="absolute inset-0 flex items-center justify-center px-6">
              <EmptyState icon={Megaphone} title={t("这条站内触达的创意打不开")} description={t("内容不是编辑器能改的格式：{reason}", { reason: ed.rejection.message })} />
            </div>
          )}
        </div>
        {preview && <OnsitePreview id={id} backdrop={backdrop} />}
        {(aiPanel || rightPanel) &&
          (aiDocked ? (
            <div className={cn("flex min-h-0 shrink-0 border-l border-divider", preview && "hidden")} style={{ width: AI_W }}>
              {rightPanel}
              {aiPanel && <div className={cn("flex min-h-0 w-full", rightPanel && "hidden")}>{aiPanel}</div>}
            </div>
          ) : (
            <div className={cn("absolute inset-y-0 right-0 z-40 flex w-[min(360px,100%)] border-l border-divider bg-surface shadow-pop", !drawerOpen && "hidden", preview && "hidden")} data-lp-ai-drawer>
              {rightPanel}
              {aiPanel && <div className={cn("flex min-h-0 w-full", (rightPanel || side !== "ai") && "hidden")}>{aiPanel}</div>}
            </div>
          ))}
      </div>
      {session && (
        <CanvasSlots
          session={session}
          host={host}
          locked={ed.locked}
          busy={ed.aiRunning}
          readOnly={ed.readOnly}
          inspectorTop={handle ? <OnsiteElementCard handle={handle} editable={ed.canEdit && !ed.locked} anchors={anchors} formPrefix={`${location.origin}/f/`} onFormToButton={(p) => void formToButton(p)} /> : null}
        />
      )}
      <MediaDialog
        pageId={id}
        kind={media || shotPick ? "image" : null}
        mode={media === "replace" ? "replace" : "insert"}
        title={shotPick ? t("上传网站截图") : undefined}
        onClose={() => (setMedia(null), setShotPick(false))}
        onPick={(url) => {
          if (shotPick) {
            ed.setBackdrop(url);
            ed.setOnsiteView({ ...view, backdrop: { image: url } });
            setShotPick(false);
            return;
          }
          if (!handle || !media) return;
          if (media === "replace") replaceMedia(handle, url);
          else insertMedia(handle, "image", url);
        }}
      />
    </div>
  );
}
