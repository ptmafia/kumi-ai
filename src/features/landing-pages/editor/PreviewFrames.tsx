import { useState } from "react";
import { Plus, X } from "lucide-react";
import type { LpEditorHandle } from "@ptengine/lp-editor";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { t } from "@/lib/i18n";

/** 常用视口：平板竖 / 平板横 / 小笔记本 / 笔记本 */
const PRESETS = [768, 1024, 1280, 1440];
export const PREVIEW_MIN = 320;
export const PREVIEW_MAX = 2560;

/** 当前预览帧的宽度（按显示顺序）：存进落地页设置，下次打开照样摆出来 */
export const previewWidths = (handle: LpEditorHandle | null): number[] => handle?.previewFrames().frames.map((f) => f.width) ?? [];

/** 打开编辑器时按设置摆出预览帧（已经有的不重复加） */
export function restorePreviewFrames(handle: LpEditorHandle, widths: number[]) {
  if (handle.previewFrames().frames.length) return;
  for (const w of widths.slice(0, 3)) handle.addPreviewFrame(w);
}

/**
 * 顶栏「＋ 画布」（静态稿 06）：在编辑帧右边追加只读的预览帧，看页面在别的宽度下的样子（最多 3 个；宽度落在 768 以下显示手机版式，
 * 以上显示 PC 版式，由编辑器按文档断点定）。帧上自带 × 可以关；这里也列出来可以关。
 */
export function PreviewFramesButton({ handle, widths, onChange, compact }: { handle: LpEditorHandle; widths: number[]; onChange: (w: number[]) => void; compact: boolean }) {
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState("");
  const view = handle.previewFrames();
  const full = view.frames.length >= view.max;
  const add = (w: number) => {
    if (handle.addPreviewFrame(w)) onChange(previewWidths(handle));
  };
  const customWidth = Number(custom);
  const customOk = Number.isInteger(customWidth) && customWidth >= PREVIEW_MIN && customWidth <= PREVIEW_MAX;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size={compact ? "icon-sm" : "sm"} aria-label={t("添加预览画布")} title={t("添加预览画布")} data-lp-add-canvas>
          <Plus />
          {!compact && t("画布")}
          {widths.length > 0 && <span className="text-micro text-ink-3 tabular-nums">{widths.length}</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72" data-lp-preview-frames>
        <p className="m-0 text-ui font-medium text-ink">{t("预览画布")}</p>
        <p className="mt-1 mb-3 text-caption text-ink-3">{t("在右边加一块只读画布，看页面在别的宽度下的样子。最多 3 块。")}</p>
        <div className="flex flex-wrap gap-1.5">
          {PRESETS.map((w) => (
            <Button key={w} variant="secondary" size="sm" disabled={full} onClick={() => add(w)} data-lp-preview-add={w}>
              {w}
            </Button>
          ))}
        </div>
        <form
          className="mt-2 flex items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (customOk) {
              add(customWidth);
              setCustom("");
            }
          }}
        >
          <Input value={custom} onChange={(e) => setCustom(e.target.value.replace(/\D/g, ""))} inputMode="numeric" placeholder={t("其他宽度（{min}–{max}）", { min: PREVIEW_MIN, max: PREVIEW_MAX })} aria-label={t("画布宽度")} className="h-7" />
          <Button type="submit" variant="secondary" size="sm" disabled={full || !customOk}>
            {t("添加")}
          </Button>
        </form>
        {view.frames.length > 0 && (
          <ul className="m-0 mt-3 flex list-none flex-col gap-1 border-t border-divider p-0 pt-2">
            {view.frames.map((f) => (
              <li key={f.id} className="flex items-center gap-2 text-caption text-ink-2">
                <span className="flex-1 tabular-nums">
                  {f.width} · {f.side === "pc" ? t("PC 版式") : t("手机版式")}
                </span>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t("关掉这块画布")}
                  onClick={() => {
                    handle.removePreviewFrame(f.id);
                    onChange(previewWidths(handle));
                  }}
                >
                  <X />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
}
