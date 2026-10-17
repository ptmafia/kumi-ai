import type { Resource } from "../../../shared/types";
import type { ConnectionTab } from "@/app/routes";
import { isOwner, type Role } from "@/app/permissions";
import { mcpAuthState, mcpToolsText, type McpAuthState } from "@/app/mcpStatus";
import type { Pill } from "@/components/ResourceRow";
import { formatTime } from "@/lib/format";
import { locale, t } from "@/lib/i18n";
import { draftFromResource, isDraftDirty, type ConnectionDraft } from "./form";
import type { McpHealthInfo } from "../../../shared/mcp-health";
import { serverText } from "@/features/conversation/serverText";
import { isListedAgent } from "./agents/model";

export type { McpAuthState } from "@/app/mcpStatus";

/** 并列项的分隔：中文、日文用顿号，英文用逗号。 */
export const joinList = (items: string[]) => items.join(locale() === "en" ? ", " : "、");

export type ConnKind = "tool" | "mcp";
export const TAB_LABEL: Record<ConnectionTab, string> = { integrations: t("系统集成"), skills: t("技能"), mcp: "MCP", agents: t("nav::Agent") };
/**
 * 每个页签一句话（走查 K-42）：说清各自是什么、什么时候用。干活的写 Kumi（一致性审查附录 A-8）；
 * 没有「工具」「记忆」页签（附录 A-7 / A-10）：工具附带在技能里，记忆在「Kumi 助手」与 Agent 编辑页。
 */
export const TAB_DESCRIPTION: Record<ConnectionTab, string> = {
  integrations: t("系统集成：连接广告平台、店铺等系统的账号，让 Kumi 读写那里的数据。"),
  skills: t("技能：整理好的做法和业务知识，可以附带调用接口的工具；Kumi 做相关任务时按需读取。"),
  mcp: t("MCP：别的服务提供的一整组现成工具，接上就能用。"),
  agents: t("Agent：有固定范围、权限和指令的专用 Agent，用于自动规则、应用和团队流程。"),
};

/**
 * Tab 上显示的是未过滤的总数（基线 §4）。Agent 页签不数 Kumi 与内置的 Agent（hiddenAgents = agents/model.ts hiddenAgentIds，
 * 与页签里列出的是同一个判断）。
 */
export function tabCounts(resources: Resource[], hiddenAgents: ReadonlySet<string> = new Set()): Record<ConnectionTab, number> {
  const n = (kind: string) => resources.filter((r) => r.kind === kind).length;
  return { integrations: n("integration"), skills: n("skill"), mcp: n("mcp"), agents: resources.filter((r) => isListedAgent(r, hiddenAgents)).length };
}

/** 工具页和 MCP 页的搜索（spec §10.1 新增）：名称、描述、URL，不分大小写。 */
export function filterConnections(list: Resource[], query: string): Resource[] {
  const q = query.trim().toLowerCase();
  if (!q) return list;
  return list.filter((r) => `${r.name} ${r.data?.description ?? ""} ${r.data?.url ?? ""}`.toLowerCase().includes(q));
}

/**
 * 运行里用到时连不上（GET /mcp/health，server/mcp-health.ts）：比上一次连接测试新的才算——之后测过、授权过就以那次为准。
 */
export function currentMcpHealth(r: Resource, h: McpHealthInfo | undefined): McpHealthInfo | undefined {
  if (!h || r.kind !== "mcp") return undefined;
  const checked = Number(r.data?.lastChecked) || 0;
  return h.failedAt > checked || r.data?.status !== "connected" ? h : undefined;
}

export type ConnectionAction = "authorize" | "discover" | "tools" | "edit" | "view" | "history" | "delete";

/**
 * 列表行的主操作（spec §10.2，顺序与旧 Resources.tsx:660-670 一致）：待授权 → 授权；连接失败 → 重新测试；
 * 已发现工具 → 选择工具；其余 MCP → 连接测试、工具 → 编辑。非所有者只能看：主操作是「查看」（spec §10.5）。
 */
