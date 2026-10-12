import { useMemo, useState } from "react";
import { Bot, Copy, History, LayoutGrid, MessageSquareText, MessagesSquare, MoreHorizontal, Trash2, Zap, type LucideIcon } from "lucide-react";
import { workspaceId } from "@/api";
import type { Bootstrap } from "../../../../shared/types";
import { canEdit as canEditRole } from "@/app/permissions";
import { go } from "@/app/useRoute";
import { AgentAvatar, agentAvatarProps } from "@/components/AgentAvatar";
import { EmptyState } from "@/components/EmptyState";
import { StickyBar } from "@/components/PageHeader";
import { PermissionNote } from "@/components/PermissionNote";
import { SearchInput } from "@/components/SearchInput";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { saveDraft } from "@/features/conversation/drafts";
import { useAgentActions } from "@/features/agents/agentActions";
import { AgentStatusPill } from "@/features/agents/AgentStatusPill";
import { deleteBlockedReason, filterAgents, recentRunCount, recentRunsText } from "@/features/agents/listModel";
import { t } from "@/lib/i18n";
import { usePinyin } from "@/lib/search";
import { askKumiCreateLanding, listedAgents, originText, scopeText, type AgentResource, type OriginKind } from "./model";

const ORIGIN_ICON: Record<OriginKind, LucideIcon> = { rule: Zap, app: LayoutGrid, conversation: MessagesSquare, migrated: History };

/** 「让 Kumi 新建」：回首页选中 Kumi，输入框预填「帮我新建一个 Agent，用来」（#/agents/new 也走这里） */
export function askKumiToCreate(kumiAgentId?: string) {
  const landing = askKumiCreateLanding(workspaceId, kumiAgentId);
  saveDraft(landing.draft.key, landing.draft.text);
  go(landing.route);
}

/**
 * 「连接与能力 → Agent」（单一主助手设计 §4.5，效果图 08a / 08b）：有固定范围、权限和指令的专用 Agent。
 * 不列 Kumi 与构建助手；每行写来源（自动规则 / 应用 / 对话 / 迁移）与范围；右上只有一个次级按钮「让 Kumi 新建」（编辑者以上），
 * 没有表单式新建。成员、查看者能看、能进编辑页查看配置。
 */
