import { useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, ChevronDown, CircleCheck, CircleDashed, Inbox, MousePointerClick, Package, PlugZap, Settings2, Target, TrendingDown, TrendingUp, WifiOff, X, Zap } from "lucide-react";
import { toast } from "sonner";
import { api, post } from "@/api";
import { go } from "@/app/useRoute";
import { UI_CONFIG_EVENT } from "@/features/ui-config/live";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { TODAY_KIND_LABEL, todayGapsView, type TodayActionView, type TodayGap, type TodayItem, type TodayKind, type TodayResponse, type TodayTone } from "../../../shared/today.ts";
import { checkedText, isOffline, requestTodaySettingsFocus, todayRoute, todayState, todayViewOf, TODAY_POLL_MAX, TODAY_POLL_MS } from "./todayModel";

const TONE: Record<TodayTone, string> = {
  bad: "bg-err-bg text-err-fg",
  warn: "bg-warn-bg text-warn-fg",
  good: "bg-ok-bg text-ok-fg",
  info: "bg-info-bg text-info-fg",
};

function iconOf(item: TodayItem) {
  const d = item.data;
  if (d.kind === "anomaly") return d.change < 0 ? TrendingDown : TrendingUp;
  if (d.kind === "goal") return d.status === "met" ? CircleCheck : Target;
  if (d.kind === "stock") return Package;
  if (d.kind === "site") return MousePointerClick;
  if (d.kind === "rule") return Zap;
  if (d.kind === "pending") return Inbox;
  if (d.kind === "connection") return PlugZap;
  return AlertCircle;
}

const openSettings = () => {
  requestTodaySettingsFocus();
  go({ name: "settings", tab: "personalization" });
};

/**
 * 首页「今天」（体验北极星 ④，静态稿 ux-north-star §4）：输入框下最多 3 条值得看的事。每条一句话 + 出处行 + 一两个按钮，
 * 点了进对话（发一句问 Kumi，确认卡在对话里出）或打开对应的页面；× 里可以「今天先不看」「不再提醒这类」（可撤回，设置在「个性化」）。
 * 只读后台检测好的结果（GET /home/today），不现算；第一次打开后台还在看时每 4 秒再取一次。
 * 状态：加载中（两行占位）/ 正在看 / 有 / 今天一切正常 / 出错（重试）/ 连接断开（恢复后自动刷新）/ 有的数据没取到（一行说明）。
 */
