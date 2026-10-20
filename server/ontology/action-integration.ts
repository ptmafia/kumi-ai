// 集成动作（设计 §3.1；计划 N3）：本体动作经集成改广告平台的设置。
// 走 MCP 的平台（Ptengine）：绑定写成 "<platform>.<MCP 工具名>"（shared/ontology/standard-actions.ts mcpWriteRef），不预先约定——
// 平台在 MCP 里新加了写类工具，MCP 连接「连接测试」刷新工具清单后就能绑；执行时调 MCP 连接的这个工具（同一套确认卡、评审、审计、不重试、结果不明）。集成本身由集成构建（integration-creator）做出来，
// 本体只绑定它的标准写动作（shared/ontology/standard-actions.ts 的 STANDARD_WRITE_ACTIONS）。
// - 计划：读对象（来源类型实时取）→ 前置条件 → 前后对比（只用来给人看）→ 按 integration[].when 选绑定 → 找集成
//   （绑定写了集成 id 用它，否则按平台找已发布的）→ 有没有按约定建的写动作、授权范围够不够 → 渲染入参、金额换成平台单位。
//   缺写动作 / 缺授权 / 没集成：errors 里带 code 与 next（会话步骤出「让接入数据（Kumi）补上」「去连接」按钮）。
//   同一对象同一动作 10 分钟内有过「结果不明」：warnings 里提醒先核对。
// - 执行：callIntegrationAudited（运行者的凭据、OAuth 刷新、safeFetch、脱敏都不变），**从不重试**；
//   超时、连不上、平台 5xx、运行被停 → 结果不明（outcome.unknown），文案「请到平台核对，不要重复操作」；
//   成功后按 effects 写回团队维护的对象（来源类型没有对象，只记审计）。每次执行都审计 ontology.action（带 integration、via），
//   写动作另记 integration.call（来源 via = ontology、ontologyAction、origin，参数脱敏）。
import { MoreThan } from "typeorm";
import { ApiError, audit, resource, resources, type Context } from "../store";
import { callIntegrationAudited } from "../integrations/engine.ts";
import { msg, type Params } from "../../shared/i18n/index.ts";
import { evalBool, parseExpr, ExprError, type ExprRecord } from "../../shared/ontology/expr.ts";
import { platformLabel } from "../../shared/ontology/labels.ts";
import { getPointer, setPointer } from "../../shared/ontology/map-expr.ts";
import { renderInput } from "../../shared/ontology/template.ts";
import { STANDARD_PLATFORMS, hasStandardWriteAction, mcpWriteRef, sourcePlatform, standardWriteAction, toPlatformAmount, writeScopeGranted, type StandardPlatform, type StandardWriteSpec } from "../../shared/ontology/standard-actions.ts";
import { auditIntegrationCall } from "../integrations/engine.ts";
import { callSource, isMcpId, mcpSourceById, mcpSourceIntegrations } from "./mcp-source.ts";
import type { StepNext } from "../../shared/ontology/step-next.ts";
import type { IntegrationConfig, Resource } from "../../shared/types";
import { repo } from "../db/data-source.ts";
import { Audit } from "../db/entities.ts";
import { connectUrlOf } from "./live.ts";
import type { CatType } from "./catalog.ts";
import type { OntologyRuntime } from "./runtime.ts";

/** 同一对象同一动作「结果不明」之后多久内再执行要提醒 */
export const RECENT_UNKNOWN_MS = 10 * 60_000;

/** 计划里要调的集成动作 */
export type IntegrationRef = {
  /** 系统集成 id；走 MCP 的平台是 MCP 连接 id（mcp_ 开头） */
  integrationId: string;
  integrationName: string;
  platform: StandardPlatform;
  /** 标准写动作 "<platform>.<name>" */
  standard: string;
  /** 集成里的动作名（= 标准写动作名） */
  action: string;
  /** 渲染好、金额已换成平台单位的入参 */
  input: Record<string, unknown>;
};

export type IntegrationIssue = { message: string; params?: Params; code?: string; next?: StepNext };

const holds = (src: string, env: { self: ExprRecord; params: ExprRecord; object: ExprRecord | null; timezone: string }) => {
  try {
    return evalBool(parseExpr(src), { this: env.self, params: env.params, object: env.object ?? {}, timezone: env.timezone });
  } catch {
    return false;
  }
};

/** 平台在界面上的名字（Meta / Google Ads） */
export const platformName = (p: string) => platformLabel(p, p);

