/**
 * Agent 配置的表单模型（spec §9.4、§9.5），全部是纯函数。
 * - AgentDraft：编辑器里的表单状态。数字字段存原始文本：空值是校验错误，不再悄悄变成 0（基线 §3 ⚠）。
 * - normalizeAgent：补齐默认值与老数据兜底（基线 §0）。默认值与服务端 agentSchema（server/store.ts:327）一致，未知键丢弃。
 * - isDirty：两边都是 draftFromConfig（内部先 normalizeAgent）产出的 draft，逐字段按规范形式比较：
 *   名称去首尾空白、空的开场问题不算、数字按数值比较、id 列表按集合比较（裁定 M2-8）。
 * - validateAgent：规则与 agentSchema 一致；只有空白的提示词也算空（裁定 M2-7）。
 * - toSavePayload：保存用的请求体，去掉已被删除的引用（裁定 M2-3）。
 */
import { defaultAgent, RUN_LIMITS, type AgentConfig, type AgentOntologyBinding, type Resource } from "../../../shared/types";
import { locale, t } from "@/lib/i18n";
import { pickDefaultProvider } from "../../../shared/default-model.ts";
import { isAgentIconName } from "../../../shared/agent-avatar.ts";
import { clampMemory } from "../../../shared/agent-memory.ts";
import { clampApp } from "../../../shared/agent-sandbox.ts";
import { templateSlots } from "@/features/conversation/templateParams";

export const NUMBER_FIELDS = {
  maxTurns: { min: RUN_LIMITS.maxTurns.min, max: RUN_LIMITS.maxTurns.max, step: 1, integer: true },
  maxTokens: { min: 256, max: 32000, step: 256, integer: true },
  timeoutSeconds: { min: RUN_LIMITS.timeoutSeconds.min, max: RUN_LIMITS.timeoutSeconds.max, step: 1, integer: true },
  approvalTimeoutSeconds: { min: 30, max: 3600, step: 1, integer: true },
  temperature: { min: 0, max: 2, step: 0.1, integer: false },
} as const;
export type NumberField = keyof typeof NUMBER_FIELDS;
const NUMBER_KEYS = Object.keys(NUMBER_FIELDS) as NumberField[];

export const LIMITS = {
  name: 80,
  description: 600,
  prompt: 40000,
  model: 200,
  starter: 120,
  starters: 4,
  promptTemplates: 20,
  templateName: 40,
  templateContent: 4000,
  skillIds: 30,
  toolIds: 30,
  mcpIds: 10,
  integrationIds: 10,
  subAgentIds: 5,
  /** 绑定的本体（与服务端 agentSchema.ontology 一致） */
  ontologyIds: 5,
  ontologyActions: 30,
} as const;

/** system / origin / scope 不在表单里（单一主助手：system 是 Kumi 标记、origin 是来源；scope 的表单在批 3「范围」页签再加） */
export type AgentDraft = { name: string } & Omit<AgentConfig, NumberField | "system" | "origin" | "scope" | "reasoningAuto"> & Record<NumberField, string>;
export type DraftKey = keyof AgentDraft;
export type IdListKey = "skillIds" | "toolIds" | "mcpIds" | "integrationIds" | "subAgentIds";
const ID_LISTS: readonly { key: IdListKey; kind: "skill" | "tool" | "mcp" | "integration" | "agent" }[] = [
  { key: "skillIds", kind: "skill" },
  { key: "toolIds", kind: "tool" },
  { key: "mcpIds", kind: "mcp" },
  { key: "integrationIds", kind: "integration" },
  { key: "subAgentIds", kind: "agent" },
];

/** 全部表单字段，顺序即页面上的顺序（版本差异、合并冲突都按它列出）。 */
export const DRAFT_KEYS = [
  // 基本
  "name",
  "avatar",
  "color",
  "prompt",
  "description",
  "starters",
  "providerId",
  // 能力
  "skillIds",
  "toolIds",
  "mcpIds",
  "integrationIds",
  "ontology",
  "interactiveUi",
  "artifactEnabled",
  "memoryEnabled",
  "subAgentIds",
  // 高级 → 权限
  "soloMode",
  "memoryWrite",
  "sandboxTools",
  "sandboxConfirm",
  "skillCreator",
  "appCreator",
  "integrationCreator",
  "ontologyCreator",
  "workspaceAssets",
  "tableWrite",
  "autoApprove",
  // 高级 → 运行限制
  "model",
  "reasoningLevel",
  "temperature",
  "maxTurns",
  "timeoutSeconds",
  "maxTokens",
  "approvalTimeoutSeconds",
  // 高级 → 提示词模板
  "promptTemplates",
  "status",
] as const satisfies readonly DraftKey[];

