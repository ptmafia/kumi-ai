// 资产库「类型：站内触达」时的专用列表（计划 2026-11-22-ptengine-native Task 30；设计 §9.4；静态稿 p5-01）：
// 列 = 站内触达（形式 + 文案 + 出现时机 · 频次）/ 人群 / 投放在（多个档案时第二行写档案）/ 近 7 天（曝光 · 点击率 · 表单提交，单独加载）/ 状态 / ⋯。
// 筛选：档案（只有一个档案时不出现）、状态；搜索框在页头（文案、人群、页面）。空状态三个起点直接打开新建对话框并预选。
// 档案套餐不含站内触达 / 需要重新连接：列表上方一条说明（不是管理者写该找谁）。
import { useCallback, useEffect, useMemo, useState } from "react";
import { MoreHorizontal, Pause, Plus, Users } from "lucide-react";
import { del } from "@/api";
import { go } from "@/app/useRoute";
import { toHash } from "@/app/routes";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Combobox } from "@/components/Combobox";
import { EmptyState } from "@/components/EmptyState";
import { formatFullTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { toastTrashed } from "@/features/assets/assetUi";
import type { OnsiteListItem, OnsiteProfileState } from "../../../shared/onsite/api.ts";
import { duplicateOnsite, listOnsite, onsiteProfiles, onsiteStats } from "./api";
import type { OnsiteStats } from "../../../shared/onsite/report.ts";
import { ONSITE_STATUS_FILTERS, filterItems, listColumns, metricCell, type Tone } from "./model";
import { PublishDialog } from "./PublishDialog";
import type { OnsiteTouchpoint } from "./model";

const GRID = "grid grid-cols-[minmax(0,1.6fr)_minmax(0,1.1fr)_minmax(0,1.2fr)_9rem_2rem] items-center gap-3 min-[1200px]:grid-cols-[minmax(0,1.6fr)_minmax(0,1.1fr)_minmax(0,1.2fr)_9.5rem_9rem_2rem]";
const DOT: Record<Tone, string> = { ok: "bg-ok-mark", info: "bg-info-fg", warn: "bg-warn-fg", err: "bg-err-fg", neutral: "bg-ink-4" };

/** 列表、档案、近 7 天（资产库与档案详情、发布页共用的取数） */
export function useOnsiteList(on: boolean) {
  const [items, setItems] = useState<OnsiteListItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    try {
      setItems((await listOnsite()).items);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => {
    if (on) void reload();
  }, [on, reload]);
  return { items, error, reload };
}

export function OnsiteList({ query, onClearQuery, canWrite, me, initialProfile, onNew }: { query: string; onClearQuery: () => void; canWrite: boolean; me: string; initialProfile?: string; onNew: (from: OnsiteTouchpoint) => void }) {
  const { items, error, reload } = useOnsiteList(true);
  const [profiles, setProfiles] = useState<OnsiteProfileState[] | null>(null);
  useEffect(() => {
    onsiteProfiles().then((r) => setProfiles(r.items), () => setProfiles([]));
  }, []);
  const [profile, setProfile] = useState(initialProfile ?? "all");
  const [status, setStatus] = useState("all");
  // 近 7 天：列表先出来，数字单独取
  const [stats, setStats] = useState<Map<string, OnsiteStats>>(new Map());
  const [statsError, setStatsError] = useState<string | null>(null);
  // 投放过的才取（一次最多 100 条，多的分批）
  const ids = useMemo(() => (items ?? []).filter((i) => i.publishedAt != null || (i.status !== "draft" && i.status !== "publishing")).map((i) => i.id).join(","), [items]);
  useEffect(() => {
    if (!ids) return;
    let live = true;
    const all = ids.split(",");
    const batches = Array.from({ length: Math.ceil(all.length / 100) }, (_, k) => all.slice(k * 100, k * 100 + 100));
    Promise.all(batches.map((b) => onsiteStats(b))).then(
      (rs) => live && (setStats(new Map(rs.flatMap((r) => r.items).map((m) => [m.id, m]))), setStatsError(null)),
      (e) => live && setStatsError((e as Error).message),
    );
    return () => void (live = false);
  }, [ids]);
  // 后台在做（发布中 / 更新中）时每 5 秒刷新一次
  const busy = !!items?.some((i) => i.progress?.running);
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => document.visibilityState !== "hidden" && void reload(), 5000);
    return () => clearInterval(timer);
  }, [busy, reload]);
  const [stopping, setStopping] = useState<string | null>(null);

  const multiProfile = (profiles?.length ?? 0) > 1 || new Set((items ?? []).map((i) => i.profile.id)).size > 1;
  const shown = useMemo(() => filterItems(items ?? [], { profile, status, q: query }), [items, profile, status, query]);
  const profileOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const i of items ?? []) counts.set(i.profile.id, (counts.get(i.profile.id) ?? 0) + 1);
    return [{ value: "all", label: t("档案：全部（{n}）", { n: profiles?.length ?? counts.size }) }, ...(profiles ?? []).map((p) => ({ value: p.id, label: p.name, aside: <span className="text-micro text-ink-3 tabular-nums">{counts.get(p.id) ?? 0}</span> }))];
  }, [items, profiles]);
  const troubled = (profiles ?? []).filter((p) => p.status === "reconnect" || p.plan === "excluded");

  const act = async (item: OnsiteListItem, a: "duplicate" | "trash") => {
    try {
      if (a === "duplicate") {
        const v = await duplicateOnsite(item.id);
        toast.success(t("已复制为新草稿"), { description: v.name, action: { label: t("打开"), onClick: () => go({ name: "onsiteEdit", id: v.id }) } });
      } else {
        await del(`/assets/${item.id}`);
        toastTrashed(item, reload);
      }
      await reload();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  if (error && !items)
    return (
      <EmptyState
        compact
        className="flex-none"
        title={t("站内触达加载失败")}
        description={error}
        action={
          <Button variant="secondary" size="sm" onClick={() => void reload()}>
            {t("重试")}
          </Button>
        }
      />
    );
  if (!items)
    return (
      <div className="mx-4 mt-1 mb-8 flex flex-col gap-3 rounded-lg border border-border-soft bg-surface p-4 md:mx-8" aria-busy aria-label={t("正在加载站内触达…")} data-onsite-list-loading>
        {[0, 1, 2].map((i) => (
          <div key={i} className={GRID}>
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-4 w-full max-[1199px]:hidden" />
            <Skeleton className="h-4 w-2/3" />
            <span />
          </div>
        ))}
      </div>
    );
  if (!items.length)
    return (
      <div className="mx-4 mt-1 mb-8 md:mx-8" data-onsite-list-empty>
        <div className="mx-auto flex max-w-[640px] flex-col items-center gap-4 rounded-lg border border-border-soft bg-surface px-6 py-8 text-center">
          <div className="flex flex-col gap-1.5">
            <h2 className="m-0 text-heading font-semibold text-ink">{t("对不同的人，说不同的话")}</h2>
            <p className="m-0 text-ui text-ink-2">{t("从本体里的人群或企划画像出发，AI 写好弹窗或悬浮条，投到你的落地页和网站上；效果回到本体。")}</p>
          </div>
          {canWrite && (
            <div className="grid w-full grid-cols-1 gap-2 text-left sm:grid-cols-3">
              {(
                [
                  ["segment", t("从本体人群"), t("回访没领取的、会员、广告新访客…")],
                  ["persona", t("从企划画像"), t("画像的 JTBD 和诉求一起带进来")],
                  ["sentence", t("一句话"), t("「给第一次来的人一个免运费的顶部条」")],
                ] as const
              ).map(([k, title, desc]) => (
                <button
                  key={k}
                  type="button"
                  className="flex flex-col gap-1 rounded-lg border border-border-soft px-3 py-3 text-left outline-none transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus"
                  onClick={() => onNew({ from: "library", start: k })}
                  data-onsite-empty-start={k}
                >
                  <span className="text-ui font-medium text-ink">{title}</span>
                  <span className="text-caption text-ink-3">{desc}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    );

  const filtered = !!query.trim() || profile !== "all" || status !== "all";
  return (
    <div className="mx-4 mt-1 mb-8 flex flex-col gap-2 md:mx-8" data-onsite-list>
      <div className="flex flex-wrap items-center gap-2">
        {multiProfile && (
          <div className="w-56">
            <Combobox label={t("档案")} searchPlaceholder={t("搜索档案")} options={profileOptions} value={profile} onChange={setProfile} data-onsite-profile-filter />
          </div>
        )}
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger className="w-auto" aria-label={t("状态")} data-onsite-status-filter>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {ONSITE_STATUS_FILTERS.map((o) => (
              <SelectItem key={o.value} value={o.value}>
                {o.label()}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="ml-auto text-caption text-ink-3 tabular-nums">
          {filtered && t("显示 {shown} / 共 {total} 条", { shown: shown.length, total: items.length })}
          {/* 「近 7 天」一列窄时收起，说明跟着收起 */}
          <span className="max-[1199px]:hidden">
            {filtered && " · "}
            {t("onsite-data::近 7 天：曝光 · 点击率 · 表单提交（每小时更新）")}
          </span>
        </span>
      </div>
      {troubled.map((p) => (
        <p key={p.id} role="note" className={cn("m-0 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md px-3 py-2 text-caption", p.status === "reconnect" ? "bg-err-bg text-err-fg" : "bg-warn-surface text-warn-fg")} data-onsite-profile-note={p.status === "reconnect" ? "reconnect" : "plan"}>
          {p.status === "reconnect" ? (
            <>
              <span>{t("档案「{name}」需要重新连接：投放照常进行，数据暂时不更新，也不能修改。", { name: p.name })}</span>
              {p.canReconnect ? (
                <Button size="sm" variant="secondary" onClick={() => go({ name: "asset", assetId: p.id })}>
                  {t("重新连接")}
                </Button>
              ) : (
                p.contact && <span>{t("请联系 {name}", { name: p.contact })}</span>
              )}
            </>
          ) : (
            <>
              <span>{t("档案「{name}」的 Ptengine 套餐不含站内触达（或已达到可投放数量上限）。已有的草稿保留，升级后就能发布。", { name: p.name })}</span>
              <a href={p.ptengineUrl} target="_blank" rel="noreferrer noopener" className="relative hit-area text-accent-ink">
                {t("到 Ptengine 升级 ↗")}
              </a>
            </>
          )}
        </p>
      ))}
      {!shown.length ? (
        <div className="flex flex-col items-center gap-2 rounded-lg border border-border-soft bg-surface px-4 py-6 text-center" data-onsite-list-nomatch>
          <p className="m-0 text-ui text-ink-2">{query.trim() ? t("没有匹配「{q}」的站内触达", { q: query.trim() }) : t("没有符合筛选的站内触达")}</p>
          <span className="flex gap-2">
            <Button variant="secondary" size="sm" onClick={() => (onClearQuery(), setProfile("all"), setStatus("all"))}>
              {query.trim() ? t("清空搜索") : t("清除筛选")}
            </Button>
            {canWrite && (
              <Button size="sm" onClick={() => onNew(profile !== "all" ? { from: "profile", profileId: profile } : { from: "library" })}>
                <Plus />
                {t("新建站内触达")}
              </Button>
            )}
          </span>
        </div>
      ) : (
        <div className="rounded-lg border border-border-soft bg-surface">
          <div aria-hidden data-onsite-list-head className={`${GRID} sticky top-(--page-header-h) z-10 rounded-t-lg border-b border-divider bg-surface px-4 py-2 text-caption font-medium text-ink-3`}>
            <span>{t("kind::站内触达")}</span>
            <span>{t("onsite-col::人群")}</span>
            <span>{t("投放在")}</span>
            <span className="max-[1199px]:hidden">{t("onsite-col::近 7 天")}</span>
            <span>{t("状态")}</span>
            <span />
          </div>
          <ul className="m-0 list-none p-0" aria-label={t("kind::站内触达")}>
            {shown.map((item) => (
              <Row key={item.id} item={item} cols={listColumns(item, { multiProfile, me })} metric={metricCell(item, stats.get(item.id), statsError)} canWrite={canWrite} onAct={(a) => void act(item, a)} onStop={() => setStopping(item.id)} />
            ))}
          </ul>
        </div>
      )}
      {stopping && <PublishDialog mode={{ kind: "stop", id: stopping }} canEdit onClose={() => (setStopping(null), void reload())} onChange={() => void reload()} />}
    </div>
  );
}

function Row({ item, cols, metric: m, canWrite, onAct, onStop }: { item: OnsiteListItem; cols: ReturnType<typeof listColumns>; metric: ReturnType<typeof metricCell>; canWrite: boolean; onAct: (a: "duplicate" | "trash") => void; onStop: () => void }) {
  const edit = canWrite && item.permission !== "view";
  const live = item.status === "live" || item.status === "scheduled";
  const trashable = item.status === "draft" || item.status === "stopped";
  return (
    <li className={`${GRID} border-b border-divider px-4 py-2.5 last:border-b-0`} data-onsite-row={item.id} data-status={item.status}>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="shrink-0 rounded-xs bg-surface-2 px-1.5 py-px text-micro text-ink-3">{cols.form}</span>
          <a href={toHash({ name: "onsiteEdit", id: item.id })} className="relative hit-area flex min-w-0 text-ui font-medium text-ink no-underline hover:underline" title={item.name} data-user-content>
            <span className="min-w-0 truncate">{cols.title}</span>
          </a>
        </span>
        <span className="truncate text-caption text-ink-3" title={cols.when}>
          {cols.when}
        </span>
      </span>
      <span className="flex min-w-0 flex-col items-start gap-0.5">
        <span className={cn("max-w-full truncate rounded-full px-2 py-px text-caption", cols.audience.kind === "all" ? "bg-surface-2 text-ink-2" : "bg-accent-soft text-ink")} title={cols.audience.label} data-user-content>
          {cols.audience.label}
        </span>
        {cols.audience.sub && (
          <span className="max-w-full truncate text-micro text-ink-3" title={cols.audience.sub} {...(cols.audience.kind === "persona" ? { "data-user-content": true } : {})}>
            {cols.audience.sub}
          </span>
        )}
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-ui text-ink" title={cols.target.label} data-user-content>
          {cols.target.label}
        </span>
        {cols.target.sub && (
          <span className="truncate text-caption text-ink-3" data-user-content>
            {cols.target.sub}
          </span>
        )}
      </span>
      <span className="text-ui text-ink-2 tabular-nums max-[1199px]:hidden" title={m.title ?? undefined} data-onsite-metric={m.loading ? "loading" : /\d/.test(m.text) ? "ok" : "none"}>
        {m.loading ? <Skeleton className="h-4 w-24" /> : m.text}
      </span>
      <span className="flex min-w-0 items-center gap-1.5 text-caption text-ink-2" title={cols.status.title ?? (item.publishedAt ? t("开始投放：{time}", { time: formatFullTime(item.publishedAt) }) : undefined)} data-onsite-status={item.status}>
        <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", DOT[cols.status.tone])} />
        <span className="truncate">{cols.status.label}</span>
      </span>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" aria-label={t("「{name}」的操作", { name: item.name })} data-onsite-row-menu>
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-48">
          <DropdownMenuItem onSelect={() => go({ name: "onsiteEdit", id: item.id })}>{t("打开")}</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => go({ name: "onsiteEdit", id: item.id, tab: "rules" })}>
            <Users />
            {t("投放设置")}
          </DropdownMenuItem>
          {canWrite && <DropdownMenuItem onSelect={() => onAct("duplicate")}>{t("复制为新草稿")}</DropdownMenuItem>}
          {edit && (live || item.status === "stopped" || trashable) && <DropdownMenuSeparator />}
          {edit && live && !item.progress && (
            <DropdownMenuItem onSelect={onStop} data-onsite-row-stop>
              <Pause />
              {t("停止投放…")}
            </DropdownMenuItem>
          )}
          {item.permission === "manage" && canWrite && (
            <DropdownMenuItem variant="destructive" disabled={!trashable} onSelect={() => trashable && onAct("trash")} title={trashable ? undefined : t("投放中的先停止，再移到回收站")} data-onsite-row-trash>
              {trashable ? t("移到回收站") : t("移到回收站（先停止投放）")}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}
