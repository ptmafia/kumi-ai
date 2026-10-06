/**
 * Agent 配置的表单模型（spec §9.4、§9.5），全部是纯函数。
 * - AgentDraft：编辑器里的表单状态。数字字段存原始文本：空值是校验错误，不再悄悄变成 0（基线 §3 ⚠）。
 * - normalizeAgent：补齐默认值与老数据兜底（基线 §0）。默认值与服务端 agentSchema（server/store.ts:327）一致，未知键丢弃。
 * - isDirty：两边都是 draftFromConfig（内部先 normalizeAgent）产出的 draft，逐字段按规范形式比较：
 *   名称去首尾空白、空的开场问题不算、数字按数值比较、id 列表按集合比较（裁定 M2-8）。
 * - validateAgent：规则与 agentSchema 一致；只有空白的提示词也算空（裁定 M2-7）。
 * - toSavePayload：保存用的请求体，去掉已被删除的引用（裁定 M2-3）。
 */
import { defaultAgent, type AgentConfig, type Resource } from "../../../shared/types";

export const NUMBER_FIELDS = {
  maxTurns: { min: 1, max: 200, step: 1, integer: true },
  maxTokens: { min: 256, max: 32000, step: 256, integer: true },
  timeoutSeconds: { min: 15, max: 7200, step: 1, integer: true },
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
  subAgentIds: 5,
} as const;

export type AgentDraft = { name: string } & Omit<AgentConfig, NumberField> & Record<NumberField, string>;
export type DraftKey = keyof AgentDraft;
export type IdListKey = "skillIds" | "toolIds" | "mcpIds" | "subAgentIds";
const ID_LISTS: readonly { key: IdListKey; kind: "skill" | "tool" | "mcp" | "agent" }[] = [
  { key: "skillIds", kind: "skill" },
  { key: "toolIds", kind: "tool" },
  { key: "mcpIds", kind: "mcp" },
  { key: "subAgentIds", kind: "agent" },
];

/** 全部表单字段，顺序即页面上的顺序（版本差异、合并冲突都按它列出）。 */
export const DRAFT_KEYS = [
  "name",
  "description",
  "color",
  "starters",
  "promptTemplates",
  "prompt",
  "skillIds",
  "toolIds",
  "mcpIds",
  "subAgentIds",
  "autoApprove",
  "memoryEnabled",
  "memoryWrite",
  "artifactEnabled",
  "sandboxTools",
  "skillCreator",
  "soloMode",
  "providerId",
  "model",
  "maxTurns",
  "maxTokens",
  "timeoutSeconds",
  "approvalTimeoutSeconds",
  "reasoningLevel",
  "temperature",
  "status",
] as const satisfies readonly DraftKey[];

/** 按集合比较与合并的字段：取消再勾选同一项不算改动（裁定 M2-8），合并时两边各自的增删都保留（裁定 M2-2）。 */
export const SET_KEYS: ReadonlySet<DraftKey> = new Set<DraftKey>(["skillIds", "toolIds", "mcpIds", "subAgentIds", "autoApprove"]);

/**
 * 字段名的唯一来源：表单标签、冲突确认框、版本差异都从这里取。
 * 单位（秒）和"可选"写在说明文字里，不写进字段名。
 */
export const FIELD_LABEL: Record<DraftKey, string> = {
  name: "名称",
  description: "描述",
  color: "标识颜色",
  starters: "开场问题",
  promptTemplates: "提示词模板",
  prompt: "系统提示词",
  skillIds: "Skills",
  toolIds: "工具",
  mcpIds: "MCP",
  subAgentIds: "子 Agent",
  autoApprove: "免审批白名单",
  memoryEnabled: "使用长期记忆",
  memoryWrite: "允许保存记忆",
  artifactEnabled: "允许产出资产",
  sandboxTools: "沙箱工具",
  skillCreator: "允许创建技能",
  soloMode: "Solo 模式",
  providerId: "模型连接",
  model: "模型名称覆盖",
  maxTurns: "最大轮数",
  maxTokens: "单轮最大输出 tokens",
  timeoutSeconds: "运行时限",
  approvalTimeoutSeconds: "单次审批等待上限",
  reasoningLevel: "推理档位",
  temperature: "Temperature",
  status: "状态",
};

/** 标识颜色：表单选项与版本差异都从这里取 */
export const COLOR_OPTIONS = [
  { value: "blue", label: "蓝色" },
  { value: "violet", label: "紫色" },
  { value: "teal", label: "青色" },
] as const;
/** 就绪 / 草稿：状态胶囊、页头、列表筛选、版本差异都从这里取 */
export const STATUS_LABEL: Record<AgentConfig["status"], string> = { ready: "就绪", draft: "草稿" };

const COLORS: readonly string[] = COLOR_OPTIONS.map((o) => o.value);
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
        }))
    : [];
