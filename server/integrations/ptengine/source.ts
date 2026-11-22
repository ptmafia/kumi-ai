// 导入的 Ptengine 档案当作本体来源（设计 §14「接进已有能力」、§15.1「本体：档案是数据源」）。
//
// 本体的实时取数、取样、设置候选、发布检查都按「集成 → 调标准读动作」写好了；走 MCP 的平台由 server/ontology/mcp-source.ts 在内存里
// 当成集成。导入的档案同样在内存里当成一个 Ptengine 集成（slug ptengine、动作就是数据包要用的 Run-Query / List-Profiles / List-Catalog，
// 全是读），排在 MCP 连接前面——本体的 Ptengine 数据源优先走代理，没导入档案时照旧用 MCP 连接（回退保留）。
// 三个动作换成 Ptengine 后端的接口（与 MCP 服务内部用的是同一套，backend open-api-mcp/query-registry）：
//   Run-Query { queryType, params, profileId } → POST /api/v1/data-query { profile_id, scenario, params }，结果取 results[0]（去掉 sql）；
//   List-Catalog { kind, profileId, params }   → POST /api/v1/data-query/catalog；
//   List-Profiles                               → 调用者在 Kumi 里看得到的档案（不是 Ptengine 账号下的全部：权限在 Kumi）。
// 按参数里的 profileId（sid）找调用者看得到的那个档案、用它的连接凭证去取；没导入过这个 sid 时，有 MCP 连接就交给 MCP，没有就说清楚。
import { ApiError, type Context } from "../../store";
import { STANDARD_PLATFORMS } from "../../../shared/ontology/standard-actions.ts";
import { msg } from "../../../shared/i18n/index.ts";
import type { IntegrationAction, IntegrationConfig, Resource } from "../../../shared/types.ts";
import type { IntegrationCallResult } from "../engine.ts";
import { callProfileJson } from "./proxy.ts";
import { domainsOf, isProfileId, visibleProfiles, type LoadedProfile } from "./profiles.ts";
import { BLOCK_ACTION, KUMI_READ_ACTIONS } from "../../ontology/packs/ptengine.ts";

export type SourceIntegration = Resource<IntegrationConfig> & { connected: boolean };

const ACTIONS: IntegrationAction[] = [
  { name: "Run-Query", title: "Run-Query", description: "", method: "MCP" as never, path: "", input: { type: "object", properties: { queryType: { type: "string" }, params: { type: "object" }, profileId: { type: "string" } }, required: ["queryType", "params"] }, effect: "read" },
  { name: "List-Profiles", title: "List-Profiles", description: "", method: "MCP" as never, path: "", input: { type: "object", properties: {} }, effect: "read" },
  { name: "List-Catalog", title: "List-Catalog", description: "", method: "MCP" as never, path: "", input: { type: "object", properties: { kind: { type: "string" }, profileId: { type: "string" }, params: { type: "object" } }, required: ["kind"] }, effect: "read" },
  ...KUMI_READ_ACTIONS,
] as IntegrationAction[];

/**
 * 调 Kumi 自己答的读动作（packs/ptengine.ts KUMI_READ_ACTIONS；权限按调用者）。只看了一部分页面、有页面这次没取到时结果带 notice：
 * 取数层把结果标成不完整并把这句话交给模型（「只看了最近更新的 N 个页面」「有 N 个页面这次没取到」）
 */
