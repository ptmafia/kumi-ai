// 「以后自动执行」名单只收存在的工具（稳定性反馈 2026-10-14 M17：以前接受任意字符串，乱写的名字也写进名单，界面显示成「已删除的工具」）。
// 认得的：内置工具（shared/tool-names.ts）、调用者看得到的自定义工具 tool_<id 后 12 位>、系统集成动作 int_…、MCP 服务 mcp_<id 后 8 位>_…、
// 调用者看得到的已发布本体里的动作 onto_…；或者这个 Agent 最近的运行里确认卡上真出现过的工具（兜底：新加的内置工具、同名冲突加了后缀的集成工具）。
import { inflateRows } from "../blobs/payload.ts";
import { In } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Events, Runs } from "../db/entities.ts";
import { fail, resources, type Context } from "../store";
import { BUILTIN_TOOL_NAMES } from "../../shared/tool-names.ts";
import { integrationToolName, type IntegrationConfig } from "../../shared/types.ts";
import { listAssets } from "../assets/repo";

const NAME = /^[A-Za-z0-9_.-]{1,80}$/;
/** 兜底查确认卡记录时看这个 Agent 最近多少次运行 */
const RECENT_RUNS = 200;

async function knownByResource(ctx: Context, tool: string): Promise<boolean> {
  const me: Context = { ...ctx, trusted: false, system: false };
  if (tool.startsWith("tool_")) return (await resources(me, "tool")).some((r) => "tool_" + r.id.slice(-12) === tool);
  if (tool.startsWith("int_"))
    return (await resources(me, "integration")).some((r) =>
      ((r.data as Partial<IntegrationConfig> | undefined)?.actions ?? []).some((a) => [8, 12, 16].some((n) => tool === integrationToolName(r.id, a.name, n) || tool.startsWith(integrationToolName(r.id, a.name, 16) + "_"))),
    );
  if (tool.startsWith("mcp_")) return (await resources(me, "mcp")).some((r) => tool.startsWith("mcp_" + r.id.slice(-8) + "_"));
  if (tool.startsWith("onto_")) {
    const ids = (await listAssets(me, { kinds: ["ontology"], withData: false })).map((a) => a.id);
    if (!ids.length) return false;
    try {
      const { loadRuntime } = await import("../ontology/runtime.ts");
      const { actionToolName } = await import("../ontology/action-tools.ts");
      return [...(await loadRuntime(me, { ids })).actions.keys()].some((name) => actionToolName(name) === tool);
    } catch {
      return false;
    }
  }
  return false;
}

/** 这个 Agent 最近的运行里，确认卡（approval_required 事件）上出现过这个工具 */
async function seenOnApprovalCard(ctx: Context, agentId: string, tool: string): Promise<boolean> {
  const runs = await repo(Runs).find({ where: { workspaceId: ctx.workspaceId, agentId }, select: { id: true }, order: { createdAt: "DESC" }, take: RECENT_RUNS });
  if (!runs.length) return false;
  const events = await inflateRows(ctx.workspaceId, await repo(Events).find({ where: { workspaceId: ctx.workspaceId, runId: In(runs.map((r) => r.id)), type: "approval_required" }, select: { id: true, data: true } }), "data");
  return events.some((e) => {
    try {
      return (JSON.parse(e.data) as { tool?: unknown }).tool === tool;
    } catch {
      return false;
    }
  });
}

/** 加进「以后自动执行」名单前调用：认不得的工具 400 */
export async function assertGrantableTool(ctx: Context, agentId: string, tool: string): Promise<void> {
  const ok = NAME.test(tool) && (BUILTIN_TOOL_NAMES.has(tool) || (await knownByResource(ctx, tool)) || (await seenOnApprovalCard(ctx, agentId, tool)));
  if (!ok) fail(400, "没有这个工具，不能加进自动执行名单；请在确认卡上勾选「以后自动执行」");
}
