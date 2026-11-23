import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { LayoutPanelTop, Lock, MessageCircleQuestion, Settings2, Sparkles, SquareSplitHorizontal } from "lucide-react";
import type { ElementInfo } from "@ptengine/lp-editor";
import type { Bootstrap } from "../../../../shared/types";
import type { LandingPageTab } from "@/app/routes";
import { LP_EDITOR_DATA_LAYER, LP_EDITOR_VARIANT_B, type LpDataAt } from "@/app/routes";
import { go, replaceRoute } from "@/app/useRoute";
import { canEdit as canEditRole } from "@/app/permissions";
import { usePageTitle } from "@/app/pageTitle";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { AiPanel, type PanelChip } from "@/features/modules/AiPanel";
import { updateLandingSettings } from "../api";
import { EditorBanner } from "./EditorBanner";
import { insertMedia, replaceMedia } from "./editorHost";
import { installKumiFormPreview } from "./kumiFormComponent";
import { LeftPanel, type LeftTab } from "./left/LeftPanel";
import { MediaDialog, uploadImage } from "./MediaDialog";
import type { MediaKind } from "./InsertMenu";
import { PageCheck } from "./PageCheck";
import { dismissImportRisks } from "../import/api";
import { PreviewPane } from "./PreviewPane";
import { previewWidths, restorePreviewFrames } from "./PreviewFrames";
import { SaveComponentDialog } from "./SaveComponentDialog";
import { CanvasSlots } from "./slots/CanvasSlots";
import { DesignSpecStrip } from "./DesignSpecStrip";
import { PlanStrip, usePlanArrival } from "./PlanStrip";
import { kindLabel, type HostActions } from "./slots/actions";
import { TopBar } from "./TopBar";
import { useLpEditor } from "./useLpEditor";
import { OnsiteEditor } from "./onsite/OnsiteEditor";
import { useFontAutoResolve } from "./fonts/useFontAutoResolve";
import { VersionsDrawer } from "./VersionsDrawer";
import { QuickImageGen, type QuickImageTarget } from "./quick-image/QuickImageGen";
import { DataStrip, LANE_AI_W, LANE_W, laneShown, useDataLayer } from "./block-data/DataLayer";
import { DataLane } from "./block-data/BlockDataBar";
import { BlockDataCard } from "./block-data/BlockDataCard";
import { SuggestionHostContext, useSuggestionHostValue } from "./block-data/suggestionHost";
import { SuggestionPreviewBar } from "./block-data/SuggestionPreviewBar";
import { fixBlockText, scopeText, suggestAllText } from "./block-data/suggestionText";
import { LP_ANALYSIS_NAME } from "../../../../shared/builtin-skills.ts";
import { useAbTests, type AbTests } from "@/features/abtests/useAbTests";
import { useNewAbTest } from "@/features/abtests/NewAbTestEntry";
import { VariantBar, VariantSwitch, type VariantView } from "@/features/abtests/VariantSwitch";
import { AbTestSettingsDrawer } from "@/features/abtests/AbTestSettingsDrawer";
import { AbBlockCard, AbToolbarActions } from "@/features/abtests/AbBlockCard";
import type { EditorContext } from "../../../../shared/editor-context.ts";
import { PrereqDialog } from "@/features/abtests/PrereqDialog";
import { useAlign, VariantHealthBar } from "@/features/abtests/AlignDialog";
import { AbTestHostContext, type AbTestHost } from "@/features/abtests/host";
import { CanvasMarks, type AbMark } from "@/features/abtests/CanvasMarks";
import { changeLabel } from "@/features/abtests/model";
import { blockHtml, blockIn } from "@/features/abtests/dom";
import { restoreAbTest, trashAbTest } from "@/features/abtests/api";
import type { AbTestPrereq } from "../../../../shared/abtests/api.ts";
import type { LayerAbMarks } from "./left/LayersPanel";

/** 宽于 WIDE 时 AI 面板占右边一列，否则盖在画布上（顶栏「AI」开关）；窄于 COMPACT 时顶栏插入组收成菜单、次要按钮只留图标 */
const WIDE = 1180;
const COMPACT = 1500;
/** 停靠的检视面板宽度（src/styles/base.css 里 [data-pt-panel] 按 --lp-inspector-w 取）；右栏（AI 面板）宽度；够摆四栏（左栏 + 画布 + 检视 + AI）的宽度 */
const INSPECTOR_W = 300;
const AI_W = 360;
const FOUR_COLUMNS = 1500;

/** AI 面板（或页面检查、测试设置）占着右边一列 */
const showAiColumn = (canEdit: boolean, preview: boolean, sideOpen: boolean) => (canEdit || sideOpen) && !preview;

/** 选中元素的文字（「AI 改文案」引用用）：最多 300 字 */
function elementText(source: string, ptId: string): string {
  const doc = new DOMParser().parseFromString(source, "text/html");
  const el = doc.querySelector(`[data-pt-id="${CSS.escape(ptId)}"]`);
  return (el?.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
}

/** 选中元素在焦点帧里的显示尺寸（快捷出图按它取最近的比例）；量不到时 null */
function measureElement(handle: { focusFrame(): string }, ptId: string): { width: number; height: number } | null {
  const frame = document.querySelector<HTMLIFrameElement>(`iframe[data-pt-frame="${handle.focusFrame()}"]`);
  const r = frame?.contentDocument?.querySelector(`[data-pt-id="${CSS.escape(ptId)}"]`)?.getBoundingClientRect();
  return r && r.width > 0 && r.height > 0 ? { width: r.width, height: r.height } : null;
}

type EditorProps = {
  id: string;
  /** onsite = 站内触达的弹窗画布（onsite/OnsiteEditor.tsx，计划 2026-11-22-ptengine-native Task 27）；不给 = 落地页，与原来完全一样 */
  mode?: "page" | "onsite";
  tab?: LandingPageTab;
  /** 开着「区块数据」层（地址 #/landing-pages/<id>/edit/data；开关同步回地址，刷新、分享链接都保持） */
  dataLayer?: boolean;
  /** 看的是 A/B 测试的版本 B（#/landing-pages/<id>/edit/b；切换同步回地址） */
  variantB?: boolean;
  /** 打开数据层时定位到哪一块、按什么设备与日期取数（企划构成里点数字过来；?block=&device=&from=&to=） */
  dataAt?: LpDataAt;
  data: Bootstrap;
  refresh: () => Promise<void>;
};

/**
 * 落地页编辑器（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §6.4、§8「编辑器宿主」、§16，静态稿 06）：
 * 顶栏 · 左栏（图层 / 组件 / 字体 / 代码）· 双帧画布（PC 1920 / 手机 375 + 预览帧；浮动工具条、右键菜单、富文本工具条、帧栏、检视面板）· 右侧 AI 面板。
 * 草稿自动保存、⌘Z 撤销（含 AI 应用的那一步）；AI 一轮进行中画布锁定（只能看、能停止）；别处改过（409）提示重新载入。
 * 这一页有没结束的 A/B 测试时（计划 2026-11-22-ptengine-native Task 20）：顶栏「原版 | 版本 B」切换（⌥B）、图层与画布标「B 改了」、右侧「测试设置」；
 * 地址带 /b 打开时先取到测试再挂编辑器（不先载入原版再换）。
 */
export function LandingPageEditorPage(props: EditorProps) {
  if (props.mode === "onsite") return <OnsiteEditor id={props.id} preview={props.tab === "preview"} data={props.data} refresh={props.refresh} />;
  return <PageEditor {...props} />;
}

function PageEditor(props: EditorProps) {
  const ab = useAbTests(props.id);
  if (props.variantB && !ab.loaded)
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <Spinner label={t("正在打开版本 B…")} />
      </div>
    );
  return <EditorBody {...props} ab={ab} />;
}

