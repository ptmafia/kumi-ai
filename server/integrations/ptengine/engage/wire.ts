/**
 * Ptengine 体验记录（engage）接口的固定写法与正文检查（计划 Task 21；只读源码依据见 docs 与 .superpowers/sdd/…/task-21-report.md）。
 * 这里只放「发出去的东西长什么样」：适配器（v5.ts / v4.ts）按这些写法组请求，服务端内部写（proxy.ts callInternalGraphql / callInternalRest）
 * 只认逐字一致的文档、只收这些字段——适配器之外的代码（HTTP 代理、Agent 工具）一律碰不到这些接口。叶子模块：不 import proxy。
 *
 * GraphQL（backend src/components/engagev4/engagev4.graphql:262-323、engage/engage.graphql、engagev4/list/engagev4-list.graphql:77-86、report/engagev4-report.graphql:185-193）：
 *   getEngageV4(id)                      详情（按 id 取，不比对 sid——返回的 sid 由适配器核对）
 *   queryEngageV4ListWithIds(profileId, engageIdList)  按档案查这几个 id 在不在（4.0 归属校验、幂等建草稿的「建没建成」）
 *   queryHarnessExperienceList(profileId)              5.0 列表（engage_version 不是 3.0 / 4.0 的，按档案）
 *   getMultiVersionDetailReport(where)   4.0 A/B 分析（每个版本的曝光 UU、目标达成、提升、胜率）
 *   getGoalsConfig(profileId)            档案的转化目标（goal 表；4.0 记录只能绑这些，A/B 测试的目标映射用，Task 22）
 *   createEngageV4(input)                4.0 建草稿（入参不压缩；goals / trafficMode / 判胜门槛 create 不收，接着 updateEngageV4 写）
 *   updateEngageV4(gzipBase64Input)      4.0 改（gzip + base64；带 versions 时整表替换）
 *   publishEngageV4(id) / pauseEngageV4(id) / stopOtherVersionTraffic(input)  两代共用（5.0 的记录也走这三个）
 *   deleteEngageV4(id)                   两代共用：软删除（按 header sid + id 找，engagev4.service.ts:1506-1560；运行中的会同步下线）——
 *                                        Kumi 只在「放弃发布」时删自己建的、还没对访客生效的草稿（Task 22）
 *   previewKey(data)                     4.0 预览 key（isNotInEditor: true 从库里取已保存的版本）
 * 站内触达（计划 Task 29；POPUP / STICKY_BAR，engage_version '4.0'；可选 A/B 见 Task 32）另用：
 *   施策报告（计划 Task 31，report/engagev4-report.graphql；老前端 apps/base/src/pages/experience/views/report/ExperienceOverview.vue 同一组）：
 *   getEngageV4MetricsReport(where) 整段合计（曝光 UU、点击 / 关闭 / 提交 UU、每个目标的达成 UU）、getEngageV4CurveData(where) 按天一个指标的曲线（userCount）、
 *   getEngageV4InsightReport(where) 按维度拆（funName terminalType：PC 2 / 手机 1 / 平板 4）；
 *   getEngageV4(id) 的 ONSITE_DETAIL_QUERY（多取人群、页面规则、触发、排期、两端的弹窗）、saveAndScheduleEngageV4(id)（指定了将来的开始时间时，engagev4.service.ts:2243-2295）；
 *   建 / 改 / 发布 / 暂停 / 删除用上面同一组文档，正文按 onsiteMutationProblem 另查（开关 PTENGINE_ONSITE_WRITE，proxy.ts 按调用方声明的用途分开）。
 * REST（5.0，backend src/components/engagev5/engagev5.controller.ts；前缀 /api/v1/experience/）：
 *   POST assemble_experience、GET assemble_experience/status、POST update_experience、POST update_experience_rates、POST update_experience_creatives、
 *   POST preview_inline_version、GET experience/:id
 */
import { safeGunzip } from "../../../engine/safe-zip.ts";
import { wireChangesProblem } from "../../../../shared/abtests/diff.ts";
import { ONSITE_ENVELOPE_MAX_BYTES } from "../../../../shared/onsite/creative.ts";

export const ENGAGE_DETAIL_QUERY =
  "query getEngageV4($id: ID!) { getEngageV4(id: $id) { id sid name status engageVersion engageType enableABTest trafficMode antiFlicker hasSync baseURL goals { id } versions { id name rate controlGroup terminals { id type status inline } } } }";
export const ENGAGE_LIST_IDS_QUERY = "query queryEngageV4ListWithIds($profileId: String!, $engageIdList: [String]!) { queryEngageV4ListWithIds(profileId: $profileId, engageIdList: $engageIdList) { engageConfig { id } } }";
export const HARNESS_LIST_QUERY = "query queryHarnessExperienceList($profileId: String!) { queryHarnessExperienceList(profileId: $profileId) { id sid name status engageVersion engageType } }";
export const V4_REPORT_QUERY =
  "query getMultiVersionDetailReport($where: EngageV4QueryInput) { getMultiVersionDetailReport(where: $where) { versionId versionRate name isControl view engageGoalCount engageGoalRate uplift bestRate isBestVersion } }";