/** 动作作用的类型在这个平台上的来源用哪个集成标识；没有来源时按标准平台的建议标识 */
function slugFor(t: CatType, platform: StandardPlatform): string {
  const s = (t.def.sources ?? []).find((x) => sourcePlatform(x) === platform);
  return s?.integration ?? STANDARD_PLATFORMS[platform].slug;
}

/** 绑定写了集成 id 用它（看不到当作没有）；否则按集成标识找，已发布的优先 */
async function findIntegration(ctx: Context, id: string | undefined, slug: string): Promise<Resource<IntegrationConfig> | null> {
  if (id) {
    try {
      return (await resource(ctx, id, "integration")) as Resource<IntegrationConfig>;
    } catch {
      return null;
    }
  }
  const list = ((await resources(ctx, "integration")) as Resource<IntegrationConfig>[]).filter((r) => r.data?.slug === slug);
  return list.find((r) => r.data.status === "ready") ?? list[0] ?? null;
}

/** 最近一次调这个集成动作的审计（看「上次被拒 403」与「10 分钟内结果不明」） */
async function recentRuns(ctx: Context, since: number): Promise<{ target: string; detail: Record<string, any>; createdAt: number }[]> {
  const rows = await repo(Audit).find({ where: { workspaceId: ctx.workspaceId, action: "ontology.action", createdAt: MoreThan(since) }, order: { createdAt: "DESC" }, take: 200 });
  return rows.map((r) => {
    let detail: Record<string, any> = {};
    try {
      detail = JSON.parse(r.detail);
    } catch {
      /* 坏数据：跳过 */
    }
    return { target: r.target, detail, createdAt: Number(r.createdAt) };
  });
}

/**
 * 集成动作的绑定与入参。errors 非空时不执行（缺写动作 / 缺授权 / 没集成 / 入参填不全 / 这个对象的平台没有绑定）。
 */
export async function planIntegration(
  ctx: Context,
  rt: OntologyRuntime,
  t: CatType,
  a: { name: string; title: string; integration?: { when?: string; standard: string; integration?: string; input: Record<string, unknown> }[] },
  env: { before: ExprRecord; params: ExprRecord; timezone: string },
): Promise<{ ref: IntegrationRef | null; errors: IntegrationIssue[]; warnings: IntegrationIssue[] }> {
  const errors: IntegrationIssue[] = [];
  const warnings: IntegrationIssue[] = [];
  const out = { ref: null as IntegrationRef | null, errors, warnings };
  const binding = (a.integration ?? []).find((b) => !b.when || holds(b.when, { self: env.before, params: env.params, object: env.before, timezone: env.timezone }));
  const objPlatform = String(env.before.platform ?? "");
  if (!binding) {
    errors.push({ code: "no_binding", message: msg("动作「{action}」还不能改{platform}的对象"), params: { action: a.title, platform: platformName(objPlatform) || "—" } });
    return out;
  }
  const spec = standardWriteAction(binding.standard);
  const mref = spec ? null : mcpWriteRef(binding.standard);
  if (mref) return planMcp(ctx, rt, t, binding, mref, env, out);
  if (!spec) {
    errors.push({ code: "no_binding", message: msg("集成动作「{name}」绑定的「{standard}」不是标准写动作"), params: { name: a.title, standard: binding.standard } });
    return out;
  }
  const label = platformName(spec.platform);
  const slug = slugFor(t, spec.platform);
  const integ = await findIntegration(ctx, binding.integration, slug);
  if (!integ) {
    errors.push({
      code: "integration_missing",
      message: msg("还没有 {platform} 的集成：先让 Kumi 接入（带上写动作 {action}），再改"),
      params: { platform: label, action: spec.name },
      next: { kind: "build_integration", integration: slug, platform: spec.platform, actions: [spec.name], write: true },
    });
    return out;
  }
  if (integ.data.status !== "ready") {
    errors.push({ code: "integration_draft", message: msg("「{name}」的集成还是草稿，发布后才能改"), params: { name: integ.name }, next: { kind: "fix_integration", integrationId: integ.id, integration: integ.data.slug, action: spec.name } });
    return out;
  }
  if (!hasStandardWriteAction(spec, integ.data.actions ?? [])) {
    errors.push({
      code: "write_action_missing",
      // fix/pause-readonly：回答下面固定有「X 现在只能读，还不能<动作>」+「开启写权限」（WriteGapBar，按这条下一步）——模型只说一句，不自己给「去补」的下一步
      message: msg("「{name}」能读，不能改：集成里还没有写动作 {action}。回答下面会自动出「开启写权限」按钮（在这个对话里补上，用户确认后才开启）：用一句话如实说现在只能读、还不能改，不要说已经准备好，也不要再给开启的下一步按钮"),
      params: { name: integ.name, action: spec.name },
      next: { kind: "add_actions", integrationId: integ.id, integration: integ.data.slug, name: integ.name, platform: spec.platform, actions: [spec.name], write: true, actionTitle: a.title },
    });
    return out;
  }
  if (!writeScopeGranted(spec, integ.data.auth)) {
    errors.push({
      code: "write_scope_missing",
      message: msg("「{name}」能读，不能改：授权范围里没有改广告的权限（{scopes}）。请用户在集成里加上这个权限并重新授权，再改"),
      params: { name: integ.name, scopes: (spec.scopes ?? []).join(", ") },
      next: { kind: "connect", integrationId: integ.id, connectUrl: connectUrlOf(integ.id) },
    });
    return out;
  }
  // 入参：{{object.x}} / {{params.x}} / {{setting.x}}；金额从主单位换成平台单位
  const setting = rt.settings.values ?? {};
  let input: Record<string, unknown>;
  try {
    input = renderInput(structuredClone(binding.input ?? {}), { object: env.before as Record<string, unknown>, params: env.params as Record<string, unknown>, setting });
  } catch (e) {
    if (!(e instanceof ExprError)) throw e;
    errors.push({ code: "input", message: e.message, params: e.params });
    return out;
  }
  const currency = setting[`${spec.platform}_account_currency`] || (typeof env.before.currency === "string" ? env.before.currency : "") || rt.settings.currency;
  for (const m of spec.amounts ?? []) {
    const v = getPointer(input, m.pointer);
    if (v !== undefined) input = setPointer(input, m.pointer, toPlatformAmount(v, m.unit, currency));
  }
  out.ref = { integrationId: integ.id, integrationName: integ.name, platform: spec.platform, standard: binding.standard, action: spec.name, input };

  // 上次调这个集成动作被拒（401 / 403）：多半缺写权限——提醒，但不拦（重新授权以后照常能改）
  const runs = await recentRuns(ctx, Date.now() - 24 * 3600_000);
  const last = runs.find((r) => r.detail?.integration?.id === integ.id && r.detail?.integration?.action === spec.name && typeof r.detail?.integration?.status === "number");
  if (last && (last.detail.integration.status === 401 || last.detail.integration.status === 403))
    warnings.push({
      code: "write_scope_missing",
      message: msg("上次在「{name}」上修改被拒绝了（HTTP {status}）：可能缺改广告的权限，重新授权后再试"),
      params: { name: integ.name, status: last.detail.integration.status },
      next: { kind: "connect", integrationId: integ.id, connectUrl: connectUrlOf(integ.id) },
    });
  return out;
}

