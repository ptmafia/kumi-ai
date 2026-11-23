// Ptengine 代理（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §14「代理」、§15.2、调研 2026-11-21-ptengine-heatmap-experience-insight.md §5）：
//   POST /api/ptengine/:profileAssetId/graphql      → Ptengine 后端 /graphql
//   POST /api/ptengine/:profileAssetId/rest/<path>  → Ptengine 后端 /<path>
//
// 本期只读、白名单（安全评审 C3）：只有下面 READ_GRAPHQL_FIELDS / READ_REST 里逐个核对过后端源码（只读、按请求里的 sid 取数）的接口能经代理，
// 其余（含全部 mutation 与 REST 写）一律 403 ptengine_denied。写功能以后按功能逐项加进白名单，届时要求编辑权限 + 确认 + 审计（docs/LAUNCH-CHECKLIST.md）。
// 权限全部在 Kumi：能看到这个档案资产才能读；只给登录用户（不收 API Key）。
// 服务端用档案连接凭证补上 Authorization / uid / sid / ts / ptengine-page-path；调用方带来的身份头一律丢掉，只转发白名单里的几个头。
// Ptengine 后端对 sid 越权大多只记日志不拦（调研 §5），所以请求里出现的所有站点编号（请求头、按 qs 语义的查询串含数组 / 嵌套写法、JSON 正文任意深度、
// GraphQL 变量与字面量）都要是这个档案的 sid。GraphQL 文档按最严的写法收：只能有一个 query 操作；不收块字符串、变量默认值、片段——
// 粗解析器和 Ptengine 的解析器在这些写法上一旦理解不一致，就可能把 mutation 或别的字段藏过去（安全评审 C1 / C2）。
// 请求正文上限 2MB（本期只读）、到响应头 120 秒（与 Ptengine 网关一致）；SSE 与非 JSON 原样边收边转，JSON 响应只缓冲前几 MB 看错误码，更大的照样边收边转。
// 凭证失效：正文错误码 PTX_UNAUTHORIZED / UNAUTHENTICATED 直接算；只回 401（或 PTX_FORBIDDEN）没有明确错误码时先用这份凭证探一下 profilesByPermission，
// 探也失败才算（安全评审 I1）→ 档案标「需要重新连接」并通知管理者，回 409 ptengine_reconnect。PTX_PROFILE_2FA_* 原样交回并加提示头。
// 多节点：没有进程内的正确性状态（凭证在库）；限流与在途请求数都是共享计数（server/cluster/ratelimit.ts，按工作空间与档案）。
// 「服务端内部写」（域名调研 §5，计划 Task 6 / Task 12）：INTERNAL_GRAPHQL_FIELDS 里的采集域名接口与区块配置接口只能经 callInternalGraphql 由 Kumi 服务端调用——
// 写字段不在 READ_GRAPHQL_FIELDS 里，HTTP 代理与 Agent 工具一律 403；写要各自的开关打开（PTENGINE_TRACKING_DOMAINS_API / PTENGINE_BLOCK_CONFIG_WRITE）、
// 编辑者以上、档案 edit（这里再核一次）、正文只收这个功能的字段；明确勾选 / 发布触发与审计由调用方（server/domains/ptengine-reg.ts、server/landing-pages/blocks.ts）负责。
// 例外：热图深链 setHeatMapWithToken（开关 PTENGINE_HEATMAP_LINK，server/landing-pages/heatmap.ts）只加一条热图缓存、按读授权（档案 view），见 heatmap.ts。
// A/B 测试的体验记录（计划 Task 21，server/integrations/ptengine/engage/）：4.0 / 两代共用的 GraphQL 写（createEngageV4、updateEngageV4、publishEngageV4、pauseEngageV4、
// stopOtherVersionTraffic、previewKey）同样只经 callInternalGraphql；5.0 的 REST（/api/v1/experience/…）只经 callInternalRest。写一律要开关 PTENGINE_ABTEST_WRITE（默认关）、
// 编辑者以上 + 档案 edit、正文只收 Kumi 会写的字段（engage/wire.ts）；记录归属的双重校验与审计在适配器（engage/index.ts）。每个请求带服务端生成的 ts（毫秒）与 traceId（uuid）。
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { ApiError, fail, requireEdit, type Context } from "../../store";
import { safeFetch } from "../../network.ts";
import { giveBack, rateLimit, tryAcquire } from "../../cluster/ratelimit.ts";
import { msg } from "../../../shared/i18n/index.ts";
import { ADD_TRACKING_DOMAIN_MUTATION, blockConfigInputProblem, blockConfigQueryProblem, errorCodeOf, NP_PACKAGE_PTX_QUERY, PTX_LEGACY_PACKAGE_QUERY, isAuthFailure, PTENGINE_TIMEOUT_MS, ptengineBackendUrl, PtengineError, ptengineProfiles, REMOVE_TRACKING_DOMAIN_MUTATION, trackingDomainInputProblem } from "./client.ts";
import { platformDomainsConfig } from "../../engine/cloudflare-platform.ts";
import { loadProfile, onCredentialRejected, profileToken, USER_GROUP_LIST_QUERY, type LoadedProfile } from "./profiles.ts";
import { heatmapLinkInputProblem } from "./heatmap.ts";
import { randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { ENGAGE_DETAIL_DOCS, ENGAGE_ID_RE, ENGAGE_READ_DOCS, engageMutationProblem, onsiteMutationProblem, V5_IDEM_RE, V5_PATHS, v5BodyProblem } from "./engage/wire.ts";

/** 请求正文上限：本期只读，查询正文用不到更大（安全评审 N-M2） */
export const PROXY_MAX_BODY = 2 * 1024 * 1024;
/** JSON 响应只缓冲这么多来判断错误码；更大的边收边转（HTTP 代理）/ 拒绝（服务端自己取数，见 INTERNAL_MAX） */
const JSON_BUFFER_MAX = 4 * 1024 * 1024;
/** 服务端自己取数（本体、Agent）一次最多读多少 */
const INTERNAL_MAX = 16 * 1024 * 1024;
const envInt = (name: string, fallback: number) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : fallback;
};
/** 每分钟：每个工作空间合计、每个档案 */
const WORKSPACE_PER_MIN = () => envInt("PTENGINE_PROXY_WORKSPACE_PER_MIN", 600);
const PROFILE_PER_MIN = () => envInt("PTENGINE_PROXY_PROFILE_PER_MIN", 300);
/** 每个工作空间同时在途的代理请求数（跨节点共享；计数窗口比单次请求的最长时限长，节点崩了漏还的名额到窗口结束自动清掉） */
const WORKSPACE_INFLIGHT = () => envInt("PTENGINE_PROXY_WORKSPACE_INFLIGHT", 20);
const INFLIGHT_WINDOW_MS = 10 * 60_000;

