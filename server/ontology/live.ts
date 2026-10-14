// live 模式（设计 §1.8、§2.4；计划 M1-6）：来源类型的对象在查询时调集成的标准读动作，用完即丢，不落盘。
// 流程（每个来源绑定一条线，多个来源并行、合并）：
//   1. 能下推的筛选写进调用参数（PushDown：param 是 input 的 JSON Pointer，template 里用 {{value}}）；
//   2. 渲染 input（{{setting.x}} {{range.from}} {{range.to}} {{page.size}} {{object.x}} {{params.x}}）；
//   3. 按 page / rangeChunkDays 循环调用 callIntegration（引擎不翻页；单次最多 engineMaxResponseBytes()（默认 8 MB）/ 30 秒）；
//      单次响应仍然过大时系统自己降级、不交给用户决定：带日期的来源把这一块日期二分重试（后面的块按学到的跨度切），
//      到单日仍过大再把页大小减半（动作支持页大小时），记在来源报告的 adjusted 里；全部用尽才报 too_large（说明试过什么、要人做的唯一一件事）；
//   4. applyMap 取属性、按属性类型把数字串转成数字；
//   5. 内存里补齐全部筛选（下推只是少取，结果以内存过滤为准）与日期范围（按时区）；
//   6. 用主键算确定性 _oid（shared/ontology/ids.ts，与 stored / 手动关联同一算法）；
//   7. 个人信息打码（contact / personal，shared/ontology/pii.ts）。
// 上限（主会话裁定）：每次查询最多 1,000 条、20 秒；每个来源的调用次数 = ceil(分到的条数 / 页大小)（最多 25 次），
// 日期切块的每一块算一次；超出返回 truncated 与覆盖率。
// 错误按来源记下（缺集成 → 引导到「集成构建」；没连接 / 凭据被拒 → 引导去连接），只有全部来源都失败才整次失败。
import { ApiError, resources, type Context } from "../store";
import { callIntegration, engineMaxResponseBytes, formatBytes } from "../integrations/engine.ts";
import { msg, type Params } from "../../shared/i18n/index.ts";
import { ExprError } from "../../shared/ontology/expr.ts";
import { getPointer, setPointer, applyMap } from "../../shared/ontology/map-expr.ts";
import { renderInput, renderString, templateVars } from "../../shared/ontology/template.ts";
import { keyOf, objectId } from "../../shared/ontology/ids.ts";
import { maskRecord, isPiiProperty } from "../../shared/ontology/pii.ts";
import { whereConditions, matchCondition, type Condition } from "../../shared/ontology/where.ts";
import { takeOwnerWhere } from "./owner-sql.ts";
import { scopedWhere } from "./scope.ts";
import { addDays, chunkRange, inRange, localDate, rangeDays, type DateRange } from "../../shared/ontology/time.ts";
import { dateInZone } from "../../shared/ontology/expr.ts";
import { sourcePlatform, standardAction } from "../../shared/ontology/standard-actions.ts";
import { platformLabel } from "../../shared/ontology/labels.ts";
import type { IntegrationConfig, Resource } from "../../shared/types";
import type { ObjectTypeDef, Platform, PropertyDef, SourceBinding } from "../../shared/ontology/types.ts";
import type { OntologyRuntime } from "./runtime.ts";

/** 每次查询最多这么多条 */
export const LIVE_MAX_ROWS = 1000;
/** 每个来源最多调用这么多次（Shopify 订单每页 40 条 → 25 次 = 1,000 条） */
export const LIVE_MAX_CALLS = 25;
/** 动作没有约定页大小时（Google Ads search 每页固定 10,000 行，靠日期切块），按每次 50 条估算调用次数 */
const PAGE_SIZE_GUESS = 50;
/** 没给日期范围、调用参数又要日期时：最近这么多天 */
export const DEFAULT_RANGE_DAYS = 30;
/** 总时长（毫秒）：默认 20 秒，ONTOLOGY_LIVE_TIMEOUT_MS 可调（测试用短的） */
export function liveTimeoutMs(): number {
  const v = Number(process.env.ONTOLOGY_LIVE_TIMEOUT_MS);
  return Number.isFinite(v) && v > 0 ? v : 20_000;
}