/**
 * 走 MCP 的平台的写类工具：找 MCP 连接（绑定写了连接 id 用它，否则按平台找）→ 工具在不在、是不是写类 → 授权了没有 → 渲染入参。
 * 缺连接引导接入 MCP；缺工具引导去 MCP 连接页连接测试刷新（平台开放了才有）；没授权去授权。
 */
async function planMcp(
  ctx: Context,
  rt: OntologyRuntime,
  t: CatType,
  binding: { standard: string; integration?: string; input: Record<string, unknown> },
  mref: { platform: StandardPlatform; tool: string },
  env: { before: ExprRecord; params: ExprRecord },
  out: { ref: IntegrationRef | null; errors: IntegrationIssue[]; warnings: IntegrationIssue[] },
): Promise<typeof out> {
  const label = platformName(mref.platform);
  const slug = slugFor(t, mref.platform);
  const conn = binding.integration && isMcpId(binding.integration) ? await mcpSourceById(ctx, binding.integration) : ((await mcpSourceIntegrations(ctx)).find((x) => x.data.slug === slug) ?? null);
  if (!conn) {
    out.errors.push({ code: "integration_missing", message: msg("还没有接入 {platform}：先让 Kumi 接入它的 MCP 服务，再改"), params: { platform: label }, next: { kind: "build_mcp", integration: slug, platform: mref.platform } });
    return out;
  }
  const tool = conn.data.actions?.find((a) => a.name === mref.tool);
  const fix: StepNext = { kind: "fix_integration", integrationId: conn.id, integration: slug, action: mref.tool };
  if (conn.data.status !== "ready") {
    out.errors.push({ code: "integration_draft", message: msg("MCP 连接「{name}」上次连接测试没通过：重新连接测试后才能改"), params: { name: conn.name }, next: fix });
    return out;
  }
  if (!tool) {
    out.errors.push({ code: "write_action_missing", message: msg("「{name}」能读，不能改：MCP 连接的工具清单里还没有「{action}」。{platform} 开放这个能力后，在 MCP 连接页点「连接测试」刷新工具，再改"), params: { name: conn.name, action: mref.tool, platform: label }, next: fix });
    return out;
  }
  if (tool.effect !== "write") {
    out.errors.push({ code: "no_binding", message: msg("「{action}」是读取工具，不能绑成修改动作"), params: { action: mref.tool } });
    return out;
  }
  if (!conn.connected) {
    out.errors.push({ code: "write_scope_missing", message: msg("还没有授权 MCP 连接「{name}」：在 MCP 连接页授权后再改"), params: { name: conn.name }, next: { kind: "connect", integrationId: conn.id, connectUrl: connectUrlOf(conn.id) } });
    return out;
  }
  let input: Record<string, unknown>;
  try {
    input = renderInput(structuredClone(binding.input ?? {}), { object: env.before as Record<string, unknown>, params: env.params as Record<string, unknown>, setting: rt.settings.values ?? {} });
  } catch (e) {
    if (!(e instanceof ExprError)) throw e;
    out.errors.push({ code: "input", message: e.message, params: e.params });
    return out;
  }
  out.ref = { integrationId: conn.id, integrationName: conn.name, platform: mref.platform, standard: binding.standard, action: mref.tool, input };
  return out;
}

