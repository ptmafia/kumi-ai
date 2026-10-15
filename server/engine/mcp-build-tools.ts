// 「接入 MCP」的搭建工具（单一主助手设计末尾「更正（2026-10-13）」；批 2 追加项 N2）。
//
// Kumi 进入 mcp 搭建模式时有效配置打开 mcpCreator（server/engine/build-modes.ts withBuildFlags），这里的三个工具按这个开关编译：
//   - save_mcp：建或改一个 MCP 连接（要用户确认）。规则与连接页同一套（server/mcp.ts saveMcpConnection：只有所有者能建、
//     地址过出站检查、请求头不放认证信息……）。不在对话里收密钥：要密钥的请用户到 MCP 连接页面填；要 OAuth 的返回 needsAuthorization，
//     会话里挂授权卡（src/features/cards/McpAuthorizeCard.tsx），用户点「去授权」在新窗口完成，回来说「好了」。
//   - list_mcp_tools：连上服务列出工具（只读 / 写），并给出推荐启用的工具（只读优先、与用户目标相关的在前）。
//     与连接页「连接测试」同一个发现（server/mcp.ts discoverMcp），发现到的清单写进连接。
//   - enable_mcp_tools：保存启用的工具（要用户确认）。保存后 Kumi 从下一条消息起就能用（resolveKumiConfig 按发起人看得到、选了工具的 MCP 算）。
// 一律以运行用户本人的权限操作（去掉运行内部的 trusted）。页头「正在接入 X」：save / enable 后 setBuildTarget。
import { Type } from "typebox";
import { ApiError, fail, resource, resources, type Context } from "../store";
import { discoverMcp, saveMcpConnection } from "../mcp";
import { mcpHasOAuthTokens } from "../oauth";
import { setBuildTarget } from "./build-modes.ts";
import { agentCfgOf } from "./agent-cfg.ts";
import { MAX_ENABLED_MCP_TOOLS } from "../../shared/mcp-tools.ts";
import type { KumiTool, AgentToolResult, ChordContext } from "./agent-types.ts";
import type { ToolContext } from "./tools";
import type { Resource } from "../../shared/types.ts";

export const MCP_BUILD_TOOL_LABELS = {
  save_mcp: "保存 MCP 连接",
  list_mcp_tools: "查看 MCP 服务的工具",
  enable_mcp_tools: "启用 MCP 工具",
} as const;
export const MCP_BUILD_TOOLS = Object.keys(MCP_BUILD_TOOL_LABELS) as (keyof typeof MCP_BUILD_TOOL_LABELS)[];

/** MCP 连接在「连接与能力」里的地址：填密钥、授权、看工具都在这里 */
export const MCP_CONNECTIONS_URL = "#/connections/mcp";

export type McpBuildToolKit = {
  check(tc: ToolContext, context: ChordContext): Promise<void>;
  markReadOnly(tc: ToolContext, name: string, kind: "local" | "remote"): void;
  markIdempotent(tc: ToolContext, name: string, value: boolean): void;
  textResult(value: unknown): AgentToolResult<Record<string, never>>;
};

const saveParams = Type.Object({
  name: Type.String({ description: "连接的名字，用服务名（例如 Notion、Linear）" }),
  url: Type.String({ description: "MCP 服务地址（streamable HTTP，https 开头）。要用户提供或确认，不要编" }),
  auth: Type.Union([Type.Literal("none"), Type.Literal("bearer"), Type.Literal("oauth")], {
    description: "授权方式：none = 不需要；bearer = 要密钥（用户之后在 MCP 连接页面填，不在对话里收）；oauth = 用户在新窗口登录授权",
  }),
  description: Type.Optional(Type.String({ description: "一句话说明这个服务是做什么的，团队里的人看得懂" })),
  id: Type.Optional(Type.String({ description: "改已有的连接（包括改名）时它的 id；不填时同一地址的已有连接会被更新、不会重复建，名字保持原来的" })),
});
const listParams = Type.Object({
  id: Type.String({ description: "MCP 连接的 id（save_mcp 的结果里有）" }),
  goal: Type.Optional(Type.String({ description: "用户想用这个服务做什么（一句话），用来挑推荐的工具" })),
});
const enableParams = Type.Object({
  id: Type.String({ description: "MCP 连接的 id" }),
  tools: Type.Array(Type.String(), { description: "要启用的工具名（list_mcp_tools 列出的 name），其余的关掉" }),
});

