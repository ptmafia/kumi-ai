/**
 * 主助手 Kumi 的共用约定（docs/superpowers/specs/2026-10-12-single-assistant-design.md §3.1 / §4.7 / §7）。前后端共用、纯函数。
 *
 * - 工作空间设置（workspaces.settings JSON）的 assistant 键：{ agentId, teamNote, providerId?, model?, disabled, version }。
 * - 「权限与执行」（permissions，2026-10-13 更正）：approval 是 Kumi 会话的默认确认方式（ask / sandbox / solo 都可以），
 *   也是会话级确认方式的上限（会话里只能换成不比它宽的档位，换成 solo 前端二次确认、每步审计）。
 * - 按人的「以后自动执行」（userAutoApprove，主控裁定 2026-10-14）：发起人对某类动作的显式同意，在任何上限下都生效；
 *   所有者可以用 memberAutoApprove 关掉（所有人含所有者都不放行，名单照存）。
 */
import { RUN_LIMITS, type AgentConfig, type AssistantSettings, type KumiPermissions, type SessionBuild, type SessionBuildKind } from "./types";
import { SUBTASK_PARALLEL } from "./subtasks.ts";
import { OFFICIAL_MODULES } from "./modules/registry.ts";

/** 团队说明的字数上限 */
export const ASSISTANT_TEAM_NOTE_MAX = 4000;

/** 是不是 Kumi 系统 Agent（看配置上的 system 标记） */
export const isKumiConfig = (cfg: Partial<Pick<AgentConfig, "system">> | null | undefined): boolean => cfg?.system === "kumi";

const strList = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string" && x.length > 0))] : []);

/** 工作空间设置（对象或 JSON 文本）里的 Kumi 助手设置；没有或坏了返回 null（还没建 Kumi） */
export function assistantSettingsOf(settings: unknown): AssistantSettings | null {
  let s: unknown = settings;
  if (typeof settings === "string") {
    try {
      s = JSON.parse(settings || "{}");
    } catch {
      return null;
    }
  }
  const a = s && typeof s === "object" ? (s as { assistant?: unknown }).assistant : undefined;
  if (!a || typeof a !== "object") return null;
  const r = a as Record<string, unknown>;
  if (typeof r.agentId !== "string" || !r.agentId) return null;
  const d = (r.disabled && typeof r.disabled === "object" ? r.disabled : {}) as Record<string, unknown>;
  return {
    agentId: r.agentId,
    teamNote: typeof r.teamNote === "string" ? r.teamNote.slice(0, ASSISTANT_TEAM_NOTE_MAX) : "",
    ...(typeof r.providerId === "string" && r.providerId ? { providerId: r.providerId } : {}),
    ...(typeof r.model === "string" && r.model ? { model: r.model } : {}),
    ...(r.modelAuto === true ? { modelAuto: true as const } : {}),
    disabled: { skills: strList(d.skills), mcps: strList(d.mcps), integrations: strList(d.integrations), tools: strList(d.tools) },
    version: typeof r.version === "number" && Number.isFinite(r.version) && r.version >= 1 ? Math.floor(r.version) : 1,
    ...(r.permissions !== undefined ? { permissions: kumiPermissionsOf(r.permissions) } : {}),
    ...(r.userAutoApprove && typeof r.userAutoApprove === "object"
      ? { userAutoApprove: Object.fromEntries(Object.entries(r.userAutoApprove as Record<string, unknown>).map(([u, v]) => [u, strList(v)]).filter(([, v]) => v.length)) }
      : {}),
  };
}

/** 这个人自己的「以后自动执行」（UX 审查 #17：授权按人生效，只对他自己发起的 Kumi 运行） */
export const userAutoApproveOf = (s: Pick<AssistantSettings, "userAutoApprove"> | null | undefined, userId: string): string[] => [...(s?.userAutoApprove?.[userId] ?? [])];

/** Kumi 思考等级的「自动」（WP21，默认）：有效配置里换成 reasoningLevel off + reasoningAuto（server/engine/kumi.ts） */
export const KUMI_REASONING_AUTO = "auto";

