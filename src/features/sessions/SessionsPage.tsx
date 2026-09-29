import { useMemo, useState } from "react";
import { MoreHorizontal } from "lucide-react";
import type { Bootstrap } from "../../../shared/types";
import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/PageHeader";
import { SearchInput } from "@/components/SearchInput";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Segmented } from "@/components/ui/segmented";
import { Spinner } from "@/components/ui/spinner";
import { SessionActionItems, useSessionActions } from "@/app/sessionActions";
import { sessionBadges } from "@/app/sessions";
import { go } from "@/app/useRoute";
import { formatTime } from "@/lib/format";
import { filterSessions } from "./filter";

/** 全部会话（spec §7.8）：搜索、进行中 / 已归档切换；数据受 bootstrap 最多 300 条的限制。 */
export function SessionsPage({ data, refresh }: { data: Bootstrap; refresh: () => Promise<void> }) {
  const [archived, setArchived] = useState(false);
  const [q, setQ] = useState("");
  const list = useMemo(() => filterSessions(data.sessions, { archived, query: q }), [data.sessions, archived, q]);
  const { run, dialogs } = useSessionActions({ data, refresh, currentSessionId: null });
  const active = data.sessions.filter((s) => !s.archived).length;
  const agentName = (id: string) => data.resources.find((r) => r.id === id)?.name ?? "已删除的 Agent";

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <PageHeader title="全部会话" description="搜索会话，或查看已归档的会话。" />
      <div className="flex items-center gap-3 px-8 pb-3">
        <SearchInput value={q} onChange={setQ} placeholder="搜索会话" className="w-72" />
        <Segmented
          aria-label="会话范围"
          value={archived ? "archived" : "active"}
          onChange={(v) => setArchived(v === "archived")}
          options={[
            { value: "active", label: `进行中 ${active}` },
            { value: "archived", label: `已归档 ${data.sessions.length - active}` },
          ]}
        />
      </div>
      <div className="mx-8 mb-4 overflow-hidden rounded-lg border border-border-soft bg-surface">
        {list.length === 0 ? (
          <EmptyState
            compact
            title={q.trim() ? `没有匹配"${q.trim()}"的会话` : archived ? "没有已归档的会话" : "还没有会话"}
            description={!q.trim() && !archived ? "在首页选一个 Agent，开始第一次对话。" : undefined}
            action={
              q.trim() ? (
                <Button variant="secondary" size="sm" onClick={() => setQ("")}>
                  清空搜索
                </Button>
              ) : undefined
            }
          />
        ) : (
          <ul className="m-0 list-none p-0">
            {list.map((s) => {
              const b = sessionBadges(s, data.runs);
              return (
                <li key={s.id} className="group flex items-center gap-2 border-b border-divider px-4 py-2.5 last:border-0 hover:bg-hover">
                  <button type="button" onClick={() => go({ name: "chat", sessionId: s.id })} className="flex min-w-0 flex-1 items-center gap-3 text-left outline-none focus-visible:shadow-focus">
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        {b.running && <Spinner label="运行中" className="size-3 text-ink-3" />}
                        <span className="truncate text-ui font-medium text-ink">{s.name}</span>
                        {b.awaitingApproval && (
                          <StatusPill tone="warn" icon={null}>
                            待审批
                          </StatusPill>
                        )}
                        {b.debug && (
                          <StatusPill tone="neutral" icon={null}>
                            调试
                          </StatusPill>
                        )}
                      </span>
                      <span className="block truncate text-caption text-ink-3">{agentName(s.agentId)}</span>
                    </span>
                    <span className="shrink-0 text-caption text-ink-3">{formatTime(s.updatedAt)}</span>
                  </button>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="icon-sm" aria-label={`会话操作 · ${s.name}`}>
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
      {data.sessions.length >= 300 && <p className="mx-8 mt-0 mb-8 text-caption text-ink-4">显示最近 300 个会话。</p>}
      {dialogs}
    </div>
  );
}