const asUser = (t: ToolContext): Context => ({ ...t.ctx, trusted: false });

/** 只有工作空间所有者能建 MCP 连接（与连接页一致）：给清楚的说明 */
function requireMcpOwner(ctx: Context) {
  if (ctx.role !== "owner") fail(403, "只有工作空间所有者能接入 MCP 服务，请联系所有者来接入");
}

async function creatorOn(t: ToolContext) {
  if ((await agentCfgOf(t)).mcpCreator !== true) fail(403, "这个对话不在接入 MCP 的搭建里");
}

const authText = (auth: string) => (auth === "oauth" ? "OAuth 授权" : auth === "bearer" ? "密钥" : "不需要授权");

type ToolInfo = { name: string; title?: string; description?: string; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean }; _meta?: { ui?: { visibility?: string[] } } };

/** 只给 MCP 服务自带界面用的工具（visibility 不含 model）：模型调不到，不推荐也不列 */
const appOnly = (t: ToolInfo) => Array.isArray(t._meta?.ui?.visibility) && !t._meta!.ui!.visibility!.includes("model");

/** 目标里的词：拉丁字母词（≥ 3 个字母）与汉字 / 假名的两字组 */
function goalTerms(goal: string): string[] {
  const out = new Set<string>();
  for (const w of goal.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []) out.add(w);
  for (const run of goal.match(/[぀-ヿ一-鿿]+/g) ?? []) {
    if (run.length === 1) out.add(run);
    for (let i = 0; i + 2 <= run.length; i++) out.add(run.slice(i, i + 2));
  }
  return [...out];
}

/**
 * 推荐启用哪些工具（纯函数）：只读的优先；给了目标时与目标相关的在前，有相关的只读工具就只推荐它们；
 * 写操作不默认推荐，与目标相关的写操作列在 optional 里，由用户决定要不要开。
 */
export function recommendMcpTools(tools: ToolInfo[], goal?: string): { recommended: string[]; optional: string[] } {
  const terms = goal ? goalTerms(goal) : [];
  const score = (t: ToolInfo) => {
    if (!terms.length) return 0;
    const hay = `${t.name.replace(/[_-]+/g, " ")} ${t.title ?? ""} ${t.description ?? ""}`.toLowerCase();
    return terms.filter((w) => hay.includes(w)).length;
  };
  const usable = tools.filter((t) => !appOnly(t)).map((t) => ({ t, s: score(t), ro: t.annotations?.readOnlyHint === true }));
  const reads = usable.filter((x) => x.ro).sort((a, b) => b.s - a.s);
  const related = reads.filter((x) => x.s > 0);
  const recommended = (related.length ? related : reads).slice(0, 15).map((x) => x.t.name);
  const optional = usable
    .filter((x) => !x.ro && x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, 10)
    .map((x) => x.t.name);
  return { recommended, optional };
}

const brief = (r: Resource) => ({ id: r.id, name: r.name, url: String(r.data?.url ?? ""), auth: String(r.data?.auth ?? "bearer") });

/** 这个连接还差什么才能连上：OAuth 没授权过 → authorize；要密钥但没填 → secret；都不差 → null */
async function missingAccess(r: Resource): Promise<"authorize" | "secret" | null> {
  if (r.data?.auth === "oauth") return (await mcpHasOAuthTokens(r.id)) ? null : "authorize";
  if ((r.data?.auth ?? "bearer") === "bearer" && !r.hasSecret) return "secret";
  return null;
}

/** 请用户去授权 / 填密钥时给模型的结果（会话里按 needsAuthorization 挂授权卡） */
function accessNeeded(r: Resource, need: "authorize" | "secret") {
  return need === "authorize"
    ? {
        needsAuthorization: true,
        mcp: brief(r),
        connectionsUrl: MCP_CONNECTIONS_URL,
        next: `「${r.name}」要先授权：会话里有一张授权卡，请用户点「去授权」，在新打开的窗口里登录并同意，完成后回到这里说「好了」，你再调用 list_mcp_tools。看不到卡片时请用户打开 [MCP 连接](${MCP_CONNECTIONS_URL}) 页面，在「${r.name}」上点「授权」。`,
      }
    : {
        needsSecret: true,
        mcp: brief(r),
        connectionsUrl: MCP_CONNECTIONS_URL,
        next: `「${r.name}」要密钥：请用户打开 [MCP 连接](${MCP_CONNECTIONS_URL}) 页面，在「${r.name}」里填上密钥并保存，填好回来说一声，你再调用 list_mcp_tools。不要在对话里要密钥；用户贴了密钥，不要复述，请他到服务那边作废、重新生成后在页面里填。`,
      };
}

