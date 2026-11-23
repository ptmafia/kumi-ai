import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import { Bell } from "lucide-react";
import { toast } from "sonner";
import { api, patch, post } from "@/api";
import type { AssetKind } from "../../shared/types";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { formatTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { ASSET_KIND_LABEL } from "./assetRoute";
import { bellBadge, notificationTarget, notificationText, ruleNoticeActions, type NotificationItem, type NotificationPage, type RuleNoticeAction } from "./notifications";
import { go } from "./useRoute";

const PAGE = 30;

type Load = { status: "idle" | "loading" } | { status: "error"; message: string } | { status: "ready"; items: NotificationItem[]; nextCursor: string | null; more: boolean };

/**
 * 通知面板（spec §9.5；触发按钮是标题栏的铃铛 NotificationBell）：未读数来自 bootstrap（随刷新与轮询更新），点开是一个浮层列表，不离开当前页面。
 * 点一条：标为已读并跳到资产；资产已删除、现在看不到了的不能点。未读数先在本地扣掉，再 refresh() 拿服务端的数。
 * children 是触发按钮（拿到当前要显示的未读数）。
 */
export function NotificationsPopover({
  unread,
  refresh,
  side = "right",
  align,
  children,
}: {
  unread: number;
  refresh: () => Promise<void>;
  side?: "right" | "top" | "bottom";
  align?: "start" | "center" | "end";
  children: (count: number) => ReactElement;
}) {
  const [open, setOpen] = useState(false);
  const [count, setCount] = useState(unread);
  const unreadRef = useRef(unread);
  useEffect(() => {
    unreadRef.current = unread;
    setCount(unread);
  }, [unread]);
  // 未读数自己轮询（页面可见时每分钟一次，回到窗口时立刻一次）：bootstrap 只在有运行中的会话时才轮询
  useEffect(() => {
    const poll = () => {
      if (document.visibilityState === "hidden") return;
      void api<{ count: number }>("/notifications/unread-count")
        .then((r) => {
          unreadRef.current = r.count;
          setCount(r.count);
        })
        .catch(() => undefined);
    };
    const timer = setInterval(poll, 60_000);
    window.addEventListener("focus", poll);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", poll);
    };
  }, []);
  const [load, setLoad] = useState<Load>({ status: "idle" });
  // 只认最近一次请求：关了又开、翻页途中重开时，旧响应丢弃
  const seq = useRef(0);

  const fetchPage = useCallback(async (cursor: string | null) => {
    const my = ++seq.current;
    const q = new URLSearchParams({ limit: String(PAGE) });
    if (cursor) q.set("cursor", cursor);
    try {
      const page = await api<NotificationPage>(`/notifications?${q.toString()}`);
      if (my !== seq.current) return;
      setLoad((l) => ({
        status: "ready",
        items: cursor && l.status === "ready" ? [...l.items, ...page.items.filter((n) => !l.items.some((o) => o.id === n.id))] : page.items,
        nextCursor: page.nextCursor,
        more: false,
      }));
    } catch (e) {
      if (my !== seq.current) return;
      if (cursor) {
        setLoad((l) => (l.status === "ready" ? { ...l, more: false } : l));
        toast.error(t("加载失败：{message}", { message: (e as Error).message }));
      } else setLoad({ status: "error", message: (e as Error).message });
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setLoad({ status: "loading" });
    void fetchPage(null);
  }, [open, fetchPage]);

  const loadMore = () => {
    if (load.status !== "ready" || !load.nextCursor || load.more) return;
    setLoad({ ...load, more: true });
    void fetchPage(load.nextCursor);
  };

  const markLocal = (ids: string[] | null) =>
    setLoad((l) => (l.status === "ready" ? { ...l, items: l.items.map((n) => (ids === null || ids.includes(n.id) ? { ...n, read: true } : n)) } : l));

  const markRead = (ids?: string[]) =>
    post("/notifications/read", ids ? { ids } : {})
      .then(() => refresh())
      .catch((e) => {
        // 没标上：角标回到服务端上次给的数
        setCount(unreadRef.current);
        toast.error(t("标为已读失败：{message}", { message: (e as Error).message }));
      });

  const openItem = (n: NotificationItem) => {
    const target = notificationTarget(n);
    if (!target) return;
    if (!n.read) {
      markLocal([n.id]);
      setCount((c) => Math.max(0, c - 1));
      void markRead([n.id]);
    }
    setOpen(false);
    go(target);
  };

  const markAll = () => {
    markLocal(null);
    setCount(0);
    void markRead();
  };

  const hasUnread = count > 0 || (load.status === "ready" && load.items.some((n) => !n.read));

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{children(count)}</PopoverTrigger>
      <PopoverContent side={side} align={align ?? (side === "right" ? "start" : "center")} className="flex max-h-[min(560px,calc(100dvh-32px))] w-[360px] flex-col p-0">
        <div className="flex items-center gap-2 border-b border-divider px-3 py-2">
          <h2 className="m-0 flex-1 text-ui font-semibold text-ink">{t("通知")}</h2>
          {/* 列表为空时不显示（日文评审第 35 条）；有通知但都已读时保持禁用，位置不跳 */}
          {!(load.status === "ready" && load.items.length === 0) && (
            <Button variant="ghost" size="sm" disabled={!hasUnread} onClick={markAll}>
              {t("全部标为已读")}
            </Button>
          )}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {(load.status === "loading" || load.status === "idle") && (
            <div className="flex flex-col gap-2 p-3" aria-label={t("正在加载通知")}>
              <Skeleton className="h-12" />
              <Skeleton className="h-12" />
            </div>
          )}
          {load.status === "error" && (
            <EmptyState
              compact
              title={t("通知加载失败")}
              description={load.message}
              action={
                <Button variant="secondary" size="sm" onClick={() => (setLoad({ status: "loading" }), void fetchPage(null))}>
                  {t("重试")}
                </Button>
              }
            />
          )}
          {load.status === "ready" && load.items.length === 0 && <EmptyState compact icon={Bell} title={t("还没有通知")} description={t("有人与你分享资产或把资产转给你时，会在这里提醒你。")} />}
          {load.status === "ready" && load.items.length > 0 && (
            <ul aria-label={t("通知")} className="m-0 list-none p-1">
              {load.items.map((n) => (
                <li key={n.id}>
                  <NotificationRow item={n} onOpen={() => openItem(n)} />
                  {ruleNoticeActions(n).length > 0 && <RuleNoticeActions item={n} onOpen={() => openItem(n)} onDone={() => !n.read && (markLocal([n.id]), setCount((c) => Math.max(0, c - 1)), void markRead([n.id]))} />}
                </li>
              ))}
            </ul>
          )}
          {load.status === "ready" && load.nextCursor && (
            <div className="flex justify-center px-3 pt-1 pb-3">
              <Button variant="ghost" size="sm" disabled={load.more} onClick={loadMore}>
                {load.more && <Spinner aria-hidden className="size-3.5" />}
                {load.more ? t("正在加载…") : t("加载更多")}
              </Button>
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/**
 * 自动规则通知上的按钮（本体 P1 N7）：「看看」「静默 7 天」「不再提醒我」——不用找到抽屉也能关掉；到期提醒上是「续期」。
 * 静默：创建者静默整条，其他收件人只静默自己（服务端按人判断）。
 */
function RuleNoticeActions({ item, onOpen, onDone }: { item: NotificationItem; onOpen: () => void; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const ruleId = String(item.data.ruleId ?? "");
  const act = async (a: RuleNoticeAction) => {
    if (a === "open" || a === "promote" || a === "keep" || a === "asset") return onOpen();
    setBusy(true);
    try {
      if (a === "snooze") await patch(`/ontology/rules/${encodeURIComponent(ruleId)}`, { snooze: { days: 7 } });
      else if (a === "mute") await patch(`/ontology/rules/${encodeURIComponent(ruleId)}`, { mute: true });
      else await post(`/ontology/rules/${encodeURIComponent(ruleId)}/renew`, {});
      toast.success(a === "snooze" ? t("静默 7 天：这 7 天不会再提醒") : a === "mute" ? t("这条规则不会再提醒你") : t("已续期 90 天"));
      onDone();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div data-rule-notice-actions className="flex flex-wrap gap-1.5 pr-2.5 pb-2 pl-7">
      {ruleNoticeActions(item).map((a) => (
        <Button key={a} variant={a === "open" || a === "promote" || a === "keep" || a === "asset" ? "secondary" : "ghost"} size="sm" disabled={busy} data-rule-notice-action={a} onClick={() => void act(a)}>
          {RULE_ACTION_LABEL[a]()}
        </Button>
      ))}
    </div>
  );
}
const RULE_ACTION_LABEL: Record<RuleNoticeAction, () => string> = { open: () => t("看看"), snooze: () => t("静默 7 天"), mute: () => t("不再提醒我"), renew: () => t("续期"), promote: () => t("推全版本 B"), keep: () => t("保留原版并结束"), asset: () => t("看测试") };

/** 一条通知（纯展示，可静态渲染测试） */
export function NotificationRow({ item, onOpen }: { item: NotificationItem; onOpen: () => void }) {
  const target = notificationTarget(item);
  // 自动规则的提醒：来源写「你的提醒」（不写「本体」这种后台叫法）
  const kind = item.kind === "ontology_rule" || item.kind === "ontology_rule_paused" ? t("你的提醒") : ASSET_KIND_LABEL[item.data.assetKind as AssetKind];
  // 「已删除」「无权限」只说资产：角色变化这类本来就没有去处的通知不算；现在看不到了（撤销了分享）写「无权限」，不写已删除
  const gone = !target && !!item.assetId;
  const meta = [kind, formatTime(item.createdAt), gone ? (item.unavailable === "no_access" ? t("无权限") : t("state::已删除")) : ""].filter(Boolean).join(" · ");
  return (
    <button
      type="button"
      disabled={!target}
      onClick={onOpen}
      className="flex w-full items-start gap-2.5 rounded-md px-2.5 py-2 text-left outline-none transition-colors duration-fast ease-standard hover:bg-hover focus-visible:shadow-focus disabled:cursor-default disabled:hover:bg-transparent"
    >
      <span aria-hidden className={cn("mt-1.5 size-2 shrink-0 rounded-full", item.read ? "bg-transparent" : "bg-accent-ink")} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className={cn("text-ui", item.read ? "text-ink-2" : "font-medium text-ink", gone && "text-ink-3")}>
          {!item.read && <span className="sr-only">{t("未读：")}</span>}
          {notificationText(item)}
        </span>
        <span className="text-micro text-ink-3">
          {meta}
        </span>
      </span>
    </button>
  );
}

/**
 * 通知铃铛（侧栏标题栏、收起的图标栏、窄屏顶部栏共用）：有未读时右上角红点显示数量（超过 9 显示 9+），
 * 读屏名字带未读数；点开就地弹出通知面板，Esc 关闭、焦点回到铃铛（Radix Popover）。
 */
export function NotificationBell({ unread, refresh, side = "bottom", align = "start" }: { unread: number; refresh: () => Promise<void>; side?: "right" | "bottom"; align?: "start" | "center" | "end" }) {
  return (
    <NotificationsPopover unread={unread} refresh={refresh} side={side} align={align}>
      {(n) => {
        const badge = bellBadge(n);
        return (
          <Button variant="ghost" size="icon-sm" className="relative" aria-label={n > 0 ? t("通知（{n} 条未读）", { n }) : t("通知")}>
            <Bell />
            {badge && (
              <span
                aria-hidden
                data-slot="bell-badge"
                className="absolute -top-0.5 -right-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-err-fg px-1 text-micro leading-none font-medium text-ink-inverse ring-2 ring-surface-2"
              >
                {badge}
              </span>
            )}
          </Button>
        );
      }}
    </NotificationsPopover>
  );
}
