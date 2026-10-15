import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ChevronDown, ChevronUp, Compass, MoreHorizontal } from "lucide-react";
import type { PinnedApp } from "../../../shared/types";
import { Button } from "@/components/ui/button";
import { go } from "@/app/useRoute";
import type { Route } from "@/app/routes";
import { cn } from "@/lib/utils";
import { AppIcon } from "./AppIcon";
import { AppItemMenu } from "./AppItemMenu";
import { appRouteRef, isMenuKey, pinnedInfo, type AppMenuInfo } from "./appMenu";
import { reorderRefs } from "./model";
import { t } from "@/lib/i18n";
import { useRovingFocus } from "@/lib/useRovingFocus";

/** 固定的应用最多直接显示几个（其余收进「更多」；收起的图标栏同样） */
export const PINNED_VISIBLE = 5;

const row =
  "relative flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-ui text-ink-2 outline-none transition-colors duration-fast ease-standard hover:bg-selected/60 hover:text-ink focus-visible:shadow-focus [&>svg]:size-4 [&>svg]:shrink-0";
const activeRow = "bg-selected font-medium text-ink hover:bg-selected before:absolute before:inset-y-2 before:-left-2.5 before:w-[3px] before:rounded-r-full before:bg-accent-ink";

/**
 * 一个应用条目：点名字打开应用；⋯（悬停、获得焦点、菜单开着时出现；触屏一直在）、右键、Shift+F10 / 菜单键打开同一个菜单
 * （docs/ui-patterns.md「侧边栏应用菜单」）。temp：没固定、正在看的应用临时出现在这里（虚线框 +「正在查看」），离开就消失。
 */
export function AppNavRow({
  app,
  active,
  temp = false,
  canEditWorkspace,
  onPin,
  roving,
}: {
  app: AppMenuInfo;
  active: boolean;
  temp?: boolean;
  canEditWorkspace: boolean;
  onPin: (pinned: boolean) => void;
  /** 应用列表只占一个 Tab 位（界面扫描 I4）：↑↓ 在应用之间移动；⋯ 不进 Tab 顺序，用 Shift+F10 / 菜单键打开 */
  roving?: ReturnType<ReturnType<typeof useRovingFocus>["itemProps"]>;
}) {
  const [open, setOpen] = useState(false);
  // 从条目本身打开（右键、键盘）时，关闭后焦点回到条目
  const fromRow = useRef(false);
  const button = useRef<HTMLButtonElement>(null);
  const openFromRow = () => {
    fromRow.current = true;
    setOpen(true);
  };
  return (
    <>
      <button
        ref={button}
        type="button"
        {...roving}
        onClick={() => go({ name: "app", ref: app.ref })}
        onContextMenu={(e) => {
          e.preventDefault();
          openFromRow();
        }}
        onKeyDown={(e: KeyboardEvent<HTMLButtonElement>) => {
          // → 移到这一项的 ⋯（不进 Tab 顺序），← 回来
          if (e.key === "ArrowRight" && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
            e.preventDefault();
            return void button.current?.parentElement?.querySelector<HTMLButtonElement>("[data-app-row-menu]")?.focus();
          }
          if (!isMenuKey(e)) return roving?.onKeyDown(e);
          e.preventDefault();
          openFromRow();
        }}
        aria-current={active ? "page" : undefined}
        aria-keyshortcuts="Shift+F10 ContextMenu"
        className={cn(row, active && activeRow, temp && "border border-dashed border-ink-4/50", "pr-8")}
      >
        <AppIcon name={app.name} iconUrl={app.iconUrl} />
        <span className="min-w-0 flex-1 truncate">{app.name}</span>
        {temp && <span className="shrink-0 text-micro font-normal text-ink-3">{t("正在查看")}</span>}
        {!app.available && <span className="shrink-0 text-micro text-ink-3">{app.unavailable === "offline" ? t("已停用") : t("不可用")}</span>}
      </button>
      <AppItemMenu
        app={app}
        canEditWorkspace={canEditWorkspace}
        open={open}
        onOpenChange={setOpen}
        onPin={onPin}
        returnFocus={() => {
          const r = fromRow.current;
          fromRow.current = false;
          return r ? button.current : null;
        }}
      >
        <Button
          variant="ghost"
          size="icon-sm"
          tabIndex={roving ? -1 : undefined}
          data-app-row-menu
          onKeyDown={(e) => {
            if (e.key !== "ArrowLeft") return;
            e.preventDefault();
            button.current?.focus();
          }}
          aria-label={t("应用操作 · {name}", { name: app.name })}
          className="absolute right-0.5 size-6 opacity-0 transition-opacity duration-fast group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 data-[state=open]:bg-surface data-[state=open]:opacity-100 data-[state=open]:ring-1 data-[state=open]:ring-border-strong motion-reduce:transition-none [@media(hover:none)]:opacity-100"
        >
          <MoreHorizontal />
        </Button>
      </AppItemMenu>
    </>
  );
}