/** 按集合比较与合并的字段：取消再勾选同一项不算改动（裁定 M2-8），合并时两边各自的增删都保留（裁定 M2-2）。 */
export const SET_KEYS: ReadonlySet<DraftKey> = new Set<DraftKey>(["skillIds", "toolIds", "mcpIds", "integrationIds", "subAgentIds", "autoApprove"]);

/**
 * 字段名的唯一来源：表单标签、冲突确认框、版本差异都从这里取。
 * 单位（秒）和"可选"写在说明文字里，不写进字段名。
 */
export const FIELD_LABEL: Record<DraftKey, string> = {
  name: t("名称"),
  description: t("一句话介绍"),
  color: t("底色"),
  avatar: t("头像"),
  starters: t("开场问题"),
  promptTemplates: t("提示词模板"),
  prompt: t("指令"),
  skillIds: t("技能"),
  toolIds: t("工具"),
  mcpIds: "MCP",
  integrationIds: t("系统集成"),
  ontology: t("本体"),
  subAgentIds: t("子 Agent"),
  autoApprove: t("自动执行的操作"),
  memoryEnabled: t("记忆"),
  memoryWrite: t("保存记忆"),
  artifactEnabled: t("保存到资产库"),
  sandboxTools: t("代码执行"),
  sandboxConfirm: t("代码执行前确认"),
  skillCreator: t("技能构建"),
  appCreator: t("应用构建"),
  integrationCreator: t("集成构建"),
  mcpCreator: t("MCP 构建"),
  agentCreator: t("Agent 构建"),
  formEditor: t("表单搭建"),
  landingPageEditor: t("落地页搭建"),
  planEditor: t("企划搭建"),
  ontologyCreator: t("本体构建"),
  workspaceAssets: t("读取工作空间资产"),
  tableWrite: t("数据表写入"),
  soloMode: t("自动运行"),
  interactiveUi: t("交互卡片"),
  providerId: t("模型连接"),
  model: t("模型名称"),
  maxTurns: t("最大轮数"),
  maxTokens: t("最大回复长度"),
  timeoutSeconds: t("运行超时"),
  approvalTimeoutSeconds: t("确认超时"),
  reasoningLevel: t("思考等级"),
  temperature: t("温度"),
  status: t("状态"),
};

/** 标识颜色：表单选项与版本差异都从这里取 */
export const COLOR_OPTIONS = [
  { value: "blue", label: t("蓝色") },
  { value: "violet", label: t("紫色") },
  { value: "teal", label: t("青色") },
] as const;
/** 草稿 / 已发布（数据里仍是 draft / ready）：状态胶囊、页头、列表筛选、版本差异都从这里取 */
export const STATUS_LABEL: Record<AgentConfig["status"], string> = { ready: t("status::已发布"), draft: t("草稿") };

const COLORS: readonly string[] = COLOR_OPTIONS.map((o) => o.value);
function avatarOf(v: unknown): AgentConfig["avatar"] | undefined {
  if (!v || typeof v !== "object") return undefined;
  const a = v as Record<string, unknown>;
  if (a.type === "image" && typeof a.thumb === "string") return { type: "image", thumb: a.thumb, ...(typeof a.data === "string" ? { data: a.data } : {}) } as AgentConfig["avatar"];
  if (a.type === "emoji" && typeof a.value === "string") return { type: "emoji", value: a.value };
  if (a.type === "icon" && isAgentIconName(a.value)) return { type: "icon", value: a.value };
  return undefined;
}
const REASONING: AgentConfig["reasoningLevel"][] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const text = (v: unknown): string => (typeof v === "string" ? v : "");
const num = (v: unknown, fallback: number): number => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
/** 提示词模板：老数据没有这个键；丢掉形状不对的项，字段规范化到字符串。 */
const templates = (v: unknown): AgentConfig["promptTemplates"] =>
  Array.isArray(v)
    ? v
        .filter((t) => t && typeof t === "object")
        .map((t) => ({
          name: text((t as { name?: unknown }).name),
          ...(text((t as { description?: unknown }).description) ? { description: text((t as { description?: unknown }).description) } : {}),
          content: typeof (t as { content?: unknown }).content === "string" ? ((t as { content: string }).content) : "",
          ...(Array.isArray((t as { params?: unknown }).params) ? { params: templateParams((t as { params: unknown[] }).params) } : {}),
        }))
    : [];
