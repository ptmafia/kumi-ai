// 新建 Agent 的起草（docs/superpowers/specs/2026-10-09-agent-create-design.md §3）：前后端共用的类型与「允许用的能力」规则。
// 起草服务（server/engine/agent-draft.ts）按它给模型列能力目录；新建页摘要卡的「+ 添加」按它从 bootstrap 里算可选项——
// 两边是同一个集合，模型推荐不出卡片上加不了的东西。
import { cjkLanguage, hasSimplifiedOnly } from "./cjk-language.ts";
import { msg, type Locale } from "./i18n/index.ts";
import { isBuiltinSkillRecord } from "./builtin-skills.ts";

export type CapabilityKind = "skill" | "tool" | "mcp" | "integration" | "ontology" | "agent" | "builtin";
/**
 * 内置能力 = Agent 上的开关，摘要卡的「能力」行里的芯片：交互卡片（带五个内置技能）、保存到资产库、记忆。
 * 能创建技能 / 能做应用 / 能接入新系统在编辑页的「高级 · 权限」里，摘要卡上归「权限」行（DraftPermissions），不当能力芯片。
 */
export const BUILTIN_CAPABILITIES = ["interactiveUi", "artifactEnabled", "memoryEnabled"] as const;
export type BuiltinCapability = (typeof BUILTIN_CAPABILITIES)[number];
/** 新建时默认开着的内置能力（与 agentSchema 的默认值一致） */
export const DEFAULT_BUILTINS: readonly BuiltinCapability[] = ["interactiveUi", "artifactEnabled", "memoryEnabled"];
/**
 * 起草时默认开着的内置能力：只有交互卡片（第四轮真实模型走查后裁定）。保存到资产库、记忆要场景明确需要（有交付物、
 * 要记住多轮的背景）时由起草推荐，不再默认开。
 */
export const DRAFT_DEFAULT_BUILTINS: readonly BuiltinCapability[] = ["interactiveUi"];

/**
 * 起草推荐的权限（2026-10-09 用户裁定）：就是编辑页「高级 · 权限」那一组开关，只能比安全默认值更严、不能更松。
 * 模型只能给 memoryWrite / sandboxTools / skillCreator / appCreator / integrationCreator 五个布尔值，服务端按描述再夹一遍：
 * - Solo 模式：起草永远不开（soloMode 固定 false）；免确认的工具：起草永远不加（autoApprove 固定为空）；
 * - 允许保存记忆：场景要跨会话记住偏好或背景时才开（同时开记忆）；
 * - 沙箱工具：描述明确要处理数据、文件或写代码时才开；开了「沙箱里的操作也要确认」照默认关；
 * - 能创建技能 / 能接入新系统：描述明确要求时才开；
 * - 能做应用：描述明确要做应用或页面工具、且工作空间配好执行环境并开通应用发布时才开；开了一并开沙箱（shared/agent-sandbox.ts）。
 */
export type DraftPermissions = {
  soloMode: false;
  memoryWrite: boolean;
  sandboxTools: boolean;
  sandboxConfirm: boolean;
  skillCreator: boolean;
  appCreator: boolean;
  integrationCreator: boolean;
  autoApprove: [];
};
export const SAFE_PERMISSIONS: DraftPermissions = { soloMode: false, memoryWrite: false, sandboxTools: false, sandboxConfirm: false, skillCreator: false, appCreator: false, integrationCreator: false, autoApprove: [] };
/** 摘要卡上可以原地改的权限开关（顺序与编辑页「高级 · 权限」一致；Solo 与免确认的工具创建后在编辑页改） */
export const DRAFT_PERMISSION_SWITCHES = ["memoryWrite", "sandboxTools", "sandboxConfirm", "skillCreator", "appCreator", "integrationCreator"] as const;
export type DraftPermissionSwitch = (typeof DRAFT_PERMISSION_SWITCHES)[number];

export type CapabilityRef = { kind: CapabilityKind; id: string };
/**
 * writes：会写入外部系统或交出工作——有写操作的系统集成、要确认的工具、其他 Agent。
 * 起草时描述里没提到对应的需要，这些只出现在「可以再加」里（默认不选）。
 */
