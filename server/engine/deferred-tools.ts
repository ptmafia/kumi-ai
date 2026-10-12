// 工具按需加载（docs/ARCHITECTURE.md「工具数与按需加载」）。
//
// 编译出的工具超过安全上限（shared/mcp-tools.ts 的 TOOL_SAFE_LIMIT）时，MCP 工具照常编译、照常进 harness 的工具表，
// 只是不激活：lane 的 activeTools 里先只有 load_mcp_tools 元工具，它的描述列出每个 MCP 服务的名称和工具数。
// 模型按意图调用 load_mcp_tools(server) 后，用 lane.setActiveTools 把这个服务的工具加进这次运行的激活名单——
// 与本体动作「打开后这次运行里马上能用」（server/ontology/action-tools.ts）是同一个 harness 机制，下一轮请求里模型就能看到。
// 每次运行开始时 wiring 都会把激活名单重置为 initialActiveTools 的结果，所以加载只在这次运行内有效。
//
// 没超上限时什么都不做：不加元工具，激活名单与以前完全一样。
//
// 通用部分（DeferredGroup、initialActiveTools、activateDeferred）不绑定 MCP：批 2 的「集成按意图加载」
// （load_integration）可以用同一套——把集成动作登记成 family "integration" 的分组，再给一个自己的元工具。
import type { AgentHarnessTool, Context as ChordContext } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";
import { LOAD_MCP_TOOLS, TOOL_HARD_LIMIT, TOOL_SAFE_LIMIT } from "../../shared/mcp-tools.ts";
import type { ToolContext } from "./tools";

/** 一个按需加载的工具 */
export type DeferredTool = { name: string; title: string; description: string };
/** 一组按需加载的工具（一个 MCP 服务 / 一个集成）：key 是资源 id，name 是给模型和人看的名称 */
export type DeferredGroup = { family: "mcp" | "integration" | /** 主助手 Kumi 目录模式下的本体动作（server/ontology/kumi-scope.ts） */ "ontology"; key: string; name: string; description: string; tools: DeferredTool[] };

/** 编译 MCP 工具时登记的归属：这个工具属于哪个服务 */
export type McpToolMeta = { serverId: string; serverName: string; serverDescription: string; tool: DeferredTool };

/** 这个工具上下文里所有按需加载（还没激活）的工具名 */
export function deferredToolNames(tc: Pick<ToolContext, "deferred">): Set<string> {
  return new Set((tc.deferred ?? []).flatMap((g) => g.tools.map((t) => t.name)));
}

/** 运行开始时 lane 要激活的工具名：编译出的全部工具，去掉按需加载的 */
export function initialActiveTools(tools: { name: string }[], tc: Pick<ToolContext, "deferred">): string[] {
  const deferred = deferredToolNames(tc);
  return tools.map((t) => t.name).filter((n) => !deferred.has(n));
}

const oneLine = (s: string, max: number) => {
  const v = s.replace(/\s+/g, " ").trim();
  return v.length > max ? v.slice(0, max - 1) + "…" : v;
};

/**
 * 把工具名加进这次运行的激活名单。返回实际新加的工具名；会超过 TOOL_HARD_LIMIT 时不改，返回 { over }。
 * 没有 lane（测试里手搓的工具上下文）时返回 null。
 */
export async function activateDeferred(tc: ToolContext, context: ChordContext, names: string[]): Promise<{ added: string[]; active: number } | { over: true; active: number } | null> {
  if (!tc.lane) return null;
  const active = await tc.lane.getActiveTools(context);
  const add = names.filter((n) => !active.includes(n));
  if (active.length + add.length > TOOL_HARD_LIMIT) return { over: true, active: active.length };
  if (add.length) await tc.lane.setActiveTools([...active, ...add], context);
  return { added: add, active: active.length + add.length };
}

/**
 * 编译完成后的兜底：工具总数超过 limit（或 force，例如批 2 的 Kumi 一律按需加载）时，MCP 工具改为按需加载——
 * 按服务分组写进 tc.deferred，追加 load_mcp_tools 元工具。没超时原样返回，tc.deferred 不动。
 */
