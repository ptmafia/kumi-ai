import type { Resource } from "../../../../shared/types";
import { remoteSaveReason } from "@/components/remoteChangeState";
import { t } from "@/lib/i18n";

/** 记忆页（spec §10.6、基线 §4）的纯函数：筛选、标签、表单。 */
export type MemoryScopeFilter = "all" | "workspace" | `agent:${string}`;

export function memoryFilterOptions(memories: Resource[], agents: Resource[]): { value: MemoryScopeFilter; label: string; count: number }[] {
  const byAgent = agents
    .map((a) => ({ value: `agent:${a.id}` as const, label: a.name, count: memories.filter((m) => m.data?.scope === "agent" && m.data?.agentId === a.id).length }))
    .filter((o) => o.count > 0);
  return [
    { value: "all", label: t("全部"), count: memories.length },
    { value: "workspace", label: t("工作空间共享"), count: memories.filter((m) => m.data?.scope !== "agent").length },
    ...byAgent,
  ];
}

/** 有记忆的 Agent 多于 4 个时，不再一个 Agent 一个标签（会变成标签墙）：标签只留「全部 / 工作空间共享」，Agent 放进可搜索的下拉 */
export const MEMORY_AGENT_CHIPS = 4;
export function splitMemoryFilters<O extends { value: MemoryScopeFilter }>(options: O[]): { chips: O[]; agents: O[] | null } {
  const agents = options.filter((o) => o.value.startsWith("agent:"));
  if (agents.length <= MEMORY_AGENT_CHIPS) return { chips: options, agents: null };
  return { chips: options.filter((o) => !o.value.startsWith("agent:")), agents };
}

export function filterMemories(memories: Resource[], filter: MemoryScopeFilter, query: string): Resource[] {
  const q = query.trim().toLowerCase();
  return memories.filter((m) => {
    if (filter === "workspace" && m.data?.scope === "agent") return false;
    if (filter.startsWith("agent:") && !(m.data?.scope === "agent" && m.data?.agentId === filter.slice(6))) return false;
    return !q || `${m.name} ${m.data?.content ?? ""}`.toLowerCase().includes(q);
  });
}

export function memoryScopeLabel(m: Resource, resources: Resource[]): string {
  if (m.data?.scope !== "agent") return t("工作空间共享");
  return resources.find((a) => a.kind === "agent" && a.id === m.data?.agentId)?.name ?? t("Agent 专属");
}
export const memorySourceLabel = (m: Resource) => (m.data?.source === "agent" ? t("Agent 保存") : t("手动添加"));

export type MemoryDraft = { name: string; content: string; scope: "workspace" | "agent"; agentId: string };
export type MemoryErrors = Partial<Record<keyof MemoryDraft, string>>;

export function memoryDraftFrom(r: Resource | null, agents: Resource[]): MemoryDraft {
  return {
    name: r?.name ?? "",
    content: r?.data?.content ?? "",
    scope: r?.data?.scope === "agent" ? "agent" : "workspace",
    agentId: r?.data?.agentId || agents[0]?.id || "",
  };
}

export function validateMemory(d: MemoryDraft, agents: Resource[]): MemoryErrors {
  const e: MemoryErrors = {};
  if (!d.name.trim()) e.name = t("请输入标题");
  else if (d.name.trim().length > 80) e.name = t("标题最多 80 个字");
  if (!d.content.trim()) e.content = t("请输入内容");
  else if (d.content.length > 10000) e.content = t("内容最多 10000 个字");
  if (d.scope === "agent" && !agents.some((a) => a.id === d.agentId)) e.agentId = agents.length ? t("请选择一个 Agent") : t("还没有 Agent，只能保存为「工作空间共享」");
  return e;
}

/**
 * 保存请求体。编辑时保留原来的 enabled 和 source：旧表单把 source 一律写成 manual（基线 §4 ⚠），
 * Agent 保存的记忆被人改一次就变成"手动添加"，这里不再这样做（裁定 M3-12）。
 */
