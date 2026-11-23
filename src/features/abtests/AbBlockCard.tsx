import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { Eye, EyeOff, RotateCcw, SquareSplitHorizontal } from "lucide-react";
import type { LpEditorHandle } from "@ptengine/lp-editor";
import type { AbChangedBlock } from "../../../shared/abtests/api.ts";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { blockHtml, blockIn } from "./dom";
import { changeLabel } from "./model";

type Props = {
  handle: LpEditorHandle;
  view: "b" | "original";
  changes: readonly AbChangedBlock[];
  /** 能改版本 B（测试是草稿、没被锁住） */
  editable: boolean;
  /** 建测试时的线上版本（对照组）的源 */
  baseline: () => Promise<string | null>;
  /** 原版现在的草稿（这一块在草稿里也改过时多一句说明）；没有为 null */
  originalDraft: string | null;
  /** 测试进入发布了：测试中的块两个版本都锁定（Task 23） */
  live?: boolean;
  /** 能改原版（测试进行中时，草稿里这块和线上不同可以「还原成线上版本」） */
  originalEditable?: boolean;
};

/**
 * 选中的元素所在的、被版本 B 改过的块与它的两个动作（检视面板小卡与浮动工具条共用；Task 20 评审 I3 / I4）：
 *   对照——画布上临时显示线上版本（对照组）的这一块（previewReplace，不改文档；是不是正在对照以编辑器的预览状态为准）；
 *   还原——把这一块换回线上版本（一步 replace，⌘Z 能撤回）。
 */
// 编辑器的临时预览（previewReplace / clearPreview）不发任何事件：对照开关一变就通知用到它的地方（工具条与检视面板小卡）重新读预览状态
let previewSeq = 0;
const previewListeners = new Set<() => void>();
const previewChanged = () => {
  previewSeq += 1;
  for (const f of [...previewListeners]) f();
};
const subscribePreview = (f: () => void) => (previewListeners.add(f), () => void previewListeners.delete(f));
const previewVersion = () => previewSeq;

export function useAbBlock({ handle, view, changes, baseline }: Pick<Props, "handle" | "view" | "changes" | "baseline">) {
  useSyncExternalStore(subscribePreview, previewVersion);
  const target = handle.selection();
  const block = target ? blockIn(handle.frame(handle.focusFrame())?.document, target, new Set(handle.layerItems().map((i) => i.ptId))) : null;
  const c = block ? changes.find((x) => x.id === block) : undefined;
  const ps = handle.previewState();
  const comparing = !!block && ps.active && ps.ptId === block;
  const live = async () => {
    const src = await baseline();
    const html = src && block ? blockHtml(src, block) : null;
    if (!html) toast.error(t("没取到线上版本（对照组）的这一块"));
    return html;
  };
  const compare = async () => {
    if (!block) return;
    if (comparing) return void (handle.clearPreview(), previewChanged());
    const html = await live();
    if (html) handle.previewReplace(block, html);
    previewChanged();
  };
  const revert = async () => {
    if (!block) return;
    const html = await live();
    if (!html) return;
    handle.clearPreview();
    previewChanged();
    handle.applyOps([{ op: "replace", id: block, html }]);
    toast.success(t("这块已还原成线上版本（对照组）"), { description: t("⌘Z 能撤回") });
  };
  return { block, change: c, comparing, compare, revert, canCompare: view === "b" && c?.change === "modified" };
}

