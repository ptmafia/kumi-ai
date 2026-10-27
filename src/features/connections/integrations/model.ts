/**
 * 「连接与能力 → 系统集成」的纯逻辑（docs/superpowers/specs/2026-10-07-integrations-design.md §5）：
 * 列表的状态标签与搜索、连接状态、凭据表单的字段（随认证方式与凭据范围变化）、动作参数、试调用的参数预填与解析。
 * 凭据只经 PUT /integrations/:id/credentials 写入，这里不保存、也不回显任何凭据。
 */
import type { CredentialEnvelope, IntegrationAction, IntegrationConfig, Resource } from "../../../../shared/types";
import type { Pill } from "@/components/ResourceRow";
import { integrationTags } from "@/features/agents/capabilities";
import { localeTag, t } from "@/lib/i18n";
import { formatTime } from "@/lib/format";

export type CredentialScope = IntegrationConfig["credentialScope"];
/** GET /integrations/:id/connection 与 GET /integrations/connections 的一项（server/integrations/credentials.ts） */
export type Connection = {
  connected: boolean;
  scope: CredentialScope;
  expiresAt?: number;
  needsReauth?: boolean;
  /** 只有单个接口、OAuth 集成才有：要在平台登记的回调地址（服务端按实际使用的地址给） */
  redirectUri?: string;
  /** OAuth 集成还没登记 Client ID（K-02）：所有者完成设置之前谁都连不上 */
  setupRequired?: boolean;
  /** 最近一次成功取数（毫秒；列表接口 GET /integrations/connections 才带，server/integrations/usage.ts） */
  lastUsedAt?: number;
  /** 定义里声明的每个额外请求头填了没有（只有是否，值永不返回） */
  headers?: Record<string, boolean>;
  /** 声明了额外请求头时才有：主认证（授权 / Token / AWS Key）本身齐了没有；connected 还要求必填请求头都填了 */
  authorized?: boolean;
  /** 用 Kumi 的平台应用授权（托管，server/integrations/hosted.ts）：不用登记 OAuth 应用，所有者点「授权」就好 */
  hosted?: boolean;
  /** 现在用的是自带的 OAuth 应用，但可以改回用 Kumi 的应用 */
  hostedAvailable?: boolean;
};
export type ConnectionMap = Record<string, Connection>;

/**
 * OAuth 集成的分步设置（K-02）：① 在平台创建 OAuth 应用 ② 所有者填 Client ID 与 Client Secret ③ 授权 / 每个人连接自己的账号。
 * 平台那边做没做完无从得知：登记了 Client ID 就当前两步完成；第三步看当前用户（或工作空间）连上没有。
 */
export function oauthSteps(r: Pick<Resource, "data">, c: Partial<Connection> | undefined): { app: boolean; credentials: boolean; connect: boolean; current: "app" | "credentials" | "connect" | null } {
  const registered = !!configOf(r).auth?.oauth?.clientId;
  // 第三步只看授权本身（额外请求头在下面单独一节，没填完不该让「授权」看起来没做）
  const connect = registered && !!(c?.authorized ?? c?.connected);
  return { app: registered, credentials: registered, connect, current: !registered ? "app" : !connect ? "connect" : null };
}
/** OAuth2 用客户端凭据（client_credentials）换 token：没有授权页，所有者填好 Client ID 与 Client Secret 即可（令牌由服务端自动获取、续期） */
export const isClientCredentials = (r: Pick<Resource, "data">) => configOf(r).auth?.type === "oauth2" && configOf(r).auth?.oauth?.grantType === "client_credentials";

/**
 * 客户端凭据的分步设置：① 在平台创建应用（登记了 Client ID 就算完成）② 填 Client ID 与 Client Secret——服务端用它们换到令牌
 * （连接状态 connected）才算完成；令牌地址拒绝（needsReauth）停在这一步。
 */
export function clientCredentialsSteps(r: Pick<Resource, "data">, c: Partial<Connection> | undefined): { app: boolean; credentials: boolean; current: "app" | "credentials" | null } {
  const registered = !!configOf(r).auth?.oauth?.clientId;
  const credentials = registered && !c?.needsReauth && !!(c?.authorized ?? c?.connected);
  return { app: registered, credentials, current: !registered ? "app" : !credentials ? "credentials" : null };
}
/** 连接状态：还没查到（loading）时不显示 */
export type ConnectionState = "connected" | "disconnected" | "reauth" | "unknown";

export const configOf = (r: Pick<Resource, "data">): Partial<IntegrationConfig> => (r.data ?? {}) as Partial<IntegrationConfig>;

