/** 编辑器"能力""子 Agent"分区的纯函数（spec §9.2）。 */
import type { IntegrationConfig, Resource } from "../../../shared/types";
import { t } from "@/lib/i18n";
import { LIMITS, LIST_TEXT, type IdListKey } from "./model";

export const toggleId = (list: string[], id: string): string[] => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

/** 达到上限后，没勾选的项禁用并说明原因（spec §9.2、§14.1 规则 2）。 */
export function limitReason(key: IdListKey, selected: string[], id: string): string | null {
  const max = LIMITS[key];
  return !selected.includes(id) && selected.length >= max ? LIST_TEXT[key].limit(max) : null;
}

/** 配置里引用了已删除的资源：保存时会自动去掉（裁定 M2-3）。 */
export const danglingText = (key: IdListKey, n: number): string => LIST_TEXT[key].dangling(n);

/**
 * MCP 的连接状态与工具计数（spec §9.2）：和连接页共用 @/app/mcpStatus 的同一份判断（M3 Task 3，预检 I2）。
 * 授权页被关掉、还没确认的 OAuth 连接显示"待确认"，不再显示"未验证"（裁定 M3-2）。
 */
export { mcpConnState as mcpState, mcpToolsText, type McpConnState as McpState } from "@/app/mcpStatus";
export const MCP_UNAVAILABLE_HINT = t("这个服务当前不可用，Agent 运行时会调不到它");

/** 工具行的标签：类型、已停用（仍可勾选，基线 §3）、调用前确认。 */
export function toolTags(tool: Pick<Resource, "data">): { typeLabel: string; disabled: boolean; approval: boolean } {
  const d = (tool.data ?? {}) as { type?: string; method?: string; enabled?: boolean; approval?: boolean };
  return { typeLabel: d.type === "builtin" ? t("内置工具") : `${d.method ?? "POST"} API`, disabled: d.enabled === false, approval: !!d.approval };
}

/** 集成的认证方式：协议名不翻译，只有「无需认证」要翻译 */
const AUTH_LABEL: Record<IntegrationConfig["auth"]["type"], () => string> = {
  none: () => t("无需认证"),
  api_key: () => "API Key",
  bearer: () => "Bearer Token",
  basic: () => "Basic Auth",
  oauth2: () => "OAuth 2.0",
  aws_sigv4: () => "AWS SigV4",
};

/** 系统集成行的标签：草稿（运行时不提供它的动作）/ 已发布、动作数、认证方式。 */
export function integrationTags(integration: Pick<Resource, "data">): { draft: boolean; statusLabel: string; actionsText: string; authLabel: string } {
  const d = (integration.data ?? {}) as Partial<IntegrationConfig>;
  const draft = d.status !== "ready";
  const n = d.actions?.length ?? 0;
  return {
    draft,
    statusLabel: draft ? t("草稿") : t("status::已发布"),
    actionsText: n === 1 ? t("1 个动作") : t("{n} 个动作", { n }),
    // OAuth 2.0 的客户端凭据模式另外写明（不需要授权页，填 Client ID 与 Client Secret 即可）
    authLabel: d.auth?.type === "oauth2" && d.auth.oauth?.grantType === "client_credentials" ? t("OAuth 2.0（客户端凭据）") : (AUTH_LABEL[d.auth?.type ?? "none"] ?? AUTH_LABEL.none)(),
  };
}
export const INTEGRATION_DRAFT_HINT = t("草稿，运行时不提供");
