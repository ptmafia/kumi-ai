import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Copy, Image, MoreHorizontal, MousePointerClick, Paintbrush, PencilLine, Settings2, Sparkles, Trash2, Wand2 } from "lucide-react";
import type { LpEditorHandle, ToolbarSlotContext } from "@ptengine/lp-editor";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { kindLabel, selectionActions, VIEW_ACTIONS, type HostActions } from "./actions";

const ICONS: Record<string, typeof Copy> = {
  edit: PencilLine,
  ai: Sparkles,
  "replace-image": Image,
  "ai-image": Sparkles,
  style: Paintbrush,
  animation: Wand2,
  action: MousePointerClick,
  settings: Settings2,
};

/** 条高 32 + 间距 8：放在选区上方（不盖帧栏）；放不下时放到选区下方 */
const GAP = 8;

/**
 * 选区浮动工具条（uiSlots.toolbar，静态稿 06 的「B · Aa · 颜色 · 链接 · AI 改文案 · ⋯」）：元素名、常用动作（编辑文字 / AI 改文案 / 替换图片 /
 * 样式 / 动画 / 点击动作 / 设置）、「⋯」里是结构动作（上移下移区块、选上一层、层级、组合解组、保存到组件库、副本、删除）。
 * 包把槽节点挂在选区左上角；这里按选区外框摆到上方并钳在画布内。
 */
export function Toolbar({ handle, ctx, host, locked, extra }: { handle: LpEditorHandle; ctx: ToolbarSlotContext; host: HostActions; locked: boolean; /** 宿主加在「⋯」前面的按钮（A/B 测试版本 B 里选中改过的块时：对照线上版本 / 还原） */ extra?: ReactNode }) {
  const bar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = bar.current;
    const overlay = el?.closest("[data-pt-slot]")?.parentElement;
    if (!el || !overlay) return;
    const { anchor } = ctx;
    const h = el.offsetHeight;
    const w = el.offsetWidth;
    // 不盖帧栏：放在选区上方但不高过焦点帧的上沿；上方放不下就放到选区下方；下方也放不下（选区很高）就放在选区里靠上
    const frame = overlay.parentElement?.querySelector<HTMLIFrameElement>(`iframe[data-pt-frame="${handle.focusFrame()}"]`);
    const frameTop = frame ? frame.getBoundingClientRect().top - overlay.getBoundingClientRect().top : 0;
    const minTop = Math.max(4, frameTop);
    const top = anchor.y - h - GAP >= minTop ? -h - GAP : anchor.y + anchor.height + GAP + h <= overlay.clientHeight - 4 ? anchor.height + GAP : Math.max(minTop - anchor.y, GAP);
    // 水平：以选区可见部分的左缘对齐，整条钳在画布内
    const maxLeft = overlay.clientWidth - w - 4;
    const left = Math.min(Math.max(anchor.x, 4), Math.max(4, maxLeft));
    el.style.top = `${top}px`;
    el.style.left = `${left - anchor.x}px`;
  });
  const { primary, more, infos } = selectionActions(handle, host);
  // 画布窄（检视面板、页面检查都开着）时只留图标，整条放得下
  const overlay = bar.current?.closest("[data-pt-slot]")?.parentElement ?? null;
  const tight = !!overlay && overlay.clientWidth < 480;
  const info = infos[0];
  if (!info) return null;
  const name = infos.length > 1 ? t("已选 {n} 个", { n: infos.length }) : info.name || kindLabel(info.kind);
  const danger = more.filter((a) => a.danger);
  const rest = more.filter((a) => !a.danger);
  return (
    <div
      ref={bar}
      role="toolbar"
      aria-label={t("元素工具条")}
      data-lp-toolbar
      onPointerDown={(e) => e.stopPropagation()}
      className="absolute flex h-8 items-center gap-0.5 rounded-md border border-border-soft bg-surface px-1 whitespace-nowrap shadow-pop"
    >
      {!tight && (
        <span className="max-w-[160px] truncate px-1.5 text-micro text-ink-3" title={name}>
          {name}
        </span>
      )}
      {primary.map((a) => {
        const Icon = ICONS[a.key] ?? Settings2;
        const ai = a.key === "ai" || a.key === "ai-image";
        return (
          <Button
            key={a.key}
            variant="ghost"
            size="sm"
            className={cn("h-7 px-1.5", ai && "text-accent-ink")}
            disabled={locked && !VIEW_ACTIONS.has(a.key)}
            // AI 生图带上选区外框的宽高（按图位取最近的比例）
            onClick={a.key === "ai-image" ? () => host.aiImage(info, { width: ctx.anchor.width, height: ctx.anchor.height }) : a.run}
            data-lp-tool={a.key}
            title={a.label}
          >
            <Icon className="size-3.5" />
            {/* 窄条：只有 AI 改文案 / AI 生图、编辑文字带字，其余只给图标（悬停与读屏有名字） */}
            {!tight && (ai || a.key === "edit") ? a.label : <span className="sr-only">{a.label}</span>}
          </Button>
        );
      })}
      {extra}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" className="size-7" aria-label={t("更多操作")} title={t("更多操作")} disabled={locked} data-lp-tool="more">
            <MoreHorizontal className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-48">
          {rest.map((a) => (
            <DropdownMenuItem key={a.key} disabled={a.disabled} onSelect={a.run} data-lp-more={a.key}>
              {a.key === "duplicate" && <Copy />}
              <span className="flex-1">{a.label}</span>
              {a.shortcut && <DropdownMenuShortcut>{a.shortcut}</DropdownMenuShortcut>}
            </DropdownMenuItem>
          ))}
          {danger.length > 0 && <DropdownMenuSeparator />}
          {danger.map((a) => (
            <DropdownMenuItem key={a.key} variant="destructive" onSelect={a.run} data-lp-more={a.key}>
              <Trash2 />
              <span className="flex-1">{a.label}</span>
              {a.shortcut && <DropdownMenuShortcut>{a.shortcut}</DropdownMenuShortcut>}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
