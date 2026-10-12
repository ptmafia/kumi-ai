/**
 * 主助手 Kumi 的共用约定（docs/superpowers/specs/2026-10-12-single-assistant-design.md §3.1 / §4.7 / §7）。前后端共用、纯函数。
 *
 * - 工作空间设置（workspaces.settings JSON）的 assistant 键：{ agentId, teamNote, providerId?, model?, disabled, version }。
 * - Kumi 会话的确认方式只能是 ask / sandbox（写操作每次确认；sandbox 只放开沙箱内命令），solo 拒绝。
 */
import { RUN_LIMITS, type AgentConfig, type AssistantSettings, type KumiCreators, type KumiPermissions, type SessionBuild, type SessionBuildKind } from "./types";

/** 团队说明的字数上限 */
export const ASSISTANT_TEAM_NOTE_MAX = 4000;
/** Kumi 会话允许的确认方式 */
export const KUMI_APPROVAL_MODES = ["ask", "sandbox"] as const;
export type KumiApprovalMode = (typeof KUMI_APPROVAL_MODES)[number];
export const isKumiApprovalMode = (v: unknown): v is KumiApprovalMode => typeof v === "string" && (KUMI_APPROVAL_MODES as readonly string[]).includes(v);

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
    disabled: { skills: strList(d.skills), mcps: strList(d.mcps), integrations: strList(d.integrations), tools: strList(d.tools) },
    version: typeof r.version === "number" && Number.isFinite(r.version) && r.version >= 1 ? Math.floor(r.version) : 1,
    ...(r.permissions !== undefined ? { permissions: kumiPermissionsOf(r.permissions) } : {}),
  };
}

/** 「权限与执行」的默认值（2026-10-13 更正）：每次确认、运行代码跟平台、创建能力全开、委派全部已发布 Agent、运行上限取最大 */
export const DEFAULT_KUMI_PERMISSIONS: KumiPermissions = {
  approval: "ask",
  autoApprove: [],
  sandboxTools: true,
  creators: { app: true, integration: true, ontology: true, skill: true, mcp: true },
  tableWrite: false,
  artifactEnabled: true,
  interactiveUi: true,
  workspaceAssets: true,
  memoryWrite: true,
  delegate: { mode: "all", agentIds: [] },
  limits: { maxTurns: RUN_LIMITS.maxTurns.max, timeoutSeconds: RUN_LIMITS.timeoutSeconds.max, approvalTimeoutSeconds: 24 * 3600, reasoningLevel: "off" },
};
export const KUMI_CREATOR_KINDS: readonly (keyof KumiCreators)[] = ["app", "integration", "ontology", "skill", "mcp"];
const REASONING = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/** 设置里的权限（任意输入）→ 规范化的 KumiPermissions：缺的、坏的用默认值，数字夹到允许范围 */
export function kumiPermissionsOf(raw: unknown): KumiPermissions {
  const d = DEFAULT_KUMI_PERMISSIONS;
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const bool = (v: unknown, def: boolean) => (typeof v === "boolean" ? v : def);
  const int = (v: unknown, def: number, min: number, max: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : def);
  const c = r.creators && typeof r.creators === "object" ? (r.creators as Record<string, unknown>) : {};
  const del = r.delegate && typeof r.delegate === "object" ? (r.delegate as Record<string, unknown>) : {};
  const lim = r.limits && typeof r.limits === "object" ? (r.limits as Record<string, unknown>) : {};
  return {
    approval: r.approval === "ask" || r.approval === "sandbox" || r.approval === "solo" ? r.approval : d.approval,
    autoApprove: strList(r.autoApprove),
    sandboxTools: bool(r.sandboxTools, d.sandboxTools),
    creators: Object.fromEntries(KUMI_CREATOR_KINDS.map((k) => [k, bool(c[k], d.creators[k])])) as KumiCreators,
    tableWrite: bool(r.tableWrite, d.tableWrite),
    artifactEnabled: bool(r.artifactEnabled, d.artifactEnabled),
    interactiveUi: bool(r.interactiveUi, d.interactiveUi),
    workspaceAssets: bool(r.workspaceAssets, d.workspaceAssets),
    memoryWrite: bool(r.memoryWrite, d.memoryWrite),
    delegate: { mode: del.mode === "some" || del.mode === "none" ? del.mode : "all", agentIds: strList(del.agentIds) },
    limits: {
      maxTurns: int(lim.maxTurns, d.limits.maxTurns, RUN_LIMITS.maxTurns.min, RUN_LIMITS.maxTurns.max),
      timeoutSeconds: int(lim.timeoutSeconds, d.limits.timeoutSeconds, RUN_LIMITS.timeoutSeconds.min, RUN_LIMITS.timeoutSeconds.max),
      approvalTimeoutSeconds: int(lim.approvalTimeoutSeconds, d.limits.approvalTimeoutSeconds, 60, 7 * 24 * 3600),
      reasoningLevel: typeof lim.reasoningLevel === "string" && REASONING.includes(lim.reasoningLevel) ? lim.reasoningLevel : d.limits.reasoningLevel,
    },
  };
}

/** 新建 Kumi 时的默认设置 */
export const defaultAssistantSettings = (agentId: string): AssistantSettings => ({ agentId, teamNote: "", disabled: { skills: [], mcps: [], integrations: [], tools: [] }, version: 1 });

export const SESSION_BUILD_KINDS: readonly SessionBuildKind[] = ["ontology", "app", "integration", "mcp", "skill"];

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
  };
}

/** 「Kumi 助手」设置里能逐个开关的一项（按查看者自己的权限列出：看得到的才列） */
export type AssistantCatalogItem = { id: string; name: string; description: string };
export type AssistantDisabledKind = keyof AssistantSettings["disabled"];
export const ASSISTANT_DISABLED_KINDS: readonly AssistantDisabledKind[] = ["integrations", "mcps", "skills", "tools"];
export type AssistantCatalog = Record<AssistantDisabledKind, AssistantCatalogItem[]>;
/** GET / PUT /api/settings/assistant 的返回 */
export type AssistantSettingsView = { settings: AssistantSettings; catalog: AssistantCatalog; canEdit: boolean };
