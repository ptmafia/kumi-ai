// live 模式（设计 §1.8、§2.4；计划 M1-6）：来源类型的对象在查询时调集成的标准读动作，用完即丢，不落盘。
// 流程（每个来源绑定一条线，多个来源并行、合并）：
//   1. 能下推的筛选写进调用参数（PushDown：param 是 input 的 JSON Pointer，template 里用 {{value}}）；
//   2. 渲染 input（{{setting.x}} {{range.from}} {{range.to}} {{page.size}} {{object.x}} {{params.x}}）；
//   3. 按 page / 日期块调用 callIntegration（引擎不翻页；单次最多 engineMaxResponseBytes()（默认 8 MB）；单次时限按这次查询剩下的时限给——
//      交互式不超过 INTEGRATION_TIMEOUT_MS，指标计算直接用剩下的时限，不被 30 秒卡住）：
//      带日期的来源把日期范围切成块（rangeChunkDays 为上限；要取不止一页时再按并发切细），块与块并行（每个来源最多
//      liveConcurrency() 路，标准动作可以更低，例如 Shopify 按查询成本限流只走 1 路），块里的游标 / 页码串行；
//      单次响应仍然过大时系统自己降级、不交给用户决定：带日期的来源把这一块日期二分重试（后面的块按学到的跨度切），
//      到单日仍过大再把页大小减半（动作支持页大小时），记在来源报告的 adjusted 里；全部用尽才报 too_large（说明试过什么、要人做的唯一一件事）；
//   4. applyMap 取属性、按属性类型把数字串转成数字；
//   5. 内存里补齐全部筛选（下推只是少取，结果以内存过滤为准）与日期范围（按时区）；
//   6. 用主键算确定性 _oid（shared/ontology/ids.ts，与 stored / 手动关联同一算法）；
//   7. 个人信息打码（contact / personal，shared/ontology/pii.ts）。
// 上限（主会话裁定）：交互式每次查询最多 1,000 条、20 秒；只进引擎计算、不进模型的取数（指标）可以放宽到
// liveEngineMaxRows() 条、liveSlowTimeoutMs() 秒（调用方传 engine / timeoutMs）。每个来源的调用次数 =
// ceil(分到的条数 / 页大小) + 块数 − 1（每块至少一次；交互式最多 25 次，引擎取数最多 400 次）；
// 超出返回 truncated、覆盖率与停下的原因（deadline 到时限 / budget 调用次数 / rows 条数上限 / partial 有日期块没取到）。
// 某块超时、连不上、平台 5xx / 429：在剩余时限内自动重试一次；仍失败就记下这一块、其余块照常取，结果标 partial（按取到的天数算覆盖率）。
// 错误按来源记下（缺集成 → 引导到「集成构建」；没连接 / 凭据被拒 → 引导去连接），只有全部来源都失败才整次失败。
// 提速（fix/stab-c1，3008 走查 P1-1）：
//   - 字段按需：调用方给了要用的属性（LiveQuery.fields，指标计算按度量给），标准动作声明了字段列表参数（Meta insights 的 fields）时，
//     只请求用得到的字段——只要花费时不带 actions / action_values（一页从 10–20 秒降到几秒）；只去掉只被没用到的数值属性引用的字段。
//   - 逐日取数按页数切块：标准动作声明了 pageMax（Meta insights 500）时，一块日期尽量一页取完（按这个来源上次每天多少行估），
//     不再把 7 天切成 7 个单天块；单次响应过大仍按上面的规则自动二分。
//     带重字段（actions / action_values，标准动作 heavyFields）时上限 100 = 不放大、照旧按并发切块（3008 真实 Meta：活动级 + 按天 +
//     actions 时 limit=500 回 400 或 30 秒超时）。Meta 400 未知错误 / 让减少数据量 / 临时不可用、放大的页超时：退回小页 → 拆日期 → 页减半；
//     权限 / 凭据 / 参数错误直接失败。失败时平台的 code / subcode / message 摘要进日志与 report.error.detail（fix/meta-day-400）。
//   - 缓存与合并、按平台限流与退避：见 live-cache.ts。
import { ApiError, resources, type Context } from "../store";
import { callIntegration, engineMaxResponseBytes, formatBytes, integrationTimeoutMs, type IntegrationCallResult } from "../integrations/engine.ts";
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
import { pageMaxFor, SHOPIFY_QUERIES, sourcePlatform, standardAction } from "../../shared/ontology/standard-actions.ts";
import { graphqlErrorsOf, graphqlStatus, platformFix, type PlatformFix } from "../../shared/ontology/platform-errors.ts";
import { hostedPlatformOf } from "../integrations/hosted.ts";
import { log } from "../log";
import { platformLabel } from "../../shared/ontology/labels.ts";
import type { IntegrationConfig, Resource } from "../../shared/types";
import type { ObjectTypeDef, Platform, PropertyDef, PushDown, SourceBinding } from "../../shared/ontology/types.ts";
import type { OntologyRuntime } from "./runtime.ts";
import { isMcpId, isProfileSourceId, mcpConnectUrl, mcpSourceIntegrations, sourceCaller, type SourceCaller } from "./mcp-source.ts";
import { isMcpPlatform } from "../../shared/ontology/standard-actions.ts";
import {
  acquirePlatform,
  cacheGet,
  cacheKeyOf,
  cachePut,
  callShared,
  flightOf,
  isBackgroundOrigin,
  liveCacheClosedTtlMs,
  liveCacheTodayTtlMs,
  liveCacheTtlFor,
  liveCacheTtlMs,
  liveGeneration,
  liveOrigin,
  noteLiveCall,
  noteLiveReuse,
  notePlatformOk,
  notePlatformPressure,
  notePlatformThrottled,
  sharedCall,
  singleFlight,
} from "./live-cache.ts";
import { progressSink, type LiveProgressSink } from "./live-progress.ts";

/** 每次查询最多这么多条 */
export const LIVE_MAX_ROWS = 1000;
/** 每个来源最多调用这么多次（Shopify 订单每页 40 条 → 25 次 = 1,000 条） */
export const LIVE_MAX_CALLS = 25;
/** 只进引擎的取数（指标）每个来源最多调用这么多次（时限先到的话以时限为准） */
export const LIVE_ENGINE_MAX_CALLS = 400;
/** 动作没有约定页大小时（Google Ads search 每页固定 10,000 行，靠日期切块），按每次 50 条估算调用次数 */
const PAGE_SIZE_GUESS = 50;
/** 没给日期范围、调用参数又要日期时：最近这么多天 */
export const DEFAULT_RANGE_DAYS = 30;
/** 总时长（毫秒）：默认 20 秒，ONTOLOGY_LIVE_TIMEOUT_MS 可调（测试用短的） */
export function liveTimeoutMs(): number {
  return envNumber("ONTOLOGY_LIVE_TIMEOUT_MS", 20_000);
}
/**
 * 慢步骤的总时长（毫秒）：指标计算这类本来就会显示「这一步比较慢，可以先去做别的」的取数，默认 60 秒，
 * ONTOLOGY_LIVE_SLOW_TIMEOUT_MS 可调。Meta insights 带 actions / action_values 时一页就要 10–20 秒。
 */
export function liveSlowTimeoutMs(): number {
  return envNumber("ONTOLOGY_LIVE_SLOW_TIMEOUT_MS", 60_000);
}
/** 每个来源同时取几块日期：默认 4，ONTOLOGY_LIVE_CONCURRENCY 可调（1–16；按平台限流考虑） */
export function liveConcurrency(): number {
  return Math.min(16, Math.max(1, Math.floor(envNumber("ONTOLOGY_LIVE_CONCURRENCY", 4))));
}
/**
 * 只进引擎计算、不进模型上下文的取数（指标）最多取多少条：默认 20,000（例如 300 个活动 × 30 天 = 9,000 行 campaign × 天），
 * ONTOLOGY_LIVE_ENGINE_MAX_ROWS 可调。
 */
export function liveEngineMaxRows(): number {
  return Math.max(1, Math.floor(envNumber("ONTOLOGY_LIVE_ENGINE_MAX_ROWS", 20_000)));
}
function envNumber(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}
/** 开关（默认开，写 0 关掉）：ONTOLOGY_LIVE_PRUNE_FIELDS 字段按需、ONTOLOGY_LIVE_PAGE_CHUNKS 按页数切块。出问题时可以单独关掉回到原来的取法 */
const switchOn = (name: string) => process.env[name] !== "0";

/** 截断时停下的原因：deadline 到时限、budget 调用次数用完、rows 条数到上限、partial 有日期块（或页）重试后仍没取到 */
export type LiveStop = "deadline" | "budget" | "rows" | "partial";
/** 时限导致截断时的提醒（指标结果换成带覆盖率的说法，按这个文案认出来去重） */
export const LIVE_SLOW_WARNING = msg("平台响应慢：{seconds} 秒内只取到一部分（{rows} 条），结果不完整");

export type LiveRow = Record<string, unknown> & { _oid: string; _key: string; _type: string; _origin: "source"; _source: string; _platform: Platform };

/** 下一步该做什么（界面与 Agent 照着引导） */
export type LiveNext =
  | { kind: "build_integration"; integration: string; platform: Platform; actions?: string[]; write?: boolean }
  /** 走 MCP 的平台（Ptengine）还没接：交给 Kumi 接入平台官方的 MCP 服务（OAuth 授权一次） */
  | { kind: "build_mcp"; integration: string; platform: Platform }
  | { kind: "add_actions"; integrationId: string; integration: string; name?: string; platform?: string; actions: string[]; write?: boolean; actionTitle?: string }
  | { kind: "fix_integration"; integrationId: string; integration: string; action: string }
  | { kind: "connect"; integrationId: string; connectUrl: string }
  | { kind: "settings"; setting: string }
  | { kind: "retry" };

export type LiveErrorCode = "integration_missing" | "action_missing" | "not_connected" | "auth_failed" | "setup_required" | "rate_limited" | "platform_error" | "too_large" | "bad_response" | "input" | "unreachable";
/** message 是 msg() 源文案（按 locale 翻译），params 不含个人信息 */
/**
 * 平台错误原文的摘要（引擎已脱敏，这里再截断）：只进日志与 report.error.detail（排查用），不进给用户的正文。
 * code / subcode / type / trace 是平台给的（Meta：error.code、error_subcode、type、fbtrace_id；Google：error.code、error.status）
 */
export type PlatformErrorDetail = { status: number; code?: number | string; subcode?: number; type?: string; message?: string; trace?: string; timeout?: boolean };
/** detail：平台错误原文的摘要（见 PlatformErrorDetail），不给用户看 */
export type LiveSourceError = { code: LiveErrorCode; message: string; params?: Params; status?: number; next?: LiveNext; detail?: PlatformErrorDetail };

/** 一个来源没取到的部分：几块、几天（不按日期取数时没有）、是不是平台超时 */
export type LiveFailed = { source: string; chunks: number; days?: number; timeout: boolean };

/** 覆盖率：取到几条、日期（或总数）覆盖了多少、连续覆盖到哪天；截断时 reason 是停下的原因；failed 是各来源没取到的部分 */
export type LiveCoverage = {
  rows: number;
  ratio: number | null;
  through?: string;
  reason?: LiveStop;
  failed?: LiveFailed[];
  /** 截断时只取到一部分的日期（那一块翻页翻到一半停了）：这些日期的数偏小，不能当完整的一天（按天的结果不给数） */
  partialDays?: string[];
  /** 截断时完全没取到的日期 */
  missingDays?: string[];
};

