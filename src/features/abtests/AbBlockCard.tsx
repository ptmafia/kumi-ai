import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Eye, EyeOff, RotateCcw, SquareSplitHorizontal } from "lucide-react";
import type { LpEditorHandle } from "@ptengine/lp-editor";
import type { AbChangedBlock } from "../../../shared/abtests/api.ts";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { blockHtml, blockIn } from "./dom";
import { changeLabel } from "./model";

/**
 * 检视面板顶上的一小块（选中的元素在被版本 B 改过的块里时；静态稿 p3-01 右栏）：
 *   版本 B 里——「B 改了 · 这块和原版不同」+「和原版对照」（画布上临时显示原版的这一块，不改文档）+「还原成原版」（一步可撤回的编辑）；
 *   原版里——「B 有另一版：在原版里改这块，版本 B 不会跟着变」（就地说明，免得以为两版一起变）。
 * baseline：建测试时线上版本的源（对照组）。
 */
export function AbBlockCard({ handle, view, changes, editable, baseline }: { handle: LpEditorHandle; view: "b" | "original"; changes: readonly AbChangedBlock[]; editable: boolean; baseline: () => Promise<string | null> }) {
  const target = handle.selection();
  const block = target ? blockIn(handle.frame(handle.focusFrame())?.document, target, new Set(handle.layerItems().map((i) => i.ptId))) : null;
  const c = block ? changes.find((x) => x.id === block) : undefined;
  const [comparing, setComparing] = useState<string | null>(null);
  // 换了选中的块、文档变了（编辑器会自己撤掉预览）：对照状态跟着清掉
  const previewing = handle.previewState().active ? handle.previewState().ptId : null;
  useEffect(() => {
    if (comparing && previewing !== comparing) setComparing(null);
  }, [previewing, comparing]);
  // 卸载（取消选中、关掉检视面板）时撤掉自己开的对照（快捷出图的预览不碰）
  const mine = useRef<string | null>(null);
  mine.current = comparing;
  useEffect(
    () => () => {
      if (mine.current && handle.previewState().ptId === mine.current) handle.clearPreview();
    },
    [handle],
  );
  if (!c || !block) return null;
  if (view === "original") {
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
  const original = async () => {
    const src = await baseline();
    const html = src ? blockHtml(src, block) : null;
    if (!html) toast.error(t("没取到原版的这一块"));
    return html;
  };
  const compare = async () => {
    if (comparing) {
      handle.clearPreview();
      return setComparing(null);
    }
    const html = await original();
    if (!html) return;
    handle.previewReplace(block, html);
    setComparing(block);
  };
  const revert = async () => {
    const html = await original();
    if (!html) return;
    handle.clearPreview();
    setComparing(null);
    handle.applyOps([{ op: "replace", id: block, html }]);
    toast.success(t("这块已还原成原版"), { description: t("⌘Z 能撤回") });
  };
  const modified = c.change === "modified";
  return (
    <Shell title={changeLabel(c, "b")} name={c.name}>
      <p className="m-0 text-micro text-ink-3">
        {c.change === "added" ? t("这块只在版本 B 里有；原版没有它。") : c.change === "moved" ? t("这块在版本 B 里换了位置，内容和原版一样。") : t("这块和原版不同；发布时只把改过的块变成改动清单。")}
      </p>
      {modified && (
        <div className="flex flex-wrap gap-1.5">
          <Button size="sm" variant="secondary" aria-pressed={!!comparing} onClick={() => void compare()} data-abtest-compare>
            {comparing ? <EyeOff /> : <Eye />}
            {comparing ? t("看版本 B") : t("和原版对照")}
          </Button>
          {editable && (
            <Button size="sm" variant="secondary" onClick={() => void revert()} data-abtest-revert>
              <RotateCcw />
              {t("还原成原版")}
            </Button>
          )}
        </div>
      )}
      {comparing && <p className="m-0 text-micro text-accent-ink" role="status">{t("画布上临时显示的是原版的这一块，没有改动版本 B。")}</p>}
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