/** 档案的转化目标（ptx goal 表，goal.resolver.ts getGoalsConfig：只过 AuthenticationGuard，不要新版分析权限）——4.0 记录能绑的只有这些（Task 22 目标映射） */
export const GOALS_CONFIG_QUERY = "query getGoalsConfig($profileId: String!) { getGoalsConfig(profileId: $profileId) { id sid name content status } }";
export const V4_CREATE_MUTATION = "mutation createEngageV4($input: CreateEngageV4Input!) { createEngageV4(input: $input) { id sid engageVersion status } }";
export const V4_UPDATE_MUTATION = "mutation updateEngageV4($gzipBase64Input: String!) { updateEngageV4(gzipBase64Input: $gzipBase64Input) }";
export const PUBLISH_MUTATION = "mutation publishEngageV4($id: ID!) { publishEngageV4(id: $id) { id status } }";
export const PAUSE_MUTATION = "mutation pauseEngageV4($id: ID!) { pauseEngageV4(id: $id) }";
/** 返回类型 EngageV4 只有 count（engagev4.resolver.ts:87-97：删完数一下档案里还剩几条），删没删成以列表回读为准 */
export const DELETE_MUTATION = "mutation deleteEngageV4($id: ID!) { deleteEngageV4(id: $id) { count } }";
export const STOP_OTHERS_MUTATION = "mutation stopOtherVersionTraffic($input: EngageV4StopOtherVersionTrafficInput!) { stopOtherVersionTraffic(input: $input) }";
export const PREVIEW_KEY_MUTATION = "mutation previewKey($data: PreviewEngagement!) { previewKey(data: $data) }";
/** 站内触达的详情：回读核对与「在 Ptengine 里被改过」比对要的字段（engagev4.graphql:40-102） */
export const ONSITE_DETAIL_QUERY =
  "query getEngageV4($id: ID!) { getEngageV4(id: $id) { id sid name status engageVersion engageType enableABTest trafficMode calculateConfidence calculateDays hasSync firstRunTime schedule conditions trigger usergroups { type value } goals { id } versions { id name rate controlGroup terminals { id type status popup stickybar } } } }";
/**
 * 删掉几个版本并整份重写（engagev4.graphql deleteAndUpdateEngageVersions；resolver :304-333：profileId 要等于请求头 sid，先 saveDeletedVersionConfigs 存下有数据的被删版本，
 * 再 updateEngageV4）——站内触达结束 A/B 只留胜出版本时用（老前端 ExperienceCreative.vue handleCloseAbtest 同一个接口）
 */
export const DELETE_UPDATE_MUTATION =
  "mutation deleteAndUpdateEngageVersions($profileId: String!, $engageId: ID!, $versionIds: [ID!]!, $gzipBase64Input: String!) { deleteAndUpdateEngageVersions(profileId: $profileId, engageId: $engageId, versionIds: $versionIds, gzipBase64Input: $gzipBase64Input) }";
/** 站内触达的施策报告（4.0，只读；Task 31）：合计、按天曲线、按设备 */
export const V4_DELIVERY_METRICS_QUERY = "query getEngageV4MetricsReport($where: EngageV4QueryInput!) { getEngageV4MetricsReport(where: $where) { engageView engageClick engageClose engageSubmit goal { goalId number } } }";
export const V4_DELIVERY_CURVE_QUERY = "query getEngageV4CurveData($where: EngageV4QueryInput!) { getEngageV4CurveData(where: $where) { id data { date userCount } } }";
export const V4_DELIVERY_INSIGHT_QUERY = "query getEngageV4InsightReport($where: EngageV4QueryInput) { getEngageV4InsightReport(where: $where) { name engageView engageClick engageClose engageSubmit goal { goalId number } } }";
/** 排期发布（engagev4.graphql saveAndScheduleEngageV4：回 Boolean；开始时间已过时 Ptengine 直接按 RUNNING 发布，engagev4.service.ts:2271-2274） */
export const SCHEDULE_MUTATION = "mutation saveAndScheduleEngageV4($id: ID!) { saveAndScheduleEngageV4(id: $id) }";

export const V5_PREFIX = "/api/v1/experience";
export const V5_PATHS = {
  assemble: `${V5_PREFIX}/assemble_experience`,
  assembleStatus: `${V5_PREFIX}/assemble_experience/status`,
  update: `${V5_PREFIX}/update_experience`,
  rates: `${V5_PREFIX}/update_experience_rates`,
  creatives: `${V5_PREFIX}/update_experience_creatives`,
  preview: `${V5_PREFIX}/preview_inline_version`,
  detail: `${V5_PREFIX}/experience/`,
} as const;