/** terms：本体里的类型、指标标题（起草时判断 Agent 的用途和这套本体相关不相关；只有本体有） */
export type CapabilityOption = CapabilityRef & { name: string; description: string; updatedAt: number; writes?: boolean; terms?: string[] };

/** 每类在 AgentConfig 里的字段与上限（与 agentSchema 一致） */
export const CAPABILITY_FIELD = {
  skill: { key: "skillIds", max: 30 },
  tool: { key: "toolIds", max: 30 },
  mcp: { key: "mcpIds", max: 10 },
  integration: { key: "integrationIds", max: 10 },
  /** 绑定的本体（AgentConfig.ontology.ids；起草只绑本体，动作默认不选，创建后在编辑页勾） */
  ontology: { key: "ontology", max: 5 },
  agent: { key: "subAgentIds", max: 5 },
} as const;
export type ResourceCapabilityKind = keyof typeof CAPABILITY_FIELD;

/** 内置能力的名字与说明（源文案，显示时翻译；给模型看的目录也用它的译文） */
export const BUILTIN_LABEL: Record<BuiltinCapability, { name: string; description: string }> = {
  interactiveUi: { name: msg("capability::交互卡片"), description: msg("用卡片展示数据和选项，用表单向你提问。") },
  artifactEnabled: { name: msg("capability::保存到资产库"), description: msg("把做好的报表、看板存进资产库。") },
  memoryEnabled: { name: msg("capability::记忆"), description: msg("记得工作空间和这个 Agent 的背景信息。") },
};

export const capabilityKey = (c: CapabilityRef): string => `${c.kind}:${c.id}`;

type ResourceLike = { id: string; kind: string; name: string; updatedAt?: number; data?: any };

/**
 * 当前用户在这个工作空间里能加给新 Agent 的能力。resources 是调用者看得到的（服务端 resources(ctx)、前端 bootstrap 都已按权限过滤）。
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

/** 起草的结果（POST /agents/draft） */
export type AgentDraftProposal = {
  name: string;
  description: string;
  prompt: string;
  color: "blue" | "violet" | "teal";
  /** 起草建议的默认头像：一个表情 */
  avatar?: { type: "emoji"; value: string };
  starters: string[];
  /** 推荐的能力（都在 allowedCapabilities 里）+ 默认开着的内置能力；交互卡片按起草的判断 */
  capabilities: CapabilityRef[];
  /**
   * 「可以再加」：模型推荐了、但会写入外部系统或交出工作（CapabilityOption.writes），而描述里没提到对应需要的能力。
   * 卡片上显示、默认不选，点一下加进 capabilities。
   */
  optional: CapabilityRef[];
  /** 推荐的权限（编辑页「高级 · 权限」那一组；服务端已夹过：只比安全默认更严） */
  permissions: DraftPermissions;
  /** 每个推荐能力（含「可以再加」）的一句理由（键 = capabilityKey） */
  reasons: Record<string, string>;
  /**
   * 以下按意图初始化（2026-10-10 用户裁定「Agent 创建时，也通过对意图的理解按需初始化内容」）：每一项都在摘要卡上显示、能改、能去掉。
   * 提示词模板：反复做、格式固定的事（周报、复盘、多版文案）预置 0–2 个，参数在输入框里渲染成表单。名字守模板命名规则。
   */
  templates: DraftTemplate[];
  /** 推理深度：分析 / 策划类 medium，简单问答 off；模型连接不支持推理时为 null（卡片上不显示这一行） */
  reasoning: { level: DraftReasoning; reason: string } | null;
  /** 运行限制档位（默认就是上限，起草按任务挑；挑了更低的档要写理由） */
  runLimit: { tier: RunTier; reason: string };
  /** 评估用例：3–5 条典型输入 + 期望输出要点；创建后写进这个 Agent 的默认评估集（标「起草生成，可修改」） */
  evalCases: DraftEvalCase[];
};
export type DraftTemplate = { name: string; description?: string; content: string; params?: { name: string; description?: string; required?: boolean; options?: string[] }[] };
export const DRAFT_TEMPLATES_MAX = 2;
export const DRAFT_REASONING = ["off", "medium"] as const;
export type DraftReasoning = (typeof DRAFT_REASONING)[number];
/** 评估用例：输入与期望输出要点（写进评估集的 input / expectedOutput） */
export type DraftEvalCase = { input: string; expected: string };
export const DRAFT_EVAL_CASES = { min: 3, max: 5, inputMax: 2000, expectedMax: 2000 } as const;
/** 起草生成的评估用例在评估集里的标签（评估集页据此标「起草生成，可修改」） */
export const DRAFT_CASE_TAG = "draft";

