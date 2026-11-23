/**
 * 落地页编辑器的弹窗画布模式（mode: "onsite"；计划 2026-11-22-ptengine-native Task 27，设计 §9.6，静态稿 p5-03）：
 * 编辑站内触达的创意——同一套外壳（顶栏、图层、画布、浮动工具条与检视面板、AI 面板），换了的只有：
 *   - 画布：帧 PC 1440 / 手机 375，帧透明、底下是目标页面（Kumi 页现编的成品或客户站截图，OnsiteBackdrop），弹窗 / 悬浮条按真实尺寸叠在上面；
 *     遮罩与位置由信封决定（onsiteHost renderEnvelope），点弹窗空白处打开「弹窗设置」；
 *   - 组件：插入组只给弹窗组件集，左栏只有图层；关闭按钮删掉当场撤回并说明（服务端同样拒收）；
 *   - 右栏：AI 面板（顶上固定一行依据；芯片「出三版文案」「按画像换语气」，用 onsite-messaging 技能发）/「弹窗设置」/「检查」三者互斥；
 *   - 检视面板顶上：按钮「点了做什么」、Kumi 表单「改成按钮」、关闭按钮的说明。
 * 发布、投放规则、数据在站内触达的编辑页（Task 29 / 30 的外壳「创意 | 投放」）里接上；这里不放没接上的按钮。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Megaphone, MessageSquareQuote, Sparkles } from "lucide-react";
import type { Bootstrap } from "../../../../../shared/types";
import { go, replaceRoute } from "@/app/useRoute";
import { usePageTitle } from "@/app/pageTitle";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { AiPanel, type PanelChip } from "@/features/modules/AiPanel";
import { ONSITE_MESSAGING_NAME } from "../../../../../shared/builtin-skills.ts";
import { ONSITE_FRAME_HEIGHT, ONSITE_FRAME_SPECS, POSITION_BOTTOM_CENTER, isStickyPosition, resolveFrame } from "../../../../../shared/onsite/creative.ts";
import { EditorBanner } from "../EditorBanner";
import { insertMedia, replaceMedia } from "../editorHost";
import { installKumiFormPreview } from "../kumiFormComponent";
import { LeftPanel } from "../left/LeftPanel";
import { MediaDialog, uploadImage } from "../MediaDialog";
import { CanvasSlots } from "../slots/CanvasSlots";
import type { HostActions } from "../slots/actions";
import { kindLabel } from "../slots/actions";
import { OnsiteTopBar } from "../TopBar";
import { useLpEditor } from "../useLpEditor";
import type { OnsiteInsertItem } from "../onsiteModel";
import { OnsiteBackdrop, useBackdrop } from "./OnsiteBackdrop";
import { BasisStrip, OnsiteCheckPanel, OnsiteElementCard, OnsiteSettingsPanel, PLACEMENT_OF, formButtonHtml, type Pos } from "./OnsitePanels";
import { getOnsite, setOnsiteTargeting } from "@/features/onsite/api";
import { OnsitePreview } from "../PreviewPane";

const WIDE = 1180;
const COMPACT = 1500;
const INSPECTOR_W = 300;
const AI_W = 360;
const FOUR_COLUMNS = 1500;

type Side = "ai" | "settings" | "check" | null;

export function OnsiteEditor({ id, preview, data, refresh }: { id: string; preview: boolean; data: Bootstrap; refresh: () => Promise<void> }) {
  const ed = useLpEditor(id, data.workspace.role, null, true);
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
  // 底图换了（客户站上传截图）：存下后取一次
  const [shotPick, setShotPick] = useState(false);

  // 点弹窗空白处：打开「弹窗设置」
  useEffect(() => ed.setBlankClick(() => !preview && setSide("settings")), [ed, preview]);
  // Kumi 表单组件的画布预览（与落地页同一套）
  const handleRef = useRef(handle);
  handleRef.current = handle;
  useEffect(() => installKumiFormPreview(() => handleRef.current), []);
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
      if (e.key !== "Escape" || e.defaultPrevented || el?.closest?.("input, textarea, select, [contenteditable='true'], [role='dialog'], [role='menu'], [data-composer-root], [data-pt-panel], [data-onsite-settings], [data-onsite-check], [data-lp-ai-drawer]")) return;
      if (!handle.selectedIds().length) return;
      e.preventDefault();
      handle.clearSelection();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [handle, preview]);

  // PC / 手机：只看焦点那一端（另一端隐藏，同数据层的专注布局），缩放到这一端整屏放得下，再把弹窗带进视野——
  // 弹窗是按真实尺寸叠在整屏页面上的，两端并排时一屏只剩四分之一大小，看不清
  const focus = handle?.focusFrame() ?? "pc";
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
    const raf = requestAnimationFrame(() => {
      const fw = focus === "pc" ? ONSITE_FRAME_SPECS[0]!.width : ONSITE_FRAME_SPECS[1]!.width;
      const fh = ONSITE_FRAME_HEIGHT[focus];
      // 整个视口（帧）放得下：留出帧栏与缩放控件的高度
      const z = Math.min(1, (el.clientWidth - 96) / fw, (el.clientHeight - 150) / fh);
      if (z > 0.1) handle.setZoom(Math.floor(z * 100) / 100);
      handle.reveal("pt-content");
    });
    return () => cancelAnimationFrame(raf);
  }, [handle, focus, preview, width, side]); // eslint-disable-line react-hooks/exhaustive-deps

  // ⌘Z / ⇧⌘Z 在画布外也撤销编辑器自己的历史（同落地页）
  useEffect(() => {
    if (!handle || preview) return;
    const onKey = (e: KeyboardEvent) => {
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
      if (!html) return void toast.error(t("这份表单还没选或还没发布：先在右侧「设置」里选一份已发布的表单"));
      handle.applyOps([{ op: "replace", id: ptId, html }]);
      toast.success(t("已改成按钮：点了在新窗口打开表单页"), { action: { label: t("undo::撤回"), onClick: () => handle.undo() } });
    },
    [handle, id],
  );
  const fixMobileMask = useCallback(() => {
    if (!handle) return;
    handle.commitEnvelope(resolveFrame({ ...resolveFrame(handle.envelope()), mobileMask: false, mobilePosition: POSITION_BOTTOM_CENTER }));
  }, [handle]);

  // 位置是投放规则的一项（rules.placement，Task 28）：选了就改规则（草稿 / 已停止时），再重新载入创意（信封里的位置跟着规则）
  const [placing, setPlacing] = useState(false);
  const placementLock = view && view.status !== "draft" && view.status !== "stopped" ? t("投放中的位置在「更新投放」里改") : null;
  const pickPlacement = useCallback(
    async (p: Pos) => {
      setPlacing(true);
      try {
        await draft.flush();
        const cur = await getOnsite(id);
        await setOnsiteTargeting(id, { baseUpdatedAt: cur.updatedAt, rules: { ...(cur.rules as Record<string, unknown>), placement: PLACEMENT_OF[p] } as never });
        await ed.reload();
        toast.success(t("位置改好了"), { id: "onsite-placement" });
      } catch (e) {
        toast.error(t("位置没改成：{error}", { error: (e as Error).message }));
      } finally {
        setPlacing(false);
      }
    },
    [draft, id, ed],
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
      copy={{ subtitle: t("这条站内触达的会话"), title: t("让 AI 改这条站内触达"), description: t("改文案、出三版、按画像换语气、调外观……说一句就改，改动当场出现在画布上，⌘Z 能撤回。"), placeholder: t("改哪一块，或者说想要的感觉…") }}
      extra={<BasisStrip basis={view.basis} />}
    />
  ) : null;
  const rightPanel =
    side === "settings" && handle && !preview ? (
      <OnsiteSettingsPanel handle={handle} editable={ed.canEdit && !ed.locked} onClose={() => setSide(null)} placement={{ onPick: (p) => void pickPlacement(p), busy: placing, locked: placementLock }} />
    ) : side === "check" && handle && !preview ? (
      <OnsiteCheckPanel check={ed.onsiteCheck} handle={handle} editable={ed.canEdit && !ed.locked} onClose={() => setSide(null)} onFixMobileMask={fixMobileMask} onFormToButton={(p) => void formToButton(p)} />
    ) : null;
  const drawerOpen = side !== null;

  return (
    <div ref={root} data-lp-editor={id} data-lp-onsite-editor className="relative flex min-h-0 flex-1 flex-col">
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
        compact={compact}
        blocking={blocking}
        onBack={() => go({ name: "assets" })}
        onInsert={onInsert}
        settings={{ open: side === "settings", onToggle: sideToggle("settings") }}
        check={{ open: side === "check", onToggle: sideToggle("check") }}
        onPreview={() => (preview ? replaceRoute({ name: "onsiteEdit", id }) : (void draft.flush().catch(() => {}), go({ name: "onsiteEdit", id, tab: "preview" })))}
        canEdit={ed.canEdit}
        aiToggle={showAi && !wide ? { open: side === "ai", onToggle: sideToggle("ai") } : undefined}
      />
      <EditorBanner ed={ed} hasTest={false} onOriginal={() => undefined} abLock={null} />
      <div className="relative flex min-h-0 flex-1">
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
            {backdrop.view?.kind === "site" && ed.canEdit && !preview && (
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
