import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { CalendarRange, Check, ChevronDown, ExternalLink, RefreshCw, X } from "lucide-react";
import type { LpEditorHandle } from "@ptengine/lp-editor";
import type { BlockMetricsResult } from "../../../../../shared/landing-pages/block-metrics.ts";
import { BLOCK_RANGE_MAX_DAYS } from "../../../../../shared/landing-pages/block-metrics.ts";
import { go } from "@/app/useRoute";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { recheckPtengine } from "@/features/domains/api";
import { recheckLandingAnalysis, retryLandingBlocks, takeoverLandingBlocks } from "../../api";
import { analysisCopy, goalLabel, type AnalysisButton } from "../../publish/ptengineModel";
import { listDomains } from "@/features/domains/api";
import type { EditorSession } from "../editorHost";
import {
  barViews,
  changedBlocks,
  deviceOfFrame,
  fmtDay,
  fmtPct,
  fmtSec,
  layerMode,
  layerNotices,
  metricDefinition,
  SHADE_STEPS,
  shadeColor,
  type BarView,
  type DataRange,
  type LayerMode,
  type LayerNotice,
} from "./model";
import { useAnalysisProfile, useBlockData, useLiveSource } from "./useBlockData";
import { usePageGoal } from "../../usePageGoal";
import type { LandingPageRecord } from "../../../../../shared/landing-pages/api.ts";

/** 数据条那一栏的宽度（画布让出这一列，数据条不盖帧） */
export const LANE_W = 200;
/** 能编辑时每行右边「让 AI 改这块」占的宽度：栏加宽这么多，数字列宽不变（Task 16） */
export const LANE_AI_W = 24;
const sel = (id: string) => `[data-pt-id="${id.replace(/["\\]/g, "\\$&")}"]`;

/** 画布上的一块（id = data-pt-id） */
export type CanvasBlock = { id: string; name: string };

