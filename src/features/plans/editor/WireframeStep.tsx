import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { toast } from "sonner";
import { BookOpenCheck, Expand, ImageUp, Minimize2, Monitor, PanelsTopLeft, PencilLine, Smartphone, Sparkles, Trash2, Wand2 } from "lucide-react";
import { AssetFrame } from "@/components/AssetFrame";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Segmented } from "@/components/ui/segmented";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { ImagePicker } from "@/features/images/ImagePicker";
import { CandidateGrid, NoImageGen } from "@/features/images/generate/CandidateGrid";
import { useImageGenCapability, useImageGeneration } from "@/features/images/generate/useImageGeneration";
import { inlineMedia } from "@/features/landing-pages/editor/PreviewPane";
import type { Wireframe, WireframeSection } from "../../../../shared/plans/schema.ts";
import type { CandidateItem } from "../../../../shared/plans/ops.ts";
import { wireframeRender } from "../api";
import { gapText } from "../model";
import { PURPOSE_LABEL } from "../outlineModel";
import { frameDocument, frameMessage, inspect, removeAt, setImage, setText, type Rect, type WfPick } from "../wireframeModel";
import { ReviewMark, type CardReview } from "./Cards";
import { usePlanEditor } from "./context";
import { RegenerateMenu } from "./OutlineSettings";
import { ExportMenu } from "./ExportMenu";
import { scrollMotion } from "@/lib/motion";

type Device = "pc" | "mobile";
/** 设计宽度：手机 375；PC 取可用宽度、夹在 768（线框只用 md: 断点）到 1280 之间——够宽时不缩放，字不会被缩得太小 */
const designWidthOf = (device: Device, avail: number): number => (device === "mobile" ? 375 : Math.min(1280, Math.max(768, Math.floor(avail - 2))));
type Sel = { name: string; pick: WfPick; rect: Rect };
type Render = { key: string; css: string; canvasCss: string; bodyClass: string } | { key: string; error: string };
const LANG_TAG: Record<string, string> = { zh: "zh-CN", en: "en", ja: "ja" };
const blockDomId = (name: string) => `wf-block-${encodeURIComponent(name)}`;

/**
 * 第 3 幕「线框」（设计 §5.3、§5.4；照 Ptengine WireframeStep / WireframeBoard / WireframeSectionCard / WireframeContextRail）：
 *   左栏：构成的缩略列表（点了滚到那一块，滚动时跟着高亮当前块）；
 *   画布：逐块渲染（沙箱帧里只放这一块 + 编译好的样式，自动量高；PC / 手机两种宽度，可以全屏）；
 *   点选文字 / 图片 / 区块浮出工具条：改字、换图（统一选图器）、生成配图（线稿画风）、AI 修改（交给右边的 AI 出提案）、查证来源、删除；
 *   每次改动是一笔可撤回的修订（⌘Z / ⌘⇧Z，在帧里按也有效）；整体重新生成（丰富 / 精简 / 重新生成 / 自定义）后逐块对照采用；
 *   ≥3 块且每块都画好才算完成。导出：线框 HTML、构成 CSV、诉求 CSV。
 */
