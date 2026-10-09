import type { AgentConfig, Resource } from "../../shared/types";
import { AgentAvatar, agentAvatarProps } from "@/components/AgentAvatar";
import { Combobox, type ComboOption } from "@/components/Combobox";
import { Badge } from "@/components/ui/badge";
import { locale, t } from "@/lib/i18n";
import { compareNames } from "@/lib/search";

type AgentLike = Pick<Resource<Partial<AgentConfig>>, "id" | "name"> & { data?: Partial<AgentConfig> };

/** Agent 的选项：按名称排序；行首头像；第二行描述；草稿带标记 */
export function agentOptions(agents: AgentLike[]): ComboOption[] {
  const lang = locale();
  return [...agents]
    .sort((a, b) => compareNames(a.name, b.name, lang))
    .map((a) => ({
      value: a.id,
      label: a.name,
      description: a.data?.description?.trim() || undefined,
      leading: <AgentAvatar {...agentAvatarProps(a)} size="xs" />,
      tags: a.data?.status && a.data.status !== "ready" ? <Badge variant="outline">{t("草稿")}</Badge> : undefined,
    }));
}

/** 选一个 Agent（新建评估、记忆、筛选）：共用的单选搜索下拉；leading 是排在最前的额外选项（「全部 Agent」） */
export function AgentCombobox({
  agents,
  value,
  onChange,
  label,
  placeholder,
  leading = [],
  className,
  ...rest
}: {
  agents: AgentLike[];
  value: string;
  onChange: (id: string) => void;
  label: string;
  placeholder?: string;
  leading?: ComboOption[];
  className?: string;
  id?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
}) {
  return (
    <span className={className ?? "block w-full"}>
      <Combobox {...rest} options={[...leading, ...agentOptions(agents)]} value={value} onChange={onChange} label={label} placeholder={placeholder} searchPlaceholder={t("搜索 Agent（名称、描述、拼音）")} />
    </span>
  );
}