/** 「权限与执行」的默认值（2026-10-13 更正）：每次确认、运行代码跟平台、委派全部已发布 Agent、运行上限取最大；
 * 等待确认超时与 Agent 的 approvalTimeoutSeconds 同一字段、同一范围（30 秒～1 小时，默认 30 分钟）；思考等级默认「自动」（WP21） */
export const DEFAULT_KUMI_PERMISSIONS: KumiPermissions = {
  approval: "ask",
  autoApprove: [],
  memberAutoApprove: true,
  tableWrite: false,
  artifactEnabled: true,
  interactiveUi: true,
  workspaceAssets: true,
  memoryWrite: true,
  delegate: { mode: "all", agentIds: [] },
  limits: { maxTurns: RUN_LIMITS.maxTurns.max, timeoutSeconds: RUN_LIMITS.timeoutSeconds.max, approvalTimeoutSeconds: 1800, reasoningLevel: KUMI_REASONING_AUTO, parallelSubtasks: SUBTASK_PARALLEL.default },
};
/** 等待确认超时（秒）的范围：与 Agent 的 approvalTimeoutSeconds 一致（server/store.ts agentSchema） */
export const KUMI_APPROVAL_TIMEOUT = { min: 30, max: 3600 } as const;
/** 默认确认方式 → 有效配置里的 Solo / 代码执行前确认两个开关（shared/approval-mode.ts effectiveApprovalMode 反推回同一个值） */
export const kumiApprovalFlags = (approval: KumiPermissions["approval"]): { soloMode: boolean; sandboxConfirm: boolean } => ({ soloMode: approval === "solo", sandboxConfirm: approval === "ask" });
/** Kumi 的思考等级可以多选一个「自动」（WP21）：Kumi 按问题决定——决策服务判成「要多想」的升一档（server/engine/run-config.ts autoEffortLevel），其余不思考 */
const REASONING = [KUMI_REASONING_AUTO, "off", "minimal", "low", "medium", "high", "xhigh", "max"];

/** 设置里的权限（任意输入）→ 规范化的 KumiPermissions：缺的、坏的用默认值，数字夹到允许范围 */
export function kumiPermissionsOf(raw: unknown): KumiPermissions {
  const d = DEFAULT_KUMI_PERMISSIONS;
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const bool = (v: unknown, def: boolean) => (typeof v === "boolean" ? v : def);
  const int = (v: unknown, def: number, min: number, max: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : def);
  const del = r.delegate && typeof r.delegate === "object" ? (r.delegate as Record<string, unknown>) : {};
  const lim = r.limits && typeof r.limits === "object" ? (r.limits as Record<string, unknown>) : {};
  return {
    approval: r.approval === "ask" || r.approval === "sandbox" || r.approval === "solo" ? r.approval : d.approval,
    autoApprove: strList(r.autoApprove),
    memberAutoApprove: bool(r.memberAutoApprove, d.memberAutoApprove),
    tableWrite: bool(r.tableWrite, d.tableWrite),
    artifactEnabled: bool(r.artifactEnabled, d.artifactEnabled),
    interactiveUi: bool(r.interactiveUi, d.interactiveUi),
    workspaceAssets: bool(r.workspaceAssets, d.workspaceAssets),
    memoryWrite: bool(r.memoryWrite, d.memoryWrite),
    delegate: { mode: del.mode === "some" || del.mode === "none" ? del.mode : "all", agentIds: strList(del.agentIds) },
    limits: {
      maxTurns: int(lim.maxTurns, d.limits.maxTurns, RUN_LIMITS.maxTurns.min, RUN_LIMITS.maxTurns.max),
      timeoutSeconds: int(lim.timeoutSeconds, d.limits.timeoutSeconds, RUN_LIMITS.timeoutSeconds.min, RUN_LIMITS.timeoutSeconds.max),
      approvalTimeoutSeconds: int(lim.approvalTimeoutSeconds, d.limits.approvalTimeoutSeconds, KUMI_APPROVAL_TIMEOUT.min, KUMI_APPROVAL_TIMEOUT.max),
      reasoningLevel: typeof lim.reasoningLevel === "string" && REASONING.includes(lim.reasoningLevel) ? lim.reasoningLevel : d.limits.reasoningLevel,
      parallelSubtasks: int(lim.parallelSubtasks, d.limits.parallelSubtasks, SUBTASK_PARALLEL.min, SUBTASK_PARALLEL.max),
    },
  };
}

