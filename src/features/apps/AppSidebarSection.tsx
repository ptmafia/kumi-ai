import { useEffect, useState } from "react";
import { ChevronDown, ChevronUp, Compass, MoreHorizontal } from "lucide-react";
import type { PinnedApp } from "../../../shared/types";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { go } from "@/app/useRoute";
import type { Route } from "@/app/routes";
import { cn } from "@/lib/utils";
import { AppIcon } from "./AppIcon";
import { reorderRefs } from "./model";
import { t } from "@/lib/i18n";

/** 固定的应用最多直接显示几个（其余收进「更多」；收起的图标栏同样） */
export const PINNED_VISIBLE = 5;

const row =
  "relative flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-ui text-ink-2 outline-none transition-colors duration-fast ease-standard hover:bg-selected/60 hover:text-ink focus-visible:shadow-focus [&>svg]:size-4 [&>svg]:shrink-0";
const activeRow = "bg-selected font-medium text-ink hover:bg-selected before:absolute before:inset-y-2 before:-left-2.5 before:w-[3px] before:rounded-r-full before:bg-accent-ink";

/**
 * 侧边栏「应用」分组（spec 2026-10-06 §6）：每个人自己固定的应用（可拖动排序，⋯ 取消固定）+「探索应用」。
 * 「商店管理」只有平台管理员用，在「工作空间设置 → 商店管理」（feat/sidebar），不占主导航。
 * onReorder 收到排好序的 ref 列表。
 */
export function AppSidebarSection({
  pinned,
  route,
  onUnpin,
  onReorder,
}: {
  pinned: PinnedApp[];
  route: Route;
  onUnpin: (ref: PinnedApp["ref"]) => void;
  onReorder: (refs: PinnedApp["ref"][]) => void;
}) {
  const sorted = [...pinned].sort((a, b) => a.position - b.position);
  // 固定得多时只放前 PINNED_VISIBLE 个，其余收进「更多（n）」；当前打开的应用在收起的那部分里时直接展开
  const hiddenActive = (route.name === "app" || route.name === "appSettings") && sorted.findIndex((p) => p.ref === route.ref) >= PINNED_VISIBLE;
  const [expanded, setExpanded] = useState(hiddenActive);
  const overflow = sorted.length - PINNED_VISIBLE;
  useEffect(() => {
    if (hiddenActive) setExpanded(true);
  }, [hiddenActive]);
  const visible = overflow > 0 && !expanded ? sorted.slice(0, PINNED_VISIBLE) : sorted;
  const [dragging, setDragging] = useState<string | null>(null);
  const drop = (target: PinnedApp["ref"] | null) => {
    if (!dragging) return;
    const refs = sorted.map((p) => p.ref);
    const next = reorderRefs(refs, dragging as PinnedApp["ref"], target);
    if (next.join() !== refs.join()) onReorder(next);
  };
  return (
    <>
      <p className="m-0 px-2.5 pt-3 pb-1 text-micro text-ink-3">{t("nav::应用")}</p>
      <ul aria-label={t("固定的应用")} className="m-0 flex list-none flex-col gap-px p-0">
        {visible.map((p) => {
          const active = (route.name === "app" || route.name === "appSettings") && route.ref === p.ref;
          return (
            <li
              key={p.ref}
              draggable
              onDragStart={() => setDragging(p.ref)}
              onDragEnd={() => setDragging(null)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => drop(p.ref)}
              className={cn("group relative flex items-center", dragging === p.ref && "opacity-50")}
            >
              <button type="button" onClick={() => go({ name: "app", ref: p.ref })} aria-current={active ? "page" : undefined} className={cn(row, active && activeRow, "pr-8")}>
                <AppIcon name={p.name} iconUrl={p.iconUrl} />
                <span className="min-w-0 flex-1 truncate">{p.name}</span>
                {!p.available && <span className="shrink-0 text-micro text-ink-3">{p.unavailable === "offline" ? t("已停用") : t("不可用")}</span>}
              </button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("应用操作 · {name}", { name: p.name })}
                    className="absolute right-0.5 size-6 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"
                  >
                    <MoreHorizontal />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="w-40">
                  <DropdownMenuItem onSelect={() => onUnpin(p.ref)}>{t("从侧边栏取消固定")}</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </li>
          );
        })}
      </ul>
      {overflow > 0 &&
        (visible.length < sorted.length ? (
          <button type="button" aria-expanded={false} onClick={() => setExpanded(true)} className={cn(row, "text-ink-3")}>
            <ChevronDown />
            <span className="min-w-0 flex-1 truncate">{t("更多（{n}）", { n: overflow })}</span>
          </button>
        ) : (
          <button type="button" aria-expanded onClick={() => setExpanded(false)} className={cn(row, "text-ink-3")}>
            <ChevronUp />
            <span className="min-w-0 flex-1 truncate">{t("收起")}</span>
          </button>
        ))}
      {dragging && (
        // 拖到这里 = 放到最后
        <div aria-hidden className="h-2 rounded-md bg-selected/60" onDragOver={(e) => e.preventDefault()} onDrop={() => drop(null)} />
      )}
      <button type="button" onClick={() => go({ name: "apps", tab: "discover" })} aria-current={route.name === "apps" ? "page" : undefined} className={cn(row, route.name === "apps" && activeRow)}>
        <Compass />
        <span className="min-w-0 flex-1 truncate">{t("探索应用")}</span>
      </button>
    </>
  );
}
