import { useMemo, useState } from "react";
import { MoreHorizontal } from "lucide-react";
import type { Bootstrap } from "../../../shared/types";
import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/PageHeader";
import { SearchInput } from "@/components/SearchInput";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Segmented } from "@/components/ui/segmented";
import { SessionActionItems, useSessionActions } from "@/app/sessionActions";
import { SessionBadges } from "@/app/SessionBadges";
import { sessionBadges, sessionDisplayName } from "@/app/sessions";
import { go } from "@/app/useRoute";
import { formatFullTime, formatListTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { sessionsEmptyText } from "@/features/home/SharedHome";
import { filterSessions, sessionsOfKind, type SessionKindFilter } from "./filter";

/**
 * 全部会话（spec §7.8）：搜索、进行中 / 已归档切换；数据受 bootstrap 最多 300 条的限制。
 * 类型筛选（feat/sidebar）：默认只列会话（含应用发起的），调试会话、评估会话各有一个筛选项——侧边栏「最近」不列它们，在这里找。
 * 没有调试 / 评估会话时不显示类型筛选。
 */
export function SessionsPage({ data, refresh }: { data: Bootstrap; refresh: () => Promise<void> }) {
  const [archived, setArchived] = useState(false);
  const [q, setQ] = useState("");
  const [picked, setKind] = useState<SessionKindFilter>("conversations");
  const kinds = (["conversations", "debug", "eval"] as const).filter((k) => k === "conversations" || sessionsOfKind(data.sessions, k).length > 0);
  const kind = kinds.includes(picked) ? picked : "conversations";
  const list = useMemo(() => filterSessions(data.sessions, { archived, query: q, kind }), [data.sessions, archived, q, kind]);
  const { run, dialogs } = useSessionActions({ data, refresh, currentSessionId: null });
  const ofKind = sessionsOfKind(data.sessions, kind);
  const active = ofKind.filter((s) => !s.archived).length;
  const KIND_LABEL: Record<SessionKindFilter, string> = { conversations: t("sessions::会话"), debug: t("调试"), eval: t("sessions::评估") };
  const agentName = (id: string) => data.resources.find((r) => r.id === id)?.name ?? t("已删除的 Agent");

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <PageHeader title={t("全部会话")} description={t("搜索会话，或查看已归档的会话。")} />
      <div className="flex flex-wrap items-center gap-3 px-4 md:px-8 pb-3">
        <SearchInput value={q} onChange={setQ} placeholder={t("搜索会话")} className="w-72" />
        {kinds.length > 1 && <Segmented aria-label={t("会话类型")} value={kind} onChange={setKind} options={kinds.map((k) => ({ value: k, label: KIND_LABEL[k] }))} />}
        <Segmented
          aria-label={t("会话范围")}
          value={archived ? "archived" : "active"}
          onChange={(v) => setArchived(v === "archived")}
          options={[
            { value: "active", label: t("进行中 {n}", { n: active }) },
            { value: "archived", label: t("已归档 {n}", { n: ofKind.length - active }) },
          ]}
        />
      </div>
      <div className="mx-4 md:mx-8 mb-4 overflow-hidden rounded-lg border border-border-soft bg-surface">
        {list.length === 0 ? (
          <EmptyState
            compact
            title={q.trim() ? t("没有匹配「{q}」的会话", { q: q.trim() }) : archived ? t("没有已归档的会话") : t("还没有会话")}
            description={!q.trim() && !archived && kind === "conversations" ? sessionsEmptyText(data.workspace.role) : undefined}
            action={
              q.trim() ? (
                <Button variant="secondary" size="sm" onClick={() => setQ("")}>
                  {t("清空搜索")}
                </Button>
              ) : undefined
            }
          />
        ) : (
          <ul className="m-0 list-none p-0">
            {list.map((s) => {
              const b = sessionBadges(s, data.runs);
              return (
                <li key={s.id} className="flex items-center gap-2 border-b border-divider px-4 py-2.5 last:border-0 hover:bg-hover">
                  <button type="button" onClick={() => go({ name: "chat", sessionId: s.id })} className="flex min-w-0 flex-1 items-center gap-3 text-left outline-none focus-visible:shadow-focus">
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <SessionBadges badges={b}>
                          <span className="truncate text-ui font-medium text-ink">{sessionDisplayName(s)}</span>
                        </SessionBadges>
                      </span>
                      <span className="block truncate text-caption text-ink-3">{agentName(s.agentId)}</span>
                    </span>
                    <span className="shrink-0 text-caption tabular-nums text-ink-3" title={formatFullTime(s.updatedAt)}>{formatListTime(s.updatedAt)}</span>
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
          </ul>
        )}
      </div>
      {data.sessions.length >= 300 && <p className="mx-4 md:mx-8 mt-0 mb-8 text-caption text-ink-3">{t("显示最近 300 个会话。")}</p>}
      {dialogs}
    </div>
  );
}