/** 按文档顺序列出焦点帧里的块 */
function listBlocks(handle: LpEditorHandle, focus: "pc" | "mobile", known: { id: string; name: string }[]): CanvasBlock[] {
  const doc = handle.frame(focus)?.document;
  if (!doc?.body) return [];
  const els: { id: string; name: string; el: Element }[] = [];
  for (const b of known) {
    const el = doc.querySelector(sel(b.id));
    if (el) els.push({ id: b.id, name: b.name, el });
  }
  const knownIds = new Set(known.map((b) => b.id));
  for (const item of handle.layerItems()) {
    const el = doc.querySelector(sel(item.ptId));
    if (!el || knownIds.has(item.ptId) || els.some((x) => x.el === el || x.el.contains(el) || el.contains(x.el))) continue;
    els.push({ id: item.ptId, name: item.name || item.label, el });
  }
  els.sort((a, b) => (a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
  return els.map(({ id, name }) => ({ id, name }));
}

/** 上一版是哪一版、哪几天在线（取线上这一版的结果时记下，切到看上一版时菜单还要用） */
type PrevInfo = { version: number; from: string; to: string };

/**
 * 编辑器「区块数据」层的状态（计划 2026-11-22-ptengine-native Task 15；设计 §3.2）：设备跟着焦点帧、时间范围 / 看上一版 / 转化目标、
 * 取数结果与层的状态、画布上每块的位置（跟着相机与内容变化重新量）、画布上改过哪几块、未就绪时的动作。
 * 编辑器页面调用一次，把返回值交给 DataStrip（画布上方一条）、DataLane（画布右边一栏数据条）与 BlockDataCard（检视面板顶上）。
 */
export function useDataLayer(o: {
  pageId: string;
  on: boolean;
  session: EditorSession | null;
  onClose: () => void;
  flush: () => Promise<unknown>;
  /** 页面记录（转化目标存在页面设置 settings.analysisGoal，与发布页同一个） */
  record: LandingPageRecord | null;
  canEdit: boolean;
  onRecord: (r: LandingPageRecord) => void;
}) {
  const { pageId, on, session } = o;
  const handle = session?.handle ?? null;
  const focus = handle?.focusFrame() ?? "pc";
  const device = deviceOfFrame(focus);
  const [range, setRangeState] = useState<DataRange>({ kind: "since_version" });
  const [version, setVersion] = useState<number | null>(null);
  // 转化目标：页面设置里的那个（发布页与编辑器共用 usePageGoal）；先知道档案、再等目标列表，免得先按没有目标取一次再重取
  const ap = useAnalysisProfile(pageId, on);
  const pg = usePageGoal(o.record ?? { id: pageId, settings: { analysisGoal: null } as LandingPageRecord["settings"] }, ap.profile, { canEdit: o.canEdit, onRecord: o.onRecord });
  const goalReady = ap.ready && (!ap.profile || pg.goals !== null);
  const goal = goalReady && Array.isArray(pg.goals) ? pg.goal : null;
  const g = { ...pg, ready: goalReady, profile: ap.profile };
  const query = useMemo(() => ({ device, range: version === null ? range : ({ kind: "since_version" } as DataRange), version, goal }), [device, range, version, goal]);
  const data = useBlockData(pageId, on && goalReady, query);
  const result = data.result;
  // 关掉再打开：回到默认的「这一版上线以来」
  useEffect(() => {
    if (!on) {
      setRangeState({ kind: "since_version" });
      setVersion(null);
    }
  }, [on]);
  const [prev, setPrev] = useState<PrevInfo | null>(null);
  useEffect(() => {
    if (result && version === null) setPrev(result.previous ? { version: result.previous.version, from: result.previous.from, to: result.previous.to } : null);
  }, [result, version]);
  const viewingOld = version !== null;

  // 画布上改过哪几块：草稿与线上那一版按块比（改完停 400ms 再比，打字时不反复解析）
  const liveVersion = on && !viewingOld && result?.level !== "none" ? (result?.state.version ?? null) : null;
  const liveDoc = useLiveSource(pageId, liveVersion);
  const histVersion = handle?.history().version ?? 0;
  const [diff, setDiff] = useState<{ changed: Set<string>; removed: number }>({ changed: new Set(), removed: 0 });
  const blockIds = useMemo(() => (result?.blocks ?? []).map((b) => b.id), [result]);
  useEffect(() => {
    if (!handle || !liveDoc || !blockIds.length) return setDiff({ changed: new Set(), removed: 0 });
    const timer = setTimeout(() => setDiff(changedBlocks(new DOMParser().parseFromString(handle.getHtml(), "text/html"), liveDoc, blockIds)), 400);
    return () => clearTimeout(timer);
  }, [handle, liveDoc, blockIds, histVersion]);

  // 画布上的块（按文档顺序编号）：取到的区块（线上那一版的 data-pt-block）+ 画布上不属于它们的顶层区块（草稿里新加的）。
  // 只在结果、文档版本、焦点帧变化时重列；位置（跟着相机走）由数据条那一栏自己量（BlockDataBar.tsx），不在这里
  const [blocks, setBlocks] = useState<CanvasBlock[]>([]);
  useEffect(() => {
    if (!on || !handle) return;
    const raf = requestAnimationFrame(() => {
      const next = listBlocks(handle, focus, result?.blocks ?? []);
      setBlocks((cur) => (JSON.stringify(cur) === JSON.stringify(next) ? cur : next));
    });
    return () => cancelAnimationFrame(raf);
  }, [on, handle, focus, result, histVersion]);

  const mode: LayerMode = layerMode({ result, loading: data.loading || !g.ready, error: data.error });
  // 有区块数字可看时（打开后第一次、切设备时）：把焦点帧放大到画布宽度、移到画布左上角（数据条贴着块的高度读得清）；关掉时回到打开前的缩放（适应画布时重新适应）。
  // 只有整页数据、未就绪、取数失败时不动画布
  const before = useRef<Camera | null>(null);
  const framed = useRef<string | null>(null);
  useEffect(() => {
    if (!handle) return;
    if (!on) {
      const cam = before.current;
      before.current = null;
      framed.current = null;
      if (cam) requestAnimationFrame(() => restoreCamera(handle, cam));
      return;
    }
    if (mode !== "blocks" || framed.current === focus) return;
    before.current ??= cameraOf(handle);
    // 等数据条那一栏占好位置（画布容器变窄）再量
    let inner = 0;
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => {
        framed.current = focus;
        framedZoom.current = frameFocus(handle, focus);
      });
    });
    return () => {
      cancelAnimationFrame(outer);
      cancelAnimationFrame(inner);
    };
  }, [on, handle, focus, mode]);
  // 画布宽度变了（检视面板停靠 / 收起、窗口缩放）：人没自己改过缩放时，按新宽度重排焦点帧（中线那一处内容不动）
  const framedZoom = useRef<number | null>(null);
  useEffect(() => {
    if (!on || !handle || mode !== "blocks") return;
    const mount = mountOf(handle, focus);
    if (!mount || typeof ResizeObserver === "undefined") return;
    let raf = 0;
    let width = mount.clientWidth;
    const ro = new ResizeObserver(() => {
      if (Math.abs(mount.clientWidth - width) < 2) return;
      width = mount.clientWidth;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        if (framed.current !== focus || framedZoom.current === null || Math.abs(handle.zoom().level - framedZoom.current) > 0.001) return;
        framedZoom.current = frameFocus(handle, focus, true);
      });
    });
    ro.observe(mount);
    return () => {
      ro.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [on, handle, focus, mode]);

  const bars: BarView[] = useMemo(() => (result && mode === "blocks" ? barViews(blocks, result, { changed: diff.changed, viewingOld }) : []), [result, mode, blocks, diff, viewingOld]);
  const draftOnly = bars.filter((b) => b.kind === "draft_only").length;
  const draftCount = diff.changed.size + draftOnly + diff.removed;
  const notices: LayerNotice[] = result && mode !== "loading" && mode !== "error" ? layerNotices(result, { viewingOld, draftChanged: result.draftChanged || draftCount > 0 }) : [];

  const setRange = useCallback((r: DataRange) => {
    setVersion(null);
    setRangeState(r);
  }, []);

  // 未就绪时的动作：与「数据」页签「Ptengine 分析」同一组按钮（publish/ptengineModel.ts analysisCopy）。能就地做的就地做（重新检查、重新写区块配置、接管先确认）；
  // 发布、选地址到发布页签；选档案、重新登录 Ptengine 到「数据」页签那张卡去做（那里有完整的对话框）
  const [takeover, setTakeover] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const toOutside = useCallback(
    async (tab: "publish" | "data") => {
      await o.flush().catch(() => {});
      go({ name: "landingPageEdit", id: pageId, tab });
    },
    [o, pageId],
  );
  const runAction = useCallback(
    async (b: AnalysisButton, state: BlockMetricsResult["state"]) => {
      const a = b.action;
      if (b.external) return;
      if (a.kind === "publish" || a.kind === "publish_to_domain") return void toOutside("publish");
      if (a.kind === "choose_profile" || a.kind === "reconnect") return void toOutside("data");
      if (a.kind === "open_domain") return state.domain?.id ? go({ name: "asset", assetId: state.domain.id }) : undefined;
      if (a.kind === "takeover_blocks") return setTakeover(true);
      setBusy(a.kind);
      try {
        if (a.kind === "recheck_registration" && state.domain?.id) {
          const r = await recheckPtengine(state.domain.id);
          toast[r.recheck.result === "covered" ? "success" : "info"](r.recheck.message);
        } else if (a.kind === "recheck_v5") {
          const s = await recheckLandingAnalysis(pageId);
          if (s.state === "v5_not_enabled") toast.info(t("档案「{name}」还没开通新版分析。在 Ptengine 开通后再检查一次。", { name: s.profile?.name ?? "" }));
          else toast.success(t("新版分析已开通"));
        } else if (a.kind === "retry_blocks") {
          await retryLandingBlocks(pageId);
          toast.success(t("已开始写区块配置，通常几分钟内完成"));
        }
        data.refresh(true);
      } catch (e) {
        toast.error((e as Error).message);
      } finally {
        setBusy(null);
      }
    },
    [pageId, data, toOutside],
  );
  const confirmTakeover = useCallback(async () => {
    await takeoverLandingBlocks(pageId);
    data.refresh(true);
  }, [pageId, data]);

  return {
    on,
    pageId,
    handle,
    device,
    range,
    setRange,
    version,
    setVersion,
    prev,
    viewingOld,
    goal: g,
    result,
    error: data.error,
    refresh: data.refresh,
    mode,
    notices,
    bars,
    /** 画布上的块（按文档顺序；取数期间骨架按它们占位） */
    blocks,
    focus,
    draftCount,
    runAction,
    busy,
    takeover,
    setTakeover,
    confirmTakeover,
    close: o.onClose,
  };
}
export type DataLayerModel = ReturnType<typeof useDataLayer>;

