import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertCircle, ChevronDown, CircleCheck, CircleDashed, Inbox, MessageSquareText, MousePointerClick, Package, PlugZap, Settings2, Target, TrendingDown, TrendingUp, WifiOff, X, Zap } from "lucide-react";
import { toast } from "sonner";
import { api, post } from "@/api";
import { go } from "@/app/useRoute";
import { UI_CONFIG_EVENT } from "@/features/ui-config/live";
import { useDecisions } from "@/features/decisions/store";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { TODAY_KIND_LABEL, todayGapsView, type TodayActionView, type TodayGap, type TodayItem, type TodayKind, type TodayPulse, type TodayResponse, type TodayTone } from "../../../shared/today.ts";
import { localeTag } from "@/lib/i18n";
import { checkedText, isOffline, pulseViewOf, requestTodaySettingsFocus, todayRoute, todayState, todayViewOf, TODAY_POLL_MAX, TODAY_POLL_MS } from "./todayModel";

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
  if (d.kind === "onsite") return MessageSquareText;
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
/** start：还没接数据时起步卡里的入口（不给 = 不显示起步卡，例如孵化格子期间） */
export type TodayStartActions = { canConnect: boolean; onConnect: () => void; onUpload: () => void };

export function TodaySection({ onAsk, busy, start, onStartShown, top }: { onAsk: (text: string) => void; busy: boolean; start?: TodayStartActions; /** 起步卡出没出现（首页据此决定「试试」要不要去掉重复的接入数据、上传文件） */ onStartShown?: (shown: boolean) => void; /** 标题下面最上面一行（「等你处理」的汇总，src/features/decisions/Lists.tsx） */ top?: ReactNode }) {
  const [data, setData] = useState<TodayResponse | null>(null);
  const [error, setError] = useState("");
  const [offline, setOffline] = useState(() => typeof navigator !== "undefined" && navigator.onLine === false);
  const [tick, setTick] = useState(0);
  const polls = useRef(0);
  /** 本地已经拿掉的（今天先不看 / 不再提醒这类），不等重新取 */
  const [gone, setGone] = useState<Set<string>>(() => new Set());
  const [mutedKinds, setMutedKinds] = useState<Set<TodayKind>>(() => new Set());
  const heading = useRef<HTMLHeadingElement>(null);
  // 「等你处理」里准备好的事涉及的对象（同一份前端仓，首页那一行也在用）
  const decisions = useDecisions(15_000);
  const decisionRefs = useMemo(() => new Set((decisions.desk?.items ?? []).flatMap((x) => x.refs ?? [])), [decisions.desk]);

  useEffect(() => {
    let alive = true;
    void api<TodayResponse>("/home/today")
      .then((v) => {
        if (!alive) return;
        // 「等你处理的事」不再单独出条目：首页顶部那一行（等你处理的汇总）已经包含，同一件事不出现两次
        setData({ ...v, items: v.items.filter((x) => x.kind !== "pending") });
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
  const state = todayState({ data, error, offline, shown: items.length, start: !!start });
  const startShown = state === "start";
  useEffect(() => onStartShown?.(startShown), [startShown, onStartShown]);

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

  /** 「生成草稿」进行中的那一条（站内触达方案卡）：按钮转圈、不重复点 */
  const [drafting, setDrafting] = useState<string | null>(null);
  const act = (item: TodayItem, a: TodayActionView) => {
    if ("dismiss" in a) return dismiss(item);
    void feedback("open", item).catch(() => {});
    if ("prompt" in a) onAsk(a.prompt);
    else if ("draft" in a) void draftFrom(item, a.draft);
    else go(todayRoute(a.route));
  };
  // 站内触达方案卡「生成草稿」（Task 31；设计 Q10：人点了才建）：服务端按这张卡建草稿并让 AI 生成，好了打开编辑页；失败就地说原因、可以再点
  const draftFrom = async (item: TodayItem, key: string) => {
    if (drafting) return;
    setDrafting(item.key);
    const tid = toast.loading(t("today::正在生成站内触达草稿…"));
    try {
      const r = await post<{ id: string; generated: boolean }>("/onsite-messages/proposals/draft", { key });
      toast.success(r.generated ? t("today::草稿生成好了，访客还看不到它") : t("today::草稿建好了，AI 这次没写成文案：在编辑页里点「生成草稿」再试"), { id: tid });
      go({ name: "onsiteEdit", id: r.id });
    } catch (e) {
      toast.error(t("today::没能生成草稿：{error}", { error: (e as Error).message }), { id: tid });
    } finally {
      setDrafting(null);
    }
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

  // 「今天」没东西可写时整块不出现，但「等你处理」那一行照样出现（没有数据也会有要拍板的事）
  if (state === "hidden") return top ? <section aria-label={t("decisions::等你处理")} className="flex flex-col gap-2">{top}</section> : null;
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
        {checked && state !== "loading" && state !== "start" && <span className="text-caption text-ink-3">· {checked}</span>}
        {settings}
      </div>

      {top}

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

      {state === "start" && start && <TodayStart {...start} />}

      {/* 昨天的数：接上数据后每天都有的一行（h 流 2.1），有条目、一切正常时都在最上面 */}
      {(state === "items" || state === "clear") && !!data?.pulse?.length && <PulseRow pulse={data.pulse} busy={busy} onAsk={onAsk} />}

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
            <TodayRow key={item.key} item={item} busy={busy} drafting={drafting === item.key} covered={coveredByDecision(item, decisionRefs)} onAct={(a) => act(item, a)} onDismiss={() => dismiss(item)} onMute={() => mute(item)} />
          ))}
        </ul>
      )}

      {(state === "items" || state === "clear") && <GapsNote gaps={data?.gaps ?? []} partial={!!data?.partial} />}
    </section>
  );
}

