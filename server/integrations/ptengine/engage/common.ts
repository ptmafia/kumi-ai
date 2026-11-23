/**
 * 体验记录适配器两代共用的类型、调用与错误映射（计划 Task 21；engage/index.ts 分派到 v5.ts / v4.ts）。
 *
 * Ptengine 的错误有两种形状（backend common/filters/exception.filter.ts:46-196）：Ptx 异常——包括 GraphQL 解析器里抛的——回平铺的
 * { code, message, status: "error", httpStatus }（HTTP 状态 = httpStatus；PTX_PACKAGE_LIMIT_ERROR 是 HTTP 200！common.exception.ts:336-349）；
 * Apollo 错误回 200 + errors[0].extensions.code。5.0 的 data-query 业务错误是 HTTP 200 + { status: "error", error: { code } }。三种都认（errorCodeOf + 这里）。
 * 凭证失效在 proxy.ts forward 里已经处理（档案标「需要重新连接」、抛 409 ptengine_reconnect），这里不再管。
 */
import { ApiError } from "../../../store";
import { msg } from "../../../../shared/i18n/index.ts";
import { wireChangesProblem, type AbWireChange } from "../../../../shared/abtests/diff.ts";
import { errorCodeOf } from "../client.ts";
import { callInternalGraphql, callInternalRest } from "../proxy.ts";
import type { LoadedProfile } from "../profiles.ts";
import type { Context } from "../../../store";

/** EngageV4StatusEnum（engagev4.graphql:17-23）；DELETED = 在 Ptengine 里被删了 */
export type EngageStatus = "DRAFT" | "RUNNING" | "PAUSE" | "SCHEDULED" | "DELETED";
/** 建体验记录草稿的入参（INLINE、对照组 + 版本 B、全部访客） */
export type EngageCreateInput = {
  name: string;
  hypothesis?: string;
  /** 被测页面的地址（https，投放范围 = 这一页，完全匹配、不含查询参数） */
  baseUrl: string;
  variantName: string;
  changes: AbWireChange[];
  /** 0–1，合计 1 */
  rates: { control: number; variant: number };
  goals: { id: string; source?: "ptx" | "pti"; mode?: "impression" | "interaction" }[];
  antiFlicker: boolean;
  /** 判胜条件里的胜率门槛（%）与天数：4.0 写成记录上的 calculateConfidence / calculateDays，Ptengine 自己的报告与 Kumi 同一口径；5.0 没有这两项的写入口（Ptengine 按默认 95% / 7 天） */
  winRule?: { confidence: number; days: number };
  /** Kumi 的幂等键（资产 id + 版本修订号）；同一个键重试不会多建 */
  idemKey: string;
};
export type EngageVersionInfo = { id: string; name: string; rate: number; control: boolean; changes: unknown[] };
/** edited：记录已经不是 Kumi 建的形状（在 Ptengine 里被改过：多了版本、某一端关了、两端改动不一样、改动不是 Kumi 产出的写法……）——之后的写一律拒绝 */
export type EngageDetail = { id: string; status: EngageStatus; engageVersion: "4.0" | "5.0"; antiFlicker: boolean; hasSync: boolean; trafficMode: string | null; goals: string[]; versions: EngageVersionInfo[]; edited: boolean };
export type EngageListItem = { id: string; name?: string; status?: EngageStatus; engageVersion?: string };
export type EngageGoalResult = { goalId: string; conversions: number; rate: number; uplift: number | null; probability: number | null };
export type EngageReport = { versions: { id: string; name: string; control: boolean; rate: number; views: number; goals: EngageGoalResult[] }[] };
export type EngageReportQuery = { goalId?: string; start?: string; end?: string };
export type EngageCreated = { engageId: string; replayed: boolean };
export type EngageCreateState = { state: "done"; engageId: string } | { state: "pending" } | { state: "none" };

/** 一代的实现（v5.ts / v4.ts）：只管把请求组对、把回答读对；权限、开关、归属、审计在 index.ts */
export interface EngageImpl {
  create(ctx: Context, p: LoadedProfile, input: EngageCreateInput): Promise<EngageCreated>;
  status(ctx: Context, p: LoadedProfile, idemKey: string): Promise<EngageCreateState>;
  /** 这条记录在不在这个档案名下（列表，按档案查） */
  owns(ctx: Context, p: LoadedProfile, engageId: string): Promise<boolean>;
  list(ctx: Context, p: LoadedProfile, ids: string[]): Promise<EngageListItem[]>;
  detail(ctx: Context, p: LoadedProfile, engageId: string): Promise<EngageDetail>;
  updateRates(ctx: Context, p: LoadedProfile, d: EngageDetail, rates: { control: number; variant: number }): Promise<void>;
  /** 只换版本 B 的改动（草稿阶段版本 B 改了；版本 id、名字、流量不变） */
  updateChanges(ctx: Context, p: LoadedProfile, d: EngageDetail, changes: unknown[]): Promise<void>;
  /** 只换绑定的转化目标（发布编排的「绑定目标」一步回读对不上时补写；Task 22） */
  bindGoals(ctx: Context, p: LoadedProfile, d: EngageDetail, goals: EngageCreateInput["goals"]): Promise<void>;
  report(ctx: Context, p: LoadedProfile, d: EngageDetail, q: EngageReportQuery): Promise<EngageReport>;
  previewKey(ctx: Context, p: LoadedProfile, d: EngageDetail, changes: unknown[] | null): Promise<{ previewKey: string; inlineFlag: boolean }>;
}

