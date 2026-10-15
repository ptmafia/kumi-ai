import type { Resource } from "../../../shared/types";
import { MAX_ENABLED_MCP_TOOLS, type McpToolApproval } from "../../../shared/mcp-tools.ts";
import { originOf } from "../../../shared/connection-secret.ts";
import { t } from "@/lib/i18n";
import type { ConnKind } from "./model";

/**
 * 工具与 MCP 的连接表单（spec §10.4：字段、默认值、切换联动与基线 §4 一致，另修两处——JSON 实时校验、切到无认证不提交已填的密钥）。
 * JSON 字段在表单里存原文，保存时才解析；数字、布尔照原样。
 */
export type BuiltinId = "current_time" | "calculator" | "metrics_demo";
export type AuthMode = "bearer" | "oauth" | "none";
export type ConnectionDraft = {
  name: string;
  description: string;
  url: string;
  headersText: string;
  approval: boolean;
  secret: string;
  clearSecret: boolean;
  // 只有工具用
  type: "http" | "builtin";
  builtin: BuiltinId;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  schemaText: string;
  enabled: boolean;
  // 只有 MCP 用
  auth: AuthMode;
  enabledTools: string[];
  /** 在会话里显示它的界面（MCP Apps） */
  uiEnabled: boolean;
  /** 按工具的确认方式（只有设过的项；没设 = 按服务声明，shared/mcp-tools.ts） */
  toolApproval: Record<string, McpToolApproval>;
};
export type ConnField = "name" | "description" | "url" | "headersText" | "schemaText";
export type ConnErrors = Partial<Record<ConnField, string>>;

export const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
/** 单个 MCP 服务最多勾选的工具数：与服务端 mcpSchema 共用 shared/mcp-tools.ts */
export const MAX_ENABLED_TOOLS = MAX_ENABLED_MCP_TOOLS;
const pretty = (v: unknown) => JSON.stringify(v, null, 2);

/** 新建工具时的参数定义（旧 Resources.tsx 的 toolDefaults）。 */
export const DEFAULT_TOOL_SCHEMA = { type: "object", properties: { query: { type: "string", description: t("查询内容") } }, required: ["query"] };
/** 切到内置工具时重置成的 schema（旧 ConnectionForm 的写法：切回 HTTP 时不恢复）。 */
const BUILTIN_RESET_SCHEMA = { type: "object", properties: {}, additionalProperties: false };
/** 选中某个内置能力时预设的 schema。 */
export const BUILTIN_SCHEMAS: Record<BuiltinId, object> = {
  current_time: { type: "object", properties: {} },
  calculator: {
    type: "object",
    properties: {
      operation: { type: "string", enum: ["add", "subtract", "multiply", "divide", "rate", "change"] },
      a: { type: "number" },
      b: { type: "number" },
    },
    required: ["operation", "a", "b"],
  },
  metrics_demo: { type: "object", properties: { period: { type: "string" } } },
};
export const BUILTIN_LABEL: Record<BuiltinId, string> = {
  current_time: t("当前时间"),
  calculator: t("指标计算器"),
  metrics_demo: t("示例营销指标（固定演示数据）"),
};

export function draftFromResource(kind: ConnKind, r: Resource | null): ConnectionDraft {
  const d = r?.data ?? {};
  return {
    name: r?.name ?? "",
    description: d.description ?? "",
    url: d.url ?? "",
    headersText: pretty(d.headers ?? {}),
    approval: d.approval ?? true,
    secret: "",
    clearSecret: false,
    type: d.type === "builtin" ? "builtin" : "http",
    builtin: (d.builtin as BuiltinId) ?? "current_time",
    method: d.method ?? "POST",
    schemaText: pretty(d.schema ?? (kind === "tool" ? DEFAULT_TOOL_SCHEMA : {})),
    enabled: d.enabled ?? true,
    uiEnabled: d.uiEnabled === true,
    auth: d.auth === "oauth" || d.auth === "none" ? d.auth : "bearer",
    enabledTools: [...(d.enabledTools ?? [])],
    toolApproval: { ...(d.toolApproval ?? {}) },
  };
}

