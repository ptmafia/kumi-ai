import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Earth, MoreHorizontal, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Combobox } from "@/components/Combobox";
import { EmptyState } from "@/components/EmptyState";
import { go } from "@/app/useRoute";
import { toHash } from "@/app/routes";
import { formatDay, formatFullTime, formatListTime, formatTime } from "@/lib/format";
import { locale, t } from "@/lib/i18n";
import type { ApiError } from "@/lib/apiClient";
import { checkDomain, listDomains, listProfiles, reissueDomain, restartDomain, type DomainList as DomainListData, type DomainListItem } from "./api";
import { DomainStatus, Dot } from "./DomainStatus";
import { ChangeProfileDialog, DeleteDomainDialog } from "./DomainActions";
import { SetupGuideDialog } from "./SetupGuide";
import { POLL_MS, STATUS_FILTERS, UNBOUND, displayHost, groupDomains, hostMeta, needsPolling, ptengineCell, statusCopy, type DomainAction, type ProfileOption, type StatusFilter } from "./model";

/**
 * GET /api/domains 的状态（资产库用它决定「域名」类型出不出现、添加按钮是否到上限）。
 * polling = 域名列表正在显示：有接入中的行时每 30 秒刷新一次（页面在后台时不刷）。
 */
export function useDomainList(polling: boolean) {
  const [data, setData] = useState<DomainListData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const reload = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const r = await listDomains();
      if (mine === seq.current) (setData(r), setError(null));
    } catch (e) {
      if (mine === seq.current) setError((e as Error).message);
    }
  }, []);
  useEffect(() => void reload(), [reload]);
  const live = polling && !!data && needsPolling(data.items);
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => document.visibilityState !== "hidden" && void reload(), POLL_MS);
    // 切回这个标签页时马上刷新一次
    const onVisible = () => document.visibilityState === "visible" && void reload();
    document.addEventListener("visibilitychange", onVisible);
    return () => (clearInterval(timer), document.removeEventListener("visibilitychange", onVisible));
  }, [live, reload]);
  return { data, error, reload, enabled: !!data?.enabled };
}

type Pending = { type: "guide" | "profile" | "delete"; item: DomainListItem } | null;

const GRID = "grid grid-cols-[minmax(0,1.15fr)_minmax(0,1.5fr)_8.5rem_3rem_2rem] items-center gap-3";

/**
 * 资产库选中「域名」类型时的列表（设计 §7 A）：按档案分组（未归属的一组放最后），按档案 / 状态筛选、按主机名或档案名搜索（搜索框在页头）；
 * 每行主机名（Unicode 与 punycode）、状态点 + 文案 + 下一步、Ptengine 采集、使用中的页面数、更多菜单（检测 / 接入指引 / 重新签发 / 改档案 / 详情 / 删除）。
 */
