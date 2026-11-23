/**
 * MCP 连接当作本体来源（Ptengine 数据包；docs/ARCHITECTURE.md「平台数据包 · 走 MCP 的平台」）。
 *
 * 本体的实时取数、取样、设置候选、发布检查都按「集成标识 → 集成 → 调标准读动作」写好了（分页 / 分块 / 缓存 / 限流 / 进度 / 截断标记）。
 * 走 MCP 的平台不另起一套：把工作空间里地址对得上的 MCP 连接**在内存里**当成一个集成（mcpAsIntegration：slug = 平台建议标识，
 * actions = 发现到的工具清单，transport = "mcp"），调用时按 transport 分派——系统集成照旧 callIntegration，MCP 连接走 tools/call，
 * 结果换成同一个形状（IntegrationCallResult：status / ok / data / truncated）。
 *
 * - 认平台看 MCP 地址的主机或工具指纹（shared/ontology/standard-actions.ts mcpPlatformOf），不看连接名；
 * - 已连接：OAuth 连接拿到过令牌、bearer 连接有密钥、none 一律算（MCP 令牌全空间共用一份，存在连接的密钥里）；
 * - 读工具（数据包里的 Run-Query / List-Profiles / List-Catalog）按标准读动作算；服务没声明只读的其余工具都按写类算（本体动作绑定它们要走确认卡）；
 * - 表格形状的返回（{ columns, rows: [[…]] }）摊成 records（按列名取值，另带 _cells 与 _top：给 find 按列名找、给按天切块的来源取日期）；
 * - 返回超过单次上限（engineMaxResponseBytes）按 truncated 交回（与系统集成同一条降级）；
 * - 一次来源取数里连接只建一次（sourceCaller），用完关掉；连不上、要重新授权 → integration_not_connected（409，引导去 MCP 连接页授权）。
 *
 * Ptengine 优先走代理（设计 2026-11-19 §14、§15）：资产库里导入的 Ptengine 档案同样在内存里当成 Ptengine 集成
 * （server/integrations/ptengine/source.ts），排在 MCP 连接前面；调用按档案 id 分派到代理（用档案连接凭证），
 * 站点没导入成档案时交给工作空间里的 Ptengine MCP 连接（回退保留）。
 */
import { ApiError, resources, type Context } from "../store";
import { callIntegration, type IntegrationCallResult } from "../integrations/engine.ts";
import { msg } from "../../shared/i18n/index.ts";
import { errorStatusOf } from "../../shared/tool-error.ts";
import { isMcpPlatform, mcpPlatformOf, STANDARD_ACTIONS, STANDARD_PLATFORMS, type StandardPlatform } from "../../shared/ontology/standard-actions.ts";
import { mcpDeclaredReadOnly } from "../../shared/mcp-tools.ts";
import { isKumiReadAction, KUMI_READ_ACTIONS } from "./packs/ptengine.ts";
import type { IntegrationConfig, Resource } from "../../shared/types.ts";

export type McpTool = { name: string; description?: string; inputSchema?: Record<string, unknown>; annotations?: { readOnlyHint?: unknown; destructiveHint?: unknown } };
type McpData = { url?: string; auth?: string; tools?: McpTool[]; enabledTools?: string[]; status?: string };

/** MCP 连接的「去连接」地址（与 live.ts connectUrlOf 同一个规则：按 id 前缀分） */
export const mcpConnectUrl = (id: string) => `#/connections/mcp?id=${encodeURIComponent(id)}`;
export const isMcpId = (id: string | undefined | null) => typeof id === "string" && id.startsWith("mcp_");
/** 当成来源的 Ptengine 档案（资产 id 前缀 ptengine_profile_）：「去连接」是档案详情（重新连接） */
export const isProfileSourceId = (id: string | undefined | null) => typeof id === "string" && id.startsWith("ptengine_profile_");

export const isMcpSource = (r: { data?: { transport?: string } } | null | undefined): boolean => r?.data?.transport === "mcp";

/** 平台数据包要用的读工具（标准读动作里的 MCP 工具） */
const readToolsOf = (platform: StandardPlatform) => new Set(STANDARD_ACTIONS.filter((a) => a.platform === platform && a.method === "MCP").map((a) => a.name));

/** 一个工具在本体里算读还是写：数据包的读工具是读；其余按服务声明（readOnlyHint）——没声明的按写算 */
export function mcpToolEffect(platform: StandardPlatform, t: McpTool): "read" | "write" {
  return readToolsOf(platform).has(t.name) || mcpDeclaredReadOnly(t.annotations) ? "read" : "write";
}

