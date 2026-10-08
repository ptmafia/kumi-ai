import { useMemo, useState } from "react";
import { Bot, Plus } from "lucide-react";
import type { Bootstrap } from "../../../../shared/types";
import { EmptyState } from "@/components/EmptyState";
import { PageHeader, FilterRow } from "@/components/PageHeader";
import { PermissionNote } from "@/components/PermissionNote";
import { SearchInput } from "@/components/SearchInput";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { canEdit as canEditRole, canRun } from "@/app/permissions";
import { go } from "@/app/useRoute";
import { t } from "@/lib/i18n";
import { useAgentActions } from "../agentActions";
import {
  agentFilterCounts,
  agentLastUsed,
  agentMetaLine,
  deleteBlockedReason,
  filterAgents,
  recentRunCount,
  recentRunsText,
  type AgentFilter,
  type AgentResource,
  type AgentSort,
} from "../listModel";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { usePinyin } from "@/lib/search";
import { STATUS_LABEL } from "../model";
import { AgentCard } from "./AgentCard";

const AGENT_SORTS: { value: AgentSort; label: string }[] = [
  { value: "updated", label: t("最近更新") },
  { value: "name", label: t("名称") },
  { value: "used", label: t("sort::最近使用") },
];
/** 筛选后没有结果（没有搜索词）时的标题 */
const EMPTY_TITLE: Record<AgentFilter, string> = {
  all: t("还没有 Agent"),
  mine: t("你还没有自己的 Agent"),
  shared: t("还没有别人共享给你的 Agent"),
  ready: t("没有已发布的 Agent"),
  draft: t("没有草稿状态的 Agent"),
};

/** Agent 列表（spec §8）：搜索（名称、拼音、描述）、筛选（全部 / 我的 / 共享给我 / 已发布 / 草稿）、排序（最近更新 / 名称 / 最近使用）、三列卡片。 */
export function AgentListPage({ data, refresh, q = "" }: { data: Bootstrap; refresh: () => Promise<void>; q?: string }) {
  // 权限判断统一走 permissions（M1 终审 M8 之后 src 里不再直接比较 role）
  const canEdit = canEditRole(data.workspace.role);
  const [query, setQuery] = useState(q);
  const [filter, setFilter] = useState<AgentFilter>("all");
  const [sort, setSort] = useState<AgentSort>("updated");
  const agents = useMemo(() => data.resources.filter((r) => r.kind === "agent") as AgentResource[], [data.resources]);
  const me = data.user.id;
  const counts = agentFilterCounts(agents, me);
  const lastUsed = useMemo(() => agentLastUsed(data.agentLastUsed), [data.agentLastUsed]);
  // 拼音库加载完（第一次输入字母时才拉）重算一次
  const pinyin = usePinyin(query);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- pinyin 只用来触发重算
  const list = useMemo(() => filterAgents(agents, { query, filter, sort, me, lastUsed }), [agents, query, filter, sort, me, lastUsed, pinyin]);
  const actions = useAgentActions({ data, refresh });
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
        // spec §14.1 规则 1：隐藏了写入口，就在页顶写清谁可以做（没有 Agent 时空状态里另有说明）；页头收紧后收起
        notice={
          !canEdit && agents.length > 0 ? (
            <PermissionNote>
              {data.workspace.role === "member"
                ? t("你是成员：可以用已发布的 Agent 开始会话、查看配置；新建、编辑、复制和删除需要所有者或编辑者权限。")
                : t("你是查看者：可以查看 Agent 的配置；新建、编辑、复制、删除和开始会话需要所有者或编辑者权限。")}
            </PermissionNote>
          ) : undefined
        }
      >
        {agents.length > 0 && (
          // PageHeader 的 children 是 flex-col 的直接子项，默认会被拉伸铺满整行；
          // 包一层 self-start 让筛选条按内容取宽，和 #/sessions 的筛选条一致（补充说明 A）。
          <FilterRow>
            <Segmented
              aria-label={t("筛选 Agent")}
              value={filter}
              onChange={setFilter}
              options={[
                { value: "all", label: t("全部 {n}", { n: counts.all }) },
                { value: "mine", label: t("我的 {n}", { n: counts.mine }) },
                { value: "shared", label: t("共享给我 {n}", { n: counts.shared }) },
                { value: "ready", label: `${STATUS_LABEL.ready} ${counts.ready}` },
                { value: "draft", label: `${STATUS_LABEL.draft} ${counts.draft}` },
              ]}
            />
            <Select value={sort} onValueChange={(v) => setSort(v as AgentSort)}>
              <SelectTrigger size="sm" className="w-auto max-w-80" aria-label={t("排序")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {AGENT_SORTS.map((o) => (
                  <SelectItem key={o.value} value={o.value}>
                    {t("排序：{by}", { by: o.label })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {(query.trim() || filter !== "all") && <span className="text-caption tabular-nums text-ink-3">{t("{n} 个结果", { n: list.length })}</span>}
          </FilterRow>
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
          <EmptyState
            compact
            title={EMPTY_TITLE[filter]}
            action={
              <Button variant="secondary" size="sm" onClick={() => setFilter("all")}>
                {t("查看全部")}
              </Button>
            }
          />
        )
      ) : (
        <div className="grid grid-cols-1 gap-3.5 px-4 pb-8 sm:grid-cols-2 md:px-8 xl:grid-cols-3">
          {list.map((a) => (
            <AgentCard
              key={a.id}
              agent={a}
              meta={agentMetaLine(a, data.resources)}
              runsText={recentRunsText(recentRunCount(a.id, data.agentRuns7d ?? {}))}
              canEdit={canEdit}
              canStart={canRun(data.workspace.role)}
              deleteBlockedReason={deleteBlockedReason(a.id, data.activeSessions)}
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