/** 同一对象同一动作 10 分钟内有没有「结果不明」的执行 */
export async function recentUnknown(ctx: Context, oid: string, action: string): Promise<boolean> {
  const runs = await recentRuns(ctx, Date.now() - RECENT_UNKNOWN_MS);
  return runs.some((r) => r.target === oid && r.detail?.action === action && r.detail?.integration?.unknown === true);
}

export type IntegrationCallOutcome = { ok: true; status: number; ms: number; data: unknown } | { ok: false; unknown: true; status: number | null; ms: number } | { ok: false; unknown: false; status: number | null; ms: number; error: ApiError };

/**
 * 调一次集成写动作：只调一次，不重试。超时、连不上、平台 5xx、运行被停 → 结果不明；
 * 没连接、参数不对（400）、平台 4xx → 明确失败（error 是给人看的说明，code / details.next 带下一步）。
 */
export async function callOnce(ctx: Context, ref: IntegrationRef, o: { signal?: AbortSignal; action?: string; via?: string } = {}): Promise<IntegrationCallOutcome> {
  const started = Date.now();
  const ms = () => Date.now() - started;
  if (isMcpId(ref.integrationId)) return callMcpOnce(ctx, ref, o, started);
  let integ: Resource<IntegrationConfig>;
  try {
    integ = (await resource(ctx, ref.integrationId, "integration")) as Resource<IntegrationConfig>;
  } catch {
    return { ok: false, unknown: false, status: null, ms: ms(), error: new ApiError(403, msg("你已经看不到集成「{name}」了"), { params: { name: ref.integrationName }, code: "integration_missing" }) };
  }
  if (integ.data.status !== "ready" || !integ.data.actions?.some((x) => x.name === ref.action))
    return { ok: false, unknown: false, status: null, ms: ms(), error: new ApiError(409, msg("集成「{name}」的写动作 {action} 已经不在了，请重新发起"), { params: { name: integ.name, action: ref.action }, code: "write_action_missing" }) };
  let res;
  try {
    // 写动作记审计 integration.call（与 Agent、应用调写动作同一份格式，参数经工作空间脱敏器）；来源是本体动作与发起方式
    res = await callIntegrationAudited(ctx, integ, ref.action, ref.input, { via: "ontology", ontologyAction: o.action ?? "", origin: o.via ?? "agent" }, { signal: o.signal });
  } catch (e) {
    if (o.signal?.aborted) return { ok: false, unknown: true, status: null, ms: ms() };
    if (e instanceof ApiError && (e.status === 504 || e.status === 502)) return { ok: false, unknown: true, status: null, ms: ms() };
    if (e instanceof ApiError) {
      if (e.code === "integration_not_connected") e.details = { ...(e.details ?? {}), next: { kind: "connect", integrationId: integ.id, connectUrl: connectUrlOf(integ.id) } satisfies StepNext };
      return { ok: false, unknown: false, status: null, ms: ms(), error: e };
    }
    // 别的异常（网络层抛的非 ApiError）：请求可能已经发出去了
    return { ok: false, unknown: true, status: null, ms: ms() };
  }
  if (res.ok) return { ok: true, status: res.status, ms: ms(), data: res.data };
  if (res.status >= 500) return { ok: false, unknown: true, status: res.status, ms: ms() };
  const name = integ.name;
  const detail = (typeof res.data === "string" ? res.data : JSON.stringify(res.data ?? null)).slice(0, 500);
  const error =
    res.status === 401 || res.status === 403
      ? new ApiError(403, msg("「{name}」拒绝了这次修改（HTTP {status}）：凭据可能已失效或缺少改广告的权限，重新授权后再试"), {
          params: { name, status: res.status },
          code: "write_scope_missing",
          details: { next: { kind: "connect", integrationId: integ.id, connectUrl: connectUrlOf(integ.id) } satisfies StepNext },
        })
      : res.status === 429
        ? new ApiError(429, msg("「{name}」限流了（HTTP 429），这次没有修改，稍后再试"), { params: { name }, code: "rate_limited" })
        : new ApiError(400, msg("「{name}」没有接受这次修改（HTTP {status}）：{detail}"), { params: { name, status: res.status, detail }, code: "platform_rejected" });
  return { ok: false, unknown: false, status: res.status, ms: ms(), error };
}

