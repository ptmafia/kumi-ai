import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { ImagePlus, Lock, Sparkles, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Segmented } from "@/components/ui/segmented";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { ImagePicker } from "@/features/images/ImagePicker";
import { Thumb } from "@/features/images/ImageTile";
import { CandidateGrid, NoImageGen } from "@/features/images/generate/CandidateGrid";
import { PEOPLE_HINT, submitOnEnter } from "@/features/images/generate/GenerateTab";
import { useImageGenCapability, useImageGeneration, type ImageRefInput } from "@/features/images/generate/useImageGeneration";
import { IMAGE_PROMPT_MAX, MAX_PRODUCT_IMAGES, nearestAspect } from "../../../../../shared/images-gen.ts";
import type { EditorSession } from "../editorHost";
import { describeImageTarget } from "./describe";
import { applyCandidate, canApply, canGenerate, leaveCard, showOnCanvas, undoApplied } from "./controller";

export type QuickImageTarget = { ptId: string; width: number; height: number };
type Picked = { assetId: string; url: string };

/** 卡片与选区、画布边缘的间距 */
const GAP = 12;

/**
 * 卡片放哪：不盖住选中的图（要在画布上看预览）——选区右边放得下放右边，其次左边、下边、上边；都放不下才放画布右上角。
 * 选区按焦点帧里元素的位置换算到画布容器坐标（帧按缩放比例缩放，帧内不滚动）。
 */
function placeCard(card: HTMLElement, host: HTMLElement, frameDevice: string, ptId: string): { left: number; top: number } {
  const box = host.getBoundingClientRect();
  // 窄屏时 AI 面板是盖在画布上的抽屉：开着时它占的那一段不能放卡片
  const drawer = document.querySelector<HTMLElement>("[data-lp-ai-drawer]");
  const dr = drawer && drawer.getClientRects().length ? drawer.getBoundingClientRect() : null;
  const usable = dr && dr.width > 0 && dr.left < box.right ? Math.max(0, dr.left - box.left) : box.width;
  const hr = { left: box.left, top: box.top, width: usable, height: box.height };
  const cw = card.offsetWidth;
  const ch = card.offsetHeight;
  const fallback = { left: Math.max(GAP, hr.width - cw - GAP), top: GAP };
  const frame = document.querySelector<HTMLIFrameElement>(`iframe[data-pt-frame="${frameDevice}"]`);
  const el = frame?.contentDocument?.querySelector(`[data-pt-id="${CSS.escape(ptId)}"]`);
  if (!frame || !el) return fallback;
  const fr = frame.getBoundingClientRect();
  const k = frame.clientWidth ? fr.width / frame.clientWidth : 1;
  const r = el.getBoundingClientRect();
  const sel = { left: fr.left + r.left * k - hr.left, top: fr.top + r.top * k - hr.top, right: fr.left + r.right * k - hr.left, bottom: fr.top + r.bottom * k - hr.top };
  const clampTop = (t: number) => Math.max(GAP, Math.min(t, hr.height - ch - GAP));
  const clampLeft = (l: number) => Math.max(GAP, Math.min(l, hr.width - cw - GAP));
  if (sel.right + GAP + cw <= hr.width - GAP) return { left: sel.right + GAP, top: clampTop(sel.top) };
  if (sel.left - GAP - cw >= GAP) return { left: sel.left - GAP - cw, top: clampTop(sel.top) };
  if (sel.bottom + GAP + ch <= hr.height - GAP) return { left: clampLeft(sel.left), top: sel.bottom + GAP };
  if (sel.top - GAP - ch >= GAP) return { left: clampLeft(sel.left), top: sel.top - GAP - ch };
  return fallback;
}

/**
 * 编辑器快捷出图（设计 §6，照 frontend-base V4QuickImageEdit）：选中图片 → 工具条「AI 生图」→ 这张卡片。
 *   输入：描述（默认取图位的 image prompt）、参考当前图（不是占位时）/ 从图片资产另选参考 / 最多 3 张商品图、张数 1–3、
 *        比例按图位实测取最近（1:1 / 4:3 / 3:4 / 16:9 / 9:16）、有设计规范时可用它的颜色；
 *   出图：后台任务逐张出来（每张已存进图片资产，标「AI 生成」）；
 *   预览：切换候选，画布上只换 src、去掉 srcset / sizes（包的瞬态预览，不改文档）；单格重试；
 *   应用：一笔改动（⌘Z 或提示里的「撤回」）；AI 正在改页面时锁定（能看不能生成 / 应用）。
 * 选区一变、按 Esc、点关闭都收起，并撤掉画布预览。
 */
