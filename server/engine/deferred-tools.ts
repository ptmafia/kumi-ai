// 工具按需加载（docs/ARCHITECTURE.md「工具数与按需加载」）。
//
// 编译出的工具超过安全上限（shared/mcp-tools.ts 的 TOOL_SAFE_LIMIT）时，MCP 工具照常编译、照常进 harness 的工具表，
// 只是不激活：lane 的 activeTools 里先只有 load_mcp_tools 元工具，它的描述列出每个 MCP 服务的名称和工具数。
// 模型按意图调用 load_mcp_tools(server) 后，用 lane.setActiveTools 把这个服务的工具加进这次运行的激活名单——
// 与本体动作「打开后这次运行里马上能用」（server/ontology/action-tools.ts）是同一个 harness 机制，下一轮请求里模型就能看到。
// 每次运行开始时宿主把激活名单重置为 initialActiveTools 的结果，再留下之前加载过、这次运行仍可用的（durable/host.ts resetTools）。
//
// 没超上限时什么都不做：不加元工具，激活名单与以前完全一样。
//
// 通用部分（DeferredGroup、initialActiveTools、activateDeferred）不绑定 MCP。主助手 Kumi 能用工作空间里全部已发布的集成与 MCP，
// 所以对 Kumi 一律按需加载（单一主助手设计 §3.5）：MCP 用 deferMcpTools(…, { force: true })；集成动作登记成 family "integration"
// 的分组（key 集成 id、name 集成名），首轮只给 load_integration 元工具（deferIntegrationTools），描述里是集成目录。普通 Agent 不变。
import { type KumiTool, type ChordContext } from "./agent-types.ts";
import { Type } from "typebox";
import { LOAD_INTEGRATION, LOAD_MCP_TOOLS, TOOL_HARD_LIMIT, TOOL_SAFE_LIMIT } from "../../shared/mcp-tools.ts";
import type { ToolContext } from "./tools";

/** 一个按需加载的工具 */
export type DeferredTool = { name: string; title: string; description: string };
/** 一组按需加载的工具（一个 MCP 服务 / 一个集成）：key 是资源 id，name 是给模型和人看的名称 */
export type DeferredGroup = { family: "mcp" | "integration" | /** 主助手 Kumi 目录模式下的本体动作（server/ontology/kumi-scope.ts） */ "ontology" | /** 按需同步（server/ontology/sync-tools.ts）：算不了要同步时才激活 */ "sync" | /** 跟着技能来的工具（例如 landing-page-analysis 的区块数据工具，server/landing-pages/block-tools.ts）：用斜杠命令 / 输入框芯片选了这个技能、或模型 load_skill 加载它时才激活；key 是技能名 */ "skill"; key: string; name: string; description: string; tools: DeferredTool[] };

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
  tools: KumiTool<ToolContext>[],
  meta: McpToolMeta[],
  guard: (tc: ToolContext, context: ChordContext) => Promise<void>,
  o: { limit?: number; force?: boolean } = {},
): KumiTool<ToolContext>[] {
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

function loadMcpTool(groups: DeferredGroup[], guard: (tc: ToolContext, context: ChordContext) => Promise<void>): KumiTool<ToolContext> {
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
  } as KumiTool<ToolContext, typeof loadParams, Record<string, never>> as never;
}

/**
 * 主助手 Kumi：系统集成的动作照常编译、照常进工具表，但改为按需加载——按集成分组写进 tc.deferred（family "integration"），
 * 追加 load_integration 元工具（描述里是可加载的集成目录：名称、一句说明、动作数）。groups 为空时不加元工具。
 * 每次编译都整体替换 integration 分组（搭建模式切换后重编译时，集成可能多了或少了）。
 */
export function deferIntegrationTools(
  tc: ToolContext,
  tools: KumiTool<ToolContext>[],
  groups: DeferredGroup[],
  guard: (tc: ToolContext, context: ChordContext) => Promise<void>,
): KumiTool<ToolContext>[] {
  tc.deferred = [...(tc.deferred ?? []).filter((g) => g.family !== "integration"), ...groups];
  if (!groups.length || tools.some((t) => t.name === LOAD_INTEGRATION)) return tools;
  tc.labels.set(LOAD_INTEGRATION, "加载系统集成");
  tc.approvalPolicy.set(LOAD_INTEGRATION, () => false);
  (tc.idempotent ??= new Map()).set(LOAD_INTEGRATION, true);
  (tc.readOnly ??= new Map()).set(LOAD_INTEGRATION, "local");
  return [...tools, loadIntegrationTool(groups, guard)];
}

const loadIntegrationParams = Type.Object({
  name: Type.String({ description: "系统集成的名称（照抄列表里的名称）" }),
  actions: Type.Optional(Type.Array(Type.String(), { description: "只加载这些动作（动作名）；不填加载这个集成的全部动作" })),
});

