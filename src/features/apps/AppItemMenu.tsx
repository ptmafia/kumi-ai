import { Fragment, useCallback, useRef, type ReactNode } from "react";
import { ExternalLink, History, House, HousePlus, Pencil, Pin, PinOff, Settings, Users } from "lucide-react";
import { setAppOnHome } from "@/features/ui-config/live";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { toast } from "sonner";
import { patch } from "@/api";
import { t } from "@/lib/i18n";
import { go } from "@/app/useRoute";
import { appMenuItems, menuRoute, openAppInNewWindow, requestAppAction, type AppMenuAction, type AppMenuInfo } from "./appMenu";

const ICON: Record<AppMenuAction, typeof Pencil> = { iterate: Pencil, pin: Pin, unpin: PinOff, "home-add": HousePlus, "home-remove": House, share: Users, versions: History, "open-window": ExternalLink, settings: Settings };

/**
 * 应用条目的菜单（侧边栏固定的应用、临时出现的应用、收起时图标栏的应用都用这一个）：⋯ 点开，右键 / Shift+F10 / 菜单键也打开同一个菜单。
 * 条目与顺序见 appMenuItems；没有权限的不显示。打开时焦点在第一项，方向键移动，Esc 关闭并把焦点还给打开它的地方（returnFocus）。
 */
export function AppItemMenu({
  app,
  canEditWorkspace,
  open,
  onOpenChange,
  onPin,
  returnFocus,
  align = "start",
  side,
  children,
}: {
  app: AppMenuInfo;
  canEditWorkspace: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPin: (pinned: boolean) => void;
  /** 从条目本身打开（右键、Shift+F10）时，关闭后焦点回到条目；不给就回到 ⋯ 按钮 */
  returnFocus?: () => HTMLElement | null;
  align?: "start" | "end";
  side?: "bottom" | "right";
  /** 触发器（⋯ 按钮，或图标栏里看不见的锚点） */
  children: ReactNode;
}) {
  const content = useRef<HTMLDivElement>(null);
  const run = (action: AppMenuAction) => {
    if (action === "pin" || action === "unpin") onPin(action === "pin");
    else if (action === "home-add" || action === "home-remove") void setAppOnHome(app.ref, action === "home-add", app.name);
    else if (action === "open-window") openAppInNewWindow(app.ref);
    else if (action === "iterate") requestAppAction(app.ref, "iterate");
    else go(menuRoute(app, action));
  };
  const items = appMenuItems(app, { canEditWorkspace });
  // 不管怎么打开（点 ⋯、右键、键盘），焦点都落在第一项上，方向键直接移动：菜单挂上之后（Radix 先把焦点放在菜单本身）再移到第一项
  const mountContent = useCallback((el: HTMLDivElement | null) => {
    content.current = el;
    if (el) requestAnimationFrame(() => el.querySelector<HTMLElement>('[role="menuitem"]')?.focus());
  }, []);
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
      <DropdownMenuContent
        ref={mountContent}
        align={align}
        side={side}
        collisionPadding={8}
        // 宽度跟着最长的一项（英文、日文更长），不截断；窄屏不超出窗口
        className="w-max min-w-60 max-w-[min(22rem,calc(100vw-16px))]"
        onCloseAutoFocus={(e) => {
          const el = returnFocus?.();
          if (!el) return;
          e.preventDefault();
          el.focus();
        }}
      >
        {items.map((m) => {
          const Icon = ICON[m.action];
          return (
            <Fragment key={m.action}>
              {m.separated && <DropdownMenuSeparator />}
              <DropdownMenuItem data-action={m.action} aria-keyshortcuts={m.action === "iterate" ? "E" : undefined} onSelect={() => run(m.action)}>
                <Icon aria-hidden className="text-ink-2" />
                <span className="min-w-0 flex-1 truncate">{m.label}</span>
                {m.hint && (
                  <DropdownMenuShortcut aria-hidden={m.action === "iterate" || undefined} className="shrink-0 tabular-nums">
                    {m.hint}
                  </DropdownMenuShortcut>
                )}
              </DropdownMenuItem>
            </Fragment>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * 固定 / 取消固定（菜单里的同一项）：立即生效，提示里给「撤销」。原来应用页外框条上的固定开关就是这一项。
 */
export async function setAppPinned(ref: AppMenuInfo["ref"], pinned: boolean, refresh: () => Promise<void>, undo = true): Promise<void> {
  try {
    await patch(`/apps/${encodeURIComponent(ref)}/install`, { pinned });
    await refresh();
    if (!undo) return;
    toast.success(pinned ? t("已固定，在「工作空间」菜单里") : t("已取消固定"), {
      action: { label: t("undo::撤销"), onClick: () => void setAppPinned(ref, !pinned, refresh, false) },
    });
  } catch (e) {
    toast.error((e as Error).message);
  }
}