export function primaryConnectionAction(r: Resource, role: Role, health?: McpHealthInfo): ConnectionAction {
  if (!isOwner(role)) return "view";
  if (r.kind !== "mcp") return "edit";
  if (mcpAuthState(r) === "pending") return "authorize";
  // 用到时凭据过期：OAuth 型直接「重新授权」，其余「重新测试」
  if (health) return health.problem === "auth" && r.data?.auth === "oauth" ? "authorize" : "discover";
  if (r.data?.status === "error") return "discover";
  if ((r.data?.tools?.length ?? 0) > 0) return "tools";
  return "discover";
}

/**
 * ⋯ 菜单：其余候选操作（不含主操作），加上「历史」；所有者最后是「删除」。非所有者只有只读项。
 * 待授权时不给「连接测试」：还没有凭证，必然 Unauthorized（F2，与抽屉的裁定 M3-25 一致）。
 */
export function menuConnectionActions(r: Resource, role: Role, health?: McpHealthInfo): ConnectionAction[] {
  const primary = primaryConnectionAction(r, role, health);
  const hasTools = r.kind === "mcp" && (r.data?.tools?.length ?? 0) > 0;
  if (!isOwner(role)) return [...(hasTools ? (["tools"] as const) : []), "history"];
  const pending = mcpAuthState(r) === "pending";
  const candidates: ConnectionAction[] =
    r.kind === "mcp"
      ? [...(r.data?.auth === "oauth" ? (["authorize"] as const) : []), ...(pending ? [] : (["discover"] as const)), ...(hasTools ? (["tools"] as const) : []), "edit"]
      : ["edit"];
  return [...candidates.filter((a) => a !== primary), "history", "delete"];
}

export function actionLabel(action: ConnectionAction, r: Resource, role: Role, health?: McpHealthInfo): string {
  switch (action) {
    case "authorize":
      return mcpAuthState(r) === "pending" ? t("授权") : t("重新授权");
    case "discover":
      return r.data?.status === "error" || health ? t("重新测试") : t("连接测试");
    case "tools":
      return isOwner(role) ? t("选择工具") : t("查看工具");
    case "edit":
      return t("编辑");
    case "view":
      return t("查看");
    case "history":
      return t("历史");
    case "delete":
      return t("删除");
  }
}

/**
 * 状态标签（基线 §4 的规则，顺序按 mockup 06）：三重编码由 StatusPill 负责，这里只决定内容。
 * OAuth 的授权状态与工具计数来自 @/app/mcpStatus，和 Agent 编辑器的"能力"分区同一份（spec §2 成功标准 5）。
 */
export function connectionPills(r: Resource, health?: McpHealthInfo): Pill[] {
  const d = r.data ?? {};
  const approval: Pill[] = d.approval ? [{ tone: "warn", icon: "alert", label: t("调用前确认") }] : [];
  if (r.kind !== "mcp")
    return [
      { tone: "neutral", icon: null, label: d.type === "builtin" ? t("内置工具") : `${d.method ?? "POST"} API` },
      d.enabled === false ? { tone: "neutral", icon: "slash", label: t("已停用") } : { tone: "ok", icon: "check", label: t("已启用") },
      ...approval,
    ];
  const status: Pill = health
    ? health.problem === "auth"
      ? { tone: "err", icon: "x", label: t("授权已过期") }
      : { tone: "err", icon: "x", label: t("连接失败") }
    : d.status === "connected"
      ? { tone: "ok", icon: "check", label: t("已连接") }
      : d.status === "error"
        ? { tone: "err", icon: "x", label: t("连接失败") }
        : { tone: "neutral", icon: "clock", label: t("未验证") };
  const auth = mcpAuthState(r);
  const oauth: Pill[] =
    auth === "pending"
      ? [{ tone: "warn", icon: "clock", label: t("OAuth 待授权") }]
      : auth === "unconfirmed"
        ? [{ tone: "warn", icon: "clock", label: t("OAuth 待验证") }]
        : auth === "authorized"
          ? [{ tone: "ok", icon: "shield", label: t("OAuth 已授权") }]
          : [];
  return [
    status,
    ...oauth,
    { tone: "neutral", icon: null, label: mcpToolsText(r) },
    ...approval,
  ];
}

/**
 * 行里的描述位置：连接失败时换成错误说明（错误色，spec §10.2）；MCP 没写描述时显示 URL（等宽）。
 * 失败说明按授权状态写下一步（F2：待授权时先授权）；只读（非所有者）时不写"点「…」"，
 * 改成中性说法，写法与 McpToolsPanel 只读空状态一致（F3）。
 */