/** 模板参数说明：丢掉形状不对的项 */
const templateParams = (v: unknown[]): NonNullable<AgentConfig["promptTemplates"][number]["params"]> =>
  v
    .filter((p) => p && typeof p === "object")
    .map((p) => {
      const o = p as { name?: unknown; description?: unknown; required?: unknown; options?: unknown };
      return {
        name: text(o.name),
        ...(text(o.description) ? { description: text(o.description) } : {}),
        ...(o.required === false ? { required: false } : {}),
        ...(strings(o.options).length ? { options: strings(o.options) } : {}),
      };
    });
/** 规范形式与保存形式：去掉名字或正文为空的行，名字去首尾空白；参数说明只留正文里用得到的位置，全空的不存 */
export const cleanTemplates = (list: AgentConfig["promptTemplates"]): AgentConfig["promptTemplates"] =>
  (list ?? [])
    .map(({ params, ...t }) => {
      const used = templateSlots(t.content).positions;
      const kept = (params ?? []).slice(0, used).map((p) => ({ ...p, name: p.name.trim(), ...(p.description?.trim() ? { description: p.description.trim() } : { description: undefined }) }));
      const meaningful = kept.some((p) => p.name || p.description || p.required === false || p.options?.length);
      return { ...t, name: t.name.trim(), ...(meaningful ? { params: kept.map(({ description, ...p }) => (description ? { ...p, description } : p)) } : {}) };
    })
    .filter((t) => t.name && t.content.trim());

export function normalizeAgent(data?: Partial<AgentConfig> | null): AgentConfig {
  const d = (data ?? {}) as Partial<AgentConfig>;
  return {
    description: text(d.description),
    prompt: text(d.prompt),
    color: COLORS.includes(d.color as string) ? (d.color as string) : "blue",
    // 头像：形状不对的丢掉（服务端保存时还会按 agentSchema 校验）；没有 = 默认（底色 + 首字）
    ...(avatarOf(d.avatar) ? { avatar: avatarOf(d.avatar) } : {}),
    providerId: text(d.providerId) || "demo",
    model: text(d.model),
    skillIds: strings(d.skillIds),
    toolIds: strings(d.toolIds),
    mcpIds: strings(d.mcpIds),
    integrationIds: strings(d.integrationIds),
    // 绑定的本体：老数据没有这个键
    ontology: { ids: strings(d.ontology?.ids), actions: strings(d.ontology?.actions) },
    memoryEnabled: d.memoryEnabled !== false,
    // 保存记忆要有记忆（shared/agent-memory.ts）：老数据里记忆关、保存记忆开的，读进来就是关
    memoryWrite: d.memoryWrite === true && d.memoryEnabled !== false,
    // 基线 §0：这个字段上线前存的 Agent 没有它，视为开启
    artifactEnabled: d.artifactEnabled !== false,
    // Phase 9：默认关，老数据没有这个键
    sandboxTools: d.sandboxTools === true,
    // K-08：默认免确认，老数据没有这个键
    sandboxConfirm: d.sandboxConfirm === true,
    skillCreator: d.skillCreator === true,
    // 能做应用要有沙箱（shared/agent-sandbox.ts）：老数据里沙箱关、能做应用开的，读进来就是关
    appCreator: d.appCreator === true && d.sandboxTools === true,
    integrationCreator: d.integrationCreator === true,
    ontologyCreator: d.ontologyCreator === true,
    // 读取工作空间资产默认开：老数据没有这个键时按开
    workspaceAssets: d.workspaceAssets !== false,
    tableWrite: d.tableWrite === true,
    soloMode: d.soloMode === true,
    // 交互卡片默认开：老数据没有这个键时按开
    interactiveUi: d.interactiveUi !== false,
    maxTurns: num(d.maxTurns, defaultAgent.maxTurns),
    maxTokens: num(d.maxTokens, 4096),
    timeoutSeconds: num(d.timeoutSeconds, defaultAgent.timeoutSeconds),
    approvalTimeoutSeconds: num(d.approvalTimeoutSeconds, 1800),
    autoApprove: strings(d.autoApprove),
    subAgentIds: strings(d.subAgentIds),
    reasoningLevel: REASONING.includes(d.reasoningLevel as AgentConfig["reasoningLevel"])
      ? (d.reasoningLevel as AgentConfig["reasoningLevel"])
      : "off",
    // 不设（null / 老数据没有这个键）= 用模型默认值（走查 11 X1：新一代 Claude 只接受默认温度）
    temperature: typeof d.temperature === "number" && Number.isFinite(d.temperature) ? d.temperature : null,
    starters: strings(d.starters),
    promptTemplates: templates(d.promptTemplates),
    status: d.status === "ready" ? "ready" : "draft",
  };
}