/**
 * 只看焦点那一帧：帧左边留 FRAME_LEFT，右边只留 FRAME_RIGHT——比帧间距（编辑器包 80px × 缩放）小，右边那一帧整个落在视野外，不露残边；
 * 手机帧在右边时，左边的 PC 帧右缘在 FRAME_LEFT − 80 × 缩放，同样在视野外。上边留 FRAME_TOP（帧栏在帧上方）。
 */
const FRAME_LEFT = 24;
const FRAME_RIGHT = 8;
const FRAME_TOP = 60;
type Camera = { level: number; mode: string; focus: "pc" | "mobile"; dx: number; dy: number };
const mountOf = (handle: LpEditorHandle, focus: "pc" | "mobile") => handle.frame(focus)?.element.closest<HTMLElement>("[data-lp-canvas-mount]") ?? null;
/** 平移：编辑器没有平移接口，在画布视口上发一次滚轮（与人在画布上滚动同一条路） */
function panBy(mount: HTMLElement, dx: number, dy: number) {
  const viewport = mount.querySelector("[data-pt-viewport]");
  if (viewport && (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5)) viewport.dispatchEvent(new WheelEvent("wheel", { deltaX: -dx, deltaY: -dy, deltaMode: 0, bubbles: true, cancelable: true }));
}
/** 打开数据层前的相机：缩放档与焦点帧相对画布容器的位置（关掉时放回去） */
function cameraOf(handle: LpEditorHandle): Camera {
  const z = handle.zoom();
  const focus = handle.focusFrame();
  const fr = handle.frame(focus);
  const mount = mountOf(handle, focus);
  const r = fr?.element.getBoundingClientRect();
  const m = mount?.getBoundingClientRect();
  return { level: z.level, mode: z.mode, focus, dx: r && m ? r.left - m.left : 0, dy: r && m ? r.top - m.top : 0 };
}
function restoreCamera(handle: LpEditorHandle, cam: Camera) {
  if (cam.mode === "fit") return handle.zoomToFit();
  handle.setZoom(cam.level);
  const fr = handle.frame(cam.focus);
  const mount = mountOf(handle, cam.focus);
  if (!fr || !mount) return;
  const r = fr.element.getBoundingClientRect();
  const m = mount.getBoundingClientRect();
  panBy(mount, m.left + cam.dx - r.left, m.top + cam.dy - r.top);
}
/**
 * 焦点帧放大到画布宽度（不超过 100%）并移到画布左边，另一帧落在视野外；返回设下的缩放。
 * keepY：画布变宽 / 变窄时重排（检视面板打开、窗口缩放）——保持画布中线对着的那一处内容不动，不跳回页顶。
 */