export type LiveRow = Record<string, unknown> & { _oid: string; _key: string; _type: string; _origin: "source"; _source: string; _platform: Platform };

/** 下一步该做什么（界面与 Agent 照着引导） */
export type LiveNext =
  | { kind: "build_integration"; integration: string; platform: Platform; actions?: string[]; write?: boolean }
  | { kind: "add_actions"; integrationId: string; integration: string; name?: string; platform?: string; actions: string[]; write?: boolean }
  | { kind: "fix_integration"; integrationId: string; integration: string; action: string }
  | { kind: "connect"; integrationId: string; connectUrl: string }
  | { kind: "settings"; setting: string }
  | { kind: "retry" };

export type LiveErrorCode = "integration_missing" | "action_missing" | "not_connected" | "auth_failed" | "rate_limited" | "platform_error" | "too_large" | "bad_response" | "input" | "unreachable";
/** message 是 msg() 源文案（按 locale 翻译），params 不含个人信息 */
export type LiveSourceError = { code: LiveErrorCode; message: string; params?: Params; status?: number; next?: LiveNext };

export type LiveCoverage = { rows: number; ratio: number | null; through?: string };

export type LiveSourceReport = {
  id: string;
  integration: string;
  integrationId?: string;
  platform: Platform;
  /** 显示名（Meta、Google Ads…；不认识的平台用集成名） */
  label: string;
  calls: number;
  rows: number;
  truncated: boolean;
  coverage?: LiveCoverage;
  /** 超过总时长停下 */
  timedOut?: boolean;
  /** 有记录转不过来（例如日期格式不对）：条数，不带值 */
  mapIssues?: number;
  /** 单次响应过大时系统自动做的降级：重试了几次、日期块最后缩到几天、页大小最后减到几条（没降级就没有这个字段） */
  adjusted?: LiveAdjusted;
  error?: LiveSourceError;
};

export type LiveAdjusted = { retries: number; rangeDays?: number; pageSize?: number };

/**
 * 降级手段用尽后的 too_large 说明（实时查询与取样共用）：单次返回超过多少、系统已经试过什么，以及唯一需要人做的事。
 * day：已经拆到的那一天（按日期取数时）；size：页大小已经减到的条数（动作支持页大小时）。
 */
export function tooLargeError(name: string, o: { day?: string; size?: number }): { message: string; params: Params } {
  const limit = formatBytes(engineMaxResponseBytes());
  if (o.day && o.size)
    return {
      message: msg("「{name}」单次返回超过 {limit}：系统已自动把日期范围拆到单日（{day}）、把每页条数减到 {size} 条，仍然读不了。需要在数据包里去掉用不到的字段，让每条记录小一些"),
      params: { name, limit, day: o.day, size: o.size },
    };
  if (o.day)
    return {
      message: msg("「{name}」单次返回超过 {limit}：系统已自动把日期范围拆到单日（{day}），这个动作又不支持调小每页条数，仍然读不了。需要在数据包里去掉用不到的字段，让每条记录小一些"),
      params: { name, limit, day: o.day },
    };
  if (o.size)
    return { message: msg("「{name}」单次返回超过 {limit}：系统已自动把每页条数减到 {size} 条，仍然读不了。需要在数据包里去掉用不到的字段，让每条记录小一些"), params: { name, limit, size: o.size } };
  return { message: msg("「{name}」单次返回超过 {limit}：这个动作既不按日期取数、也不支持调小每页条数，系统没法再拆小。需要在数据包里去掉用不到的字段，让每条记录小一些"), params: { name, limit } };
}

export type LiveResult = {
  rows: LiveRow[];
  fetchedAt: number;
  truncated: boolean;
  /** 实际查的日期范围（没给范围、调用又需要时是默认的最近 30 天） */
  range?: DateRange;
  coverage: LiveCoverage;
  sources: LiveSourceReport[];
  /** 取到了数据的来源（显示名，去重、按来源顺序）：结果标「实时 · 只含 Meta」 */
  platforms: string[];
  warnings: { message: string; params?: Params }[];
};