export function draftFromConfig(name: string, data?: Partial<AgentConfig> | null): AgentDraft {
  const c = normalizeAgent(data);
  return {
    ...c,
    // 没有头像也要有这个键（DRAFT_KEYS 逐字段比较）
    avatar: c.avatar,
    name,
    maxTurns: String(c.maxTurns),
    maxTokens: String(c.maxTokens),
    timeoutSeconds: String(c.timeoutSeconds),
    approvalTimeoutSeconds: String(c.approvalTimeoutSeconds),
    temperature: c.temperature === null ? "" : String(c.temperature),
  };
}
export const draftFromResource = (r: Pick<Resource<AgentConfig>, "name" | "data">): AgentDraft => draftFromConfig(r.name, r.data);
/**
 * 新建 Agent 的默认配置（新建页的摘要卡在它上面覆盖起草或手动填的字段）：指令为空（空着不能创建，spec 2026-10-09-agent-create §0.3）；
 * 模型用工作空间默认模型（走查 K-03），没有可用的连接才是演示。
 */
export const newAgentDraft = (o: { resources?: Resource[]; defaultProviderId?: string | null } = {}): AgentDraft => {
  const provider = pickDefaultProvider((o.resources ?? []).filter((r) => r.kind === "provider"), o.defaultProviderId);
  return draftFromConfig("", { ...defaultAgent, prompt: "", providerId: provider?.id ?? "demo" });
};

const DECIMAL = /^(?:\d+(?:\.\d*)?|\.\d+)$/;
/** 与服务端 agentSchema.promptTemplates[].name 同一条正则。 */
export const TEMPLATE_NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/;

/**
 * 按字段规则解析数字框的文本；格式不对、整数字段不是整数、超出范围都返回 null。
 * 整数字段接受"12.0"这种整数值的小数写法（Chrome 的数字框允许这样输入），与 isDirty 的数值比较一致；保存时写成 12。
 */
/** 可以留空的数字字段：留空 = 不设，用模型默认值 */
export const OPTIONAL_NUMBER_FIELDS: ReadonlySet<NumberField> = new Set<NumberField>(["temperature"]);
function parseNumberField(field: NumberField, raw: string): number | null {
  const spec = NUMBER_FIELDS[field];
  const t = raw.trim();
  if (!DECIMAL.test(t)) return null;
  const n = Number(t);
  if (spec.integer && !Number.isInteger(n)) return null;
  return n >= spec.min && n <= spec.max ? n : null;
}
function numberError(field: NumberField): string {
  const s = NUMBER_FIELDS[field];
  // 运行时间上限、等你处理的时长上限按分钟填（数据里是秒，src/features/agents/runtime.ts 的 MINUTE_FIELDS）
  if (field === "timeoutSeconds" || field === "approvalTimeoutSeconds") return t("请填写 {min}–{max} 之间的分钟数", { min: Math.round((s.min / 60) * 100) / 100, max: s.max / 60 });
  return s.integer ? t("请填写 {min}–{max} 之间的整数", { min: s.min, max: s.max }) : t("请填写 {min}–{max} 之间的数值", { min: s.min, max: s.max });
}

const isNumberKey = (k: DraftKey): k is NumberField => k in NUMBER_FIELDS;

