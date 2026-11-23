import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Menu } from "lucide-react";
import type { Bootstrap } from "../../shared/types";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { useViewport } from "@/lib/useViewport";
import { cn } from "@/lib/utils";
import { KumiLogo } from "@/components/brand/KumiLogo";
import { Boundary, SidebarFallback } from "@/components/Boundary";
import { ErrorBoundary } from "./ErrorBoundary";
import { Sidebar } from "./Sidebar";
import { SidebarFrame } from "./SidebarFrame";
import { SidebarRail } from "./SidebarRail";
import { HiddenAgentsProvider, hiddenAgentIds } from "./hiddenAgents";
import { NewConversationButton } from "./NewConversationButton";
import { SearchDialog } from "./SearchDialog";
import { isSearchShortcut } from "./search";
import { titleWithPending } from "./sessions";
import { useDecisionBadge } from "@/features/decisions/badge";
import { titleWith, unreadForTitle } from "./unread";
import { documentTitle, routeTitleName, tagline, usePublishedTitle } from "./pageTitle";
import { NotificationBell } from "./NotificationsPopover";
import { toHash, type Route } from "./routes";
import { readStorage, writeStorage } from "@/lib/storage";
import { t } from "@/lib/i18n";
import { useUiNotice } from "@/features/ui-config/live";

const KEY = "kumi-sidebar-collapsed";

/**
 * ⌘K 现在能不能打开：开着模态的对话框 / 确认框时不能（界面扫描 M6：曾经叠在「放弃未保存的更改?」上面）。
 * 模态层打开时 Radix 给 body 设 pointer-events: none；弹出框（Popover，也是 role=dialog）不是模态，不拦；窄屏的导航抽屉也不拦（关掉它再打开搜索）。
 */
export function searchBlocked(doc: { body: { style: { pointerEvents: string } } | null; querySelectorAll: (s: string) => ArrayLike<{ hasAttribute: (n: string) => boolean }> }): boolean {
  if (doc.body?.style.pointerEvents !== "none") return false;
  return Array.from(doc.querySelectorAll('[role="dialog"][data-state="open"], [role="alertdialog"]')).some((el) => !el.hasAttribute("data-nav-drawer"));
}

/** 外壳：不当普通 Agent 列出的 id（Kumi）放进上下文，再渲染侧栏与主区 */
export function Shell(props: { data: Bootstrap; route: Route; refresh: () => Promise<void>; onSignedOut: () => void; children: ReactNode }) {
  const settings = props.data.settings;
  const builders = useMemo(() => hiddenAgentIds(settings ?? {}), [settings]);
  return (
    <HiddenAgentsProvider value={builders}>
      <ShellLayout {...props} />
    </HiddenAgentsProvider>
  );
}