export function connectionState(c: Connection | undefined): ConnectionState {
  if (!c) return "unknown";
  if (c.needsReauth) return "reauth";
  return c.connected ? "connected" : "disconnected";
}

/** 连接状态的标签；每个人凭据写「我的…」，免得以为是全空间的状态。客户端凭据没有授权这一步：令牌地址拒绝时写「凭据无效」 */
export function connectionPill(c: Connection | undefined, r?: Pick<Resource, "data">): Pill | null {
  const s = connectionState(c);
  if (s === "unknown") return null;
  if (s === "reauth") return { tone: "warn", icon: "alert", label: c?.hosted && r && isClientCredentials(r) ? t("需要重新安装") : r && isClientCredentials(r) ? t("凭据无效") : t("需要重新授权") };
  const mine = c!.scope === "user";
  return s === "connected"
    ? { tone: "ok", icon: "check", label: mine ? t("你已连接") : t("已连接") }
    : { tone: "neutral", icon: "slash", label: mine ? t("你未连接") : t("未连接") };
}

/**
 * 列表卡片的标签（乔布斯评审 P2-9）：只留人话——还是草稿时写「草稿」，再加连接状态（取到时）。
 * 「已发布」、认证方式（Bearer Token / API Key）、动作数、slug、API 版本都收进详情抽屉。
 */
export function integrationPills(r: Pick<Resource, "data">, c: Connection | undefined): Pill[] {
  const tag = integrationTags(r);
  const conn = connectionPill(c, r);
  return [...(tag.draft ? [{ tone: "neutral" as const, icon: "clock" as const, label: tag.statusLabel }] : []), ...(conn ? [conn] : [])];
}

/**
 * 卡片右侧（乔布斯评审 P2-9）：最近一次成功取数（server/integrations/usage.ts）。今天只写时刻，更早的写日期与时刻；
 * 从没取过写「还没取过数」；连接状态还没取到时不写。不再按绑定的 Agent 数写「未使用」——Kumi 与本体取数从不绑定集成。
 */
export function integrationUsageText(c: Connection | undefined, now = Date.now()): string | undefined {
  if (!c) return undefined;
  if (!c.lastUsedAt) return t("还没取过数");
  const d = new Date(c.lastUsedAt);
  const n = new Date(now);
  const sameDay = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
  const time = sameDay ? d.toLocaleTimeString(localeTag(), { hour: "2-digit", minute: "2-digit", hour12: false }) : formatTime(c.lastUsedAt, now);
  return t("最近一次取数 {time}", { time });
}

/** 搜索：名称、slug、说明，不分大小写 */
export function filterIntegrations<T extends Pick<Resource, "name" | "data">>(list: T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return list;
  return list.filter((r) => {
    const d = configOf(r);
    return `${r.name} ${d.slug ?? ""} ${d.description ?? ""}`.toLowerCase().includes(q);
  });
}

/** 列表行的主操作：没连接（且需要连接的人能连）时「连接」，其余「查看」 */
export function primaryIntegrationAction(r: Pick<Resource, "data">, c: Connection | undefined, owner: boolean): "connect" | "open" {
  const s = connectionState(c);
  if (s !== "disconnected" && s !== "reauth") return "open";
  // 全空间凭据只有所有者能填；每个人凭据人人都能连自己的
  return c!.scope === "user" || owner ? "connect" : "open";
}

/** 连接状态合并：批量结果里没有的（刚建的、没查到的）保留原来的；单个接口拿到的覆盖进去 */
export function mergeConnections(prev: ConnectionMap, next: ConnectionMap): ConnectionMap {
  return { ...prev, ...next };
}

// ---- 凭据表单 ----------------------------------------------------------------

export type CredentialField = "apiKey" | "token" | "username" | "password" | "clientSecret" | "accessKeyId" | "secretAccessKey" | "sessionToken";
/** AWS SigV4 的三个字段放进信封的 aws 对象里 */
const AWS_FIELDS: CredentialField[] = ["accessKeyId", "secretAccessKey", "sessionToken"];
export const CREDENTIAL_LABEL: Record<CredentialField, () => string> = {
  apiKey: () => "API Key",
  token: () => "Token",
  username: () => t("用户名"),
  password: () => t("密码"),
  clientSecret: () => "Client Secret",
  accessKeyId: () => "Access Key ID",
  secretAccessKey: () => "Secret Access Key",
  sessionToken: () => t("Session Token（可选）"),
};
/**
 * 每个凭据输入框下面的一句「这是什么、去哪里拿」（设置清晰度走查 C-06）：技术名词留在标签里（要和平台后台的叫法对得上），
 * 说明用大白话。{name} 是集成名。
 */