export function TodaySection({ onAsk, busy }: { onAsk: (text: string) => void; busy: boolean }) {
  const [data, setData] = useState<TodayResponse | null>(null);
  const [error, setError] = useState("");
  const [offline, setOffline] = useState(() => typeof navigator !== "undefined" && navigator.onLine === false);
  const [tick, setTick] = useState(0);
  const polls = useRef(0);
  /** 本地已经拿掉的（今天先不看 / 不再提醒这类），不等重新取 */
  const [gone, setGone] = useState<Set<string>>(() => new Set());
  const [mutedKinds, setMutedKinds] = useState<Set<TodayKind>>(() => new Set());
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    let alive = true;
    void api<TodayResponse>("/home/today")
      .then((v) => {
        if (!alive) return;
        setData(v);
        setError("");
        setOffline(false);
      })
      .catch((e) => {
        if (!alive) return;
        if (isOffline(e)) setOffline(true);
        else setError((e as Error).message);
      });
    return () => {
      alive = false;
    };
  }, [tick]);

  // 后台第一次在看：过一会儿再取（最多 1 分钟）
  useEffect(() => {
    if (data?.status !== "pending" || polls.current >= TODAY_POLL_MAX) return;
    const id = setTimeout(() => {
      polls.current++;
      setTick((n) => n + 1);
    }, TODAY_POLL_MS);
    return () => clearTimeout(id);
  }, [data]);

  // 界面配置改了（首页「今天」显示哪些板块、顺序；src/features/ui-config）：当场重取
  useEffect(() => {
    const on = () => setTick((n) => n + 1);
    window.addEventListener(UI_CONFIG_EVENT, on);
    return () => window.removeEventListener(UI_CONFIG_EVENT, on);
  }, []);

  // 连接断开 / 恢复：恢复后自动再取
  useEffect(() => {
    const on = () => {
      setOffline(false);
      setTick((n) => n + 1);
    };
    const off = () => setOffline(true);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);

  const items = useMemo(() => (data?.items ?? []).filter((x) => !gone.has(x.key) && !mutedKinds.has(x.kind)), [data, gone, mutedKinds]);
  const state = todayState({ data, error, offline, shown: items.length });

  // 显示出来了：告诉服务端（降频按「出现了却没点」算），同一组只报一次
  const reported = useRef("");
  useEffect(() => {
    if (state !== "items") return;
    const keys = items.map((x) => x.key);
    const sig = keys.join("|");
    if (reported.current === sig) return;
    reported.current = sig;
    void post("/home/today/seen", { keys }).catch(() => {});
  }, [state, items]);

  const feedback = (action: "open" | "dismiss" | "mute" | "unmute", item: Pick<TodayItem, "kind" | "key">) => post("/home/today/feedback", { action, kind: item.kind, ...(action === "dismiss" ? { key: item.key } : {}) });

  const act = (item: TodayItem, a: TodayActionView) => {
    void feedback("open", item).catch(() => {});
    if ("prompt" in a) onAsk(a.prompt);
    else go(todayRoute(a.route));
  };
  const dismiss = (item: TodayItem) => {
    setGone((s) => new Set(s).add(item.key));
    heading.current?.focus();
    void feedback("dismiss", item).catch((e) => {
      setGone((s) => {
        const n = new Set(s);
        n.delete(item.key);
        return n;
      });
      toast.error(t("today::没能保存：{error}", { error: (e as Error).message }));
    });
  };
  const mute = (item: TodayItem) => {
    const kind = TODAY_KIND_LABEL[item.kind];
    setMutedKinds((s) => new Set(s).add(item.kind));
    heading.current?.focus();
    const undo = () => {
      setMutedKinds((s) => {
        const n = new Set(s);
        n.delete(item.kind);
        return n;
      });
      void feedback("unmute", item).catch((e) => toast.error(t("today::没能撤回：{error}", { error: (e as Error).message })));
    };
    void feedback("mute", item).then(
      () => toast.success(t("today::不再提醒「{kind}」这类", { kind: t(kind) }), { action: { label: t("撤回"), onClick: undo } }),
      (e) => {
        setMutedKinds((s) => {
          const n = new Set(s);
          n.delete(item.kind);
          return n;
        });
        toast.error(t("today::没能保存：{error}", { error: (e as Error).message }));
      },
    );
  };

  if (state === "hidden") return null;
  const checked = checkedText(data?.computedAt ?? null);
  const settings = (
    <Button variant="ghost" size="icon-sm" className="ml-auto text-ink-3" aria-label={t("today::「今天」的提醒设置")} title={t("today::「今天」的提醒设置")} onClick={openSettings}>
      <Settings2 />
    </Button>
  );

  return (
    <section data-home-today={state} aria-labelledby="home-today-title" className="flex flex-col gap-2">
      <div className="flex min-h-7 items-center gap-1.5 px-1">
        <h2 id="home-today-title" ref={heading} tabIndex={-1} className="m-0 text-caption font-medium text-ink-2 outline-none">
          {t("today::今天")}
        </h2>
        {checked && state !== "loading" && <span className="text-caption text-ink-3">· {checked}</span>}
        {settings}
      </div>

      {state === "loading" && (
        <div data-home-today-loading aria-busy="true" aria-label={t("today::正在加载「今天」")} className="flex flex-col gap-2">
          <Skeleton className="h-14 rounded-lg" />
          <Skeleton className="h-14 rounded-lg" />
        </div>
      )}

      {state === "pending" && (
        <p role="status" className="m-0 flex items-center gap-2 rounded-lg border border-border-soft bg-surface px-3 py-3 text-ui text-ink-2">
          <Spinner className="size-3.5" />
          {polls.current >= TODAY_POLL_MAX ? t("today::Kumi 还在看今天的变化，稍后刷新就有") : t("today::Kumi 正在看今天有什么变化…")}
        </p>
      )}

      {state === "clear" && <ClearNote gaps={!!data?.gaps?.length || !!data?.partial} />}

      {state === "error" && (
        <p role="alert" className="m-0 flex flex-wrap items-center gap-x-2 px-1 text-caption text-ink-3">
          {t("today::「今天」没能加载：{error}", { error })}
          <Button variant="link" size="sm" className="h-auto p-0" onClick={() => setTick((n) => n + 1)}>
            {t("重试")}
          </Button>
        </p>
      )}

      {offline && (
        <p role="status" className="m-0 flex items-center gap-2 px-1 text-caption text-warn-fg">
          <WifiOff className="size-3.5 shrink-0" aria-hidden />
          {data ? t("today::连接断开了，下面是上次看到的；恢复后会自动刷新") : t("today::连接断开了，恢复后会自动刷新")}
        </p>
      )}

      {state === "items" && (
        <ul role="list" className="m-0 flex list-none flex-col gap-2 p-0">
          {items.map((item) => (
            <TodayRow key={item.key} item={item} busy={busy} onAct={(a) => act(item, a)} onDismiss={() => dismiss(item)} onMute={() => mute(item)} />
          ))}
        </ul>
      )}

      {(state === "items" || state === "clear") && <GapsNote gaps={data?.gaps ?? []} partial={!!data?.partial} />}
    </section>
  );
}

