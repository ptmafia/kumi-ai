import { EmptyState } from "@/components/EmptyState";
import { readOnlyGuard } from "@/components/readOnly";
import { Checkbox } from "@/components/ui/checkbox";
import { MAX_ENABLED_TOOLS } from "./form";
import { t } from "@/lib/i18n";

export type McpTool = { name: string; description?: string };

/**
 * MCP 抽屉的「工具」页（spec §10.3，原"选择工具"弹窗）：只有勾选的工具会暴露给绑定这个服务的 Agent。
 * 新发现的工具默认不勾选——服务端连接测试只保留原来勾过、且仍然存在的（server/api.ts 的 discover，m3-facts §3.1）。
 * enabledTools 最多 60 个（mcpSchema），满了之后没勾的项禁用，并写明原因（spec §14.1 规则 2）。
 */
export function McpToolsPanel({
  tools,
  enabled,
  onToggle,
  readOnly,
}: {
  tools: McpTool[];
  enabled: string[];
  onToggle: (name: string) => void;
  readOnly: boolean;
}) {
  if (!tools.length)
    return <EmptyState compact title={t("还没有发现工具")} description={readOnly ? t("所有者做过连接测试后，这里会列出服务提供的工具。") : t("保存后点「连接测试」，发现服务提供的工具。")} />;
  const full = enabled.length >= MAX_ENABLED_TOOLS;
  const guard = readOnlyGuard(readOnly);
  return (
    <div className="flex flex-col gap-2">
      <p className="m-0 text-caption text-ink-3">
        <span className="tabular-nums">
          {enabled.length} / {tools.length}
        </span>{" "}
        {t("已选 · 只有勾选的工具能被绑定这个服务的 Agent 使用")}
        {full && !readOnly && <span className="text-warn-fg"> · {t("已选满 {n} 个，先取消几个再选", { n: MAX_ENABLED_TOOLS })}</span>}
      </p>
      <ul className="m-0 list-none overflow-hidden rounded-lg border border-border-soft p-0">
        {tools.map((tool) => {
          const on = enabled.includes(tool.name);
          return (
            <li key={tool.name} className="flex items-start gap-2.5 border-b border-divider px-3 py-2.5 last:border-0">
              <Checkbox
                {...guard}
                className="mt-0.5"
                aria-label={tool.name}
                checked={on}
                disabled={!readOnly && full && !on}
                onCheckedChange={() => onToggle(tool.name)}
              />
              <div className="min-w-0 flex-1">
                <p className="m-0 font-mono text-caption text-ink">{tool.name}</p>
                <p className="m-0 text-caption text-ink-3">{tool.description || t("暂无描述")}</p>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