export type LiveQuery = {
  where?: unknown;
  /** 按时间属性过滤的日期范围（含两端），也是 {{range.from}} / {{range.to}} 的值 */
  range?: DateRange;
  /** 最多返回多少条（≤ 1,000） */
  limit?: number;
  /** 只用这些来源（绑定 id） */
  sources?: string[];
  /** 日期按哪个时区理解（默认本体设置的时区） */
  timezone?: string;
  /** {{object.x}} / {{params.x}}（关系遍历、动作用） */
  object?: Record<string, unknown>;
  params?: Record<string, unknown>;
  signal?: AbortSignal;
};

/** 集成的「去连接」地址（与 server/engine/tools.ts 的 integrationConnectUrl 同一个形状） */
export const connectUrlOf = (id: string) => `#/connections/integrations?id=${encodeURIComponent(id)}`;

export const platformOf = (s: SourceBinding): Platform => sourcePlatform(s);

/** 来源类型或 400（团队维护的类型走 stored） */
export function liveTypeOrFail(rt: OntologyRuntime, type: string): ObjectTypeDef {
  const t = rt.types.get(type);
  if (!t) throw new ApiError(400, msg("没有对象类型「{type}」"), { params: { type: String(type).slice(0, 80) }, code: "unknown_type" });
  if (t.origin !== "source") throw new ApiError(400, msg("「{type}」是团队维护的类型，不按实时查询"), { params: { type: t.title || t.name }, code: "not_live" });
  return t;
}

/** 按属性类型把来源里的值转成本体的值（宽松：转不过来是 null，不报错） */
export function coerceLive(p: Pick<PropertyDef, "type">, v: unknown): unknown {
  if (v === undefined || v === null) return null;
  switch (p.type) {
    case "number":
    case "currency":
    case "percentage": {
      const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
      return Number.isFinite(n) ? n : null;
    }
    case "boolean":
      return typeof v === "boolean" ? v : v === "true" ? true : v === "false" ? false : null;
    case "date":
      return typeof v === "string" ? (/^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null) : null;
    case "multi_select":
      return Array.isArray(v) ? v.map(String) : [String(v)];
    case "json":
      return v;
    default:
      return typeof v === "object" ? JSON.stringify(v) : String(v);
  }
}

const isPrivateCond = (props: Map<string, PropertyDef>, c: Condition) => {
  const p = props.get(c.property);
  return !!p && isPiiProperty(p) && c.op !== "eq" && c.op !== "in" && c.op !== "empty";
};

/** 校验 where：属性存在（含 _oid、_key），个人信息属性只能按完整值筛选 */
export function liveConditions(t: ObjectTypeDef, where: unknown): Condition[] {
  let conds: Condition[];
  try {
    conds = whereConditions(where);
  } catch (e) {
    if (e instanceof ExprError) throw new ApiError(400, e.message, { params: e.params, code: "bad_query" });
    throw e;
  }
  const props = new Map(t.properties.filter((p) => !p.retired).map((p) => [p.name, p]));
  for (const c of conds) {
    if (!props.has(c.property) && c.property !== "_oid" && c.property !== "_key")
      throw new ApiError(400, msg("「{type}」没有属性「{name}」"), { params: { type: t.title || t.name, name: c.property.slice(0, 60) }, code: "unknown_property" });
    if (isPrivateCond(props, c)) throw new ApiError(400, msg("「{name}」是个人信息，只能按完整值筛选"), { params: { name: props.get(c.property)!.title || c.property }, code: "pii_filter" });
  }
  return conds;
}

type Integrations = Map<string, Resource<IntegrationConfig>>;

async function integrationsBySlug(ctx: Context): Promise<Integrations> {
  const out: Integrations = new Map();
  for (const r of await resources(ctx, "integration")) {
    const slug = (r.data as IntegrationConfig | undefined)?.slug;
    if (slug && !out.has(slug)) out.set(slug, r as Resource<IntegrationConfig>);
  }
  return out;
}

/** 调用失败（ApiError）→ 来源错误 */
function errorOfApi(e: ApiError, integ: Resource<IntegrationConfig>): LiveSourceError {
  if (e.code === "integration_not_connected")
    return { code: "not_connected", message: e.source, params: e.params, status: e.status, next: { kind: "connect", integrationId: integ.id, connectUrl: connectUrlOf(integ.id) } };
  if (e.status === 504 || e.status === 502) return { code: "unreachable", message: e.source, params: e.params, status: e.status, next: { kind: "retry" } };
  return { code: "platform_error", message: e.source, params: e.params, status: e.status };
}