function frameFocus(handle: LpEditorHandle, focus: "pc" | "mobile", keepY = false): number | null {
  const fr = handle.frame(focus);
  const mount = mountOf(handle, focus);
  if (!fr || !mount || !fr.width) return null;
  const before = fr.element.getBoundingClientRect();
  const z0 = handle.zoom().level;
  const z = Math.min(1, Math.max(0.1, (mount.clientWidth - FRAME_LEFT - FRAME_RIGHT) / fr.width));
  if (Math.abs(z0 - z) > 0.001) handle.setZoom(z);
  const r = fr.element.getBoundingClientRect();
  const m = mount.getBoundingClientRect();
  const mid = m.top + m.height / 2;
  const wantTop = keepY ? mid - ((mid - before.top) / z0) * z : m.top + FRAME_TOP;
  panBy(mount, m.left + FRAME_LEFT - r.left, wantTop - r.top);
  return z;
}

/** 数据条那一栏要不要占位：有区块数字、或者还在取（先占住位置，画布不跳） */
export const laneShown = (dl: DataLayerModel) => dl.on && (dl.mode === "blocks" || (dl.mode === "loading" && dl.result?.level !== "page"));

// ── 画布上方的一条 ─────────────────────────────────

const rangeLabel = (dl: DataLayerModel): string => {
  if (dl.viewingOld) return dl.prev ? t("第 {v} 版（{from} – {to}）", { v: dl.prev.version, from: fmtDay(dl.prev.from), to: fmtDay(dl.prev.to) }) : t("上一版");
  const r = dl.range;
  if (r.kind === "7d") return t("最近 7 天");
  if (r.kind === "30d") return t("最近 30 天");
  if (r.kind === "custom" && r.from && r.to) return `${fmtDay(r.from)} – ${fmtDay(r.to)}`;
  const from = dl.result?.range?.kind === "since_version" ? dl.result.range.from : null;
  return from ? t("这一版上线以来（{day} 起）", { day: fmtDay(from) }) : t("这一版上线以来");
};

/**
 * 画布上方的一条：时间范围（含看上一版）、转化目标、数据来源、深浅图例、刷新、关闭；下面是状态提示（未就绪 / 取数失败 / 只有整页数据 / 看以前的版本 / 草稿已改 / 样本不足 …）。
 * 提示贴在这条里，不盖画布。Esc 关闭数据层（焦点在这条或数据条上时）。
 */