export const CREDENTIAL_HELP: Record<CredentialField, (name: string) => string> = {
  apiKey: (name) => t("在「{name}」后台的 API 或开发者设置里生成的密钥。", { name }),
  token: (name) => t("「{name}」给的访问令牌（不是登录密码），通常在后台的 API 或开发者设置里生成。", { name }),
  username: (name) => t("登录「{name}」接口用的用户名；有的平台把 API Key 填在这里、密码留空。", { name }),
  password: () => t("与用户名配套的密码；平台说明不需要时可以留空。"),
  clientSecret: () => t("平台给的 Client Secret，与 Client ID 一起在平台的开发者后台拿到。"),
  accessKeyId: () => t("AWS 控制台 → IAM → 用户 → 安全凭据里创建的访问密钥 ID；这个用户要有下面所写服务的权限。"),
  secretAccessKey: () => t("与访问密钥 ID 一起生成的密钥，只在创建时显示一次。"),
  sessionToken: () => t("只有临时凭据才需要；长期的访问密钥留空。"),
};
/** 不是密码框的字段（明文输入） */
export const PLAIN_FIELDS: CredentialField[] = ["username", "accessKeyId"];

/**
 * 一个范围的凭据表单该有哪些输入框：
 * - workspace 范围（所有者填）：凭据是全空间的 → 按认证方式；OAuth 只填 Client Secret（令牌靠「授权」拿）；
 *   凭据是每个人的 → 全空间只放 OAuth 的 Client Secret（属于集成本身），其他认证方式没有全空间表单。
 * - user 范围（每个人填自己的）：按认证方式；OAuth 不填表单，走「授权」。
 */
export function credentialFields(auth: IntegrationConfig["auth"]["type"] | undefined, credentialScope: CredentialScope, formScope: CredentialScope): CredentialField[] {
  if (formScope === "workspace" && credentialScope === "user") return auth === "oauth2" ? ["clientSecret"] : [];
  switch (auth) {
    case "api_key":
      return ["apiKey"];
    case "bearer":
      return ["token"];
    case "basic":
      return ["username", "password"];
    case "oauth2":
      return formScope === "workspace" ? ["clientSecret"] : [];
    case "aws_sigv4":
      return AWS_FIELDS;
    default:
      return [];
  }
}

/** 必填的字段：Basic 的密码可以空（有的平台把 Key 当用户名、密码留空），OAuth 公开客户端可以没有 Client Secret，AWS 长期凭据没有 Session Token */
export const requiredFields = (fields: CredentialField[]): CredentialField[] => fields.filter((f) => f !== "password" && f !== "clientSecret" && f !== "sessionToken");

export function canSaveCredentials(fields: CredentialField[], values: Partial<Record<CredentialField, string>>): boolean {
  if (!fields.length) return false;
  const required = requiredFields(fields);
  if (required.length) return required.every((f) => !!values[f]?.trim());
  return fields.some((f) => !!values[f]?.trim());
}

/** 表单 → 凭据信封：只带这张表单的字段、去掉空的；密钥两头的空白去掉（粘贴时常带换行） */
export function credentialEnvelope(fields: CredentialField[], values: Partial<Record<CredentialField, string>>): CredentialEnvelope {
  const out: CredentialEnvelope = {};
  const aws: Record<string, string> = {};
  for (const f of fields) {
    const v = values[f]?.trim();
    if (!v) continue;
    if (AWS_FIELDS.includes(f)) aws[f] = v;
    else (out as Record<string, string>)[f] = v;
  }
  if (Object.keys(aws).length) out.aws = aws as NonNullable<CredentialEnvelope["aws"]>;
  return out;
}

// ---- 额外请求头 ----------------------------------------------------------------

export type SecretHeaderRow = { name: string; description: string; required: boolean; scope: CredentialScope; configured: boolean | undefined; editable: boolean };

/**
 * 额外请求头的每一行：值在哪个范围（每个人凭据的集成里 shared 的头属于集成本身，在工作空间凭据里）、填了没有（连接状态给的）、
 * 当前用户能不能填（工作空间范围要所有者；每个人范围自己填自己的，查看者也能连自己的账号，与主凭据一致）。
 */