/** 平台回了非 2xx → 来源错误（平台原文不进，可能带凭据回显） */
function errorOfStatus(status: number, integ: Resource<IntegrationConfig>): LiveSourceError {
  const name = integ.name;
  if (status === 401 || status === 403)
    return { code: "auth_failed", message: msg("「{name}」拒绝了这次查询（HTTP {status}）：凭据可能已失效或缺少权限，重新连接后再试"), params: { name, status }, status, next: { kind: "connect", integrationId: integ.id, connectUrl: connectUrlOf(integ.id) } };
  if (status === 429) return { code: "rate_limited", message: msg("「{name}」限流了（HTTP 429），稍后再试"), params: { name }, status, next: { kind: "retry" } };
  return { code: "platform_error", message: msg("「{name}」返回了错误（HTTP {status}），稍后再试；一直这样就让 Kumi 检查这个动作"), params: { name, status }, status, next: { kind: "retry" } };
}

/**
 * Meta Insights 嫌这次要的数据太多（https://developers.facebook.com/docs/marketing-api/insights/best-practices ：
 * 超过单次数据量上限回 code 100 / error_subcode 1487534；同步请求太大回「Please reduce the amount of data you're asking for」）。
 * 官方建议按日期范围拆小再查：与单次响应过大走同一套降级。
 */
export function metaTooMuchData(platform: Platform, status: number, data: unknown): boolean {
  if (platform !== "meta" || status < 400 || !data || typeof data !== "object") return false;
  const err = (data as { error?: { error_subcode?: unknown; message?: unknown } }).error;
  return !!err && (err.error_subcode === 1487534 || (typeof err.message === "string" && /reduce the amount of data/i.test(err.message)));
}

/** 一个来源要不要日期：调用参数里用了 {{range.x}} */
const usesRange = (input: unknown) => templateVars(input).some((v) => v.startsWith("range."));

/** 下推：把能下推的条件写进 input（还没渲染的模板），返回新的 input */
function pushDown(s: SourceBinding, input: Record<string, unknown>, conds: Condition[]): Record<string, unknown> {
  let out = input;
  for (const f of s.filters ?? []) {
    const c = conds.find((x) => x.property === f.property && (f.ops.includes(x.op) || (x.op === "eq" && f.ops.includes("in"))));
    if (!c) continue;
    const value = c.op === "eq" && !f.ops.includes("eq") ? [c.value] : c.value;
    if (value === null || value === undefined || (Array.isArray(value) && !value.length)) continue;
    out = setPointer(out, f.param, f.template ? renderString(f.template, { value }) : value);
  }
  return out;
}

type SourceRun = { report: LiveSourceReport; rows: LiveRow[] };

/** 来源映射里的常量属性满足全部条件吗（不是常量的属性不管） */
function constantsMatch(s: SourceBinding, conds: Condition[]): boolean {
  return conds.every((c) => {
    const m = s.map[c.property];
    if (!m || typeof m !== "object" || !("const" in m)) return true;
    return matchCondition({ [c.property]: m.const }, c);
  });
}

