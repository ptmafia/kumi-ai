import type { Resource } from "../../../shared/types";
import type { ConnectionTab } from "@/app/routes";
import { isOwner, type Role } from "@/app/permissions";
import { mcpAuthState, mcpToolsText } from "@/app/mcpStatus";
import type { Pill } from "@/components/ResourceRow";
import { formatTime } from "@/lib/format";

export type { McpAuthState } from "@/app/mcpStatus";

export type ConnKind = "tool" | "mcp";
export const TAB_LABEL: Record<ConnectionTab, string> = { tools: "工具", mcp: "MCP", skills: "Skills", memory: "记忆" };

/** Tab 上显示的是未过滤的总数（基线 §4）。 */
export function tabCounts(resources: Resource[]): Record<ConnectionTab, number> {
  const n = (kind: string) => resources.filter((r) => r.kind === kind).length;
  return { tools: n("tool"), mcp: n("mcp"), skills: n("skill"), memory: n("memory") };
}

/** 工具页和 MCP 页的搜索（spec §10.1 新增）：名称、描述、URL，不分大小写。 */
export function filterConnections(list: Resource[], query: string): Resource[] {
  const q = query.trim().toLowerCase();
  if (!q) return list;
  return list.filter((r) => `${r.name} ${r.data?.description ?? ""} ${r.data?.url ?? ""}`.toLowerCase().includes(q));
}

export type ConnectionAction = "authorize" | "discover" | "tools" | "edit" | "view" | "history" | "delete";

/**
 * 列表行的主操作（spec §10.2，顺序与旧 Resources.tsx:660-670 一致）：待授权 → 授权；连接失败 → 重新测试；
 * 已发现工具 → 选择工具；其余 MCP → 连接测试、工具 → 编辑。非所有者只能看：主操作是「查看」（spec §10.5）。
 */
export function primaryConnectionAction(r: Resource, role: Role): ConnectionAction {
  if (!isOwner(role)) return "view";
  if (r.kind !== "mcp") return "edit";
  if (mcpAuthState(r) === "pending") return "authorize";
  if (r.data?.status === "error") return "discover";
  if ((r.data?.tools?.length ?? 0) > 0) return "tools";
  return "discover";
}

/** ⋯ 菜单：其余候选操作（不含主操作），加上「历史」；所有者最后是「删除」。非所有者只有只读项。 */
export function menuConnectionActions(r: Resource, role: Role): ConnectionAction[] {
  const primary = primaryConnectionAction(r, role);
  const hasTools = r.kind === "mcp" && (r.data?.tools?.length ?? 0) > 0;
  if (!isOwner(role)) return [...(hasTools ? (["tools"] as const) : []), "history"];
  const candidates: ConnectionAction[] =
    r.kind === "mcp" ? [...(r.data?.auth === "oauth" ? (["authorize"] as const) : []), "discover", ...(hasTools ? (["tools"] as const) : []), "edit"] : ["edit"];
  return [...candidates.filter((a) => a !== primary), "history", "delete"];
}

export function actionLabel(action: ConnectionAction, r: Resource, role: Role): string {
  switch (action) {
    case "authorize":
      return mcpAuthState(r) === "pending" ? "授权" : "重新授权";
    case "discover":
      return r.data?.status === "error" ? "重新测试" : "连接测试";
    case "tools":
      return isOwner(role) ? "选择工具" : "查看工具";
    case "edit":
      return "编辑";
    case "view":
      return "查看";
    case "history":
      return "历史";
    case "delete":
      return "删除";
  }
}

/**
 * 状态标签（基线 §4 的规则，顺序按 mockup 06）：三重编码由 StatusPill 负责，这里只决定内容。
 * OAuth 的授权状态与工具计数来自 @/app/mcpStatus，和 Agent 编辑器的"能力"分区同一份（spec §2 成功标准 5）。
 */