/** 新建 Kumi 时的默认设置 */
export const defaultAssistantSettings = (agentId: string): AssistantSettings => ({ agentId, teamNote: "", disabled: { skills: [], mcps: [], integrations: [], tools: [] }, version: 1 });

/** 搭建种类：Kumi 自带模块的搭建按注册表（shared/modules/registry.ts）接在后面 */
export const SESSION_BUILD_KINDS: readonly SessionBuildKind[] = ["ontology", "app", "integration", "mcp", "skill", "agent", ...OFFICIAL_MODULES.map((m) => m.buildKind)];

/** sessions.build 列（JSON 文本）→ SessionBuild；空或坏了返回 null */
export function parseSessionBuild(raw: unknown): SessionBuild | null {
  let v: unknown = raw;
  if (typeof raw === "string") {
    if (!raw) return null;
    try {
      v = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!v || typeof v !== "object") return null;
  const b = v as Record<string, unknown>;
  if (!SESSION_BUILD_KINDS.includes(b.kind as SessionBuildKind)) return null;
  const t = b.target && typeof b.target === "object" ? (b.target as Record<string, unknown>) : null;
  const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : undefined);
  const target = t
    ? {
        ...(typeof t.id === "string" ? { id: t.id } : {}),
        ...(typeof t.name === "string" ? { name: t.name } : {}),
        ...(t.layer === "core" || t.layer === "scenario" ? { layer: t.layer as "core" | "scenario" } : {}),
      }
    : undefined;
  return {
    kind: b.kind as SessionBuildKind,
    ...(target ? { target } : {}),
    ...(num(b.step) !== undefined ? { step: num(b.step) } : {}),
    ...(num(b.total) !== undefined ? { total: num(b.total) } : {}),
    active: b.active === true,
    ...(num(b.startedAt) !== undefined ? { startedAt: num(b.startedAt) } : {}),
    ...(b.outcome === "published" || b.outcome === "ended" || b.outcome === "idle" ? { outcome: b.outcome } : {}),
    ...(b.keepName === true ? { keepName: true } : {}),
    ...(b.paused === true ? { paused: true } : {}),
    ...(num(b.endedAt) !== undefined ? { endedAt: num(b.endedAt) } : {}),
    ...(b.endedBy === "user" ? { endedBy: "user" as const } : {}),
    ...(b.skillGiven === true ? { skillGiven: true } : {}),
    ...(typeof b.designSpecId === "string" && (b.designSpecId === "none" || /^design_spec_[a-z0-9]{1,64}$/.test(b.designSpecId)) ? { designSpecId: b.designSpecId } : {}),
    ...(b.pendingProgress && typeof b.pendingProgress === "object" && !Array.isArray(b.pendingProgress) ? { pendingProgress: b.pendingProgress as Record<string, unknown> } : {}),
    ...(b.sandboxGrant && typeof (b.sandboxGrant as { by?: unknown }).by === "string" && num((b.sandboxGrant as { at?: unknown }).at) !== undefined
      ? { sandboxGrant: { by: (b.sandboxGrant as { by: string }).by, at: (b.sandboxGrant as { at: number }).at } }
      : {}),
  };
}

/** 「Kumi 助手」设置里能逐个开关的一项（按查看者自己的权限列出：看得到的才列） */
export type AssistantCatalogItem = { id: string; name: string; description: string };
export type AssistantDisabledKind = keyof AssistantSettings["disabled"];
export const ASSISTANT_DISABLED_KINDS: readonly AssistantDisabledKind[] = ["integrations", "mcps", "skills", "tools"];
export type AssistantCatalog = Record<AssistantDisabledKind, AssistantCatalogItem[]>;
/**
 * GET / PUT /api/settings/assistant 的返回。settings.permissions 总是带着（规范化过的）；
 * agents = 查看者看得到的已发布普通 Agent（「委派 → 指定 Agent」的选项）；canEditPermissions = 能改「权限与执行」（只有所有者）
 */