function EditorBody({
  id,
  tab = "edit",
  dataLayer = false,
  variantB = false,
  dataAt,
  data,
  refresh,
  ab,
}: EditorProps & { ab: AbTests }) {
  // A/B 测试的版本 B：地址带 /b 且这一页有没结束的测试时编辑版本 B（测试发布后版本 B 只读）
  const abTest = ab.test;
  const inB = variantB && !!abTest;
  const variant = useMemo(() => (inB && abTest ? { testId: abTest.id, editable: abTest.status === "draft" } : null), [inB, abTest?.id, abTest?.status]); // eslint-disable-line react-hooks/exhaustive-deps
  const ed = useLpEditor(id, data.workspace.role, variant);
  // 「现在在哪一版」按画布上实际载入的那一份（切换途中、载入失败时地址已经变了，画布还是上一份；评审 I1）
  const shownB = !!abTest && ed.loadedTestId === abTest.id;
  /** 画布上是版本 B、测试已经进入发布（对页面有编辑权限的人）：版本 B 为什么不能改，按测试状态说 */
  const abLock = shownB && abTest && abTest.status !== "draft" && canEditRole(data.workspace.role) && (ed.record?.permission === "edit" || ed.record?.permission === "manage") ? { status: abTest.status, failed: !!abTest.error } : null;
  const { handle, session, record, draft } = ed;
  usePageTitle(record?.name);
  // 页面引用了却没加载的字体：打开时、AI 改完一轮后按字体库 → Google 字体自动补上（编辑页签、能编辑时；fonts/useFontAutoResolve.ts）
  // 版本 B 里不自动补字体：字体是两版共用的外壳，在原版里补
  useFontAutoResolve({ handle: tab === "edit" && !variant && !shownB ? handle : null, canEdit: ed.canEdit && !ed.readOnly, busy: ed.locked || ed.aiRunning || draft.status === "conflict", rev: draft.rev });
  const root = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1440);
  useEffect(() => {
    const el = root.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [record === null]); // eslint-disable-line react-hooks/exhaustive-deps
  const roomy = width >= WIDE;
  const compact = width < COMPACT;
  const preview = tab === "preview";
  const [leftTab, setLeftTab] = useState<LeftTab>("layers");
  const [media, setMedia] = useState<{ kind: MediaKind; mode: "insert" | "replace" } | null>(null);
  const [saveComp, setSaveComp] = useState<string | null>(null);
  const [componentsKey, setComponentsKey] = useState(0);
  const [checkOpen, setCheckOpen] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [quickImage, setQuickImage] = useState<QuickImageTarget | null>(null);

  // ── A/B 测试（Task 20）：切换、「B 改了」标记、测试设置、三处入口里编辑器的两处（顶栏「⋯」、AI 建议卡） ──
  const [abOpen, setAbOpen] = useState(false);
  const [abFix, setAbFix] = useState<AbTestPrereq | null>(null);
  const view: VariantView = shownB ? "b" : "original";
  /** 对页面有编辑权限（新建 / 删除测试、改设置；ed.canEdit 在版本 B 里还要求测试是草稿） */
  const canEditPage = canEditRole(data.workspace.role) && (record?.permission === "edit" || record?.permission === "manage");
  const routeFor = useCallback(
    (v: VariantView, at: LandingPageTab = tab) => ({ name: "landingPageEdit" as const, id, ...(at === "preview" ? { tab: "preview" as const } : {}), ...(v === "b" ? { section: LP_EDITOR_VARIANT_B } : {}) }),
    [id, tab],
  );
  // 地址带 /b 但这一页没有没结束的测试（刚被删、已结束）：回到原版
  useEffect(() => {
    if (variantB && ab.loaded && !abTest) replaceRoute(routeFor("original"));
  }, [variantB, ab.loaded, abTest, routeFor]);
  /** 切换原版 ↔ 版本 B：先存掉没存的改动（冲突时这份改动本来就要丢，直接切），清掉选中，再换地址（编辑器随之整份载入） */
  // AI 在改时不能切（这一轮的改动落在哪一版由开始时定）：两项不可用并写明原因（评审 I2）
  const switchBlocked = ed.aiRunning ? t("AI 正在改，等这一轮结束再切换版本") : null;
  const switchView = useCallback(
    async (v: VariantView) => {
      // 载入失败时（画布还是上一份）可以切回去
      if (!abTest || v === view || (ed.switching && !ed.switchFailed)) return;
      if (switchBlocked) return void toast.info(switchBlocked, { id: "abtest-switch-blocked" });
      // 正在「看改动」（区块建议的预览层）：先退出对照
      ed.endPreview();
      if (draft.status !== "conflict" && !ed.switchFailed) {
        try {
          await draft.flush();
        } catch (e) {
          return void toast.error(t("你的修改还没存好，先不切换：{error}", { error: (e as Error).message }));
        }
      }
      handle?.clearSelection();
      if (handle?.inspector().open) handle.closeInspector();
      replaceRoute(routeFor(v));
    },
    [abTest, view, ed, switchBlocked, draft, handle, routeFor],
  );
  // AI 面板每条消息带的编辑器上下文（原版也显式带；shared/editor-context.ts）
  const editorContext: EditorContext = useMemo(() => ({ module: "landing_page", assetId: id, view: shownB ? "b" : "original", ...(abTest ? { abTestId: abTest.id } : {}) }), [id, shownB, abTest?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const switchRef = useRef(switchView);
  switchRef.current = switchView;
  // 版本 B 存好一笔：重新取「B 改了」
  const refreshChanges = ab.refreshChanges;
  useEffect(() => {
    if (shownB && draft.status === "saved" && !draft.loading) refreshChanges();
  }, [shownB, draft.rev, draft.status, draft.loading, refreshChanges]);
  const abChanges = abTest ? ab.changes : null;
  // 测试进入发布后（发布中 / 测试中 / 推全中）：测试中的块（B 改了 / 删了 / 挪了的）在原版里也锁定（Task 23）；没在测试中的块照常改，发布后两个版本一起变
  const abLive = !!abTest && (abTest.status === "publishing" || abTest.status === "running" || abTest.status === "promoting");
  const lockedBlocks = useMemo(() => (abLive && abChanges ? new Map(abChanges.filter((c) => c.change !== "added").map((c) => [c.id, c.name || c.id])) : null), [abLive, abChanges]);
  const setLockedBlocks = ed.setLockedBlocks;
  const baselineOf = ab.baseline;
  useEffect(() => {
    if (!lockedBlocks) return void setLockedBlocks(null);
    // 先锁上（还没取到对照组时不允许任何改动落到这些块上），取到对照组之后「改回对照组的样子」放行
    setLockedBlocks(new Map([...lockedBlocks].map(([id, name]) => [id, { name, base: null }])));
    let live = true;
    void baselineOf().then((src) => live && src && setLockedBlocks(new Map([...lockedBlocks].map(([id, name]) => [id, { name, base: blockHtml(src, id) }]))));
    return () => void (live = false);
  }, [lockedBlocks, setLockedBlocks, baselineOf]);
  // 画布与图层上的标记：版本 B 里「B 改了 / B 新增 / B 挪了位置」；原版里被 B 改过的块「B 有另一版」、B 删掉的块「B 里删掉了」；测试进行中原版里的这些块「测试中 · 停止或推全后可改」
  const canvasMarks: AbMark[] = useMemo(
    () =>
      !abChanges || tab === "preview" || ed.switching
        ? []
        : abChanges.flatMap((c): AbMark[] =>
            shownB
              ? c.change === "removed"
                ? []
                : [{ id: c.id, label: changeLabel(c, "b"), tone: c.change === "added" ? "added" : "changed" }]
              : lockedBlocks?.has(c.id)
                ? [{ id: c.id, label: t("测试中 · 停止或推全后可改"), tone: "locked" }]
                : c.change === "modified" || c.change === "removed"
                  ? [{ id: c.id, label: changeLabel(c, "original"), tone: "other" }]
                  : [],
          ).concat(
            // 测试进行中，原版里版本 B 新块挨着的块：内容照常改，删掉或挪走会让版本 B 的改动对不上（发布新版本时被拦下）
            !shownB && abLive
              ? (ab.health?.anchors ?? [])
                  .filter((a) => !lockedBlocks?.has(a.id))
                  .map((a): AbMark => ({ id: a.id, label: t("版本 B 新块挨着这块 · 别删或挪走"), short: t("挨着版本 B 新块"), title: t("版本 B 的「{names}」挨着这块放：这块的内容照常改，删掉或挪走它会让版本 B 的改动对不上，测试中的页面就发布不了", { names: a.for.join(t("、")) }), tone: "anchor" }))
              : [],
          ),
    [abChanges, shownB, tab, ed.switching, lockedBlocks, abLive, ab.health?.anchors],
  );
  // 原版里改了一块被 B 改过的块：就地说一句「版本 B 里这块不会跟着变」（每块一次）
  const warnedBlocks = useRef(new Set<string>());
  const draftValue = draft.value;
  useEffect(() => {
    if (shownB || variant || abLive || !abChanges?.length || !handle || draft.status !== "dirty") return;
    const target = handle.selection();
    const block = target ? blockIn(handle.frame(handle.focusFrame())?.document, target, new Set(handle.layerItems().map((i) => i.ptId))) : null;
    const c = block ? abChanges.find((x) => x.id === block && x.change === "modified") : undefined;
    if (!c || warnedBlocks.current.has(c.id)) return;
    warnedBlocks.current.add(c.id);
    toast(t("版本 B 里「{name}」不会跟着变", { name: c.name || c.id }), { id: `ab-other-${c.id}`, description: t("这块在版本 B 里是另一版；没被 B 改过的块两版一起变。"), duration: 8000 });
  }, [draftValue]); // eslint-disable-line react-hooks/exhaustive-deps
  // 选中的元素所在的顶层区块（覆盖层不给它画角标，免得和浮动工具条叠在一起）
  const selection = handle?.selection() ?? null;
  const selectedTop = selection && handle && canvasMarks.length ? blockIn(handle.frame(handle.focusFrame())?.document, selection, new Set(handle.layerItems().map((i) => i.ptId))) : null;
  const layerMarks: LayerAbMarks | undefined = useMemo(
    () => (abChanges ? { byId: new Map(canvasMarks.map((m) => [m.id, m.short ?? m.label])), removed: shownB ? abChanges.filter((c) => c.change === "removed").map((c) => ({ id: c.id, name: c.name })) : [] } : undefined),
    [abChanges, canvasMarks, shownB],
  );
  const toPublish = useCallback(() => {
    const goPublish = () => go({ name: "landingPageEdit", id, tab: "publish" });
    void draft.flush().then(goPublish, goPublish);
  }, [draft, id]);
  /** 新建好之后进版本 B（不弹对话框；toast 里能撤回） */
  const enterB = useCallback(async () => {
    try {
      await draft.flush();
    } catch {
      /* 冲突或没存上：这份改动本来就要重新载入 */
    }
    handle?.clearSelection();
    replaceRoute(routeFor("b"));
  }, [draft, handle, routeFor]);
  const entry = useNewAbTest({
    page: {
      id,
      url: record?.url ?? null,
      domain: record?.domain ? { id: record.domain.id, host: record.domain.host } : null,
      // 原版草稿有没发布的改动（打开后又改过、存过也算）：新建前先问一句
      unpublished: !!record?.publishedVersion && (!!record.hasUnpublishedChanges || (!shownB && draft.rev !== record.draftRev)),
      liveVersion: record?.publishedVersion ?? null,
    },
    onCreated: (v) => {
      ab.adopt(v);
      void enterB();
    },
    onUndone: () => {
      setAbOpen(false);
      replaceRoute(routeFor("original"));
      void ab.reload();
    },
    onBusy: () => void ab.reload().then((v) => v && void enterB()),
    onPublish: toPublish,
    onPickDomain: toPublish,
  });
  /** 删除草稿测试（进回收站，toast 里能撤回） */
  const deleteTest = useCallback(async () => {
    if (!abTest) return;
    const { id: testId, name } = abTest;
    if (shownB) await draft.flush().catch(() => {});
    try {
      await trashAbTest(testId);
    } catch (e) {
      return void toast.error(t("没能删除 A/B 测试：{error}", { error: (e as Error).message }));
    }
    setAbOpen(false);
    replaceRoute(routeFor("original"));
    await ab.reload();
    toast.success(t("已删除 A/B 测试「{name}」", { name }), {
      description: t("在回收站里，可以恢复。"),
      action: { label: t("undo::撤回"), onClick: () => void restoreAbTest(testId).then(() => ab.reload(), (e: Error) => toast.error(e.message)) },
    });
  }, [abTest, shownB, draft, routeFor, ab]);
  // 对齐到新的线上版本（草稿阶段原版发布了新版本）：对齐 / 撤回之后重取测试与「B 改了」，画布在版本 B 上时重载版本 B
  const align = useAlign({
    testId: abTest?.id ?? null,
    onDone: () => {
      void ab.reload();
      if (shownB) void ed.reload().catch(() => {});
    },
  });
  const abHost: AbTestHost = useMemo(
    () => ({
      pageId: id,
      active: abTest ? { id: abTest.id, origin: abTest.origin } : null,
      busy: entry.busy,
      inB: shownB,
      blocked: !canEditPage ? t("你只能查看这个落地页") : ed.aiRunning ? t("AI 正在改，等这一轮结束") : null,
      makeFromSuggestion: (sessionId, stepId, key) => void entry.start({ sessionId, stepId, key }),
      openB: () => void switchRef.current("b"),
    }),
    [id, abTest, entry.busy, entry.start, canEditPage, ed.aiRunning, shownB], // eslint-disable-line react-hooks/exhaustive-deps
  );

  // 区块数据层（Task 15）：默认关；开关写进地址（发布页「在编辑器里看区块数据」直接带着打开）
  const dataOn = dataLayer && tab !== "preview";
  // 专注布局：数据层开着时 AI 面板不停靠（收成顶栏「AI」开关，照常能开），左栏也收起，画布让给焦点那一帧与数据条；关掉后原样恢复
  const wide = roomy && !dataOn;
  // 数据层开着、宽屏、点开了 AI：AI 面板停成一列、画布让位（不盖住数据条）；窄屏仍是抽屉
  const dataDock = roomy && dataOn && aiOpen;
  const setDataOn = useCallback((on: boolean) => replaceRoute({ name: "landingPageEdit", id, ...(on ? { section: LP_EDITOR_DATA_LAYER } : {}) }), [id]);
  const dataToggleRef = useRef<HTMLButtonElement>(null);
  const closeData = useCallback(() => {
    setDataOn(false);
    handle?.highlight(null);
    // 焦点回到顶栏的开关（关掉时焦点所在的数据条已经不在了）
    requestAnimationFrame(() => dataToggleRef.current?.focus());
  }, [setDataOn, handle]);
  // 数据层那一条有多高（检视面板停在画布容器外侧、从容器顶往上补齐这一段，仍占满整列高度；--lp-strip-h）
  const [stripH, setStripH] = useState(0);
  const stripRo = useRef<ResizeObserver | null>(null);
  const setStripHost = useCallback((el: HTMLDivElement | null) => {
    stripRo.current?.disconnect();
    stripRo.current = null;
    if (!el) return;
    setStripH(el.offsetTop);
    if (typeof ResizeObserver === "undefined") return;
    // 下一帧再写（在 ResizeObserver 回调里同步改布局会触发「loop completed with undelivered notifications」）
    stripRo.current = new ResizeObserver(() => requestAnimationFrame(() => setStripH(el.offsetTop)));
    stripRo.current.observe(el);
  }, []);
  const dl = useDataLayer({ pageId: id, on: dataOn && !!session, session, onClose: closeData, flush: draft.flush, record, canEdit: ed.canEdit, onRecord: ed.setRecord });
  // 带着定位过来（企划构成里点某一段的数字，Task 17）：先切到那种设备的帧、按同一段日期取数（数字与构成旁的一致），区块数字出来后滚到那一块并选中；
  // 只做一次，做完把定位参数从地址里去掉（之后的切换照常写地址）
  const atDone = useRef(false);
  const atTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => {
    if (!dataAt || atDone.current || !dl.on || !handle) return;
    const want = dataAt.device === "phone" ? "mobile" : "pc";
    if (handle.focusFrame() !== want) return void handle.setFocusFrame(want);
    if (dataAt.from && dataAt.to && (dl.range.kind !== "custom" || dl.range.from !== dataAt.from || dl.range.to !== dataAt.to)) return void dl.setRange({ kind: "custom", from: dataAt.from, to: dataAt.to });
    if (dl.mode === "loading") return;
    atDone.current = true;
    replaceRoute({ name: "landingPageEdit", id, section: LP_EDITOR_DATA_LAYER });
    const block = dataAt.block;
    if (!block || dl.mode !== "blocks" || !dl.result?.blocks.some((b) => b.id === block)) return;
    // 等数据层把焦点帧摆好（两帧之后），再选中（检视面板停靠、画布变窄时数据层按中线重排），最后把那一块带进视野。
    // 去掉地址里的定位参数会让 dataAt 变空、这个效果重跑：计时器不随它取消，只在离开编辑器时清掉
    atTimers.current.push(
      setTimeout(() => {
        handle.select(block);
        atTimers.current.push(setTimeout(() => handle.reveal(block), 350));
      }, 250),
    );
  }, [dataAt, dl.on, dl.mode, dl.range, dl.result, dl.focus, handle, id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => atTimers.current.forEach(clearTimeout), []);
  const frameDocs = [handle?.frame("pc")?.document ?? null, handle?.frame("mobile")?.document ?? null];
  // 区块数据建议（Task 16）：对话里的建议卡经这个上下文「看改动」「采用」；看改动时 AI 抽屉（数据层开着时不停靠）先收起让出画布，退出后放回
  const aiBeforePreview = useRef<boolean | null>(null);
  const suggestionHost = useSuggestionHostValue(ed, (on) => {
    // AI 是盖在画布上的抽屉（窄屏）：看改动时先收起让出画布，退出后放回；停成一列时不动（画布已经让位）
    if (on) {
      aiBeforePreview.current = aiOpen;
      if (!roomy) setAiOpen(false);
    } else if (aiBeforePreview.current !== null) {
      if (!roomy && aiBeforePreview.current) setAiOpen(true);
      aiBeforePreview.current = null;
    }
  });
  // D 开关数据层（画布外与画布帧里都认；输入框、富文本、对话框里不认）；画布外的 Esc 关掉它（画布里的 Esc 仍是编辑器自己的「退一层」）。
  // 版本 B 里没有数据层（区块数据是原版线上版本的）
  const abTestRef = useRef(!!abTest);
  abTestRef.current = !!abTest;
  const viewRef = useRef(view);
  viewRef.current = view;
  const dataAllowed = useRef(!variant && !shownB);
  dataAllowed.current = !variant && !shownB;
  useEffect(() => {
    if (!handle || preview) return;
    const typing = (el: EventTarget | null) => el instanceof Element && !!el.closest("input, textarea, select, [contenteditable='true'], [contenteditable=''], [data-composer-root], [role='dialog'], [role='menu']");
    const onKey = (e: KeyboardEvent) => {
      // ⌥B 切换原版 / 版本 B（有没结束的 A/B 测试时；按物理键认，⌥ 在 Mac 上会把 B 变成别的字符）
      if (e.altKey && !e.metaKey && !e.ctrlKey && !e.isComposing && e.code === "KeyB" && !e.repeat && abTestRef.current && !typing(e.target) && !handle.rteActive()) {
        e.preventDefault();
        void switchRef.current(viewRef.current === "b" ? "original" : "b");
        return;
      }
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
      if (!dataAllowed.current) return;
      if ((e.key === "d" || e.key === "D") && !e.repeat && !typing(e.target) && !handle.rteActive()) {
        e.preventDefault();
        if (dataOn) closeData();
        else setDataOn(true);
      } else if (e.key === "Escape" && dataOn && e.currentTarget === document && (e.target === document.body || (e.target instanceof Element && !!e.target.closest("[data-lp-topbar]")))) {
        e.preventDefault();
        closeData();
      }
    };
    document.addEventListener("keydown", onKey);
    const docs = frameDocs.filter((d): d is Document => !!d);
    for (const d of docs) d.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      for (const d of docs) d.removeEventListener("keydown", onKey);
    };
    // 帧的文档换了（帧重新载入）就重新挂
  }, [handle, preview, dataOn, closeData, setDataOn, frameDocs[0], frameDocs[1]]); // eslint-disable-line react-hooks/exhaustive-deps

  // Kumi 表单组件的画布预览：只回答画布里 kumi-form 壳的子帧
  const handleRef = useRef(handle);
  handleRef.current = handle;
  useEffect(() => installKumiFormPreview(() => handleRef.current), []);

  // 预览帧：打开时按设置摆出来；增删后存回设置
  const savedFrames = useRef<number[] | null>(null);
  useEffect(() => {
    if (!handle || !record) return;
    savedFrames.current = record.settings.previewFrames ?? [];
    restorePreviewFrames(handle, savedFrames.current);
  }, [handle]); // eslint-disable-line react-hooks/exhaustive-deps
  const framesNow = previewWidths(handle);
  const framesKey = framesNow.join(",");
  useEffect(() => {
    if (!handle || savedFrames.current === null || !ed.canEdit) return;
    if (framesKey === savedFrames.current.join(",")) return;
    const next = framesKey ? framesKey.split(",").map(Number) : [];
    savedFrames.current = next;
    void updateLandingSettings(id, { previewFrames: next }).catch(() => {});
  }, [framesKey, handle, id, ed.canEdit]);

  // ⌘Z / ⇧⌘Z 在画布外（左栏、顶栏）也撤销编辑器自己的历史；输入框、AI 面板、对话框里照常是它们自己的
  useEffect(() => {
    if (!handle || preview) return;
    const onKey = (e: KeyboardEvent) => {
      // 编辑器包自己处理了（焦点在画布容器里时它也听这个文档）：不再撤一次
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

  // 粘贴图片：上传进媒体库，选中的是图片就替换，否则插一张新的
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
  // 数据层的能力芯片与「让 AI 改这块」：带上数据层现在的设备与范围（AI 用同样的范围取数），发出去并打开 AI 抽屉
  const dataScope = scopeText(dl.device, dl.viewingOld ? { kind: "since_version" } : dl.range);
  const askFromData = useCallback(
    (text: string) => {
      handle?.closeInspector();
      // 用按数据改页的技能发：技能说明随消息带上、区块数据工具首轮就有（不用模型先找技能）
      askAi(text, true, LP_ANALYSIS_NAME);
      setAiOpen(true);
    },
    [handle, askAi],
  );
  const fixBlock = useCallback(
    (blockId: string) => {
      const v = dl.bars.find((b) => b.id === blockId);
      if (v) askFromData(fixBlockText({ n: v.index, name: v.name }, dataScope));
    },
    [dl.bars, dataScope, askFromData],
  );
  const notable = dl.mode === "blocks" ? dl.bars.find((b) => b.notable) : undefined;
  const dataChips: PanelChip[] | undefined =
    dataOn && ed.canEdit && dl.mode === "not_ready"
      ? // 还没有区块数据：先按页面内容给建议（AI 同时说明怎么接上数据，按钮就是数据层空状态框里那个）
        [{ id: "content-suggest", label: t("先按页面内容给建议"), icon: Sparkles, onPick: () => askFromData(t("先按页面内容给建议（这一页还没有区块数据）")) }]
      : dataOn && ed.canEdit
      ? [
          { id: "block-suggest", label: t("根据区块数据给建议"), icon: Sparkles, title: dataScope, onPick: () => askFromData(suggestAllText(dataScope)) },
          ...(notable
            ? [
                {
                  id: "block-why",
                  label: notable.notable === "exitRate" ? t("为什么第 {n} 块流失多", { n: notable.index }) : t("为什么第 {n} 块停留短", { n: notable.index }),
                  icon: MessageCircleQuestion,
                  onPick: () =>
                    askFromData(
                      notable.notable === "exitRate"
                        ? t("为什么第 {n} 块「{name}」流失这么多？看数据给建议（{scope}）", { n: notable.index, name: notable.name, scope: dataScope })
                        : t("为什么第 {n} 块「{name}」停留这么短？看数据给建议（{scope}）", { n: notable.index, name: notable.name, scope: dataScope }),
                    ),
                },
              ]
            : []),
        ]
      : undefined;
  // 从企划做成的页面：开场指令预填进 AI 输入框（窄屏同时打开抽屉）、「刚做成 / 刚更新」的提示
  usePlanArrival(id, ed, (text, send) => (askAi(text, send), setAiOpen(true)), ed.canEdit && tab !== "preview", () => setCheckOpen(true));
  const host: HostActions = useMemo(
    () => ({
      aiCopy: (info: ElementInfo) => {
        if (!handle) return;
        const text = elementText(handle.getHtml(), info.ptId);
        const name = handle.generalSettings(info.ptId)?.name || kindLabel(info.kind);
        // 检视面板可能正盖在 AI 面板上：先收起，让输入框和停止按钮露出来
        handle.closeInspector();
        askAi(t("给「{name}」这段文字三个更好的版本，让我挑一个再改上：「{text}」", { name, text }));
        setAiOpen(true);
      },
      replaceImage: () => setMedia({ kind: "image", mode: "replace" }),
      aiImage: (info: ElementInfo, size?: { width: number; height: number }) => {
        if (!handle) return;
        const s = (size && size.width > 0 && size.height > 0 ? size : null) ?? measureElement(handle, info.ptId) ?? { width: 1, height: 1 };
        setQuickImage({ ptId: info.ptId, width: s.width, height: s.height });
      },
      saveComponent: (ptId: string) => setSaveComp(ptId),
    }),
    [handle, askAi],
  );

  const onMediaPick = useCallback(
    (url: string) => {
      if (!handle || !media) return;
      if (media.mode === "replace") replaceMedia(handle, url);
      else insertMedia(handle, media.kind, url);
    },
    [handle, media],
  );

  // 窄时检视面板打开就收起右边的抽屉（AI / 页面检查 / 测试设置）
  const inspectorNow = !!handle?.inspector().open;
  useEffect(() => {
    if (inspectorNow && !wide) {
      setAiOpen(false);
      setCheckOpen(false);
      setAbOpen(false);
    }
  }, [inspectorNow, wide]);
  // 测试没了（删掉、撤回）：设置抽屉跟着关
  useEffect(() => {
    if (!abTest) setAbOpen(false);
  }, [abTest]);
  // 「✦ 让 AI 写」测试名与假设（Task 23）：在 AI 面板里发出（带 landing-page-analysis 技能，AI 读改动清单后用 abtest_update 写回）；这一轮结束后重取测试，提示回到测试设置看
  const hypoAsked = useRef(false);
  const askHypothesis = useCallback(() => {
    hypoAsked.current = true;
    setAbOpen(false);
    askAi(t("按版本 B 的改动给这个 A/B 测试写测试名和假设"), true, LP_ANALYSIS_NAME);
    setAiOpen(true);
  }, [askAi]);
  const aiWasRunning = useRef(false);
  useEffect(() => {
    const was = aiWasRunning.current;
    aiWasRunning.current = ed.aiRunning;
    if (!was || ed.aiRunning || !hypoAsked.current) return;
    hypoAsked.current = false;
    void ab.reload().then((v) => {
      if (v?.settings.hypothesis) toast.success(t("测试名和假设写好了"), { action: { label: t("看测试设置"), onClick: () => setAbOpen(true) } });
    });
  }, [ed.aiRunning]); // eslint-disable-line react-hooks/exhaustive-deps

  if (ed.loadError)
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center px-6">
        <EmptyState
          icon={LayoutPanelTop}
          title={ed.loadError.status === 404 || ed.loadError.status === 403 ? t("找不到这个落地页") : t("落地页没打开")}
          description={ed.loadError.status === 404 || ed.loadError.status === 403 ? t("它可能已被删除，或者没有分享给你。") : ed.loadError.message}
          action={<Button onClick={() => go({ name: "landingPages" })}>{t("返回落地页列表")}</Button>}
        />
      </div>
    );
  if (!record)
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <Spinner label={t("正在加载…")} />
      </div>
    );

  const history = handle?.history();
  const insp = handle?.inspector();
  const inspectorOpen = !!insp?.open && !insp.hidden && !preview;
  // 检视面板放哪：很宽时画布右边让出一列；AI 面板停靠在右边（但不够四栏）时盖在 AI 面板上；AI 是抽屉时也在画布右边让出一列
  // 右边一列里盖在 AI 面板上的：页面检查或测试设置（互斥）
  const sideOpen = checkOpen || (abOpen && !!abTest);
  const aiDocked = (wide || dataDock) && showAiColumn(ed.canEdit, preview, sideOpen);
  const reserve = inspectorOpen && (width >= FOUR_COLUMNS || !aiDocked || sideOpen);
  // 窄时右边的 AI / 页面检查是盖在画布上的抽屉：和检视面板互斥（开一个关另一个），免得叠在一起
  const closeInspector = () => handle?.inspector().open && handle.closeInspector();
  // 能编辑时栏多留一列给每行的「让 AI 改这块」（数字列宽不变）
  const lane = !preview && laneShown(dl) ? LANE_W + (ed.canEdit ? LANE_AI_W : 0) : 0;
  const showAi = ed.canEdit && !preview;
  const aiPanel = showAi ? (
    <AiPanel
      assetId={id}
      assetName={record.name}
      module="landing_page"
      data={data}
      refresh={refresh}
      onBeforeSend={ed.beforeSend}
      onEdited={ed.onEdited}
      onRunStateChange={ed.setAiRunning}
      onSendFailed={ed.sendFailed}
      onDetached={ed.panelDetached}
      request={ed.aiRequest}
      chips={dataChips}
      notice={suggestionHost.preview ? t("正在看改动：发消息前会先退出对照") : null}
      editedAssetId={shownB ? abTest?.id : undefined}
      editorContext={editorContext}
      contextChip={shownB ? { label: t("版本 B"), title: t("你在看版本 B：AI 的改动只写进版本 B，原版不动"), icon: SquareSplitHorizontal } : null}
      copy={shownB ? { title: t("让 AI 改版本 B"), description: t("说一句就改版本 B：换文案、换块、调样式……原版不动，改动当场出现在画布上，⌘Z 能撤回。"), placeholder: t("改版本 B 的哪里，或者问它…") } : null}
      extra={
        <>
          {wide && <PlanStrip ed={ed} />}
          {/* 设计规范改的是主题（两版共用的外壳）：版本 B 里不放 */}
          {!shownB && !variant && <DesignSpecStrip pageId={id} ed={ed} />}
        </>
      }
    />
  ) : null;
  const abPanel =
    abOpen && abTest && !preview ? (
      <AbTestSettingsDrawer
        test={abTest}
        changes={abChanges}
        prereq={ab.prereq}
        record={record}
        onRecord={ed.setRecord}
        source={draft.value ?? ""}
        canEdit={canEditPage}
        onPatch={ab.patch}
        onClose={() => setAbOpen(false)}
        onEditB={() => {
          if (!wide) setAbOpen(false);
          void switchView("b");
        }}
        onFixPrereq={() => ab.prereq && setAbFix(ab.prereq)}
        onPublishOriginal={toPublish}
        onDelete={() => void deleteTest()}
        health={ab.health}
        onAlign={align.run}
        aligning={align.busy}
        onAskAi={ed.canEdit ? askHypothesis : undefined}
        onAdopt={ab.adopt}
      />
    ) : null;
  // 测试设置在窄屏也停成一列（画布让位，不盖住画布与浮动工具条）；窄屏打开检视面板时它照常收起
  const abDock = !!abPanel && !wide;
  const rightPanel =
    abPanel ??
    (checkOpen && handle && !preview ? (
      <PageCheck handle={handle} check={ed.check} source={draft.value ?? ""} onClose={() => setCheckOpen(false)} locked={ed.locked} openInspector={wide} onAskAi={(text) => (handle.closeInspector(), askAi(text, true), setCheckOpen(false), setAiOpen(true))} onDismissImport={() => dismissImportRisks(id).then(() => ed.refreshCheck(), (e: Error) => void toast.error(e.message))} />
    ) : null);

  return (
    <SuggestionHostContext.Provider value={suggestionHost}>
    <AbTestHostContext.Provider value={abHost}>
    {/* overflow-clip：编辑器外层永不滚动——里面越界的东西就地裁掉、撑不出外层（#kumi-main）的滚动范围；clip 不是滚动容器，scrollIntoView / focus 也滚不动它（hidden 会被程序滚动） */}
    <div ref={root} data-lp-editor={id} className="relative flex min-h-0 flex-1 flex-col overflow-clip">
      <TopBar
        name={record.name}
        handle={handle}
        status={draft.status}
        saveError={draft.error}
        showSave={ed.canEdit}
        blocking={ed.check?.blocking.length ?? 0}
        canUndo={!!history?.canUndo}
        canRedo={!!history?.canRedo}
        editable={!!handle && !ed.locked}
        preview={preview}
        compact={compact}
        previewFrames={framesNow}
        onMedia={(kind) => setMedia({ kind, mode: "insert" })}
        onBack={() => go({ name: "landingPages" })}
        onCheck={() => {
          if (!checkOpen && !wide) closeInspector();
          setAbOpen(false);
          setCheckOpen((v) => !v);
        }}
        onPreview={() => (preview ? replaceRoute(routeFor(view, "edit")) : (void draft.flush().catch(() => {}), go(routeFor(view, "preview"))))}
        onVersions={() => setVersionsOpen(true)}
        onPublish={() => void draft.flush().then(() => go({ name: "landingPageEdit", id, tab: "publish" }), () => go({ name: "landingPageEdit", id, tab: "publish" }))}
        onData={() => (void draft.flush().catch(() => {}), go({ name: "landingPageEdit", id, tab: "data" }))}
        canPublish={ed.canEdit}
        dataToggle={{ on: dataOn, onToggle: () => (dataOn ? closeData() : setDataOn(true)), ref: dataToggleRef }}
        aiToggle={
          showAi && !wide
            ? {
                open: aiOpen && !sideOpen,
                onToggle: () => {
                  if (!aiOpen || sideOpen) closeInspector();
                  setCheckOpen(false);
                  setAbOpen(false);
                  setAiOpen((v) => !v || sideOpen);
                },
              }
            : undefined
        }
        variantSwitch={abTest ? <VariantSwitch view={view} changes={abChanges ? abChanges.length : null} onChange={(v) => void switchView(v)} blocked={switchBlocked} /> : undefined}
        variant={
          shownB
            ? {
                settingsOpen: abOpen,
                onSettings: () => {
                  if (!abOpen && !wide) closeInspector();
                  setCheckOpen(false);
                  setAbOpen((v) => !v);
                },
              }
            : undefined
        }
        more={
          abTest ? (
            <>
              <DropdownMenuItem
                onSelect={() => {
                  if (!wide) closeInspector();
                  setCheckOpen(false);
                  setAbOpen(true);
                }}
                data-lp-more-abtest-settings
              >
                <Settings2 />
                {t("A/B 测试设置")}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void switchView(view === "b" ? "original" : "b")} data-lp-more-abtest-switch>
                <SquareSplitHorizontal />
                <span className="flex-1">{view === "b" ? t("回到原版") : t("改版本 B")}</span>
                <span className="text-micro text-ink-3">⌥B</span>
              </DropdownMenuItem>
            </>
          ) : canEditPage ? (
            <DropdownMenuItem disabled={entry.busy} onSelect={() => void entry.start()} data-lp-more-abtest-new>
              <SquareSplitHorizontal />
              <span className="flex min-w-0 flex-1 flex-col">
                <span>{t("新建 A/B 测试")}</span>
                <span className="text-micro text-ink-3">{t("复制线上版本当作版本 B，原版不动")}</span>
              </span>
            </DropdownMenuItem>
          ) : undefined
        }
      />
      <EditorBanner ed={ed} hasTest={!!abTest} onOriginal={() => void switchView("original")} abLock={abLock} />
      {/* 测试进入发布后版本 B 不能改：顶上那一行按状态说明，不再写「正在编辑版本 B」 */}
      {shownB && !preview && !abLock && <VariantBar onOriginal={() => void switchView("original")} />}
      {abTest && !preview && (shownB || ab.health?.baseOutdated) && (
        <VariantHealthBar
          health={ab.health}
          baseVersion={abTest.baseVersion}
          canAlign={canEditPage && abTest.status === "draft"}
          aligning={align.busy}
          onAlign={align.run}
          onOpenSettings={() => {
            if (!wide) closeInspector();
            setCheckOpen(false);
            setAbOpen(true);
          }}
        />
      )}
      {/* 来自企划：AI 面板停靠时在面板顶上，抽屉 / 只读时放在这里，始终看得到、能回企划 */}
      {!(wide && showAi) && !preview && <PlanStrip ed={ed} />}
      <div className="relative flex min-h-0 flex-1">
        {session && !preview && !dataOn && (
          <LeftPanel
            pageId={id}
            session={session}
            tab={leftTab}
            onTab={setLeftTab}
            locked={ed.locked}
            busy={ed.aiRunning}
            componentsKey={componentsKey}
            onSaveSelection={setSaveComp}
            onApplySource={ed.applySource}
            domainId={record?.domain?.id ?? null}
            className={compact ? "w-[232px]" : "w-[256px]"}
            variant={shownB ? { onOriginal: () => void switchView("original") } : undefined}
            abMarks={layerMarks}
          />
        )}
        <div className={cn("relative min-h-0 min-w-0 flex-1 bg-canvas", preview && "hidden")} data-lp-canvas>
          {/* 检视面板停靠在画布容器右缘外侧（src/styles/base.css）：够宽时画布让出一列给它；AI 面板停靠在右边时它盖在 AI 面板上。
              区块数据层打开时：画布上方一条（时间范围、状态提示），画布右边让出一栏数据条（检视面板停在数据条外侧，--lp-lane-w） */}
          <div className="absolute inset-y-0 left-0 flex flex-col" style={{ right: reserve ? INSPECTOR_W : 0 }}>
            {dl.on && <DataStrip dl={dl} compact={compact} />}
            <div className="relative min-h-0 flex-1" ref={setStripHost}>
              {/* 数据条在 DOM 里排在画布前面：Tab 从上面那一条直接到各块的数据条，再进画布（画布帧里的 Tab 归编辑器自己） */}
              {lane > 0 && <DataLane dl={dl} onAskAi={ed.canEdit ? fixBlock : undefined} dimmed={!!suggestionHost.preview} />}
              <div className="absolute inset-y-0 left-0" style={{ right: lane }}>
                <div
                  ref={ed.setContainer}
                  className="h-full w-full"
                  style={{ "--lp-inspector-w": `${reserve ? INSPECTOR_W : AI_W}px`, "--lp-lane-w": `${lane}px`, "--lp-strip-h": `${stripH}px` } as React.CSSProperties}
                  data-lp-canvas-mount
                  // 专注布局：有区块数字时只看焦点那一帧（另一端与预览帧在 src/styles/base.css 里隐藏）
                  data-lp-focus-only={dl.on && dl.mode === "blocks" ? dl.focus : undefined}
                />
                {/* 「B 改了」标记：画布外面的一层覆盖层（不进帧、不接指针），跟着相机走 */}
                {handle && canvasMarks.length > 0 && <CanvasMarks handle={handle} marks={canvasMarks} selected={selectedTop} tick={ed.tick} />}
                {/* 看改动的对照条：浮在画布上方正中（不盖数据条与检视面板） */}
                <SuggestionPreviewBar />
                {/* 快捷出图卡片：浮在画布右上角（不盖检视面板与数据条，它们在画布容器外侧） */}
                {quickImage && session && !preview && (
                  <QuickImageGen
                    key={quickImage.ptId}
                    session={session}
                    target={quickImage}
                    pageId={id}
                    designSpecId={record.settings.designSpecId ?? null}
                    locked={ed.locked}
                    onClose={() => setQuickImage(null)}
                    onPickFromLibrary={() => (setQuickImage(null), setMedia({ kind: "image", mode: "replace" }))}
                  />
                )}
              </div>
            </div>
          </div>
          {!session && !ed.rejection && (
            <div className="absolute inset-0 flex items-center justify-center">
              <Spinner label={t("正在打开画布…")} />
            </div>
          )}
          {ed.rejection && (
            <div className="absolute inset-0 flex items-center justify-center px-6">
              <EmptyState icon={LayoutPanelTop} title={t("这个页面打不开")} description={t("内容不是编辑器能改的格式：{reason}", { reason: ed.rejection.message })} />
            </div>
          )}
        </div>
        {preview && handle && <PreviewPane handle={handle} pageId={id} />}
        {(aiPanel || rightPanel) &&
          (wide || dataDock || abDock ? (
            <div className={cn("flex min-h-0 shrink-0 border-l border-divider", preview && "hidden")} style={{ width: AI_W }}>
              {rightPanel}
              {aiPanel && <div className={cn("flex min-h-0 w-full", rightPanel && "hidden")}>{aiPanel}</div>}
            </div>
          ) : (
            <div className={cn("absolute inset-y-0 right-0 z-40 flex w-[min(360px,100%)] border-l border-divider bg-surface shadow-pop", !aiOpen && !rightPanel && "hidden", preview && "hidden")} data-lp-ai-drawer>
              {rightPanel}
              {aiPanel && <div className={cn("flex min-h-0 w-full", rightPanel && "hidden")}>{aiPanel}</div>}
            </div>
          ))}
      </div>
      {session && <CanvasSlots session={session} host={host} locked={ed.locked} busy={ed.aiRunning} readOnly={ed.readOnly} toolbarExtra={
            abChanges && handle && shownB ? (
              <AbToolbarActions handle={handle} view={view} changes={abChanges} editable={ed.canEdit && !ed.locked} baseline={ab.baseline} originalDraft={record.draft ?? null} />
            ) : selectedTop && lockedBlocks?.has(selectedTop) ? (
              // 测试进行中，选中的是测试中的块：工具条上就地写「测试中 · 锁定」（改它会当场撤回）
              <>
                <span aria-hidden className="mx-0.5 h-4 w-px bg-divider" />
                <span className="flex h-7 items-center gap-1 px-1.5 text-caption font-medium text-warn-fg" title={t("这块正在 A/B 测试中，两个版本都锁定：停止或推全之后再改")} data-abtest-tool="locked">
                  <Lock aria-hidden className="size-3.5" />
                  {t("测试中 · 锁定")}
                </span>
              </>
            ) : null
          }
          inspectorTop={
            <>
              {dl.on && <BlockDataCard dl={dl} onAskAi={ed.canEdit ? fixBlock : undefined} />}
              {abChanges && handle && <AbBlockCard handle={handle} view={view} changes={abChanges} editable={shownB && ed.canEdit && !ed.locked} baseline={ab.baseline} originalDraft={record.draft ?? null} live={abLive} originalEditable={!shownB && ed.canEdit && !ed.locked} />}
            </>
          }
        />
      }
      {handle && <SaveComponentDialog handle={handle} ptId={saveComp} onClose={() => setSaveComp(null)} onSaved={() => (setComponentsKey((k) => k + 1), setLeftTab("components"))} />}
      <MediaDialog pageId={id} kind={media?.kind ?? null} mode={media?.mode ?? "insert"} onClose={() => setMedia(null)} onPick={onMediaPick} designSpecId={record.settings.designSpecId ?? null} />
      <VersionsDrawer pageId={id} open={versionsOpen} onClose={() => setVersionsOpen(false)} canEdit={ed.canEdit} flush={draft.flush} onRestored={ed.reload} />
      {entry.dialog}
      {align.dialog}
      <PrereqDialog
        prereq={abFix}
        page={{ id, url: record.url, domain: record.domain ? { id: record.domain.id, host: record.domain.host } : null }}
        onClose={() => setAbFix(null)}
        onResolved={(p) => (ab.setPrereq(p), setAbFix(p.ok ? null : p))}
        onPublish={toPublish}
        onPickDomain={toPublish}
      />
    </div>
    </AbTestHostContext.Provider>
    </SuggestionHostContext.Provider>
  );
}