/** 字段值的规范形式：比较是否改动、合并、版本差异都用它。 */
function canonicalValue(key: DraftKey, value: unknown): unknown {
  if (key === "name") return (value as string).trim();
  if (key === "starters") return (value as string[]).map((s) => s.trim()).filter(Boolean);
  if (key === "promptTemplates") return cleanTemplates(value as AgentConfig["promptTemplates"]);
  if (SET_KEYS.has(key)) return [...(value as string[])].sort();
  // 本体绑定：两个列表都按集合比较
  if (key === "ontology") {
    const o = (value ?? { ids: [], actions: [] }) as AgentOntologyBinding;
    return { ids: [...o.ids].sort(), actions: [...o.actions].sort() };
  }
  if (isNumberKey(key)) {
    const t = (value as string).trim();
    return DECIMAL.test(t) ? Number(t) : `raw:${t}`;
  }
  return value;
}
export const sameValue = (key: DraftKey, a: unknown, b: unknown): boolean =>
  JSON.stringify(canonicalValue(key, a)) === JSON.stringify(canonicalValue(key, b));
const changedKeys = (a: AgentDraft, b: AgentDraft): DraftKey[] => DRAFT_KEYS.filter((k) => !sameValue(k, a[k], b[k]));
export const isDirty = (original: AgentDraft, draft: AgentDraft): boolean => changedKeys(original, draft).length > 0;

export type AgentErrors = Partial<Record<string, string>>;

/** 列表的分隔符：中文、日文用「、」，英文用逗号。 */
export const joinList = (items: string[]): string => items.join(locale() === "en" ? ", " : "、");

/**
 * id 列表的整句文案（上限、已删除、失效引用、数量）。每种列表各写一整句，不拼名词：语序在英文 / 日文里不同。
 * 英文要分单复数：n=1 单独一条键（中文两条写法相同）。capabilities.ts、versions.ts 也用它。
 */
export const LIST_TEXT: Record<IdListKey, { limit: (n: number) => string; deleted: string; dangling: (n: number) => string; count: (n: number) => string }> = {
  skillIds: {
    limit: (n) => t("最多选 {n} 个技能", { n }),
    deleted: t("已删除的技能"),
    dangling: (n) => (n === 1 ? t("配置里还有 1 个已删除的技能，保存时会自动移除。") : t("配置里还有 {n} 个已删除的技能，保存时会自动移除。", { n })),
    count: (n) => (n === 1 ? t("1 个技能") : t("{n} 个技能", { n })),
  },
  toolIds: {
    limit: (n) => t("最多选 {n} 个工具", { n }),
    deleted: t("已删除的工具"),
    dangling: (n) => (n === 1 ? t("配置里还有 1 个已删除的工具，保存时会自动移除。") : t("配置里还有 {n} 个已删除的工具，保存时会自动移除。", { n })),
    count: (n) => (n === 1 ? t("1 个工具") : t("{n} 个工具", { n })),
  },
  mcpIds: {
    limit: (n) => t("最多选 {n} 个 MCP 服务", { n }),
    deleted: t("已删除的 MCP 服务"),
    dangling: (n) => (n === 1 ? t("配置里还有 1 个已删除的 MCP 服务，保存时会自动移除。") : t("配置里还有 {n} 个已删除的 MCP 服务，保存时会自动移除。", { n })),
    count: (n) => (n === 1 ? t("1 个 MCP 服务") : t("{n} 个 MCP 服务", { n })),
  },
  integrationIds: {
    limit: (n) => t("最多选 {n} 个系统集成", { n }),
    deleted: t("已删除的系统集成"),
    dangling: (n) => (n === 1 ? t("配置里还有 1 个已删除的系统集成，保存时会自动移除。") : t("配置里还有 {n} 个已删除的系统集成，保存时会自动移除。", { n })),
    count: (n) => (n === 1 ? t("1 个系统集成") : t("{n} 个系统集成", { n })),
  },
  subAgentIds: {
    limit: (n) => t("最多选 {n} 个子 Agent", { n }),
    deleted: t("已删除的子 Agent"),
    dangling: (n) => (n === 1 ? t("配置里还有 1 个已删除的子 Agent，保存时会自动移除。") : t("配置里还有 {n} 个已删除的子 Agent，保存时会自动移除。", { n })),
    count: (n) => (n === 1 ? t("1 个子 Agent") : t("{n} 个子 Agent", { n })),
  },
};
/** 模型连接的数量（版本引用了已删除的连接时用） */
export const providerCountText = (n: number): string => (n === 1 ? t("1 个模型连接") : t("{n} 个模型连接", { n }));

