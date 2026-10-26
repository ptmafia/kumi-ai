import { useEffect, useRef, useState } from "react";
import { ListFilter, MoreHorizontal } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { listedAgents } from "@/features/connections/agents/model";
import type { Bootstrap, Session } from "../../../shared/types";
import { EmptyState } from "@/components/EmptyState";
import { AgentCombobox } from "@/components/AgentCombobox";
import { PageHeader, FilterRow } from "@/components/PageHeader";
import { SearchInput } from "@/components/SearchInput";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Segmented } from "@/components/ui/segmented";
import { Spinner } from "@/components/ui/spinner";
import { SessionActionItems, useSessionActions } from "@/app/sessionActions";
import { SessionBadges } from "@/app/SessionBadges";
import { sessionBadges, sessionDisplayName } from "@/app/sessions";
import { buildListHint, buildListLabel, buildListTag } from "@/features/conversation/buildBadge";
import { hatchListTag } from "@/features/hatch/model";
import { HatchTag } from "@/features/hatch/HatchRing";
import { go } from "@/app/useRoute";
import { onSessionRead } from "@/app/unread";
import type { SessionPageKind } from "@/app/routes";
import { formatFullTime, formatListTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { pageFooter } from "@/lib/pagedList";
import { usePagedList } from "@/lib/usePagedList";
import { sessionsEmptyText } from "@/features/home/SharedHome";
import { SESSION_KIND_FILTERS, sessionKindLabel, sessionListPath, type SessionKindFilter } from "./filter";

/**
 * 全部会话（spec §7.8，规模化审查 S-10）：服务端分页（滚到底自动加载下一页）+ 类型 / 进行中与已归档 / Agent 筛选 + 搜索
 * （名称与最后一次提问）+「已显示 n / 共 m 项」。默认只列真实会话；调试、应用发起、外部调用各一项筛选，评估会话从评估页进入。
 * 可见范围 = 自己的 + 分享给我的（工作空间所有者也看不到别人的私有会话）。q / kind 可以从 ⌘K 的「查看全部」带过来。
 */
export function SessionsPage({ data, refresh, q: initialQ = "", kind: initialKind }: { data: Bootstrap; refresh: () => Promise<void>; q?: string; kind?: SessionPageKind }) {
  const [archived, setArchived] = useState(false);
  const [query, setQuery] = useState(initialQ);
  const [q, setQ] = useState(initialQ);
  const [kind, setKind] = useState<SessionKindFilter>(initialKind ?? "conversation");
  const [agentId, setAgentId] = useState("");
  // 搜索词停顿 250ms 再请求
  useEffect(() => {
    const timer = setTimeout(() => setQ(query), 250);
    return () => clearTimeout(timer);
  }, [query]);
  const scroller = useRef<HTMLDivElement>(null);
  const list = usePagedList<Session>((cursor) => sessionListPath({ kind, archived, agentId, q, cursor }), [kind, archived, agentId, q], scroller);
  const reloadAll = async () => {
    await refresh().catch(() => {});
    await list.reload();
  };
  const { run, dialogs } = useSessionActions({
    data,
    refresh: reloadAll,
    currentSessionId: null,
    // 改名 / 归档：就地改这一行（归档后不再属于当前的进行中 / 已归档筛选，拿掉）
    onChanged: (id, p) => list.update(id, (s) => (p.archived !== undefined && !!p.archived !== archived ? null : { ...s, ...p })),
  });
  // 按回答者筛：Kumi 在最前，再是列出的 Agent（不列内置的）
  const agents = [...(data.assistant?.agentId ? [{ id: data.assistant.agentId, name: "Kumi" }] : []), ...listedAgents(data).map((a) => ({ id: a.id, name: a.name, data: a.data }))];
  // 来源与回答者筛选收进「筛选」（一致性审查附录 A-18：默认只看我的真实会话，按内部来源分类不常驻）
  const filtered = kind !== "conversation" || !!agentId;
  const agentName = (id: string) => data.resources.find((r) => r.id === id)?.name ?? t("已删除的 Agent");
  // 运行状态以运行中的会话（轮询更新）为准
  const live = new Map(data.activeSessions.map((s) => [s.id, s]));
  const st = list.state;
  const items = st.status === "ready" ? st.items : [];
  // 在别的标签页 / 本页打开过的会话：未读点立即清掉（列表是进页面时取的）
  const [readIds, setReadIds] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => onSessionRead((id) => setReadIds((r) => new Set(r).add(id))), []);
  const searching = !!q.trim();
  const footer = st.status === "ready" ? pageFooter(items.length, st.total, !!st.nextCursor) : null;

  return (
    <div ref={scroller} className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      {/* 搜索与筛选在吸顶页头里，长列表滚下去仍可用（docs/ui-patterns.md「页头与表头吸顶」） */}
      <PageHeader title={t("全部会话")} description={t("搜索会话，或查看已归档的会话。")}>
        <FilterRow>
          <SearchInput value={query} onChange={setQuery} placeholder={t("搜索会话名称或提问")} className="w-72" />
          <Segmented
            aria-label={t("会话范围")}
            value={archived ? "archived" : "active"}
            onChange={(v) => setArchived(v === "archived")}
            options={[
              { value: "active", label: t("sessions::进行中") },
              { value: "archived", label: t("sessions::已归档") },
            ]}
          />
          <Popover>
            <PopoverTrigger asChild>
              <Button variant={filtered ? "secondary" : "ghost"} size="sm" data-sessions-filter>
                <ListFilter />
                {filtered ? t("筛选 · 已设置") : t("筛选")}
              </Button>
            </PopoverTrigger>
            <PopoverContent align="start" className="flex w-72 max-w-[calc(100vw-2rem)] flex-col gap-3">
              <div className="flex flex-col gap-1.5">
                <span className="text-caption font-medium text-ink-2">{t("来源")}</span>
                <Segmented aria-label={t("会话类型")} value={kind} onChange={setKind} options={SESSION_KIND_FILTERS.map((k) => ({ value: k, label: sessionKindLabel(k) }))} />
              </div>
              {agents.length > 1 && (
                <div className="flex flex-col gap-1.5">
                  <span className="text-caption font-medium text-ink-2">{t("回答者")}</span>
                  <AgentCombobox className="block w-full" label={t("按回答者筛选")} value={agentId} onChange={setAgentId} agents={agents} leading={[{ value: "", label: t("全部回答者") }]} />
                </div>
              )}
              {filtered && (
                <Button variant="ghost" size="sm" className="self-start" onClick={() => (setKind("conversation"), setAgentId(""))}>
                  {t("清空筛选")}
                </Button>
              )}
            </PopoverContent>
          </Popover>
        </FilterRow>
      </PageHeader>
      <div className="mx-4 md:mx-8 mb-4 shrink-0 overflow-hidden rounded-lg border border-border-soft bg-surface">
        {st.status === "loading" ? (
          <p className="m-0 flex items-center justify-center gap-2 px-4 py-6 text-caption text-ink-3">
            <Spinner label={t("正在加载…")} className="size-3.5" />
            {t("正在加载…")}
          </p>
        ) : st.status === "error" ? (
          <p role="alert" className="m-0 flex items-center justify-center gap-2 px-4 py-6 text-caption text-err-fg">
            {t("加载失败：{error}", { error: st.message })}
            <Button variant="link" size="sm" onClick={() => void list.reload()}>
              {t("重试")}
            </Button>
          </p>
        ) : items.length === 0 ? (
          <EmptyState
            compact
            title={searching ? t("没有匹配「{q}」的会话", { q: q.trim() }) : archived ? t("没有已归档的会话") : t("还没有会话")}
            description={!searching && !archived && kind === "conversation" && !agentId ? sessionsEmptyText(data.workspace.role) : undefined}
            action={
              searching ? (
                <Button variant="secondary" size="sm" onClick={() => setQuery("")}>
                  {t("清空搜索")}
                </Button>
              ) : undefined
            }
          />
        ) : (
          <ul className="m-0 list-none p-0">
            {items.map((s) => {
              const b = sessionBadges({ ...(live.get(s.id) ?? { ...s, activeRun: null }), unread: s.unread && !readIds.has(s.id) });
              return (
                <li key={s.id} className="flex items-center gap-2 border-b border-divider px-4 py-2.5 last:border-0 hover:bg-hover">
                  <button type="button" onClick={() => go({ name: "chat", sessionId: s.id })} className="relative hit-area flex min-w-0 flex-1 items-center gap-3 text-left outline-none focus-visible:shadow-focus">
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <SessionBadges badges={b}>
                          <span className="truncate text-ui font-medium text-ink" title={sessionDisplayName(s)}>
                            {sessionDisplayName(s)}
                          </span>
                        </SessionBadges>
                        {/* 搭建过的会话（UX 审查 #10，与侧栏一致）：小标签「搭建中 / 搭建」，悬停看「搭建 · 双 11 投放」 */}
                        {hatchListTag(data.hatch, s.id) ? (
                          <HatchTag tag={hatchListTag(data.hatch, s.id)!} className="px-2 py-px text-caption" />
                        ) : s.build && (
                          <span data-session-build className="shrink-0 rounded-full bg-surface-2 px-2 py-px text-caption text-ink-3" title={[buildListLabel(s.build), buildListHint(s.build)].filter(Boolean).join("\n") || undefined}>
                            {buildListTag(s.build)}
                          </span>
                        )}
                      </span>
                      <span className="block truncate text-caption text-ink-3" title={s.lastPreview ?? undefined}>
                        {agentName(s.agentId)}
                        {s.lastPreview ? ` · ${s.lastPreview}` : ""}
                      </span>
                    </span>
                    <span className="shrink-0 text-caption tabular-nums text-ink-3" title={formatFullTime(s.updatedAt)}>
                      {formatListTime(s.updatedAt)}
                    </span>
                  </button>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="icon-sm" aria-label={t("会话操作 · {name}", { name: sessionDisplayName(s) })}>
                        <MoreHorizontal />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-44">
                      <SessionActionItems session={s} role={data.workspace.role} onAction={(a) => run(a, s)} />
                    </DropdownMenuContent>
                  </DropdownMenu>
                </li>
              );
            })}
            {st.nextCursor && (
              <li ref={(el) => void (list.sentinel.current = el)} className="flex items-center justify-center gap-2 px-4 py-2.5 text-caption text-ink-3">
                {st.append.status === "loading" ? (
                  <>
                    <Spinner label={t("正在加载更多…")} className="size-3.5" />
                    {t("正在加载更多…")}
                  </>
                ) : st.append.status === "error" ? (
                  <span role="alert" className="flex items-center gap-2 text-err-fg">
                    {t("加载更多失败：{error}", { error: st.append.message })}
                    <Button variant="link" size="sm" onClick={() => void list.loadMore()}>
                      {t("重试")}
                    </Button>
                  </span>
                ) : (
                  <Button variant="ghost" size="sm" onClick={() => void list.loadMore()}>
                    {t("加载更多")}
                  </Button>
                )}
              </li>
            )}
          </ul>
        )}
      </div>
      {footer && <p className="mx-4 md:mx-8 mt-0 mb-8 text-right text-caption tabular-nums text-ink-3">{footer}</p>}
      {dialogs}
    </div>
  );
}