export function connectionDescription(r: Resource, lastError?: string, readOnly = false, health?: McpHealthInfo): { text: string; tone: "muted" | "err"; mono: boolean } {
  const d = r.data ?? {};
  // 运行里用到时连不上（比上一次连接测试新）：一行人话 + 下一步
  if (r.kind === "mcp" && health && !lastError) {
    const reauth = health.problem === "auth" && d.auth === "oauth";
    const time = formatTime(health.failedAt);
    // 原因已经写了下一步（「…请重新授权」「…请检查地址」）：OAuth 过期只写事实，按钮就是下一步；其余写原因 + 处理好后重新测试
    const head = reauth ? t("最近一次使用时授权已过期（{time}）。", { time }) : t("最近一次使用时连不上（{time}）：{reason}。", { time, reason: serverText(health.reason) });
    const tail = readOnly
      ? reauth
        ? t("所有者重新授权后，Kumi 就能接着用它。")
        : t("所有者检查并重新测试通过后，Agent 才能调用这个服务。")
      : reauth
        ? t("点「{action}」后就能接着用。", { action: mcpAuthState(r) === "pending" ? t("授权") : t("重新授权") })
        : t("处理好后点「重新测试」。");
    return { text: head + tail, tone: "err", mono: false };
  }
  if (r.kind === "mcp" && d.status === "error") {
    const head = lastError
      ? t("连接测试失败：{error}。", { error: lastError })
      : d.lastChecked
        ? t("上次连接测试未通过（{time}）。", { time: formatTime(d.lastChecked) })
        : t("上次连接测试未通过。");
    const pending = mcpAuthState(r) === "pending";
    const tail = readOnly
      ? pending
        ? t("所有者完成授权后，Agent 才能调用这个服务。")
        : t("所有者检查并重新测试通过后，Agent 才能调用这个服务。")
      : pending
        ? t("先点「授权」完成授权，再做连接测试。")
        : d.auth === "oauth"
          ? t("检查服务地址后点「重新测试」；授权没有完成的话，在 ⋯ 里点「重新授权」。")
          : t("检查服务地址与认证信息后点「重新测试」。");
    return { text: head + tail, tone: "err", mono: false };
  }
  if (d.description) return { text: d.description, tone: "muted", mono: false };
  return r.kind === "mcp" ? { text: d.url ?? "", tone: "muted", mono: true } : { text: t("暂无描述"), tone: "muted", mono: false };
}

/** OAuth 行的补充说明：刚点过「授权」，或者授权还没被一次成功的连接测试确认过。写的都是操作指引，只给所有者（F3）。 */
export function oauthHint(r: Resource, startedThisSession: boolean, role: Role): string | null {
  const auth = mcpAuthState(r);
  if (!isOwner(role) || auth === "none" || auth === "authorized") return null;
  if (startedThisSession) return t("授权页已在新标签页打开。完成授权后回到这里点「连接测试」。");
  if (auth === "unconfirmed" && r.data?.status !== "error") return t("授权可能还没完成：点「连接测试」确认；不成功就在 ⋯ 里点「重新授权」。");
  return null;
}

/**
 * 抽屉里的授权状态看"保存之后"（F8）：已存的是 OAuth、表单里仍是 OAuth 才沿用它的状态；
 * 新建、或者这次才切到 OAuth（包括已保存的 Bearer 切过来，保存时服务端会清掉旧凭证），都还没授权。
 */
export function drawerAuthState(kind: ConnKind, resource: Pick<Resource, "data" | "hasSecret"> | null, draftAuth: string): McpAuthState {
  if (kind !== "mcp" || draftAuth !== "oauth") return "none";
  return resource?.data?.auth === "oauth" ? mcpAuthState(resource) : "pending";
}

/** 抽屉底栏给不给连接测试：只有所有者的 MCP 抽屉；还没授权过的 OAuth 必然 Unauthorized，不给（裁定 M3-25）。 */
export function drawerCanTest(kind: ConnKind, authState: McpAuthState, readOnly: boolean): boolean {
  return kind === "mcp" && !readOnly && authState !== "pending";
}