/** 调用方能带过去的请求头（其余一律丢掉；身份相关的由服务端补） */
const FORWARD_HEADERS = new Set(["content-type", "accept", "accept-language", "traceid", "x-request-id"]);
/** 回给调用方的响应头（缓存头不回传：一律 no-store） */
const RETURN_HEADERS = ["content-type", "etag", "last-modified", "content-disposition", "x-request-id"];
/** 请求里代表档案的键（小写；正文任意深度、查询串、GraphQL 字面量） */
const SID_KEYS = new Set(["sid", "sids", "profileid", "profile_id", "profileids", "profile_ids", "siteid", "sourceprofileid", "targetprofileid", "masterprofileid", "virtualprofileid"]);

/**
 * GraphQL 读字段白名单（根字段）。每一项都在 backend 源码里核对过：在 type Query 下、只读、按入参里的 sid / profileId 取这个档案的数（入参的站点编号由 classifyRequest 核对）。
 * 出处：heat-map/heat-map.graphql（热图数据、曲线、页面列表、页面 / 区块 / 元素报表、选区指标、细分目录、转化配置读）、home/home.graphql（设备分布）、
 * page-analysis（AI 额度）、pte/pte.graphql（历史热图配置读）、np-package（热图权限）、usergroup（事件与属性目录）。
 * profilesByPermission 不收：它列的是导入账号下的全部档案（含没导入的名称与域名），只给服务端导入 / 凭证探测内部用（安全评审）。
 * 不收：会消耗 AI 额度或写缓存的 AI 总结 / 分析、user-summary 系列（读写混合、只查 sid 非空）、账号 / 密钥 / 降级 / 超级登录这类账号级接口、一切 mutation。
 * 区块配置读 getLpoConfigs / getSlpoConfigs 不收（Task 12 评审 I1）：带 blockScreenshot 时 Ptengine 调截图服务并回写库（lp-optimize.service.ts:80-94、
 * page-analysis.service.ts:332-360）。Kumi 自己要读区块配置时走 callInternalGraphql（只认不带 blockScreenshot 的固定文档）。
 * 其余字段逐个核对过（2026-11-22）：没有写库、排任务、扣额度；多数在 Redis 里按入参哈希做带 TTL 的读穿缓存。
 */
export const READ_GRAPHQL_FIELDS = new Set([
  "getHeatMapData",
  "getHeatMapBaseDetail",
  "getCurveData",
  "getPtiHeatMapUrlList",
  "getPtiHeatMapUrlListByPageGroupId",
  "getHomeUrlTerminalDetail",
  "getHeatMapPageMetricsReport",
  "getHeatMapPageInsightReport",
  "listBlockMetricsReport",
  "listElementMetricsReport",
  "getBaseMetricsBySelectors",
  "getDetailByClickSelectors",
  "getDetailByAttentionTime",
  "listFilter",
  "getFilterDictDetail",
  "getHeatMapPageConversionConfig",
  "getHistoryHeatMapConfigs",
  "getHeatmapPrivilege",
  "getAiPackageInfo",
  "getEventsWithProperties",
  "dictData",
  "__typename",
]);
/**
 * REST 读接口白名单（只收 POST）：backend 的 data-query（ProfileAccessGuard：正文 profile_id 归属 + ptengineV5）、目录、流式、分派；
 * schema-query 的 user-list（SchemaQueryScopeGuard）；insight（请求里的 scope.sid）。
 * 页面分析的流式读（/api/page-analysis/ 下的三个 stream 接口）本期不收：block-insight 按 summaryId / blockId 取数、Kumi 核对不了归属，且消耗 Ptengine AI 额度；
 * 热图 / 区块分析功能上线时连同归属校验（先经代理读出该 summary 属于本档案）一起加回。
 */
// i18n-ignore：结构 · 接口路径（不是自然语言）；没命中就不在白名单里，一律拒绝
export const READ_REST: RegExp[] = [/^\/api\/v1\/data-query$/, /^\/api\/v1\/data-query\/(catalog|stream|dispatch)$/, /^\/schema-query\/user-list$/, /^\/insight$/];

// ---------------------------------------------------------------- GraphQL 粗解析（不引入 graphql 包；只收最朴素的写法）

/** sidVars：站点编号类的键后面直接跟变量（sid: $x、sid: [$x]）时的变量名——classifyRequest 取 variables[名字] 核对，没给也拒绝（安全评审 N-C1） */
export type GraphqlShape = { operations: ("query" | "mutation" | "subscription")[]; fields: string[]; literalSids: string[]; sidVars: string[] };

const unsupported = (): never => {
  throw new ApiError(400, msg("这段 GraphQL 的写法经 Kumi 不支持：只能是一个 query 操作，不能用块字符串、变量默认值和片段"), { code: "ptengine_graphql_unsupported" });
};

/**
 * 读出操作类型、根字段名、查询文本里写死的站点编号。只收：注释、普通字符串（标准转义）、名字、数字、标点；
 * 块字符串、变量默认值（=）、片段（... / fragment）、没闭合的字符串或括号、多个操作定义 → 400（安全评审 C1 / C2）。
 */