/**
 * 切换工具类型：切到内置时选中「当前时间」并重置 schema；切回 HTTP 时 schema 不恢复（基线 §4）。
 * 同时清掉这次填的密钥和「移除」勾选（F4）：内置工具没有密钥栏，草稿里残留的值不该在保存时悄悄生效
 * （toConnectionPayload 的 secretAllowed 也会按 type==="http" 兜底，这里是第一道防线）。
 */
export function withType(d: ConnectionDraft, type: ConnectionDraft["type"]): ConnectionDraft {
  if (type === d.type) return d;
  return type === "builtin"
    ? { ...d, type, builtin: "current_time", schemaText: pretty(BUILTIN_RESET_SCHEMA), secret: "", clearSecret: false }
    : { ...d, type };
}
export function withBuiltin(d: ConnectionDraft, builtin: BuiltinId): ConnectionDraft {
  return { ...d, builtin, schemaText: pretty(BUILTIN_SCHEMAS[builtin]) };
}
/** 切换认证方式：离开 Bearer 时清掉这次填的密钥和"移除"勾选（spec §10.4 顺手修的第二处）。 */
export function withAuth(d: ConnectionDraft, auth: AuthMode): ConnectionDraft {
  return auth === "bearer" ? { ...d, auth } : { ...d, auth, secret: "", clearSecret: false };
}
/**
 * 已保存的密钥在这次保存之后还在不在（服务端的归属规则，server/api.ts:527-535，m3-facts §3.2）：
 * OAuth 的 secret 列里放的是授权凭证，不是 Bearer Token——从 OAuth 切走、或者切到 OAuth，保存时服务端都会清掉它。
 * 表单据此决定"留空保持不变""移除已保存的密钥"要不要出现，并在认证方式下面提醒一句。
 */
export function savedSecretAfterSave(
  kind: ConnKind,
  saved: Pick<Resource, "data" | "hasSecret"> | null,
  auth: AuthMode,
  url?: string,
): { keepsSecret: boolean; note: string | null } {
  const had = !!saved?.hasSecret;
  if (!saved) return { keepsSecret: had, note: null };
  // 服务地址换了来源（协议 / 域名 / 端口）：服务端保存时清掉原来的密钥与授权（shared/connection-secret.ts，MCP 与 HTTP 工具同一判定），凭据不跟着去别的服务
  if (url !== undefined && had && originOf(url) !== originOf(saved.data?.url))
    return { keepsSecret: false, note: kind === "mcp" && auth === "oauth" ? t("换了服务地址：原来的授权会在保存时清除，保存后请重新授权。") : t("换了服务地址：原来的密钥会在保存时清除，请为新地址填写密钥。") };
  if (kind !== "mcp") return { keepsSecret: had, note: null };
  const was = saved.data?.auth;
  if (was === "oauth" && auth !== "oauth")
    return {
      keepsSecret: false,
      note: auth === "bearer" ? t("从 OAuth 切换过来：原来的授权凭据会在保存时清除，请填写新的 Token。") : t("从 OAuth 切换过来：原来的授权凭据会在保存时清除。"),
    };
  if (was !== "oauth" && auth === "oauth") return { keepsSecret: false, note: had ? t("切到 OAuth 后，已保存的 Bearer Token 会在保存时清除。") : null };
  return { keepsSecret: had, note: null };
}
/** 勾选"移除已保存的密钥"时清掉这次填的新值：两者不能同时生效。 */
export function withClearSecret(d: ConnectionDraft, clearSecret: boolean): ConnectionDraft {
  return { ...d, clearSecret, secret: clearSecret ? "" : d.secret };
}
/** 设一个工具的确认方式；null = 回到按服务声明 */
export function setToolApproval(d: ConnectionDraft, name: string, v: McpToolApproval | null): ConnectionDraft {
  const { [name]: _old, ...rest } = d.toolApproval;
  return { ...d, toolApproval: v ? { ...rest, [name]: v } : rest };
}
export function toggleTool(d: ConnectionDraft, name: string): ConnectionDraft {
  return { ...d, enabledTools: d.enabledTools.includes(name) ? d.enabledTools.filter((n) => n !== name) : [...d.enabledTools, name] };
}
/**
 * 「全选 / 全不选」（作用于当前搜索结果，names 由列表给出）：全选按列表顺序补到上限为止，已勾的不动；全不选只取消这些。
 */