/** 规范形式与保存形式：去掉名字或正文为空的行，名字去首尾空白。 */
export const cleanTemplates = (list: AgentConfig["promptTemplates"]): AgentConfig["promptTemplates"] =>
  (list ?? [])
    .map((t) => ({ ...t, name: t.name.trim() }))
    .filter((t) => t.name && t.content.trim());

export function normalizeAgent(data?: Partial<AgentConfig> | null): AgentConfig {
  const d = (data ?? {}) as Partial<AgentConfig>;
  return {
    description: text(d.description),
    prompt: text(d.prompt),
    color: COLORS.includes(d.color as string) ? (d.color as string) : "blue",
    providerId: text(d.providerId) || "demo",
    model: text(d.model),
    skillIds: strings(d.skillIds),
    toolIds: strings(d.toolIds),
    mcpIds: strings(d.mcpIds),
    memoryEnabled: d.memoryEnabled !== false,
    memoryWrite: d.memoryWrite === true,
    // 基线 §0：这个字段上线前存的 Agent 没有它，视为开启
    artifactEnabled: d.artifactEnabled !== false,
    // Phase 9：默认关，老数据没有这个键
    sandboxTools: d.sandboxTools === true,
    skillCreator: d.skillCreator === true,
    soloMode: d.soloMode === true,
    maxTurns: num(d.maxTurns, 12),
    maxTokens: num(d.maxTokens, 4096),
    timeoutSeconds: num(d.timeoutSeconds, 180),
    approvalTimeoutSeconds: num(d.approvalTimeoutSeconds, 300),
    autoApprove: strings(d.autoApprove),
    subAgentIds: strings(d.subAgentIds),
    reasoningLevel: REASONING.includes(d.reasoningLevel as AgentConfig["reasoningLevel"])
      ? (d.reasoningLevel as AgentConfig["reasoningLevel"])
      : "off",
    temperature: num(d.temperature, 0.3),
    starters: strings(d.starters),
    promptTemplates: templates(d.promptTemplates),
    status: d.status === "ready" ? "ready" : "draft",
  };
}

export function draftFromConfig(name: string, data?: Partial<AgentConfig> | null): AgentDraft {
  const c = normalizeAgent(data);
  return {
    ...c,
    name,
    maxTurns: String(c.maxTurns),
    maxTokens: String(c.maxTokens),
    timeoutSeconds: String(c.timeoutSeconds),
    approvalTimeoutSeconds: String(c.approvalTimeoutSeconds),
    temperature: String(c.temperature),
  };
}
export const draftFromResource = (r: Pick<Resource<AgentConfig>, "name" | "data">): AgentDraft => draftFromConfig(r.name, r.data);
export const newAgentDraft = (): AgentDraft => draftFromConfig("", defaultAgent);

const DECIMAL = /^(?:\d+(?:\.\d*)?|\.\d+)$/;
/** 与服务端 agentSchema.promptTemplates[].name 同一条正则。 */
export const TEMPLATE_NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/;

/**
 * 按字段规则解析数字框的文本；格式不对、整数字段不是整数、超出范围都返回 null。
 * 整数字段接受"12.0"这种整数值的小数写法（Chrome 的数字框允许这样输入），与 isDirty 的数值比较一致；保存时写成 12。
 */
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
  return `请填写 ${s.min}–${s.max} 之间的${s.integer ? "整数" : "数值"}`;
}

const isNumberKey = (k: DraftKey): k is NumberField => k in NUMBER_FIELDS;