export function analyzeGraphql(query: string): GraphqlShape {
  const src = String(query ?? "");
  if (src.includes('"""')) unsupported();
  const tokens: { t: string; v: string; esc?: boolean }[] = [];
  for (let i = 0; i < src.length; ) {
    const c = src[i];
    if (c === "#") {
      while (i < src.length && src[i] !== "\n" && src[i] !== "\r") i++;
      continue;
    }
    if (/\s|,/.test(c)) {
      i++;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      let v = "";
      let closed = false;
      let esc = false;
      while (j < src.length) {
        const ch = src[j];
        if (ch === '"') {
          closed = true;
          break;
        }
        if (ch === "\n" || ch === "\r") break;
        if (ch === "\\") {
          esc = true;
          v += src[j + 1] ?? "";
          j += 2;
          continue;
        }
        v += ch;
        j++;
      }
      if (!closed) unsupported();
      tokens.push({ t: "str", v, ...(esc ? { esc: true } : {}) });
      i = j + 1;
      continue;
    }
    if (src.startsWith("...", i)) unsupported();
    const m = /^[_A-Za-z][_0-9A-Za-z]*/.exec(src.slice(i, i + 200));
    if (m) {
      tokens.push({ t: "name", v: m[0] });
      i += m[0].length;
      continue;
    }
    const n = /^-?\d+(\.\d+)?([eE][+-]?\d+)?/.exec(src.slice(i, i + 60));
    if (n) {
      tokens.push({ t: "num", v: n[0] });
      i += n[0].length;
      continue;
    }
    if (c === "=") unsupported();
    tokens.push({ t: "punct", v: c });
    i++;
  }
  const operations: GraphqlShape["operations"] = [];
  const fields: string[] = [];
  const literalSids: string[] = [];
  const sidVars: string[] = [];
  let depth = 0;
  let paren = 0;
  let bracket = 0;
  let inOp = false;
  for (let k = 0; k < tokens.length; k++) {
    const tok = tokens[k];
    // 站点编号类的参数：字面量 sid: "…" / profileId: ["…"]，或变量 sid: $x / sid: [$x]（变量值由 classifyRequest 核对）；
    // 字面量里带反斜杠转义的一律不收（解析器之间对转义的理解可能不一致，安全评审 N-M3）
    if (tok.t === "name" && SID_KEYS.has(tok.v.toLowerCase()) && tokens[k + 1]?.v === ":") {
      const take = (x: { t: string; v: string; esc?: boolean } | undefined, next: { t: string; v: string } | undefined) => {
        if (!x) return;
        if (x.t === "str" || x.t === "num") {
          if (x.esc) unsupported();
          literalSids.push(x.v);
        } else if (x.v === "$" && next?.t === "name") sidVars.push(next.v);
      };
      if (tokens[k + 2]?.v === "[") for (let j = k + 3; j < tokens.length && tokens[j].v !== "]"; j++) take(tokens[j], tokens[j + 1]);
      else take(tokens[k + 2], tokens[k + 3]);
    }
    if (depth === 0 && paren === 0) {
      if (tok.t === "name" && (tok.v === "query" || tok.v === "mutation" || tok.v === "subscription")) {
        if (inOp) unsupported();
        operations.push(tok.v);
        inOp = true;
        continue;
      }
      if (tok.t === "name" && tok.v === "fragment") unsupported();
      if (tok.v === "{" && !inOp) {
        operations.push("query");
        inOp = true;
      }
    }
    if (tok.v === "(") paren++;
    else if (tok.v === ")") {
      paren--;
      if (paren < 0) unsupported();
    } else if (tok.v === "[") bracket++;
    else if (tok.v === "]") bracket--;
    else if (tok.v === "{" && paren === 0) depth++;
    else if (tok.v === "}" && paren === 0) {
      depth--;
      if (depth < 0) unsupported();
    } else if (depth === 1 && paren === 0 && tok.t === "name" && tokens[k - 1]?.v !== "@" && tokens[k - 1]?.v !== ":") {
      // 别名：alias: field —— 取冒号后面的真名
      if (tokens[k + 1]?.v === ":" && tokens[k + 2]?.t === "name") {
        fields.push(tokens[k + 2].v);
        k += 2;
      } else fields.push(tok.v);
    }
  }
  if (!operations.length || operations.length > 1 || depth !== 0 || paren !== 0 || bracket !== 0) unsupported();
  return { operations, fields, literalSids, sidVars };
}

/** JSON 正文 / 变量里所有站点编号类的值 */
export function sidValues(v: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 40 || out.length > 1000) return out;
  if (Array.isArray(v)) for (const x of v) sidValues(x, out, depth + 1);
  else if (v && typeof v === "object")
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (SID_KEYS.has(k.toLowerCase())) {
        if (typeof x === "string" || typeof x === "number") out.push(String(x));
        else if (Array.isArray(x)) for (const y of x) if (typeof y === "string" || typeof y === "number") out.push(String(y));
          else sidValues(y, out, depth + 1);
        else sidValues(x, out, depth + 1);
      } else sidValues(x, out, depth + 1);
    }
  return out;
}

/**
 * 查询串里的站点编号，按 Ptengine（Nest / express 的 qs）同样的理解：`sid=`、`sid[]=`、`sid[0]=`、`a[sid]=`、`a[b][profileId]=`、`a.sid=`——
 * 键里任何一段是站点编号类的名字，这个值就要核对（比 qs 更严：点号写法也查）。
 */
export function querySids(search: string): string[] {
  const out: string[] = [];
  for (const [k, v] of new URLSearchParams(search)) {
    const parts = k.split(/[[\].]+/).filter(Boolean);
    if (parts.some((x) => SID_KEYS.has(x.toLowerCase()))) out.push(v);
  }
  return out;
}

const sidMismatch = (values: string[], sid: string) => values.find((x) => x.trim() !== sid);

function rejectSid(p: LoadedProfile): never {
  fail(403, "这次请求里带了不属于档案「{name}」的站点编号：经 Kumi 只能查这个档案自己的数据", { name: p.asset.name }, { code: "ptengine_sid_mismatch" });
}
const denied = (what: string): never => fail(403, "「{path}」不在 Kumi 开放的 Ptengine 读接口里", { path: what.slice(0, 120) }, { code: "ptengine_denied" });

export type ForwardRequest = {
  kind: "graphql" | "rest";
  method: string;
  /** rest：Ptengine 后端路径（以 / 开头，可带查询串）；graphql 忽略 */
  path: string;
  /** 调用方的请求头（小写键）；只有白名单里的会转发 */
  headers: Record<string, string | string[] | undefined>;
  body: Buffer | null;
};

/**
 * 服务端内部调用的 GraphQL 字段：采集域名的读与写（Ptengine 新接口草案，域名调研 §5，server/domains/ptengine-reg.ts）、
 * 区块配置的读与写（LPO 配置，计划 Task 12，server/integrations/ptengine/blocks.ts）。写字段都不在 READ_GRAPHQL_FIELDS 里（HTTP 代理与 Agent 工具一律 403），
 * 各自有开关（INTERNAL_WRITE_GATES），关着时绝不发出。
 */
