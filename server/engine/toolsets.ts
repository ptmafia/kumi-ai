// 父运行的工具集合并（spec §4 Phase 4）。
//
// 子 Agent 现在跑在父会话 harness 的 lane 上，而 harness 的工具列表是实例级的（setTools 换
// 的是整个列表，lane 只能用 setActiveTools 在其中挑一个子集）。所以父运行开始时要把父 Agent
// 与所有可达子 Agent 的工具一次编译好、合并进 harness；call_agent 再按子 Agent 的工具名
// 给子 lane setActiveTools。
//
// 同名工具（search_memory、load_skill、call_agent、create_artifact…）取父的定义：这些工具的
// execute 一律读运行时传入的 toolContext（server/engine/tools.ts 文件头第 1 条模式），子 lane
// 调用时拿到的是子运行自己的 tc，语义正确；差别只在描述文案（例如 call_agent 描述里列的
// 是父 Agent 的子 Agent 名单）。
import { type KumiTool } from "./agent-types.ts";
import { resource, type Context } from "../store";
import { MAX_AGENT_DEPTH } from "../runtime";
import { compileSubToolsetFor, type ToolContext, type SubToolset } from "./tools";
import type { AgentConfig, Resource } from "../../shared/types";

export type { SubToolset } from "./tools";

/**
 * 从 root 出发按 subAgentIds 递归可达的子 Agent（去重、不含 root、失效绑定跳过）。
 * chain 长度到 MAX_AGENT_DEPTH 就不能再委派（checkLineage），所以 root 在第 0 层时
 * 只有第 1 … MAX_AGENT_DEPTH-1 层可达。
 */
export async function reachableSubAgents(
  ctx: Context,
  root: Resource<AgentConfig>,
  maxDepth = MAX_AGENT_DEPTH,
): Promise<Resource<AgentConfig>[]> {
  const seen = new Set<string>([root.id]);
  const out: Resource<AgentConfig>[] = [];
  let frontier: Resource<AgentConfig>[] = [root];
  for (let depth = 1; depth < maxDepth && frontier.length; depth++) {
    const next: Resource<AgentConfig>[] = [];
    for (const a of frontier) {
      for (const aid of a.data.subAgentIds || []) {
        if (seen.has(aid)) continue;
        seen.add(aid);
        try {
          const child = (await resource(ctx, aid, "agent")) as Resource<AgentConfig>;
          out.push(child);
          next.push(child);
        } catch {
          /* 失效绑定静默丢弃，与 subAgentList 一致 */
        }
      }
    }
    frontier = next;
  }
  return out;
}

/** 为每个可达子 Agent 编译一份工具集；MCP 连接并入 rootTc.mcpConnections，随父运行开关。 */
export async function compileSubToolsets(
  rootTc: ToolContext,
): Promise<Map<string, SubToolset>> {
  const row = (await resource(rootTc.ctx, rootTc.agentId, "agent")) as Resource<AgentConfig>;
  // 主助手 Kumi：子 Agent 名单在这次运行的有效配置里（委派设置，server/engine/kumi.ts），行上是空的
  const root = rootTc.effectiveCfg ? { ...row, data: rootTc.effectiveCfg } : row;
  // 各子 Agent 并行编译，按名单顺序放进结果；子 Agent 的 MCP 第一次调用时才连（tools.ts lazyMcpConnection），不挡运行开始
  const agents = await reachableSubAgents(rootTc.ctx, root);
  const compiled = await Promise.all(agents.map((agent) => compileSubToolsetFor(rootTc, agent)));
  return new Map(agents.map((agent, i) => [agent.id, compiled[i]] as const));
}

/** 合并工具：按名字去重，父 Agent 的定义优先，子 Agent 独有的追加在后。 */
export function mergeTools(
  parent: KumiTool<ToolContext>[],
  subs: Map<string, SubToolset>,
): KumiTool<ToolContext>[] {
  const out = [...parent];
  const taken = new Set(parent.map((t) => t.name));
  for (const sub of subs.values())
    for (const t of sub.tools) {
      if (taken.has(t.name)) continue;
      taken.add(t.name);
      out.push(t);
    }
  return out;
}