/** 跑一个来源 */
async function runSource(
  ctx: Context,
  rt: OntologyRuntime,
  t: ObjectTypeDef,
  s: SourceBinding,
  integ: Resource<IntegrationConfig> | undefined,
  o: { conds: Condition[]; range?: DateRange; explicitRange: boolean; tz: string; share: number; deadline: AbortSignal; signal?: AbortSignal; object?: Record<string, unknown>; params?: Record<string, unknown> },
): Promise<SourceRun> {
  const platform = platformOf(s);
  const report: LiveSourceReport = { id: s.id, integration: s.integration, platform, label: platformLabel(platform, integ?.name || s.integration), calls: 0, rows: 0, truncated: false };
  const rows: LiveRow[] = [];
  if (!integ) {
    report.error = {
      code: "integration_missing",
      message: msg("还没有集成「{integration}」：先在「集成构建」里建好（{platform}），连接账号后再查"),
      params: { integration: s.integration, platform: report.label || s.integration },
      next: { kind: "build_integration", integration: s.integration, platform },
    };
    return { report, rows };
  }
  report.integrationId = integ.id;
  if (!integ.data.actions?.some((a) => a.name === s.action)) {
    report.error = {
      code: "action_missing",
      message: msg("集成「{name}」没有标准读动作「{action}」：让 Kumi 补上"),
      params: { name: integ.name, action: s.action },
      // 集成已有、只是少了这个标准读动作：让接入数据（Kumi）给这个集成补上，不另建（M2-2）
      next: { kind: "add_actions", integrationId: integ.id, integration: s.integration, name: integ.name, platform, actions: [s.action] },
    };
    return { report, rows };
  }
  const spec = standardAction(platform, s.action);
  const pageSize = s.page?.size?.value ?? spec?.page.size?.value;
  /** 页大小写在 input 的哪里（降级时减半要改它） */
  const sizeParam = s.page?.size?.param ?? spec?.page.size?.param;
  /** 当前页大小：单日仍过大时减半，之后整个来源都按减过的取 */
  let curSize = pageSize;
  let maxCalls = Math.max(1, Math.min(LIVE_MAX_CALLS, Math.ceil(o.share / (pageSize ?? PAGE_SIZE_GUESS))));
  const adjusted: LiveAdjusted = { retries: 0 };
  const props = t.properties.filter((p) => !p.retired);
  const byName = new Map(props.map((p) => [p.name, p]));
  const base = pushDown(s, structuredClone(s.input ?? {}), o.conds);
  const needRange = usesRange(base);
  // 带时刻的时间属性：平台按它自己的时区理解日期，下推时两边各放宽一天，再在内存里按指标时区精确过滤
  const timeProp = t.timeProperty ? byName.get(t.timeProperty) : undefined;
  const pushRange = o.range && timeProp?.type === "datetime" ? { from: addDays(o.range.from, -1), to: addDays(o.range.to, 1) } : o.range;
  // 日期块按顺序、首尾相接（降级时把当前块及以后按新跨度重切）
  let chunks: (DateRange | undefined)[] = needRange && pushRange && s.rangeChunkDays ? chunkRange(pushRange, s.rangeChunkDays) : [needRange ? pushRange : undefined];
  const setting = rt.settings.values ?? {};
  const style = s.page?.style ?? "none";
  let mapIssues = 0;
  /** offset 分页时平台给的总数（算覆盖率） */
  let knownTotal: number | null = null;
  let doneChunks = 0;
  let stopped: "budget" | "deadline" | null = null;
  const seen = new Set<string>();

  outer: for (let ci = 0; ci < chunks.length; ci++) {
    const chunk = chunks[ci];
    let input: Record<string, unknown>;
    try {
      input = renderInput(base, { setting, range: chunk, page: curSize ? { size: curSize } : {}, object: o.object, params: o.params });
    } catch (e) {
      if (!(e instanceof ExprError)) throw e;
      const name = String(e.params?.name ?? "");
      report.error = name.startsWith("setting.")
        ? { code: "input", message: msg("来源「{id}」要用设置「{setting}」，本体设置里还没填"), params: { id: s.id, setting: name.slice(8) }, next: { kind: "settings", setting: name.slice(8) } }
        : { code: "input", message: e.message, params: e.params };
      break;
    }
    if (curSize && sizeParam && (curSize !== pageSize || getPointer(input, sizeParam) === undefined)) input = setPointer(input, sizeParam, curSize);
    let offset = Number(s.page?.style === "offset" ? (getPointer(input, s.page.param) ?? 0) : 0) || 0;
    const firstPage = Number(s.page?.style === "page" ? (getPointer(input, s.page.param) ?? 1) : 1) || 1;
    let pageNo = firstPage;
    for (;;) {
      if (report.calls >= maxCalls || rows.length >= o.share) {
        stopped = "budget";
        break outer;
      }
      if (o.deadline.aborted) {
        stopped = "deadline";
        break outer;
      }
      let res;
      try {
        report.calls++;
        // 结果只进引擎计算、不进模型上下文：用引擎内部的单次上限（默认 8 MB），不用给模型看的 256 KB
        res = await callIntegration(ctx, integ, s.action, input, { signal: o.signal ? AbortSignal.any([o.signal, o.deadline]) : o.deadline, maxBytes: engineMaxResponseBytes() });
      } catch (e) {
        if (o.signal?.aborted) throw e;
        if (o.deadline.aborted) {
          stopped = "deadline";
          break outer;
        }
        if (e instanceof ApiError) {
          report.error = errorOfApi(e, integ);
          break outer;
        }
        throw e;
      }
      const overLimit = res.ok ? res.truncated : metaTooMuchData(platform, res.status, res.data);
      if (!res.ok && !overLimit) {
        report.error = errorOfStatus(res.status, integ);
        break outer;
      }
      if (overLimit) {
        // 单次响应过大：系统自己拆小再取，不交给用户决定。先把日期二分（当前块及以后都按新跨度切，免得每块都再撞一次）……
        const days = chunk ? rangeDays(chunk) : 0;
        if (chunk && days > 1) {
          const span = Math.ceil(days / 2);
          const rest = chunkRange({ from: chunk.from, to: chunks[chunks.length - 1]!.to }, span);
          const before = chunks.length - ci;
          chunks = [...chunks.slice(0, ci), ...rest];
          adjusted.retries++;
          adjusted.rangeDays = span;
          // 失败的这次不占预算；多出来的块按原计划给调用次数（仍不超过 25 次，超出照实算覆盖率）
          maxCalls = Math.min(LIVE_MAX_CALLS, maxCalls + 1 + Math.max(0, rest.length - before));
          ci--;
          continue outer;
        }
        // ……到单日（或不按日期取数）仍过大：页大小减半，游标 / 偏移不变（按页码翻页的回到这一块的第一页，重复的记录按主键去掉）
        if (curSize && sizeParam && curSize > 1) {
          curSize = Math.floor(curSize / 2);
          adjusted.retries++;
          adjusted.pageSize = curSize;
          input = setPointer(input, sizeParam, curSize);
          if (style === "page") input = setPointer(input, s.page!.param, (pageNo = firstPage));
          maxCalls = Math.min(LIVE_MAX_CALLS, Math.max(maxCalls + 1, Math.ceil(o.share / curSize)));
          continue;
        }
        const e = tooLargeError(integ.name, { day: chunk && days === 1 ? chunk.from : undefined, size: curSize && sizeParam ? curSize : undefined });
        report.error = { code: "too_large", message: e.message, params: e.params, next: { kind: "fix_integration", integrationId: integ.id, integration: s.integration, action: s.action } };
        break outer;
      }
      const data = res.data;
      if (style === "offset" && s.page!.total && data && typeof data === "object") {
        const total = Number(getPointer(data, s.page!.total));
        if (Number.isFinite(total)) knownTotal = total;
      }
      // 没有记录时平台常常不给这个键（GA4 的 rows）：当空页；整个响应不是 JSON 对象才算读不懂
      const raw = data && typeof data === "object" ? getPointer(data, s.items ?? "") : undefined;
      const items: unknown[] | null = Array.isArray(raw) ? raw : raw && typeof raw === "object" ? [raw] : raw === undefined || raw === null ? [] : null;
      if (!data || typeof data !== "object" || items === null) {
        report.error = { code: "bad_response", message: msg("「{name}」的返回里找不到记录（{pointer}）：检查数据包的 items"), params: { name: integ.name, pointer: s.items }, next: { kind: "fix_integration", integrationId: integ.id, integration: s.integration, action: s.action } };
        break outer;
      }
      for (const [i, rec] of items.entries()) {
        const { value, errors } = applyMap(rec, s.map, { setting });
        if (errors.length) mapIssues++;
        const row: Record<string, unknown> = {};
        for (const p of props) row[p.name] = coerceLive(p, value[p.name]);
        const key = keyOf(t, row);
        if (key === null) {
          mapIssues++;
          continue;
        }
        const oid = objectId(ctx.workspaceId, t.name, key);
        if (seen.has(oid)) continue;
        seen.add(oid);
        Object.assign(row, { _oid: oid, _key: key, _type: t.name, _origin: "source", _source: s.id, _platform: platform });
        if (o.explicitRange && o.range && timeProp) {
          const d = localDate(row[timeProp.name], o.tz);
          if (!d || !inRange(d, o.range)) continue;
        }
        if (!o.conds.every((c) => matchCondition(row, c))) continue;
        rows.push(maskRecord(props, row) as LiveRow);
        if (rows.length >= o.share) {
          // 这一页还有没看的记录：结果不完整
          if (i < items.length - 1) stopped = "budget";
          break;
        }
      }
      if (stopped) break outer;
      // 下一页
      const n = items.length;
      if (style === "cursor") {
        const more = s.page!.hasNext ? getPointer(data, s.page!.hasNext) : true;
        const next = s.page!.next ? getPointer(data, s.page!.next) : undefined;
        if (!more || next === undefined || next === null || next === "" || n === 0) break;
        input = setPointer(input, s.page!.param, next);
      } else if (style === "offset") {
        offset += n;
        const total = s.page!.total ? Number(getPointer(data, s.page!.total)) : NaN;
        if (n === 0 || (Number.isFinite(total) && offset >= total) || (curSize && n < curSize)) break;
        input = setPointer(input, s.page!.param, offset);
      } else if (style === "page") {
        const next = s.page!.next ? getPointer(data, s.page!.next) : undefined;
        if (n === 0 || (curSize && n < curSize) || (s.page!.next && (next === undefined || next === null))) break;
        pageNo = typeof next === "number" ? next : pageNo + 1;
        input = setPointer(input, s.page!.param, pageNo);
      } else break; // none / link_header（引擎不给响应头，只取第一页）
      if (report.calls >= maxCalls || rows.length >= o.share) {
        stopped = "budget";
        break outer;
      }
    }
    doneChunks++;
  }
  if (stopped) report.truncated = true;
  if (stopped === "deadline") report.timedOut = true;
  report.rows = rows.length;
  if (mapIssues) report.mapIssues = mapIssues;
  if (adjusted.retries) report.adjusted = adjusted;
  if (report.truncated) {
    const total = chunks.length > 1 && chunks[0] ? rangeDays({ from: chunks[0].from, to: chunks[chunks.length - 1]!.to }) : 0;
    const through = doneChunks > 0 && chunks[doneChunks - 1] ? chunks[doneChunks - 1]!.to : undefined;
    const ratio = total ? (through ? Math.min(1, rangeDays({ from: chunks[0]!.from, to: through }) / total) : 0) : knownTotal ? Math.min(1, rows.length / knownTotal) : null;
    report.coverage = { rows: rows.length, ratio, ...(through ? { through } : {}) };
  }
  return { report, rows };
}

