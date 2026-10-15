import { EmptyState } from "@/components/EmptyState";
import { readOnlyGuard } from "@/components/readOnly";
import { ChoiceList } from "@/components/ChoiceList";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { MAX_ENABLED_TOOLS } from "./form";
import { t } from "@/lib/i18n";
import { mcpDeclaredReadOnly, mcpToolReadOnly, type McpToolAnnotations, type McpToolApproval } from "../../../shared/mcp-tools.ts";

export type McpTool = { name: string; description?: string; annotations?: McpToolAnnotations };
/** 下拉框里「按服务声明」的取值（Select 不认空字符串） */
const DECLARED = "declared";

/**
 * MCP 抽屉的「工具」页（spec §10.3，原"选择工具"弹窗）：只有勾选的工具会暴露给绑定这个服务的 Agent。
 * 新发现的工具默认不勾选——服务端连接测试只保留原来勾过、且仍然存在的（server/api.ts 的 discover，m3-facts §3.1）。
 * enabledTools 最多 MAX_ENABLED_TOOLS 个（shared/mcp-tools.ts，与 mcpSchema 共用），满了之后没勾的项禁用，并写明原因（spec §14.1 规则 2）。
 * 「全选 / 全不选」作用于当前搜索结果；全选补到上限为止（form.ts 的 setToolsEnabled）。
 * 用共用的多选列表（ChoiceList）：超过 8 个有搜索、已启用的排前面、「已选 n / 共 m」、限高滚动。
 * 确认方式（走查 2026-10-15 P3-2）：每个工具名后标「只读」（服务声明 readOnlyHint 且没标破坏性，或所有者标了只读）；能编辑的人在行尾
 * 按工具选「按服务声明 / 只读，免确认 / 每次确认」（存在 toolApproval，服务端 server/engine/mcp-approval.ts 同一套判定）。
 * 只读的调用时不用确认（与读数据的集成动作同一条规则）。
 */
export function McpToolsPanel({
  tools,
  enabled,
  onToggle,
  onSetMany,
  readOnly,
  approvals = {},
  onApproval,
}: {
  tools: McpTool[];
  enabled: string[];
  onToggle: (name: string) => void;
  /** 按工具的确认方式（只有设过的项） */
  approvals?: Record<string, McpToolApproval>;
  /** 改某个工具的确认方式；null = 回到按服务声明。只读时不给 */
  onApproval?: (name: string, v: McpToolApproval | null) => void;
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
      title={
        <span className="text-caption text-ink-3">
          {readOnly ? t("只有勾选的工具能被绑定这个服务的 Agent 使用") : t("勾选允许 Agent 使用的工具，点「保存」后生效。新发现的工具默认不勾选。")}{" "}
          {t("标「只读」的工具调用前不用确认。")}
        </span>
      }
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
        tags: mcpToolReadOnly(tool, approvals[tool.name]) ? <Badge variant="outline">{t("只读")}</Badge> : undefined,
        trailing: !readOnly && onApproval ? <ApprovalSelect tool={tool} value={approvals[tool.name]} onChange={(v) => onApproval(tool.name, v)} /> : undefined,
      }))}
    />
  );
}

/** 一个工具的确认方式。「按服务声明」后面写明服务声明的是什么，选之前就知道默认会怎样 */
function ApprovalSelect({ tool, value, onChange }: { tool: McpTool; value?: McpToolApproval; onChange: (v: McpToolApproval | null) => void }) {
  const declared = mcpDeclaredReadOnly(tool.annotations) ? t("服务声明为只读") : t("服务没有声明只读");
  const label = value === "read" ? t("只读，免确认") : value === "ask" ? t("每次确认") : t("按服务声明");
  return (
    <Select value={value ?? DECLARED} onValueChange={(v) => onChange(v === DECLARED ? null : (v as McpToolApproval))}>
      <SelectTrigger size="sm" className="w-auto min-w-24" aria-label={t("{name} 的确认方式", { name: tool.name })}>
        <SelectValue>{label}</SelectValue>
      </SelectTrigger>
      <SelectContent align="end">
        <SelectItem value={DECLARED} hint={declared}>
          {t("按服务声明")}
        </SelectItem>
        <SelectItem value="read">{t("只读，免确认")}</SelectItem>
        <SelectItem value="ask">{t("每次确认")}</SelectItem>
      </SelectContent>
    </Select>
  );
}