export function validateAgent(d: AgentDraft, opts: { resources?: Resource[] } = {}): AgentErrors {
  const e: AgentErrors = {};
  const name = d.name.trim();
  if (!name) e.name = t("请输入 Agent 名称");
  else if (name.length > LIMITS.name) e.name = t("名称最多 {n} 个字", { n: LIMITS.name });
  if (d.description.length > LIMITS.description) e.description = t("一句话介绍最多 {n} 个字", { n: LIMITS.description });
  if (d.starters.filter((s) => s.trim()).length > LIMITS.starters) e.starters = t("开场问题最多 {n} 条", { n: LIMITS.starters });
  d.starters.forEach((s, i) => {
    if (s.trim().length > LIMITS.starter) e[`starters.${i}`] = t("每条最多 {n} 个字", { n: LIMITS.starter });
  });
  // 提示词模板：与服务端 agentSchema.promptTemplates 一致。名字与正文都空的行是还没填的空行，
  // 保存时丢掉，不报错；只填了一边才算错。
  const filled = d.promptTemplates.filter((t) => t.name.trim() || t.content.trim());
  if (filled.length > LIMITS.promptTemplates) e.promptTemplates = t("提示词模板最多 {n} 条", { n: LIMITS.promptTemplates });
  const seen = new Set<string>();
  d.promptTemplates.forEach((tpl, i) => {
    const name = tpl.name.trim();
    if (!name && !tpl.content.trim()) return;
    if (!name) e[`promptTemplates.${i}.name`] = t("请填写模板名");
    else if (!TEMPLATE_NAME.test(name)) e[`promptTemplates.${i}.name`] = t("模板名只能用小写字母、数字、- 和 _，不超过 {n} 个字符", { n: LIMITS.templateName });
    else if (seen.has(name)) e[`promptTemplates.${i}.name`] = t("模板名重复");
    seen.add(name);
    if (!tpl.content.trim()) e[`promptTemplates.${i}.content`] = t("请填写模板正文");
    else if (tpl.content.length > LIMITS.templateContent) e[`promptTemplates.${i}.content`] = t("模板正文最多 {n} 个字", { n: LIMITS.templateContent });
  });
  if (!d.prompt.trim()) e.prompt = t("写一句话说明它负责做什么");
  else if (d.prompt.length > LIMITS.prompt) e.prompt = t("「指令」最多 {n} 个字", { n: LIMITS.prompt });
  for (const { key } of ID_LISTS) if (d[key].length > LIMITS[key]) e[key] = LIST_TEXT[key].limit(LIMITS[key]);
  const onto = d.ontology ?? { ids: [], actions: [] };
  if (onto.ids.length > LIMITS.ontologyIds) e.ontology = t("最多绑定 {n} 个本体", { n: LIMITS.ontologyIds });
  else if (onto.actions.length > LIMITS.ontologyActions) e.ontology = t("最多选 {n} 个本体动作", { n: LIMITS.ontologyActions });
  if (opts.resources && d.providerId !== "demo" && !opts.resources.some((r) => r.kind === "provider" && r.id === d.providerId))
    e.providerId = t("所选的模型连接已被删除，请重新选择");
  if (d.model.length > LIMITS.model) e.model = t("模型名称最多 {n} 个字", { n: LIMITS.model });
  for (const k of NUMBER_KEYS) {
    if (OPTIONAL_NUMBER_FIELDS.has(k) && !d[k].trim()) continue;
    if (parseNumberField(k, d[k]) === null) e[k] = numberError(k);
  }
  return e;
}

/** 出错字段的顺序 = 页签与页面上的顺序：基本 → 能力 → 高级 */
const ERROR_ORDER = ["name", "prompt", "description", "starters", "providerId", "skillIds", "toolIds", "mcpIds", "integrationIds", "ontology", "subAgentIds", "model", "temperature", "maxTurns", "timeoutSeconds", "maxTokens", "approvalTimeoutSeconds", "promptTemplates"];