/** MCP 连接当成集成（只在内存里）：识别不出平台时 null。connected 由调用方算好（OAuth 令牌在不在） */
export function mcpAsIntegration(r: Resource<McpData>, connected: boolean): (Resource<IntegrationConfig> & { connected: boolean }) | null {
  const platform = mcpPlatformOf(r.data ?? {});
  if (!platform || !isMcpPlatform(platform)) return null;
  const tools = Array.isArray(r.data?.tools) ? r.data!.tools! : [];
  const data: IntegrationConfig = {
    slug: STANDARD_PLATFORMS[platform].slug,
    description: "",
    baseUrl: String(r.data?.url ?? ""),
    auth: { type: r.data?.auth === "oauth" ? "oauth2" : r.data?.auth === "bearer" ? "bearer" : "none" },
    credentialScope: "workspace",
    headers: {},
    actions: [
      ...tools.map((t) => ({ name: t.name, title: t.name, description: t.description ?? "", method: "MCP" as never, path: "", input: (t.inputSchema ?? { type: "object", properties: {} }) as Record<string, any>, effect: mcpToolEffect(platform, t) })),
      // Kumi 自己答的读动作（落地页区块）：不在 MCP 服务的工具清单里，调用时由 sourceCaller 交给 Kumi
      ...(platform === "ptengine" ? KUMI_READ_ACTIONS.filter((a) => !tools.some((t) => t.name === a.name)) : []),
    ],
    // MCP 连接没有草稿：连接测试报错时按草稿算（发布检查、模板起步都会拦住，引导去连接页重新连接测试）
    status: r.data?.status === "error" ? "draft" : "ready",
    transport: "mcp",
  };
  return { ...r, kind: "integration", data, connected };
}

/** 这个 MCP 连接现在能不能用（OAuth 拿到过令牌、bearer 有密钥、不用认证的一律算） */
async function mcpConnected(r: Resource<McpData>): Promise<boolean> {
  const auth = r.data?.auth || "bearer";
  if (auth === "oauth") {
    const { mcpHasOAuthTokens } = await import("../oauth.ts");
    return mcpHasOAuthTokens(r.id).catch(() => false);
  }
  if (auth === "bearer") return !!r.hasSecret;
  return true;
}

/** 调用者看得到、认得出平台的 MCP 连接（当成集成）；导入的 Ptengine 档案排在最前（优先走代理） */
export async function mcpSourceIntegrations(ctx: Context): Promise<(Resource<IntegrationConfig> & { connected: boolean })[]> {
  const { profileSourceIntegrations } = await import("../integrations/ptengine/source.ts");
  const out: (Resource<IntegrationConfig> & { connected: boolean })[] = await profileSourceIntegrations(ctx);
  const list = (await resources(ctx, "mcp")) as Resource<McpData>[];
  for (const r of list) {
    if (!mcpPlatformOf(r.data ?? {})) continue;
    const x = mcpAsIntegration(r, await mcpConnected(r));
    if (x) out.push(x);
  }
  return out;
}

/** 按 id 找一个当成来源的 MCP 连接或 Ptengine 档案（看不到 / 认不出平台时 null） */
export async function mcpSourceById(ctx: Context, id: string): Promise<(Resource<IntegrationConfig> & { connected: boolean }) | null> {
  if (!isMcpId(id) && !isProfileSourceId(id)) return null;
  return (await mcpSourceIntegrations(ctx)).find((x) => x.id === id) ?? null;
}

// ---------------------------------------------------------------- 结果换形状

const TOP_MAX = 512;

/** 表格形状（{ columns: string[], rows: unknown[][] }）摊成 records：每条带列名取值、_cells（[{ name, value }]）与 _top（顶层的小字段，例如 time_range） */
export function flattenTabular(payload: unknown): unknown {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return payload;
  const p = payload as Record<string, unknown>;
  const columns = p.columns;
  const rows = p.rows;
  if (!Array.isArray(columns) || !columns.every((c) => typeof c === "string") || !Array.isArray(rows) || !rows.every(Array.isArray)) return payload;
  const top: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(p)) {
    if (k === "columns" || k === "rows" || k === "records") continue;
    if (v === null || typeof v !== "object") top[k] = v;
    else if (!Array.isArray(v) && JSON.stringify(v).length <= TOP_MAX) top[k] = v;
  }
  const cols = columns as string[];
  const records = (rows as unknown[][]).map((r) => {
    const rec: Record<string, unknown> = {};
    cols.forEach((c, i) => (rec[c] = r[i] ?? null));
    rec._cells = cols.map((c, i) => ({ name: c, value: r[i] ?? null }));
    rec._top = top;
    return rec;
  });
  return { ...p, records };
}