export const INTERNAL_GRAPHQL_FIELDS = {
  // getProfileNpPackageInfo：A/B 测试 / 站内触达的前提检查读档案套餐（server/integrations/ptengine/package.ts ptxPackageOf 只认 NP_PACKAGE_PTX_QUERY，两边共用）
  // getProfilePackage：旧套餐体系的档案读旧套餐（package.ts，只认 PTX_LEGACY_PACKAGE_QUERY）
  // getEngageV4 / queryEngageV4ListWithIds / queryHarnessExperienceList / getMultiVersionDetailReport：A/B 测试的体验记录读（engage/wire.ts 的固定文档）
  // getEngageV4MetricsReport / getEngageV4CurveData / getEngageV4InsightReport：站内触达的施策报告（合计、按天、按设备；engage/wire.ts 的固定文档，Task 31）
  // getGoalsConfig：A/B 测试的目标映射读档案的转化目标（4.0 记录只能绑 goal 表里的；engage/wire.ts GOALS_CONFIG_QUERY）
  // getUserGroupListByProfileId：站内触达的人群读档案的分群列表（profiles.ts readProfileSegments，只认 USER_GROUP_LIST_QUERY）
  query: new Set(["profileTrackingDomains", "getSlpoConfigs", "getProfileNpPackageInfo", "getProfilePackage", "getUserGroupListByProfileId", "getEngageV4", "queryEngageV4ListWithIds", "queryHarnessExperienceList", "getMultiVersionDetailReport", "getGoalsConfig", "getEngageV4MetricsReport", "getEngageV4CurveData", "getEngageV4InsightReport"]),
  mutation: new Set([
    "addProfileTrackingDomain",
    "removeProfileTrackingDomain",
    "createSlpoConfig",
    "updateSlpoConfig",
    "deletePageAnalysisBE",
    "setHeatMapWithToken",
    "createEngageV4",
    "updateEngageV4",
    "publishEngageV4",
    "pauseEngageV4",
    "deleteEngageV4",
    "stopOtherVersionTraffic",
    "previewKey",
    // 站内触达的排期发布（指定了将来的开始时间；只给用途 onsite，A/B 测试不用）
    "saveAndScheduleEngageV4",
    // 站内触达结束可选 A/B：删掉没胜出的版本并整份重写（只给用途 onsite，Task 32）
    "deleteAndUpdateEngageVersions",
  ]),
} as const;
/** 内部读里要逐字核对正文的字段（带某些参数就有写副作用的） */
const INTERNAL_READ_CHECKS: Record<string, (query: string, variables: Record<string, unknown>) => string | null> = {
  getSlpoConfigs: blockConfigQueryProblem,
  // 套餐：整份结果含价格与账单，只收这两份固定文档（只取 A/B 一项 / 只取站内触达用得到的几项权限与用量）
  getProfileNpPackageInfo: (query) => (query === NP_PACKAGE_PTX_QUERY ? null : "query"),
  getProfilePackage: (query) => (query === PTX_LEGACY_PACKAGE_QUERY ? null : "query"),
  // 分群列表：只收固定文档（不带参数，按请求头的 sid）
  getUserGroupListByProfileId: (query) => (query === USER_GROUP_LIST_QUERY ? null : "query"),
  // 体验记录读：只认固定文档
  ...Object.fromEntries(Object.entries(ENGAGE_READ_DOCS).map(([f, doc]) => [f, (query: string) => (query === doc ? null : "query")])),
  // 详情：A/B 测试与站内触达各一份固定文档（站内触达多取人群、页面规则、触发、排期与弹窗，engage/wire.ts ONSITE_DETAIL_QUERY）
  getEngageV4: (query) => (ENGAGE_DETAIL_DOCS.includes(query) ? null : "query"),
};

/** Ptengine 登记采集域名的接口开关（检查点 CP-1：Ptengine 上线接口、测试环境验证后才打开；默认关） */
export const trackingDomainsApiEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => /^(on|true|1|yes)$/i.test(String(env.PTENGINE_TRACKING_DOMAINS_API ?? "").trim());
/** 写区块配置的开关（检查点 CP-4：Ptengine 答复格式、经授权在测试环境验证后才打开；默认关——关着时发布只计算、存快照） */
export const blockConfigWriteEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => /^(on|true|1|yes)$/i.test(String(env.PTENGINE_BLOCK_CONFIG_WRITE ?? "").trim());

/** 页面级热图深链的开关（Task 14：服务端以档案连接凭证调 setHeatMapWithToken 换热图令牌（长期有效的分享链接，Ptengine 没有过期 / 作废）；经授权在测试环境真实生成一次后才打开，CP-14；默认关——关着时发布页给「在 Ptengine 打开」档案首页） */
export const heatmapLinkEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => /^(on|true|1|yes)$/i.test(String(env.PTENGINE_HEATMAP_LINK ?? "").trim());
/** A/B 测试写 Ptengine 体验记录的开关（检查点 CP-14：经授权在测试环境把 4.0 / 5.0 各走通一遍后才打开；默认关——关着时任何路径都不调体验记录的写接口） */
export const abtestWriteEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => /^(on|true|1|yes)$/i.test(String(env.PTENGINE_ABTEST_WRITE ?? "").trim());
export const abtestWriteGate = (): void => {
  if (!abtestWriteEnabled()) fail(409, "Kumi 发布 A/B 测试到 Ptengine 还没有打开", undefined, { code: "ptengine_abtest_write_off" });
};
/**
 * 站内触达写 Ptengine 投放记录的开关（计划 Task 29、检查点 CP-14：经授权在测试环境把弹窗与悬浮条各走通一遍——建 → 回读 → 发布 → 更新 → 停止——后才打开；默认关）。
 * 关着时任何路径都不调站内触达的写接口（createEngageV4 / updateEngageV4 / deleteAndUpdateEngageVersions / publishEngageV4 / saveAndScheduleEngageV4 / pauseEngageV4 / deleteEngageV4），与 A/B 测试的开关各管各的。
 */
export const onsiteWriteEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => /^(on|true|1|yes)$/i.test(String(env.PTENGINE_ONSITE_WRITE ?? "").trim());
export const onsiteWriteGate = (): void => {
  if (!onsiteWriteEnabled()) fail(409, "Kumi 发布站内触达到 Ptengine 还没有打开", undefined, { code: "ptengine_onsite_write_off" });
};
const heatmapGate = (): void => {
  if (!heatmapLinkEnabled()) fail(409, "Ptengine 热图链接还没有打开", undefined, { code: "ptengine_heatmap_link_off" });
};

/**
 * 内部写字段 → 开关（关着 409、不发出）与正文检查（只收这个功能那几个字段，不合格 403 ptengine_denied）。
 * need：调用者要对档案有什么权限——默认 edit（编辑者以上）；setHeatMapWithToken 只往 Ptengine 的热图缓存表加一行、不改档案设置，
 * 档案 view 即可（仍要登录、不收 API Key）；得到的令牌是长期有效的分享链接，「分享」的权限（页面 edit）由调用方 server/landing-pages/heatmap.ts 管，依据见 heatmap.ts 文件头。
 */
