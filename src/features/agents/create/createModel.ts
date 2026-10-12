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
  RUN_TIERS,
  type DraftEvalCase,
  type DraftTemplate,
  type RunTier,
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
  /** 模型（Kumi 模型连接里选的那一个；空 = 连接的默认模型） */
  model?: string;
  /** 按意图初始化（2026-10-10）：提示词模板（0–2 个，可改可删） */
  templates: DraftTemplate[];
  /** 推理深度：null = 不设（模型不支持推理，或手动填写）；level 与起草理由 */
  reasoning: { level: AgentConfig["reasoningLevel"]; reason: string } | null;
  /** 运行限制档位与理由 */
  runLimit: { tier: RunTier; reason: string };
  /** 评估用例：创建后写进这个 Agent 的默认评估集 */
  evalCases: DraftEvalCase[];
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
    templates: d.templates ?? [],
    reasoning: d.reasoning ?? null,
    runLimit: d.runLimit ?? { tier: "long", reason: "" },
    evalCases: d.evalCases ?? [],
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
    templates: [],
    reasoning: null,
    runLimit: { tier: "long", reason: "" },
    evalCases: [],
  };
}

export const hasCapability = (c: CardState, ref: CapabilityRef) => c.capabilities.some((x) => capabilityKey(x) === capabilityKey(ref));

/** 「可以再加」里还没加上的 */
export const optionalLeft = (c: CardState): CapabilityRef[] => c.optional.filter((ref) => !hasCapability(c, ref));

/** 加 / 去一个能力；资源能力有上限（与 agentSchema 一致），满了不加，返回原卡片 */
export function toggleCapability(c: CardState, ref: CapabilityRef): CardState {
  if (hasCapability(c, ref)) {
    const capabilities = c.capabilities.filter((x) => capabilityKey(x) !== capabilityKey(ref));
    // 去掉记忆时，允许保存记忆跟着关（shared/agent-memory.ts，与编辑页同一条规则）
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
    model: c.model ?? "",
    skillIds: ids("skill"),
    toolIds: ids("tool"),
    mcpIds: ids("mcp"),
    integrationIds: ids("integration"),
    // 本体：起草只绑本体，动作默认不选（编辑页「能力 → 本体」里勾）
    ontology: { ids: ids("ontology"), actions: [] },
    subAgentIds: ids("agent"),
    ...(Object.fromEntries(BUILTIN_CAPABILITIES.map((b) => [b, on(b)])) as Pick<AgentConfig, BuiltinCapability>),
    // 权限：Solo 永远关、免确认的工具永远空（创建后在编辑页「高级 · 权限」里改）；保存记忆要有记忆
    soloMode: false,
    autoApprove: [],
    memoryWrite: clampMemory(memoryOf(c)).memoryWrite,
    sandboxTools: c.permissions.sandboxTools,
    sandboxConfirm: c.permissions.sandboxTools && c.permissions.sandboxConfirm,
    skillCreator: c.permissions.skillCreator,
    appCreator: c.permissions.appCreator && c.permissions.sandboxTools,
    integrationCreator: c.permissions.integrationCreator,
    // 按意图初始化的几项：模板、推理（模型连接支持时）、运行限制档位
    promptTemplates: c.templates,
    ...(c.reasoning && reasoningSupported(c.providerId, resources) ? { reasoningLevel: c.reasoning.level } : {}),
    maxTurns: String(RUN_TIERS[c.runLimit.tier].maxTurns),
    timeoutSeconds: String(RUN_TIERS[c.runLimit.tier].timeoutSeconds),
  };
  return toSavePayload(draft, resources);
}

/** 这个模型连接支持推理吗（卡片上的「推理」行、创建时带不带推理深度都按它） */
export const reasoningSupported = (providerId: string, resources: Resource[]): boolean =>
  providerId !== "demo" && !!(resources.find((r) => r.kind === "provider" && r.id === providerId)?.data as { supportsReasoning?: boolean } | undefined)?.supportsReasoning;

export type CardErrors = Partial<Record<"name" | "prompt" | "description" | "starters" | "templates" | "evalCases", string>>;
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
  // 提示词模板：与编辑页同一套校验（名字规则、正文不能为空、不重名）
  const tpl = Object.entries(validateAgent({ ...newAgentDraft({ resources }), prompt: " ", promptTemplates: c.templates }, { resources })).find(([k]) => k.startsWith("promptTemplates"));
  if (tpl) e.templates = tpl[1];
  if (c.evalCases.some((x) => !x.input.trim())) e.evalCases = t("测试用例的输入不能为空");
  return e;
}

/** 卡片改过没有（「换一版」前要不要确认） */
export function cardEdited(c: CardState, original: CardState | null): boolean {
  if (!original) return false;
  const pick = (x: CardState) => JSON.stringify([x.name, x.description, x.prompt, x.color, x.avatar ?? null, x.starters, x.capabilities.map(capabilityKey).sort(), x.providerId, x.permissions, x.templates, x.reasoning, x.runLimit, x.evalCases]);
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
/** 卡片上的记忆（能力芯片）与允许保存记忆（权限开关），换成共享规则用的两个字段 */
const memoryOf = (c: CardState): MemoryFlags => ({ memoryEnabled: hasCapability(c, MEMORY_REF), memoryWrite: c.permissions.memoryWrite });
/** 把共享规则算出的两个字段写回卡片：记忆芯片加上 / 去掉，权限开关跟着改 */
function withMemory(c: CardState, m: MemoryFlags): CardState {
  const has = hasCapability(c, MEMORY_REF);
  const capabilities = m.memoryEnabled === has ? c.capabilities : m.memoryEnabled ? [...c.capabilities, MEMORY_REF] : c.capabilities.filter((x) => capabilityKey(x) !== capabilityKey(MEMORY_REF));
  return { ...c, capabilities, permissions: { ...c.permissions, memoryWrite: m.memoryWrite } };
}

/**
 * 改一个权限开关（关掉沙箱时「沙箱里的操作也要确认」与「能做应用」跟着关、打开能做应用时一并打开沙箱——shared/agent-sandbox.ts；
 * 打开允许保存记忆时一并打开记忆——shared/agent-memory.ts；都与编辑页同一条规则）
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