export function QuickImageGen({
  session,
  target,
  pageId,
  designSpecId,
  locked,
  onClose,
  onPickFromLibrary,
}: {
  session: EditorSession;
  target: QuickImageTarget;
  pageId: string;
  designSpecId: string | null;
  /** 不能改页面（AI 在改、冲突待重载、只能看） */
  locked: boolean;
  onClose: () => void;
  /** 「从图片资产选」：转去原来的换图（要真人照片时） */
  onPickFromLibrary: () => void;
}) {
  const { handle } = session;
  const tick = useSyncExternalStore(session.tick.subscribe, session.tick.get);
  const cap = useImageGenCapability(true);
  const gen = useImageGeneration();
  // 目标在打开那一刻定下（选区一变整张卡收起），描述只算一次
  const [desc] = useState(() => describeImageTarget(handle.getHtml(), target.ptId));
  const [prompt, setPrompt] = useState(desc.defaultPrompt);
  const [useCurrent, setUseCurrent] = useState(!!desc.reference);
  const [reference, setReference] = useState<Picked | null>(null);
  const [products, setProducts] = useState<Picked[]>([]);
  const [picking, setPicking] = useState<"reference" | "product" | null>(null);
  const [count, setCount] = useState<"1" | "2" | "3">("3");
  const [useSpec, setUseSpec] = useState(!!designSpecId);
  const [active, setActive] = useState(-1);
  const [previewOff, setPreviewOff] = useState(false);
  const aspect = nearestAspect(target.width, target.height);
  const ids = { prompt: useId(), current: useId(), spec: useId() };
  const root = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  // 每次重画（选区、缩放、卡片内容高度变了）都重新摆一次；位置没变不触发更新
  useLayoutEffect(() => {
    const card = root.current;
    const host = card?.offsetParent as HTMLElement | null;
    if (!card || !host) return;
    const next = placeCard(card, host, handle.focusFrame(), target.ptId);
    setPos((cur) => (cur && Math.abs(cur.left - next.left) < 1 && Math.abs(cur.top - next.top) < 1 ? cur : next));
  });

  // 选区变了（点了别的元素、删掉了）：收起
  useEffect(() => {
    if (handle.selection() !== target.ptId) onClose();
  }, [tick]); // eslint-disable-line react-hooks/exhaustive-deps
  // 收起时撤掉画布预览
  useEffect(() => () => leaveCard(handle), [handle]);

  const proposed = gen.candidates.length > 0;
  const activeUrl = active >= 0 && gen.candidates[active]?.status === "done" ? (gen.candidates[active] as { image: { url: string } }).image.url : null;
  // 画布上显示哪一张：只走包的瞬态预览（不改文档、不进历史）
  useEffect(() => {
    if (!desc.imageId) return;
    setPreviewOff(showOnCanvas(handle, desc.imageId, activeUrl) === "unavailable");
  }, [activeUrl, handle, desc.imageId]);
  // 每一轮第一张出来时选上它（画布 / 底栏直接可用）；之后用户自己切（包括切回原图）不再改
  const autoPicked = useRef(false);
  useEffect(() => {
    if (gen.busy && !gen.candidates.some((c) => c.status === "done")) autoPicked.current = false;
    if (autoPicked.current) return;
    const first = gen.candidates.findIndex((c) => c.status === "done");
    if (first < 0) return;
    autoPicked.current = true;
    setActive(first);
  }, [gen.busy, gen.candidates]);

  const effectiveReference: ImageRefInput | null = reference ? { assetId: reference.assetId } : useCurrent ? desc.reference : null;
  const run = () => {
    if (!canGenerate({ prompt, busy: gen.busy, locked, imageId: desc.imageId })) return;
    setActive(-1);
    handle.clearPreview();
    void gen.generate(
      {
        prompt: prompt.trim(),
        aspect,
        reference: effectiveReference,
        products: products.map((p) => ({ assetId: p.assetId })),
        designSpecId: useSpec ? designSpecId : null,
        ownerAssetId: pageId,
      },
      Number(count),
    );
  };
  const apply = () => {
    if (!canApply({ url: activeUrl, locked }) || !desc.imageId || !activeUrl) return;
    const after = applyCandidate(handle, desc.imageId, activeUrl);
    toast.success(t("已换上新图"), {
      action: {
        label: t("撤回"),
        onClick: () => {
          if (undoApplied(handle, after) === "changed") toast.info(t("之后又改过了，用 ⌘Z 一步步撤回"));
        },
      },
    });
    onClose();
  };
  const back = () => {
    gen.reset();
    setActive(-1);
    handle.clearPreview();
  };

  const failureText =
    gen.failure?.code === "reference_unusable"
      ? t("这张图当不了参考图：换一张参考图，或不用参考图再试。")
      : gen.failure?.code === "product_image_unusable"
        ? t("有一张商品图用不了：去掉或换一张再试。")
        : gen.failure?.message;

  return (
    <div
      ref={root}
      role="dialog"
      aria-label={t("AI 生图")}
      data-quick-image-gen
      className={cn("absolute z-30 flex max-h-[calc(100%-24px)] w-[420px] max-w-[calc(100%-24px)] flex-col rounded-lg border border-border-soft bg-surface shadow-pop", (picking || !pos) && "invisible")}
      style={pos ?? { top: GAP, right: GAP }}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        // 不冒泡到画布：⌫ 删除选中元素、⌘Z 撤销都挂在 window 上
        e.stopPropagation();
        if (e.key === "Escape") onClose();
      }}
    >
      <div className="flex items-center gap-2 border-b border-divider px-3 py-2">
        <Sparkles className="size-4 text-accent-ink" aria-hidden />
        <span className="text-ui font-medium text-ink">{t("AI 生图")}</span>
        <span className="text-caption text-ink-3">{t("换掉选中的这张图")}</span>
        <Button variant="ghost" size="icon-sm" className="ml-auto" onClick={onClose} aria-label={t("关闭")}>
          <X />
        </Button>
      </div>
      <div className="flex min-h-0 flex-col gap-3 overflow-y-auto px-3 py-3">
        {locked && (
          <p role="status" className="m-0 flex items-start gap-1.5 rounded-md bg-warn-surface px-2.5 py-1.5 text-caption text-warn-fg">
            <Lock className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            {t("AI 正在改这个页面：等它改完再生成或换图。")}
          </p>
        )}
        {cap.available === null ? (
          <div className="flex justify-center py-6">
            <Spinner label={t("正在加载…")} />
          </div>
        ) : !cap.available ? (
          <NoImageGen canConfigure={cap.canConfigure} />
        ) : !desc.imageId ? (
          <p role="status" className="m-0 text-caption text-ink-2">
            {t("选中的元素里没有能直接换的图片（比如用背景图做的图），这里换不了；选中里面的图片再试。")}
          </p>
        ) : proposed ? (
          <>
            <Segmented
              aria-label={t("画布上显示")}
              value={String(active)}
              onChange={(v) => setActive(Number(v))}
              options={[
                { value: "-1", label: t("原图") },
                ...gen.candidates.map((c, i) => ({ value: String(i), label: c.status === "done" ? t("第 {n} 张", { n: i + 1 }) : c.status === "pending" ? t("第 {n} 张…", { n: i + 1 }) : t("第 {n} 张（没出来）", { n: i + 1 }) })),
              ]}
            />
            <CandidateGrid candidates={gen.candidates} active={active} onActive={setActive} onRetry={(i) => (i === active && setActive(-1), void gen.retry(i))} locked={locked} aspect={aspect.replace(":", "/")} />
            {previewOff && activeUrl && <p className="m-0 text-micro text-ink-3">{t("这个元素不能在画布上预览，看缩略图；应用后画布上就是它。")}</p>}
            {gen.candidates.some((c) => c.status === "done") && <p className="m-0 text-micro text-ink-3">{t("生成的图都已存进图片资产（来源「AI 生成」）。")}</p>}
          </>
        ) : (
          <>
            <label htmlFor={ids.prompt} className="sr-only">
              {t("想要什么样的图")}
            </label>
            <Textarea
              id={ids.prompt}
              autoFocus
              rows={4}
              value={prompt}
              maxLength={IMAGE_PROMPT_MAX}
              disabled={gen.busy}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => submitOnEnter(e, run)}
              placeholder={t("描述想要的画面：主体、场景、光线、构图，例如「浅金色背景上的精华瓶，柔和晨光，左侧留白」")}
              data-quick-image-prompt
            />
            <div className="flex flex-col gap-2">
              {desc.reference && !reference && (
                <label htmlFor={ids.current} className="flex items-center gap-1.5 text-caption text-ink-2">
                  <Checkbox id={ids.current} checked={useCurrent} onCheckedChange={(v) => setUseCurrent(!!v)} />
                  {t("参考当前图（沿用它的构图与氛围）")}
                </label>
              )}
              <div className="flex flex-wrap items-center gap-2">
                {reference ? (
                  <span className="inline-flex items-center gap-1.5 rounded-md border border-border-soft py-0.5 pr-0.5 pl-1 text-caption text-ink-2">
                    <Thumb src={reference.url} alt="" fit="cover" className="size-6 rounded-xs" />
                    {t("参考图")}
                    <Button variant="ghost" size="icon-sm" className="size-5" onClick={() => setReference(null)} aria-label={t("不用这张参考图")}>
                      <X className="size-3" />
                    </Button>
                  </span>
                ) : (
                  <Button variant="ghost" size="sm" onClick={() => setPicking("reference")} data-quick-image-pick-reference>
                    <ImagePlus />
                    {t("另选参考图")}
                  </Button>
                )}
                {products.map((p) => (
                  <span key={p.assetId} className="inline-flex items-center gap-1 rounded-md border border-border-soft py-0.5 pr-0.5 pl-1 text-caption text-ink-2">
                    <Thumb src={p.url} alt="" fit="cover" className="size-6 rounded-xs" />
                    <Button variant="ghost" size="icon-sm" className="size-5" onClick={() => setProducts((l) => l.filter((x) => x.assetId !== p.assetId))} aria-label={t("去掉这张商品图")}>
                      <X className="size-3" />
                    </Button>
                  </span>
                ))}
                {products.length < MAX_PRODUCT_IMAGES && (
                  <Button variant="ghost" size="sm" onClick={() => setPicking("product")} data-quick-image-pick-product>
                    <ImagePlus />
                    {products.length ? t("再加商品图") : t("加商品图")}
                  </Button>
                )}
              </div>
              {products.length > 0 && <p className="m-0 text-micro text-ink-3">{t("商品图会原样放进画面（形状、颜色、标签都不改），只换背景、道具和光线。")}</p>}
              {designSpecId && (
                <label htmlFor={ids.spec} className="flex items-center gap-1.5 text-caption text-ink-2">
                  <Checkbox id={ids.spec} checked={useSpec} onCheckedChange={(v) => setUseSpec(!!v)} />
                  {t("用设计规范的颜色")}
                </label>
              )}
            </div>
            <p className="m-0 text-micro text-ink-3">
              {PEOPLE_HINT()}{" "}
              <Button variant="link" size="sm" className="text-micro" onClick={onPickFromLibrary}>
                {t("从图片资产选")}
              </Button>
            </p>
            {failureText && (
              <p role="alert" className="m-0 rounded-md bg-err-surface px-2.5 py-1.5 text-caption text-err-fg">
                {failureText}
              </p>
            )}
          </>
        )}
      </div>
      {cap.available && desc.imageId && (
        <div className="flex items-center gap-2 border-t border-divider px-3 py-2">
          {proposed ? (
            <>
              <Button variant="ghost" size="sm" onClick={back} disabled={gen.busy}>
                {t("改描述重来")}
              </Button>
              <span className="ml-auto text-micro text-ink-3">{gen.busy ? t("正在生成，出来一张显示一张…") : ""}</span>
              <Button size="sm" onClick={apply} disabled={!canApply({ url: activeUrl, locked })} data-quick-image-apply>
                {t("用这张")}
              </Button>
            </>
          ) : (
            <>
              <span className="text-micro text-ink-3">{t("比例 {aspect}（按图位）", { aspect })}</span>
              <span className="ml-auto" />
              <Segmented
                aria-label={t("出几张")}
                value={count}
                onChange={setCount}
                options={[
                  { value: "1", label: "1" },
                  { value: "2", label: "2" },
                  { value: "3", label: "3" },
                ]}
              />
              <Button size="sm" onClick={run} disabled={!canGenerate({ prompt, busy: gen.busy, locked, imageId: desc.imageId })} data-quick-image-run>
                {gen.busy ? <Spinner className="size-3.5" /> : <Sparkles />}
                {t("生成 {n} 张", { n: Number(count) })}
              </Button>
            </>
          )}
        </div>
      )}
      <ImagePicker
        open={!!picking}
        onClose={() => setPicking(null)}
        title={picking === "product" ? t("选商品图") : t("选参考图")}
        description={picking === "product" ? t("选商品本身的照片（白底或干净背景最好）；它会原样出现在新图里。") : t("新图会借这张图的氛围、光线和构图，不照搬里面的东西。")}
        generate={{ ownerAssetId: pageId }}
        onPick={(img) => {
          const p = { assetId: img.assetId, url: img.url };
          if (picking === "product") setProducts((l) => (l.some((x) => x.assetId === p.assetId) ? l : [...l, p].slice(0, MAX_PRODUCT_IMAGES)));
          else setReference(p);
        }}
      />
    </div>
  );
}