export function WireframeStep({ aiRunning, picked, onPick }: { aiRunning: boolean; picked: ReadonlySet<string>; onPick: (id: string, on: boolean) => void }) {
  const ed = usePlanEditor();
  const { record, editable } = ed;
  const outline = record.draft.outline;
  const wf = record.draft.wireframe;
  const cand = record.candidates.wireframe;
  const live = cand && !cand.stale ? cand : null;
  const cw = live ? (live.content as Wireframe) : null;
  const items = useMemo(() => new Map<string, CandidateItem>((live?.items ?? []).map((i) => [i.id, i])), [live]);
  const [device, setDevice] = useState<Device>("pc");
  const [full, setFull] = useState(false);
  const [sel, setSel] = useState<Sel | null>(null);
  const [showBefore, setShowBefore] = useState<Set<string>>(new Set());
  const [active, setActive] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);

  // 编译好的样式：草稿或提案变了再取
  const renderKey = `${record.draftRev}:${live?.hash ?? ""}`;
  const [render, setRender] = useState<Render | null>(null);
  const hasAny = wf.sections.length > 0 || !!cw?.sections.length;
  const loadRender = useCallback(() => {
    let alive = true;
    wireframeRender(record.id).then(
      (r) => alive && setRender({ key: renderKey, css: r.css, canvasCss: r.canvasCss, bodyClass: r.bodyClass }),
      (e) => alive && setRender({ key: renderKey, error: (e as Error).message }),
    );
    return () => {
      alive = false;
    };
  }, [record.id, renderKey]);
  useEffect(() => (hasAny ? loadRender() : undefined), [hasAny, loadRender]);
  // 选中的块被改 / 换了提案：收起工具条
  useEffect(() => setSel(null), [renderKey]);

  // 一块一块排：按构成的顺序；构成里有、线框里没有的写「这块还没画」
  const blocks = outline.sections.map((s, i) => {
    const def = wf.sections.find((x) => x.name === s.name) ?? null;
    const it = items.get(`wf:${s.name}`) ?? null;
    const c = cw?.sections.find((x) => x.name === s.name) ?? null;
    return { section: s, index: i, def, cand: it && it.op !== "remove" ? c : null, item: it };
  });
  const extra = wf.sections.filter((x) => !outline.sections.some((s) => s.name === x.name));

  // 滚动时高亮左栏当前块
  useEffect(() => {
    const root = full ? scroller.current : (scroller.current?.closest("[data-plan-main]") as HTMLElement | null);
    if (!root || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      (entries) => {
        const vis = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
        if (vis) setActive(decodeURIComponent((vis.target as HTMLElement).id.replace("wf-block-", "")));
      },
      { root, rootMargin: "-20% 0px -60% 0px" },
    );
    for (const b of outline.sections) {
      const el = document.getElementById(blockDomId(b.name));
      if (el) io.observe(el);
    }
    return () => io.disconnect();
  }, [outline.sections, full, render]);

  const exitFull = useCallback(() => setFull(false), []);
  const jump = (name: string) => {
    setActive(name);
    document.getElementById(blockDomId(name))?.scrollIntoView({ behavior: scrollMotion(), block: "start" });
  };

  // 全屏：Esc 退出（选中时先取消选中）
  useEffect(() => {
    if (!full) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || document.querySelector("[role='dialog']:not([data-wf-full]), [role='alertdialog']")) return;
      if (sel) setSel(null);
      else setFull(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [full, sel]);

  const saveBlock = useCallback(
    async (name: string, next: string | null, what: string) => {
      if (next === null) return void toast.error(t("这一处改不了（内容可能已经变了），重新点一下再试"));
      setSel(null);
      const ok = await ed.edit((d) => ({ wireframe: { ...d.wireframe, sections: d.wireframe.sections.map((s) => (s.name === name ? { ...s, html: next } : s)) } }));
      if (ok) toast.success(what, { action: { label: t("撤回"), onClick: () => void ed.undo() } });
    },
    [ed],
  );

  if (!outline.sections.length)
    return <EmptyState icon={PanelsTopLeft} title={t("还没有构成")} description={t("先在构成里排出至少 3 块，线框照着它逐块画。")} />;

  if (!hasAny)
    return aiRunning ? (
      <div className="flex flex-col gap-3" role="status" aria-label={t("AI 正在画线框")}>
        <Skeleton className="h-40" />
        <Skeleton className="h-40" />
      </div>
    ) : (
      <EmptyState
        icon={PanelsTopLeft}
        title={t("还没有线框")}
        description={t("AI 按构成逐块画出低保真骨架，确认过的文案原样放进去。画好的是提案，你逐块对照后采用。")}
        action={
          editable && (
            <Button onClick={() => ed.askAi(t("按构成画线框（交提案给我逐块对照）"), true)} data-later-start="wireframe">
              <Sparkles />
              {t("让 AI 画线框")}
            </Button>
          )
        }
      />
    );

  const doneCount = blocks.filter((b) => b.def?.html.trim()).length;
  const canvas = (
    <div className="flex min-w-0 flex-col gap-5" data-wf-canvas={device}>
      {render && "error" in render && (
        <p role="alert" className="m-0 flex flex-wrap items-center gap-2 rounded-md bg-err-bg px-3 py-2 text-caption text-err-fg">
          {t("线框的样式没取到：{error}", { error: render.error })}
          <Button size="sm" variant="secondary" onClick={() => loadRender()}>
            {t("重试")}
          </Button>
        </p>
      )}
      {blocks.map((b) => {
        const rv: CardReview | null = b.item ? { op: b.item.op, checked: picked.has(b.item.id), onToggle: (v) => onPick(b.item!.id, v), changed: [], disabled: !editable } : null;
        const before = showBefore.has(b.section.name);
        const shown: WireframeSection | null = b.cand && !before ? b.cand : b.def;
        const isCand = !!(b.cand && !before);
        return (
          <section key={b.section.name} id={blockDomId(b.section.name)} aria-label={t("第 {n} 块：{name}", { n: b.index + 1, name: b.section.name })} className="flex scroll-mt-4 flex-col gap-1.5" data-wf-block={b.section.name}>
            <header className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="text-caption text-ink-3 tabular-nums">{String(b.index + 1).padStart(2, "0")}</span>
              <span className="rounded-full bg-accent-soft px-2 py-0.5 text-micro font-medium text-accent-ink">{PURPOSE_LABEL[b.section.purpose].label()}</span>
              <span className="min-w-0 flex-1 truncate text-caption font-medium text-ink-2">{b.section.name}</span>
              {rv && (
                <span className="flex items-center gap-2">
                  {b.item?.op === "replace" && (
                    <Button variant="ghost" size="sm" aria-pressed={before} onClick={() => setShowBefore((s) => (s.has(b.section.name) ? new Set([...s].filter((x) => x !== b.section.name)) : new Set(s).add(b.section.name)))} data-wf-before>
                      {before ? t("看改后的") : t("看原来的")}
                    </Button>
                  )}
                  <ReviewMark review={rv} />
                </span>
              )}
            </header>
            {shown ? (
              render && "css" in render ? (
                <BlockFrame
                  key={`${isCand ? "c" : "d"}:${b.section.name}`}
                  planId={record.id}
                  name={b.section.name}
                  html={shown.html}
                  css={render.css}
                  canvasCss={render.canvasCss}
                  bodyClass={render.bodyClass}
                  lang={LANG_TAG[record.draft.intake.language] ?? "en"}
                  device={device}
                  review={rv}
                  interactive={editable && !isCand}
                  selected={sel?.name === b.section.name && !isCand ? sel : null}
                  onPick={(pick, rect) => setSel(pick ? { name: b.section.name, pick, rect } : null)}
                  onRect={(rect) => setSel((s) => (s && s.name === b.section.name ? { ...s, rect } : s))}
                  onSave={saveBlock}
                  onEscape={exitFull}
                />
              ) : (
                <Skeleton className="h-40" />
              )
            ) : (
              <div className="flex items-center gap-3 rounded-lg border border-dashed border-border-strong bg-surface px-4 py-6 text-caption text-ink-3" data-wf-missing>
                {aiRunning ? <Spinner className="size-3.5" /> : <PanelsTopLeft aria-hidden className="size-4" />}
                {aiRunning ? t("AI 正在画这一块…") : t("这块还没画。让 AI 补画，或在右边说要怎么画。")}
                {editable && !aiRunning && (
                  <Button size="sm" variant="secondary" onClick={() => ed.askAi(t("线框还缺「{name}」这一块，按构成把它画出来（交提案给我对照）", { name: b.section.name }), true)}>
                    {t("让 AI 补画")}
                  </Button>
                )}
              </div>
            )}
          </section>
        );
      })}
      {extra.length > 0 && (
        <p className="m-0 rounded-md bg-warn-bg px-3 py-2 text-caption text-warn-fg">{t("线框里有 {n} 块在构成里已经没有了（{names}）：重新生成线框时会去掉。", { n: extra.length, names: extra.map((x) => x.name).join(t("plan-sentence::、")) })}</p>
      )}
    </div>
  );

  const toolbar = (
    <div className="flex flex-wrap items-center gap-2" data-wf-toolbar>
      <Segmented
        aria-label={t("画布宽度")}
        value={device}
        onChange={(v) => (setDevice(v), setSel(null))}
        options={[
          { value: "pc", label: <span className="flex items-center gap-1"><Monitor className="size-3.5" />PC</span> },
          { value: "mobile", label: <span className="flex items-center gap-1"><Smartphone className="size-3.5" />{t("手机")}</span> },
        ]}
      />
      <span className="text-caption text-ink-3 tabular-nums">{t("已画 {n} / {m} 块", { n: doneCount, m: outline.sections.length })}</span>
      <span className="min-w-0 flex-1" />
      {editable && !full && <RegenerateMenu act="wireframe" disabled={aiRunning} />}
      {!full && <ExportMenu />}
      <Button variant="secondary" size="sm" onClick={() => (setFull((v) => !v), setSel(null))} aria-pressed={full} data-wf-fullscreen>
        {full ? <Minimize2 /> : <Expand />}
        {full ? t("退出全屏") : t("全屏")}
      </Button>
    </div>
  );

  const rail = (
    <nav aria-label={t("构成")} className="flex flex-col gap-1" data-wf-rail>
      <p className="m-0 mb-1 text-micro font-medium text-ink-3">{t("构成")}</p>
      {blocks.map((b) => (
        <button
          key={b.section.name}
          type="button"
          onClick={() => jump(b.section.name)}
          aria-current={active === b.section.name ? "location" : undefined}
          className={cn("relative hit-area flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-caption outline-none transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus", active === b.section.name ? "bg-selected font-medium text-ink" : "text-ink-2")}
          data-wf-rail-item={b.section.name}
        >
          <span className="w-5 shrink-0 text-ink-3 tabular-nums">{b.index + 1}</span>
          <span className="min-w-0 flex-1 truncate">{b.section.name}</span>
          {b.item ? <span className="size-1.5 shrink-0 rounded-full bg-info-fg" aria-label={t("有提案")} /> : !b.def && <span className="size-1.5 shrink-0 rounded-full bg-warn-fg" aria-label={t("还没画")} />}
        </button>
      ))}
    </nav>
  );

  const gaps = !live && record.gaps.wireframe.length > 0 && wf.sections.length > 0;
  // 左栏与网格按正文容器的宽度（不是视口）：AI 抽屉推开正文时容器变窄，左栏收起，画布不被缩得太小
  const body = (
    <div className="@container min-w-0">
      <div className="grid min-w-0 gap-5 @min-[720px]:grid-cols-[176px_minmax(0,1fr)]">
        <div className="hidden @min-[720px]:block">
          <div className="sticky top-4">{rail}</div>
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          {toolbar}
          {gaps && <p className="m-0 rounded-md bg-surface-2 px-3 py-2 text-caption text-ink-2">{t("还缺：{items}。", { items: record.gaps.wireframe.map(gapText).join(t("plan-sentence::、")) })}</p>}
          {!record.leave.wireframe && wf.sections.length > 0 && !live && <p className="m-0 text-caption text-warn-fg">{t("线框要至少 3 块、并且构成的每一块都画好才算完成。")}</p>}
          {canvas}
        </div>
      </div>
    </div>
  );
  if (!full) return <div data-wireframe-step>{body}</div>;
  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-canvas" role="dialog" aria-modal="true" aria-label={t("线框全屏")} data-wf-full>
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto max-w-[1280px]">{body}</div>
      </div>
    </div>
  );
}