const trackingGate = (): void => {
  if (!trackingDomainsApiEnabled()) fail(409, "Ptengine 还没有开放登记采集域名的接口：请在 Ptengine 档案设置里手动添加", undefined, { code: "ptengine_reg_unavailable" });
};
/** 采集域名的主机名规则：与 Kumi 收客户域名同一份（本地云放行 *.localhost，server/engine/cloudflare-platform.ts） */
const trackingHostRules = (): { allowLocalhost: boolean } => ({ allowLocalhost: platformDomainsConfig()?.allowLocalhost ?? false });
const blockGate = (): void => {
  if (!blockConfigWriteEnabled()) fail(409, "写 Ptengine 区块配置还没有打开", undefined, { code: "ptengine_block_config_off" });
};
const INTERNAL_WRITE_GATES: Record<string, { gate: () => void; body?: (query: string, variables: Record<string, unknown>) => string | null; need?: "view" | "edit" }> = {
  setHeatMapWithToken: { gate: heatmapGate, body: heatmapLinkInputProblem, need: "view" },
  addProfileTrackingDomain: { gate: trackingGate, body: (q, v) => trackingDomainInputProblem(q, v, ADD_TRACKING_DOMAIN_MUTATION, trackingHostRules()) },
  removeProfileTrackingDomain: { gate: trackingGate, body: (q, v) => trackingDomainInputProblem(q, v, REMOVE_TRACKING_DOMAIN_MUTATION, trackingHostRules()) },
  createSlpoConfig: { gate: blockGate, body: blockConfigInputProblem },
  updateSlpoConfig: { gate: blockGate, body: blockConfigInputProblem },
  deletePageAnalysisBE: { gate: blockGate, body: blockConfigInputProblem },
  createEngageV4: { gate: abtestWriteGate, body: engageMutationProblem },
  updateEngageV4: { gate: abtestWriteGate, body: engageMutationProblem },
  publishEngageV4: { gate: abtestWriteGate, body: engageMutationProblem },
  pauseEngageV4: { gate: abtestWriteGate, body: engageMutationProblem },
  deleteEngageV4: { gate: abtestWriteGate, body: engageMutationProblem },
  stopOtherVersionTraffic: { gate: abtestWriteGate, body: engageMutationProblem },
  previewKey: { gate: abtestWriteGate, body: engageMutationProblem },
};
/**
 * 用途 onsite（站内触达，server/integrations/ptengine/engage/onsite.ts 声明）的体验记录写：同一组字段换成站内触达的开关与正文检查（类型 POPUP / STICKY_BAR、版本结构……）；
 * deleteAndUpdateEngageVersions 只给站内触达（结束可选 A/B 只留胜出的版本，Task 32）。
 * 用途由服务端调用方写死在代码里（不来自请求）；A/B 测试的写照旧走上面那张表，两个开关互不放行。
 */
const ONSITE_WRITE_GATES: Record<string, { gate: () => void; body?: (query: string, variables: Record<string, unknown>) => string | null; need?: "view" | "edit" }> = Object.fromEntries(
  ["createEngageV4", "updateEngageV4", "deleteAndUpdateEngageVersions", "publishEngageV4", "saveAndScheduleEngageV4", "pauseEngageV4", "deleteEngageV4"].map((f) => [f, { gate: onsiteWriteGate, body: onsiteMutationProblem }]),
);

/** 校验：不在白名单里的拒绝、站点编号不对的拒绝；返回日志 / 审计用的标签 */
export function classifyRequest(p: LoadedProfile, r: ForwardRequest): { label: string } {
  const sid = p.row.sid;
  const ct = String(r.headers["content-type"] ?? "").toLowerCase();
  // 头里的站点编号（会被丢掉，但带错了说明调用方以为在查别的档案）
  for (const h of ["sid", "profile-id", "profileid", "siteid"]) {
    const v = r.headers[h];
    if (typeof v === "string" && v.trim() && v.trim() !== sid) rejectSid(p);
  }
  if (r.method !== "POST") denied(`${r.method} ${r.kind === "rest" ? r.path : "/graphql"}`);
  if (!ct.includes("application/json")) fail(415, "经 Kumi 转发的请求正文只支持 JSON", undefined, { code: "ptengine_body_unsupported" });
  let body: unknown;
  try {
    body = JSON.parse((r.body ?? Buffer.from("{}")).toString("utf8"));
  } catch {
    fail(400, "请求正文不是合法的 JSON");
  }
  if (r.kind === "graphql") {
    const b = body as { query?: unknown; variables?: unknown };
    if (Array.isArray(body) || !b || typeof b.query !== "string") fail(400, "GraphQL 请求要带 query（不支持批量）");
    const shape = analyzeGraphql(b.query as string);
    if (shape.operations[0] !== "query") denied(shape.operations[0]);
    const bad = shape.fields.find((f) => !READ_GRAPHQL_FIELDS.has(f));
    if (bad || !shape.fields.length) denied(bad ?? "graphql");
    // 站点编号类参数里引用的变量：变量叫什么都要核对（listFilter(sid: $x) + { x: "别的站点" }），没给值也拒绝
    const vars = (b.variables && typeof b.variables === "object" && !Array.isArray(b.variables) ? b.variables : {}) as Record<string, unknown>;
    const fromVars: string[] = [];
    for (const name of shape.sidVars) {
      const v = vars[name];
      if (v === undefined || v === null) rejectSid(p);
      if (typeof v === "string" || typeof v === "number") fromVars.push(String(v));
      else if (Array.isArray(v) && v.every((x) => typeof x === "string" || typeof x === "number")) fromVars.push(...v.map(String));
      else rejectSid(p);
    }
    if (sidMismatch([...shape.literalSids, ...fromVars, ...sidValues(b.variables)], sid) !== undefined) rejectSid(p);
    return { label: `graphql query ${[...new Set(shape.fields)].slice(0, 8).join(",")}` };
  }
  let url: URL;
  try {
    url = new URL(r.path, "http://ptengine.invalid");
  } catch {
    fail(400, "接口路径不对");
  }
  const path = url!.pathname;
  if (!READ_REST.some((re) => re.test(path))) denied(`POST ${path}`);
  // 白名单路径本身不带站点编号；查询串与正文里的都核对
  if (sidMismatch([...querySids(url!.search), ...sidValues(body)], sid) !== undefined) rejectSid(p);
  return { label: `POST ${path}`.slice(0, 200) };
}

