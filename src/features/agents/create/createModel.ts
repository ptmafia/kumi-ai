/**
 * 新建页摘要卡的状态（docs/superpowers/specs/2026-10-09-agent-create-design.md §2.2），全部是纯函数（tests/agent-create.test.ts）。
 * 卡片上能改的只有这几项；其余设置用 newAgentDraft 的默认值，创建后在编辑页「高级」里改。
 * 不能 import @/api（node 测试要加载）。
 */
import type { AgentConfig, Resource } from "../../../../shared/types";
import type { AgentAvatar } from "../../../../shared/agent-avatar.ts";
import { clampMemory, setMemoryEnabled, setMemoryWrite, type MemoryFlags } from "../../../../shared/agent-memory.ts";
import { setAppCreator, setSandboxTools } from "../../../../shared/agent-sandbox.ts";
import {
  BUILTIN_CAPABILITIES,
  CAPABILITY_FIELD,
  DEFAULT_BUILTINS,
  SAFE_PERMISSIONS,
  allowedCapabilities,
  type DraftPermissionSwitch,
  type DraftPermissions,
  capabilityKey,
  type AgentDraftResult,
  type BuiltinCapability,
  type CapabilityOption,
  type CapabilityRef,
  type DraftSuggestion,
  type ResourceCapabilityKind,
} from "../../../../shared/agent-draft.ts";
import { t } from "@/lib/i18n";
import { FIELD_LABEL, LIMITS, newAgentDraft, toSavePayload, validateAgent, type AgentDraft } from "../model";

export type CardState = {
  /** 起草的还是手动填的（卡片角标） */
  source: "draft" | "manual";
  name: string;
  description: string;
  prompt: string;
  color: string;
  avatar?: AgentAvatar;
  starters: string[];
  capabilities: CapabilityRef[];
  /** 「可以再加」：起草推荐了、但会写入外部系统或交出工作、描述里没提到的能力（显示、默认不选；已加进 capabilities 的不再显示） */
  optional: CapabilityRef[];
  /** 权限（编辑页「高级 · 权限」那一组）：起草推荐的，或安全默认值；卡片上原地改 */
  permissions: DraftPermissions;
  /** 每个推荐能力的理由（悬停提示） */
  reasons: Record<string, string>;
  suggestions: DraftSuggestion[];
  providerId: string;
};

/** 起草结果 → 卡片 */
export function cardFromDraft(r: AgentDraftResult, providerId: string): CardState {
  const d = r.draft;
  return {
    source: "draft",
    name: d.name,
    description: d.description,
    prompt: d.prompt,
    color: d.color,
    ...(d.avatar ? { avatar: d.avatar } : {}),
    starters: d.starters.slice(0, LIMITS.starters),
    capabilities: d.capabilities,
    optional: d.optional ?? [],
    permissions: { ...SAFE_PERMISSIONS, ...(d.permissions ?? {}), soloMode: false, autoApprove: [] },
    reasons: d.reasons,
    suggestions: r.suggestions,
    providerId,
  };
}

/** 手动填写：空卡，指令先放描述框里已写的文字；默认开着的内置能力照默认 */
export function manualCard(description: string, providerId: string): CardState {
  return {
    source: "manual",
    name: "",
    description: "",
    prompt: description.trim(),
    color: "blue",
    starters: [],
    capabilities: DEFAULT_BUILTINS.map((id) => ({ kind: "builtin" as const, id })),
    optional: [],
    permissions: SAFE_PERMISSIONS,
    reasons: {},
    suggestions: [],
    providerId,
  };
}

export const hasCapability = (c: CardState, ref: CapabilityRef) => c.capabilities.some((x) => capabilityKey(x) === capabilityKey(ref));

/** 「可以再加」里还没加上的 */
export const optionalLeft = (c: CardState): CapabilityRef[] => c.optional.filter((ref) => !hasCapability(c, ref));

