import { EmptyState } from "@/components/EmptyState";
import { readOnlyGuard } from "@/components/readOnly";
import { ChoiceList } from "@/components/ChoiceList";
import { MAX_ENABLED_TOOLS } from "./form";
import { t } from "@/lib/i18n";

export type McpTool = { name: string; description?: string };

/**
 * MCP 抽屉的「工具」页（spec §10.3，原"选择工具"弹窗）：只有勾选的工具会暴露给绑定这个服务的 Agent。
 * 新发现的工具默认不勾选——服务端连接测试只保留原来勾过、且仍然存在的（server/api.ts 的 discover，m3-facts §3.1）。
 * enabledTools 最多 MAX_ENABLED_TOOLS 个（shared/mcp-tools.ts，与 mcpSchema 共用），满了之后没勾的项禁用，并写明原因（spec §14.1 规则 2）。
 * 「全选 / 全不选」作用于当前搜索结果；全选补到上限为止（form.ts 的 setToolsEnabled）。
 * 用共用的多选列表（ChoiceList）：超过 8 个有搜索、已启用的排前面、「已选 n / 共 m」、限高滚动。
 */
export function McpToolsPanel({
  tools,
  enabled,
  onToggle,
  onSetMany,
  readOnly,
}: {
  tools: McpTool[];
  enabled: string[];
  onToggle: (name: string) => void;
  /** 全选 / 全不选（当前搜索结果） */
  onSetMany?: (names: string[], on: boolean) => void;
  readOnly: boolean;
}) {
  if (!tools.length)
    return <EmptyState compact title={t("还没有发现工具")} description={readOnly ? t("所有者做过连接测试后，这里会列出服务提供的工具。") : t("保存后点「连接测试」，发现服务提供的工具。")} />;
  const full = enabled.length >= MAX_ENABLED_TOOLS;
  const on = new Set(enabled);
  return (
    <ChoiceList
      label={t("MCP 工具")}
      title={<span className="text-caption text-ink-3">{readOnly ? t("只有勾选的工具能被绑定这个服务的 Agent 使用") : t("勾选允许 Agent 使用的工具，点「保存」后生效。新发现的工具默认不勾选。")}</span>}
      aside={full && !readOnly ? <span className="text-caption text-warn-fg">{t("已选满 {n} 个，先取消几个再选", { n: MAX_ENABLED_TOOLS })}</span> : undefined}
      checkboxProps={readOnlyGuard(readOnly)}
      onToggle={(name) => onToggle(name)}
      onSetMany={readOnly ? undefined : onSetMany}
      items={tools.map((tool) => ({
        id: tool.name,
        label: tool.name,
        checked: on.has(tool.name),
        disabled: !readOnly && full && !on.has(tool.name),
        tooltip: !readOnly && full && !on.has(tool.name) ? t("已选满 {n} 个，先取消几个再选", { n: MAX_ENABLED_TOOLS }) : undefined,
        searchText: tool.description,
        description: tool.description || t("暂无描述"),
      }))}
    />
  );
}