/**
 * 实时查询一个来源类型。没有任何来源成功时抛 ApiError（409 integration_missing / integration_not_connected，或 502 live_failed），
 * details.sources 是每个来源的报告（含 next 引导）。
 */
export async function fetchLive(ctx: Context, rt: OntologyRuntime, type: string, q: LiveQuery = {}): Promise<LiveResult> {
  const t = liveTypeOrFail(rt, type);
  // 可见范围（scope.ts，P1 恒为空）与负责人条件（虚拟属性 owner，P1 N2）：负责人不在来源里，取回来后在 Kumi 里算出来再筛
  const scoped = scopedWhere(ctx, type, q.where, "live");
  const { where, conds: ownerConds } = takeOwnerWhere(t, scoped, ctx.userId ?? "");
  if (!ownerConds.length) return fetchLiveRaw(ctx, rt, t, { ...q, where });
  const limit = Math.max(1, Math.min(LIVE_MAX_ROWS, Math.floor(q.limit ?? LIVE_MAX_ROWS)));
  const r = await fetchLiveRaw(ctx, rt, t, { ...q, where, limit: LIVE_MAX_ROWS });
  const { filterByOwner } = await import("./owners.ts");
  const rows = await filterByOwner(ctx, rt, type, r.rows, ownerConds);
  return { ...r, rows: rows.slice(0, limit), truncated: r.truncated || rows.length > limit, coverage: { ...r.coverage, rows: Math.min(rows.length, limit) } };
}