/** 加 / 去一个能力；资源能力有上限（与 agentSchema 一致），满了不加，返回原卡片 */
export function toggleCapability(c: CardState, ref: CapabilityRef): CardState {
  if (hasCapability(c, ref)) {
    const capabilities = c.capabilities.filter((x) => capabilityKey(x) !== capabilityKey(ref));
    // 去掉长期记忆时，允许保存记忆跟着关（shared/agent-memory.ts，与编辑页同一条规则）
    return ref.kind === "builtin" && ref.id === "memoryEnabled" ? withMemory({ ...c, capabilities }, setMemoryEnabled(memoryOf(c), false)) : { ...c, capabilities };
  }
  if (ref.kind !== "builtin" && c.capabilities.filter((x) => x.kind === ref.kind).length >= CAPABILITY_FIELD[ref.kind as ResourceCapabilityKind].max) return c;
  return { ...c, capabilities: [...c.capabilities, ref] };
}

/** 卡片 → 新建请求体：默认配置上覆盖卡片里的字段；看不到 / 已删除的引用去掉 */
export function cardToPayload(c: CardState, resources: Resource[]): { name: string; data: AgentConfig } {
  const base = newAgentDraft({ resources });
  const ids = (kind: ResourceCapabilityKind) => c.capabilities.filter((x) => x.kind === kind).map((x) => x.id);
  const on = (b: BuiltinCapability) => c.capabilities.some((x) => x.kind === "builtin" && x.id === b);
  const draft: AgentDraft = {
    ...base,
    name: c.name,
    description: c.description.trim(),
    prompt: c.prompt,
    color: c.color,
    ...(c.avatar ? { avatar: c.avatar } : {}),
    starters: c.starters.map((s) => s.trim()).filter(Boolean),
    providerId: c.providerId,
    skillIds: ids("skill"),
    toolIds: ids("tool"),
    mcpIds: ids("mcp"),
    integrationIds: ids("integration"),
    subAgentIds: ids("agent"),
    ...(Object.fromEntries(BUILTIN_CAPABILITIES.map((b) => [b, on(b)])) as Pick<AgentConfig, BuiltinCapability>),
    // 权限：Solo 永远关、免确认的工具永远空（创建后在编辑页「高级 · 权限」里改）；保存记忆要有长期记忆
    soloMode: false,
    autoApprove: [],
    memoryWrite: clampMemory(memoryOf(c)).memoryWrite,
    sandboxTools: c.permissions.sandboxTools,
    sandboxConfirm: c.permissions.sandboxTools && c.permissions.sandboxConfirm,
    skillCreator: c.permissions.skillCreator,
    appCreator: c.permissions.appCreator && c.permissions.sandboxTools,
    integrationCreator: c.permissions.integrationCreator,
  };
  return toSavePayload(draft, resources);
}

export type CardErrors = Partial<Record<"name" | "prompt" | "description" | "starters", string>>;
/** 「创建并试用」前的检查：指令为空时提示「写一句话或选一个示例」（用户决定 3）；其余与编辑器 validateAgent 相同 */
export function validateCard(c: CardState, resources: Resource[]): CardErrors {
  const e: CardErrors = {};
  if (!c.prompt.trim()) e.prompt = t("写一句话或选一个示例");
  const full = validateAgent({ ...newAgentDraft({ resources }), name: c.name, prompt: c.prompt || " ", description: c.description, starters: c.starters, providerId: c.providerId }, { resources });
  if (full.name) e.name = full.name;
  if (full.prompt && !e.prompt) e.prompt = full.prompt;
  if (full.description) e.description = full.description;
  const starter = Object.entries(full).find(([k]) => k.startsWith("starters"));
  if (starter) e.starters = starter[1];
  return e;
}