export function setToolsEnabled(d: ConnectionDraft, names: string[], on: boolean): ConnectionDraft {
  if (!on) {
    const drop = new Set(names);
    return { ...d, enabledTools: d.enabledTools.filter((n) => !drop.has(n)) };
  }
  const next = [...d.enabledTools];
  for (const n of names) {
    if (next.length >= MAX_ENABLED_TOOLS) break;
    if (!next.includes(n)) next.push(n);
  }
  return { ...d, enabledTools: next };
}

const SENSITIVE = /authorization|token|secret|api.?key|password/i;
const RESERVED = ["host", "cookie", "connection", "content-length", "transfer-encoding"];
const NOT_JSON = t("不是有效的 JSON：检查引号、逗号和括号是否成对");
const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** 额外请求头：空白视为 {}；规则与服务端 safeHeaders、敏感字段拦截一致，提前在表单里说清楚。 */
export function parseHeaders(text: string): { value: Record<string, string> } | { error: string } {
  if (!text.trim()) return { value: {} };
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return { error: NOT_JSON };
  }
  if (!isPlainObject(v)) return { error: t('请求头要写成 JSON 对象，例如 {example}', { example: '{"X-Team": "growth"}' }) };
  for (const [k, val] of Object.entries(v)) {
    if (!/^[a-zA-Z0-9-]+$/.test(k)) return { error: t("请求头名「{name}」只能包含字母、数字和连字符", { name: k }) };
    if (RESERVED.includes(k.toLowerCase())) return { error: t("「{name}」由系统设置，不能自定义", { name: k }) };
    if (SENSITIVE.test(k)) return { error: t("「{name}」像是认证信息，请填到上面的密钥栏，不要放进请求头", { name: k }) };
    if (typeof val !== "string") return { error: t("请求头「{name}」的值要用引号写成字符串", { name: k }) };
    if (/[\r\n]/.test(val)) return { error: t("请求头「{name}」的值不能换行", { name: k }) };
  }
  return { value: v as Record<string, string> };
}

/** 参数定义：必须是 JSON 对象，根类型为 object（服务端 validateResource 的规则）。 */
export function parseSchema(text: string): { value: Record<string, unknown> } | { error: string } {
  if (!text.trim()) return { error: t("请填写参数定义") };
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return { error: NOT_JSON };
  }
  if (!isPlainObject(v)) return { error: t("参数定义要写成 JSON 对象") };
  if (v.type !== "object") return { error: t('参数定义的根类型必须是 object（"type": "object"）') };
  return { value: v };
}

const needsUrl = (kind: ConnKind, d: ConnectionDraft) => kind === "mcp" || d.type === "http";