export async function callKumiAction(ctx: Context, action: string, input: Record<string, unknown>, o: { signal?: AbortSignal; maxBytes?: number }): Promise<IntegrationCallResult> {
  if (action !== BLOCK_ACTION) throw new ApiError(404, msg("集成「{name}」没有动作「{action}」"), { params: { name: "Ptengine", action }, code: "action_missing" });
  const { blockRecords, blockPagesMax } = await import("../../landing-pages/ontology.ts");
  const ids = Array.isArray(input.pageIds) ? input.pageIds.filter((x): x is string => typeof x === "string" && !!x) : [];
  const r = await blockRecords(ctx, { ...(ids.length ? { pageIds: ids } : {}), ...(o.signal ? { signal: o.signal } : {}) });
  const out = toCallResult(200, { records: r.records }, o.maxBytes ?? Number.MAX_SAFE_INTEGER);
  const notes = [
    ...(r.truncated ? [{ message: msg("区块数据只看了最近更新的 {n} 个落地页；要看别的页，按落地页问"), params: { n: blockPagesMax() } }] : []),
    ...(r.failed ? [{ message: msg("有 {n} 个落地页的区块数据这次没从 Ptengine 取到（稍后再问）"), params: { n: r.failed } }] : []),
  ];
  return notes.length ? { ...out, notices: notes } : out;
}

function asIntegration(p: LoadedProfile): SourceIntegration {
  const a = p.asset;
  return {
    id: a.id,
    workspaceId: a.workspaceId,
    kind: "integration",
    name: a.name,
    hasSecret: false,
    createdAt: Number(a.createdAt),
    updatedAt: Number(a.updatedAt),
    ownerId: a.ownerId,
    data: {
      slug: STANDARD_PLATFORMS.ptengine.slug,
      description: "",
      baseUrl: STANDARD_PLATFORMS.ptengine.baseUrl,
      auth: { type: "none" },
      credentialScope: "workspace",
      headers: {},
      actions: ACTIONS,
      status: "ready",
      // 与 MCP 连接同一种「工具形状」的来源（动作名就是工具名）；调用由 sourceCaller 按档案 id 分派到这里
      transport: "mcp",
    } as IntegrationConfig,
    connected: p.row.status === "connected",
  };
}

/** 调用者看得到的档案，当成 Ptengine 集成（已连接的在前，其余按导入时间） */
export async function profileSourceIntegrations(ctx: Context): Promise<SourceIntegration[]> {
  const list = await visibleProfiles(ctx).catch(() => [] as LoadedProfile[]);
  return list.map(asIntegration).sort((a, b) => Number(b.connected) - Number(a.connected));
}

const toCallResult = (status: number, data: unknown, maxBytes: number): IntegrationCallResult => {
  const size = Buffer.byteLength(JSON.stringify(data ?? null));
  if (status < 300 && size > maxBytes) return { status: 200, ok: true, data: null, truncated: true };
  return { status, ok: status < 300, data, truncated: false };
};

/** data-query 的错误信封 { status: "error", error: { code, message } } → HTTP 状态（取数层按状态给修法） */
function envelopeStatus(json: any, http: number): number {
  const code = String(json?.error?.code ?? json?.code ?? "");
  if (code === "PROFILE_NOT_AUTHORIZED" || code === "PTX_FORBIDDEN") return 403;
  if (code === "INVALID_PARAMS" || code === "TOOL_INPUT_INVALID" || code === "UNKNOWN_QUERY_TYPE" || code === "INVALID_KIND") return 400;
  if (http >= 400) return http;
  return 400;
}

/** 一次场景取数的第一份结果：列名（metadata.column_meta 的 name，没有时用列标题）、行、元数据（去掉 SQL） */
export type ProfileQueryResult = { columns: string[]; rows: unknown[][]; metadata: Record<string, unknown> };

/** 上游错误能不能重试：yes 可以 / once 只值得再试一次 / no 不用试 */
export type UpstreamRetry = "yes" | "once" | "no";
/** data-query 错误信封里可重试的错误码（backend ai-platform data-query 的错误分类）；INTERNAL_ERROR 只再试一次 */
const RETRYABLE_CODES = new Set(["UPSTREAM_ERROR", "TIMEOUT", "LLM_ERROR"]);
/** 信封给了 retryable 就以它为准；否则按错误码；HTTP 429 / 5xx 可重试 */
export function upstreamRetry(json: any, http: number): UpstreamRetry {
  const flag = typeof json?.error?.retryable === "boolean" ? json.error.retryable : typeof json?.retryable === "boolean" ? json.retryable : undefined;
  if (flag !== undefined) return flag ? "yes" : "no";
  const code = String(json?.error?.code ?? json?.code ?? "");
  if (RETRYABLE_CODES.has(code) || http === 429 || http >= 500) return "yes";
  if (code === "INTERNAL_ERROR") return "once";
  return "no";
}

