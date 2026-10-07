import { Check, ChevronDown } from "lucide-react";
import type { AgentConfig, Resource } from "../../../shared/types";
import { AgentAvatar } from "@/components/AgentAvatar";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { agentModelLabel } from "@/app/agentInfo";
import { t } from "@/lib/i18n";

export function AgentPicker({
  agents,
  value,
  resources,
  onChange,
}: {
  agents: Resource<AgentConfig>[];
  value?: Resource<AgentConfig>;
  resources: Resource[];
  onChange: (id: string) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={t("选择 Agent")}
          title={value?.name}
          className="inline-flex max-w-[280px] shrink-0 items-center gap-1.5 rounded-full border border-border-strong bg-surface py-0.5 pr-2.5 pl-0.5 text-caption text-ink-2 outline-none transition-colors duration-120 hover:bg-hover focus-visible:shadow-focus"
        >
          <AgentAvatar color={value?.data.color} size="xs" />
          <span className="truncate">{value?.name ?? t("选择 Agent")}</span>
          <ChevronDown className="size-3 shrink-0" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-72">
        <DropdownMenuLabel>{t("选择负责这次任务的 Agent")}</DropdownMenuLabel>
        {agents.map((a) => (
          <DropdownMenuItem key={a.id} onSelect={() => onChange(a.id)}>
            <AgentAvatar color={a.data.color} size="xs" />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate">{a.name}</span>
              <span className="truncate text-caption text-ink-3">{agentModelLabel(a, resources)}</span>
            </span>
            {a.id === value?.id && <Check className="size-4 text-ink" aria-label={t("当前")} />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
