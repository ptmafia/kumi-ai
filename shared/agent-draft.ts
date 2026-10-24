// Agent 能用的能力：「允许用的能力」规则（Kumi 的 Agent 搭建 list_agent_options 按它列可选项，server/engine/agent-build-tools.ts），
// 以及评估集里旧起草用例的标签。
import { msg } from "./i18n/index.ts";
import { isBuiltinSkillRecord } from "./builtin-skills.ts";

export type CapabilityKind = "skill" | "tool" | "mcp" | "integration" | "ontology" | "agent" | "builtin";
/** 内置能力 = Agent 上的开关：交互卡片（带五个内置技能）、保存到资产库、记忆 */
export const BUILTIN_CAPABILITIES = ["interactiveUi", "artifactEnabled", "memoryEnabled"] as const;
export type BuiltinCapability = (typeof BUILTIN_CAPABILITIES)[number];

export type CapabilityRef = { kind: CapabilityKind; id: string };
/**
 * writes：会写入外部系统或交出工作——有写操作的系统集成、要确认的工具、其他 Agent。
 * terms：本体里的类型、指标标题（只有本体有）。
 */
export type CapabilityOption = CapabilityRef & { name: string; description: string; updatedAt: number; writes?: boolean; terms?: string[] };

/** 内置能力的名字与说明（源文案，显示时翻译） */
export const BUILTIN_LABEL: Record<BuiltinCapability, { name: string; description: string }> = {
  interactiveUi: { name: msg("capability::交互卡片"), description: msg("用卡片展示数据和选项，用表单向你提问。") },
  artifactEnabled: { name: msg("capability::保存到资产库"), description: msg("把做好的报表、看板存进资产库。") },
  memoryEnabled: { name: msg("capability::记忆"), description: msg("记得工作空间和这个 Agent 的背景信息。") },
};

type ResourceLike = { id: string; kind: string; name: string; updatedAt?: number; data?: any };

/**
 * 当前用户在这个工作空间里能加给 Agent 的能力。resources 是调用者看得到的（服务端 resources(ctx) 已按权限过滤）。
 * - 技能：内置技能不列（它们由开关提供）；
 * - 本体：只列已发布过的（没发布的运行时没有工具）；只读，不算「会写」；
 * - 工具：停用的不列；MCP：连接出错的不列；系统集成：只列已发布的（草稿运行时没有工具）；
 * - 其他 Agent：只列已发布、不是原搭建 Agent、不是自己的；
 * - 内置能力：三个开关（交互卡片、保存到资产库、记忆）。
 */
export function allowedCapabilities(resources: ResourceLike[], o: { builderIds?: string[]; selfId?: string } = {}): CapabilityOption[] {
  const builders = new Set(o.builderIds ?? []);
  const out: CapabilityOption[] = [];
  const add = (kind: CapabilityKind, r: ResourceLike, description: unknown, writes = false) =>
    out.push({ kind, id: r.id, name: r.name, description: typeof description === "string" ? description : "", updatedAt: Number(r.updatedAt) || 0, ...(writes ? { writes: true } : {}) });
  for (const r of resources) {
    const d = r.data ?? {};
    if (r.kind === "skill" && !isBuiltinSkillRecord(r)) add("skill", r, d.description ?? d?.frontmatter?.description);
    else if (r.kind === "tool" && d.enabled !== false) add("tool", r, d.description, d.approval === true);
    else if (r.kind === "mcp" && d.status !== "error") add("mcp", r, d.description);
    else if (r.kind === "integration" && d.status === "ready") add("integration", r, d.description, Array.isArray(d.actions) && d.actions.some((a: { effect?: string }) => a?.effect === "write"));
    else if (r.kind === "ontology" && Number(d.v) > 0) add("ontology", r, d.description)
    else if (r.kind === "agent" && d.status === "ready" && !builders.has(r.id) && r.id !== o.selfId) add("agent", r, d.description, true);
  }
  for (const b of BUILTIN_CAPABILITIES)
    out.push({ kind: "builtin", id: b, name: BUILTIN_LABEL[b].name, description: BUILTIN_LABEL[b].description, updatedAt: 0 });
  return out;
}

/** 起草生成的评估用例在评估集里的标签（评估集页据此标「起草生成，可修改」） */
export const DRAFT_CASE_TAG = "draft";