/**
 * Kumi 服务端用档案的连接凭证按场景取一次数（POST /api/v1/data-query；落地页区块数据 server/landing-pages/block-metrics.ts 用）。
 * 走 callProfileJson：同一套白名单、正文 profile_id 必须是这个档案的 sid、共享限流与在途名额、凭证失效时标「需要重新连接」并抛 409 ptengine_reconnect。
 * 错误：档案没开通新版分析（PROFILE_NOT_AUTHORIZED）→ 403 ptengine_v5_off；其余 → ptengine_query_failed（Ptengine 限流 429，别的 502），
 * details = { upstream: Ptengine 的错误码, status: Ptengine 的 HTTP 状态, retry: UpstreamRetry }。
 */
export async function profileQuery(ctx: Context, p: LoadedProfile, scenario: string, params: Record<string, unknown>, o: { signal?: AbortSignal } = {}): Promise<ProfileQueryResult> {
  const r = await callProfileJson(ctx, p, { kind: "rest", method: "POST", path: "/api/v1/data-query", body: { profile_id: p.row.sid, scenario, params } }, o);
  const j = r.json as any;
  if (r.status >= 300 || j?.status !== "success") {
    const code = String(j?.error?.code ?? j?.code ?? "");
    if (code === "PROFILE_NOT_AUTHORIZED") throw new ApiError(403, msg("Ptengine 档案「{name}」还没有开通新版分析"), { params: { name: p.asset.name }, code: "ptengine_v5_off" });
    const details = { upstream: code, status: r.status, retry: upstreamRetry(j, r.status) };
    if (r.status === 429 || r.status >= 500) throw new ApiError(r.status === 429 ? 429 : 502, msg("Ptengine 这次没有回答，稍后再试"), { code: "ptengine_query_failed", details });
    throw new ApiError(502, msg("Ptengine 没有回答这次取数：{reason}"), { params: { reason: String(j?.error?.message ?? code ?? "").slice(0, 300) }, code: "ptengine_query_failed", details });
  }
  const first = (Array.isArray(j?.results) ? j.results[0] : null) ?? {};
  const meta = first.metadata && typeof first.metadata === "object" ? (first.metadata as Record<string, unknown>) : {};
  const named = Array.isArray(meta.column_meta) ? (meta.column_meta as { name?: unknown }[]).map((c) => String(c?.name ?? "")) : [];
  const columns = named.length ? named : Array.isArray(first.columns) ? (first.columns as unknown[]).map(String) : [];
  const { sql: _sql, ...metadata } = meta;
  return { columns, rows: Array.isArray(first.rows) ? (first.rows as unknown[][]) : [], metadata };
}