// ── 一块的帧 + 工具条 ───────────────────────────────────────────────

function BlockFrame({
  planId,
  name,
  html,
  css,
  canvasCss,
  bodyClass,
  lang,
  device,
  review,
  interactive,
  selected,
  onPick,
  onRect,
  onSave,
  onEscape,
}: {
  planId: string;
  name: string;
  html: string;
  css: string;
  canvasCss: string;
  bodyClass: string;
  lang: string;
  device: Device;
  review: CardReview | null;
  interactive: boolean;
  selected: Sel | null;
  onPick: (p: WfPick | null, rect: Rect) => void;
  onRect: (r: Rect) => void;
  onSave: (name: string, next: string | null, what: string) => Promise<void>;
  /** 焦点在帧里、没选中东西时按 Esc（全屏时退出全屏） */
  onEscape: () => void;
}) {
  const ed = usePlanEditor();
  const frameId = useMemo(() => `${planId}:${name}:${Math.random().toString(36).slice(2, 8)}`, [planId, name]);
  const [height, setHeight] = useState(160);
  const frameEl = useRef<HTMLIFrameElement>(null);
  // 按设计宽度渲染（PC 1280 / 手机 375），再按画布的实际宽度缩小（照 Ptengine WireframeBoard 的缩放）：md: 断点按真实宽度生效
  const outer = useRef<HTMLDivElement>(null);
  const [avail, setAvail] = useState(0);
  useEffect(() => {
    const el = outer.current?.parentElement;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setAvail(el.clientWidth));
    ro.observe(el);
    setAvail(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  const designW = designWidthOf(device, avail);
  const scale = avail > 2 ? Math.min(1, (avail - 2) / designW) : 1;
  const sr = (r: Rect): Rect => ({ x: r.x * scale, y: r.y * scale, w: r.w * scale, h: r.h * scale });
  const [content, setContent] = useState<string | null>(null);
  // 图片资产地址在沙箱帧里取不到（没有登录态）：先换成 data: 地址
  useEffect(() => {
    let alive = true;
    void inlineMedia(html).then((h) => alive && setContent(frameDocument({ html: h, css, canvasCss, frame: frameId, lang, bodyClass })));
    return () => {
      alive = false;
    };
  }, [html, css, canvasCss, frameId, lang, bodyClass]);
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      // 只认这一块自己的帧（AssetFrame 外层里面那层窗口）发来的
      // 跨源窗口按下标取一个还不存在的子帧会抛 SecurityError：先看 length
      let inner: Window | null = null;
      try {
        const w = frameEl.current?.contentWindow;
        inner = w && w.frames.length > 0 ? w.frames[0]! : null;
      } catch {
        inner = null;
      }
      if (!inner || e.source !== inner) return;
      const m = frameMessage(e.data);
      if (!m || m.kumiWf !== frameId) return;
      if (m.type === "height") setHeight(Math.max(48, Math.min(6000, m.h)));
      else if (m.type === "rect") onRect(m.rect);
      else if (m.type === "escape") (selected ? onPick(null, { x: 0, y: 0, w: 0, h: 0 }) : onEscape());
      else if (m.type === "pick" && interactive) {
        onPick(inspect(html, m.path), m.rect);
        // 键盘选中：渲染出工具条后把焦点交给它（Esc 收起）
        if (m.kbd) kbdPick.current = true;
      }
      else if (m.type === "undo" && ed.editable) void ed.undo();
      else if (m.type === "redo" && ed.editable) void ed.redo();
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, [frameId, html, interactive, onPick, onRect, ed, selected, onEscape]);

  const [editing, setEditing] = useState<string | null>(null);
  const [aiAsk, setAiAsk] = useState<string | null>(null);
  const [picker, setPicker] = useState(false);
  const [gen, setGen] = useState(false);
  useEffect(() => {
    setEditing(null);
    setAiAsk(null);
  }, [selected?.pick.path.join(".")]);

  // 工具条不超出画布右边：量出它的宽度再夹住
  const toolbar = useRef<HTMLDivElement>(null);
  const kbdPick = useRef(false);
  useEffect(() => {
    if (!kbdPick.current || !selected) return;
    kbdPick.current = false;
    // 焦点还在帧里：等这一帧画完再移到工具条第一个按钮
    const id = window.setTimeout(() => toolbar.current?.querySelector<HTMLElement>("button")?.focus(), 30);
    return () => window.clearTimeout(id);
  }, [selected]);
  const [tbW, setTbW] = useState(0);
  useLayoutEffect(() => {
    if (toolbar.current) setTbW(toolbar.current.offsetWidth);
  });
  const pick = selected?.pick ?? null;
  // 帧里报的是设计宽度下的坐标：换成画布上的
  const rect = selected?.rect ? sr(selected.rect) : null;
  const what = pick ? (pick.kind === "image" ? t("这张图") : pick.kind === "text" ? `「${pick.text.slice(0, 30)}」` : t("这一部分")) : "";
  const del = () => pick && onSave(name, removeAt(html, pick.path), t("已删掉{what}", { what }));
  return (
    <div
      ref={outer}
      className={cn("relative mx-auto overflow-visible rounded-md border bg-paper", review ? (review.checked ? "border-accent-ink/50" : "border-border-soft opacity-70") : "border-border-soft")}
      style={{ height: height * scale + 2, width: designW * scale + 2 }}
      data-wf-frame={name}
      data-wf-scale={scale.toFixed(3)}
    >
      <div className="absolute top-0 left-0 overflow-hidden rounded-md" style={{ width: designW, height, transform: `scale(${scale})`, transformOrigin: "0 0" }}>
        {content ? <AssetFrame frameRef={frameEl} title={t("线框：{name}", { name })} content={content} /> : <Skeleton className="size-full" />}
      </div>
      {rect && pick && (
        <>
          <span aria-hidden className="pointer-events-none absolute rounded-xs outline-2 outline-accent-ink outline-solid" style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }} data-wf-selection />
          <div
            ref={toolbar}
            role="toolbar"
            aria-label={t("线框操作")}
            className="absolute z-20 flex max-w-[calc(100%-8px)] flex-wrap items-center gap-0.5 rounded-md border border-border-soft bg-surface p-0.5 shadow-pop"
            style={{ left: Math.max(4, Math.min(rect.x, (outer.current?.clientWidth ?? 0) - tbW - 4)), top: rect.y >= 44 ? rect.y - 40 : rect.y + rect.h + 6 }}
            data-wf-toolbar-for={pick.kind}
            onKeyDown={(e: ReactKeyboardEvent) => e.key === "Escape" && (e.stopPropagation(), onPick(null, rect), frameEl.current?.focus())}
          >
            {pick.kind === "text" && (
              <Button variant="ghost" size="sm" onClick={() => setEditing(pick.text)} data-wf-edit-text>
                <PencilLine />
                {t("改字")}
              </Button>
            )}
            {pick.kind === "image" && (
              <>
                <Button variant="ghost" size="sm" onClick={() => setPicker(true)} data-wf-replace-image>
                  <ImageUp />
                  {t("换图")}
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setGen(true)} data-wf-gen-image>
                  <Sparkles />
                  {t("生成配图")}
                </Button>
              </>
            )}
            <Button variant="ghost" size="sm" onClick={() => setAiAsk("")} data-wf-ai>
              <Wand2 />
              {t("AI 修改")}
            </Button>
            {pick.kind !== "image" && pick.text && (
              <Button variant="ghost" size="sm" onClick={() => (onPick(null, rect), ed.openSource({ act: "wireframe", path: "", text: pick.text.slice(0, 4000), label: name, scopeTitle: name }))} data-wf-source>
                <BookOpenCheck />
                {t("查证来源")}
              </Button>
            )}
            {pick.path.length > 0 && (
              <Button variant="ghost" size="icon-sm" aria-label={t("删掉{what}", { what })} onClick={() => void del()} data-wf-delete>
                <Trash2 />
              </Button>
            )}
          </div>
        </>
      )}
      {editing !== null && pick && rect && (
        <TextEditor
          initial={editing}
          lossy={pick.lossy}
          top={Math.min(rect.y + rect.h + 6, Math.max(0, height * scale - 150))}
          onCancel={() => (setEditing(null), frameEl.current?.focus())}
          onSave={(v) => {
            setEditing(null);
            if (v.trim() === pick.text) return;
            void onSave(name, setText(html, pick.path, v), t("已改字"));
          }}
        />
      )}
      {aiAsk !== null && pick && rect && (
        <AskAi
          top={Math.min(rect.y + rect.h + 6, Math.max(0, height * scale - 150))}
          what={what}
          onCancel={() => (setAiAsk(null), frameEl.current?.focus())}
          onSend={(v) => {
            setAiAsk(null);
            onPick(null, rect);
            const scope = pick.path.length === 0 ? t("线框「{name}」这一整块", { name }) : t("线框「{name}」里的{what}", { name, what });
            ed.askAi(t("改{scope}：{instruction}（只改这一块，交提案给我对照）", { scope, instruction: v }), true);
          }}
        />
      )}
      {picker && pick && (
        <ImagePicker
          open
          onClose={() => setPicker(false)}
          title={t("换图")}
          generate={{ prompt: pick.prompt || pick.alt, ownerAssetId: planId }}
          onPick={(img) => void onSave(name, setImage(html, pick.path, { url: img.url, alt: img.alt || pick.alt }), t("已换图"))}
        />
      )}
      {gen && pick && <IllustrationDialog planId={planId} pick={pick} onClose={() => setGen(false)} onUse={(url) => void onSave(name, setImage(html, pick.path, { url }), t("已用上生成的配图"))} />}
    </div>
  );
}