function ShellLayout({
  data,
  route,
  refresh,
  onSignedOut,
  children,
}: {
  data: Bootstrap;
  route: Route;
  refresh: () => Promise<void>;
  onSignedOut: () => void;
  children: ReactNode;
}) {
  const [pref, setPref] = useState(() => readStorage(KEY) === "1");
  // 界面配置资产：个人改动里有失效的（团队默认变了、应用打不开了），打开时提示一次
  useUiNotice(data.ui);
  // 窄屏的响应式（日文设计评审 #26）：中等宽度默认收成图标栏、展开只是临时的；窄屏侧栏改抽屉
  const viewport = useViewport();
  const [peek, setPeek] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [searching, setSearching] = useState(false);
  // ⌘K / Ctrl+K 打开搜索（侧栏收起、窄屏抽屉关着时也能用）；焦点在输入框里时不抢
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isSearchShortcut(e, e.target instanceof HTMLElement ? e.target : null)) return;
      // 开着别的对话框 / 确认框（比如「放弃未保存的更改?」）时不叠一层搜索（界面扫描 M6）；窄屏的导航抽屉除外（关掉它再打开搜索）
      if (searchBlocked(document)) return;
      e.preventDefault();
      setDrawer(false);
      setSearching(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const search = <SearchDialog open={searching} onClose={() => setSearching(false)} data={data} />;
  const hash = toHash(route);
  useEffect(() => {
    setPeek(false);
    setDrawer(false);
  }, [viewport]);
  useEffect(() => setDrawer(false), [hash]);
  // 站内触达的编辑页（画布 + 右栏）要地方：宽屏也默认收成图标栏，展开只是临时的（离开编辑页恢复原来的偏好）
  const immersive = route.name === "onsiteEdit";
  useEffect(() => setPeek(false), [immersive]);
  const collapsed = viewport === "wide" && !immersive ? pref : !peek;
  const set = (v: boolean) => {
    if (viewport !== "wide" || immersive) return setPeek(!v);
    setPref(v);
    writeStorage(KEY, v ? "1" : "0");
  };
  const unread = data.unreadNotifications ?? 0;
  // K-31：有会话在等人确认时，浏览器标签标题前面提醒（切到别的标签页也看得到）
  // 与侧栏「等你处理 N」同一个数（只数卡着的事，src/features/decisions/badge.ts）
  const pendingApprovals = useDecisionBadge(data).count;
  // 有新结果的会话（运行在你离开时结束了）也算进去：「（N 项等你处理 · M 个新结果）」，规则见 docs/ui-patterns.md「运行中与等待」
  const unreadResults = unreadForTitle(data, route.name === "chat" ? route.sessionId : null);
  // 标签页标题「<页面或对象名> · Kumi」，首页是标语（src/app/pageTitle.ts）；对象名由详情页加载后报上来，之前用导航名
  const published = usePublishedTitle();
  const base = documentTitle(published ?? routeTitleName(route, data));
  useEffect(() => {
    document.title = unreadResults ? titleWith(base, pendingApprovals, unreadResults) : titleWithPending(base, pendingApprovals);
  }, [base, pendingApprovals, unreadResults]);
  // 退出登录、去邀请页时外壳卸载：标题回到标语（登录页、注册页用标语）
  useEffect(() => () => void (document.title = tagline()), []);
  // 窄屏顶部栏的通知铃铛（抽屉里的侧栏不再放一个）
  const bell = <NotificationBell unread={unread} refresh={refresh} align="end" />;
  const sidebar = (inDrawer: boolean) => (
    <Boundary source="sidebar" fallback={(_e, reset) => <SidebarFallback onRetry={reset} />}>
      <Sidebar
        data={data}
        route={route}
        refresh={refresh}
        onCollapse={() => (inDrawer ? setDrawer(false) : set(true))}
        collapseLabel={inDrawer ? t("关闭菜单") : undefined}
        bell={!inDrawer}
        onSignedOut={onSignedOut}
        onSearch={() => {
          setDrawer(false);
          setSearching(true);
        }}
      />
    </Boundary>
  );
  const narrow = viewport === "narrow";
  // 「跳到主内容」（界面扫描 I4）：键盘用户第一个 Tab 就看得到，回车把焦点放进主区，下一个 Tab 就是页头的操作。
  // 用按钮而不是 href="#…"：地址栏的 # 是路由
  const mainRef = useRef<HTMLElement>(null);
  const skipToMain = () => {
    // 焦点放在主区本身（tabIndex=-1、不画焦点环）：下一个 Tab 落在页头的第一个操作上
    mainRef.current?.focus();
  };
  // 宽窄两种布局用同一棵树：页面（main 里的 children）在每一档的位置都一样，窗口跨过 768px 时不会被卸载重建
  // ——否则正在写的草稿、卡片上的选择都会丢（交互卡片走查）
  return (
    <div className={cn("flex h-dvh overflow-hidden bg-canvas text-ink", narrow && "flex-col")}>
      <button
        type="button"
        data-skip-link
        onClick={skipToMain}
        // 平时停在窗口上方外面（读屏照常读得到、Tab 照常到），获得焦点时滑进来；不用 sr-only + not-sr-only（会在布局里占位、把侧栏挤开）
        className="fixed top-2 left-2 z-50 -translate-y-20 rounded-md bg-surface px-3 py-2 text-ui font-medium text-ink shadow-pop outline-none focus-visible:translate-y-0 focus-visible:shadow-focus motion-safe:transition-transform motion-safe:duration-fast"
      >
        {t("跳到主内容")}
      </button>
      {narrow ? (
        <header className="flex h-12 shrink-0 items-center gap-1 border-b border-divider bg-surface-2 px-2">
          <Button variant="ghost" size="icon-sm" aria-label={t("打开菜单")} aria-expanded={drawer} onClick={() => setDrawer(true)}>
            <Menu />
          </Button>
          <span className="flex min-w-0 flex-1 items-center px-1">
            <KumiLogo height={20} />
          </span>
          {bell}
          <NewConversationButton role={data.workspace.role} variant="icon" side="bottom" />
        </header>
      ) : null}
      {narrow ? (
        <Sheet open={drawer} onOpenChange={setDrawer}>
          <SheetContent
            side="left"
            showCloseButton={false}
            data-nav-drawer
            className="w-auto max-w-[85vw] border-r-0"
            // 从抽屉里打开搜索：抽屉关上时不把焦点还给「打开菜单」——否则焦点从搜索框被抢走，在搜索里按回车会重新打开抽屉
            onCloseAutoFocus={(e) => {
              if (searching) e.preventDefault();
            }}
          >
            <SheetTitle className="sr-only">{t("导航菜单")}</SheetTitle>
            <SheetDescription className="sr-only">{t("页面导航、最近会话与账号")}</SheetDescription>
            {sidebar(true)}
          </SheetContent>
        </Sheet>
      ) : (
        /* 展开 / 收起有过渡：宽度变化 + 交叉淡入淡出，展开的侧栏被裁切而不是挤窄（docs/ui-patterns.md「动效」） */
        <SidebarFrame
          collapsed={collapsed}
          full={sidebar(false)}
          rail={<SidebarRail data={data} route={route} refresh={refresh} onExpand={() => set(false)} onSearch={() => setSearching(true)} onSignedOut={onSignedOut} />}
        />
      )}
      <main ref={mainRef} id="kumi-main" tabIndex={-1} className={cn("relative flex min-w-0 flex-1 flex-col overflow-y-auto outline-none", narrow && "min-h-0 overflow-x-hidden")}>
        <ErrorBoundary resetKey={hash}>{children}</ErrorBoundary>
      </main>
      {search}
    </div>
  );
}