export function secretHeaderRows(r: Pick<Resource, "data">, c: Connection | undefined, owner: boolean): SecretHeaderRow[] {
  const d = configOf(r);
  // 托管（Kumi 的平台应用）：服务端按生效配置给出的 headers 里没有的头（Google Ads 的 developer-token）不用填，不列
  const declared = (d.secretHeaders ?? []).filter((h) => !c?.hosted || (c.headers !== undefined && h.name in c.headers));
  return declared.map((h) => {
    const scope: CredentialScope = d.credentialScope === "user" && !h.shared ? "user" : "workspace";
    return { name: h.name, description: h.description ?? "", required: h.required !== false, scope, configured: c?.headers?.[h.name], editable: scope === "user" || owner };
  });
}

/** 表单 → 按范围分组的请求头：只带填了的（去掉两头空白）；清除走单独的按钮 */
export function secretHeaderPatches(rows: SecretHeaderRow[], values: Record<string, string>): Partial<Record<CredentialScope, Record<string, string>>> {
  const out: Partial<Record<CredentialScope, Record<string, string>>> = {};
  for (const row of rows) {
    const v = values[row.name]?.trim();
    if (!row.editable || !v) continue;
    (out[row.scope] ??= {})[row.name] = v;
  }
  return out;
}

// ---- 动作与试调用 --------------------------------------------------------------

export type ActionParam = { name: string; type: string; required: boolean; description: string; location: "path" | "query" | "body" };

/** 动作的参数：input 的 properties；位置按调用引擎的规则（路径里的 {x}、query 列出的、其余 GET / DELETE 进查询串、其他进请求体） */
export function actionParams(a: Pick<IntegrationAction, "path" | "method" | "input" | "query">): ActionParam[] {
  const props = (a.input?.properties ?? {}) as Record<string, any>;
  const required = new Set<string>(Array.isArray(a.input?.required) ? a.input.required : []);
  const inPath = new Set([...(a.path ?? "").matchAll(/\{([^}]+)\}/g)].map((m) => m[1]));
  const inQuery = new Set(a.query ?? []);
  const bodyless = a.method === "GET" || a.method === "DELETE";
  return Object.entries(props).map(([name, s]) => ({
    name,
    type: Array.isArray(s?.type) ? s.type.join(" | ") : String(s?.type ?? (s?.enum ? "enum" : "any")),
    required: required.has(name) || inPath.has(name),
    description: String(s?.description ?? ""),
    location: inPath.has(name) ? "path" : inQuery.has(name) || bodyless ? "query" : "body",
  }));
}

/** 需要确认：没写 approval 时写操作需要（与运行时一致） */
export const needsApproval = (a: Pick<IntegrationAction, "approval" | "effect">) => a.approval ?? a.effect === "write";
/** 试调用前要不要先确认、用哪种说法：规则同 needsApproval（服务端同样要求 confirm: true）；写操作与「要确认的读操作」文案不同 */
export const testConfirmKind = (a: Pick<IntegrationAction, "approval" | "effect"> | undefined): "write" | "approval" | null =>
  !a || !needsApproval(a) ? null : a.effect === "write" ? "write" : "approval";

function sampleOf(schema: any): unknown {
  if (schema && "default" in schema) return schema.default;
  if (Array.isArray(schema?.enum) && schema.enum.length) return schema.enum[0];
  const type = Array.isArray(schema?.type) ? schema.type[0] : schema?.type;
  switch (type) {
    case "number":
    case "integer":
      return 0;
    case "boolean":
      return false;
    case "array":
      return [];
    case "object":
      return {};
    default:
      return "";
  }
}

/** 试调用的参数预填：必填参数（含路径参数）按类型给个空值，其余不填 */
export function inputTemplate(a: Pick<IntegrationAction, "path" | "method" | "input" | "query">): string {
  const props = (a.input?.properties ?? {}) as Record<string, any>;
  const out: Record<string, unknown> = {};
  for (const p of actionParams(a)) if (p.required) out[p.name] = sampleOf(props[p.name]);
  return JSON.stringify(out, null, 2);
}

/** 试调用的参数：必须是 JSON 对象 */
export function parseTestInput(text: string): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  if (!text.trim()) return { ok: true, value: {} };
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch (e) {
    return { ok: false, error: t("参数不是有效的 JSON：{error}", { error: (e as Error).message }) };
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return { ok: false, error: t("参数要是一个 JSON 对象") };
  return { ok: true, value: v as Record<string, unknown> };
}