/** 要转发的请求头：白名单 + 服务端补的身份 */
function outgoingHeaders(p: LoadedProfile, token: string, r: ForwardRequest): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(r.headers)) {
    const key = k.toLowerCase();
    if (!FORWARD_HEADERS.has(key) || typeof v !== "string") continue;
    if (/[\r\n]/.test(v)) continue;
    out[key] = v.slice(0, 500);
  }
  out["content-type"] = "application/json";
  out.authorization = `Bearer ${token}`;
  out.uid = p.row.accountId;
  out.sid = p.row.sid;
  out.ts = String(Date.now());
  // 请求追踪号（Ptengine requestTracking 中间件记日志用；5.0 前端每个请求都带，检查点 CP-13）：调用方带了就用它，否则服务端生成
  if (!out.traceid) out.traceid = randomUUID();
  // 档案级二次验证（Ptengine Profile2FAGuard 按这个头认档案）：照实告诉 Ptengine 在哪个档案里，档案开了二次验证时照样生效
  out["ptengine-page-path"] = `/${p.row.sid}/kumi`;
  return out;
}

/** 限流（共享计数）：按工作空间合计与按档案（服务端直接调 Ptengine 的地方——例如域名的重新检查——也走这一份） */
export async function limitPtengine(ctx: Context, id: string): Promise<void> {
  return limit(ctx, id);
}
async function limit(ctx: Context, id: string): Promise<void> {
  for (const [key, n] of [
    [`ptengine-proxy:w:${ctx.workspaceId}`, WORKSPACE_PER_MIN()],
    [`ptengine-proxy:p:${id}`, PROFILE_PER_MIN()],
  ] as const) {
    const r = await rateLimit(key, n, 60_000);
    if (!r.ok) throw new ApiError(429, msg("经 Kumi 调 Ptengine 太频繁了，{n} 秒后再试"), { params: { n: r.retryAfter }, retryAfter: r.retryAfter, code: "ptengine_rate_limited" });
  }
}

/** 占一个在途名额（跨节点共享）；返回归还函数 */
async function acquireSlot(ctx: Context): Promise<() => Promise<void>> {
  const key = `ptengine-inflight:${ctx.workspaceId}`;
  // tryAcquire：不经本节点的「被拒过」缓存、超了当场退回自己加的那一次（安全评审 N-M1：rateLimit 被本节点缓存拒绝时并没有加一，不能再 giveBack）。
  // 残留：计数窗口（10 分钟）到期时清零，窗口跨过时还在途的请求结束时会多还一次（giveBack 不减到 0 以下）、同一时刻可能短暂多放几个——见上线清单
  if (!(await tryAcquire(key, WORKSPACE_INFLIGHT(), INFLIGHT_WINDOW_MS))) {
    throw new ApiError(429, msg("这个工作空间同时在查 Ptengine 的请求太多了，稍等几秒再试"), { retryAfter: 2, code: "ptengine_busy" });
  }
  let done = false;
  return async () => {
    if (done) return;
    done = true;
    await giveBack(key).catch(() => undefined);
  };
}

export type Forwarded = { status: number; headers: Headers; body: ReadableStream<Uint8Array> | null; json?: unknown; text?: string };

const reconnectError = (p: LoadedProfile) =>
  new ApiError(409, msg("Ptengine 档案「{name}」的连接已失效：请档案的管理者在档案详情里点「重新连接」，重新登录一次 Ptengine"), { params: { name: p.asset.name }, code: "ptengine_reconnect", details: { profileId: p.asset.id } });

/**
 * 凭证到底失没失效：正文错误码 PTX_UNAUTHORIZED / UNAUTHENTICATED 直接算；只回 401 或 PTX_FORBIDDEN、没有明确错误码时，
 * 用这份凭证探一次 profilesByPermission（只要令牌有效就能列），探也被拒才算（不把某个接口自己的 401 / 权限问题当成整份凭证失效）。
 */
async function credentialRejected(p: LoadedProfile, token: string, status: number, code: string): Promise<boolean> {
  if (isAuthFailure(code)) return true;
  if (status !== 401 && code !== "PTX_FORBIDDEN") return false;
  try {
    await ptengineProfiles(token, p.row.accountId);
    return false;
  } catch (e) {
    return e instanceof PtengineError && (e.status === 401 || e.status === 403 || isAuthFailure(e.code) || e.code === "PTX_FORBIDDEN");
  }
}

/** 先读最多 max 字节：读完了给整段，没读完给「已读的 + 剩下的」拼成的流 */
async function readHead(res: Response, max: number): Promise<{ whole: Buffer } | { stream: ReadableStream<Uint8Array> }> {
  if (!res.body) return { whole: Buffer.alloc(0) };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return { whole: Buffer.concat(chunks) };
    chunks.push(value);
    size += value.length;
    if (size > max) break;
  }
  const head = [...chunks];
  return {
    stream: new ReadableStream<Uint8Array>({
      pull(controller) {
        const next = head.shift();
        if (next) return void controller.enqueue(next);
        return reader.read().then(({ done, value }) => (done ? controller.close() : controller.enqueue(value)));
      },
      cancel(reason) {
        return reader.cancel(reason);
      },
    }),
  };
}

/** 一段调用范围内的取消信号（withPtengineSignal）：范围里经 forward 发出的每个 Ptengine 请求都带上它，取消时在途的请求当场中止、后面的不再发出 */
const ambientSignal = new AsyncLocalStorage<AbortSignal>();
/** 在 signal 的范围里跑 fn：fn 里（含它调到的适配器、内部读写）发往 Ptengine 的请求一律跟着 signal 取消。没给 signal 就原样跑 */
export function withPtengineSignal<T>(signal: AbortSignal | undefined, fn: () => Promise<T>): Promise<T> {
  return signal ? ambientSignal.run(signal, fn) : fn();
}

/**
 * 转发一次（HTTP 代理与服务端取数共用）：校验在调用方做完（classifyRequest）。
 * JSON 响应缓冲前 jsonMax 字节判断错误码（更大的交回流）；SSE 与其他类型原样交回流。
 */