export function deferMcpTools(
  tc: ToolContext,
  tools: AgentHarnessTool<ToolContext>[],
  meta: McpToolMeta[],
  guard: (tc: ToolContext, context: ChordContext) => Promise<void>,
  o: { limit?: number; force?: boolean } = {},
): AgentHarnessTool<ToolContext>[] {
  if (!meta.length) return tools;
  if (!o.force && tools.length <= (o.limit ?? TOOL_SAFE_LIMIT)) return tools;
  if (tools.some((t) => t.name === LOAD_MCP_TOOLS)) return tools;
  const groups = new Map<string, DeferredGroup>();
  for (const m of meta) {
    const g = groups.get(m.serverId) ?? { family: "mcp" as const, key: m.serverId, name: m.serverName, description: m.serverDescription, tools: [] };
    g.tools.push(m.tool);
    groups.set(m.serverId, g);
  }
  tc.deferred = [...(tc.deferred ?? []).filter((g) => g.family !== "mcp"), ...groups.values()];
  tc.labels.set(LOAD_MCP_TOOLS, "加载 MCP 工具");
  tc.approvalPolicy.set(LOAD_MCP_TOOLS, () => false);
  (tc.idempotent ??= new Map()).set(LOAD_MCP_TOOLS, true);
  (tc.readOnly ??= new Map()).set(LOAD_MCP_TOOLS, "local");
  return [...tools, loadMcpTool([...groups.values()], guard)];
}

const loadParams = Type.Object({
  server: Type.String({ description: "MCP 服务的名称（照抄列表里的名称）" }),
  tools: Type.Optional(Type.Array(Type.String(), { description: "只加载这些工具（远端工具名）；不填加载这个服务的全部工具" })),
});

function loadMcpTool(groups: DeferredGroup[], guard: (tc: ToolContext, context: ChordContext) => Promise<void>): AgentHarnessTool<ToolContext> {
  const catalog = groups.map((g) => `- ${g.name}（${g.tools.length} 个工具）${g.description ? "：" + oneLine(g.description, 120) : ""}`).join("\n");
  return {
    name: LOAD_MCP_TOOLS,
    label: "加载 MCP 工具",
    description:
      "这个 Agent 绑定的 MCP 服务工具很多，没有一开始就全部给你。用户要做的事需要某个 MCP 服务时，先用它的名称调用本工具加载，" +
      "加载后这次运行里就能直接调用那个服务的工具（结果里有工具名）。只加载要用的服务；一个服务的工具太多时，结果会列出全部工具，用 tools 只挑要用的再调一次。\n" +
      "可以加载的 MCP 服务：\n" +
      catalog,
    parameters: loadParams,
    executionMode: "sequential",
    async execute(_id, params, _u, toolContext: ToolContext, _inv, context: ChordContext) {
      await guard(toolContext, context);
      // 子 Agent 与父 Agent 共用同名元工具（harness 的工具表按名字去重，server/engine/toolsets.ts），按这次运行自己的分组查
      const own = (toolContext.deferred ?? []).filter((g) => g.family === "mcp");
      const p = params as { server?: unknown; tools?: unknown };
      const want = String(p.server ?? "").trim();
      const g = own.find((x) => x.name === want || x.key === want) ?? own.find((x) => x.name.toLowerCase() === want.toLowerCase());
      if (!g) return text({ ok: false, error: `没有可加载的 MCP 服务「${want}」`, servers: own.map((x) => ({ name: x.name, tools: x.tools.length })) });
      const picks = Array.isArray(p.tools) && p.tools.length ? new Set(p.tools.map(String)) : null;
      const chosen = picks ? g.tools.filter((t) => picks.has(t.title) || picks.has(t.name)) : g.tools;
      if (picks && !chosen.length) return text({ ok: false, error: `「${g.name}」里没有这些工具`, tools: g.tools.map((t) => ({ tool: t.title, description: oneLine(t.description, 100) })) });
      const r = await activateDeferred(toolContext, context, chosen.map((t) => t.name));
      if (!r) return text({ ok: false, error: "这次运行不能加载工具" });
      if ("over" in r)
        return text({
          ok: false,
          error: `「${g.name}」要加载 ${chosen.length} 个工具，加上已有的 ${r.active} 个会超过一次最多 ${TOOL_HARD_LIMIT} 个的上限。从下面挑这次要用的（最多 ${Math.max(0, TOOL_HARD_LIMIT - r.active)} 个），用 tools 再调一次。`,
          tools: g.tools.map((t) => ({ tool: t.title, description: oneLine(t.description, 100) })),
        });
      return text({
        ok: true,
        server: g.name,
        loaded: chosen.map((t) => ({ name: t.name, tool: t.title })),
        note: `已加载「${g.name}」的 ${chosen.length} 个工具，现在可以直接调用（用 name 字段的工具名）。`,
      });
    },
  } as AgentHarnessTool<ToolContext, typeof loadParams, Record<string, never>> as never;
}

function text(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }], details: {} };
}
