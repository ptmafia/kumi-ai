/**
 * MCP 工具数量的上限（前后端共用，docs/ARCHITECTURE.md「工具数与按需加载」）。
 *
 * - MAX_ENABLED_MCP_TOOLS：单个 MCP 服务最多可以勾选多少个工具（连接抽屉的勾选上限、服务端 mcpSchema 的校验）。
 *   与发现工具时保存的工具清单上限（mcpSchema.tools）相同：发现到的全部都能勾。
 * - TOOL_SAFE_LIMIT：一次运行给模型的工具数安全上限。编译出的工具超过它时，MCP 工具改为按需加载：
 *   首轮只给 load_mcp_tools 元工具，模型按意图加载某个服务后，这次运行里才激活它的工具。
 *   取 100：OpenAI 兼容协议单次请求最多 128 个工具，留出 28 个给运行中再激活的工具（本体动作、按需加载的一批）；
 *   工具定义本身也占上下文（一个 MCP 工具常见 300–800 tokens），100 个已经是 3–8 万 tokens，再多模型选错工具、变慢、变贵。
 * - TOOL_HARD_LIMIT：一个 lane 同时激活的工具数不超过它（OpenAI 兼容协议的硬上限）。按需加载会超过时，
 *   load_mcp_tools 要求模型只挑这次要用的工具。
 */
export const MAX_ENABLED_MCP_TOOLS = 200;
export const TOOL_SAFE_LIMIT = 100;
export const TOOL_HARD_LIMIT = 128;
/** 按需加载 MCP 工具的元工具名 */
export const LOAD_MCP_TOOLS = "load_mcp_tools";
/** 主助手 Kumi 按意图加载系统集成动作的元工具名（server/engine/deferred-tools.ts deferIntegrationTools） */
export const LOAD_INTEGRATION = "load_integration";

/**
 * Agent 编辑器用的工具数估算（能力页签的「工具较多」说明）：绑定的 MCP 服务已勾选的工具 + 自定义工具 + 系统集成的动作 +
 * 内置工具的常见数量。运行时以编译出的真实数量为准（server/engine/deferred-tools.ts），这里只决定要不要显示那一行说明。
 */
export const BUILTIN_TOOL_ESTIMATE = 12;
export function estimateAgentToolCount(
  cfg: { toolIds?: string[]; mcpIds?: string[]; integrationIds?: string[] },
  byId: Map<string, { kind: string; data?: unknown }>,
): number {
  let n = BUILTIN_TOOL_ESTIMATE + (cfg.toolIds?.length ?? 0);
  for (const id of cfg.mcpIds ?? []) {
    const r = byId.get(id);
    if (r?.kind === "mcp") n += ((r.data as { enabledTools?: unknown[] } | undefined)?.enabledTools ?? []).length;
  }
  for (const id of cfg.integrationIds ?? []) {
    const r = byId.get(id);
    if (r?.kind === "integration") n += ((r.data as { actions?: unknown[] } | undefined)?.actions ?? []).length;
  }
  return n;
}

/**
 * MCP 工具的确认方式（所有者在 MCP 详情「工具」里按工具设，存在连接配置 toolApproval 里；没设 = 按服务声明）：
 *   read  只读，免确认
 *   ask   每次确认（盖过服务声明的只读）
 */
export const MCP_TOOL_APPROVALS = ["read", "ask"] as const;
export type McpToolApproval = (typeof MCP_TOOL_APPROVALS)[number];
export type McpToolAnnotations = { readOnlyHint?: unknown; destructiveHint?: unknown };

/** 服务在 tools/list 里声明的只读：readOnlyHint 为 true 且 destructiveHint 不为 true（自相矛盾的声明不信） */
export const mcpDeclaredReadOnly = (annotations: McpToolAnnotations | undefined | null): boolean => annotations?.readOnlyHint === true && annotations?.destructiveHint !== true;

/** 这个工具算不算只读（免确认）：所有者的设置优先，没设时按服务声明。只看服务声明与所有者设置，不看模型给的调用参数 */
export function mcpToolReadOnly(tool: { annotations?: McpToolAnnotations | null }, override?: McpToolApproval | null): boolean {
  if (override === "ask") return false;
  if (override === "read") return true;
  return mcpDeclaredReadOnly(tool.annotations);
}