type CallToolLike = { content?: { type?: string; text?: string }[]; structuredContent?: unknown; isError?: boolean };

/** 工具结果里的文字（各段拼起来） */
const textOf = (r: CallToolLike) => (Array.isArray(r.content) ? r.content.filter((c) => c?.type === "text" && typeof c.text === "string").map((c) => c.text!).join("\n") : "");

/**
 * 工具报错的 HTTP 状态：先读结构化的状态 / 错误码（structuredContent 或错误 JSON 里的 status / code，审计 #149——
 * 本地化的报错「권한이 없습니다」带着 403 就按 403），没有码才按文字猜（凭据 / 权限 → 403；限流 → 429；其余 400）。
 */
function errorStatus(text: string, structured?: unknown): number {
  let parsed: unknown = null;
  try {
    parsed = /^\s*[[{]/.test(text) ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  const coded = errorStatusOf(structured) ?? errorStatusOf(parsed);
  if (coded !== null) return coded;
  // i18n-ignore：结构 · 没有错误码时的兜底（英文平台的固定说法）；没命中按 400，不提示重新授权
  if (/\b(401|403)\b|unauthori[sz]ed|forbidden|permission|scope|not enabled|access/i.test(text)) return 403;
  // i18n-ignore：结构 · 同上（限流的英文固定说法）；没命中按 400
  if (/\b429\b|rate.?limit|too many/i.test(text)) return 429;
  // i18n-ignore：结构 · 同上（平台故障的英文固定说法）；没命中按 400
  if (/\b5\d\d\b|internal error|timeout|timed out|unavailable/i.test(text)) return 503;
  return 400;
}

/** MCP 工具结果 → 集成调用结果（结构化内容优先；文字是 JSON 就解析；表格摊成 records） */
export function toCallResult(r: CallToolLike, maxBytes: number): IntegrationCallResult {
  const text = textOf(r);
  const size = Buffer.byteLength(text) + (r.structuredContent ? Buffer.byteLength(JSON.stringify(r.structuredContent)) : 0);
  if (size > maxBytes) return { status: 200, ok: true, data: null, truncated: true };
  if (r.isError) return { status: errorStatus(text, r.structuredContent), ok: false, data: { error: { message: text.slice(0, 500) } }, truncated: false };
  let payload: unknown = r.structuredContent;
  if (payload === undefined || payload === null) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = { text };
    }
  }
  return { status: 200, ok: true, data: flattenTabular(payload), truncated: false };
}

// ---------------------------------------------------------------- 调用

export type SourceCallOptions = { signal?: AbortSignal; maxBytes?: number; timeoutMs?: number };
export type SourceCaller = { call: (action: string, input: Record<string, unknown>, o: SourceCallOptions) => Promise<IntegrationCallResult>; close: () => Promise<void> };

const notConnected = (integ: Resource<IntegrationConfig>, reauth = false): never => {
  throw new ApiError(409, reauth ? msg("MCP 连接「{name}」的授权过期了：在 MCP 连接页重新授权后再试") : msg("还没有授权 MCP 连接「{name}」：在 MCP 连接页点「授权」后再试"), { params: { name: integ.name }, code: "integration_not_connected" });
};

/**
 * 一个来源的调用方：系统集成照旧 callIntegration；MCP 连接第一次调用时连上（握手 + 列工具，一次），同一次取数里的各块共用，close() 关掉。
 * 只调这个连接工具清单里有的工具（与集成「没有这个动作」同一个错误）。
 */
export function sourceCaller(ctx: Context, integ: Resource<IntegrationConfig>): SourceCaller {
  const inner = platformCaller(ctx, integ);
  if (integ.data.slug !== STANDARD_PLATFORMS.ptengine.slug) return inner;
  // Kumi 自己答的 Ptengine 读动作（落地页区块）：不经档案 / MCP，按调用者权限在 Kumi 里答
  return {
    async call(action, input, o) {
      if (!isKumiReadAction(action)) return inner.call(action, input, o);
      const { callKumiAction } = await import("../integrations/ptengine/source.ts");
      return callKumiAction(ctx, action, input, o);
    },
    close: () => inner.close(),
  };
}

function platformCaller(ctx: Context, integ: Resource<IntegrationConfig>): SourceCaller {
  if (!isMcpSource(integ)) return { call: (action, input, o) => callIntegration(ctx, integ, action, input, o), close: async () => {} };
  if (isProfileSourceId(integ.id)) {
    // 导入的 Ptengine 档案：走代理；站点没导入时回退到工作空间里的 Ptengine MCP 连接（有的话）
    let fallback: Resource<IntegrationConfig> | null | undefined;
    const fb = () => (fallback ? sourceCaller(ctx, fallback) : null);
    const pending = (async () => {
      const list = (await resources(ctx, "mcp")) as Resource<McpData>[];
      for (const r of list) {
        if (mcpPlatformOf(r.data ?? {}) !== "ptengine") continue;
        const x = mcpAsIntegration(r, await mcpConnected(r));
        if (x) return x;
      }
      return null;
    })();
    let inner: ReturnType<typeof import("../integrations/ptengine/source.ts").profileSourceCaller> | null = null;
    return {
      async call(action, input, o) {
        fallback ??= await pending;
        if (!inner) inner = (await import("../integrations/ptengine/source.ts")).profileSourceCaller(ctx, integ, fb);
        return inner.call(action, input, o);
      },
      async close() {
        await inner?.close();
      },
    };
  }
  type Conn = Awaited<ReturnType<typeof import("../mcp.ts").connectMcp>>;
  let pending: Promise<Conn> | null = null;
  let conn: Conn | null = null;
  const open = (signal?: AbortSignal) => {
    pending ??= (async () => {
      const { connectMcp } = await import("../mcp.ts");
      try {
        conn = await connectMcp(ctx, integ.id, signal);
        return conn;
      } catch (e) {
        pending = null;
        throw mapConnectError(integ, e);
      }
    })();
    return pending;
  };
  return {
    async call(action, input, o) {
      if (!integ.data.actions?.some((a) => a.name === action)) throw new ApiError(404, msg("集成「{name}」没有动作「{action}」"), { params: { name: integ.name, action }, code: "action_missing" });
      const c = await open(o.signal);
      try {
        const r = await c.callTool({ name: action, arguments: input }, { signal: o.signal, timeout: o.timeoutMs && o.timeoutMs > 0 ? Math.ceil(o.timeoutMs) : 30_000 }, { idempotent: integ.data.actions.find((a) => a.name === action)?.effect === "read" });
        return toCallResult(r as CallToolLike, o.maxBytes ?? Number.MAX_SAFE_INTEGER);
      } catch (e) {
        if (o.signal?.aborted) throw e;
        throw mapCallError(integ, e);
      }
    },
    async close() {
      const c = conn ?? (pending ? await pending.catch(() => null) : null);
      await c?.close().catch(() => undefined);
    },
  };
}

/** 一次性调一个工具（取样、设置候选这类只调一次的） */
export async function callSource(ctx: Context, integ: Resource<IntegrationConfig>, action: string, input: Record<string, unknown>, o: SourceCallOptions = {}): Promise<IntegrationCallResult> {
  const c = sourceCaller(ctx, integ);
  try {
    return await c.call(action, input, o);
  } finally {
    await c.close();
  }
}

const statusOf = (e: unknown): number | undefined => {
  const s = (e as { status?: unknown })?.status;
  return typeof s === "number" ? s : undefined;
};

function mapConnectError(integ: Resource<IntegrationConfig>, e: unknown): unknown {
  if (e instanceof ApiError && /重新授权|授权/.test(e.source ?? e.message)) return notConnected(integ, true);
  const s = statusOf(e);
  if (s === 401 || s === 403) return notConnected(integ, true);
  if (e instanceof ApiError) return e;
  return new ApiError(502, msg("连不上 MCP 连接「{name}」，稍后再试"), { params: { name: integ.name }, code: "mcp_unreachable" });
}

function mapCallError(integ: Resource<IntegrationConfig>, e: unknown): unknown {
  if (e instanceof ApiError) return e;
  const s = statusOf(e);
  if (s === 401 || s === 403) return notConnected(integ, true);
  const name = (e as { name?: unknown })?.name;
  if (name === "McpTimeoutError") return new ApiError(504, msg("「{name}」这次没有在时限内返回"), { params: { name: integ.name }, code: "mcp_timeout" });
  return new ApiError(502, msg("连不上 MCP 连接「{name}」，稍后再试"), { params: { name: integ.name }, code: "mcp_unreachable" });
}