/** Ptengine 的回答 → Kumi 的错误（按错误码；没码按 HTTP 状态） */
export function engageError(status: number, json: unknown, p: LoadedProfile): ApiError {
  const body = json as { message?: unknown; error?: { code?: unknown; message?: unknown } } | null;
  const code = errorCodeOf(json) || (body?.error && typeof body.error.code === "string" ? body.error.code : "");
  const message = String(body?.message ?? body?.error?.message ?? "").slice(0, 200);
  const details = { ptengineCode: code || null, httpStatus: status };
  if (code === "PTX_PACKAGE_LIMIT_ERROR") return new ApiError(409, msg("Ptengine 档案「{name}」的套餐不含 A/B 测试：请在 Ptengine 升级套餐后再发布"), { params: { name: p.asset.name }, code: "abtest_engage_plan", details });
  if (code === "PTX_FORBIDDEN" || code === "FORBIDDEN" || (status === 403 && !code))
    return new ApiError(403, msg("你在 Ptengine 档案「{name}」里的角色不能做这一步：发布、停止 A/B 测试要 Owner、Admin 或 Publisher"), { params: { name: p.asset.name }, code: "abtest_engage_forbidden", details });
  if (code === "PTX_PROFILE_ACCESS_DENIED" || code === "PTX_RESOURCE_NOT_FOUND" || status === 404) return new ApiError(404, msg("在 Ptengine 档案「{name}」里找不到这个 A/B 测试的记录"), { params: { name: p.asset.name }, code: "abtest_engage_not_found", details });
  if (code === "ASSEMBLE_IN_PROGRESS") return new ApiError(409, msg("Ptengine 正在建这个 A/B 测试的记录，稍等几秒再试"), { code: "abtest_engage_busy", retryAfter: 5, details });
  if (status >= 500 || status === 429 || status === 0) return new ApiError(502, msg("Ptengine 这次没有完成这一步，稍后重试"), { code: "abtest_engage_unavailable", details });
  return new ApiError(409, msg("Ptengine 没有接受这一步（{code}）：{message}"), { params: { code: code || `HTTP ${status}`, message: message || "—" }, code: "abtest_engage_rejected", details: { ...details, message } });
}

/** 调一个 GraphQL 字段：出错（任一种形状）按 engageError 抛；返回 data[field] */
export async function gql<T>(ctx: Context, p: LoadedProfile, query: string, variables: Record<string, unknown>, field: string): Promise<T> {
  const r = await callInternalGraphql(ctx, p, { query, variables });
  const body = r.json as { data?: Record<string, unknown> | null; errors?: unknown[]; status?: unknown } | null;
  const failed = !!body && (body.status === "error" || !!body.errors?.length);
  if (r.status >= 300 || failed) throw engageError(r.status, body, p);
  // 没报错却没有这个字段：回答不对，按暂时性错误
  if (!body?.data || !(field in body.data)) throw engageError(502, body, p);
  return body.data[field] as T;
}

/** 调一个 5.0 REST：出错按 engageError 抛 */
export async function rest<T>(ctx: Context, p: LoadedProfile, r: { method: "GET" | "POST"; path: string; query?: Record<string, string>; body?: unknown }): Promise<T> {
  const out = await callInternalRest(ctx, p, r);
  const body = out.json as { status?: unknown } | null;
  if (out.status >= 300 || body?.status === "error") throw engageError(out.status, body, p);
  if (!body) throw engageError(502, body, p);
  return body as T;
}

/** 回来的东西不对（Ptengine 回了别的档案的记录、少了字段）：不再继续写 */
export const engageMismatch = (what: string): ApiError =>
  new ApiError(409, msg("Ptengine 里的 A/B 测试记录和 Kumi 记着的不一致，已停止，没有写入"), { code: "abtest_engage_mismatch", details: { what } });