/**
 * 运行限制的三档（2026-10-10）：轻量问答 / 分析 / 长任务。长任务就是新建的默认值（上限 200 轮、6 小时，RUN_LIMITS）。
 * 名字是源文案，显示时翻译。
 */
export const RUN_TIERS = {
  light: { maxTurns: 20, timeoutSeconds: 600, label: msg("run-tier::轻量问答") },
  analysis: { maxTurns: 60, timeoutSeconds: 3600, label: msg("run-tier::分析") },
  long: { maxTurns: 200, timeoutSeconds: 21_600, label: msg("run-tier::长任务") },
} as const;
export type RunTier = keyof typeof RUN_TIERS;
export const RUN_TIER_KEYS = Object.keys(RUN_TIERS) as RunTier[];
/** 一份配置落在哪一档（都不是时 null：用户自己改过） */
export const runTierOf = (c: { maxTurns: number; timeoutSeconds: number }): RunTier | null => RUN_TIER_KEYS.find((k) => RUN_TIERS[k].maxTurns === c.maxTurns && RUN_TIERS[k].timeoutSeconds === c.timeoutSeconds) ?? null;
/** 没接入、只能建议去连接的外部系统 */
export type DraftSuggestion = { name: string; reason: string };
export type AgentDraftResult = {
  draft: AgentDraftProposal;
  suggestions: DraftSuggestion[];
  /** 模型给了、但不在允许范围里被丢掉的能力个数 */
  dropped: number;
  /** 模型要开、但描述里没有对应需要，被服务端关掉的权限（例如 ["sandboxTools"]） */
  clamped: string[];
  lang: Locale;
  provider: { id: string; name: string };
};
export type AgentDraftRequest = { description: string; refine?: string; previous?: { name: string; prompt: string } };

export const DRAFT_DESCRIPTION_MAX = 2000;
export const DRAFT_REFINE_MAX = 200;

/**
 * 起草用什么语言：日文句子是日文（中文里夹的日文商品名不算），有汉字是中文，成句的拉丁字母（≥ 3 个词）是英文；太短、认不出时跟界面语言。
 * 补充要求只在描述认不出时参与判断。
 */
export function draftLanguage(description: string, uiLocale: Locale, refine = ""): Locale {
  const pick = (text: string): Locale | null => {
    const cjk = cjkLanguage(text);
    if (cjk === "ja") return "ja";
    if (cjk === "zh") return uiLocale === "ja" && !hasSimplifiedOnly(text) ? "ja" : "zh";
    if (cjk === "mixed") return uiLocale === "en" ? "zh" : uiLocale;
    const words = text.match(/[A-Za-z]{2,}/g) ?? [];
    return words.length >= 3 ? "en" : null;
  };
  return pick(description) ?? pick(refine) ?? uiLocale;
}

/** 一段文字是不是这种语言写的（起草的校验：不对就重试）。只看汉字、假名与拉丁字母的比例，产品名夹在里面不算错 */
export function matchesLanguage(text: string, lang: Locale): boolean {
  const han = (text.match(/[一-鿿]/g) ?? []).length;
  const kana = (text.match(/[぀-ヿ]/g) ?? []).length;
  const latin = (text.match(/[A-Za-z]/g) ?? []).length;
  if (lang === "ja") return kana > 0 && kana + han >= latin * 0.2;
  if (lang === "zh") return han > 0 && kana <= han * 0.05 && han >= latin * 0.15;
  return latin > 0 && han + kana <= latin * 0.1;
}