export function DomainList({ domains, query, onClearQuery, canWrite, onAdd }: { domains: ReturnType<typeof useDomainList>; query: string; onClearQuery: () => void; canWrite: boolean; onAdd: () => void }) {
  const { data, error, reload } = domains;
  const [profiles, setProfiles] = useState<ProfileOption[] | null>(null);
  const [profileFilter, setProfileFilter] = useState("all");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [pending, setPending] = useState<Pending>(null);
  const loadProfiles = useCallback(() => listProfiles().then(setProfiles, () => setProfiles([])), []);
  useEffect(() => void loadProfiles(), [loadProfiles]);

  const items = useMemo(() => data?.items ?? [], [data]);
  const grouped = useMemo(() => groupDomains(items, profiles ?? [], { q: query, profile: profileFilter, status, lang: locale() }), [items, profiles, query, profileFilter, status]);
  // 档案筛选的选项：出现在列表里的档案（带个数），未归属一项放最后；40+ 档案时选择器自带搜索
  const profileOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const d of items) counts.set(d.profileAssetId ?? UNBOUND, (counts.get(d.profileAssetId ?? UNBOUND) ?? 0) + 1);
    const named = (profiles ?? []).filter((p) => counts.has(p.id)).map((p) => ({ value: p.id, label: p.name, description: p.domains.slice(0, 2).join(" · "), keywords: p.domains, aside: <span className="text-micro text-ink-3 tabular-nums">{counts.get(p.id)}</span> }));
    return [
      { value: "all", label: t("全部档案") },
      ...named,
      ...(counts.has(UNBOUND) ? [{ value: UNBOUND, label: t("未归属档案"), aside: <span className="text-micro text-ink-3 tabular-nums">{counts.get(UNBOUND)}</span> }] : []),
    ];
  }, [items, profiles]);
  const multiProfile = profileOptions.length > 2;
  const hasProfiles = (profiles ?? []).some((p) => p.editable);

  const act = async (item: DomainListItem, a: DomainAction | "check") => {
    if (a === "guide") return setPending({ type: "guide", item });
    if (a === "bind_profile") return setPending({ type: "profile", item });
    const host = displayHost(item.host, item.unicode).primary;
    try {
      if (a === "check") {
        const v = await checkDomain(item.id);
        const c = statusCopy({ status: v.status, lastCheckCode: v.check.code, checkDetail: v.check.detail, nextAction: v.nextAction, profileAssetId: v.profile?.id ?? null });
        toast.success(t("已检测 {host}", { host }), { description: c.reason ? `${c.label} · ${c.reason}` : c.label });
      } else if (a === "reissue") {
        await reissueDomain(item.id);
        toast.success(t("已重新签发，证书通常几分钟就好"), { description: host });
      } else if (a === "restart") {
        await restartDomain(item.id);
        toast.success(t("已重新开始，照接入指引改好 DNS 就行"), { description: host });
        setPending({ type: "guide", item });
      }
      await reload();
    } catch (e) {
      const err = e as ApiError;
      if (err.code === "domain_busy") toast.info(t("Kumi 正在检测这个域名，几秒后结果会自动更新"));
      else toast.error(err.message, { description: host });
    }
  };

  if (error && !data)
    return (
      <EmptyState
        compact
        className="flex-none"
        title={t("域名加载失败")}
        description={error}
        action={
          <Button variant="secondary" size="sm" onClick={() => void reload()}>
            {t("重试")}
          </Button>
        }
      />
    );
  if (!data || !profiles)
    return (
      <div className="mx-4 mt-1 mb-8 flex flex-col gap-3 rounded-lg border border-border-soft bg-surface p-4 md:mx-8" aria-busy aria-label={t("正在加载域名…")} data-domains-loading>
        {[0, 1, 2].map((i) => (
          <div key={i} className={GRID}>
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-full" />
            <span />
          </div>
        ))}
      </div>
    );
  if (!items.length)
    return (
      <>
        <EmptyState
          className="flex-none"
          icon={Earth}
          title={t("把自己的域名接到 Kumi")}
          description={
            <>
              {t("落地页用你的地址打开（例 lp.yoursite.com/spring），自动带上 Ptengine 追踪代码、计入对应档案。改两条 DNS 记录，Kumi 会自动签发 HTTPS 证书。")}
              {!profiles.length && <span className="mt-2 block text-caption text-ink-3">{t("还没导入 Ptengine 档案？也可以先加域名，之后再归到档案。")}</span>}
            </>
          }
          action={
            canWrite ? (
              <Button onClick={onAdd} data-domains-empty-add>
                <Plus />
                {t("添加域名")}
              </Button>
            ) : undefined
          }
        />
        {renderPending()}
      </>
    );

  const atLimit = data.used >= data.limit;
  const filtered = !!query.trim() || profileFilter !== "all" || status !== "all";

  function renderPending() {
    if (!pending) return null;
    if (pending.type === "guide") return <SetupGuideDialog domainId={pending.item.id} onClose={() => setPending(null)} onChanged={() => void reload()} />;
    if (pending.type === "profile") return <ChangeProfileDialog domain={pending.item} profiles={profiles ?? []} onClose={() => setPending(null)} onDone={() => void reload()} />;
    return <DeleteDomainDialog domainId={pending.item.id} onClose={() => setPending(null)} onDone={reload} />;
  }

  return (
    <div className="mx-4 mt-1 mb-8 flex flex-col gap-2 md:mx-8" data-domain-list>
      <div className="flex flex-wrap items-center gap-2">
        {multiProfile && (
          <div className="w-56">
            <Combobox label={t("档案")} searchPlaceholder={t("搜索档案（名称、域名）")} options={profileOptions} value={profileFilter} onChange={setProfileFilter} data-domains-profile-filter />
          </div>
        )}
        <Select value={status} onValueChange={(v) => setStatus(v as StatusFilter)}>
          <SelectTrigger size="sm" className="w-auto" aria-label={t("状态")} data-domains-status-filter>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {STATUS_FILTERS.map((o) => (
              <SelectItem key={o.value} value={o.value}>
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="ml-auto text-caption text-ink-3 tabular-nums" data-domains-count>
          {filtered && t("显示 {shown} / 共 {total} 个域名", { shown: grouped.shown, total: items.length })}
          {filtered && " · "}
          {t("已添加 {used} / {limit} 个域名", { used: data.used, limit: data.limit })}
        </span>
      </div>
      {atLimit && (
        <p role="note" className="m-0 rounded-md bg-warn-surface px-3 py-2 text-caption text-warn-fg" data-domains-limit>
          {t("已有 {used} 个域名，达到工作空间上限（{limit} 个）。删掉不用的域名后再添加。", { used: data.used, limit: data.limit })}
        </p>
      )}
      {grouped.shown === 0 ? (
        <EmptyState
          compact
          className="flex-none rounded-lg border border-border-soft bg-surface"
          title={query.trim() ? t("没有匹配「{q}」的域名", { q: query.trim() }) : t("没有符合筛选的域名")}
          action={
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                onClearQuery();
                setProfileFilter("all");
                setStatus("all");
              }}
            >
              {query.trim() ? t("清空搜索") : t("清除筛选")}
            </Button>
          }
        />
      ) : (
        <div className="rounded-lg border border-border-soft bg-surface">
          <div aria-hidden className={`${GRID} sticky top-(--page-header-h) z-10 rounded-t-lg border-b border-divider bg-surface px-4 py-2 text-caption font-medium text-ink-3`}>
            <span>{t("域名")}</span>
            <span>{t("状态 · 下一步")}</span>
            <span>{t("Ptengine 采集")}</span>
            <span className="text-right">{t("domain::页面")}</span>
            <span />
          </div>
          {grouped.groups.map((g) => (
            <section key={g.key} aria-label={g.name} data-domain-group={g.key}>
              {grouped.showHeaders && (
                <h2 className="m-0 flex flex-wrap items-baseline gap-x-2 border-b border-divider bg-surface-2 px-4 py-1.5 text-caption font-normal text-ink-3">
                  <span className="font-medium text-ink" data-user-content>
                    {g.name}
                  </span>
                  {g.key === UNBOUND ? (
                    <span>{t("不计入任何 Ptengine 档案，页面不带追踪代码")}</span>
                  ) : (
                    <span>
                      {g.domains.length ? [t("domain::档案"), ...g.domains.slice(0, 2), ""].join(" · ") : ""}
                      {t("{n} 个域名", { n: g.items.length })}
                    </span>
                  )}
                </h2>
              )}
              <ul className="m-0 list-none p-0">
                {g.items.map((d) => (
                  <Row key={d.id} d={d} canWrite={canWrite} hasProfiles={hasProfiles} onAct={(a) => void act(d, a)} onPick={(type) => setPending({ type, item: d })} />
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
      {renderPending()}
    </div>
  );
}

function Row({ d, canWrite, hasProfiles, onAct, onPick }: { d: DomainListItem; canWrite: boolean; hasProfiles: boolean; onAct: (a: DomainAction | "check") => void; onPick: (t: "guide" | "profile" | "delete") => void }) {
  const shown = displayHost(d.host, d.unicode);
  const canEdit = canWrite && d.permission !== "view";
  const pt = ptengineCell(d.ptengineReg);
  const meta = hostMeta(d, { day: formatDay, ago: formatListTime, time: formatTime });
  return (
    <li className={`${GRID} border-b border-divider px-4 py-2.5 last:border-b-0`} data-domain-row={d.host} data-status={d.status}>
      <span className="flex min-w-0 flex-col">
        <a href={toHash({ name: "asset", assetId: d.id })} className="relative hit-area w-fit max-w-full text-ui font-medium [overflow-wrap:anywhere] text-ink no-underline hover:underline" title={shown.secondary ? `${shown.primary}\n${shown.secondary}` : shown.primary} data-user-content>
          {shown.primary}
        </a>
        {shown.secondary && <span className="text-micro [overflow-wrap:anywhere] text-ink-3">{shown.secondary}</span>}
        <span className="text-caption text-ink-3" title={formatFullTime(d.activeAt ?? d.checkAt ?? d.createdAt)}>
          {meta}
        </span>
      </span>
      <DomainStatus domain={d} canEdit={canEdit} hasProfiles={hasProfiles} onAction={onAct} />
      <span className="flex min-w-0 items-center gap-1.5 text-caption text-ink-2" title={d.ptengineReg === "none" ? t("不计入任何 Ptengine 档案，页面不带追踪代码") : undefined}>
        {d.ptengineReg !== "none" && <Dot tone={pt.tone} />}
        <span className={d.ptengineReg === "none" ? "text-ink-3" : undefined}>{pt.label}</span>
      </span>
      <span className="text-right text-ui text-ink-2 tabular-nums" title={t("使用中的页面：{n}", { n: d.pages })}>
        {d.pages}
      </span>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" aria-label={t("{name} 的操作", { name: shown.primary })} data-domain-menu>
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-52">
          {d.status !== "expired" && <DropdownMenuItem onSelect={() => onAct("check")}>{t("立即检测")}</DropdownMenuItem>}
          <DropdownMenuItem onSelect={() => onPick("guide")}>{t("查看接入指引")}</DropdownMenuItem>
          {canEdit && d.nextAction === "reissue" && <DropdownMenuItem onSelect={() => onAct("reissue")}>{t("重新签发证书")}</DropdownMenuItem>}
          {canEdit && d.status === "expired" && <DropdownMenuItem onSelect={() => onAct("restart")}>{t("domain::重新开始")}</DropdownMenuItem>}
          {canEdit && hasProfiles && <DropdownMenuItem onSelect={() => onPick("profile")}>{t("更改档案…")}</DropdownMenuItem>}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => go({ name: "asset", assetId: d.id })}>{t("打开域名详情")}</DropdownMenuItem>
          {canWrite && d.permission === "manage" && (
            <DropdownMenuItem variant="destructive" onSelect={() => onPick("delete")}>
              {t("删除…")}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}