/** 档案的一次调用（Run-Query / List-Catalog / List-Profiles） */
async function callAction(ctx: Context, p: LoadedProfile, all: LoadedProfile[], action: string, input: Record<string, unknown>, o: { signal?: AbortSignal; maxBytes?: number }): Promise<IntegrationCallResult> {
  const max = o.maxBytes ?? Number.MAX_SAFE_INTEGER;
  if (action === "List-Profiles") {
    const profiles = all.map((x) => ({ id: x.row.sid, name: x.asset.name, domain: domainsOf(x.row)[0] ?? "" }));
    return toCallResult(200, { profiles }, max);
  }
  if (action === "Run-Query") {
    const r = await callProfileJson(ctx, p, { kind: "rest", method: "POST", path: "/api/v1/data-query", body: { profile_id: p.row.sid, scenario: String(input.queryType ?? ""), params: input.params ?? {} } }, o);
    const j = r.json as any;
    if (r.status >= 300 || j?.status === "error") {
      const message = String(j?.error?.message ?? j?.message ?? "").slice(0, 500);
      return { status: envelopeStatus(j, r.status), ok: false, data: { error: { code: String(j?.error?.code ?? j?.code ?? ""), message } }, truncated: false };
    }
    const first = Array.isArray(j?.results) ? j.results[0] ?? {} : {};
    const { sql: _sql, sql_description: _desc, ...rest } = first as Record<string, unknown>;
    const { flattenTabular } = await import("../../ontology/mcp-source.ts");
    return toCallResult(200, flattenTabular(rest), max);
  }
  if (action === "List-Catalog") {
    const r = await callProfileJson(ctx, p, { kind: "rest", method: "POST", path: "/api/v1/data-query/catalog", body: { profile_id: p.row.sid, kind: String(input.kind ?? ""), params: input.params ?? {} } }, o);
    const j = r.json as any;
    if (r.status >= 300 || j?.status === "error") return { status: envelopeStatus(j, r.status), ok: false, data: { error: { code: String(j?.error?.code ?? ""), message: String(j?.error?.message ?? "").slice(0, 500) } }, truncated: false };
    const { status: _s, kind: _k, ...data } = (j ?? {}) as Record<string, unknown>;
    return toCallResult(200, data, max);
  }
  throw new ApiError(404, msg("集成「{name}」没有动作「{action}」"), { params: { name: p.asset.name, action }, code: "action_missing" });
}

/**
 * 档案来源的调用方。sid 按参数里的 profileId 找；参数没写（List-Profiles）用这个集成自己的档案。
 * 这个 sid 没导入成档案（或调用者看不到）：fallback 有（工作空间里有 Ptengine 的 MCP 连接）就交给它，没有就 404 让人去选站点 / 导入。
 */
export function profileSourceCaller(
  ctx: Context,
  integ: Resource<IntegrationConfig>,
  fallback: (() => { call: (action: string, input: Record<string, unknown>, o: { signal?: AbortSignal; maxBytes?: number; timeoutMs?: number }) => Promise<IntegrationCallResult>; close: () => Promise<void> } | null) | null,
) {
  let all: Promise<LoadedProfile[]> | null = null;
  let fb: ReturnType<NonNullable<typeof fallback>> | undefined;
  return {
    async call(action: string, input: Record<string, unknown>, o: { signal?: AbortSignal; maxBytes?: number; timeoutMs?: number }): Promise<IntegrationCallResult> {
      all ??= visibleProfiles(ctx);
      const list = await all;
      const own = list.find((x) => x.asset.id === integ.id);
      const want = typeof input.profileId === "string" && input.profileId.trim() ? input.profileId.trim() : null;
      const target = want ? list.find((x) => x.row.sid === want) : own;
      if (!target) {
        if (fb === undefined) fb = fallback?.() ?? null;
        if (fb) return fb.call(action, input, o);
        throw new ApiError(404, msg("Ptengine 站点 {sid} 还没有导入成 Kumi 的档案（或你看不到它）：在资产库「新建 → 导入 Ptengine 档案」导入，或在本体设置里换成已导入的站点"), {
          params: { sid: want ?? "" },
          code: "ptengine_profile_missing",
        });
      }
      if (target.row.status !== "connected")
        throw new ApiError(409, msg("Ptengine 档案「{name}」的连接已失效：请档案的管理者在档案详情里点「重新连接」，重新登录一次 Ptengine"), { params: { name: target.asset.name, connectId: target.asset.id }, code: "integration_not_connected" });
      try {
        return await callAction(ctx, target, list, action, input, o);
      } catch (e) {
        // 取数时 Ptengine 说凭证不认了（档案已标需要重新连接）：按「没连上」交回，取数层引导去档案详情重新连接
        if (e instanceof ApiError && e.code === "ptengine_reconnect")
          throw new ApiError(409, msg("Ptengine 档案「{name}」的连接已失效：请档案的管理者在档案详情里点「重新连接」，重新登录一次 Ptengine"), { params: { name: target.asset.name, connectId: target.asset.id }, code: "integration_not_connected" });
        throw e;
      }
    },
    async close() {
      await fb?.close().catch(() => undefined);
    },
  };
}

export { isProfileId };