export function DataStrip({ dl, compact }: { dl: DataLayerModel; compact: boolean }) {
  const r = dl.result;
  const ready = dl.mode === "blocks" || dl.mode === "page" || (dl.mode === "loading" && !!r && r.level !== "none");
  const [custom, setCustom] = useState(false);
  // 选「自定义…」：等菜单收起、焦点不再回到按钮上之后才打开日期框（否则焦点回到按钮会把刚打开的日期框关掉）
  const openingCustom = useRef(false);
  return (
    <section
      aria-label={t("区块数据")}
      data-lp-data-strip={dl.mode}
      className="flex shrink-0 flex-col gap-1.5 border-b border-divider bg-surface px-3 py-1.5"
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.defaultPrevented) {
          e.preventDefault();
          dl.close();
        }
      }}
    >
      <div className="flex min-w-0 items-center gap-1.5">
        {ready || dl.mode === "loading" ? (
          <Popover open={custom} onOpenChange={setCustom}>
            <DropdownMenu>
              <PopoverAnchor asChild>
                <DropdownMenuTrigger asChild>
                  <Button variant="secondary" size="sm" className="min-w-0 max-w-[280px]" data-lp-data-range>
                    <CalendarRange />
                    <span className="truncate">{rangeLabel(dl)}</span>
                    <ChevronDown className="size-3.5 text-ink-3" />
                  </Button>
                </DropdownMenuTrigger>
              </PopoverAnchor>
              <DropdownMenuContent
                align="start"
                className="min-w-56"
                onCloseAutoFocus={(e) => {
                  if (!openingCustom.current) return;
                  openingCustom.current = false;
                  e.preventDefault();
                  setCustom(true);
                }}
              >
                <DropdownMenuRadioGroup value={dl.viewingOld ? "prev" : dl.range.kind}>
                  <DropdownMenuRadioItem value="since_version" onSelect={() => dl.setRange({ kind: "since_version" })} data-lp-data-range-item="since_version">
                    {t("这一版上线以来")}
                  </DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="7d" onSelect={() => dl.setRange({ kind: "7d" })} data-lp-data-range-item="7d">
                    {t("最近 7 天")}
                  </DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="30d" onSelect={() => dl.setRange({ kind: "30d" })} data-lp-data-range-item="30d">
                    {t("最近 30 天")}
                  </DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="custom" onSelect={() => (openingCustom.current = true)} data-lp-data-range-item="custom">
                    {t("自定义…")}
                  </DropdownMenuRadioItem>
                  {dl.prev && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuLabel>{t("看上一版")}</DropdownMenuLabel>
                      <DropdownMenuRadioItem value="prev" onSelect={() => dl.setVersion(dl.prev!.version)} data-lp-data-range-item="prev">
                        {t("第 {v} 版（{from} – {to}）", { v: dl.prev.version, from: fmtDay(dl.prev.from), to: fmtDay(dl.prev.to) })}
                      </DropdownMenuRadioItem>
                    </>
                  )}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            <PopoverContent align="start" className="w-auto" data-lp-data-custom>
              <CustomRange
                initial={dl.range.kind === "custom" ? dl.range : r?.range ? { from: r.range.from, to: r.range.to } : null}
                onApply={(from, to) => {
                  dl.setRange({ kind: "custom", from, to });
                  setCustom(false);
                }}
              />
            </PopoverContent>
          </Popover>
        ) : (
          <span className="text-caption font-medium text-ink">{t("区块数据")}</span>
        )}
        {/* 转化目标：知道档案后就一直在（取数时不消失，免得这一条跳动） */}
        {(ready || dl.mode === "loading") && dl.goal.profile && <GoalMenu dl={dl} />}
        {/* 数据来源：先写设备与版本，档案名与日期在提示里（窄时不挤掉范围与目标） */}
        <span className="min-w-0 flex-1">
          {r && r.level !== "none" && r.state.profile && (
            <Tooltip>
              <TooltipTrigger asChild>
                <span tabIndex={0} className="relative hit-area inline-flex max-w-full cursor-help rounded-xs text-micro text-ink-3 outline-none focus-visible:shadow-focus" data-lp-data-source>
                  <span className="truncate">{[dl.device === "phone" ? t("手机") : "PC", r.version ? t("第 {v} 版", { v: r.version }) : null].filter(Boolean).join(" · ")}</span>
                </span>
              </TooltipTrigger>
              <TooltipContent>
                {[t("Ptengine 档案「{name}」", { name: r.state.profile.name }), r.range ? `${r.range.from} – ${r.range.to}` : null].filter(Boolean).join(" · ")}
              </TooltipContent>
            </Tooltip>
          )}
        </span>
        {dl.mode === "blocks" && <Legend compact={compact} />}
        {(ready || dl.mode === "error") && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("刷新区块数据")}
            title={r?.fetchedAt ? t("刷新（同样的条件 5 分钟内不重取；这份取于 {time}）", { time: new Date(r.fetchedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) }) : t("刷新")}
            disabled={dl.mode === "loading"}
            onClick={() => dl.refresh(true)}
            data-lp-data-refresh
          >
            <RefreshCw className={cn(dl.mode === "loading" && "motion-safe:animate-spin")} />
          </Button>
        )}
        <Button variant="ghost" size="icon-sm" aria-label={t("关闭区块数据（Esc）")} title={t("关闭区块数据（Esc）")} onClick={dl.close} data-lp-data-close>
          <X />
        </Button>
      </div>
      <StripNotices dl={dl} />
      <ConfirmDialog
        open={dl.takeover}
        onClose={() => dl.setTakeover(false)}
        title={t("接管这个地址上的区块配置？")}
        description={t("Ptengine 里这个地址现在的区块配置不是 Kumi 写的。接管后按这一版的区块整份覆盖它，原来的区块配置不再保留。")}
        confirmLabel={t("接管")}
        tone="primary"
        onConfirm={dl.confirmTakeover}
      />
    </section>
  );
}