/** 浮动工具条上的两个按钮（版本 B 里选中改过的块时） */
export function AbToolbarActions(p: Props) {
  const b = useAbBlock(p);
  if (!b.canCompare) return null;
  return (
    <>
      <span aria-hidden className="mx-0.5 h-4 w-px bg-divider" />
      <Button variant="ghost" size="sm" className="h-7 px-1.5 text-accent-ink" aria-pressed={b.comparing} onClick={() => void b.compare()} title={t("画布上临时显示线上版本（对照组）的这一块，不改版本 B")} data-abtest-tool="compare">
        {b.comparing ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
        {b.comparing ? t("看版本 B") : t("对照线上版本")}
      </Button>
      {p.editable && (
        <Button variant="ghost" size="sm" className="h-7 px-1.5" onClick={() => void b.revert()} title={t("把这块换回线上版本（对照组），⌘Z 能撤回")} data-abtest-tool="revert">
          <RotateCcw className="size-3.5" />
          <span className="sr-only">{t("还原成线上版本")}</span>
        </Button>
      )}
    </>
  );
}

/**
 * 检视面板顶上的一小块（选中的元素在被版本 B 改过的块里时；静态稿 p3-01 右栏）：
 *   版本 B 里——「B 改了」+ 对照 / 还原（同浮动工具条）；这块在原版草稿里也改过（还没发布）时说明测试比的是线上版本；
 *   原版里——「B 有另一版：在原版里改这块，版本 B 不会跟着变」（就地说明，免得以为两版一起变）。
 */
export function AbBlockCard(p: Props) {
  const b = useAbBlock(p);
  const { handle, view } = p;
  // 卸载（取消选中、关掉检视面板）时撤掉自己开的对照（快捷出图的预览不碰）
  const mine = useRef<string | null>(null);
  mine.current = b.comparing ? b.block : null;
  useEffect(
    () => () => {
      if (mine.current && handle.previewState().ptId === mine.current) (handle.clearPreview(), previewChanged());
    },
    [handle],
  );
  // 原版草稿里这一块是不是也改过（与线上版本比）
  const [draftChanged, setDraftChanged] = useState(false);
  const changeKind = b.change?.change;
  useEffect(() => {
    let live = true;
    setDraftChanged(false);
    if (!(view === "b" || (p.live && changeKind !== "added")) || !b.block || !p.originalDraft || (view === "b" && changeKind !== "modified")) return;
    const id = b.block;
    const draft = p.originalDraft;
    void p.baseline().then((src) => {
      if (!live || !src) return;
      const a = blockHtml(src, id);
      const d = blockHtml(draft, id);
      setDraftChanged(!!a && !!d && a !== d);
    });
    return () => void (live = false);
  }, [view, b.block, changeKind, p.originalDraft, p.live]); // eslint-disable-line react-hooks/exhaustive-deps
  const c = b.change;
  if (!c || !b.block) return null;
  if (view === "original") {
    // 测试进行中：测试中的块（改了 / 删了 / 挪了）两个版本都锁定
    if (p.live && c.change !== "added")
      return (
        <Shell title={t("测试中 · 停止或推全后可改")} name={c.name}>
          <p className="m-0 text-micro text-ink-3">{t("这块正在 A/B 测试中，两个版本都锁定：改了会让两个版本比的不再是同一件事。停止或推全之后再改；没在测试中的块照常改，发布后两个版本一起变。")}</p>
          {draftChanged && (
            <>
              <p className="m-0 text-micro text-warn-fg" data-abtest-draft-changed>
                {t("草稿里这块和线上版本不一样（测试开始前改的）：要发布新版本，先把它还原成线上版本。")}
              </p>
              {p.originalEditable && (
                <Button size="sm" variant="secondary" className="self-start" onClick={() => void b.revert()} data-abtest-revert-original>
                  <RotateCcw />
                  {t("还原成线上版本")}
                </Button>
              )}
            </>
          )}
        </Shell>
      );
    // 只挪了位置的块内容跟着原版走，不用提醒；新增的块原版里没有
    if (c.change !== "modified" && c.change !== "removed") return null;
    return (
      <Shell title={changeLabel(c, "original")} name={c.name}>
        <p className="m-0 text-micro text-ink-3">
          {c.change === "removed" ? t("版本 B 里删掉了这块：测试时看版本 B 的访客看不到它。") : t("版本 B 里这块是另一版：在原版里改它，版本 B 不会跟着变。没被 B 改过的块两版一起变。")}
        </p>
      </Shell>
    );
  }
  return (
    <Shell title={changeLabel(c, "b")} name={c.name}>
      <p className="m-0 text-micro text-ink-3">
        {c.change === "added" ? t("这块只在版本 B 里有；线上版本（对照组）没有它。") : c.change === "moved" ? t("这块在版本 B 里换了位置，内容和线上版本（对照组）一样。") : t("这块和线上版本（对照组）不同；发布时只把改过的块变成改动清单。")}
      </p>
      {draftChanged && (
        <p className="m-0 text-micro text-warn-fg" data-abtest-draft-changed>
          {t("原版草稿里这块也改过（还没发布）：测试比的是线上版本，草稿里的改动不进测试。")}
        </p>
      )}
      {b.canCompare && (
        <div className="flex flex-wrap gap-1.5">
          <Button size="sm" variant="secondary" aria-pressed={b.comparing} onClick={() => void b.compare()} data-abtest-compare>
            {b.comparing ? <EyeOff /> : <Eye />}
            {b.comparing ? t("看版本 B") : t("看线上版本（对照组）")}
          </Button>
          {p.editable && (
            <Button size="sm" variant="secondary" onClick={() => void b.revert()} data-abtest-revert>
              <RotateCcw />
              {t("还原成线上版本")}
            </Button>
          )}
        </div>
      )}
      {b.comparing && (
        <p className="m-0 text-micro text-accent-ink" role="status">
          {t("画布上临时显示的是线上版本（对照组）的这一块，没有改动版本 B。")}
        </p>
      )}
    </Shell>
  );
}

function Shell({ title, name, children }: { title: string; name: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="m-3 mb-1 flex flex-col gap-2 rounded-lg border border-accent-ink/30 bg-accent-soft/40 p-3" data-abtest-block-card>
      <div className="flex min-w-0 items-center gap-1.5">
        <SquareSplitHorizontal aria-hidden className="size-3.5 shrink-0 text-accent-ink" />
        <h2 className="m-0 shrink-0 text-caption font-medium text-accent-ink">{title}</h2>
        {name && <span className="min-w-0 truncate text-micro text-ink-3">{name}</span>}
      </div>
      {children}
    </section>
  );
}
