/**
 * 「绑定到 Agent…」（K-12）：集成可用后直接把它绑到 Agent 上，不用再去 Agent 编辑页找。
 * 只有有编辑权限的 Agent 可选；已经绑定的、绑满上限的列出来但不能选。
 */
import type { AgentConfig, Resource } from "../../../../shared/types";
import { LIMITS } from "@/features/agents/model";
import { joinList, t } from "@/lib/i18n";

export type BindOption = { id: string; name: string; description?: string; bound: boolean; selectable: boolean; reason?: string };

/** builderIds：内置构建助手（应用构建助手、集成构建助手）不列——它们有自己的用途，绑上集成只会让列表更乱 */
export function bindOptions(resources: Resource[], integrationId: string, builderIds: string[] = []): BindOption[] {
  return resources
    .filter((r) => r.kind === "agent" && !builderIds.includes(r.id))
    .map((r) => {
      const ids = (r.data as Partial<AgentConfig> | undefined)?.integrationIds ?? [];
      const bound = ids.includes(integrationId);
      const canEdit = r.permission === "edit" || r.permission === "manage";
      const reason = bound
        ? t("已绑定")
        : !canEdit
          ? t("没有编辑权限")
          : ids.length >= LIMITS.integrationIds
            ? t("已绑定 {n} 个系统集成，达到上限", { n: LIMITS.integrationIds })
            : undefined;
      return { id: r.id, name: r.name, ...((r.data as Partial<AgentConfig> | undefined)?.description ? { description: (r.data as AgentConfig).description } : {}), bound, selectable: !reason, ...(reason ? { reason } : {}) };
    });
}

/** 在 Agent 最新的配置上追加这个集成（其余配置原样发回，不冲掉别人刚改的）；已绑定时 null */
export function bindPayload(latest: Resource<AgentConfig>, integrationId: string) {
  const ids = latest.data?.integrationIds ?? [];
  if (ids.includes(integrationId)) return null;
  return { kind: "agent" as const, name: latest.name, data: { ...latest.data, integrationIds: [...ids, integrationId] } };
}

export const boundToast = (names: string[]) =>
  names.length === 1 ? t("已绑定到「{name}」", { name: names[0] }) : t("已绑定到 {n} 个 Agent：{names}", { n: names.length, names: joinList(names) });