/** 深浅图例：单一色相由浅到深，只表示曝光率的相对高低（数字始终写在条上）；窄时只留色阶，悬停 / 聚焦看说明 */
function Legend({ compact }: { compact: boolean }) {
  const scale = (
    <span aria-hidden className="flex gap-px">
      {Array.from({ length: SHADE_STEPS }, (_, i) => (
        <span key={i} className="h-2 w-2.5 first:rounded-l-xs last:rounded-r-xs" style={{ background: shadeColor(i) }} />
      ))}
    </span>
  );
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} aria-label={t("色条：曝光率 低 → 高")} className="relative hit-area flex shrink-0 cursor-help items-center gap-1 rounded-xs text-micro text-ink-3 outline-none focus-visible:shadow-focus" data-lp-data-legend>
          {!compact && <span>{t("曝光率")}</span>}
          {!compact && <span>{t("低")}</span>}
          {scale}
          {!compact && <span>{t("高")}</span>}
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-64">
        {t("色条：曝光率 低 → 高")}
        <br />
        {metricDefinition("impressionRate")}
      </TooltipContent>
    </Tooltip>
  );
}

function GoalMenu({ dl }: { dl: DataLayerModel }) {
  const g = dl.goal;
  const list = Array.isArray(g.goals) ? g.goals : [];
  const label = g.label ? t("转化：{name}", { name: g.label }) : list.length ? t("选择转化目标") : t("不看转化率");
  if (!g.canPick || !list.length)
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span tabIndex={0} className="relative hit-area inline-flex min-w-0 max-w-[280px] cursor-help rounded-xs px-1 text-caption text-ink-2 outline-none focus-visible:shadow-focus" data-lp-data-goal>
            <span className="truncate">{label}</span>
          </span>
        </TooltipTrigger>
        <TooltipContent className="max-w-64">
          {g.goals === "error" ? t("暂时取不到这个档案的转化目标") : !list.length ? t("这个档案还没有转化目标，在 Ptengine 里设置后就能看转化率") : t("转化目标存在页面设置里，能编辑这一页的人可以换")}
        </TooltipContent>
      </Tooltip>
    );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" className="min-w-0 max-w-[280px]" disabled={g.saving} data-lp-data-goal>
          <span className="truncate">{label}</span>
          <ChevronDown className="size-3.5 text-ink-3" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-w-80">
        <DropdownMenuLabel>{t("转化率按哪个转化目标算（这一页的设置，大家看到同一个）")}</DropdownMenuLabel>
        {list.map((x) => (
          <DropdownMenuItem key={x.id} onSelect={() => void g.pick(x.id)} data-lp-data-goal-item={x.id}>
            <Check className={cn("size-3.5", g.goal !== x.id && "invisible")} />
            <span className="truncate">{goalLabel(x)}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function CustomRange({ initial, onApply }: { initial: { from?: string; to?: string } | null; onApply: (from: string, to: string) => void }) {
  const today = new Date().toISOString().slice(0, 10);
  const [from, setFrom] = useState(initial?.from ?? today);
  const [to, setTo] = useState(initial?.to ?? today);
  const days = from && to ? (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1 : 0;
  const bad = !from || !to ? t("开始和结束日期都要选") : from > to ? t("开始日期不能晚于结束日期") : days > BLOCK_RANGE_MAX_DAYS ? t("时间范围最长 {n} 天", { n: BLOCK_RANGE_MAX_DAYS }) : null;
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!bad) onApply(from, to);
      }}
    >
      <div className="flex items-center gap-2">
        <Input type="date" aria-label={t("开始日期")} className="w-40" value={from} max={today} onChange={(e) => setFrom(e.target.value)} autoFocus />
        <span className="text-ink-3">–</span>
        <Input type="date" aria-label={t("结束日期")} className="w-40" value={to} max={today} onChange={(e) => setTo(e.target.value)} />
      </div>
      <p className={cn("m-0 text-micro", bad ? "text-err-fg" : "text-ink-3")} role={bad ? "alert" : undefined}>
        {bad ?? t("按档案所在时区，两端都含")}
      </p>
      <div className="flex justify-end">
        <Button type="submit" size="sm" disabled={!!bad}>
          {t("完成")}
        </Button>
      </div>
    </form>
  );
}