const PARTIAL_DAYS_TIMEOUT = msg("结果不完整：{platform} 有 {days} 天的数据这次没取到（平台超时），数字偏小");
const PARTIAL_DAYS_ERROR = msg("结果不完整：{platform} 有 {days} 天的数据这次没取到（平台报错），数字偏小");
const PARTIAL_SOME_TIMEOUT = msg("结果不完整：{platform} 有一部分数据这次没取到（平台超时），数字偏小");
const PARTIAL_SOME_ERROR = msg("结果不完整：{platform} 有一部分数据这次没取到（平台报错），数字偏小");
// 比率、平均这类：取不全时不一定偏小，只是按取到的部分算的（真实复测 2026-10-16）
const RATIO_DAYS_TIMEOUT = msg("结果不完整：{platform} 有 {days} 天的数据这次没取到（平台超时），比率只按取到的部分算，可能和全量有出入（不一定偏小）");
const RATIO_DAYS_ERROR = msg("结果不完整：{platform} 有 {days} 天的数据这次没取到（平台报错），比率只按取到的部分算，可能和全量有出入（不一定偏小）");
const RATIO_SOME_TIMEOUT = msg("结果不完整：{platform} 有一部分数据这次没取到（平台超时），比率只按取到的部分算，可能和全量有出入（不一定偏小）");
const RATIO_SOME_ERROR = msg("结果不完整：{platform} 有一部分数据这次没取到（平台报错），比率只按取到的部分算，可能和全量有出入（不一定偏小）");
/** 有块没取到时的提醒（指标结果按这几句认出来去重） */
export const LIVE_PARTIAL_WARNINGS: readonly string[] = [PARTIAL_DAYS_TIMEOUT, PARTIAL_DAYS_ERROR, PARTIAL_SOME_TIMEOUT, PARTIAL_SOME_ERROR, RATIO_DAYS_TIMEOUT, RATIO_DAYS_ERROR, RATIO_SOME_TIMEOUT, RATIO_SOME_ERROR];
/** 合计类的「有块没取到，数字偏小」→ 比率的说法（参数不变） */
export function ratioPartialWarning<T extends { message: string; params?: Params }>(w: T): T {
  const i = ([PARTIAL_DAYS_TIMEOUT, PARTIAL_DAYS_ERROR, PARTIAL_SOME_TIMEOUT, PARTIAL_SOME_ERROR] as string[]).indexOf(w.message);
  return i < 0 ? w : { ...w, message: [RATIO_DAYS_TIMEOUT, RATIO_DAYS_ERROR, RATIO_SOME_TIMEOUT, RATIO_SOME_ERROR][i] };
}

/** 有块没取到：说哪个平台少了几天、是超时还是报错、数字偏小（平台的问题，不叫用户缩小范围） */
export function partialWarning(failed: LiveFailed[]): { message: string; params: Params } {
  const platform = [...new Set(failed.map((f) => f.source))].join("、");
  const timeout = failed.some((f) => f.timeout);
  const days = failed.every((f) => f.days) ? failed.reduce((a, f) => a + f.days!, 0) : 0;
  if (days) return { message: timeout ? PARTIAL_DAYS_TIMEOUT : PARTIAL_DAYS_ERROR, params: { platform, days } };
  return { message: timeout ? PARTIAL_SOME_TIMEOUT : PARTIAL_SOME_ERROR, params: { platform } };
}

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
  /** 截断时停下的原因（没截断就没有这个字段） */
  stopped?: LiveStop;
  /** 有记录转不过来（例如日期格式不对）：条数，不带值 */
  mapIssues?: number;
  /** 单次响应过大时系统自动做的降级：重试了几次、日期块最后缩到几天、页大小最后减到几条（没降级就没有这个字段） */
  adjusted?: LiveAdjusted;
  /** 重试后仍没取到的块（其余块照常取了；全部没取到时是 error） */
  failed?: Omit<LiveFailed, "source">;
  error?: LiveSourceError;
  /** 实际调用的不是来源自己的动作时写上（按商品直接读库存：get_product_inventory） */
  via?: string;
  /** 截断时只取到一部分 / 完全没取到的日期（见 LiveCoverage） */
  gaps?: { partialDays: string[]; missingDays: string[] };
  /** 来源自己说明的不完整（Kumi 自己答的读动作：只看了最近 N 页、有页面没取到）：结果标 truncated，说明进 warnings */
  notices?: { message: string; params?: Params }[];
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
  /** 取数时刻（缓存命中时是当初取数的时刻） */
  fetchedAt: number;
  /** 命中了短期缓存：数据是多少毫秒前取的（现取的没有这个字段） */
  cacheAgeMs?: number;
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
  /** 最多返回多少条（≤ 1,000；engine 时 ≤ liveEngineMaxRows()，默认就是这个上限） */
  limit?: number;
  /** 结果只进引擎计算、不进模型（指标）：条数与调用次数上限放宽 */
  engine?: boolean;
  /** 总时长（毫秒），默认 liveTimeoutMs()；慢步骤传 liveSlowTimeoutMs() */
  timeoutMs?: number;
  /** 只用这些来源（绑定 id） */
  sources?: string[];
  /** 日期按哪个时区理解（默认本体设置的时区） */
  timezone?: string;
  /** {{object.x}} / {{params.x}}（关系遍历、动作用） */
  object?: Record<string, unknown>;
  params?: Record<string, unknown>;
  signal?: AbortSignal;
  /**
   * 调用方只要合计（指标不按日期分组、度量都是求和）：标准动作声明了 aggregate 的来源（Meta insights）按整段日期汇总取，
   * 每块不再按天拆成多行，也不为并行再把日期切细（复测 P2）。行的日期是那一块的第一天
   */
  aggregate?: boolean;
  /**
   * 这次用得到的属性（指标计算按度量、筛选、分组给）：标准动作声明了字段列表参数时只请求用得到的字段。不给 = 全部字段
   */
  fields?: string[];
  /**
   * 分步进度（只给界面，live-progress.ts）：分段取完、限流等待、拆小再取、按商品读库存时通知。不给时用当前工具调用挂上的；
   * 只是旁路通知，不改取数（回调出错吞掉），也不进缓存键
   */
  onProgress?: LiveProgressSink;
};

/** 集成的「去连接」地址（与 server/engine/tools.ts 的 integrationConnectUrl 同一个形状）；MCP 连接（Ptengine 这类走 MCP 的来源）去 MCP 连接页 */
// 导入的 Ptengine 档案：「去连接」是档案详情（重新连接，server/integrations/ptengine）
export const connectUrlOf = (id: string) => (isMcpId(id) ? mcpConnectUrl(id) : isProfileSourceId(id) ? `#/assets/${encodeURIComponent(id)}` : `#/connections/integrations?id=${encodeURIComponent(id)}`);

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
  // 属性写成了标题或同义词（「商品名」「product_name」）：认成那个属性，不报「没有属性」
  const alias = new Map<string, string>();
  for (const p of props.values()) for (const w of [p.title, ...(p.synonyms ?? [])]) if (w && !props.has(w) && !alias.has(w.toLowerCase())) alias.set(w.toLowerCase(), p.name);
  conds = conds.map((c) => (props.has(c.property) || c.property === "_oid" || c.property === "_key" || !alias.has(c.property.toLowerCase()) ? c : { ...c, property: alias.get(c.property.toLowerCase())! }));
  for (const c of conds) {
    if (!props.has(c.property) && c.property !== "_oid" && c.property !== "_key")
      throw new ApiError(400, msg("「{type}」没有属性「{name}」（可以按：{names}）"), { params: { type: t.title || t.name, name: c.property.slice(0, 60), names: [...props.values()].filter((p) => !isPiiProperty(p)).map((p) => p.name).slice(0, 30).join(", ") }, code: "unknown_property" });
    if (isPrivateCond(props, c)) throw new ApiError(400, msg("「{name}」是个人信息，只能按完整值筛选"), { params: { name: props.get(c.property)!.title || c.property }, code: "pii_filter" });
  }
  // 编号属性的值一律按文字比（模型常把商品编号写成数字，或写成 gid://shopify/Product/123）
  return conds.map((c) => (props.get(c.property)?.type === "identifier" ? { ...c, value: idValue(c.value) } : c));
}

/** 编号的写法统一：数字转文字，gid://平台/类型/123 取末尾的编号 */
function idValue(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(idValue);
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  if (typeof v === "string") {
    const m = /^gid:\/\/[a-z]+\/[A-Za-z]+\/(\d+)$/.exec(v.trim());
    return m ? m[1] : v;
  }
  return v;
}

type Integrations = Map<string, Resource<IntegrationConfig>>;

/** 来源标识 → 集成；走 MCP 的平台（Ptengine）是地址对得上的 MCP 连接（mcp-source.ts，当成集成用）。同一个标识系统集成优先 */
async function integrationsBySlug(ctx: Context): Promise<Integrations> {
  const out: Integrations = new Map();
  for (const r of await resources(ctx, "integration")) {
    const slug = (r.data as IntegrationConfig | undefined)?.slug;
    if (slug && !out.has(slug)) out.set(slug, r as Resource<IntegrationConfig>);
  }
  for (const r of await mcpSourceIntegrations(ctx)) if (!out.has(r.data.slug)) out.set(r.data.slug, r);
  return out;
}

/** 调用失败（ApiError）→ 来源错误 */
function errorOfApi(e: ApiError, integ: Resource<IntegrationConfig>): LiveSourceError {
  if (e.code === "integration_not_connected") {
    // 多个 Ptengine 档案时实际失效的那个档案（params.connectId）不一定是这个来源选中的集成：「去连接」指向失效的那个
    const target = typeof e.params?.connectId === "string" && isProfileSourceId(e.params.connectId) ? e.params.connectId : integ.id;
    return { code: "not_connected", message: e.source, params: e.params, status: e.status, next: { kind: "connect", integrationId: target, connectUrl: connectUrlOf(target) } };
  }
  if (e.status === 504 || e.status === 502) return { code: "unreachable", message: e.source, params: e.params, status: e.status, next: { kind: "retry" } };
  return { code: "platform_error", message: e.source, params: e.params, status: e.status };
}

/**
 * 平台回了非 2xx → 来源错误（平台原文不进，可能带凭据回显）。fix：认得出的平台错误的具体修法（shared/ontology/platform-errors.ts platformFix，
 * C 成熟连接）——凭据 / 开通 / 权限问题按 auth_failed 给「去连接」，编号对不上给「改设置」（setting：这个来源用到的设置），版本下线让 Kumi 改集成
 */