export function validateConnection(kind: ConnKind, d: ConnectionDraft): ConnErrors {
  const e: ConnErrors = {};
  if (!d.name.trim()) e.name = t("请输入名称");
  else if (d.name.trim().length > 80) e.name = t("名称最多 80 个字");
  if (kind === "tool" && !d.description.trim()) e.description = t("请描述用途：Agent 靠它判断什么时候调用这个工具");
  else if (d.description.length > 1000) e.description = t("描述最多 1000 个字");
  if (needsUrl(kind, d)) {
    const url = d.url.trim();
    if (!url) e.url = t("请输入 URL");
    else if (!/^https?:\/\//i.test(url)) e.url = t("URL 要以 http:// 或 https:// 开头");
    else if (url.length > 2048) e.url = t("URL 最多 2048 个字符");
  }
  if (needsUrl(kind, d)) {
    const h = parseHeaders(d.headersText);
    if ("error" in h) e.headersText = h.error;
  }
  if (kind === "tool") {
    const s = parseSchema(d.schemaText);
    if ("error" in s) e.schemaText = s.error;
  }
  return e;
}

/** 表单有没有改动：新建时和默认值比，编辑时和打开时比。 */
export const isDraftDirty = (a: ConnectionDraft, b: ConnectionDraft) => JSON.stringify(a) !== JSON.stringify(b);

/**
 * 能不能提交（F1，评审 Important）：抽屉没有打开（包括已经开始播放退场动画，F5）、只读、正在保存、
 * 或已有资源但没有改动时，按 Enter 或点「保存」都不该发起请求——按 Enter 会隐式提交表单，只读抽屉照样
 * 会发出 PUT，被服务端 403 拒绝；新建资源保存成功、抽屉正在关闭的那 180ms 里，第二次 Enter 不该再发一次 POST
 * （open 必须显式为 true 才能提交——新建资源没有 dirty 可比，光靠 hasResource 挡不住已保存后仍在动画中的重复提交）。
 * 这条连接在别处被删掉了（终审 I1，照记忆抽屉的 canSubmitMemory）：抽屉留着草稿，但不管有没有改动都不能再提交。
 * ConnectionDrawer 的 onSubmit 和底部「保存」按钮的 disabled 共用这个判断。
 */
export function canSubmitConnection(state: { deletedElsewhere: boolean; readOnly: boolean; busy: boolean; open: boolean; hasResource: boolean; dirty: boolean }): boolean {
  return state.open && !state.deletedElsewhere && !state.readOnly && !state.busy && (!state.hasResource || state.dirty);
}

/**
 * 保存请求体。只在 validateConnection 没有错误时调用。
 * 密钥（spec §17 第 9 条）：留空表示保持不变；勾了"移除已保存的密钥"发空串；OAuth 的凭证归授权流程所有，不发；
 * 无认证时这次填的密钥不发（withAuth 已经清掉，这里再兜一次），已保存的密钥原样保留（裁定 M3-11）。
 * 工具切到内置后不提交密钥（F4：secretAllowed 按 type==="http" 判断，withType 已经清了草稿，这里再兜一次）。
 */
export function toConnectionPayload(kind: ConnKind, d: ConnectionDraft, original: Resource | null, o: { skillId?: string } = {}) {
  // 工具附带在技能下（一致性审查附录 A-10）：新建时记下所属技能，编辑时保留原来的
  const skillId = o.skillId || (original?.data?.skillId as string | undefined);
  // 请求头始终尝试解析当前草稿值（不再按 needsUrl 门控）：工具切到内置后 url/headers 字段虽然隐藏，
  // 但草稿里的值要原样保留并提交，切回 HTTP 时才不丢数据（F4，与旧 ConnectionForm 行为一致）。
  // 解析失败（理论上不会发生：可见时已经过 validateConnection 校验）时退回 {}，不让保存崩溃。
  const parsedHeaders = parseHeaders(d.headersText);
  const headers = "value" in parsedHeaders ? parsedHeaders.value : {};
  const data =
    kind === "tool"
      ? {
          description: d.description.trim(),
          type: d.type,
          ...(d.type === "builtin" ? { builtin: d.builtin } : {}),
          url: d.url.trim(),
          method: d.method,
          schema: (parseSchema(d.schemaText) as { value: Record<string, unknown> }).value,
          headers,
          approval: d.approval,
          enabled: d.enabled,
          ...(skillId ? { skillId } : {}),
        }
      : {
          url: d.url.trim(),
          auth: d.auth,
          description: d.description.trim(),
          headers,
          approval: d.approval,
          enabledTools: d.enabledTools,
          toolApproval: d.toolApproval,
          uiEnabled: d.uiEnabled,
          ...(original?.data?.lastChecked ? { lastChecked: original.data.lastChecked } : {}),
        };
  const secretAllowed = kind === "tool" ? d.type === "http" : d.auth === "bearer";
  const secret = !secretAllowed ? undefined : d.clearSecret ? "" : d.secret.trim() ? d.secret.trim() : undefined;
  return { kind, name: d.name.trim(), data, ...(secret !== undefined ? { secret } : {}) };
}