export type AssistantSettingsView = { settings: AssistantSettings & { permissions: KumiPermissions }; catalog: AssistantCatalog; agents: AssistantCatalogItem[]; canEdit: boolean; canEditPermissions: boolean };

/** Kumi 委派目录（系统提示词「可委派的子 Agent」一节）的字数预算：全部已发布 Agent 可能有几十个，不能撑大提示词 */
export const KUMI_DELEGATE_DIRECTORY_CHARS = 2400;
const DELEGATE_DESC_CHARS = 60;
/**
 * Kumi 的委派目录：说明截到 60 字；累计超过预算后，剩下的只列名字（合成最后一项「其他：A、B…」），名字也放不下的写「另有 N 个」。
 * call_agent 按名字找，列了名字的都能委派。
 */
export function kumiDelegateDirectory(list: { name: string; description: string }[], budget = KUMI_DELEGATE_DIRECTORY_CHARS): { name: string; description: string }[] {
  const out: { name: string; description: string }[] = [];
  let used = 0;
  let i = 0;
  for (; i < list.length; i++) {
    const d = list[i].description.replace(/\s+/g, " ").trim();
    const desc = d.length > DELEGATE_DESC_CHARS ? d.slice(0, DELEGATE_DESC_CHARS) + "…" : d;
    const cost = list[i].name.length + desc.length + 4;
    if (used + cost > budget) break;
    out.push({ name: list[i].name, description: desc });
    used += cost;
  }
  if (i >= list.length) return out;
  const names: string[] = [];
  let rest = 0;
  for (; i < list.length; i++) {
    if (used + list[i].name.length + 1 > budget * 1.5) rest++;
    else {
      names.push(list[i].name);
      used += list[i].name.length + 1;
    }
  }
  // i18n-ignore：给模型看的目录（与这一节的其他内容同为中文）
  const tail = names.join("、") + (rest ? `；另有 ${rest} 个没列出` : "");
  out.push({ name: "其他可委派的 Agent", description: tail });
  return out;
}

/**
 * 不当普通 Agent 列出的 Agent：只有主助手 Kumi（工作空间设置 assistant.agentId）。三个原搭建 Agent已删除（单一主助手 S2-6，
 * 存量由 server/engine/kumi-migrate.ts retireBuilderAgents 迁走）。Agent 列表、@ 点名的 Agent 组、子 Agent 勾选、起草的能力目录、
 * 质量概览、@ 的「团队常用」都按它排除。settings 是工作空间设置（对象或 JSON 文本）。
 */
export function hiddenAgentIdsOf(settings: unknown): string[] {
  let s: unknown = settings;
  if (typeof settings === "string") {
    try {
      s = JSON.parse(settings || "{}");
    } catch {
      return [];
    }
  }
  const kumi = s && typeof s === "object" ? (s as { assistant?: { agentId?: unknown } | null }).assistant?.agentId : undefined;
  return typeof kumi === "string" && kumi ? [kumi] : [];
}

/**
 * 「做成哪一种搭建」的提问（单选，选项值都是搭建种类）：返回这个字段的键；不是时 null（纯函数）。
 * 这类提问不预选（去掉 default）、用户跳过时不替他选（server/engine/cards/ask-user.ts；用户反馈 2026-10-14：
 * 说了「创建 Agent」，提问卡没明确选择却被当成了另一种搭建）。
 */
export function buildKindChoiceKey(form: unknown): string | null {
  const props = form && typeof form === "object" ? (form as { properties?: unknown }).properties : null;
  if (!props || typeof props !== "object") return null;
  for (const [key, f] of Object.entries(props as Record<string, unknown>)) {
    const field = (f ?? {}) as { oneOf?: unknown; enum?: unknown };
    const values = Array.isArray(field.oneOf) ? field.oneOf.map((o) => (o as { const?: unknown })?.const) : Array.isArray(field.enum) ? field.enum : [];
    if (values.length >= 2 && values.every((v) => typeof v === "string" && (SESSION_BUILD_KINDS as readonly string[]).includes(v))) return key;
  }
  return null;
}