function TextEditor({ initial, lossy, top, onCancel, onSave }: { initial: string; lossy: boolean; top: number; onCancel: () => void; onSave: (v: string) => void }) {
  const [v, setV] = useState(initial);
  return (
    <div className="absolute inset-x-2 z-30 flex flex-col gap-2 rounded-md border border-border-soft bg-surface p-2 shadow-pop" style={{ top }} data-wf-text-editor>
      <Textarea
        autoFocus
        value={v}
        rows={Math.min(6, Math.max(2, Math.ceil(v.length / 50)))}
        onChange={(e) => setV(e.target.value)}
        aria-label={t("改这段文字")}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onCancel();
          } else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            onSave(v);
          }
        }}
      />
      <div className="flex items-center justify-end gap-2">
        <span className="mr-auto text-micro text-ink-3">
          {t("回车保存，Shift+回车换行，Esc 放弃")}
          {lossy && <span className="block text-warn-fg">{t("保存后这段的加粗 / 强调会去掉")}</span>}
        </span>
        <Button variant="ghost" size="sm" onClick={onCancel}>
          {t("取消")}
        </Button>
        <Button size="sm" onClick={() => onSave(v)} disabled={!v.trim()} data-wf-text-save>
          {t("保存")}
        </Button>
      </div>
    </div>
  );
}