/** 抽屉里连接测试失败的说明（F5，显示在页签上方，哪一页都看得到）：OAuth 连接提示可以重新授权。 */
export function drawerTestFailure(r: Pick<Resource, "data">, error: string): string {
  const tail = r.data?.auth === "oauth" ? t("检查服务地址后重新测试；授权没有完成的话，关闭面板后在列表的 ⋯ 里点「重新授权」。") : t("检查服务地址与认证信息后重新测试。");
  return t("连接测试失败：{error}。", { error }) + tail;
}

/**
 * 抽屉里连接测试成功后，表单怎么跟上服务端的新结果（F6）：服务端只保留原来勾过、且仍然存在的工具（m3-facts §3.1）。
 * 没有改动：整份换成新结果；有改动：保留改动，只把已选工具里已经不存在的去掉（基准同样去掉，跟服务端一致）。
 */
export function draftAfterDiscover(
  kind: ConnKind,
  current: { draft: ConnectionDraft; base: ConnectionDraft },
  updated: Pick<Resource, "name" | "data">,
): { draft: ConnectionDraft; base: ConnectionDraft } {
  if (!isDraftDirty(current.draft, current.base)) {
    const next = draftFromResource(kind, updated as Resource);
    return { draft: next, base: next };
  }
  const names = new Set(((updated.data?.tools ?? []) as { name: string }[]).map((t) => t.name));
  const keep = (d: ConnectionDraft) => ({ ...d, enabledTools: d.enabledTools.filter((n) => names.has(n)) });
  return { draft: keep(current.draft), base: keep(current.base) };
}

/**
 * 行上进行中的动作（F7）：按动作记，同一种动作可以有两个（比如行上和抽屉里各点了一次连接测试），
 * 每个请求结束时只去掉自己那一项，不会把另一个还在进行的清掉。
 */
export type ConnBusy = "discover" | "authorize";
export type BusyMap = Record<string, ConnBusy[]>;
export function startBusy(m: BusyMap, id: string, b: ConnBusy): BusyMap {
  return { ...m, [id]: [...(m[id] ?? []), b] };
}
export function endBusy(m: BusyMap, id: string, b: ConnBusy): BusyMap {
  const list = m[id] ?? [];
  const i = list.indexOf(b);
  if (i < 0) return m;
  const next = [...list.slice(0, i), ...list.slice(i + 1)];
  if (next.length) return { ...m, [id]: next };
  const { [id]: _done, ...rest } = m;
  return rest;
}

/** 历史版本与当前配置相比，哪些字段不一样（只列字段名，spec §10.3「历史」页）。系统集成的抽屉也用这个「历史」页。 */
export type HistoryKind = ConnKind | "integration";
const FIELD_LABELS: Record<HistoryKind, [string, string][]> = {
  integration: [
    ["name", t("名称")],
    ["description", t("说明")],
    ["slug", t("标识")],
    ["status", t("状态")],
    ["docsUrl", t("文档链接")],
    ["baseUrl", t("基础地址")],
    ["auth", t("认证方式")],
    ["credentialScope", t("凭据范围")],
    ["headers", t("固定请求头")],
    ["actions", t("动作")],
  ],
  tool: [
    ["name", t("名称")],
    ["description", t("描述")],
    ["type", t("工具类型")],
    ["builtin", t("内置工具")],
    ["url", "URL"],
    ["method", t("请求方法")],
    ["schema", t("参数定义")],
    ["headers", t("额外请求头")],
    ["approval", t("调用前确认")],
    ["enabled", t("启用")],
  ],
  mcp: [
    ["name", t("名称")],
    ["description", t("描述")],
    ["url", t("服务地址")],
    ["auth", t("认证方式")],
    ["headers", t("额外请求头")],
    ["approval", t("调用前确认")],
    ["enabledTools", t("已选工具")],
    ["tools", t("发现的工具")],
    ["status", t("连接状态")],
  ],
};
const canonical = (key: string, v: unknown) =>
  JSON.stringify(key === "enabledTools" && Array.isArray(v) ? [...v].sort() : v === undefined ? null : v);

export function changedFieldLabels(kind: HistoryKind, before: { name: string; data: any }, after: { name: string; data: any }): string[] {
  return FIELD_LABELS[kind]
    .filter(([key]) =>
      key === "name" ? before.name !== after.name : canonical(key, before.data?.[key]) !== canonical(key, after.data?.[key]),
    )
    .map(([, label]) => label);
}