export function connectionPills(r: Resource): Pill[] {
  const d = r.data ?? {};
  const approval: Pill[] = d.approval ? [{ tone: "warn", icon: "alert", label: "调用前确认" }] : [];
  if (r.kind !== "mcp")
    return [
      { tone: "neutral", icon: null, label: d.type === "builtin" ? "内置工具" : `${d.method ?? "POST"} API` },
      d.enabled === false ? { tone: "neutral", icon: "slash", label: "已停用" } : { tone: "ok", icon: "check", label: "已启用" },
      ...approval,
    ];
  const status: Pill =
    d.status === "connected"
      ? { tone: "ok", icon: "check", label: "已连接" }
      : d.status === "error"
        ? { tone: "err", icon: "x", label: "连接失败" }
        : { tone: "neutral", icon: "clock", label: "未验证" };
  const auth = mcpAuthState(r);
  const oauth: Pill[] =
    auth === "pending"
      ? [{ tone: "warn", icon: "clock", label: "OAuth 待授权" }]
      : auth === "unconfirmed"
        ? [{ tone: "warn", icon: "clock", label: "OAuth 待确认" }]
        : auth === "authorized"
          ? [{ tone: "ok", icon: "shield", label: "OAuth 已授权" }]
          : [];
  return [
    status,
    ...oauth,
    { tone: "neutral", icon: null, label: mcpToolsText(r) },
    ...approval,
    { tone: "neutral", icon: null, label: d.transport === "sse" ? "SSE" : "Streamable HTTP" },
  ];
}

/** 行里的描述位置：连接失败时换成错误说明（错误色，spec §10.2）；MCP 没写描述时显示 URL（等宽）。 */
export function connectionDescription(r: Resource, lastError?: string): { text: string; tone: "muted" | "err"; mono: boolean } {
  const d = r.data ?? {};
  if (r.kind === "mcp" && d.status === "error") {
    const head = lastError
      ? `连接测试失败：${lastError}。`
      : `上次连接测试未通过${d.lastChecked ? `（${formatTime(d.lastChecked)}）` : ""}。`;
    const tail = d.auth === "oauth" ? "检查服务地址后点「重新测试」；授权没有完成的话，在 ⋯ 里点「重新授权」。" : "检查服务地址与认证信息后点「重新测试」。";
    return { text: head + tail, tone: "err", mono: false };
  }
  if (d.description) return { text: d.description, tone: "muted", mono: false };
  return r.kind === "mcp" ? { text: d.url ?? "", tone: "muted", mono: true } : { text: "暂无描述", tone: "muted", mono: false };
}

/** OAuth 行的补充说明：刚点过「授权」，或者授权还没被一次成功的连接测试确认过。 */
export function oauthHint(r: Resource, startedThisSession: boolean): string | null {
  const auth = mcpAuthState(r);
  if (auth === "none" || auth === "authorized") return null;
  if (startedThisSession) return "授权页已在新标签页打开。完成授权后回到这里点「连接测试」。";
  if (auth === "unconfirmed" && r.data?.status !== "error") return "已经发起过授权，但还没有用它连上过服务：点「连接测试」确认；授权没有完成的话，在 ⋯ 里点「重新授权」。";
  return null;
}

/** 历史版本与当前配置相比，哪些字段不一样（只列字段名，spec §10.3「历史」页）。 */
const FIELD_LABELS: Record<ConnKind, [string, string][]> = {
  tool: [
    ["name", "名称"],
    ["description", "描述"],
    ["type", "工具类型"],
    ["builtin", "内置能力"],
    ["url", "URL"],
    ["method", "请求方法"],
    ["schema", "参数定义"],
    ["headers", "额外请求头"],
    ["approval", "调用前确认"],
    ["enabled", "启用"],
  ],
  mcp: [
    ["name", "名称"],
    ["description", "描述"],
    ["url", "服务 URL"],
    ["transport", "连接方式"],
    ["auth", "认证方式"],
    ["headers", "额外请求头"],
    ["approval", "调用前确认"],
    ["enabledTools", "已选工具"],
    ["tools", "发现的工具"],
    ["status", "连接状态"],
  ],
};
const canonical = (key: string, v: unknown) =>
  JSON.stringify(key === "enabledTools" && Array.isArray(v) ? [...v].sort() : v === undefined ? null : v);

export function changedFieldLabels(kind: ConnKind, before: { name: string; data: any }, after: { name: string; data: any }): string[] {
  return FIELD_LABELS[kind]
    .filter(([key]) =>
      key === "name" ? before.name !== after.name : canonical(key, before.data?.[key]) !== canonical(key, after.data?.[key]),
    )
    .map(([, label]) => label);
}