export async function forward(p: LoadedProfile, r: ForwardRequest, o: { signal?: AbortSignal; jsonMax?: number } = {}): Promise<Forwarded> {
  const ambient = ambientSignal.getStore();
  const signal = o.signal && ambient ? AbortSignal.any([o.signal, ambient]) : (o.signal ?? ambient);
  // 已经取消了就不发出（一串调用里后面的几次）
  if (signal?.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
  o = { ...o, signal };
  const token = profileToken(p);
  const target = r.kind === "graphql" ? "/graphql" : r.path.startsWith("/") ? r.path : `/${r.path}`;
  let res: Response;
  try {
    res = await safeFetch(`${ptengineBackendUrl()}${target}`, {
      method: r.method,
      headers: outgoingHeaders(p, token, r),
      ...(r.body?.length ? { body: r.body as unknown as BodyInit } : {}),
      maxBodyBytes: PROXY_MAX_BODY,
      timeoutMs: PTENGINE_TIMEOUT_MS,
      // 流式：到响应头 120 秒，之后相邻两块数据之间最长 120 秒（SSE 长回答不被拦腰截断）
      idleTimeoutMs: PTENGINE_TIMEOUT_MS,
      ...(o.signal ? { signal: o.signal } : {}),
    });
  } catch (e) {
    if (o.signal?.aborted) throw e;
    if (e instanceof ApiError && e.status === 400) throw e;
    const timeout = (e as { name?: string })?.name === "TimeoutError";
    throw timeout ? new ApiError(504, msg("Ptengine 这次没有在时限内返回，稍后再试"), { code: "ptengine_timeout" }) : new ApiError(502, msg("连不上 Ptengine，稍后再试"), { code: "ptengine_unreachable" });
  }
  const ct = (res.headers.get("content-type") ?? "").toLowerCase();
  const isJson = ct.includes("json") || (!ct && res.status >= 400);
  if (!isJson || ct.includes("event-stream")) {
    if (res.status === 401 && (await credentialRejected(p, token, 401, ""))) {
      await res.body?.cancel().catch(() => {});
      await onCredentialRejected(p.row.workspaceId, p.row);
      throw reconnectError(p);
    }
    return { status: res.status, headers: res.headers, body: res.body };
  }
  const head = await readHead(res, o.jsonMax ?? JSON_BUFFER_MAX);
  // 超过缓冲上限的大响应（热图点阵之类）：不是错误信封，照样边收边转
  if ("stream" in head) return { status: res.status, headers: res.headers, body: head.stream };
  const text = head.whole.toString("utf8");
  let json: unknown = undefined;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = undefined;
  }
  if (await credentialRejected(p, token, res.status, errorCodeOf(json))) {
    await onCredentialRejected(p.row.workspaceId, p.row);
    throw reconnectError(p);
  }
  return { status: res.status, headers: res.headers, body: null, json, text };
}

/** 读请求正文（≤ 2MB） */
async function readBody(req: IncomingMessage): Promise<Buffer | null> {
  const declared = Number(req.headers["content-length"] ?? 0);
  if (declared > PROXY_MAX_BODY) fail(413, "请求正文超过 2MB");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    const b = Buffer.isBuffer(c) ? c : Buffer.from(c);
    size += b.length;
    if (size > PROXY_MAX_BODY) fail(413, "请求正文超过 2MB");
    chunks.push(b);
  }
  return size ? Buffer.concat(chunks) : null;
}

/**
 * HTTP 入口：/api/ptengine/:id/graphql 与 /api/ptengine/:id/rest/<path>。返回 true 表示已经写完响应。
 * 顺序：身份与档案权限 → 限流与在途名额（读正文之前，挡住大正文刷量）→ 读正文 → 白名单与站点编号校验 → 转发。
 */
export async function handleProxy(req: IncomingMessage, res: ServerResponse, ctx: Context, id: string, kind: "graphql" | "rest", restPath: string, search: string): Promise<boolean> {
  if (ctx.apiKeyId) fail(403, "Ptengine 代理需要登录使用，不接受 API Key");
  const method = (req.method || "GET").toUpperCase();
  const p = await loadProfile(ctx, id, "view");
  await limit(ctx, id);
  const release = await acquireSlot(ctx);
  res.on("close", () => void release());
  try {
    const fr: ForwardRequest = { kind, method, path: kind === "rest" ? `/${restPath.replace(/^\/+/, "")}${search}` : "/graphql", headers: req.headers as Record<string, string | string[] | undefined>, body: method === "GET" || method === "HEAD" ? null : await readBody(req) };
    classifyRequest(p, fr);
    const ac = new AbortController();
    res.on("close", () => {
      if (!res.writableFinished) ac.abort();
    });
    const out = await forward(p, fr, { signal: ac.signal });
    const headers: Record<string, string> = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
    for (const h of RETURN_HEADERS) {
      const v = out.headers.get(h);
      if (v) headers[h] = v;
    }
    const type = (headers["content-type"] ?? "").toLowerCase();
    const code = out.json !== undefined ? errorCodeOf(out.json) : "";
    if (code.startsWith("PTX_PROFILE_2FA_")) headers["X-Kumi-Ptengine-Notice"] = "profile_2fa";
    if (out.body) {
      const sse = type.includes("event-stream");
      // 既不是 JSON 也不是 SSE（文件、HTML……）：不让浏览器在 Kumi 的源下渲染它
      if (!sse && !type.includes("json")) {
        headers["Content-Security-Policy"] = "sandbox";
        headers["Content-Disposition"] = "attachment";
      }
      if (sse) headers["X-Accel-Buffering"] = "no";
      res.writeHead(out.status, headers);
      res.flushHeaders?.();
      const stream = Readable.fromWeb(out.body as never);
      stream.on("error", () => res.destroy());
      stream.on("end", () => void release());
      stream.pipe(res);
      return true;
    }
    res.writeHead(out.status, headers);
    res.end(out.text ?? "");
    await release();
    return true;
  } catch (e) {
    await release();
    throw e;
  }
}

/**
 * 服务端自己调（本体取数、Agent 的只读工具）：同一套白名单与校验；返回解析好的 JSON（超过 16MB 拒绝）。
 * system 上下文（定时任务）按系统身份放行，普通调用按调用者对档案的查看权限。
 */
export async function callProfileJson(ctx: Context, p: LoadedProfile, r: { kind: "graphql" | "rest"; method: string; path: string; body?: unknown }, o: { signal?: AbortSignal } = {}): Promise<{ status: number; json: unknown }> {
  const fr: ForwardRequest = {
    kind: r.kind,
    method: r.method.toUpperCase(),
    path: r.path,
    headers: { "content-type": "application/json", accept: "application/json" },
    body: Buffer.from(JSON.stringify(r.body ?? {})),
  };
  classifyRequest(p, fr);
  await limit(ctx, p.asset.id);
  const release = await acquireSlot(ctx);
  try {
    const out = await forward(p, fr, { ...o, jsonMax: INTERNAL_MAX });
    if (out.body) {
      await out.body.cancel().catch(() => {});
      if ((out.headers.get("content-type") ?? "").includes("json")) throw new ApiError(502, msg("Ptengine 返回的内容太大"), { code: "ptengine_too_large" });
      return { status: out.status, json: null };
    }
    return { status: out.status, json: out.json ?? null };
  } finally {
    await release();
  }
}

