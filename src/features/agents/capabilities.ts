/** 编辑器"能力""子 Agent"分区的纯函数（spec §9.2）。 */
import type { Resource } from "../../../shared/types";
import type { Tone } from "@/components/StatusPill";
import { LIMITS, type IdListKey } from "./model";

// 以拉丁字母开头的名词前面带一个空格："最多选 30 个 Skill"、"已删除的 Skill"
const NOUN: Record<IdListKey, string> = { skillIds: " Skill", toolIds: "工具", mcpIds: " MCP 服务", subAgentIds: "子 Agent" };

export const toggleId = (list: string[], id: string): string[] => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

/** 达到上限后，没勾选的项禁用并说明原因（spec §9.2、§14.1 规则 2）。 */
export function limitReason(key: IdListKey, selected: string[], id: string): string | null {
  const max = LIMITS[key];
  return !selected.includes(id) && selected.length >= max ? `最多选 ${max} 个${NOUN[key]}` : null;
}

/** 配置里引用了已删除的资源：保存时会自动去掉（裁定 M2-3）。 */
export const danglingText = (key: IdListKey, n: number): string => `配置里还有 ${n} 个已删除的${NOUN[key]}，保存时会自动移除。`;

export type McpState = { tone: Tone; label: string; unavailable: boolean };

/** MCP 的连接状态（spec §9.2）。判断规则沿用旧页面（Resources.tsx:597-599）：OAuth 且没有密钥 = 待授权。 */
export function mcpState(m: Resource): McpState {
  const d = (m.data ?? {}) as { auth?: string; status?: string };
  if (d.auth === "oauth" && !m.hasSecret) return { tone: "warn", label: "待授权", unavailable: true };
  if (d.status === "error") return { tone: "err", label: "连接失败", unavailable: true };
  if (d.status === "connected") return { tone: "ok", label: "已连接", unavailable: false };
  return { tone: "neutral", label: "未验证", unavailable: false };
}
export const MCP_UNAVAILABLE_HINT = "这个服务当前不可用，Agent 运行时会调不到它";

export function mcpToolsText(m: Resource): string {
  const d = (m.data ?? {}) as { tools?: unknown[]; enabledTools?: unknown[] };
  return `${d.enabledTools?.length ?? 0}/${d.tools?.length ?? 0} 个工具已选`;
}

/** 工具行的标签：类型、已停用（仍可勾选，基线 §3）、调用前确认。 */
export function toolTags(t: Pick<Resource, "data">): { typeLabel: string; disabled: boolean; approval: boolean } {
  const d = (t.data ?? {}) as { type?: string; method?: string; enabled?: boolean; approval?: boolean };
  return { typeLabel: d.type === "builtin" ? "内置工具" : `${d.method ?? "POST"} API`, disabled: d.enabled === false, approval: !!d.approval };
}
