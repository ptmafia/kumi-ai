import { useMemo, useState } from "react";
import { Bot, Plus } from "lucide-react";
import type { Bootstrap } from "../../../../shared/types";
import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/PageHeader";
import { PermissionNote } from "@/components/PermissionNote";
import { SearchInput } from "@/components/SearchInput";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { canEdit as canEditRole, canRun } from "@/app/permissions";
import { go } from "@/app/useRoute";
import { t } from "@/lib/i18n";
import { useAgentActions } from "../agentActions";
import {
  agentMetaLine,
  deleteBlockedReason,
  filterAgents,
  recentRunCount,
  recentRunsText,
  statusCounts,
  type AgentResource,
  type StatusFilter,
} from "../listModel";
import { STATUS_LABEL } from "../model";
import { AgentCard } from "./AgentCard";

/** Agent 列表（spec §8）：搜索、已发布 / 草稿筛选、三列卡片。去掉了统计卡、快速开始卡、最近会话、虚线创建卡。 */
export function AgentListPage({ data, refresh }: { data: Bootstrap; refresh: () => Promise<void> }) {
  // 权限判断统一走 permissions（M1 终审 M8 之后 src 里不再直接比较 role）
  const canEdit = canEditRole(data.workspace.role);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<StatusFilter>("all");
  const agents = useMemo(() => data.resources.filter((r) => r.kind === "agent") as AgentResource[], [data.resources]);
  const counts = statusCounts(agents);
  const list = filterAgents(agents, { query, status });
  const actions = useAgentActions({ data, refresh });
  const now = Date.now();
  const runsTitle = data.runs.length >= 100 ? t("按最近 100 次运行统计，可能少算") : undefined;
  const create = canEdit ? (
    <Button onClick={() => go({ name: "agent", agentId: "new" })}>
      <Plus />
      {t("新建 Agent")}
    </Button>
  ) : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <PageHeader
        title={t("nav::Agent")}
        description={t("把业务经验、工具与知识组合成能执行任务的 Agent。")}
        actions={
          agents.length > 0 ? (
            <>
              <SearchInput value={query} onChange={setQuery} placeholder={t("搜索 Agent")} className="w-56" />
              {create}
            </>
          ) : undefined
        }
      >
        {/* spec §14.1 规则 1：隐藏了写入口，就在页顶写清谁可以做（没有 Agent 时空状态里另有说明） */}
        {!canEdit && agents.length > 0 && (
          <PermissionNote>
            {data.workspace.role === "member"
              ? t("你是成员：可以用已发布的 Agent 开始会话、查看配置；新建、编辑、复制和删除需要所有者或编辑者权限。")
              : t("你是查看者：可以查看 Agent 的配置；新建、编辑、复制、删除和开始会话需要所有者或编辑者权限。")}
          </PermissionNote>
        )}
        {agents.length > 0 && (
          // PageHeader 的 children 是 flex-col 的直接子项，默认会被拉伸铺满整行；
          // 包一层 self-start 让筛选条按内容取宽，和 #/sessions 的筛选条一致（补充说明 A）。
          <div className="self-start">
            <Segmented
              aria-label={t("按状态筛选")}
              value={status}
              onChange={setStatus}
              options={[
                { value: "all", label: t("全部 {n}", { n: counts.all }) },
                { value: "ready", label: `${STATUS_LABEL.ready} ${counts.ready}` },
                { value: "draft", label: `${STATUS_LABEL.draft} ${counts.draft}` },
              ]}
            />
          </div>
        )}
      </PageHeader>
      {agents.length === 0 ? (
        <EmptyState
          icon={Bot}
          title={t("还没有 Agent")}
          description={canEdit ? t("把业务经验、工具与知识组合成能执行任务的 Agent。先新建一个。") : t("这个工作空间还没有 Agent，请联系所有者")}
          action={create ?? undefined}
        />
      ) : list.length === 0 ? (
        query.trim() ? (
          <EmptyState
            compact
            title={t("没有找到匹配的 Agent")}
            description={t("试试其他名称或描述。")}
            action={
              <Button variant="secondary" size="sm" onClick={() => setQuery("")}>
                {t("清空搜索")}
              </Button>
            }
          />
        ) : (
          <EmptyState compact title={status === "ready" ? t("没有已发布的 Agent") : t("没有草稿状态的 Agent")} />
        )
      ) : (
        <div className="grid grid-cols-1 gap-3.5 px-4 pb-8 sm:grid-cols-2 md:px-8 xl:grid-cols-3">
          {list.map((a) => (
            <AgentCard
              key={a.id}
              agent={a}
              meta={agentMetaLine(a, data.resources)}
              runsText={recentRunsText(recentRunCount(a.id, data.sessions, data.runs, now))}
              runsTitle={runsTitle}
              canEdit={canEdit}
              canStart={canRun(data.workspace.role)}
              deleteBlockedReason={deleteBlockedReason(a.id, data.sessions)}
              onStart={() => go({ name: "home", agentId: a.id })}
              onOpen={() => go({ name: "agent", agentId: a.id })}
              onCopy={() => void actions.copy(a)}
              onDelete={() => actions.askDelete(a)}
            />
          ))}
        </div>
      )}
      {actions.dialogs}
    </div>
  );
}