/** 点「保存」时要滚动到的字段：按页面上的顺序取第一个出错的。 */
export function firstErrorField(errors: AgentErrors): string | null {
  for (const f of ERROR_ORDER) {
    if (errors[f]) return f;
    // 子字段（starters.2、promptTemplates.0.name）：取页面上最靠前的那一行
    const rows = Object.keys(errors)
      .filter((k) => k.startsWith(f + ".") && errors[k])
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    if (rows.length) return rows[0];
  }
  return null;
}

/** 失焦过的字段才显示错误；点过「保存」之后全部显示（spec §9.5）。 */
export function visibleErrors(errors: AgentErrors, touched: ReadonlySet<string>, submitted: boolean): AgentErrors {
  if (submitted) return errors;
  return Object.fromEntries(Object.entries(errors).filter(([k]) => touched.has(k)));
}

export function draftToPayload(d: AgentDraft): { name: string; data: AgentConfig } {
  const { name, maxTurns, maxTokens, timeoutSeconds, approvalTimeoutSeconds, temperature, ...rest } = d;
  return {
    name: name.trim(),
    data: {
      ...clampApp(clampMemory(rest)),
      starters: d.starters.map((s) => s.trim()).filter(Boolean),
      promptTemplates: cleanTemplates(d.promptTemplates),
      maxTurns: Number(maxTurns.trim()),
      maxTokens: Number(maxTokens.trim()),
      timeoutSeconds: Number(timeoutSeconds.trim()),
      approvalTimeoutSeconds: Number(approvalTimeoutSeconds.trim()),
      temperature: temperature.trim() ? Number(temperature.trim()) : null,
    },
  };
}

const refKey = (kind: string, id: string) => `${kind}:${id}`;

/** 资源表里各 Agent 标出的「还存在、但我看不到」的绑定（服务端 withHiddenRefs）：保留，不算已删除 */
export function hiddenRefIds(resources: Resource[]): Set<string> {
  return new Set(resources.flatMap((r) => r.hiddenRefs ?? []));
}
/** 配置里引用了、我看不到但还存在的（在别人的目录里）：编辑页说明会保留 */
export function hiddenRefsOf(d: Pick<AgentConfig, IdListKey>, resources: Resource[]): { key: IdListKey; id: string }[] {
  const hidden = hiddenRefIds(resources);
  return ID_LISTS.flatMap(({ key }) => d[key].filter((id) => hidden.has(id)).map((id) => ({ key, id })));
}
/** 配置里引用了、但传入的资源表里已经没有（或 kind 不对）的资源。资源表必须与这份配置来自同一时刻（裁定 M2-2、M2-3）。 */
export function danglingRefs(d: Pick<AgentConfig, IdListKey>, resources: Resource[]): { key: IdListKey; id: string }[] {
  const have = new Set(resources.map((r) => refKey(r.kind, r.id)));
  const hidden = hiddenRefIds(resources);
  return ID_LISTS.flatMap(({ key, kind }) => d[key].filter((id) => !have.has(refKey(kind, id)) && !hidden.has(id)).map((id) => ({ key, id })));
}
export function stripDangling<T extends Pick<AgentConfig, IdListKey | "ontology">>(d: T, resources: Resource[]): T {
  const have = new Set(resources.map((r) => refKey(r.kind, r.id)));
  const hidden = hiddenRefIds(resources);
  const next = { ...d };
  for (const { key, kind } of ID_LISTS) (next as Pick<AgentConfig, IdListKey>)[key] = d[key].filter((id) => have.has(refKey(kind, id)) || hidden.has(id));
  // 绑定的本体：删掉（进了回收站）的去掉；动作留着（运行时按已发布版本过滤）
  if (d.ontology) next.ontology = { ...d.ontology, ids: d.ontology.ids.filter((id) => have.has(refKey("ontology", id)) || hidden.has(id)) };
  return next;
}
/** 绑定的本体里已经删掉的（保存时自动去掉） */
export const danglingOntologyIds = (d: Pick<AgentConfig, "ontology">, resources: Resource[]): string[] => {
  const have = new Set(resources.filter((r) => r.kind === "ontology").map((r) => r.id));
  const hidden = hiddenRefIds(resources);
  return (d.ontology?.ids ?? []).filter((id) => !have.has(id) && !hidden.has(id));
};
export function toSavePayload(d: AgentDraft, resources: Resource[]): { name: string; data: AgentConfig } {
  const p = draftToPayload(d);
  return { name: p.name, data: stripDangling(p.data, resources) };
}