/**
 * 走 MCP 的平台：调一次 MCP 连接的写类工具，只调一次、不重试（工具没声明幂等）。连不上、超时、运行被停 → 结果不明；
 * 工具报错（isError）按平台没接受算；记 integration.call 审计（来源 via = ontology，参数经工作空间脱敏器），写前写后让实时取数缓存失效。
 */
async function callMcpOnce(ctx: Context, ref: IntegrationRef, o: { signal?: AbortSignal; action?: string; via?: string }, started: number): Promise<IntegrationCallOutcome> {
  const ms = () => Date.now() - started;
  const conn = await mcpSourceById(ctx, ref.integrationId);
  if (!conn) return { ok: false, unknown: false, status: null, ms: ms(), error: new ApiError(403, msg("你已经看不到 MCP 连接「{name}」了"), { params: { name: ref.integrationName }, code: "integration_missing" }) };
  if (conn.data.actions?.find((x) => x.name === ref.action)?.effect !== "write")
    return { ok: false, unknown: false, status: null, ms: ms(), error: new ApiError(409, msg("MCP 连接「{name}」的工具 {action} 已经不在了，请重新发起"), { params: { name: conn.name, action: ref.action }, code: "write_action_missing" }) };
  const source = { via: "ontology" as const, ontologyAction: o.action ?? "", origin: o.via ?? "agent" };
  const { invalidateLiveCache } = await import("./live-cache.ts");
  invalidateLiveCache(ctx.workspaceId);
  let res;
  try {
    res = await callSource(ctx, conn, ref.action, ref.input, { signal: o.signal, timeoutMs: 45_000 });
  } catch (e) {
    await auditIntegrationCall(ctx, conn, ref.action, ref.input, { error: e }, source as never).catch(() => undefined);
    if (o.signal?.aborted) return { ok: false, unknown: true, status: null, ms: ms() };
    if (e instanceof ApiError && e.code === "integration_not_connected") {
      e.details = { ...(e.details ?? {}), next: { kind: "connect", integrationId: conn.id, connectUrl: connectUrlOf(conn.id) } satisfies StepNext };
      return { ok: false, unknown: false, status: null, ms: ms(), error: e };
    }
    // 超时、连不上：请求可能已经到了平台
    return { ok: false, unknown: true, status: null, ms: ms() };
  } finally {
    invalidateLiveCache(ctx.workspaceId);
  }
  await auditIntegrationCall(ctx, conn, ref.action, ref.input, { result: res }, source as never).catch(() => undefined);
  if (res.ok) return { ok: true, status: res.status, ms: ms(), data: res.data };
  if (res.status >= 500) return { ok: false, unknown: true, status: res.status, ms: ms() };
  const detail = (typeof res.data === "string" ? res.data : JSON.stringify(res.data ?? null)).slice(0, 500);
  const error =
    res.status === 401 || res.status === 403
      ? new ApiError(403, msg("「{name}」拒绝了这次修改：授权可能过期或这个账号没开通这项能力，在 MCP 连接页重新授权后再试"), { params: { name: conn.name }, code: "write_scope_missing", details: { next: { kind: "connect", integrationId: conn.id, connectUrl: connectUrlOf(conn.id) } satisfies StepNext } })
      : res.status === 429
        ? new ApiError(429, msg("「{name}」限流了（HTTP 429），这次没有修改，稍后再试"), { params: { name: conn.name }, code: "rate_limited" })
        : new ApiError(400, msg("「{name}」没有接受这次修改（HTTP {status}）：{detail}"), { params: { name: conn.name, status: res.status, detail }, code: "platform_rejected" });
  return { ok: false, unknown: false, status: res.status, ms: ms(), error };
}