export function compileMcpBuildTools(tc: ToolContext, kit: McpBuildToolKit): KumiTool<ToolContext>[] {
  for (const [k, v] of Object.entries(MCP_BUILD_TOOL_LABELS)) tc.labels.set(k, v);
  // 非所有者不弹确认：执行时直接说明只有所有者能接入（确认了也做不成）
  tc.approvalPolicy.set("save_mcp", () => tc.ctx.role === "owner");
  tc.approvalPolicy.set("enable_mcp_tools", () => tc.ctx.role === "owner");
  tc.approvalPolicy.set("list_mcp_tools", () => false);
  kit.markIdempotent(tc, "save_mcp", false);
  kit.markIdempotent(tc, "enable_mcp_tools", true);
  // 发现会改连接上记的工具清单与状态，但对外部服务只读
  kit.markIdempotent(tc, "list_mcp_tools", true);
  kit.markReadOnly(tc, "list_mcp_tools", "remote");

  const save: KumiTool<ToolContext, typeof saveParams, Record<string, never>> = {
    name: "save_mcp",
    label: MCP_BUILD_TOOL_LABELS.save_mcp,
    description:
      "新建或修改一个 MCP 连接（地址 + 授权方式），需要用户确认。地址要用户提供或确认，不要编。" +
      "同一地址已有连接时更新那个连接（不新建、不改它的名字），结果里 updatedExisting: true 和 notice 写明，要照实告诉用户；改名要带 id。" +
      "保存后：不需要授权的直接 list_mcp_tools；要 OAuth 的返回 needsAuthorization，会话里有授权卡，等用户授权完再 list_mcp_tools；" +
      "要密钥的返回 needsSecret，请用户到 MCP 连接页面填密钥（不在对话里收）。只有工作空间所有者能建 MCP 连接。",
    parameters: saveParams,
    executionMode: "sequential",
    async execute(_id, params, _u, t: ToolContext, _inv, context) {
      await kit.check(t, context as ChordContext);
      await creatorOn(t);
      const ctx = asUser(t);
      requireMcpOwner(ctx);
      const url = params.url.trim();
      let old: Resource | null = null;
      if (params.id) old = await resource(ctx, params.id, "mcp");
      else old = (await resources(ctx, "mcp")).find((r) => String(r.data?.url ?? "").trim() === url) ?? null;
      // 没带 id、按同一地址撞上已有连接：更新它（不重复建），但名字保持用户起的（走查 2026-10-15 P2-5：曾被悄悄改名）；改名要带 id
      const sameUrl = !params.id && !!old;
      const data = {
        ...(old?.data ?? {}),
        url,
        auth: params.auth,
        description: (params.description ?? old?.data?.description ?? "").slice(0, 1000),
      };
      const name = sameUrl ? old!.name : params.name.trim().slice(0, 80) || old?.name || "MCP";
      const saved = await saveMcpConnection(ctx, { ...(old ? { id: old.id } : {}), name, data });
      await setBuildTarget(t.ctx, t.sessionId, "mcp", { id: saved.id, name: saved.name }, t.runId);
      const need = await missingAccess(saved);
      const asked = params.name.trim();
      return kit.textResult({
        saved: true,
        created: !old,
        ...(sameUrl
          ? {
              updatedExisting: true,
              notice: `同一地址已经有连接「${saved.name}」：已更新已有的连接「${saved.name}」（未新建），名字保持「${saved.name}」${asked && asked !== saved.name ? `，没有改成「${asked}」` : ""}。回复里要明确告诉用户这一点；用户要改名时带上 id: "${saved.id}" 再调 save_mcp。`,
            }
          : {}),
        authMode: authText(saved.data.auth),
        ...(need ? accessNeeded(saved, need) : { mcp: brief(saved), next: "调用 list_mcp_tools 连上服务、看看有哪些工具。" }),
      });
    },
  };

  const list: KumiTool<ToolContext, typeof listParams, Record<string, never>> = {
    name: "list_mcp_tools",
    label: MCP_BUILD_TOOL_LABELS.list_mcp_tools,
    description:
      "连上 MCP 服务，列出它的工具（名称、说明、只读还是会改数据），并给出推荐启用的工具（只读优先、和用户目标相关的在前）。" +
      "还没授权 / 没填密钥时返回 needsAuthorization / needsSecret，不算出错。",
    parameters: listParams,
    executionMode: "sequential",
    async execute(_id, params, _u, t: ToolContext, _inv, context) {
      await kit.check(t, context as ChordContext);
      await creatorOn(t);
      const ctx = asUser(t);
      requireMcpOwner(ctx);
      const r = await resource(ctx, params.id, "mcp");
      const need = await missingAccess(r);
      if (need) return kit.textResult(accessNeeded(r, need));
      let found: Resource;
      try {
        found = await discoverMcp(ctx, r.id);
      } catch (e) {
        if (e instanceof ApiError && /需要重新授权/.test(e.message)) return kit.textResult(accessNeeded(r, "authorize"));
        const status = (e as { status?: unknown })?.status;
        if (!(e instanceof ApiError) && (status === 401 || status === 403)) return kit.textResult(accessNeeded(r, r.data?.auth === "oauth" ? "authorize" : "secret"));
        throw e;
      }
      const tools = ((found.data?.tools ?? []) as ToolInfo[]).filter((x) => !appOnly(x));
      const { recommended, optional } = recommendMcpTools(tools, params.goal);
      return kit.textResult({
        mcp: brief(found),
        count: tools.length,
        tools: tools.map((x) => ({
          name: x.name,
          ...(x.title ? { title: x.title } : {}),
          description: String(x.description ?? "").slice(0, 300),
          access: x.annotations?.readOnlyHint === true ? "read" : "write",
        })),
        enabled: found.data?.enabledTools ?? [],
        recommended,
        optional,
        next:
          "用一两句话说明推荐哪些、为什么（只读的先开；会改外部数据的工具说清楚它会改什么，用户要了再开）。" +
          "工具多时用 ask_user 给一个多选，推荐项写在前面并标出「推荐」；用户选定后用 enable_mcp_tools 保存。",
      });
    },
  };

  const enable: KumiTool<ToolContext, typeof enableParams, Record<string, never>> = {
    name: "enable_mcp_tools",
    label: MCP_BUILD_TOOL_LABELS.enable_mcp_tools,
    description: "保存这个 MCP 连接里启用的工具（其余的关掉），需要用户确认。先用 list_mcp_tools 列出工具。保存后 Kumi 从下一条消息起就能用这些工具。",
    parameters: enableParams,
    executionMode: "sequential",
    async execute(_id, params, _u, t: ToolContext, _inv, context) {
      await kit.check(t, context as ChordContext);
      await creatorOn(t);
      const ctx = asUser(t);
      requireMcpOwner(ctx);
      const r = await resource(ctx, params.id, "mcp");
      const known = new Set(((r.data?.tools ?? []) as ToolInfo[]).map((x) => x.name));
      if (!known.size) fail(400, "还没有列出这个 MCP 服务的工具，请先连上服务看看有哪些工具");
      const want = [...new Set(params.tools.map((x) => String(x).trim()).filter(Boolean))];
      const unknown = want.filter((x) => !known.has(x));
      if (unknown.length) fail(400, "这个 MCP 服务没有这些工具：{names}", { names: unknown.join(", ") });
      if (want.length > MAX_ENABLED_MCP_TOOLS) fail(400, "一个 MCP 服务最多启用 {n} 个工具", { n: MAX_ENABLED_MCP_TOOLS });
      const saved = await saveMcpConnection(ctx, { id: r.id, name: r.name, data: { ...r.data, enabledTools: want } });
      await setBuildTarget(t.ctx, t.sessionId, "mcp", { id: saved.id, name: saved.name }, t.runId);
      return kit.textResult({
        saved: true,
        mcp: brief(saved),
        enabledTools: saved.data.enabledTools,
        note: "保存好了。从下一条消息起 Kumi 就能用这些工具（「Kumi 助手」设置里可以关掉）。问用户要不要现在试一下；接入完成后调用 end_build。",
      });
    },
  };

  return [save as never, list as never, enable as never];
}