/** 还没接数据：讲清接上以后这里每天有什么，给能做的那一步（h 流 2.4） */
export function TodayStart({ canConnect, onConnect, onUpload }: TodayStartActions) {
  return (
    <div data-today-start className="flex flex-col gap-2.5 rounded-lg border border-dashed border-border-strong bg-surface px-4 py-3.5">
      <p className="m-0 text-ui font-medium text-ink">{t("today::接上数据后，Kumi 每天早上在这里告诉你哪里变了")}</p>
      <p className="m-0 text-caption text-ink-3">{t("today::每天早上先替你看一遍昨天的关键数；指标异常、自动规则提醒、要你拍板的事都放在这里，每条都写清为什么。")}</p>
      <div className="flex flex-wrap items-center gap-2">
        {canConnect && (
          <Button size="sm" variant="primary" onClick={onConnect}>
            {t("today::接上数据")}
          </Button>
        )}
        <Button size="sm" variant="secondary" onClick={onUpload}>
          {t("today::上传一份表格")}
        </Button>
        {!canConnect && <span className="text-caption text-ink-3">{t("today::接平台要所有者或编辑者来做")}</span>}
      </div>
    </div>
  );
}

const PULSE_TONE: Record<TodayTone, string> = { bad: "text-err-fg", warn: "text-warn-fg", good: "text-ok-fg", info: "text-ink-3" };

/**
 * 昨天的数（h 流 2.1）：「今天」顶部一行，不用配置也有。每格是按钮——点了在对话里追问（带上数与对比期间）；
 * 「为什么是这几个」展开一句说明。
 */
