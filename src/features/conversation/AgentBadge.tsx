import type { AgentConfig, Resource } from "../../../shared/types";
import { AgentAvatar } from "@/components/AgentAvatar";
import { t } from "@/lib/i18n";

/** 会话输入框底栏的「当前 Agent」：只读显示（会话建好后不能换 Agent；以后 @ 点名 Agent 从这里接入） */
export function AgentBadge({ agent }: { agent: Pick<Resource<AgentConfig>, "name" | "data"> }) {
  return (
    <span data-agent-badge title={t("这个会话由「{name}」回答", { name: agent.name })} className="inline-flex h-7 min-w-0 items-center gap-1.5 rounded-sm px-1.5 text-caption text-ink-2">
      <AgentAvatar color={agent.data?.color} size="2xs" />
      <span className="max-w-36 min-w-0 truncate">{agent.name}</span>
    </span>
  );
}