/** 没有要看的：什么都取到了才说「一切正常」；有没取到的数据时只说取到的里面没有（下面一行写明哪些没取到） */
export function ClearNote({ gaps }: { gaps: boolean }) {
  return (
    <p role="status" data-today-clear={gaps ? "partial" : "all"} className="m-0 flex items-center gap-2 rounded-lg border border-border-soft bg-surface px-3 py-3 text-ui text-ink-2">
      {gaps ? <CircleDashed className="size-4 shrink-0 text-ink-3" aria-hidden /> : <CircleCheck className="size-4 shrink-0 text-ok-fg" aria-hidden />}
      {gaps ? t("today::取到的数据里没有需要你看的变化") : t("today::今天一切正常，没有需要你看的变化")}
    </p>
  );
}

/**
 * 没取到的数据（fix/today-partial）：一行写明哪一类、哪个平台、为什么（最多点名 2 项，其余「等 N 项」；整类没取到写哪几类这次没法提醒），
 * 点开（或悬停）是完整列表。旧结果没有 gaps、只有 partial 时照旧写一句笼统的
 */
export function GapsNote({ gaps, partial }: { gaps: TodayGap[]; partial: boolean }) {
  const v = todayGapsView(gaps, t);
  if (!v.line) return partial ? <p className="m-0 px-1 text-caption text-ink-3">{t("today::有的数据这次没取到，下一个整点会再试")}</p> : null;
  return (
    <details data-today-gaps className="group px-1 text-caption text-ink-3">
      <summary title={v.full.join("\n")} className="cursor-pointer list-none rounded-xs outline-none select-none focus-visible:shadow-focus [&::-webkit-details-marker]:hidden">
        {v.line}
        <ChevronDown className="ml-1 inline size-3 align-[-1px] transition-transform duration-fast group-open:rotate-180" aria-hidden />
      </summary>
      <ul aria-label={t("today::没取到的数据")} className="m-0 mt-1 flex list-disc flex-col gap-0.5 pl-5">
        {v.full.map((x) => (
          <li key={x}>{x}</li>
        ))}
      </ul>
    </details>
  );
}

export function TodayRow({ item, busy, onAct, onDismiss, onMute }: { item: TodayItem; busy: boolean; onAct: (a: TodayActionView) => void; onDismiss: () => void; onMute: () => void }) {
  const v = todayViewOf(item);
  const Icon = iconOf(item);
  const id = `today-${item.key.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80)}`;
  return (
    <li data-today-item={item.kind} className="@container/today">
      <div className="flex gap-3 rounded-lg border border-border-soft bg-surface py-2.5 pr-1.5 pl-3">
        <span className={cn("mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md", TONE[item.tone])} aria-hidden>
          <Icon className="size-4" />
        </span>
        {/* 有名单可以展开时按钮对齐第一行，展开名单时不跳位（设计复核 I5） */}
        <div className={cn("flex min-w-0 flex-1 flex-col gap-2 @min-[34rem]/today:flex-row", v.list?.length ? "@min-[34rem]/today:items-start" : "@min-[34rem]/today:items-center")}>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <p id={`${id}-title`} className="m-0 line-clamp-3 text-ui font-medium text-ink" title={v.title}>
              {v.title}
            </p>
            <p id={`${id}-detail`} className="m-0 line-clamp-3 text-caption text-ink-3" title={v.detail}>
              {v.detail}
            </p>
            {/* 规则命中的对象：标题只写几个，名字收在这里（展开看，键盘可达） */}
            {v.list && v.list.length > 0 && (
              <details data-today-list className="group/list text-caption text-ink-3">
                <summary className="inline-flex cursor-pointer list-none items-center gap-0.5 rounded-xs text-accent-ink outline-none select-none focus-visible:shadow-focus [&::-webkit-details-marker]:hidden">
                  {t("today::看名单（{n}）", { n: v.list.length })}
                  <ChevronDown className="size-3 transition-transform duration-fast group-open/list:rotate-180" aria-hidden />
                </summary>
                <ul aria-label={t("today::名单")} className="m-0 mt-1 flex max-h-48 list-none flex-col gap-0.5 overflow-y-auto p-0">
                  {v.list.map((name, i) => (
                    <li data-today-list-item key={i} data-user-content className="break-words text-ink-2">
                      {name}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            {v.actions.map((a) => (
              <Button key={a.id} size="sm" variant={a.primary ? "primary" : "secondary"} disabled={busy && "prompt" in a} aria-describedby={`${id}-title`} data-today-action={a.id} onClick={() => onAct(a)}>
                {a.label}
              </Button>
            ))}
          </div>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" className="shrink-0 self-start text-ink-3" aria-label={t("today::收起这条：{title}", { title: v.title })} title={t("today::收起这条")}>
              <X />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={onDismiss}>{t("today::今天先不看")}</DropdownMenuItem>
            <DropdownMenuItem onSelect={onMute}>{t("today::不再提醒「{kind}」这类", { kind: t(TODAY_KIND_LABEL[item.kind]) })}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </li>
  );
}