/**
 * 侧边栏「应用」分组（spec 2026-10-06 §6）：每个人自己固定的应用（可拖动排序）+ 正在看的未固定应用（临时条目）+「探索应用」。
 * 每个条目都有同一个 ⋯ 菜单（AppItemMenu）。「商店管理」只有平台管理员用，在「工作空间设置 → 商店管理」（feat/sidebar），不占主导航。
 * current：应用页登记的当前应用（appMenu.ts 的 useCurrentApp），没固定时用它显示临时条目。onReorder 收到排好序的 ref 列表。
 */
export function AppSidebarSection({
  pinned,
  route,
  current = null,
  canEditWorkspace = true,
  onPin,
  onUnpin,
  onReorder,
}: {
  pinned: PinnedApp[];
  route: Route;
  current?: AppMenuInfo | null;
  canEditWorkspace?: boolean;
  onPin: (ref: PinnedApp["ref"]) => void;
  onUnpin: (ref: PinnedApp["ref"]) => void;
  onReorder: (refs: PinnedApp["ref"][]) => void;
}) {
  const sorted = [...pinned].sort((a, b) => a.position - b.position);
  // 固定得多时只放前 PINNED_VISIBLE 个，其余收进「更多（n）」；当前打开的应用在收起的那部分里时直接展开
  const openRef = appRouteRef(route);
  const hiddenActive = !!openRef && sorted.findIndex((p) => p.ref === openRef) >= PINNED_VISIBLE;
  const [expanded, setExpanded] = useState(hiddenActive);
  const overflow = sorted.length - PINNED_VISIBLE;
  useEffect(() => {
    if (hiddenActive) setExpanded(true);
  }, [hiddenActive]);
  const visible = overflow > 0 && !expanded ? sorted.slice(0, PINNED_VISIBLE) : sorted;
  // 正在看的应用没固定：临时出现在固定的应用后面；离开应用页、或固定之后（进了 pinned）就不再是临时条目
  const temp = openRef && current && current.ref === openRef && !sorted.some((p) => p.ref === openRef) ? { ...current, pinned: false } : null;
  // 固定的应用与临时条目是一组 roving 列表（界面扫描 I4）
  const ids = useMemo(() => [...visible.map((p) => p.ref as string), ...(temp ? [temp.ref as string] : [])], [visible, temp]);
  const roving = useRovingFocus(ids, openRef ?? null);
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
      <div ref={roving.container} className="flex flex-col">
        <ul aria-label={t("固定的应用")} className="m-0 flex list-none flex-col gap-px p-0">
          {visible.map((p) => {
            const active = openRef === p.ref;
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
                <AppNavRow app={pinnedInfo(p)} active={active} canEditWorkspace={canEditWorkspace} onPin={(v) => (v ? onPin(p.ref) : onUnpin(p.ref))} roving={roving.itemProps(p.ref)} />
              </li>
            );
          })}
        </ul>
        {temp && (
          <div data-temp-app={temp.ref} className="group relative mt-px flex items-center">
            <AppNavRow app={temp} active temp canEditWorkspace={canEditWorkspace} onPin={(v) => (v ? onPin(temp.ref) : onUnpin(temp.ref))} roving={roving.itemProps(temp.ref)} />
          </div>
        )}
      </div>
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