export function AgentsTab({ data, refresh, initialQuery = "" }: { data: Bootstrap; refresh: () => Promise<void>; initialQuery?: string }) {
  const canEdit = canEditRole(data.workspace.role);
  const [query, setQuery] = useState(initialQuery);
  const agents = useMemo(() => listedAgents(data), [data]);
  // 拼音库加载完（第一次输入字母时才拉）重算一次
  const pinyin = usePinyin(query);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- pinyin 只用来触发重算
  const list = useMemo(() => filterAgents(agents, query), [agents, query, pinyin]);
  const actions = useAgentActions({ data, refresh });
  const ctx = { pinnedApps: data.apps?.pinned ?? [], me: { id: data.user.id, name: data.user.name } };

  return (
    <>
      <StickyBar className="flex flex-wrap items-center gap-2 px-4 pt-4 pb-3 md:px-8">
        {agents.length > 0 && <SearchInput value={query} onChange={setQuery} placeholder={t("搜索 Agent")} className="w-full sm:w-60" />}
        <span className="ml-auto" />
        {canEdit && (
          <Button variant="secondary" data-ask-kumi-create onClick={() => askKumiToCreate(data.assistant?.agentId)}>
            <MessageSquareText />
            {t("让 Kumi 新建")}
          </Button>
        )}
      </StickyBar>
      {!canEdit && agents.length > 0 && (
        <PermissionNote className="mx-4 mb-3 md:mx-8">
          {data.workspace.role === "member"
            ? t("你是成员：可以在对话里 @ 已发布的 Agent、查看配置；编辑、复制和删除需要所有者或编辑者权限。")
            : t("你是查看者：可以查看 Agent 的配置；编辑、复制和删除需要所有者或编辑者权限。")}
        </PermissionNote>
      )}
      {agents.length === 0 ? (
        // 空状态卡（效果图 08a）：说明一行写完 Agent 从哪来，比通用空状态宽（max-w-xl）
        <Empty className="mx-4 mb-6 border border-border-soft bg-surface md:mx-8">
          <EmptyHeader className="max-w-xl">
            <EmptyMedia>
              <Bot aria-hidden />
            </EmptyMedia>
            <EmptyTitle>{t("还没有 Agent")}</EmptyTitle>
            <EmptyDescription>{t("Agent 会在你建自动规则、做应用，或在对话里让 Kumi 存成 Agent 时自动生成。")}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : list.length === 0 ? (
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
        <ul aria-label={t("nav::Agent")} className="mx-4 mt-0 mb-6 list-none overflow-hidden rounded-lg border border-border-soft bg-surface p-0 md:mx-8">
          {list.map((a) => (
            <AgentRow
              key={a.id}
              agent={a}
              origin={originText(a, ctx)}
              scope={scopeText(a, data.resources)}
              runs={recentRunsText(recentRunCount(a.id, data.agentRuns7d ?? {}))}
              canEdit={canEdit}
              deleteBlocked={deleteBlockedReason(a.id, data.activeSessions)}
              onCopy={() => void actions.copy(a)}
              onDelete={() => actions.askDelete(a)}
            />
          ))}
        </ul>
      )}
      {actions.dialogs}
    </>
  );
}

/** 一行（效果图 08b）：头像、名字 + 状态、说明一行、来源 · 范围 · 近 7 天运行；右侧「编辑」（只读时「查看」）与 ⋯ */
export function AgentRow({
  agent,
  origin,
  scope,
  runs,
  canEdit,
  deleteBlocked,
  onCopy,
  onDelete,
}: {
  agent: AgentResource;
  origin: { kind: OriginKind; text: string } | null;
  scope: string | null;
  runs: string;
  canEdit: boolean;
  deleteBlocked: string | null;
  onCopy: () => void;
  onDelete: () => void;
}) {
  const OriginIcon = origin ? ORIGIN_ICON[origin.kind] : null;
  const meta = [scope, runs].filter((x): x is string => !!x);
  return (
    <li data-agent-row={agent.id} className="flex items-start gap-3 border-b border-divider px-4 py-3.5 last:border-0">
      <AgentAvatar {...agentAvatarProps(agent)} size="md" className="rounded-full" />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <h3 className="m-0 min-w-0 truncate text-ui font-semibold text-ink" title={agent.name}>
            {agent.name}
          </h3>
          <AgentStatusPill status={agent.data?.status} />
        </div>
        <p className="m-0 mt-1 truncate text-caption text-ink-2" title={agent.data?.description || undefined}>
          {agent.data?.description || t("为这个 Agent 配置职责、技能与工具。")}
        </p>
        {/* 来源 · 范围 · 运行：窄屏（420）放不下时折成两行，不截掉 */}
        <p className="m-0 mt-1 flex min-w-0 items-start gap-1 text-micro text-ink-3">
          {OriginIcon && <OriginIcon aria-hidden className="mt-0.5 size-3 shrink-0" />}
          <span className="line-clamp-2 min-w-0" title={[origin?.text, ...meta].filter(Boolean).join(" · ")}>
            {[origin?.text, ...meta].filter(Boolean).join(" · ")}
          </span>
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Button variant="secondary" size="sm" onClick={() => go({ name: "agent", agentId: agent.id })}>
          {canEdit ? t("编辑") : t("查看配置")}
        </Button>
        {canEdit && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label={t("Agent 操作 · {name}", { name: agent.name })}>
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuItem onSelect={onCopy}>
                <Copy />
                {t("复制")}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" disabled={!!deleteBlocked} onSelect={onDelete}>
                <Trash2 />
                <span className="flex flex-col">
                  <span>{t("删除…")}</span>
                  {deleteBlocked && <span className="text-caption text-ink-3">{deleteBlocked}</span>}
                </span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </li>
  );
}