/** 抽屉里可编辑的几项：名称、说明、状态；完整定义（动作、认证、地址）交给 AI */
export type BasicsDraft = { name: string; description: string; status: IntegrationConfig["status"] };
export const basicsOf = (r: Pick<Resource, "name" | "data">): BasicsDraft => ({ name: r.name, description: configOf(r).description ?? "", status: configOf(r).status === "ready" ? "ready" : "draft" });
export const basicsDirty = (a: BasicsDraft, b: BasicsDraft) => a.name !== b.name || a.description !== b.description || a.status !== b.status;
export function basicsError(d: BasicsDraft): string | null {
  if (!d.name.trim()) return t("请输入名称");
  if (d.name.trim().length > 80) return t("名称最多 80 个字");
  return null;
}

/** 当前用户对这个集成能做什么：编辑看资产权限（没有资产权限信息时按角色），删除要 manage */
export function integrationAbilities(r: Pick<Resource, "permission">, role: "owner" | "editor" | "member" | "viewer") {
  const edit = r.permission ? r.permission === "edit" || r.permission === "manage" : role === "owner" || role === "editor";
  const remove = r.permission ? r.permission === "manage" : role === "owner";
  return { edit, remove };
}

/** 「让 Kumi 完善」预填到输入框的话 */
export const refinePrompt = (r: Pick<Resource, "id" | "name">) => t("接着完善集成「{name}」（{id}）：", { name: r.name, id: r.id });

/** 凭据那一块写「这个账号拿来做什么」：按动作的读写范围（走查 8：只读集成也写「读写数据」） */
export function credentialUseLine(actions: Pick<IntegrationAction, "effect">[]): string {
  if (!actions.length) return t("所有成员的会话和应用都用这个账号调用这个集成。");
  return actions.some((a) => a.effect === "write") ? t("所有成员的会话和应用都用这个账号读写数据。") : t("所有成员的会话和应用都用这个账号读取数据（这个集成只读，不会改平台上的东西）。");
}

/** 只读集成在凭据说明后补一句：只给读权限就够（有写动作、没有动作时不写） */
export const readOnlyHint = (actions: Pick<IntegrationAction, "effect">[]): string | null =>
  actions.length && actions.every((a) => a.effect !== "write") ? t("这个集成只读：生成令牌时给只读权限就够了。") : null;

/**
 * 「复制到其他工作空间」能复制到哪些空间：调用者是所有者的、当前以外的工作空间。
 * 当前空间里不是所有者时一个都没有（服务端同样要求两边都是所有者）——菜单项只在有候选时出现。
 */
export function copyTargets<W extends { id: string; role: string }>(workspaces: W[], current: { id: string; role: string }): W[] {
  if (current.role !== "owner") return [];
  return workspaces.filter((w) => w.id !== current.id && w.role === "owner");
}

/** POST /integrations/:id/copy 的结果（server/integrations/copy.ts CopyIntegrationResult；文案服务端已按语言翻译） */
export type CopyResult = {
  id: string;
  name: string;
  slug: string;
  workspaceId: string;
  workspaceName: string;
  renamed: boolean;
  status: "draft" | "ready";
  publishProblem?: string;
  credentials: { workspace: boolean; user: boolean };
  test: { ok: boolean | null; needsAuthorization?: boolean; status?: number; action?: string; message: string; /** 调通了但列表是空的（还要人填账户） */ empty?: true };
  notes: string[];
};

/** GET /integrations/:id/copy-preview：会带走哪几类全空间凭据（只有类别）、带不带个人连接、目标要不要授权 */
export type CopyCredentialKind = "api_key" | "token" | "basic" | "client_secret" | "aws" | "headers";
export type CopyPreview = { workspace: { kinds: CopyCredentialKind[]; headers: number }; user: boolean; needsAuthorization: boolean };

/** 复制对话框里「会带走的工作空间凭据」：按类别写，额外请求头带个数；没有就是 null（不用勾选确认） */
export function copyCredentialList(p: Pick<CopyPreview, "workspace">): string | null {
  if (!p.workspace.kinds.length) return null;
  const label = (k: CopyCredentialKind) =>
    k === "api_key" ? t("API Key") : k === "token" ? t("访问令牌") : k === "basic" ? t("用户名和密码") : k === "client_secret" ? t("Client Secret") : k === "aws" ? t("AWS 访问密钥") : p.workspace.headers === 1 ? t("1 个额外请求头") : t("{n} 个额外请求头", { n: p.workspace.headers });
  return p.workspace.kinds.map(label).join(t("、"));
}

/** 复制结果的标题行：连接测试通过 / 没通过 / 没测 */
export function copyResultTone(r: Pick<CopyResult, "test">): "ok" | "warn" | "neutral" {
  // 调通了但列不出账户：还要人填，按提醒色
  return r.test.ok === true && !r.test.empty ? "ok" : r.test.ok === false || r.test.empty ? "warn" : "neutral";
}