export function toMemoryPayload(d: MemoryDraft, original: Resource | null) {
  return {
    kind: "memory" as const,
    name: d.name.trim(),
    data: {
      content: d.content,
      scope: d.scope,
      agentId: d.scope === "agent" ? d.agentId : "",
      enabled: original?.data?.enabled ?? true,
      source: original?.data?.source ?? "manual",
    },
  };
}

/**
 * 列表里的启停开关（立即生效）的请求体（终审 M1）：调用方先 GET 这条记忆的最新一份，这里只改 enabled。
 * 不能拿列表快照整份 PUT 回去——别处（另一个标签页、Agent 运行时的 update_memory）改过的正文会被快照里的旧正文覆盖。
 */
export const memoryTogglePayload = (latest: Resource, enabled: boolean) => ({ kind: "memory" as const, name: latest.name, data: { ...latest.data, enabled } });

/**
 * 能不能提交（参照 form.ts 的 canSubmitConnection，按 Enter 会隐式提交表单，Task 2 的教训）：
 * 抽屉没有打开（含 F3 的退场动画期间）、这条记忆在别处被删掉（预检 M9）、正在保存、或者已有记忆但没有改动时，
 * 按 Enter 或点「保存」都不该发起请求。修复第 1 轮 F3：记忆抽屉现在也会在关闭后保留 180ms 播退场动画
 * （对齐 ConnectionDrawer 的 F5），这段时间 open 是 false，得挡住这一次重复提交。
 */
export function canSubmitMemory(state: { open: boolean; deletedElsewhere: boolean; saving: boolean; hasMemory: boolean; dirty: boolean }): boolean {
  return state.open && !state.deletedElsewhere && !state.saving && (!state.hasMemory || state.dirty);
}

/**
 * 修复第 1 轮 F2：memoryFilterOptions 每次渲染都会返回一个新数组（哪怕内容没变），MemoryTab 里那个
 * "选中的范围已经没有记忆了，回到全部" 的 useEffect 如果直接把 options 放进依赖数组，会被这个引用变化
 * 误判成"变了"，导致每次渲染都重新跑一遍。这里把它降成一个按内容算出来的字符串，只有候选范围真的变化
 * （新增/减少一个筛选项）时才会变，effect 的依赖数组改用这个值。
 */
export function memoryScopeOptionsKey(options: { value: MemoryScopeFilter }[]): string {
  return options.map((o) => o.value).join(",");
}

/**
 * 预检 M9：抽屉打开时记下的这份记忆（original，只取一次）之后在别处被删掉了——父组件按最新的
 * data.resources 重新计算出的 memory 会变成 null。不能让标题、保存按钮跟着悄悄退回"添加记忆"，
 * 要认得出这是一条正在编辑、但已经不存在的记忆（参考 AgentEditorPage 的 removed 处理，同一个预检
 * 在 Agent 编辑器里已经修过一次）。抽成纯函数是因为 MemoryDrawer 套了 Drawer → Sheet →
 * Radix Portal，renderToStaticMarkup 测不出真实 DOM（ConfirmDialog.tsx 顶部注释同样的问题），
 * 这三个判断只能靠单测覆盖这一层。
 * 终审修复轮：original 改由 useRemoteChange 的 known 提供（最近一次见到的这一份，别处改过后没有改动时会换成新的，标题跟着变）；
 * 禁用原因与工具 / MCP、模型连接抽屉共用 remoteSaveReason。
 */
export function memoryDrawerState(original: Resource | null, memory: Resource | null, dirty: boolean): { deletedElsewhere: boolean; title: string; saveDisabledReason: string | null } {
  const deletedElsewhere = !!original && !memory;
  return {
    deletedElsewhere,
    title: original ? original.name : t("添加记忆"),
    saveDisabledReason: remoteSaveReason(t("noun::记忆"), { change: deletedElsewhere ? "deleted" : null, hasResource: !!memory, dirty }),
  };
}