export const STATUSES: EngageStatus[] = ["DRAFT", "RUNNING", "PAUSE", "SCHEDULED", "DELETED"];
/** 认不出的状态不猜（当成草稿会让后面的写以为还能改）：按记录不一致停下 */
export const asStatus = (v: unknown): EngageStatus => {
  if (STATUSES.includes(v as EngageStatus)) return v as EngageStatus;
  throw engageMismatch("status");
};
export const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : Number(v) || 0);
export const numOrNull = (v: unknown): number | null => (v === null || v === undefined || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);
/**
 * 版本（对照组 + 版本 B）还是不是 Kumi 建的形状：恰好两个版本、一个对照组；对照组没有开着且有改动的终端；版本 B 恰好 PC（2）与手机（1）两个终端、都开着、
 * 改动一样且是 Kumi 产出的写法。不是 → edited（在 Ptengine 里被改过）。
 */
export function editedInPtengine(versions: { controlGroup?: unknown; terminals?: unknown }[]): boolean {
  if (versions.length !== 2 || versions.filter((v) => v?.controlGroup === true).length !== 1) return true;
  const terms = (v: { terminals?: unknown }) => (Array.isArray(v.terminals) ? (v.terminals as { type?: unknown; status?: unknown; inline?: unknown }[]) : []);
  const control = versions.find((v) => v?.controlGroup === true)!;
  if (terms(control).some((t) => t?.status !== 0 && Array.isArray(t?.inline) && (t.inline as unknown[]).length)) return true;
  const b = terms(versions.find((v) => v?.controlGroup !== true)!);
  if (b.length !== 2 || new Set(b.map((t) => t?.type)).size !== 2 || !b.every((t) => (t?.type === 1 || t?.type === 2) && t?.status === 1)) return true;
  if (JSON.stringify(b[0]!.inline) !== JSON.stringify(b[1]!.inline)) return true;
  return wireChangesProblem(b[0]!.inline) !== null;
}

/** 版本 B 在某个终端（PC）上的改动；没有开着的终端时空 */
export function variantChanges(terminals: unknown): unknown[] {
  const list = Array.isArray(terminals) ? (terminals as { type?: unknown; status?: unknown; inline?: unknown }[]) : [];
  const on = list.filter((t) => t && t.status !== 0 && Array.isArray(t.inline));
  const pc = on.find((t) => t.type === 2) ?? on[0];
  return pc ? (pc.inline as unknown[]) : [];
}

// ── 站内触达的施策报告（计划 Task 31；4.0 施策报告 / 5.0 experience_report → 同一形状）──────────────

/** 一段时间里的数（都是去重的人数 UU；目标按目标编号） */
export type DeliveryNumbers = { views: number; clicks: number; closes: number; submits: number; goals: { goalId: string; conversions: number }[] };
/**
 * 站内触达的报告（两代同一形状）：整段合计、按天（档案时区的日子，含两端，没有数的日子补 0）、按设备（PC / 手机；平板与认不出的并进 other）。
 * submits 是 Ptengine 记到的「弹窗里的表单提交」（Ptengine 原生弹窗表单才有；Kumi 表单在 iframe 里，Ptengine 记不到，以 Kumi 的答卷为准）。
 */
export type DeliveryReport = { totals: DeliveryNumbers; days: ({ day: string } & DeliveryNumbers)[]; devices: { pc: DeliveryNumbers; mobile: DeliveryNumbers; other: DeliveryNumbers | null } };
/** 日期 YYYY-MM-DD（档案时区，含两端）；goalIds = 这条绑的 Ptengine 目标 */
/** totalsOnly：只要合计（资产库「近 7 天」：4.0 只查 MetricsReport 一次、5.0 只查不分维度的一次；按天、按设备为空） */
export type DeliveryQuery = { start: string; end: string; goalIds: string[]; totalsOnly?: boolean };

export const emptyNumbers = (goalIds: string[] = []): DeliveryNumbers => ({ views: 0, clicks: 0, closes: 0, submits: 0, goals: goalIds.map((goalId) => ({ goalId, conversions: 0 })) });
/** 一段日子（含两端） */
export function daysBetween(start: string, end: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${start}T00:00:00Z`), e = Date.parse(`${end}T00:00:00Z`); Number.isFinite(t) && t <= e && out.length < 400; t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}
/** Ptengine 回的日期（2026/11/20、2026-11-20、20261120、带时间的）→ YYYY-MM-DD；认不出 null */
export function dayOf(v: unknown): string | null {
  const s = String(v ?? "").trim();
  // i18n-ignore：结构 · 日期写法（与语言无关）
  const m = /^(\d{4})[-/]?(\d{2})[-/]?(\d{2})/.exec(s);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}