/** 字段值的规范形式：比较是否改动、合并、版本差异都用它。 */
function canonicalValue(key: DraftKey, value: unknown): unknown {
  if (key === "name") return (value as string).trim();
  if (key === "starters") return (value as string[]).map((s) => s.trim()).filter(Boolean);
  if (key === "promptTemplates") return cleanTemplates(value as AgentConfig["promptTemplates"]);
  if (SET_KEYS.has(key)) return [...(value as string[])].sort();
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

/** id 列表的名词。以拉丁字母开头的前面带一个空格："最多选 30 个 Skill"、"已删除的 Skill"。capabilities.ts、versions.ts 也用它 */
export const LIST_NOUN: Record<IdListKey, string> = { skillIds: " Skill", toolIds: "工具", mcpIds: " MCP 服务", subAgentIds: "子 Agent" };

export function validateAgent(d: AgentDraft, opts: { resources?: Resource[] } = {}): AgentErrors {
  const e: AgentErrors = {};
  const name = d.name.trim();
  if (!name) e.name = "请输入 Agent 名称";
  else if (name.length > LIMITS.name) e.name = `名称最多 ${LIMITS.name} 个字`;
  if (d.description.length > LIMITS.description) e.description = `描述最多 ${LIMITS.description} 个字`;
  if (d.starters.filter((s) => s.trim()).length > LIMITS.starters) e.starters = `开场问题最多 ${LIMITS.starters} 条`;
  d.starters.forEach((s, i) => {
    if (s.trim().length > LIMITS.starter) e[`starters.${i}`] = `每条最多 ${LIMITS.starter} 个字`;
  });
  // 提示词模板：与服务端 agentSchema.promptTemplates 一致。名字与正文都空的行是还没填的空行，
  // 保存时丢掉，不报错；只填了一边才算错。
  const filled = d.promptTemplates.filter((t) => t.name.trim() || t.content.trim());
  if (filled.length > LIMITS.promptTemplates) e.promptTemplates = `提示词模板最多 ${LIMITS.promptTemplates} 条`;
  const seen = new Set<string>();
  d.promptTemplates.forEach((t, i) => {
    const name = t.name.trim();
    if (!name && !t.content.trim()) return;
    if (!name) e[`promptTemplates.${i}.name`] = "请填写模板名";
    else if (!TEMPLATE_NAME.test(name)) e[`promptTemplates.${i}.name`] = `模板名只能用小写字母、数字、- 和 _，不超过 ${LIMITS.templateName} 个字符`;
    else if (seen.has(name)) e[`promptTemplates.${i}.name`] = "模板名重复";
    seen.add(name);
    if (!t.content.trim()) e[`promptTemplates.${i}.content`] = "请填写模板正文";
    else if (t.content.length > LIMITS.templateContent) e[`promptTemplates.${i}.content`] = `模板正文最多 ${LIMITS.templateContent} 个字`;
  });
  if (!d.prompt.trim()) e.prompt = "请填写系统提示词";
  else if (d.prompt.length > LIMITS.prompt) e.prompt = `系统提示词最多 ${LIMITS.prompt} 个字`;
  for (const { key } of ID_LISTS) if (d[key].length > LIMITS[key]) e[key] = `最多选 ${LIMITS[key]} 个${LIST_NOUN[key]}`;
  if (opts.resources && d.providerId !== "demo" && !opts.resources.some((r) => r.kind === "provider" && r.id === d.providerId))
    e.providerId = "所选的模型连接已被删除，请重新选择";
  if (d.model.length > LIMITS.model) e.model = `模型名称最多 ${LIMITS.model} 个字`;
  for (const k of NUMBER_KEYS) if (parseNumberField(k, d[k]) === null) e[k] = numberError(k);
  return e;
}

const ERROR_ORDER = ["name", "description", "starters", "promptTemplates", "prompt", "skillIds", "toolIds", "mcpIds", "subAgentIds", "providerId", "model", ...NUMBER_KEYS];

/** 点「保存」时要滚动到的字段：按页面上的顺序取第一个出错的。 */
export function firstErrorField(errors: AgentErrors): string | null {
  for (const f of ERROR_ORDER) {
    if (f === "starters") {
      const rows = Object.keys(errors)
        .filter((k) => k.startsWith("starters."))
        .map((k) => Number(k.slice("starters.".length)))
        .sort((a, b) => a - b);
      if (rows.length) return `starters.${rows[0]}`;
    }
    if (errors[f]) return f;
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
      ...rest,
      starters: d.starters.map((s) => s.trim()).filter(Boolean),
      promptTemplates: cleanTemplates(d.promptTemplates),
      maxTurns: Number(maxTurns.trim()),
      maxTokens: Number(maxTokens.trim()),
      timeoutSeconds: Number(timeoutSeconds.trim()),
      approvalTimeoutSeconds: Number(approvalTimeoutSeconds.trim()),
      temperature: Number(temperature.trim()),
    },
  };
}

const refKey = (kind: string, id: string) => `${kind}:${id}`;

/** 配置里引用了、但传入的资源表里已经没有（或 kind 不对）的资源。资源表必须与这份配置来自同一时刻（裁定 M2-2、M2-3）。 */
export function danglingRefs(d: Pick<AgentConfig, IdListKey>, resources: Resource[]): { key: IdListKey; id: string }[] {
  const have = new Set(resources.map((r) => refKey(r.kind, r.id)));
  return ID_LISTS.flatMap(({ key, kind }) => d[key].filter((id) => !have.has(refKey(kind, id))).map((id) => ({ key, id })));
}
export function stripDangling<T extends Pick<AgentConfig, IdListKey>>(d: T, resources: Resource[]): T {
  const have = new Set(resources.map((r) => refKey(r.kind, r.id)));
  const next = { ...d };
  for (const { key, kind } of ID_LISTS) (next as Pick<AgentConfig, IdListKey>)[key] = d[key].filter((id) => have.has(refKey(kind, id)));
  return next;
}
export function toSavePayload(d: AgentDraft, resources: Resource[]): { name: string; data: AgentConfig } {
  const p = draftToPayload(d);
  return { name: p.name, data: stripDangling(p.data, resources) };
}
