// MCP 工具要不要确认（走查 2026-10-15 P3-2：只读的 MCP 工具每次都弹确认卡，一次问答 6 张）。
// 每次调用前现读（与自定义工具、集成动作同一模式：运行中改了 MCP 的设置，下一次调用就生效）：
//   1. 所有者按工具设的「每次确认」/「只读，免确认」优先；
//   2. 没设时看服务声明：readOnlyHint 为 true 且 destructiveHint 不为 true。声明取这次运行连上时的工具清单（模型看到的就是它），
//      连接里缓存的清单（重新连接测试后的最新声明）在、且说不是只读时也不算——服务后来改了声明，以更严的为准；
//   3. 其余照 MCP 的「调用前确认」（approval）。
// 只读的与读数据的集成动作（effect: read）、读技能文件这些只读工具同一条规则：不进确认流程，与会话的确认方式无关——
// 「始终询问」（Kumi「权限与执行」的默认值）的意思是「要确认的操作都先问」，只读工具本来就不是要确认的操作；
// 确认方式与上限只决定要确认的工具是问人还是自动放行（approval.ts），写类 MCP 工具照旧受它约束。
// 只看服务声明与所有者设置，从不看模型给的调用参数：模型在参数里自称只读没有用。
import { resource } from "../store";
import { mcpDeclaredReadOnly, mcpToolReadOnly, type McpToolAnnotations, type McpToolApproval } from "../../shared/mcp-tools.ts";
import type { Context } from "../store";

type McpData = { approval?: boolean; toolApproval?: Record<string, McpToolApproval>; tools?: { name?: unknown; annotations?: McpToolAnnotations }[] };

export async function mcpToolNeedsApproval(
  tc: { ctx: Context },
  mcpId: string,
  tool: { name: string; annotations?: McpToolAnnotations | null },
): Promise<boolean> {
  const data = (await resource(tc.ctx, mcpId, "mcp")).data as McpData;
  const fallback = data.approval !== false;
  const override = data.toolApproval?.[tool.name];
  if (override === "ask") return true;
  const cached = Array.isArray(data.tools) ? data.tools.find((t) => t?.name === tool.name) : undefined;
  const readOnly = override === "read" || (mcpToolReadOnly(tool) && (!cached || mcpDeclaredReadOnly(cached.annotations)));
  return readOnly ? false : fallback;
}