async function fetchLiveRaw(ctx: Context, rt: OntologyRuntime, t: ObjectTypeDef, q: LiveQuery): Promise<LiveResult> {
  const conds = liveConditions(t, q.where);
  const tz = q.timezone || rt.settings.timezone || "UTC";
  const limit = Math.max(1, Math.min(LIVE_MAX_ROWS, Math.floor(q.limit ?? LIVE_MAX_ROWS)));
  const warnings: LiveResult["warnings"] = [];
  if (!t.sources?.length) throw new ApiError(400, msg("「{type}」没有来源绑定，查不了实时数据"), { params: { type: t.title || t.name }, code: "no_source" });
  // 来源里写死的常量（platform: { const: "meta" }）对不上条件的来源不用调（筛 Meta 时不调 Google Ads）
  const bindings = t.sources.filter((s) => (!q.sources || q.sources.includes(s.id)) && constantsMatch(s, conds));
  if (!bindings.length) return { rows: [], fetchedAt: Date.now(), truncated: false, ...(q.range ? { range: q.range } : {}), coverage: { rows: 0, ratio: 1 }, sources: [], platforms: [], warnings: [] };
  let range = q.range;
  if (!range && bindings.some((s) => usesRange(pushDown(s, s.input ?? {}, conds)))) {
    const today = dateInZone(Date.now(), tz);
    range = { from: addDays(today, -DEFAULT_RANGE_DAYS), to: addDays(today, -1) };
    warnings.push({ message: msg("没给日期范围，按最近 {days} 天查"), params: { days: DEFAULT_RANGE_DAYS } });
  }
  const integrations = await integrationsBySlug(ctx);
  const deadline = AbortSignal.timeout(liveTimeoutMs());
  const share = Math.max(1, Math.ceil(limit / bindings.length));
  const runs = await Promise.all(
    bindings.map((s) =>
      runSource(ctx, rt, t, s, integrations.get(s.integration), { conds, range, explicitRange: !!q.range, tz, share, deadline, signal: q.signal, object: q.object, params: q.params }),
    ),
  );
  const fetchedAt = Date.now();
  const ok = runs.filter((r) => !r.report.error || r.rows.length > 0);
  if (!ok.length) {
    const first = runs[0].report.error!;
    const allMissing = runs.every((r) => r.report.error?.code === "integration_missing");
    const allConnect = runs.every((r) => r.report.error?.next?.kind === "connect");
    throw new ApiError(allMissing || allConnect ? 409 : 502, first.message, {
      params: first.params,
      code: allMissing ? "integration_missing" : allConnect ? "integration_not_connected" : "live_failed",
      details: { type: t.name, sources: runs.map((r) => r.report), next: first.next },
    });
  }
  let rows = runs.flatMap((r) => r.rows);
  let truncated = runs.some((r) => r.report.truncated);
  if (rows.length > limit) {
    rows = rows.slice(0, limit);
    truncated = true;
  }
  if (runs.some((r) => r.report.timedOut)) warnings.push({ message: msg("实时查询超过 {seconds} 秒，结果不完整"), params: { seconds: Math.round(liveTimeoutMs() / 1000) } });
  for (const r of runs) if (r.report.error) warnings.push({ message: r.report.error.message, params: r.report.error.params });
  const ratios = runs.filter((r) => r.report.truncated).map((r) => r.report.coverage?.ratio ?? null);
  const coverage: LiveCoverage = { rows: rows.length, ratio: !truncated ? 1 : ratios.length && ratios.every((x) => x !== null) ? Math.min(...(ratios as number[])) : null };
  const through = runs.map((r) => r.report.coverage?.through).filter((x): x is string => !!x).sort()[0];
  if (through) coverage.through = through;
  // 计入「含哪些来源」：取到了记录，或者完整跑完（这段时间确实没有数据）
  const platforms = [...new Set(runs.filter((r) => r.rows.length > 0 || (!r.report.error && !r.report.truncated)).map((r) => r.report.label))];
  return { rows, fetchedAt, truncated, ...(range ? { range } : {}), coverage, sources: runs.map((r) => r.report), platforms, warnings };
}
