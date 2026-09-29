/** 编辑器"能力""子 Agent"分区的纯函数（spec §9.2）。 */
import type { Resource } from "../../../shared/types";
import { LIMITS, LIST_NOUN as NOUN, type IdListKey } from "./model";

export const toggleId = (list: string[], id: string): string[] => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

/** 达到上限后，没勾选的项禁用并说明原因（spec §9.2、§14.1 规则 2）。 */
export function limitReason(key: IdListKey, selected: string[], id: string): string | null {
  const max = LIMITS[key];
  return !selected.includes(id) && selected.length >= max ? `最多选 ${max} 个${NOUN[key]}` : null;
}

/** 配置里引用了已删除的资源：保存时会自动去掉（裁定 M2-3）。 */
export const danglingText = (key: IdListKey, n: number): string => `配置里还有 ${n} 个已删除的${NOUN[key]}，保存时会自动移除。`;

/**
 * MCP 的连接状态与工具计数（spec §9.2）：和连接页共用 @/app/mcpStatus 的同一份判断（M3 Task 3，预检 I2）。
 * 授权页被关掉、还没确认的 OAuth 连接显示"待确认"，不再显示"未验证"（裁定 M3-2）。
 */
export { mcpConnState as mcpState, mcpToolsText, type McpConnState as McpState } from "@/app/mcpStatus";
export const MCP_UNAVAILABLE_HINT = "这个服务当前不可用，Agent 运行时会调不到它";

/** 工具行的标签：类型、已停用（仍可勾选，基线 §3）、调用前确认。 */
export function toolTags(t: Pick<Resource, "data">): { typeLabel: string; disabled: boolean; approval: boolean } {
  const d = (t.data ?? {}) as { type?: string; method?: string; enabled?: boolean; approval?: boolean };
  return { typeLabel: d.type === "builtin" ? "内置工具" : `${d.method ?? "POST"} API`, disabled: d.enabled === false, approval: !!d.approval };
}