/**
 * 「服务端内部写 / 读」（计划 Task 6、域名调研 §5）：只收 INTERNAL_GRAPHQL_FIELDS 里的字段，一个操作；请求里所有站点编号都要是这个档案的 sid（双重校验：
 * 调用方本来就只用档案自己的 sid）。写（mutation）：一次一个字段，开关关着 409（ptengine_reg_unavailable / ptengine_block_config_off）、绝不发出；
 * 正文不合格 403 ptengine_denied；非系统身份要登录（不收 API Key）、编辑者以上并对档案有 edit。
 * 共用代理的限流、在途名额与凭证失效处理。返回解析好的 JSON。
 */
export async function callInternalGraphql(ctx: Context, p: LoadedProfile, r: { query: string; variables: Record<string, unknown> }, o: { signal?: AbortSignal; purpose?: "onsite" } = {}): Promise<{ status: number; json: unknown }> {
  const shape = analyzeGraphql(r.query);
  const op = shape.operations[0];
  if (op !== "query" && op !== "mutation") denied(op);
  const allowed = INTERNAL_GRAPHQL_FIELDS[op as "query" | "mutation"];
  const bad = shape.fields.find((f) => !allowed.has(f));
  if (bad || !shape.fields.length) denied(bad ?? "graphql");
  const vars = r.variables && typeof r.variables === "object" && !Array.isArray(r.variables) ? r.variables : {};
  if (op === "query") for (const f of shape.fields) if (INTERNAL_READ_CHECKS[f]?.(r.query, vars)) denied(f);
  if (op === "mutation") {
    // 一次只写一个字段：开关、正文、编辑者以上 + 档案 edit（API Key 不收）
    if (shape.fields.length !== 1) denied(shape.fields.join(","));
    const w = o.purpose === "onsite" ? ONSITE_WRITE_GATES[shape.fields[0]!] : INTERNAL_WRITE_GATES[shape.fields[0]!];
    if (!w) denied(shape.fields[0]!);
    w!.gate();
    if (w!.body?.(r.query, vars)) denied(shape.fields[0]!);
    // 删版本并整份重写（站内触达结束 A/B）：profileId 必须就是这个档案的 sid（Ptengine resolver 也核对请求头 sid；下面的通用站点编号核对之外再明确挡一次）
    if (shape.fields[0] === "deleteAndUpdateEngageVersions" && vars.profileId !== p.row.sid) rejectSid(p);
    if (!ctx.system) {
      if (ctx.apiKeyId) fail(403, "写 Ptengine 档案需要登录使用，不接受 API Key");
      if (w!.need === "view") await loadProfile(ctx, p.asset.id, "view");
      else {
        requireEdit(ctx);
        await loadProfile(ctx, p.asset.id, "edit");
      }
    }
  }
  const fromVars: string[] = [];
  for (const name of shape.sidVars) {
    const v = vars[name];
    if (typeof v !== "string" && typeof v !== "number") rejectSid(p);
    fromVars.push(String(v));
  }
  if (sidMismatch([...shape.literalSids, ...fromVars, ...sidValues(vars)], p.row.sid) !== undefined) rejectSid(p);
  await limit(ctx, p.asset.id);
  const release = await acquireSlot(ctx);
  try {
    const fr: ForwardRequest = { kind: "graphql", method: "POST", path: "/graphql", headers: { "content-type": "application/json", accept: "application/json" }, body: Buffer.from(JSON.stringify({ query: r.query, variables: vars })) };
    const out = await forward(p, fr, { signal: o.signal, jsonMax: INTERNAL_MAX });
    if (out.body) {
      await out.body.cancel().catch(() => {});
      throw new ApiError(502, msg("Ptengine 返回的内容太大"), { code: "ptengine_too_large" });
    }
    return { status: out.status, json: out.json ?? null };
  } finally {
    await release();
  }
}

/**
 * 5.0 体验记录的 REST（计划 Task 21，engage/v5.ts）：只认 engage/wire.ts V5_PATHS 里的几个路径。写（POST）要开关 PTENGINE_ABTEST_WRITE、
 * 正文只收 Kumi 会写的字段（v5BodyProblem）、非系统身份要登录（不收 API Key）+ 编辑者以上 + 档案 edit；读（GET 详情、建没建成）按档案 view。
 * 请求里所有站点编号都要是这个档案的 sid；共用限流、在途名额、凭证失效处理；头里带服务端的 sid / uid / ts / traceId。返回解析好的 JSON。
 */
export async function callInternalRest(ctx: Context, p: LoadedProfile, r: { method: "GET" | "POST"; path: string; query?: Record<string, string>; body?: unknown }, o: { signal?: AbortSignal } = {}): Promise<{ status: number; json: unknown }> {
  const write = r.method === "POST";
  const paths: string[] = [V5_PATHS.assemble, V5_PATHS.update, V5_PATHS.rates, V5_PATHS.creatives, V5_PATHS.preview];
  if (write) {
    if (!paths.includes(r.path) || r.query) denied(`POST ${r.path}`);
    abtestWriteGate();
    if (v5BodyProblem(r.path, r.body)) denied(r.path);
    if (!ctx.system) {
      if (ctx.apiKeyId) fail(403, "写 Ptengine 档案需要登录使用，不接受 API Key");
      requireEdit(ctx);
      await loadProfile(ctx, p.asset.id, "edit");
    }
  } else {
    const status = r.path === V5_PATHS.assembleStatus && !!r.query && Object.keys(r.query).length === 1 && V5_IDEM_RE.test(r.query.idempotencyKey ?? "");
    const detail = r.path.startsWith(V5_PATHS.detail) && ENGAGE_ID_RE.test(r.path.slice(V5_PATHS.detail.length)) && !r.query;
    if (!status && !detail) denied(`GET ${r.path}`);
  }
  if (sidMismatch(sidValues(r.body ?? {}), p.row.sid) !== undefined) rejectSid(p);
  await limit(ctx, p.asset.id);
  const release = await acquireSlot(ctx);
  try {
    const search = r.query ? `?${new URLSearchParams(r.query).toString()}` : "";
    const fr: ForwardRequest = { kind: "rest", method: r.method, path: r.path + search, headers: { "content-type": "application/json", accept: "application/json" }, body: write ? Buffer.from(JSON.stringify(r.body ?? {})) : null };
    const out = await forward(p, fr, { ...o, jsonMax: INTERNAL_MAX });
    if (out.body) {
      await out.body.cancel().catch(() => {});
      throw new ApiError(502, msg("Ptengine 返回的内容太大"), { code: "ptengine_too_large" });
    }
    return { status: out.status, json: out.json ?? null };
  } finally {
    await release();
  }
}