export function PulseRow({ pulse, busy, onAsk }: { pulse: TodayPulse[]; busy: boolean; onAsk: (text: string) => void }) {
  const [why, setWhy] = useState(false);
  const day = pulse[0]?.day;
  const md = day ? new Intl.DateTimeFormat(localeTag(), { timeZone: "UTC", month: "numeric", day: "numeric" }).format(new Date(day + "T00:00:00Z")) : "";
  return (
    <div data-today-pulse className="flex flex-col gap-1.5">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 px-1 text-caption text-ink-3">
        <span>{t("today::昨天 {day}", { day: md })}</span>
        <button type="button" aria-expanded={why} aria-controls="today-pulse-why" onClick={() => setWhy((v) => !v)} className="relative hit-area rounded-xs text-accent-ink outline-none hover:underline focus-visible:shadow-focus">
          {why ? t("today::收起说明") : t("today::为什么是这几个")}
        </button>
      </div>
      <ul role="list" className="m-0 grid list-none grid-cols-[repeat(auto-fit,minmax(min(100%,8.5rem),1fr))] gap-2 p-0">
        {pulse.map((p) => {
          const v = pulseViewOf(p);
          return (
            <li key={p.metric} className="min-w-0">
              <button
                type="button"
                data-pulse={p.metric}
                disabled={busy}
                aria-label={t("today::{tile}。点了在对话里拆开看", { tile: v.delta ? t("today::{label} {value}，{delta}", { label: v.label, value: v.value, delta: v.delta }) : t("today::{label} {value}", { label: v.label, value: v.value }) })}
                title={v.prompt}
                onClick={() => onAsk(v.prompt)}
                className="group/pulse relative flex w-full min-w-0 flex-col items-start gap-0.5 rounded-lg border border-border-soft bg-surface px-3 py-2 text-left outline-none transition-colors duration-fast ease-standard hover:border-border-strong hover:bg-hover focus-visible:shadow-focus disabled:cursor-not-allowed disabled:opacity-60"
              >
                {/* 能点：右上角一个「追问」的箭头，悬停 / 聚焦时更明显 */}
                <MessageSquareText data-pulse-ask aria-hidden className="absolute top-2 right-2 size-3.5 text-ink-4 transition-colors duration-fast group-hover/pulse:text-accent-ink group-focus-visible/pulse:text-accent-ink" />
                <span className="w-full truncate pr-5 text-caption text-ink-3">{v.label}</span>
                <span className="w-full truncate text-body font-medium text-ink tabular-nums">{v.value}</span>
                {v.delta && <span className={cn("w-full truncate text-micro tabular-nums", PULSE_TONE[v.tone])}>{v.delta}</span>}
              </button>
            </li>
          );
        })}
      </ul>
      {why && (
        <p id="today-pulse-why" className="m-0 px-1 text-caption text-ink-2">
          {t("today::每天早上看一遍 Kumi 回答用的口径里的关键指标：目标里的优先，再按 ROAS、花费、销售额、订单。「比平时」是和前 7 天的均值比；点哪个数，就在对话里拆开看。")}
        </p>
      )}
    </div>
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

/** 这条提醒里的对象（规则命中、广告落地页）都已经有一件准备好的事在「等你处理」：不再另给「准备暂停」，指到那里，同一件事不做两遍 */
export function coveredByDecision(item: TodayItem, refs: ReadonlySet<string>): boolean {
  const d = item.data;
  const oids = d.kind === "site" || d.kind === "rule" ? d.objects.map((o) => o.oid) : [];
  return oids.length > 0 && oids.every((o) => refs.has(o));
}

export function TodayRow({ item, busy, onAct, onDismiss, onMute, covered = false, drafting = false }: { item: TodayItem; busy: boolean; onAct: (a: TodayActionView) => void; onDismiss: () => void; onMute: () => void; covered?: boolean; /** 「生成草稿」进行中（站内触达方案卡） */ drafting?: boolean }) {
  const v = todayViewOf(item);
  const [why, setWhy] = useState(false);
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
            <p id={`${id}-detail`} className="m-0 text-caption text-ink-3">
              {/* 出处最多三行：关键数字放在前半句，窄屏、英日文也看得到（P 流设计复核 C1） */}
              <span className="line-clamp-3" title={v.detail}>
                {v.detail}
              </span>
              {/* 为什么提醒这一条（h 流 2.2）：展开一句说明，键盘可达 */}
              <button type="button" data-today-why aria-expanded={why} aria-controls={`${id}-why`} onClick={() => setWhy((x) => !x)} className="relative hit-area rounded-xs text-accent-ink outline-none hover:underline focus-visible:shadow-focus">
                {why ? t("today::收起说明") : t("today::为什么提醒")}
              </button>
            </p>
            {why && (
              <p id={`${id}-why`} className="m-0 text-caption text-ink-2">
                {v.why}
              </p>
            )}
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
            {covered ? (
              <Button size="sm" variant="secondary" aria-describedby={`${id}-title`} data-today-action="decisions" onClick={() => go({ name: "decisions" })}>
                {t("decisions::已准备好，在等你处理")}
              </Button>
            ) : (
              v.actions.map((a) => (
                <Button key={a.id} size="sm" variant={a.primary ? "primary" : "secondary"} disabled={(busy && "prompt" in a) || (drafting && "draft" in a)} aria-busy={drafting && "draft" in a ? true : undefined} aria-describedby={`${id}-title`} data-today-action={a.id} onClick={() => onAct(a)}>
                  {drafting && "draft" in a && <Spinner className="size-3.5" />}
                  {a.label}
                </Button>
              ))
            )}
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