/** Ptengine 记录 id（uuid） */
// i18n-ignore：结构 · Ptengine 体验记录 / 版本的 uuid 写法（与语言无关）；没命中就不是 Ptengine 的记录，拒绝
export const ENGAGE_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** 5.0 幂等键（assemble-idempotency.service.ts:31） */
// i18n-ignore：结构 · 幂等键字符集（与 Ptengine 后端同一规则）
export const V5_IDEM_RE = /^[A-Za-z0-9_-]{8,128}$/;
// i18n-ignore：结构 · 4.0 预览编号（8 位十六进制，与 Ptengine 前端 uuid_8bit 同形）
const PREVIEW_ID_RE = /^[0-9a-f]{8}$/;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const onlyKeys = (o: Record<string, unknown>, allowed: string[]) => Object.keys(o).every((k) => allowed.includes(k));
const isId = (v: unknown) => typeof v === "string" && ENGAGE_ID_RE.test(v);
const isRate = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1;
const isUrl = (v: unknown) => typeof v === "string" && v.length <= 2048 && /^https:\/\/[^\s/?#]+(\/[^\s?#]*)?(\?[^\s#]*)?$/.test(v);
/** 投放范围：只有被测的这一页（完全匹配、不含查询参数：带 UTM 进来的访客也命中，与 Ptengine 5.0 前端 defaultRuleFromBaseUrl 同口径） */
const isPageWhen = (when: unknown, url: string) =>
  Array.isArray(when) && when.length === 1 && isObj(when[0]) && onlyKeys(when[0], ["type", "condition", "value"]) && when[0].type === "CombinedPage" && when[0].condition === "==" && when[0].value === url;
const goalsOk = (g: unknown, keys: string[]) => Array.isArray(g) && g.length <= 4 && g.every((x) => isObj(x) && onlyKeys(x, keys) && typeof x.id === "string" && x.id.length <= 64 && (x.mode === undefined || x.mode === "impression" || x.mode === "interaction") && (x.source === undefined || x.source === "ptx" || x.source === "pti"));

/** 投放范围用的地址：去掉查询串与片段（与 Ptengine 5.0 前端 defaultRuleFromBaseUrl 的「完全匹配、不含查询参数」同口径） */
export const pageRuleUrl = (u: string): string => u.replace(/[?#].*$/, "");
/** 5.0 assemble 的受众：全部访客（空分群、空条件；backend buildUsergroups → []），与 Ptengine 5.0 前端手动建 inline 同一写法 */
export const v5Audience = () => ({ node: "audience", segmentDefinition: { logic: "and", conditions: [] }, reach: 0, summary: "", userSegmentDescription: "", userSegmentId: "" });
/** 5.0 assemble 的投放页面：只这一页（完全匹配、不含查询参数） */
export const v5Page = (baseUrl: string) => {
  const url = pageRuleUrl(baseUrl);
  return { node: "page", scope: "specific", when: [{ type: "CombinedPage", condition: "==", value: url }], pages: [{ matchType: "exact", url }], reason: "", summary: url, matchedCount: 1, matchedSamples: [url] };
};

/** 站内触达走的是同一个 getEngageV4，多一份固定文档（proxy.ts 两份都认） */
export const ENGAGE_DETAIL_DOCS = [ENGAGE_DETAIL_QUERY, ONSITE_DETAIL_QUERY];

/** GraphQL 查询的文档核对（内部读） */
export const ENGAGE_READ_DOCS: Record<string, string> = {
  getEngageV4: ENGAGE_DETAIL_QUERY,
  queryEngageV4ListWithIds: ENGAGE_LIST_IDS_QUERY,
  queryHarnessExperienceList: HARNESS_LIST_QUERY,
  getMultiVersionDetailReport: V4_REPORT_QUERY,
  getGoalsConfig: GOALS_CONFIG_QUERY,
  getEngageV4MetricsReport: V4_DELIVERY_METRICS_QUERY,
  getEngageV4CurveData: V4_DELIVERY_CURVE_QUERY,
  getEngageV4InsightReport: V4_DELIVERY_INSIGHT_QUERY,
};

/** 4.0 一个版本：对照组没有终端（id 是 uuid 或老前端的 `${记录 id}_control_group`）；版本 B 两个终端（PC 2 / 手机 1）、开着、inline 是 Kumi 的改动清单 */
function v4VersionsProblem(versions: unknown, engageId: string): string | null {
  if (!Array.isArray(versions) || versions.length !== 2) return "versions";
  if (versions.filter((v) => isObj(v) && v.controlGroup === true).length !== 1) return "control";
  for (const v of versions) {
    if (!isObj(v) || !onlyKeys(v, ["id", "name", "rate", "controlGroup", "terminals"]) || !(isId(v.id) || (v.controlGroup === true && v.id === `${engageId}_control_group`)) || typeof v.name !== "string" || v.name.length > 120 || !isRate(v.rate) || typeof v.controlGroup !== "boolean" || !Array.isArray(v.terminals)) return "version";
    if (v.controlGroup) {
      if (v.terminals.length) return "control_terminals";
      continue;
    }
    if (v.terminals.length !== 2) return "terminals";
    const types = new Set<unknown>();
    for (const t of v.terminals) {
      if (!isObj(t) || !onlyKeys(t, ["id", "type", "status", "inline", "engageVersionID"]) || !isId(t.id) || (t.type !== 1 && t.type !== 2) || t.status !== 1 || t.engageVersionID !== v.id) return "terminal";
      if (wireChangesProblem(t.inline)) return "inline";
      types.add(t.type);
    }
    if (types.size !== 2) return "terminal_types";
  }
  const sum = (versions as { rate: number }[]).reduce((n, v) => n + v.rate, 0);
  return Math.abs(sum - 1) > 0.001 ? "rates" : null;
}

/** 4.0 updateEngageV4 的入参（解压后）：只收 Kumi 会改的几项 */
const V4_UPDATE_KEYS = ["id", "trafficMode", "versions", "goals", "antiFlicker", "calculateConfidence", "calculateDays"];
/** gzip + base64 解开（上限 2MB；坏的返回 null） */
export function decodeGzipBase64(s: unknown): unknown {
  if (typeof s !== "string" || s.length > 3 * 1024 * 1024) return null;
  try {
    return JSON.parse(safeGunzip(Buffer.from(s, "base64"), 2 * 1024 * 1024).toString("utf8"));
  } catch {
    return null;
  }
}

/** GraphQL 写的正文检查（proxy.ts INTERNAL_WRITE_GATES 用）：文档逐字、变量只有这些、字段只收 Kumi 会写的；有问题返回说明 */
export function engageMutationProblem(query: string, variables: Record<string, unknown>): string | null {
  const keys = Object.keys(variables);
  const one = (k: string) => keys.length === 1 && keys[0] === k;
  if (query === PUBLISH_MUTATION || query === PAUSE_MUTATION || query === DELETE_MUTATION) return one("id") && isId(variables.id) ? null : "id";
  if (query === STOP_OTHERS_MUTATION) {
    const i = variables.input;
    return one("input") && isObj(i) && onlyKeys(i, ["id", "versionId"]) && isId(i.id) && (isId(i.versionId) || i.versionId === `${i.id}_control_group`) ? null : "input";
  }
  if (query === PREVIEW_KEY_MUTATION) {
    const d = variables.data;
    if (!one("data") || !isObj(d) || !onlyKeys(d, ["engageConfig", "sid", "uid", "isNotInEditor"]) || d.isNotInEditor !== true || typeof d.sid !== "string" || typeof d.uid !== "string") return "data";
    const c = d.engageConfig;
    return isObj(c) && onlyKeys(c, ["engageId", "engageVersion", "engageVersionId", "previewId"]) && isId(c.engageId) && isId(c.engageVersionId) && (c.engageVersion === "4.0" || c.engageVersion === "5.0") && typeof c.previewId === "string" && PREVIEW_ID_RE.test(c.previewId) ? null : "config";
  }
  if (query === V4_CREATE_MUTATION) {
    const i = variables.input;
    if (!one("input") || !isObj(i)) return "input";
    if (!onlyKeys(i, ["id", "name", "engageType", "isABTest", "engageVersion", "schedule", "conditions", "baseURL", "usergroups", "trigger", "versions", "templateSource", "antiFlicker"])) return "field";
    if (!isId(i.id) || typeof i.name !== "string" || !i.name.trim() || i.name.length > 250 || i.engageType !== "INLINE" || i.isABTest !== true || i.engageVersion !== "4.0" || typeof i.antiFlicker !== "boolean") return "basic";
    if (!isUrl(i.baseURL)) return "url";
    // 全部访客（A/B 不定向人群）
    if (!Array.isArray(i.usergroups) || i.usergroups.length) return "audience";
    if (!Array.isArray(i.conditions) || i.conditions.length !== 1 || !isObj(i.conditions[0]) || !onlyKeys(i.conditions[0], ["when"]) || !isPageWhen(i.conditions[0].when, pageRuleUrl(String(i.baseURL)))) return "conditions";
    if (!Array.isArray(i.schedule) || i.schedule.length !== 1 || !isObj(i.schedule[0]) || !Array.isArray(i.schedule[0].versionData) || i.schedule[0].versionData.length) return "schedule";
    if (!isObj(i.trigger) || !isObj(i.templateSource) || Object.keys(i.templateSource).length) return "trigger";
    return v4VersionsProblem(i.versions, i.id as string);
  }
  if (query === V4_UPDATE_MUTATION) {
    if (!one("gzipBase64Input")) return "variables";
    const i = decodeGzipBase64(variables.gzipBase64Input);
    if (!isObj(i) || !onlyKeys(i, V4_UPDATE_KEYS) || !isId(i.id)) return "input";
    if (i.trafficMode !== undefined && i.trafficMode !== "CUSTOM" && i.trafficMode !== "AVERAGE") return "traffic";
    if (i.goals !== undefined && !goalsOk(i.goals, ["id", "mode"])) return "goals";
    if (i.antiFlicker !== undefined && typeof i.antiFlicker !== "boolean") return "anti_flicker";
    for (const k of ["calculateConfidence", "calculateDays"]) if (i[k] !== undefined && !(Number.isInteger(i[k]) && (i[k] as number) > 0 && (i[k] as number) <= 365)) return k;
    return i.versions === undefined ? null : v4VersionsProblem(i.versions, i.id as string);
  }
  return "document";
}

/** 5.0 REST 写的正文检查（proxy.ts callInternalRest 用）：按路径只收 Kumi 会写的字段 */
export function v5BodyProblem(path: string, body: unknown): string | null {
  if (!isObj(body)) return "body";
  if (path === V5_PATHS.assemble) {
    const b = body;
    if (!onlyKeys(b, ["brief", "audience", "page", "inlineVariants", "inlineBaseUrl", "hasControl", "rates", "goalBindings", "context", "idempotencyKey"])) return "field";
    if (!isObj(b.brief) || !onlyKeys(b.brief, ["summary", "scene", "rawGoal"]) || typeof b.brief.summary !== "string" || !b.brief.summary.trim() || b.brief.summary.length > 250 || b.brief.scene !== "other" || typeof b.brief.rawGoal !== "string") return "brief";
    // 受众与投放页面与 Kumi 的写法逐字一致：全部访客、只这一页
    if (JSON.stringify(b.audience) !== JSON.stringify(v5Audience())) return "audience";
    if (!isUrl(b.inlineBaseUrl)) return "url";
    if (JSON.stringify(b.page) !== JSON.stringify(v5Page(b.inlineBaseUrl as string))) return "page";
    if (b.hasControl !== true) return "control";
    if (!Array.isArray(b.inlineVariants) || b.inlineVariants.length !== 1) return "variants";
    const v = b.inlineVariants[0];
    if (!isObj(v) || !onlyKeys(v, ["changes", "summary", "device"]) || v.device !== "both" || typeof v.summary !== "string" || v.summary.length > 120 || wireChangesProblem(v.changes)) return "variant";
    if (!Array.isArray(b.rates) || b.rates.length !== 2 || !b.rates.every(isRate) || Math.abs((b.rates[0] as number) + (b.rates[1] as number) - 1) > 0.001) return "rates";
    if (b.goalBindings !== undefined && !goalsOk(b.goalBindings, ["id", "source", "mode"])) return "goals";
    if (b.context !== undefined && (!isObj(b.context) || !onlyKeys(b.context, ["hypothesis", "createdVia"]) || (b.context.hypothesis !== undefined && (typeof b.context.hypothesis !== "string" || b.context.hypothesis.length > 1000)))) return "context";
    return typeof b.idempotencyKey === "string" && V5_IDEM_RE.test(b.idempotencyKey) ? null : "idempotency";
  }
  if (path === V5_PATHS.update) {
    const p = body.patch;
    if (!onlyKeys(body, ["experienceId", "patch"]) || !isId(body.experienceId) || !isObj(p) || !Object.keys(p).length || !onlyKeys(p, ["antiFlicker", "goalBindings"])) return "patch";
    if (p.antiFlicker !== undefined && typeof p.antiFlicker !== "boolean") return "anti_flicker";
    return p.goalBindings === undefined || goalsOk(p.goalBindings, ["id", "source", "mode"]) ? null : "goals";
  }
  if (path === V5_PATHS.rates) {
    if (!onlyKeys(body, ["experienceId", "mode", "rates"]) || !isId(body.experienceId) || body.mode !== "CUSTOM") return "mode";
    const r = body.rates;
    if (!Array.isArray(r) || r.length !== 2 || !r.every((x) => isObj(x) && onlyKeys(x, ["versionId", "rate"]) && isId(x.versionId) && isRate(x.rate))) return "rates";
    return Math.abs((r[0] as { rate: number }).rate + (r[1] as { rate: number }).rate - 1) > 0.001 ? "sum" : null;
  }
  if (path === V5_PATHS.creatives) {
    // 只换版本 B 的改动（版本 id、名字、流量原样带上：省略 summary 会改名「变体 1」，省略 rates 会均分）
    if (!onlyKeys(body, ["experienceId", "inlineVariants", "rates"]) || !isId(body.experienceId)) return "target";
    const vs = body.inlineVariants;
    if (!Array.isArray(vs) || vs.length !== 1) return "variants";
    const v = vs[0];
    if (!isObj(v) || !onlyKeys(v, ["versionId", "changes", "summary", "device"]) || !isId(v.versionId) || v.device !== "both" || typeof v.summary !== "string" || v.summary.length > 120 || wireChangesProblem(v.changes)) return "variant";
    const r = body.rates;
    return Array.isArray(r) && r.length === 2 && r.every(isRate) && Math.abs((r[0] as number) + (r[1] as number) - 1) <= 0.001 ? null : "rates";
  }
  if (path === V5_PATHS.preview) {
    const v = body.variant;
    if (!onlyKeys(body, ["experienceId", "versionId", "variant"]) || !isId(body.experienceId) || !isId(body.versionId)) return "target";
    return isObj(v) && onlyKeys(v, ["changes", "summary", "device"]) && v.device === "both" && !wireChangesProblem(v.changes) ? null : "variant";
  }
  return "path";
}

// ── 站内触达（计划 Task 29）：POPUP / STICKY_BAR、isABTest: false 的投放记录 ─────────────────────────

/** 出现时机 / 收起 / 频次里 Kumi 会写的条目（shared/onsite/rules.ts startOf / stopOf；SDK validator.ts 认得的那几种） */
const START_TYPES = ["UserStay", "ScrollMatch", "UserStop", "UserBlur", "ShownByJs"];
const STOP_TYPES = ["SeenTimes", "CloseTimes", "ClickButton", "FormSubmitted"];
/** 条件人群的条目类型（shared/onsite/rules.ts v4Condition） */
const CONDITION_TYPES = ["visitType", "sourceType", "utmSource", "utmMedium", "utmCampaign", "entryPage", "terminalType", "country"];
const WHEN_CONDITIONS = ["==", "[()]", "[(", "![()]"];
const LAYOUT_KEYS = ["code", "popupHasError", "popupHasForm", "popupId", "popupName", "trigger", "widgetLayout", "widgets"];

const strOk = (v: unknown, max: number) => typeof v === "string" && v.length <= max;
function whenProblem(w: unknown): boolean {
  if (!isObj(w) || !onlyKeys(w, ["type", "condition", "value"]) || (w.type !== "URL" && w.type !== "CombinedPage") || !WHEN_CONDITIONS.includes(String(w.condition))) return true;
  return !(strOk(w.value, 2048) || (Array.isArray(w.value) && w.value.length >= 1 && w.value.length <= 20 && w.value.every((x) => strOk(x, 2048))));
}
function triggerItemsProblem(items: unknown, types: string[]): boolean {
  return !Array.isArray(items) || items.length > 4 || !items.every((x) => isObj(x) && onlyKeys(x, ["type", "value", "condition"]) && types.includes(String(x.type)) && typeof x.condition === "string" && (typeof x.value === "string" || typeof x.value === "number" || typeof x.value === "boolean"));
}
/** 一份弹窗信封（shared/onsite/creative.ts、server/onsite/envelope.ts 的 PopupLayout）：键锁步、没有脚本 / 事件属性、不超过大小上限 */
function layoutProblem(l: unknown): boolean {
  if (!isObj(l) || !onlyKeys(l, LAYOUT_KEYS) || !strOk(l.popupId, 80) || !strOk(l.popupName, 200) || !Array.isArray(l.widgets) || l.widgets.length !== 1) return true;
  const w = l.widgets[0];
  if (!isObj(w) || !isObj(w.widgetNodes) || !onlyKeys(w.widgetNodes, ["html", "css", "commonStyle"]) || w.widgetNodes.commonStyle !== "" || typeof w.widgetNodes.html !== "string" || typeof w.widgetNodes.css !== "string") return true;
  // i18n-ignore：结构 · 脚本标签与事件属性（与语言无关；命中的信封不往外写）
  if (/<script\b/i.test(w.widgetNodes.html) || /\son[a-z]+\s*=/i.test(w.widgetNodes.html)) return true;
  if (Array.isArray(l.code) && l.code.some((c) => isObj(c) && typeof c.code === "string" && c.code.trim() !== "")) return true;
  return Buffer.byteLength(JSON.stringify(l)) > ONSITE_ENVELOPE_MAX_BYTES;
}
/** 投放字段：页面规则、人群、触发、排期（Kumi 写法：shared/onsite/rules.ts engageTargeting） */
function onsiteTargetingProblem(i: Record<string, unknown>): string | null {
  if (!Array.isArray(i.conditions) || !i.conditions.length || i.conditions.length > 20 || !i.conditions.every((c) => isObj(c) && onlyKeys(c, ["when"]) && Array.isArray(c.when) && c.when.length >= 1 && c.when.length <= 2 && !c.when.some(whenProblem))) return "conditions";
  if (!Array.isArray(i.usergroups) || i.usergroups.length > 8) return "audience";
  for (const g of i.usergroups) {
    if (!isObj(g) || !onlyKeys(g, ["type", "value"])) return "audience";
    if (g.type === "USER_GROUP" && Array.isArray(g.value) && g.value.length === 1 && strOk(g.value[0], 64)) continue;
    if (g.type === "CONDITION" && isObj(g.value) && CONDITION_TYPES.includes(String(g.value.type)) && typeof g.value.uuid === "string" && g.value.uuid.startsWith("kumi-cond-")) continue;
    return "audience";
  }
  const t = i.trigger;
  if (!isObj(t) || !onlyKeys(t, ["start", "stop", "frequency"]) || triggerItemsProblem(t.start, START_TYPES) || triggerItemsProblem(t.stop, STOP_TYPES)) return "trigger";
  const f = t.frequency;
  if (!isObj(f) || !((f.type === "default" && onlyKeys(f, ["type"])) || (f.type === "session" && f.times === 1 && onlyKeys(f, ["type", "times"])))) return "frequency";
  const sch = i.schedule;
  if (!Array.isArray(sch) || sch.length !== 1 || !isObj(sch[0]) || !Array.isArray(sch[0].versionData) || sch[0].versionData.length !== 1 || !isObj(sch[0].versionData[0]) || sch[0].versionData[0].type !== "Dater") return "schedule";
  return null;
}
/** 一个放弹窗的版本：两个终端（PC 2 / 手机 1），各放一份弹窗信封（关着的一端也带上，开关在 status） */
function onsiteShownProblem(v: Record<string, unknown>): string | null {
  if (!isId(v.id) || !strOk(v.name, 120) || v.controlGroup !== false || !Array.isArray(v.terminals) || v.terminals.length !== 2) return "version";
  const types = new Set<unknown>();
  for (const t of v.terminals) {
    if (!isObj(t) || !onlyKeys(t, ["id", "type", "status", "popup", "engageVersionID"]) || !isId(t.id) || (t.type !== 1 && t.type !== 2) || (t.status !== 0 && t.status !== 1) || t.engageVersionID !== v.id) return "terminal";
    if (!Array.isArray(t.popup) || t.popup.length !== 1 || layoutProblem(t.popup[0])) return "popup";
    types.add(t.type);
  }
  return types.size === 2 ? null : "terminal_types";
}
/**
 * 版本：不做 A/B 恰好一个（不是对照组、流量 1）；做 A/B 恰好两个（Task 32）——显示 vs 不显示 = 一个放弹窗的 + 对照组（id `${记录 id}_control_group`、没有终端），
 * 两版创意 = 两个放弹窗的；流量都在 (0, 1) 之间、合计 1。ab = 这次是不是 A/B（建记录看 isABTest、改看 enableABTest），要与版本数一致。
 */
function onsiteVersionsProblem(versions: unknown, engageId: string, ab: boolean): string | null {
  if (!Array.isArray(versions) || versions.length !== (ab ? 2 : 1)) return "versions";
  for (const v of versions) if (!isObj(v) || !onlyKeys(v, ["id", "name", "rate", "controlGroup", "terminals"])) return "version";
  const vs = versions as Record<string, unknown>[];
  if (!ab) return vs[0]!.rate !== 1 ? "version" : onsiteShownProblem(vs[0]!);
  const controls = vs.filter((v) => v.controlGroup === true);
  if (controls.length > 1) return "control";
  for (const v of vs) {
    if (typeof v.rate !== "number" || !(v.rate > 0 && v.rate < 1)) return "rates";
    if (v.controlGroup === true) {
      if (v.id !== `${engageId}_control_group` || !strOk(v.name, 120) || !Array.isArray(v.terminals) || v.terminals.length) return "control_terminals";
      continue;
    }
    const p = onsiteShownProblem(v);
    if (p) return p;
  }
  if (new Set(vs.map((v) => v.id)).size !== 2) return "version_ids";
  return Math.abs(vs.reduce((n, v) => n + (v.rate as number), 0) - 1) > 0.001 ? "rates" : null;
}
/** 开着 A/B 时 update 的另几项：流量模式 CUSTOM、判胜门槛（整数，与 Kumi 判胜条件 schema 同一范围）；不开 A/B 时这几项不写 */
function onsiteAbFieldsProblem(i: Record<string, unknown>, ab: boolean): string | null {
  if (!ab) return i.trafficMode !== undefined || i.calculateConfidence !== undefined || i.calculateDays !== undefined ? "ab_fields" : null;
  if (i.trafficMode !== "CUSTOM") return "traffic";
  if (!(Number.isInteger(i.calculateConfidence) && (i.calculateConfidence as number) >= 50 && (i.calculateConfidence as number) <= 99)) return "calculateConfidence";
  if (!(Number.isInteger(i.calculateDays) && (i.calculateDays as number) >= 1 && (i.calculateDays as number) <= 365)) return "calculateDays";
  return null;
}
const ONSITE_TYPES = ["POPUP", "STICKY_BAR"];
const ONSITE_CREATE_KEYS = ["id", "name", "engageType", "isABTest", "engageVersion", "schedule", "conditions", "usergroups", "trigger", "versions", "templateSource", "antiFlicker"];
const ONSITE_UPDATE_KEYS = ["id", "name", "engageType", "schedule", "conditions", "usergroups", "trigger", "versions", "goals", "enableABTest", "trafficMode", "calculateConfidence", "calculateDays"];

/** 解开的 update 正文（updateEngageV4 与 deleteAndUpdateEngageVersions 同一份检查） */
function onsiteUpdateInputProblem(i: unknown): string | null {
  if (!isObj(i) || !onlyKeys(i, ONSITE_UPDATE_KEYS) || !isId(i.id)) return "input";
  if (!ONSITE_TYPES.includes(String(i.engageType)) || typeof i.name !== "string" || !i.name.trim() || i.name.length > 250) return "basic";
  if (i.goals !== undefined && !goalsOk(i.goals, ["id", "mode"])) return "goals";
  if (typeof i.enableABTest !== "boolean") return "ab";
  return onsiteAbFieldsProblem(i, i.enableABTest) ?? onsiteTargetingProblem(i) ?? onsiteVersionsProblem(i.versions, i.id as string, i.enableABTest);
}

/**
 * 站内触达写的正文检查（proxy.ts 用途 onsite 的内部写）：文档逐字、变量只有这些；建 / 改只收 Kumi 会写的字段——
 * 类型 POPUP / STICKY_BAR、4.0、不做 A/B 时一个版本 / 做 A/B 时两个（显示 vs 不显示：加对照组；两版创意：两个放弹窗的），每个放弹窗的版本两个终端各一份信封
 * （没有脚本、不超 128KB）、页面规则 / 人群 / 触发 / 排期是 Kumi 的写法；删版本只经 deleteAndUpdateEngageVersions（被删的是 uuid 或这条的对照组、不在新版本里）。有问题返回说明。
 */
export function onsiteMutationProblem(query: string, variables: Record<string, unknown>): string | null {
  const keys = Object.keys(variables);
  const one = (k: string) => keys.length === 1 && keys[0] === k;
  if (query === PUBLISH_MUTATION || query === PAUSE_MUTATION || query === DELETE_MUTATION || query === SCHEDULE_MUTATION) return one("id") && isId(variables.id) ? null : "id";
  if (query === V4_CREATE_MUTATION) {
    const i = variables.input;
    if (!one("input") || !isObj(i)) return "input";
    if (!onlyKeys(i, ONSITE_CREATE_KEYS)) return "field";
    if (!isId(i.id) || typeof i.name !== "string" || !i.name.trim() || i.name.length > 250 || !ONSITE_TYPES.includes(String(i.engageType)) || typeof i.isABTest !== "boolean" || i.engageVersion !== "4.0" || i.antiFlicker !== false) return "basic";
    if (!isObj(i.templateSource) || Object.keys(i.templateSource).length) return "template";
    return onsiteTargetingProblem(i) ?? onsiteVersionsProblem(i.versions, i.id as string, i.isABTest);
  }
  if (query === V4_UPDATE_MUTATION) {
    if (!one("gzipBase64Input")) return "variables";
    return onsiteUpdateInputProblem(decodeGzipBase64(variables.gzipBase64Input));
  }
  if (query === DELETE_UPDATE_MUTATION) {
    if (keys.length !== 4 || !["profileId", "engageId", "versionIds", "gzipBase64Input"].every((k) => keys.includes(k))) return "variables";
    if (typeof variables.profileId !== "string" || !isId(variables.engageId)) return "target";
    const i = decodeGzipBase64(variables.gzipBase64Input);
    const bad = onsiteUpdateInputProblem(i);
    if (bad) return bad;
    const body = i as Record<string, unknown>;
    if (body.id !== variables.engageId) return "target";
    const keep = new Set((body.versions as { id: string }[]).map((v) => v.id));
    const ids = variables.versionIds;
    if (!Array.isArray(ids) || !ids.length || ids.length > 2 || !ids.every((x) => (isId(x) || x === `${body.id}_control_group`) && !keep.has(x as string))) return "version_ids";
    return null;
  }
  return "document";
}