/** 未就绪 / 取数失败 / 只有整页数据时的说明与按钮，以及叠加的提示 */
function StripNotices({ dl }: { dl: DataLayerModel }) {
  const r = dl.result;
  if (dl.mode === "error") {
    const e = dl.error as { message?: string; code?: string } | null;
    return (
      <Alert variant="destructive" className="py-2" data-lp-data-error>
        <AlertDescription className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>{t("没能取到区块数据：{reason}。画布照常可以编辑。", { reason: e?.code === "ptengine_query_failed" || e?.code === "rate_limited" ? t("Ptengine 暂时没有响应") : (e?.message ?? t("网络出错了")) })}</span>
          <Button variant="secondary" size="sm" onClick={() => dl.refresh(false)} data-lp-data-retry>
            {t("重试")}
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  if (!r) return null;
  const state = r.state;
  if (dl.mode === "not_ready") return <NotReady dl={dl} state={state} />;
  return (
    <>
      {dl.mode === "page" && (
        <Alert className="py-2" data-lp-data-page={r.fallback ?? ""}>
          <AlertDescription className="flex flex-col gap-1.5">
            <span>{fallbackText(r, dl.viewingOld)}</span>
            {r.page && <PageSummary r={r} />}
            {r.fallback === state.state && <Actions dl={dl} state={state} />}
          </AlertDescription>
        </Alert>
      )}
      {dl.notices.map((n) => (
        <Notice key={n} n={n} dl={dl} r={r} />
      ))}
    </>
  );
}

function fallbackText(r: BlockMetricsResult, viewingOld: boolean): string {
  switch (r.fallback) {
    case "no_config":
      return t("Ptengine 里这个地址没有区块配置了（可能被删除了），先看整页数据。重新发布一次会再写进去。");
    case "unmatched":
      return t("Ptengine 里的区块配置被改过，对不上这页的区块，先看整页数据。重新发布一次会按这页的区块写回去。");
    case "frozen_missing":
      return t("第 {v} 版在线时区块没写进 Ptengine，只有整页数据。", { v: r.version ?? "" });
    default:
      return viewingOld ? t("那一版只有整页数据。") : analysisCopy(r.state).body;
  }
}

/** 整页数字（全部设备合计）：访客、平均停留、跳出率、转化率 */
function PageSummary({ r }: { r: BlockMetricsResult }) {
  const p = r.page!;
  const items = [
    [t("访客"), p.visitors.toLocaleString()],
    [t("平均停留"), fmtSec(p.avgDurationSec)],
    [t("跳出率"), fmtPct(p.bounceRate)],
    ...(p.conversionRate !== null ? [[t("转化率"), fmtPct(p.conversionRate)]] : []),
  ];
  return (
    <dl className="m-0 flex flex-wrap gap-x-4 gap-y-0.5 text-caption" data-lp-data-page-summary>
      <span className="text-ink-3">{t("整页 · 全部设备")}</span>
      {items.map(([k, v]) => (
        <div key={k} className="flex gap-1">
          <dt className="text-ink-3">{k}</dt>
          <dd className="m-0 font-medium tabular-nums text-ink">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function Notice({ n, dl, r }: { n: LayerNotice; dl: DataLayerModel; r: BlockMetricsResult }) {
  const live = r.state.version;
  if (n === "viewing_old")
    return (
      <Alert className="py-2" data-lp-data-notice={n}>
        <AlertDescription className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>{t("在看第 {v} 版在线时的数据；画布是现在的草稿，第 {v} 版没有的区块不显示数字。", { v: r.version ?? "" })}</span>
          <Button variant="secondary" size="sm" onClick={() => dl.setVersion(null)} data-lp-data-back>
            {t("回到这一版")}
          </Button>
        </AlertDescription>
      </Alert>
    );
  if (n === "draft_changed")
    return (
      <Alert variant="warning" className="py-2" data-lp-data-notice={n}>
        <AlertDescription>
          {dl.draftCount > 0
            ? t("数据是线上第 {v} 版的，画布有未发布的改动（{n} 处）。改过的区块数字可能对不上，数据条带虚线边。", { v: live ?? "", n: dl.draftCount })
            : t("数据是线上第 {v} 版的，画布有未发布的改动。", { v: live ?? "" })}
        </AlertDescription>
      </Alert>
    );
  if (n === "collecting") return <p className="m-0 text-micro text-ink-3" data-lp-data-notice={n}>{analysisCopy(r.state).body}</p>;
  if (n === "insufficient")
    return (
      <p className="m-0 text-micro text-warn-fg" data-lp-data-notice={n}>
        {r.level === "blocks" ? t("样本还少：每个区块的曝光都不到 100 次，数字仅供参考。") : t("样本还少：页面浏览不到 100 次，数字仅供参考。")}
      </p>
    );
  return (
    <p className="m-0 text-micro text-ink-3" data-lp-data-notice={n}>
      {t("时间范围早于这一版上线，更早的访问也按这一版的区块位置算，数字可能不准。")}
    </p>
  );
}

/** 还取不到数：与「数据」页签「Ptengine 分析」同一句话、同一组按钮（第一个是主按钮），自己做不了时写该找谁 */
function NotReady({ dl, state }: { dl: DataLayerModel; state: BlockMetricsResult["state"] }) {
  // 这个 Kumi 能不能发到客户域名：只有「在 Kumi 地址上」时要知道（不能时不给「发布到我的域名」，说清楚）
  const [domains, setDomains] = useState(true);
  useEffect(() => {
    if (state.state !== "kumi_address") return;
    let live = true;
    listDomains().then((r) => live && setDomains(!!r.enabled), () => {});
    return () => {
      live = false;
    };
  }, [state.state]);
  const copy = analysisCopy(state, { domains });
  return (
    <Alert className="py-2" data-lp-data-not-ready={state.state}>
      <AlertDescription className="flex flex-col gap-1.5">
        <span>
          <b className="font-medium text-ink">{t("还没有区块数据")}</b>
          {t("：")}
          {copy.body}
        </span>
        <Actions dl={dl} state={state} domains={domains} />
      </AlertDescription>
    </Alert>
  );
}

/** 动作按钮（analysisCopy 给的，第一个是主按钮）；外部链接新标签页打开；自己做不了时写该找谁 */
function Actions({ dl, state, domains = true }: { dl: DataLayerModel; state: BlockMetricsResult["state"]; domains?: boolean }) {
  const copy = analysisCopy(state, { domains });
  const buttons = copy.buttons.filter((b) => b.kind !== "view_data");
  if (!buttons.length && !copy.blocked) return null;
  return (
    <div className="flex flex-wrap items-center gap-2" data-lp-data-actions>
      {buttons.map((b, i) => {
        const variant = i === 0 ? "primary" : "secondary";
        if (b.external)
          return (
            <Button key={b.kind} variant={variant} size="sm" asChild data-lp-data-action={b.kind}>
              <a href={b.action.href} target="_blank" rel="noopener noreferrer">
                {b.label}
                <ExternalLink className="size-3.5" />
              </a>
            </Button>
          );
        return (
          <Button key={b.kind} variant={variant} size="sm" disabled={dl.busy === b.kind} onClick={() => void dl.runAction(b, state)} data-lp-data-action={b.kind}>
            {dl.busy === b.kind ? t("处理中…") : b.label}
          </Button>
        );
      })}
      {copy.blocked && <span className="text-micro text-ink-3">{copy.blocked}</span>}
    </div>
  );
}