function AskAi({ top, what, onCancel, onSend }: { top: number; what: string; onCancel: () => void; onSend: (v: string) => void }) {
  const [v, setV] = useState("");
  return (
    <div className="absolute inset-x-2 z-30 flex flex-col gap-2 rounded-md border border-border-soft bg-surface p-2 shadow-pop" style={{ top }} data-wf-ai-ask>
      <Textarea
        autoFocus
        value={v}
        rows={2}
        onChange={(e) => setV(e.target.value)}
        aria-label={t("要 AI 怎么改{what}", { what })}
        placeholder={t("要 AI 怎么改{what}？例如：改成左图右文，加一个价格对比表", { what })}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onCancel();
          } else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && v.trim()) {
            e.preventDefault();
            onSend(v.trim());
          }
        }}
      />
      <div className="flex items-center justify-end gap-2">
        <span className="mr-auto text-micro text-ink-3">{t("交给右边的 AI，改好的作为提案让你对照")}</span>
        <Button variant="ghost" size="sm" onClick={onCancel}>
          {t("取消")}
        </Button>
        <Button size="sm" onClick={() => onSend(v.trim())} disabled={!v.trim()} data-wf-ai-send>
          <Sparkles />
          {t("交给 AI")}
        </Button>
      </div>
    </div>
  );
}