function loadIntegrationTool(groups: DeferredGroup[], guard: (tc: ToolContext, context: ChordContext) => Promise<void>): KumiTool<ToolContext> {
  const catalog = groups.map((g) => `- ${g.name}（${g.tools.length} 个动作）${g.description ? "：" + oneLine(g.description, 120) : ""}`).join("\n");
  return {
    name: LOAD_INTEGRATION,
    label: "加载系统集成",
    description:
      "工作空间里已发布的系统集成（接通的外部平台）没有一开始就给你。用户要做的事需要某个集成时，先用它的名称调用本工具加载，" +
      "加载后这次运行里就能直接调用它的动作（结果里有工具名）。只加载要用的集成；动作很多时用 actions 只挑要用的。\n" +
      "可以加载的系统集成：\n" +
      catalog,
    parameters: loadIntegrationParams,
    executionMode: "sequential",
    async execute(_id, params, _u, toolContext: ToolContext, _inv, context: ChordContext) {
      await guard(toolContext, context);
      const own = (toolContext.deferred ?? []).filter((g) => g.family === "integration");
      const p = params as { name?: unknown; actions?: unknown };
      const want = String(p.name ?? "").trim();
      const g = own.find((x) => x.name === want || x.key === want) ?? own.find((x) => x.name.toLowerCase() === want.toLowerCase());
      if (!g) return text({ ok: false, error: `没有可加载的系统集成「${want}」`, integrations: own.map((x) => ({ name: x.name, actions: x.tools.length })) });
      const picks = Array.isArray(p.actions) && p.actions.length ? new Set(p.actions.map(String)) : null;
      const chosen = picks ? g.tools.filter((t) => picks.has(t.title) || picks.has(t.name)) : g.tools;
      const list = () => g.tools.map((t) => ({ action: t.title, description: oneLine(t.description, 100) }));
      if (picks && !chosen.length) return text({ ok: false, error: `「${g.name}」里没有这些动作`, actions: list() });
      const r = await activateDeferred(toolContext, context, chosen.map((t) => t.name));
      if (!r) return text({ ok: false, error: "这次运行不能加载工具" });
      if ("over" in r)
        return text({
          ok: false,
          error: `「${g.name}」要加载 ${chosen.length} 个动作，加上已有的 ${r.active} 个工具会超过一次最多 ${TOOL_HARD_LIMIT} 个的上限。从下面挑这次要用的（最多 ${Math.max(0, TOOL_HARD_LIMIT - r.active)} 个），用 actions 再调一次。`,
          actions: list(),
        });
      return text({
        ok: true,
        integration: g.name,
        loaded: chosen.map((t) => ({ name: t.name, action: t.title })),
        note: `已加载「${g.name}」的 ${chosen.length} 个动作，现在可以直接调用（用 name 字段的工具名）。`,
      });
    },
  } as KumiTool<ToolContext, typeof loadIntegrationParams, Record<string, never>> as never;
}

function text(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }], details: {} };
}

/**
 * 本体的写入类工具（导入三件、提议变更、自动规则四件、背景信息写入四件）：搭建模式下（本体搭建除外）跟着技能 ontology-builder 按需激活，
 * 只读的 describe / query / compute / resolve / find_context 留在首轮（Task 16 评审 I5：每种搭建首轮 ≤ 40）。
 */
export const ONTOLOGY_WRITE_TOOLS: readonly string[] = ["list_import_files", "preview_import", "import_objects", "propose_ontology_changes", "create_rule", "update_rule", "pause_rule", "list_rules", "define_context_type", "record_context", "edit_context", "sync_context"];


/**
 * 本体搭建模式的首轮工具（单一主助手设计 §10：首轮 ≤ 40）：搭本体的整条构建链（盘点、取样、套数据包 / 从数据长类型、写草稿、关系覆盖率、试算、
 * 周报对口径、基准问题、检查、对账、发布、发布后导入）与读本体的工具留在首轮——这些在各阶段都会被用到（发布后接着导入、口径题回头试算、
 * 检查没过回到前面的步骤），按阶段撤下会让跨阶段的那一步找不到工具。与搭本体无关、按用户意图才用的按需激活，两种已有机制，都不加系统提示词：
 *   - 跟着技能来（family "skill"）：接入数据的工具跟 integration-creator / mcp-creator 走——搭建提示词与交接做法本来就是先 load_skill 再建；
 *   - load_integration 目录（family "integration"）：自动规则、自动化与界面，背景信息与外部信号，记忆，保存成资产，数据表，本体动作（onto_*，随本体增长）。
 */
export type OntologyBuildGroup = { key: string; name: string; description: string; tools: readonly string[] };
export const ONTOLOGY_BUILD_GROUPS: readonly OntologyBuildGroup[] = [
  // i18n-ignore：给模型看的目录项（以下同）
  { key: "ontology_rules", name: "自动规则、自动化与界面", description: "用户明确要提醒 / 定时做事时才用：建 / 改 / 停自动规则（create_rule、update_rule、pause_rule、list_rules），建 / 改自动化；改侧栏与首页「今天」（update_ui_config）", tools: ["create_rule", "update_rule", "pause_rule", "list_rules", "create_automation", "update_automation", "update_ui_config"] },
  { key: "ontology_context", name: "背景信息", description: "定义背景信息类型、记录 / 修改 / 同步背景信息（代言人、主推、毛利率、策略原则…）、设置外部信号（天气、节假日、热点）", tools: ["define_context_type", "record_context", "edit_context", "sync_context", "setup_external_signals"] },
  { key: "ontology_memory", name: "记忆", description: "记住 / 查 / 改 / 忘掉用户的个人偏好（remember、search_memory、update_memory、forget_memory）", tools: ["remember", "search_memory", "update_memory", "forget_memory"] },
  { key: "ontology_artifact", name: "保存成资产", description: "把整理好的内容存成资产库里的一份产出物（create_artifact）", tools: ["create_artifact"] },
  { key: "ontology_tables", name: "数据表", description: "查团队的数据表（query_table）", tools: ["query_table"] },
];
/** 跟着技能来的接入工具：load_skill 这个技能时一起激活 */
export const ONTOLOGY_BUILD_SKILL_TOOLS: Readonly<Record<string, readonly string[]>> = {
  "integration-creator": ["save_integration", "get_integration", "test_integration"],
  "mcp-creator": ["save_mcp", "list_mcp_tools", "enable_mcp_tools"],
};