/** 卡片改过没有（「换一版」前要不要确认） */
export function cardEdited(c: CardState, original: CardState | null): boolean {
  if (!original) return false;
  const pick = (x: CardState) => JSON.stringify([x.name, x.description, x.prompt, x.color, x.avatar ?? null, x.starters, x.capabilities.map(capabilityKey).sort(), x.providerId, x.permissions]);
  return pick(c) !== pick(original);
}

/** 卡片上的能力能加哪些：与起草的目录同一套规则（shared/agent-draft.ts） */
export function cardOptions(resources: Resource[], builderIds: string[]): CapabilityOption[] {
  return allowedCapabilities(resources, { builderIds });
}

/** 一个能力的显示名（内置能力翻译；资源已不在时返回 null，不显示） */
export function capabilityName(ref: CapabilityRef, options: CapabilityOption[]): string | null {
  const o = options.find((x) => capabilityKey(x) === capabilityKey(ref));
  if (!o) return null;
  return o.kind === "builtin" ? t(o.name) : o.name;
}

const MEMORY_REF = { kind: "builtin" as const, id: "memoryEnabled" };
/** 卡片上的长期记忆（能力芯片）与允许保存记忆（权限开关），换成共享规则用的两个字段 */
const memoryOf = (c: CardState): MemoryFlags => ({ memoryEnabled: hasCapability(c, MEMORY_REF), memoryWrite: c.permissions.memoryWrite });
/** 把共享规则算出的两个字段写回卡片：长期记忆芯片加上 / 去掉，权限开关跟着改 */
function withMemory(c: CardState, m: MemoryFlags): CardState {
  const has = hasCapability(c, MEMORY_REF);
  const capabilities = m.memoryEnabled === has ? c.capabilities : m.memoryEnabled ? [...c.capabilities, MEMORY_REF] : c.capabilities.filter((x) => capabilityKey(x) !== capabilityKey(MEMORY_REF));
  return { ...c, capabilities, permissions: { ...c.permissions, memoryWrite: m.memoryWrite } };
}

/**
 * 改一个权限开关（关掉沙箱时「沙箱里的操作也要确认」与「能做应用」跟着关、打开能做应用时一并打开沙箱——shared/agent-sandbox.ts；
 * 打开允许保存记忆时一并打开长期记忆——shared/agent-memory.ts；都与编辑页同一条规则）
 */
export function setPermission(c: CardState, key: DraftPermissionSwitch, on: boolean): CardState {
  if (key === "memoryWrite") return withMemory(c, setMemoryWrite(memoryOf(c), on));
  if (key === "appCreator") return { ...c, permissions: setAppCreator(c.permissions, on) };
  const p = key === "sandboxTools" ? setSandboxTools(c.permissions, on) : { ...c.permissions, [key]: on };
  if (key === "sandboxTools" && !on) p.sandboxConfirm = false;
  return { ...c, permissions: p };
}

/**
 * 「权限」行的一句摘要：需要确认的操作都先问你 · 可保存记忆 · 能运行代码 · 能做应用（与编辑页「高级 · 权限」的开关一一对应）。
 * 第一项以前写「写入前需确认」——能运行代码时执行环境里的写入默认不问，说的不是真的（设置清晰度走查 A-05）；新建时全自动运行永远关、
 * 没有免确认的工具，所以「需要确认的操作都先问你」总是成立。
 */
export function permissionSummary(c: CardState): string {
  const p = c.permissions;
  const memoryOn = clampMemory(memoryOf(c)).memoryWrite;
  return [
    t("需要确认的操作都先问你"),
    memoryOn ? FIELD_LABEL.memoryWrite : null,
    p.sandboxTools ? (p.sandboxConfirm ? t("代码执行（执行前确认）") : FIELD_LABEL.sandboxTools) : null,
    p.skillCreator ? FIELD_LABEL.skillCreator : null,
    p.appCreator && p.sandboxTools ? FIELD_LABEL.appCreator : null,
    p.integrationCreator ? FIELD_LABEL.integrationCreator : null,
  ]
    .filter(Boolean)
    .join(" · ");
}