/** 生成配图（线稿画风，照 mastra wireframe-illustration）：描述默认取图位提示词；画法由人选（场景示意 / 界面示意）；比例按图位 */
function IllustrationDialog({ planId, pick, onClose, onUse }: { planId: string; pick: WfPick; onClose: () => void; onUse: (url: string) => void }) {
  const cap = useImageGenCapability(true);
  const gen = useImageGeneration();
  const [prompt, setPrompt] = useState(pick.prompt || pick.alt);
  const [kind, setKind] = useState<"draw" | "ui">("draw");
  const [activeIdx, setActiveIdx] = useState(-1);
  const aspect = pick.aspect ?? "4:3";
  const chosen = activeIdx >= 0 && gen.candidates[activeIdx]?.status === "done" ? (gen.candidates[activeIdx] as { image: { url: string } }).image : null;
  useEffect(() => {
    const first = gen.candidates.findIndex((c) => c.status === "done");
    if (activeIdx < 0 && first >= 0) setActiveIdx(first);
  }, [gen.candidates, activeIdx]);
  const run = () => {
    setActiveIdx(-1);
    void gen.generate({ prompt: prompt.trim(), aspect, style: "wireframe", wireframeKind: kind, ownerAssetId: planId }, 2);
  };
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent size="lg" data-wf-illustration>
        <DialogHeader>
          <DialogTitle>{t("生成配图")}</DialogTitle>
          <DialogDescription>{t("线框用的灰阶线稿：只示意这里放什么画面，正式的图在做页面时再换。")}</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">
          {cap.available === false ? (
            <NoImageGen canConfigure={cap.canConfigure} onNavigate={onClose} />
          ) : (
            <>
              <Textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={3} maxLength={1000} aria-label={t("画面描述")} placeholder={t("画面描述：这里要示意什么")} />
              <div className="flex flex-wrap items-center gap-3">
                <Segmented
                  aria-label={t("画法")}
                  value={kind}
                  onChange={setKind}
                  options={[
                    { value: "draw", label: t("场景示意") },
                    { value: "ui", label: t("界面示意") },
                  ]}
                />
                <span className="text-caption text-ink-3">{t("比例 {aspect}（按图位）", { aspect })}</span>
                <span className="min-w-0 flex-1" />
                <Button size="sm" variant={gen.candidates.length ? "secondary" : "primary"} onClick={run} disabled={!prompt.trim() || gen.busy || cap.available === null} data-wf-gen-run>
                  {gen.busy ? <Spinner className="size-3.5" /> : <Sparkles />}
                  {gen.candidates.length ? t("再生成") : t("生成")}
                </Button>
              </div>
              {gen.failure && (
                <p role="alert" className="m-0 text-caption text-err-fg">
                  {t("没生成出来：{error}", { error: gen.failure.message })}
                </p>
              )}
              {gen.candidates.length > 0 && <CandidateGrid candidates={gen.candidates} active={activeIdx} onActive={setActiveIdx} onRetry={(i) => void gen.retry(i)} aspect={aspect.replace(":", "/")} columns={2} />}
            </>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={onClose}>
            {t("取消")}
          </Button>
          <Button
            disabled={!chosen}
            onClick={() => {
              if (!chosen) return;
              onUse(chosen.url);
              onClose();
            }}
            data-wf-gen-use
          >
            {t("用这张")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