function errorOfStatus(status: number, integ: Resource<IntegrationConfig>, fix?: PlatformFix | null, o: { setting?: string; action?: string } = {}): LiveSourceError {
  const name = integ.name;
  if (fix && fix.kind !== "rate") {
    const params = { ...(fix.params ?? {}), name };
    // 凭据失效（令牌被撤销、授权过期）：重新连接；连接是好的、缺权限或平台那边没开通：setup_required——不说「还没连接」（代码复核 Important 1），
    // 下一步照样是打开集成（修法里写着去哪改）
    if (fix.kind === "auth") return { code: "auth_failed", message: fix.key, params, status, next: { kind: "connect", integrationId: integ.id, connectUrl: connectUrlOf(integ.id) } };
    if (fix.kind === "setup") return { code: "setup_required", message: fix.key, params, status, next: { kind: "connect", integrationId: integ.id, connectUrl: connectUrlOf(integ.id) } };
    if (fix.kind === "not_found" && o.setting) return { code: "platform_error", message: fix.key, params, status, next: { kind: "settings", setting: o.setting } };
    return { code: "platform_error", message: fix.key, params, status, next: fix.kind === "version" && o.action ? { kind: "fix_integration", integrationId: integ.id, integration: integ.data.slug, action: o.action } : { kind: "connect", integrationId: integ.id, connectUrl: connectUrlOf(integ.id) } };
  }
  if (status === 401 || status === 403)
    return { code: "auth_failed", message: msg("「{name}」拒绝了这次查询（HTTP {status}）：凭据可能已失效或缺少权限，重新连接后再试"), params: { name, status }, status, next: { kind: "connect", integrationId: integ.id, connectUrl: connectUrlOf(integ.id) } };
  if (status === 429) return { code: "rate_limited", message: msg("「{name}」限流了（HTTP 429），稍后再试"), params: { name }, status, next: { kind: "retry" } };
  // 5xx 是平台那边的问题（超时、过载）：不叫人去检查动作
  if (status >= 500) return { code: "platform_error", message: msg("「{name}」暂时出错了（HTTP {status}），是平台那边的问题，稍后再试"), params: { name, status }, status, next: { kind: "retry" } };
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

const DETAIL_MAX = 300;
const cut = (v: unknown): string | undefined => (typeof v === "string" && v ? (v.length > DETAIL_MAX ? v.slice(0, DETAIL_MAX) + "…" : v) : undefined);

/** 平台错误响应 → 摘要（只取 code、subcode、type、message、trace；响应体已由引擎脱敏） */
export function platformErrorDetail(status: number, data: unknown): PlatformErrorDetail {
  const d: PlatformErrorDetail = { status };
  if (typeof data === "string") {
    const m = cut(data);
    if (m) d.message = m;
    return d;
  }
  if (!data || typeof data !== "object") return d;
  const top = data as Record<string, unknown>;
  const err = (Array.isArray(top.errors) ? top.errors[0] : top.error && typeof top.error === "object" ? top.error : top) as Record<string, unknown> | undefined;
  if (!err || typeof err !== "object") return d;
  const code = typeof err.code === "number" || typeof err.code === "string" ? err.code : undefined;
  if (code !== undefined) d.code = code;
  const sub = Number(err.error_subcode);
  if (Number.isFinite(sub) && err.error_subcode !== undefined) d.subcode = sub;
  const type = cut(typeof err.type === "string" ? err.type : typeof err.status === "string" ? err.status : undefined);
  if (type) d.type = type;
  const m = cut(typeof err.message === "string" ? err.message : typeof top.error === "string" ? top.error : undefined);
  if (m) d.message = m;
  const trace = cut(err.fbtrace_id);
  if (trace) d.trace = trace;
  return d;
}

/** 来源失败时记日志：平台、动作、平台的 code / subcode / message（摘要），排查用 */
function logSourceFailure(s: SourceBinding, platform: Platform, err: LiveSourceError, range?: DateRange, size?: number): void {
  log.warn("[ontology] 实时取数失败", { source: s.id, integration: s.integration, action: s.action, platform, code: err.code, status: err.status, range: range ? `${range.from}~${range.to}` : undefined, pageSize: size, platformError: err.detail });
}

/**
 * Meta 对「这次要的太重」常见的几种回法（不是权限 / 参数问题）：code 1「An unknown error occurred」/「Please reduce the amount of data…」、
 * code 2 临时不可用、is_transient、消息里说超时；code 100 只在消息是这几种时算（code 100 本身是参数错误）。
 * 凭据（190）、权限（10、200–299）、账号（803）一律不算——按「页减半 → 拆日期」降级没用，直接失败。
 */
export function metaHeavyRequest(platform: Platform, status: number, data: unknown): boolean {
  if (platform !== "meta" || status < 400 || !data || typeof data !== "object") return false;
  const err = (data as { error?: { code?: unknown; message?: unknown; is_transient?: unknown } }).error;
  if (!err || typeof err !== "object") return false;
  const code = Number(err.code);
  if (code === 190 || code === 10 || code === 803 || (code >= 200 && code <= 299)) return false;
  if (code === 1 || code === 2 || err.is_transient === true) return true;
  return typeof err.message === "string" && /unknown error|reduce the amount of data|temporarily unavailable|time ?out|timed out|try again later/i.test(err.message);
}

/**
 * Meta 限流（https://developers.facebook.com/docs/graph-api/overview/rate-limiting ）：HTTP 400 / 403 带 code 4、17、32、613、80000–80014，
 * 不是 429。按限流处理（退避后重试一次），不当成「动作有问题」。
 */
export function metaThrottled(platform: Platform, status: number, data: unknown): boolean {
  if (platform !== "meta" || status < 400 || !data || typeof data !== "object") return false;
  const code = Number((data as { error?: { code?: unknown } }).error?.code);
  return [4, 17, 32, 613].includes(code) || (code >= 80000 && code <= 80014);
}

/** GraphQL 响应带 errors、又取不到记录（items 指向的位置是空的）：算这次调用失败 */
export function graphqlFailed(data: unknown, items: string | undefined): boolean {
  if (!graphqlErrorsOf(data).length) return false;
  const raw = data && typeof data === "object" ? getPointer(data, items ?? "") : undefined;
  return raw === undefined || raw === null;
}

/** 从映射式里收集引用的 JSON Pointer（path / find.path 之外的常量不算） */
function mapPointers(m: unknown): string[] {
  if (typeof m === "string") return [m];
  if (!m || typeof m !== "object" || "const" in m) return [];
  const p = (m as { path?: unknown }).path;
  return typeof p === "string" ? [p] : [];
}

const NUMERIC = new Set(["number", "currency", "percentage"]);

/**
 * 重字段一起取（r14 验收前复测：「上个月转化」转化数、转化价值、ROAS、CPA 各带一种重字段，按字段不同各取一遍、每遍 15–47 秒）：
 * 这次要用的属性里有被重字段（标准动作 heavyFields，Meta 的 actions / action_values）引用的，就不按需裁字段、取整行——
 * 同一段日期、同样条件的几个转化类指标落在同一个缓存键上，同一句话里算几个也只取一次（同查询合并 + 短期缓存）。
 * 只要花费这类不碰重字段的照旧裁掉重字段（一页几秒）。返回 undefined = 不裁。
 */
/** 来源里有按查询成本限流、只能一路一路取的标准动作（Shopify，concurrency: 1）：同一类数据的几次查询不要同时发，免得互相抢额度、都被限流 */
export function costLimitedSource(t: Pick<ObjectTypeDef, "sources">): boolean {
  return (t.sources ?? []).some((s) => standardAction(platformOf(s), s.action)?.concurrency === 1);
}

export function liveFieldsFor(t: Pick<ObjectTypeDef, "sources">, fields: string[] | undefined): string[] | undefined {
  if (!fields) return fields;
  const need = new Set(fields);
  for (const s of t.sources ?? []) {
    const heavy = standardAction(platformOf(s), s.action)?.heavyFields?.fields;
    if (!heavy?.length) continue;
    for (const [prop, expr] of Object.entries(s.map ?? {}))
      if (need.has(prop) && mapPointers(expr).some((ptr) => heavy.includes(ptr.split("/")[1] ?? ""))) return undefined;
  }
  return fields;
}

/**
 * 字段按需：input[param] 是逗号分隔的字段列表时，去掉只被「这次用不到的数值属性」引用的字段（例如只要花费时去掉 actions、action_values）。
 * 没被任何属性引用的字段、被非数值属性（编号、名称、日期、币种）引用的字段一律保留（它们决定行与主键）；至少留一个字段。
 * 列表里有模板（{{…}}）或不是字符串时原样返回。
 */
export function pruneFields(input: Record<string, unknown>, param: string, map: Record<string, unknown>, props: Pick<PropertyDef, "name" | "type">[], needed: Iterable<string>): Record<string, unknown> {
  const list = getPointer(input, param);
  if (typeof list !== "string" || list.includes("{{")) return input;
  const need = new Set(needed);
  const typeOf = new Map(props.map((p) => [p.name, p.type]));
  /** 字段 → 引用它的属性 */
  const users = new Map<string, string[]>();
  for (const [prop, expr] of Object.entries(map))
    for (const ptr of mapPointers(expr)) {
      const head = ptr.split("/")[1];
      if (head) users.set(head, [...(users.get(head) ?? []), prop]);
    }
  const tokens = list.split(",").map((x) => x.trim()).filter(Boolean);
  const keep = tokens.filter((tok) => {
    const by = users.get(tok);
    if (!by?.length) return true;
    return by.some((p) => need.has(p) || !NUMERIC.has(typeOf.get(p) ?? ""));
  });
  if (!keep.length || keep.length === tokens.length) return input;
  return setPointer(input, param, keep.join(","));
}

/** 按页数切块时，不知道一个来源每天多少行时的估计 */
const ROWS_PER_DAY_GUESS = 50;
/** 每个来源上次每天多少行（工作空间 + 集成 + 来源）：按页数切块用；没有下推筛选的取数才记 */
const rowsPerDay = new Map<string, number>();

/** 一个来源要不要日期：调用参数里用了 {{range.x}} */
const usesRange = (input: unknown) => templateVars(input).some((v) => v.startsWith("range."));

/** 一次最多下推这么多个值（Shopify 搜索语法的长度有限；更多时不下推，取回来在内存里筛） */
export const PUSHDOWN_VALUES_MAX = 50;
/** lookup 一个也没对上时下推的值：编号查不到任何对象 */
const NO_MATCH = "0";

/** 搜索语法里的值：quote 时加双引号（里面的 \ 与 " 转义） */
const searchValue = (v: unknown, quote?: boolean) => {
  const s = String(v);
  return quote ? `"${s.replace(/[\\"]/g, (c) => "\\" + c)}"` : s;
};

/** 一个条件下推后的写法：按 each / join / quote 拼成字符串（没有这些时照旧按 template 渲染） */
function renderPush(f: PushDown, value: unknown): unknown {
  if (f.each === undefined && f.join === undefined && !f.quote) return f.template ? renderString(f.template, { value }) : value;
  const list = (Array.isArray(value) ? value : [value]).filter((x) => x !== null && x !== undefined && String(x) !== "");
  const joined = list.map((x) => (f.each ?? "{{value}}").split("{{value}}").join(searchValue(x, f.quote))).join(f.join ?? ",");
  return f.template ? f.template.split("{{value}}").join(joined) : joined;
}

/**
 * lookup 下推的准备：条件写的是关联对象的属性（款式按商品链接名 / 商品名筛）时，先按它查出关联对象，取它们的编号。
 * 返回 filters 的下标 → 要下推的值；查不了（值太多、出错）的不放（不下推，照旧取回来在内存里筛）
 */
async function lookupValues(ctx: Context, rt: OntologyRuntime, s: SourceBinding, conds: Condition[], signal?: AbortSignal): Promise<Map<number, unknown[]>> {
  const out = new Map<number, unknown[]>();
  for (const [i, f] of (s.filters ?? []).entries()) {
    if (!f.lookup) continue;
    // 名称「包含」也先查出关联对象的编号（真实复测 r3 q4b：按「商品名称 contains Regina Pro」算库存时翻了全店款式、到时限被判成没取全，
    // 其实只有 7 件商品；查商品那一步一页 250 件、几页就完，再按编号直接读）
    const c = conds.find((x) => x.property === f.property && (((x.op === "eq" || x.op === "in") && f.ops.includes(x.op)) || (x.op === "contains" && typeof x.value === "string" && x.value.trim().length >= 2)));
    if (!c) continue;
    const values = (Array.isArray(c.value) ? c.value : [c.value]).filter((x) => x !== null && x !== undefined && x !== "");
    if (!values.length || values.length > PUSHDOWN_VALUES_MAX || !rt.types.has(f.lookup.type)) continue;
    try {
      // 关联对象按名称找时（商品名不下推）要把关联类型整个看一遍：按引擎的条数上限取（商品一页 250 件，几页就完），不止交互式的 1,000 条
      const r = await fetchLive(ctx, rt, f.lookup.type, { where: { [f.lookup.by]: c.op === "contains" ? { contains: values[0] } : { in: values } }, signal, engine: true });
      if (r.sources.some((x) => x.error) && !r.rows.length) continue;
      const took = [...new Set(r.rows.map((x) => x[f.lookup!.take]).filter((x) => x !== null && x !== undefined && x !== "").map(String))];
      if (took.length > PUSHDOWN_VALUES_MAX || (r.truncated && !took.length)) continue;
      out.set(i, took.length ? took : [NO_MATCH]);
    } catch (e) {
      if (signal?.aborted) throw e;
    }
  }
  return out;
}

/** 下推：把能下推的条件写进 input（还没渲染的模板），返回新的 input；lookups 是 lookupValues 查好的值 */
function pushDown(s: SourceBinding, input: Record<string, unknown>, conds: Condition[], lookups?: Map<number, unknown[]>): Record<string, unknown> {
  let out = input;
  for (const [i, f] of (s.filters ?? []).entries()) {
    let value: unknown;
    if (f.lookup) {
      const got = lookups?.get(i);
      if (!got) continue;
      value = got;
    } else {
      const c = conds.find((x) => x.property === f.property && (f.ops.includes(x.op) || (x.op === "eq" && f.ops.includes("in"))));
      if (!c) continue;
      value = c.op === "eq" && !f.ops.includes("eq") ? [c.value] : c.value;
    }
    if (value === null || value === undefined || (Array.isArray(value) && (!value.length || value.length > PUSHDOWN_VALUES_MAX))) continue;
    const rendered = renderPush(f, value);
    const prev = getPointer(out, f.param);
    out = setPointer(out, f.param, f.append && typeof prev === "string" && prev.trim() ? `${prev} ${rendered}` : rendered);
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

/** 一块日期（不按日期取数的来源只有一块、range 为空）：取到的行按块存，最后按日期顺序合并；failed = 重试后仍没取到；items = 平台回了几条（筛选前） */
type Job = { range?: DateRange; rows: LiveRow[]; done: boolean; failed?: boolean; items?: number };

/** 重试一次可能就好的失败：超时、连不上、平台 5xx、限流 */
const transient = (e: LiveSourceError) => e.code === "unreachable" || e.code === "rate_limited" || (e.code === "platform_error" && (e.status ?? 0) >= 500);
const isTimeout = (e: LiveSourceError) => e.status === 504 || e.status === 408;
/** 「请求太重 / 超时」降级时页大小最小减到这么多（再小也没用，按平台问题算这一块没取到）；太大到读不了（too_large）仍可减到 1 */
const HEAVY_MIN_PAGE = 25;
/** 重字段时按页数切块的页大小上限覆盖值（不写 = 标准动作 heavyFields.pageMax，Meta insights 100） */
const heavyPageMax = () => {
  const v = Number(process.env.ONTOLOGY_LIVE_HEAVY_PAGE_MAX);
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : undefined;
};
/** 还没有一块取到、已经有这么多块重试后仍失败：整个来源按失败停下（平台整体不可用，不再一块块试） */
const FAILED_JOBS_HALT = 3;

/** 按商品直接读库存的动作：一次最多几件商品（查询成本：每件 100 个款式，5 件约 500 多点，在 1,000 点以内） */
const INVENTORY_ACTION = "get_product_inventory";
const INVENTORY_BATCH = 5;
/** 一次问的商品超过这么多件时不走直接读（照旧按商品编号下推款式） */
const INVENTORY_MAX = 25;

/** 映射里取自这个路径的属性名（例如 /product/handle → product_handle） */
const mappedFrom = (s: SourceBinding, path: string): string | undefined =>
  Object.entries(s.map).find(([, m]) => (typeof m === "string" ? m : m && typeof m === "object" && "path" in m ? (m as { path?: unknown }).path : undefined) === path)?.[0];

/**
 * 按商品直接读库存（Shopify 款式来源、条件里有商品链接名或商品编号、集成里有 get_product_inventory）：
 * 一次调用取这几件商品连同各自的款式，拼成 list_product_variants 的节点形状、照来源的映射出行；
 * 不翻全店款式，也不用先查商品编号。走不了（没有这个动作、没有按商品的条件、商品太多、某件商品款式超过 100 个、调用失败）时返回 null，照旧按下推取。
 */
async function directInventory(
  ctx: Context,
  rt: OntologyRuntime,
  t: ObjectTypeDef,
  s: SourceBinding,
  integ: Resource<IntegrationConfig>,
  report: LiveSourceReport,
  o: { conds: Condition[]; deadlineAt: number; deadline: AbortSignal; engine?: boolean; signal?: AbortSignal; share: number; progress?: LiveProgressSink },
  /** 按商品名先查出来的商品编号（lookup）：没有链接名 / 编号条件时按它们读 */
  lookedUp?: string[],
): Promise<LiveRow[] | null> {
  if (platformOf(s) !== "shopify" || s.action !== "list_product_variants" || s.items !== "/data/productVariants/nodes" || !switchOn("ONTOLOGY_LIVE_DIRECT_INVENTORY")) return null;
  const action = integ.data.actions?.find((a) => a.name === INVENTORY_ACTION && (a.effect ?? "read") === "read");
  if (!action) return null;
  const constQuery = (action.input as { properties?: { query?: { const?: unknown } } } | undefined)?.properties?.query?.const;
  if (constQuery !== undefined && constQuery !== SHOPIFY_QUERIES.get_product_inventory) return null;
  const values = (prop: string | undefined): string[] | null => {
    if (!prop) return null;
    const c = o.conds.find((x) => x.property === prop && (x.op === "eq" || x.op === "in"));
    if (!c) return null;
    const list = [...new Set((Array.isArray(c.value) ? c.value : [c.value]).filter((x) => x !== null && x !== undefined && x !== "").map((x) => String(idValue(x))))];
    return list.length && list.length <= INVENTORY_MAX ? list : null;
  };
  const handles = values(mappedFrom(s, "/product/handle"));
  const ids = handles ? null : (values(mappedFrom(s, "/product/legacyResourceId")) ?? (lookedUp?.length && lookedUp.length <= INVENTORY_MAX ? lookedUp : null))?.filter((x) => /^\d+$/.test(x));
  const keys = handles ?? (ids?.length ? ids : null);
  if (!keys) return null;
  const props = t.properties.filter((p) => !p.retired);
  const setting = rt.settings.values ?? {};
  const platform = platformOf(s);
  const gateKey = `${ctx.workspaceId}|${integ.id}`;
  const signal = o.signal ? AbortSignal.any([o.signal, o.deadline]) : o.deadline;
  const rows: LiveRow[] = [];
  const seen = new Set<string>();
  let calls = 0;
  o.progress?.({ platform: report.label, kind: "read", count: keys.length });
  for (let i = 0; i < keys.length; i += INVENTORY_BATCH) {
    const part = keys.slice(i, i + INVENTORY_BATCH);
    const query = handles ? `handle:${part.map((h) => searchValue(h, /[\s,:()"]/.test(h))).join(",")}` : `(${part.map((x) => `id:${x}`).join(" OR ")})`;
    const leftNow = o.deadlineAt - Date.now();
    if (leftNow <= 0) return null;
    const release = await acquirePlatform(gateKey, signal);
    if (!release) {
      if (o.signal?.aborted) throw o.signal.reason;
      return null;
    }
    let res;
    try {
      calls++;
      noteLiveCall(ctx.workspaceId);
      res = await callIntegration(ctx, integ, INVENTORY_ACTION, { variables: { first: part.length, query } }, { signal, maxBytes: engineMaxResponseBytes(), timeoutMs: o.engine ? leftNow : Math.min(integrationTimeoutMs(), leftNow) });
    } catch (e) {
      if (o.signal?.aborted) throw e;
      log.info("[ontology] 按商品直接读库存失败，改按款式下推", { source: s.id, error: e instanceof Error ? e.message : String(e) });
      report.calls += calls;
      return null;
    } finally {
      release();
    }
    const products = res.ok ? getPointer(res.data, "/data/products/nodes") : undefined;
    if (!Array.isArray(products)) {
      log.info("[ontology] 按商品直接读库存没拿到商品，改按款式下推", { source: s.id, status: res.status });
      report.calls += calls;
      return null;
    }
    notePlatformOk(gateKey);
    for (const p of products as Record<string, unknown>[]) {
      const variants = (p?.variants ?? {}) as { nodes?: unknown; pageInfo?: { hasNextPage?: unknown } };
      // 款式超过一页（100 个）：这件商品直接读不全，整次改走下推（不拼半截）
      if (variants.pageInfo?.hasNextPage === true || !Array.isArray(variants.nodes)) {
        report.calls += calls;
        return null;
      }
      const { variants: _v, ...product } = p;
      for (const v of variants.nodes as Record<string, unknown>[]) {
        const { value } = applyMap({ ...v, product }, s.map, { setting });
        const row: Record<string, unknown> = {};
        for (const prop of props) row[prop.name] = coerceLive(prop, value[prop.name]);
        const key = keyOf(t, row);
        if (key === null) continue;
        const oid = objectId(ctx.workspaceId, t.name, key);
        if (seen.has(oid)) continue;
        Object.assign(row, { _oid: oid, _key: key, _type: t.name, _origin: "source", _source: s.id, _platform: platform });
        if (!o.conds.every((c) => matchCondition(row, c))) continue;
        seen.add(oid);
        rows.push(maskRecord(props, row) as LiveRow);
      }
    }
  }
  report.calls += calls;
  report.via = INVENTORY_ACTION;
  if (rows.length > o.share) {
    rows.length = o.share;
    report.truncated = true;
    report.stopped = "rows";
    report.coverage = { rows: rows.length, ratio: null, reason: "rows" };
  }
  report.rows = rows.length;
  return rows;
}

/** 跑一个来源 */
async function runSource(
  ctx: Context,
  rt: OntologyRuntime,
  t: ObjectTypeDef,
  s: SourceBinding,
  integ: Resource<IntegrationConfig> | undefined,
  o: {
    conds: Condition[];
    range?: DateRange;
    explicitRange: boolean;
    tz: string;
    share: number;
    maxCalls: number;
    deadline: AbortSignal;
    /** 时限到点的时刻（单次调用的时限按剩下的给） */
    deadlineAt: number;
    /** 只进引擎的取数：单次调用直接用剩下的时限（不受 INTEGRATION_TIMEOUT_MS 限制） */
    engine?: boolean;
    signal?: AbortSignal;
    object?: Record<string, unknown>;
    params?: Record<string, unknown>;
    aggregate?: boolean;
    fields?: string[];
    /** 分步进度（只给界面）：progressSink 包过，出错不影响取数 */
    progress?: LiveProgressSink;
    /** 调用方（MCP 连接的来源一次取数共用一个连接）；不给 = 直接调集成 */
    caller?: SourceCaller;
  },
): Promise<SourceRun> {
  const platform = platformOf(s);
  const report: LiveSourceReport = { id: s.id, integration: s.integration, platform, label: platformLabel(platform, integ?.name || s.integration), calls: 0, rows: 0, truncated: false };
  if (!integ) {
    report.error = isMcpPlatform(platform)
      ? {
          code: "integration_missing",
          message: msg("还没有接入 {platform}：让 Kumi 接入它的 MCP 服务（登录授权一次就行），再查"),
          params: { platform: report.label || s.integration },
          next: { kind: "build_mcp", integration: s.integration, platform },
        }
      : {
          code: "integration_missing",
          message: msg("还没有集成「{integration}」：先在「集成构建」里建好（{platform}），连接账号后再查"),
          params: { integration: s.integration, platform: report.label || s.integration },
          next: { kind: "build_integration", integration: s.integration, platform },
        };
    return { report, rows: [] };
  }
  report.integrationId = integ.id;
  // MCP 连接的工具清单里没有这个工具：去 MCP 连接页「连接测试」刷新工具（平台新开放的工具也这样拿到）
  if (integ.data.transport === "mcp" && !integ.data.actions?.some((a) => a.name === s.action)) {
    report.error = {
      code: "action_missing",
      message: msg("MCP 连接「{name}」的工具清单里还没有「{action}」：在 MCP 连接页点「连接测试」刷新工具后再查"),
      params: { name: integ.name, action: s.action },
      next: { kind: "fix_integration", integrationId: integ.id, integration: s.integration, action: s.action },
    };
    return { report, rows: [] };
  }
  if (!integ.data.actions?.some((a) => a.name === s.action)) {
    report.error = {
      code: "action_missing",
      message: msg("集成「{name}」没有标准读动作「{action}」：让 Kumi 补上"),
      params: { name: integ.name, action: s.action },
      // 集成已有、只是少了这个标准读动作：让接入数据（Kumi）给这个集成补上，不另建（M2-2）
      next: { kind: "add_actions", integrationId: integ.id, integration: s.integration, name: integ.name, platform, actions: [s.action] },
    };
    return { report, rows: [] };
  }
  // 按商品问库存：一次调用直接读这几件商品的款式（集成里有 get_product_inventory 时），不翻全店、不先查商品编号
  const callsBefore = report.calls;
  const direct = await directInventory(ctx, rt, t, s, integ, report, o);
  if (direct) return { report, rows: direct };
  /** 直接读试过、读不全（款式超过一页、调用失败）：下面不再按查出的编号重试直接读 */
  const directTried = report.calls > callsBefore;
  const spec = standardAction(platform, s.action);
  const pageSize = s.page?.size?.value ?? spec?.page.size?.value;
  /** 页大小写在 input 的哪里（降级时减半要改它） */
  const sizeParam = s.page?.size?.param ?? spec?.page.size?.param;
  /** 当前页大小：单日仍过大时减半，之后整个来源都按减过的取 */
  let curSize = pageSize;
  const unit = pageSize ?? PAGE_SIZE_GUESS;
  /** 同时取几块：全局上限与标准动作自己的上限取小的（Shopify 按查询成本限流，1 路） */
  const lanes = Math.max(1, Math.min(liveConcurrency(), spec?.concurrency ?? Infinity));
  const adjusted: LiveAdjusted = { retries: 0 };
  const props = t.properties.filter((p) => !p.retired);
  const byName = new Map(props.map((p) => [p.name, p]));
  const raw0 = structuredClone(s.input ?? {});
  // 条件写的是关联对象的属性（款式按商品链接名 / 商品名）：先查出关联对象的编号再下推，不翻全店
  const lookups = (s.filters ?? []).some((f) => f.lookup) ? await lookupValues(ctx, rt, s, o.conds, o.signal) : undefined;
  // 按商品名查出了商品编号：同样一次直接读这几件（查商品那一步照旧，款式不再按编号翻）
  if (lookups?.size && !directTried) {
    const ids = [...new Set([...lookups.values()].flat().map(String))].filter((x) => x !== NO_MATCH);
    const direct2 = ids.length ? await directInventory(ctx, rt, t, s, integ, report, o, ids) : null;
    if (direct2) return { report, rows: direct2 };
  }
  let base = pushDown(s, raw0, o.conds, lookups);
  /** 有筛选下推（只取了一部分）：不记每天多少行 */
  const narrowed = base !== raw0;
  // 字段按需（调用方给了要用的属性、标准动作声明了字段列表参数）
  // 主键、时间、标题属性与关系外键用到的属性一律当作要用（即使写成了数值类型），不能因为字段按需丢掉行
  if (o.fields && spec?.fieldsParam && switchOn("ONTOLOGY_LIVE_PRUNE_FIELDS")) {
    const always = [...(t.primaryKey ?? []), t.timeProperty, t.titleProperty, ...[...rt.links.values()].flatMap((l) => (l.fromType === t.name ? (l.foreignKey?.from ?? []) : l.toType === t.name ? (l.foreignKey?.to ?? []) : []))];
    base = pruneFields(base, spec.fieldsParam, s.map, props, [...o.fields, ...always.filter((x): x is string => !!x)]);
  }
  // 只要合计：按整段日期汇总（标准动作声明了怎么改、来源里本来就有这个参数时）
  const agg = o.aggregate && spec?.aggregate && getPointer(base, spec.aggregate.param) !== undefined ? spec.aggregate : null;
  if (agg) base = setPointer(base, agg.param, agg.value);
  // 汇总后每行很小（不再带每天的数组）：页大小放大，少翻几页（每页 10–20 秒）；响应仍过大时下面照样减半
  if (agg?.pageSize && curSize && sizeParam) curSize = Math.max(curSize, agg.pageSize);
  const needRange = usesRange(base);
  // 按页数切块：逐日取数（不汇总）时页大小用动作接受的最大值，一块日期尽量一页取完
  // （要的条数一页约定的页大小就装得下时不放大）
  // 上限按这次实际请求的字段定：带重字段（Meta 的 actions / action_values）时小得多（标准动作 heavyFields）
  const pageMax = pageMaxFor(spec, spec?.fieldsParam ? getPointer(base, spec.fieldsParam) : undefined, heavyPageMax());
  // 上限不比约定的页大（重字段）：不按页数切块，照原来按并发切块（7 天 = 单天 7 块并行，每块按约定页大小翻页）
  const dense = !agg && !!pageMax && !!sizeParam && !!curSize && pageMax > curSize && needRange && o.share > curSize && switchOn("ONTOLOGY_LIVE_PAGE_CHUNKS");
  if (dense) curSize = Math.max(curSize!, pageMax!);
  const densityKey = `${ctx.workspaceId}|${integ.id}|${s.id}`;
  const gateKey = `${ctx.workspaceId}|${integ.id}`;
  // 带时刻的时间属性：平台按它自己的时区理解日期，下推时两边各放宽一天，再在内存里按指标时区精确过滤
  const timeProp = t.timeProperty ? byName.get(t.timeProperty) : undefined;
  const pushRange = o.range && timeProp?.type === "datetime" ? { from: addDays(o.range.from, -1), to: addDays(o.range.to, 1) } : o.range;
  // 日期块：rangeChunkDays 是上限；要取的不止一页、又能并行时，再切成大约 2 × 并发数块（3 天 = 按天 3 块），
  // 每块的数据少、平台算得快，几块同时取。只要一页的小查询不切，免得白占调用次数
  let initial: (DateRange | undefined)[] = [needRange ? pushRange : undefined];
  // 按天复用：这个来源、同样的参数与条件，最近取完的日期（单日结果按天进短期缓存）直接用，只取还没有的日期
  // （真实复测 2026-10-16：30 天 ROAS 超时后模型再问一次，从头再取，覆盖率反而从 53% 降到 27%）
  const setting0 = rt.settings.values ?? {};
  /** 取数开始时的写操作代数：中途有写操作就不存 */
  const gen0 = liveGeneration(ctx.workspaceId);
  // 只有逐日取数才按天存（按整段汇总的一行算不到某一天头上）
  const dayCache = !!(needRange && pushRange && !agg && timeProp?.type === "date" && liveCacheTtlMs() > 0 && switchOn("ONTOLOGY_LIVE_DAY_CACHE"));
  // 同一个来源、同样参数的各天放在一个缓存项里（每天各自过期），不占满整次结果的缓存条目
  const dayKey = cacheKeyOf(["liveDays2", ctx.workspaceId, ctx.userId, integ.id, s.id, base, o.conds, setting0, !!o.explicitRange, curSize ?? null]);
  type DayEntry = Record<string, { rows: LiveRow[]; expires: number }>;
  const cachedDays = new Map<string, LiveRow[]>();
  if (dayCache) {
    const hit = cacheGet<DayEntry>(dayKey)?.value ?? {};
    for (const d of daysIn(pushRange!)) if (hit[d] && hit[d].expires > Date.now()) cachedDays.set(d, hit[d].rows);
  }
  if (needRange && pushRange) {
    const days = rangeDays(pushRange);
    // 来源没写时按标准动作的上限（复测 P1-1：套包保存失败的老本体没有 rangeChunkDays，长区间整段去取）
    let span = s.rangeChunkDays ?? spec?.rangeChunkDays ?? days;
    // 汇总取数每块只有「每个对象一行」，不为并行再切细（切细只会多出同样多的行和调用）
    // 按页数切块：每块的天数 = 一页能装下几天（按这个来源上次每天多少行估）；块多于一块时照常并行
    if (dense) {
      // 一页装得下几天；再把块分匀（11 天、一页装 10 天 → 6 + 5，不是 10 + 1）
      const fit = Math.min(span, Math.max(1, Math.floor(curSize! / (rowsPerDay.get(densityKey) ?? ROWS_PER_DAY_GUESS))));
      span = Math.ceil(days / Math.ceil(days / fit));
    } else if (!agg && lanes > 1 && o.share > unit && !spec?.wholeRange) span = Math.min(span, Math.max(1, Math.ceil(days / (lanes * 2))));
    if (span < days) initial = chunkRange(pushRange, span);
    // 有按天缓存的日期：只取其余几段（每段照同样的跨度切块）
    if (cachedDays.size) initial = uncachedRuns(pushRange, cachedDays).flatMap((r) => (span < rangeDays(r) ? chunkRange(r, span) : [r]));
  }
  const jobs: Job[] = initial.map((range) => ({ range, rows: [], done: false }));
  /** 从按天缓存里直接拿的日期：当作已取完的块（不占调用） */
  const reused: Job[] = [...cachedDays].map(([d, rows]) => ({ range: { from: d, to: d }, rows: structuredClone(rows), done: true, items: rows.length }));
  const queue: Job[] = [...jobs];
  /** 调用预算：每块至少一次，加上按条数估的页数（失败重试与降级拆出来的块另补，仍不超过上限） */
  // 有条件没下推、要取回来在内存里筛（例如商品链接名「包含」：Shopify 的搜索不支持子串）：取回来的大多不符合，按「要几条」估页数会翻几页就停、漏掉后面的；
  // 这时按调用上限翻完（真实复测 2026-10-16：只翻了 1,000 件，同名 7 件只找到 3 件）
  let budget = Math.max(1, Math.min(o.maxCalls, filteredInMemory(s, o.conds, lookups) ? o.maxCalls : Math.ceil(o.share / unit) + jobs.length - 1));
  let used = 0;
  /** 学到的跨度：一块过大二分后，还没开始的块也按这个跨度切 */
  let spanCap = Infinity;
  const setting = rt.settings.values ?? {};
  const style = s.page?.style ?? "none";
  let mapIssues = 0;
  /** offset 分页时平台给的总数（只有一块时算覆盖率） */
  let knownTotal = null as number | null;
  let stopped = null as LiveStop | null;
  const stop = (why: LiveStop) => {
    if (!stopped) stopped = why;
  };
  const halted = () => stopped !== null || !!report.error;
  let count = 0;
  const seen = new Set<string>();
  for (const j of reused) {
    j.rows = j.rows.filter((r) => !seen.has(r._oid) && (seen.add(r._oid), true));
    count += j.rows.length;
  }
  const signal = o.signal ? AbortSignal.any([o.signal, o.deadline]) : o.deadline;
  /** 重试后仍失败的块的错误（按发生顺序） */
  const failures: LiveSourceError[] = [];

  /** 一块拆成几块：替换在 jobs 里、放回队列（队列按日期顺序，串行时仍从前往后取）；返回拆出来几块 */
  const split = (job: Job, span: number): number => {
    // 这一块已经取到的行随它一起丢掉，拆出来的块从头重取：它们的编号也要从去重集合里拿掉，计数退回——
    // 否则重取时这些行被当成重复跳过，拆出来的块照常翻完、标成取全，那几天只剩后面几页的数（真实复测 r13：9/29 花费 1,566.41，实际 10,361.74）
    for (const r of job.rows) seen.delete(r._oid);
    count -= job.rows.length;
    job.rows = [];
    const parts = chunkRange(job.range!, span).map((range) => ({ range, rows: [] as LiveRow[], done: false }));
    jobs.splice(jobs.indexOf(job), 1, ...parts);
    queue.push(...parts);
    queue.sort((a, b) => (a.range!.from < b.range!.from ? -1 : 1));
    return parts.length;
  };

  const runJob = async (job: Job): Promise<void> => {
    let input: Record<string, unknown>;
    try {
      input = renderInput(base, { setting, range: job.range, page: curSize ? { size: curSize } : {}, object: o.object, params: o.params });
    } catch (e) {
      if (!(e instanceof ExprError)) throw e;
      const name = String(e.params?.name ?? "");
      report.error ??= name.startsWith("setting.")
        ? { code: "input", message: msg("来源「{id}」要用设置「{setting}」，本体设置里还没填"), params: { id: s.id, setting: name.slice(8) }, next: { kind: "settings", setting: name.slice(8) } }
        : { code: "input", message: e.message, params: e.params };
      return;
    }
    let size = curSize;
    if (size && sizeParam && (size !== pageSize || getPointer(input, sizeParam) === undefined)) input = setPointer(input, sizeParam, size);
    let offset = Number(s.page?.style === "offset" ? (getPointer(input, s.page.param) ?? 0) : 0) || 0;
    const firstPage = Number(s.page?.style === "page" ? (getPointer(input, s.page.param) ?? 1) : 1) || 1;
    let pageNo = firstPage;
    /** 这一次调用已经重试过了（每次调用最多重试一次，成功后清掉） */
    let retried = false;
    /** 失败了：能重试就在剩余时限内再试一次（返回 true = 接着循环）；不能重试的停下整个来源，重试过的只记下这一块 */
    const onError = async (err: LiveSourceError): Promise<boolean> => {
      if (!transient(err)) {
        report.error ??= err;
        return false;
      }
      const left = o.deadlineAt - Date.now();
      if (!retried && left > 0) {
        retried = true;
        // 重试的这次不占预算；稍等一下，不超过剩下时限的四分之一。限流时这个集成进入退避（1、2、4、8 秒），
        // 同一工作空间对它的其余调用也等退避结束（下一次调用前在 acquirePlatform 里等）
        budget = Math.min(o.maxCalls, budget + 1);
        if (err.code === "rate_limited") {
          const waitMs = notePlatformThrottled(gateKey);
          o.progress?.({ platform: report.label, kind: "wait", seconds: Math.max(1, Math.ceil(waitMs / 1000)) });
        }
        else await new Promise((r) => setTimeout(r, Math.min(200, left / 4)));
        return !o.deadline.aborted;
      }
      failJob(err);
      return false;
    };
    /** 这一块重试 / 降级后仍没取到：记下、其余块照常取；还没有一块取到又失败了好几块时整个来源停下 */
    const failJob = (err: LiveSourceError) => {
      job.failed = true;
      failures.push(err);
      if (failures.length >= FAILED_JOBS_HALT && !jobs.some((j) => j.done)) report.error ??= err;
    };
    /** 页大小是按页数切块放大过的（比约定的页大） */
    const enlarged = () => dense && !!size && !!pageSize && size > pageSize;
    /** 超时了先缩小再取（不原样重试）：放大的页、多天的块；约定页大小的单日块超时照旧原样重试一次（多半是平台一时慢） */
    const timeoutShrinkable = () => enlarged() || (!!job.range && rangeDays(job.range) > 1);
    for (;;) {
      if (halted()) return;
      if (count >= o.share) return stop("rows");
      if (used >= budget) return stop("budget");
      const left = o.deadlineAt - Date.now();
      if (o.deadline.aborted || left <= 0) return stop("deadline");
      let res;
      /** 这次为什么要缩小再取：too_large 响应过大、heavy 平台嫌请求太重（Meta 400 未知错误等）、timeout 单次超时 */
      let why: "too_large" | "heavy" | "timeout" | null = null;
      /** heavy / timeout 降级用尽时按这个错误记这一块 */
      let shrinkErr: LiveSourceError | null = null;
      // 只进引擎的取数（指标）：同样的平台调用合并，到时限不中止、接着跑完给下一次用（live-cache.ts sharedCall，真实复测 r15）
      const shareKey = o.engine && !o.caller && !enlarged() && liveCacheTtlMs() > 0 ? cacheKeyOf(["call", ctx.workspaceId, ctx.userId ?? "", integ.id, integ.updatedAt ?? null, s.action, input]) : null;
      const joining = !!shareKey && callShared(shareKey);
      // 同一工作空间对同一个集成的在途调用有上限，限流退避期间先等（到时限或取消就停下）；合并进已有调用时不占名额
      const release = joining ? () => {} : await acquirePlatform(gateKey, signal);
      if (!release) {
        if (o.signal?.aborted) throw o.signal.reason;
        return stop("deadline");
      }
      const leftNow = o.deadlineAt - Date.now();
      if (leftNow <= 0) {
        release();
        return stop("deadline");
      }
      /** 名额交给了 sharedCall（调用真正跑完时释放） */
      let handed = false;
      try {
        used++;
        if (!joining) report.calls++;
        // 结果只进引擎计算、不进模型上下文：用引擎内部的单次上限（默认 8 MB），不用给模型看的 256 KB；
        // 单次时限按剩下的时限给：指标计算（60 秒）不被单次 30 秒卡住，交互式不超过 INTEGRATION_TIMEOUT_MS
        // 只进引擎的取数单次时限按剩下的时限给；但页是放大过的时不超过 INTEGRATION_TIMEOUT_MS，超时了退回约定页大小再取，
        // 不把整次时限耗在一个太重的请求上（3008 真实 Meta：limit=500 带 actions 30 秒不回、limit=250 正常）
        const callMs = !o.engine || enlarged() ? Math.min(integrationTimeoutMs(), leftNow) : leftNow;
        const callOpts = { signal, maxBytes: engineMaxResponseBytes(), timeoutMs: callMs };
        if (!joining) noteLiveCall(ctx.workspaceId);
        if (shareKey) {
          handed = true;
          // 调用自己的时限：至少剩下的时限，最多两倍慢步骤时限（到时限的调用方先走，调用接着跑）
          const hardMs = Math.max(leftNow, 2 * liveSlowTimeoutMs());
          res = await sharedCall<IntegrationCallResult>(ctx.workspaceId, shareKey, { signal: o.signal, deadline: o.deadline, keepMs: liveCacheTtlMs(), keep: (r) => r.ok && !r.truncated && !(platform === "shopify" && graphqlFailed(r.data, s.items)), release }, (sig) =>
            callIntegration(ctx, integ, s.action, input, { signal: sig, maxBytes: engineMaxResponseBytes(), timeoutMs: hardMs }),
          );
        } else res = o.caller ? await o.caller.call(s.action, input, callOpts) : await callIntegration(ctx, integ, s.action, input, callOpts);
      } catch (e) {
        if (o.signal?.aborted) throw e;
        // 单次时限就是剩下的时限：超时 = 到时限
        if (o.deadline.aborted || Date.now() >= o.deadlineAt - 50) return stop("deadline");
        if (!(e instanceof ApiError)) throw e;
        const err = errorOfApi(e, integ);
        if (isTimeout(err) && timeoutShrinkable()) {
          why = "timeout";
          shrinkErr = { ...err, detail: { status: err.status ?? 504, timeout: true } };
        } else {
          logSourceFailure(s, platform, err, job.range, size);
          if (await onError(err)) continue;
          return;
        }
      } finally {
        if (!handed) release();
      }
      if (report.error) return;
      if (res) {
        // GraphQL 平台（Shopify）限流、没权限时 HTTP 仍是 200、错误在 errors 里、没有记录：按出错处理（以前当成空页，订单数算成 0）。
        // 有记录又带 errors（例如受保护的客户字段读不到）照常用
        if (res.ok && platform === "shopify" && graphqlFailed(res.data, s.items)) res = { ...res, ok: false, status: graphqlStatus(res.data) };
        if (res.ok ? res.truncated : metaTooMuchData(platform, res.status, res.data)) why = "too_large";
        else if (!res.ok) {
          const detail = platformErrorDetail(res.status, res.data);
          const fix = platformFix(platform, res.status, res.data, { hosted: !!hostedPlatformOf(integ.data) });
          const throttled = metaThrottled(platform, res.status, res.data) || fix?.kind === "rate";
          const setting = /\{\{setting\.([A-Za-z0-9_]+)\}\}/.exec(JSON.stringify(s.input ?? {}))?.[1];
          const err: LiveSourceError = { ...errorOfStatus(throttled ? 429 : res.status, integ, fix, { setting, action: s.action }), detail };
          if (!throttled && metaHeavyRequest(platform, res.status, res.data)) {
            why = "heavy";
            shrinkErr = err;
          } else {
            logSourceFailure(s, platform, err, job.range, size);
            if (await onError(err)) continue;
            return;
          }
        }
        notePlatformOk(gateKey);
      }
      retried = false;
      if (why) {
        // 平台嫌数据太多 / 请求太重：推测与预取先停下（prefetch.ts 收到后停掉这个工作空间的推测）；推测自己撞上了直接不再拆小重试
        if (why !== "timeout") {
          notePlatformPressure(gateKey, "heavy");
          if (isBackgroundOrigin()) return stop("deadline");
        }
        if (shrinkErr) log.info("[ontology] 实时取数请求太重，缩小再取", { source: s.id, action: s.action, why, range: job.range ? `${job.range.from}~${job.range.to}` : undefined, pageSize: size, platformError: shrinkErr.detail });
        // 按页数切块时放大的页太大：先退回约定的页大小（一次），再走下面的拆日期、减半
        if (dense && size && sizeParam && pageSize && size > pageSize) {
          size = pageSize;
          curSize = Math.min(curSize ?? size, size);
          adjusted.retries++;
          o.progress?.({ platform: report.label, kind: "split", attempt: adjusted.retries });
          adjusted.pageSize = curSize;
          input = setPointer(input, sizeParam, size);
          if (style === "page") input = setPointer(input, s.page!.param, (pageNo = firstPage));
          budget = Math.min(o.maxCalls, Math.max(budget + 1, used + Math.ceil((o.share - count) / size)));
          continue;
        }
        // 单次响应过大：系统自己拆小再取，不交给用户决定。先把这一块的日期二分，还没开始的块也按新跨度切（免得每块都再撞一次）……
        const days = job.range ? rangeDays(job.range) : 0;
        if (job.range && days > 1) {
          const span = Math.ceil(days / 2);
          spanCap = Math.min(spanCap, span);
          adjusted.retries++;
          o.progress?.({ platform: report.label, kind: "split", attempt: adjusted.retries });
          adjusted.rangeDays = spanCap;
          // 失败的这次不占预算；多出来的块按原计划给调用次数（仍不超过上限，超出照实算覆盖率）
          let extra = split(job, span) - 1;
          for (const q of [...queue]) if (q.range && rangeDays(q.range) > spanCap) extra += split((queue.splice(queue.indexOf(q), 1), q), spanCap) - 1;
          budget = Math.min(o.maxCalls, budget + 1 + extra);
          return;
        }
        // ……到单日（或不按日期取数）仍过大：页大小减半，游标 / 偏移不变（按页码翻页的回到这一块的第一页，重复的记录按主键去掉）
        // 请求太重 / 超时的减到 HEAVY_MIN_PAGE 为止
        const floor = why === "too_large" ? 1 : Math.min(HEAVY_MIN_PAGE, pageSize ?? HEAVY_MIN_PAGE);
        if (size && sizeParam && size > floor) {
          size = Math.max(floor, Math.floor(size / 2));
          curSize = Math.min(curSize ?? size, size);
          adjusted.retries++;
          o.progress?.({ platform: report.label, kind: "split", attempt: adjusted.retries });
          adjusted.pageSize = curSize;
          input = setPointer(input, sizeParam, size);
          if (style === "page") input = setPointer(input, s.page!.param, (pageNo = firstPage));
          budget = Math.min(o.maxCalls, Math.max(budget + 1, used + Math.ceil((o.share - count) / size)));
          continue;
        }
        // 请求太重 / 超时：缩到单日最小页仍不行，按平台的问题记这一块没取到（其余块照常取）
        if (shrinkErr) {
          logSourceFailure(s, platform, shrinkErr, job.range, size);
          if (why === "timeout" && (await onError(shrinkErr))) continue;
          if (why !== "timeout") failJob(shrinkErr);
          return;
        }
        const e = tooLargeError(integ.name, { day: job.range && days === 1 ? job.range.from : undefined, size: size && sizeParam ? size : undefined });
        report.error ??= { code: "too_large", message: e.message, params: e.params, next: { kind: "fix_integration", integrationId: integ.id, integration: s.integration, action: s.action } };
        return;
      }
      if (!res) return;
      if (res.notices?.length) {
        report.truncated = true;
        report.notices = [...(report.notices ?? []), ...res.notices];
      }
      const data = res.data;
      if (style === "offset" && s.page!.total && data && typeof data === "object") {
        const total = Number(getPointer(data, s.page!.total));
        if (Number.isFinite(total)) knownTotal = total;
      }
      // 没有记录时平台常常不给这个键（GA4 的 rows）：当空页；整个响应不是 JSON 对象才算读不懂
      const raw = data && typeof data === "object" ? getPointer(data, s.items ?? "") : undefined;
      const items: unknown[] | null = Array.isArray(raw) ? raw : raw && typeof raw === "object" ? [raw] : raw === undefined || raw === null ? [] : null;
      if (items) job.items = (job.items ?? 0) + items.length;
      if (!data || typeof data !== "object" || items === null) {
        report.error ??= { code: "bad_response", message: msg("「{name}」的返回里找不到记录（{pointer}）：检查数据包的 items"), params: { name: integ.name, pointer: s.items }, next: { kind: "fix_integration", integrationId: integ.id, integration: s.integration, action: s.action } };
        return;
      }
      for (const rec of items) {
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
        Object.assign(row, { _oid: oid, _key: key, _type: t.name, _origin: "source", _source: s.id, _platform: platform });
        if (o.explicitRange && o.range && timeProp) {
          const d = localDate(row[timeProp.name], o.tz);
          if (!d || !inRange(d, o.range)) continue;
        }
        if (!o.conds.every((c) => matchCondition(row, c))) continue;
        // 已经够数、还有没收下的记录：结果不完整
        if (count >= o.share) return stop("rows");
        seen.add(oid);
        job.rows.push(maskRecord(props, row) as LiveRow);
        count++;
      }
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
        if (n === 0 || (Number.isFinite(total) && offset >= total) || (size && n < size)) break;
        input = setPointer(input, s.page!.param, offset);
      } else if (style === "page") {
        const next = s.page!.next ? getPointer(data, s.page!.next) : undefined;
        if (n === 0 || (size && n < size) || (s.page!.next && (next === undefined || next === null))) break;
        pageNo = typeof next === "number" ? next : pageNo + 1;
        input = setPointer(input, s.page!.param, pageNo);
      } else break; // none / link_header（引擎不给响应头，只取第一页）
    }
    job.done = true;
    o.progress?.({ platform: report.label, kind: "fetch", done: jobs.filter((j) => j.done).length, total: jobs.length });
  };

  const lane = async () => {
    for (let job = queue.shift(); job && !halted(); job = queue.shift()) await runJob(job);
  };
  // 一路先空闲退出、另一路后来又拆出新块时，再开一轮把队列跑完
  o.progress?.({ platform: report.label, kind: "fetch", done: 0, total: jobs.length });
  while (queue.length && !halted()) await Promise.all(Array.from({ length: Math.min(lanes, queue.length) }, lane));

  // 记下每天多少行（按页数切块用）：取完的块里最密的那块；有筛选下推、汇总取数的不记
  if (dense && !narrowed) {
    const per = jobs.filter((j) => j.done && j.range).map((j) => (j.items ?? 0) / rangeDays(j.range!));
    if (per.length) rowsPerDay.set(densityKey, Math.max(1, Math.ceil(Math.max(...per))));
  }
  // 取完的日期按天进短期缓存（下一次同样的查询接着用）
  if (dayCache && timeProp)
    for (const j of jobs) {
      if (!j.done || j.failed || !j.range) continue;
      const by = new Map<string, LiveRow[]>();
      for (const r of j.rows) {
        const d = typeof r[timeProp.name] === "string" ? String(r[timeProp.name]).slice(0, 10) : null;
        if (d) by.set(d, [...(by.get(d) ?? []), r]);
      }
      const today = dateInZone(Date.now(), o.tz);
      const now = Date.now();
      const entry: DayEntry = { ...(cacheGet<DayEntry>(dayKey)?.value ?? {}) };
      for (const d of daysIn(j.range)) entry[d] = { rows: by.get(d) ?? [], expires: now + (d >= addDays(today, -1) ? liveCacheTodayTtlMs() : liveCacheClosedTtlMs()) };
      for (const [d, e] of Object.entries(entry)) if (e.expires <= now) delete entry[d];
      const total = Object.values(entry).reduce((a, e) => a + e.rows.length, 0);
      cachePut(ctx.workspaceId, dayKey, entry, { at: now, ttlMs: Math.max(0, ...Object.values(entry).map((e) => e.expires - now)), gen: gen0, rows: total });
    }
  jobs.push(...reused);
  // 按日期顺序合并（并行时各块完成的先后不定）
  const ordered = [...jobs].sort((a, b) => (a.range && b.range ? (a.range.from < b.range.from ? -1 : a.range.from > b.range.from ? 1 : 0) : 0));
  const rows = ordered.flatMap((j) => j.rows);
  // 有块没取到：全部没取到是失败；取到了一部分 = 不完整（partial），记下少了几块、几天、是不是超时
  if (failures.length && !rows.length && !jobs.some((j) => j.done)) report.error ??= failures[failures.length - 1];
  else if (failures.length || (report.error && rows.length)) {
    stop("partial");
    const missing = ordered.filter((j) => j.failed || (report.error && !j.done));
    const days = missing.every((j) => j.range) ? missing.reduce((a, j) => a + rangeDays(j.range!), 0) : 0;
    report.failed = { chunks: missing.length, ...(days ? { days } : {}), timeout: failures.some(isTimeout) };
  }
  if (stopped) {
    report.truncated = true;
    report.stopped = stopped;
  }
  // 没取完的日期块：已经取到一些记录的是「只取到一部分」（翻页翻到一半），一条都没有的是「没取到」——按天写出来，按天的结果不能把它们当完整的一天
  if (report.truncated) {
    const inRange0 = (d: string) => !o.range || (d >= o.range.from && d <= o.range.to);
    const daysOf = (got: boolean) => [...new Set(ordered.filter((j) => j.range && !j.done && (j.rows.length > 0 || (j.items ?? 0) > 0) === got).flatMap((j) => daysIn(j.range!)))].filter(inRange0).sort();
    const partialDays = daysOf(true);
    const missingDays = daysOf(false).filter((d) => !partialDays.includes(d));
    if (partialDays.length || missingDays.length) report.gaps = { partialDays, missingDays };
  }
  report.rows = rows.length;
  if (mapIssues) report.mapIssues = mapIssues;
  if (adjusted.retries) report.adjusted = adjusted;
  if (report.truncated) {
    const first = ordered[0]?.range;
    const last = ordered[ordered.length - 1]?.range;
    const total = ordered.length > 1 && first && last ? rangeDays({ from: first.from, to: last.to }) : 0;
    let through: string | undefined;
    for (const j of ordered) {
      if (!j.done || !j.range) break;
      through = j.range.to;
    }
    const doneDays = ordered.reduce((a, j) => a + (j.done && j.range ? rangeDays(j.range) : 0), 0);
    const ratio = total ? Math.min(1, doneDays / total) : knownTotal ? Math.min(1, rows.length / knownTotal) : null;
    report.coverage = { rows: rows.length, ratio, ...(through ? { through } : {}), reason: stopped!, ...(report.gaps?.partialDays.length ? { partialDays: report.gaps.partialDays } : {}), ...(report.gaps?.missingDays.length ? { missingDays: report.gaps.missingDays } : {}) };
  }
  return { report, rows };
}

/** 一段日期里的每一天 */
function daysIn(r: DateRange): string[] {
  const out: string[] = [];
  for (let d = r.from; d <= r.to && out.length < 400; d = addDays(d, 1)) out.push(d);
  return out;
}

/** 一段日期里没有缓存的连续几段 */
function uncachedRuns(r: DateRange, cached: Map<string, unknown>): DateRange[] {
  const out: DateRange[] = [];
  let cur: DateRange | null = null;
  for (const d of daysIn(r)) {
    if (cached.has(d)) {
      if (cur) out.push(cur);
      cur = null;
    } else cur = cur ? { from: cur.from, to: d } : { from: d, to: d };
  }
  if (cur) out.push(cur);
  return out;
}

/** 有条件没法下推（取回来在内存里筛）：映射成常量的属性不算（constantsMatch 已经判过） */
function filteredInMemory(s: SourceBinding, conds: Condition[], lookups?: Map<number, unknown[]>): boolean {
  return conds.some((c) => {
    const m = s.map[c.property];
    if (m && typeof m === "object" && "const" in m) return false;
    return !(s.filters ?? []).some((f, i) => f.property === c.property && (f.lookup ? lookups?.has(i) : f.ops.includes(c.op) || (c.op === "eq" && f.ops.includes("in"))));
  });
}

/**
 * 实时查询一个来源类型。没有任何来源成功时抛 ApiError（409 integration_missing / integration_not_connected，或 502 live_failed），
 * details.sources 是每个来源的报告（含 next 引导）。
 */
export async function fetchLive(ctx: Context, rt: OntologyRuntime, type: string, q: LiveQuery = {}): Promise<LiveResult> {
  const t = liveTypeOrFail(rt, type);
  const where = await linkWhere(ctx, rt, t, q.where, q.signal);
  const fields = liveFieldsFor(t, q.fields);
  const q2 = fields === q.fields ? q : (({ fields: _f, ...rest }) => rest)(q);
  const r = await fetchLiveOwned(ctx, rt, t, type, where === q2.where ? q2 : { ...q2, where });
  rememberKeys(ctx.workspaceId, t, r.rows);
  return r;
}

// ---------------------------------------------------------------- 对象编号 → 主键（实时对象的 _oid 是主键的哈希，反推不回来）

/** 最近取到过的实时对象：工作空间|_oid → 主键的值。resolve_entity 刚取到的商品，接着按它的 _oid 筛时能直接按主键下推，不用翻 */
const KNOWN_KEYS_MAX = 50_000;
const knownKeys = new Map<string, { type: string; key: Record<string, unknown>; title?: Record<string, unknown> }>();
function rememberKeys(ws: string, t: ObjectTypeDef, rows: LiveRow[]): void {
  if (!ws || !t.primaryKey.length) return;
  for (const r of rows) {
    if (typeof r._oid !== "string") continue;
    const k = `${ws}|${r._oid}`;
    const title = t.titleProperty && r[t.titleProperty] !== undefined && r[t.titleProperty] !== null ? { [t.titleProperty]: r[t.titleProperty] } : undefined;
    knownKeys.delete(k);
    knownKeys.set(k, { type: t.name, key: Object.fromEntries(t.primaryKey.map((p) => [p, r[p]])), ...(title ? { title } : {}) });
  }
  while (knownKeys.size > KNOWN_KEYS_MAX) knownKeys.delete(knownKeys.keys().next().value!);
}
/** 最近取到过的一个对象只剩主键与名字（这次取不到它的现状时，动作按编号仍能定位它；真实复测 r14 P0-3）；不认得返回 null */
export function knownObject(ws: string, type: string, oid: string): Record<string, unknown> | null {
  const hit = knownKeys.get(`${ws}|${oid}`);
  return hit && hit.type === type ? { ...hit.key, ...(hit.title ?? {}) } : null;
}
/** 最近取到过的实时对象是哪个类型（_oid 是哈希，看不出类型）；不认得返回 null */
export const knownType = (ws: string, oid: string): string | null => knownKeys.get(`${ws}|${oid}`)?.type ?? null;
/** 这些 _oid 的主键（都认得才返回；有一个不认得就 null，调用方照旧取一页按 _oid 对） */
export function keysOfOids(ws: string, type: string, oids: string[]): Record<string, unknown>[] | null {
  const out: Record<string, unknown>[] = [];
  for (const oid of oids) {
    const hit = knownKeys.get(`${ws}|${oid}`);
    if (!hit || hit.type !== type) return null;
    out.push(hit.key);
  }
  return out;
}

/**
 * where 里写的是关系那头的类型名或关系名、值是对象编号（{ product: "<商品 _oid>" }）：换成本类型外键属性的条件
 * （款式的 product_handle in [...]），这样能下推；认不出的原样交回（之后按属性校验报错）
 */
async function linkWhere(ctx: Context, rt: OntologyRuntime, t: ObjectTypeDef, where: unknown, signal?: AbortSignal): Promise<unknown> {
  if (!where || typeof where !== "object" || Array.isArray(where)) return where;
  const w = where as Record<string, unknown>;
  const props = new Set(t.properties.filter((p) => !p.retired).map((p) => p.name));
  let out: Record<string, unknown> | null = null;
  for (const [k, v] of Object.entries(w)) {
    if (props.has(k) || k.startsWith("_") || k === "owner") continue;
    const l = [...rt.links.values()].find((x) => x.fromType === t.name && x.basis === "foreign_key" && x.foreignKey && (x.toType === k || x.toType.split(".").pop() === k || x.name === k));
    if (!l) continue;
    const raw = v && typeof v === "object" && !Array.isArray(v) && Array.isArray((v as { in?: unknown[] }).in) ? (v as { in: unknown[] }).in : Array.isArray(v) ? v : [v];
    const ids = raw.filter((x): x is string => typeof x === "string" && /^o[a-z2-7]{20}$/.test(x));
    if (!ids.length || ids.length !== raw.length) continue;
    const { objectsByIds } = await import("./traverse.ts");
    const got = await objectsByIds(ctx, rt, l.toType, ids, { signal, limit: ids.length, max: 500 });
    if (got.objects.size !== new Set(ids).size) continue;
    out ??= { ...w };
    delete out[k];
    l.foreignKey!.from.forEach((fromProp, i) => {
      const vals = [...new Set([...got.objects.values()].map((o) => o[l.foreignKey!.to[i]]).filter((x) => x !== null && x !== undefined))];
      out![fromProp] = { in: vals };
    });
  }
  return out ?? where;
}

async function fetchLiveOwned(ctx: Context, rt: OntologyRuntime, t: ObjectTypeDef, type: string, q: LiveQuery): Promise<LiveResult> {
  // 可见范围（scope.ts，P1 恒为空）与负责人条件（虚拟属性 owner，P1 N2）：负责人不在来源里，取回来后在 Kumi 里算出来再筛
  const scoped = scopedWhere(ctx, type, q.where, "live");
  const { where, conds: ownerConds } = takeOwnerWhere(t, scoped, ctx.userId ?? "");
  if (!ownerConds.length) return fetchLiveCached(ctx, rt, t, { ...q, where });
  const max = maxRowsOf(q);
  const limit = Math.max(1, Math.min(max, Math.floor(q.limit ?? max)));
  const r = await fetchLiveCached(ctx, rt, t, { ...q, where, limit: max });
  const { filterByOwner } = await import("./owners.ts");
  const rows = await filterByOwner(ctx, rt, type, r.rows, ownerConds);
  const cut = rows.length > limit;
  return { ...r, rows: rows.slice(0, limit), truncated: r.truncated || cut, coverage: { ...r.coverage, rows: Math.min(rows.length, limit), ...(cut && !r.coverage.reason ? { reason: "rows" as const } : {}) } };
}

/** 这次查询最多能要多少条：交互式 1,000；只进引擎的取数（指标）放宽到 liveEngineMaxRows() */
const maxRowsOf = (q: LiveQuery) => (q.engine ? liveEngineMaxRows() : LIVE_MAX_ROWS);

/** 给每个调用方一份自己的结果（缓存里的那份不能被改） */
function cloneLive(r: LiveResult): LiveResult {
  return {
    ...r,
    rows: r.rows.map((x) => ({ ...x })),
    ...(r.range ? { range: { ...r.range } } : {}),
    coverage: structuredClone(r.coverage),
    sources: structuredClone(r.sources),
    platforms: [...r.platforms],
    warnings: structuredClone(r.warnings),
  };
}

/** 完整的结果才缓存：没截断、没有块没取到、每个来源都没报错 */
const cacheable = (r: LiveResult) => !r.truncated && !r.coverage.failed?.length && r.sources.every((x) => !x.error && !x.failed);

/**
 * 短期缓存 + 同查询合并（live-cache.ts）：键是工作空间、调用者、规范化后的来源定义与设置、这次查询的全部参数、用到的集成的版本。
 * 可见范围与负责人条件在这之前已经并进 where（负责人在 fetchLive 里按调用者再筛），凭据按调用者取——所以键里有调用者，不跨用户复用。
 */
async function fetchLiveCached(ctx: Context, rt: OntologyRuntime, t: ObjectTypeDef, q: LiveQuery): Promise<LiveResult> {
  const ttl = liveCacheTtlMs();
  if (!ttl || !ctx.workspaceId) return fetchLiveRaw(ctx, rt, t, q);
  const integrations = await integrationsBySlug(ctx);
  const tz = q.timezone || rt.settings.timezone || "UTC";
  const ws = ctx.workspaceId;
  const key = cacheKeyOf({
    v: 1,
    ws,
    user: ctx.userId ?? "",
    type: t.name,
    def: { sources: t.sources, properties: t.properties, primaryKey: t.primaryKey, timeProperty: t.timeProperty },
    settings: rt.settings.values ?? {},
    tz,
    q: {
      where: q.where ?? null,
      range: q.range ?? null,
      limit: q.limit ?? null,
      engine: !!q.engine,
      timeoutMs: q.timeoutMs ?? null,
      sources: q.sources ?? null,
      object: q.object ?? null,
      params: q.params ?? null,
      aggregate: !!q.aggregate,
      // 只有来源按字段按需取数时（Meta insights）字段才影响结果；别的来源（Shopify 款式）不同的指标共用同一次取数
      fields: q.fields && (t.sources ?? []).some((s) => standardAction(platformOf(s), s.action)?.fieldsParam) ? [...new Set(q.fields)].sort() : null,
    },
    integrations: (t.sources ?? []).map((s) => {
      const i = integrations.get(s.integration);
      return i ? [s.integration, i.id, i.updatedAt] : [s.integration, null];
    }),
  });
  const by = liveOrigin();
  const hit = cacheGet<LiveResult>(key);
  if (hit) {
    // 正常取数命中了推测 / 预取写进的缓存：省下的就是那次取数的时长（边想边取的命中，prefetch.ts 记进运行速度）
    if (by.kind === "user" && hit.origin) noteLiveReuse({ ws, by, from: hit.origin, via: "cache", savedMs: hit.ms ?? 0 });
    // 推测 / 预取取到的：是为这句话（或它的下一步按钮）提前取的，不是「之前问过、直接复用」——不标缓存时长，
    // 模型看到的和现取的一样（取数时间 fetchedAt 照实是那次取数的时刻，回答里「数据取于几点」仍然准确）
    if (hit.origin && hit.origin.kind !== "user") return cloneLive(hit.value);
    return { ...cloneLive(hit.value), cacheAgeMs: Math.max(0, Date.now() - hit.at) };
  }
  const gen = liveGeneration(ws);
  const sink = progressSink(q.onProgress);
  const fetchOnce = () =>
    singleFlight(
      ws,
      key,
      q.signal,
      async (signal, progress) => {
        const started = Date.now();
        const res = await fetchLiveRaw(ctx, rt, t, { ...q, signal, onProgress: progress }, integrations);
        if (cacheable(res)) {
          // 日期范围含今天：今天的数还在变，缓存短一些；昨天以前的日子基本不再变，缓存长一些（live-cache.ts liveCacheTtlFor）
          const today = dateInZone(Date.now(), tz);
          cachePut(ws, key, res, { at: res.fetchedAt, ttlMs: liveCacheTtlFor(res.range?.to, today), gen, rows: res.rows.length, origin: liveOrigin(), ms: Date.now() - started });
        }
        return res;
      },
      sink,
    );
  const joined = by.kind === "user" ? flightOf(key) : null;
  const joinedAt = Date.now();
  let r = await fetchOnce();
  if (joined && joined.origin.kind !== "user") {
    // 合并进了推测 / 预取发起的取数：那次的时限从它开始算，结果不完整（时限、推测遇限流停下……）时正常取数照常重取一次
    // （按天缓存里已取完的日子直接用），不让推测让用户拿到更少的数；完整的就是省下了推测先跑的那段时间
    if (!cacheable(r)) r = await fetchOnce();
    else noteLiveReuse({ ws, by, from: joined.origin, via: "join", savedMs: Math.max(0, joinedAt - joined.startedAt) });
  }
  return cloneLive(r);
}

async function fetchLiveRaw(ctx: Context, rt: OntologyRuntime, t: ObjectTypeDef, q: LiveQuery, known?: Integrations): Promise<LiveResult> {
  const conds = liveConditions(t, q.where);
  const tz = q.timezone || rt.settings.timezone || "UTC";
  const max = maxRowsOf(q);
  const limit = Math.max(1, Math.min(max, Math.floor(q.limit ?? max)));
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
  const integrations = known ?? (await integrationsBySlug(ctx));
  const timeoutMs = q.timeoutMs ?? liveTimeoutMs();
  const deadlineAt = Date.now() + timeoutMs;
  const deadline = AbortSignal.timeout(timeoutMs);
  const share = Math.max(1, Math.ceil(limit / bindings.length));
  const maxCalls = q.engine ? LIVE_ENGINE_MAX_CALLS : LIVE_MAX_CALLS;
  const runs = await Promise.all(
    bindings.map(async (s) => {
      const integ = integrations.get(s.integration);
      // MCP 连接的来源：这一次取数里各块共用一个连接，取完关掉
      const caller = integ?.data.transport === "mcp" ? sourceCaller(ctx, integ) : undefined;
      try {
        return await runSource(ctx, rt, t, s, integ, { conds, range, explicitRange: !!q.range, tz, share, maxCalls, deadline, deadlineAt, engine: q.engine, signal: q.signal, object: q.object, params: q.params, aggregate: q.aggregate, fields: q.fields, progress: progressSink(q.onProgress), caller });
      } finally {
        await caller?.close();
      }
    }),
  );
  const fetchedAt = Date.now();
  const ok = runs.filter((r) => !r.report.error || r.rows.length > 0);
  if (!ok.length) {
    const first = runs[0].report.error!;
    const allMissing = runs.every((r) => r.report.error?.code === "integration_missing");
    // 「还没连接」只给真的没连接 / 凭据被拒的；连接是好的、缺权限或没开通的是 setup_required（代码复核 Important 1）
    const allConnect = runs.every((r) => r.report.error?.code === "not_connected" || r.report.error?.code === "auth_failed");
    const allSetup = runs.every((r) => r.report.error?.code === "setup_required" || r.report.error?.code === "not_connected" || r.report.error?.code === "auth_failed");
    throw new ApiError(allMissing || allConnect || allSetup ? 409 : 502, first.message, {
      params: first.params,
      code: allMissing ? "integration_missing" : allConnect ? "integration_not_connected" : allSetup ? "setup_required" : "live_failed",
      details: { type: t.name, sources: runs.map((r) => r.report), next: first.next },
    });
  }
  let rows = runs.flatMap((r) => r.rows);
  let truncated = runs.some((r) => r.report.truncated);
  let cut = false;
  if (rows.length > limit) {
    rows = rows.slice(0, limit);
    truncated = cut = true;
  }
  // 停下的原因：任一来源到时限就算 deadline（平台慢，不是范围太大）；其次 budget、rows；都不是而有块没取到是 partial
  const stops = runs.map((r) => r.report.stopped).filter((x): x is LiveStop => !!x);
  const reason: LiveStop | undefined = stops.includes("deadline") ? "deadline" : stops.includes("budget") ? "budget" : stops.includes("rows") || cut ? "rows" : stops.includes("partial") ? "partial" : undefined;
  if (reason === "deadline") warnings.push({ message: LIVE_SLOW_WARNING, params: { seconds: Math.round(timeoutMs / 1000), rows: rows.length } });
  const failed: LiveFailed[] = runs.filter((r) => r.report.failed).map((r) => ({ source: r.report.label, ...r.report.failed! }));
  if (failed.length) warnings.push(partialWarning(failed));
  for (const r of runs) if (r.report.error) warnings.push({ message: r.report.error.message, params: r.report.error.params });
  for (const r of runs) for (const n of r.report.notices ?? []) warnings.push(n);
  const ratios = runs.filter((r) => r.report.truncated).map((r) => r.report.coverage?.ratio ?? null);
  const coverage: LiveCoverage = {
    rows: rows.length,
    ratio: !truncated ? 1 : ratios.length && ratios.every((x) => x !== null) ? Math.min(...(ratios as number[])) : null,
    ...(truncated && reason ? { reason } : {}),
    ...(failed.length ? { failed } : {}),
  };
  const through = runs.map((r) => r.report.coverage?.through).filter((x): x is string => !!x).sort()[0];
  if (through) coverage.through = through;
  // 按天的缺口：任一来源只取到一部分的日期是「一部分」；某个来源完全没取到、别的来源取到了的日期合起来也只是一部分
  if (truncated) {
    const partial = new Set(runs.flatMap((r) => r.report.gaps?.partialDays ?? []));
    const missing = runs.flatMap((r) => r.report.gaps?.missingDays ?? []);
    const others = runs.filter((r) => r.rows.length > 0).length;
    for (const d of missing) if (others > 1 || runs.some((r) => !r.report.gaps?.missingDays.includes(d) && r.rows.length > 0)) partial.add(d);
    const missingDays = [...new Set(missing)].filter((d) => !partial.has(d)).sort();
    if (partial.size) coverage.partialDays = [...partial].sort();
    if (missingDays.length) coverage.missingDays = missingDays;
  }
  // 计入「含哪些来源」：取到了记录，或者完整跑完（这段时间确实没有数据）
  const platforms = [...new Set(runs.filter((r) => r.rows.length > 0 || (!r.report.error && !r.report.truncated)).map((r) => r.report.label))];
  return { rows, fetchedAt, truncated, ...(range ? { range } : {}), coverage, sources: runs.map((r) => r.report), platforms, warnings };
}
