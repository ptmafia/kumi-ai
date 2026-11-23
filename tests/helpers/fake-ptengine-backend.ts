/**
 * 假的 Ptengine 后端（Kumi 的 Ptengine 代理与档案导入测试用；接口形状按 backend 源码与 2026-11-22 测试环境实测）：
 *   POST /graphql：newPtengineLogin（密码收 md5，错了 404 { code: ACCOUNT_PASSWORD_NOT_MATCHED }）、googleSecondVerification（"123456" → success）、
 *                 profilesByPermission（要 Bearer 有效令牌）；其余查询原样回显（收到的头、正文），可脚本化成 200 + errors[0].extensions.code；
 *                 采集域名三个接口（域名调研 docs/superpowers/specs/2026-11-22-domains.md §5 的草案，Ptengine 还没上线）：
 *                 profileTrackingDomains(sid) / addProfileTrackingDomain(sid, domain)（按 SDK 口径已覆盖 → covered，否则追加）/
 *                 removeProfileTrackingDomain(sid, domain)（只删完全相同的一条）；sid 要在登录账号能看到的档案里，账号角色要 OWNER / ADMIN；
 *                 列表第一次用时从档案的 domain 初始化，之后与 profilesByPermission 的 domain 互不影响（是否同步待 Ptengine 答复，CP-2）；
 *                 trackingFail 可脚本化写接口回 errors；
 *                 区块配置（page-analysis，backend src/components/page-analysis/page-analysis.service.ts，按真实语义建模）：
 *                   - 键 = profileId × handleUrl(url)（去空白、协议、www.、?#、尾斜杠）× deviceType（engageVersion / historyHeatmap 恒为 ''）；
 *                   - getSlpoConfigs(where)：按键查，url 回请求里的写法、originalUrl 回规范化后的；where 带 blockScreenshot 时记一次截图回写（screenshotWrites）；
 *                   - createSlpoConfig(input)：同键已有就返回已有的那份（:584-643）；带 blocks 却没有 blockScreenshot 时像真实服务一样报错（:676）；
 *                   - updateSlpoConfig(input)：name 为空不改名；带 blocks 时按配置 id 先删后插（块 id 重新分配）；配置不存在返回 false（不抛错，:761-856）；
 *                   - deletePageAnalysisBE([{ id, blocks: [{ id }] }])：按块 id 删（不比对档案，:1188）；
 *                   与 Ptengine 一样只认 id、不比对档案。slpoDelayMs 让它们回答前停一下；slpoForeign 让 getSlpoConfigs 回一份别的档案的配置；
 *                   slpoSaveFalse 让 updateSlpoConfig 回 false；slpoFail 让接下来几次回 502；
 *                 热图深链 setHeatMapWithToken(input: { token, config })（backend heat-map/userlevel/heatmap-helper.service.ts:383-462，按真实语义建模）：要登录、不比对
 *                   账号能不能看这个 sid（真实服务也不比对，所以 Kumi 自己核对 sid）；没有 config.dataParameter 回 HEAT_MAP_CACHE_ERROR_PARAM；sid 不存在回 PTX_SERVICE_ERROR；
 *                   按令牌存一份配置（heatmapLinks，pageInfo.currentUrl 换成原始地址），回原始地址（heatmapOrigin 按 handleUrl 给，没有就原样回 currentUrl）；
 *                   heatmapFail 让下一次回 errors；
 *                 档案套餐 getProfileNpPackageInfo(profileId)（backend np-package.resolver.ts:67-71 → np-package.service.ts:270-322，按真实语义建模）：只要登录、
 *                   不比对账号能不能看这个档案（真实服务也只过 AuthenticationGuard）；packages 里没写的档案按全开（A/B、按人群投放、JS 触发都有，施策数不限 -1），
 *                   写了的按项覆盖（FakePackage），写成 null 的回 null（这个档案不在新套餐体系里）；只回文档里取了的字段（与 GraphQL 一样）；
 *                 旧套餐 getProfilePackage(profileId, skipMonthlyActiveUsers)（backend package.resolver.ts:47-53 → package.service.ts:653-733）：legacyPackages 里写了的
 *                   回 privilege { campaigns, useABTest } / usage { campaigns（不写 = 没删的体验记录数） }，没写的 privilege / usage 为 null（旧套餐表里也没有）；
 *                   ptxPrivilegeUsage.campaigns = 这个档案没删的体验记录数（countEngageByProfileId），campaignsUsed 写了就用它；packageFail 让下一次回 errors；
 *                 体验记录（A/B 测试，计划 Task 21；backend src/components/engagev4 与 engagev5 按真实语义建模，依据见 server/integrations/ptengine/engage/*.ts 文件头）：
 *                   GraphQL createEngageV4（入参不压缩、input.id 当主键、强制 trafficMode AVERAGE、不收 goals）/ updateEngageV4（gzip + base64，带 versions 整表替换）/
 *                   getEngageV4（按 id、不比对 sid，不存在 500 PTX_SERVICE_ERROR）/ queryEngageV4ListWithIds（按档案 + id）/ queryHarnessExperienceList（按档案、5.0）/
 *                   publishEngageV4（不存在或 schedule 不对 400 BAD_REQUEST；5.0 INLINE 空版本拒绝）/ pauseEngageV4（按 sid 查、恒回 true）/
 *                   deleteEngageV4（按 header sid + id 软删除 deletedAt——和状态 DELETED 是两回事——之后列表、详情都取不到，同一 id 再建撞主键；回 { count }）/ stopOtherVersionTraffic /
 *                   previewKey（JSON 字符串）/ getMultiVersionDetailReport（4.0 A/B 分析）；角色：建 OWNER / ADMIN / ANALYZER / PUBLISHER，发布 / 停止不含 ANALYZER（403 PTX_FORBIDDEN）；
 *                   engagePlanLimit 里的档案建 / 发布回 HTTP 200 + 平铺 PTX_PACKAGE_LIMIT_ERROR（common.exception.ts:336-349）；
 *                   REST /api/v1/experience/：assemble_experience（幂等键 → 固定 id、对照组恒为第一版、白名单外的改动丢掉）、assemble_experience/status、update_experience、
 *                   update_experience_rates、update_experience_creatives（整表重建、按 versionId 沿用 id）、preview_inline_version、experience/:id（请求头 sid 不是记录的 → 404 PTX_PROFILE_ACCESS_DENIED，origin/develop 语义）；
 *                   请求头 sid 要在账号能看到的档案里（ProfileMemberGuard）；data-query experience_abtest_report（raw：versionId、versionName、versionRate、viewUU、每个目标四列，
 *                   column_meta 带 goalId）；engageFail 可脚本化下一次（或几次）某个字段 / 路径回错；engageDelay 让某个字段 / 路径先卡一会儿；
 *                   engageFailAfter 让某个 GraphQL 字段照常做完但回 502（回包丢了）；getGoalsConfig 也认 engageDelay；
 *                   engageMangle 在写完之后改记录（模拟 Ptengine 吞掉改动、目标没写上）；
 *                 站内触达（计划 Task 29，POPUP / STICKY_BAR、isABTest: false）：同一组字段——终端多存 popup / stickybar 列表、记录顶层 trigger，updateEngageV4 给了才改
 *                   name / engageType / conditions / usergroups / schedule / trigger；saveAndScheduleEngageV4（publishCheck 不过回 false，开始时间没到 SCHEDULED、已过 RUNNING）；
 *                   publishEngageV4 排期的停止时间已过 400（publishCheck）；排期到期 / 在 Ptengine 里停掉由测试直接改 engages 里的 status（同 updateEngageV4StatusBySchedule）；
 *   POST /renewAuthToken：有效令牌 → 新令牌（计数、可加延迟）；无效 → 401 PTX_UNAUTHORIZED；
 *   POST /api/v1/data-query：traffic_insight（与假 MCP 同一份数据，tests/helpers/fake-ptengine-mcp.ts trafficInsight）；
 *                 page_block_metrics / page_insight（按 2026-11-22 测试环境实测的返回形状：results[0] = { title, source, columns（列标题）, rows,
 *                 sql_description, metadata: { column_meta [{ name, label }], timeRange, configuredBlocks, issues?, maskedFields }, row_count }）：
 *                 区块按这个档案这个地址这个设备的区块配置（slpo）出，块名取配置里的；数据来自 blockData（没有数据的块不出行、只在 configuredBlocks 里，
 *                 与 backend landing-page-blocks.handler.ts 一致；没有配置时 rows 空 + issues）；页面级来自 pageData；转化目标 conversions 出 goal_<id>_count / _rate；
 *                 参数照真实校验：pageUrls 恰好一个完整网址、deviceType 必填、timeRange custom 要 startTime + endTime（否则 INVALID_PARAMS）；
 *                 v5Off 里的档案回 403 PROFILE_NOT_AUTHORIZED（没开通新版分析，CP-5）；dataQueryError 可脚本化下一次（或几次）回错；
 *   GraphQL getGoalsConfig(profileId)：goal 表里的 ptx 目标（content 是 JSON 字符串，写了 event 的是事件目标）；
 *   POST /api/v1/data-query/catalog：goals（catalog-shaping.ts 的形状：ptx 目标带 trigger { type, raw: { condition, value, where } }，写了 event 的是事件目标）；
 *   GET  /stream/sse：text/event-stream，分几块、每块之间停一下（测透传不缓冲）；
 *   其余路径：回显 { method, path, headers, body }。
 * 令牌是三段式（中间段是 { iat, exp, aid } 的 base64url），valid 集合里的才认。
 */
import { createServer, type Server } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { trafficInsight, type FakePtengine } from "./fake-ptengine-mcp.ts";

export type FakeAccount = { email: string; password: string; aid: string; uid: string; area: "JP" | "EN"; onlyPti?: boolean; twoFactor?: boolean; profiles: string[]; role?: string };
export type FakeTrackingDomain = { domain: string; primaryDomain: string; protocolType: number };
export type FakeProfile = { sid: string; name: string; area: "JP" | "EN"; domain: string; primaryDomain: string; timeZone: string };
export type FakeSlpoBlock = { id: number; name: string; yStart: number; yEnd: number; elements: { selector: string; content: string; bottom: number }[] };
/** engageVersion：配置桶（'' = 页面本身；A/B 测试版本 B 的配置桶是版本编号，page-analysis.service.ts:388） */
export type FakeSlpoConfig = { id: number; profileId: string; url: string; deviceType: string; name: string; blocks: FakeSlpoBlock[]; engageVersion?: string };
/** Ptengine 的地址规范化（lp-optimize.service.ts handleUrl） */
export const handleUrl = (url: string) => (url || "").replace(/\s+/g, "").replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/[?#][\s\S]*/, "").replace(/\/$/, "");
/** popup / stickybar：站内触达（POPUP / STICKY_BAR）终端里的弹窗信封列表（计划 Task 29） */
export type FakeEngageTerminal = { id: string; type: number; status: number; inline: any[]; popup?: any[]; stickybar?: any[] };
export type FakeEngageVersion = { id: string; name: string; rate: number; controlGroup: boolean; terminals: FakeEngageTerminal[] };
export type FakeEngage = {
  id: string; sid: string; name: string; status: "DRAFT" | "RUNNING" | "PAUSE" | "SCHEDULED" | "DELETED"; engageVersion: "4.0" | "5.0"; engageType: string; enableABTest: boolean;
  trafficMode: string; antiFlicker: boolean; calculateConfidence?: number; calculateDays?: number; hasSync: boolean; baseURL: string; conditions: any; usergroups: any[]; schedule: any; goals: { id: string; mode: string; source?: string }[];
  versions: FakeEngageVersion[]; firstRunTime: number | null; context?: any;
  /** 记录顶层的触发（POPUP / STICKY_BAR 的 SDK 读这里） */
  trigger?: any;
  /** deleteEngageV4 的软删除时间（typeorm softDelete：之后按 id / 列表都查不到） */
  deletedAt?: number;
};
/** 档案套餐里假后端建模的几项（ptxPrivilege 与 ptxPrivilegeUsage；backend np-package.service.ts buildPtxPrivilegeType / buildPtxPrivilegeUsageType） */
export type FakePackage = {
  useCampaignAbTest?: boolean;
  useCampaignUserGroupAndSession?: boolean;
  useCampaignJSTrigger?: boolean;
  /** 施策数上限（-1 不限） */
  campaigns?: number;
  /** 已用施策数（不写 = 这个档案没删的体验记录数） */
  campaignsUsed?: number;
  monthlyCampaignViewUsers?: number;
  monthlyCampaignViewUsersUsed?: number;
};
export type BackendCall = { method: string; path: string; headers: Record<string, string | string[] | undefined>; body: any; raw: string; /** 收到请求的时刻（毫秒） */ at?: number; /** 回答之前调用方就断开了（取消了请求） */ aborted?: boolean };

export type FakeBackend = {
  url: string;
  accounts: FakeAccount[];
  profiles: FakeProfile[];
  valid: Map<string, { aid: string; iat: number; exp: number }>;
  calls: BackendCall[];
  renewCount: number;
  renewDelayMs: number;
  /** 下一次（或几次）GraphQL 普通查询回这个错误码（200 + errors） */
  gqlError: { code: string; times: number } | null;
  /** 采集域名列表（按 sid；第一次用时从档案的 domain 初始化） */
  tracking: Map<string, FakeTrackingDomain[]>;
  /** 下一次（或几次）采集域名的写接口回这个错误码（200 + errors） */
  trackingFail: { code: string; times: number } | null;
  /** 开了「不限域名」（crossAnyDomain）的档案 */
  crossAny: Set<string>;
  /** 没开通新版分析（ptengineV5）的档案：data-query 回 403 PROFILE_NOT_AUTHORIZED */
  v5Off: Set<string>;
  /** 下一次（或几次）data-query 回这个 HTTP 状态与错误码（按 profile_id 限定时只对那个档案） */
  dataQueryError: { status: number; code: string; times: number; sid?: string } | null;
  /** data-query 回答前停多久（测「做到一半实例死了」） */
  dataQueryDelayMs: number;
  /** 区块数据（page_block_metrics）：键 `${sid}|${handleUrl(url)}|${pc|phone}|${块名}`；cv 是各转化目标的转化率 */
  blockData: Map<string, { impressions: number; exits: number; staySec: number; cv?: Record<string, number> }>;
  /** 各设备的页面浏览数（曝光率 / 流失率的分母）：键 `${sid}|${handleUrl(url)}|${pc|phone}`，没有按 1000 */
  devicePv: Map<string, number>;
  /** 页面级数据（page_insight）：键 `${sid}|${handleUrl(url)}` */
  pageData: Map<string, { visits: number; pv: number; visitors: number; avgDuration: number; bounceRate: number; exitRate: number; cv?: Record<string, number> }>;
  /** 区块配置（page-analysis，按配置 id） */
  slpo: Map<number, FakeSlpoConfig>;
  /** 区块配置接口回答前停多久 */
  slpoDelayMs: number;
  /** getSlpoConfigs 回一份别的档案的配置 */
  slpoForeign: boolean;
  /** updateSlpoConfig 回 false */
  slpoSaveFalse: boolean;
  /** 接下来几次区块配置接口回 502 */
  slpoFail: number;
  /** getSlpoConfigs 带 blockScreenshot 的次数（真实服务会截图并回写库） */
  screenshotWrites: number;
  /** 直接放一份配置（测「别人配的区块」） */
  seedSlpo: (c: Omit<FakeSlpoConfig, "id" | "blocks"> & { blocks: Omit<FakeSlpoBlock, "id">[] }) => FakeSlpoConfig;
  /** 数据（traffic_insight） */
  data: Pick<FakePtengine, "rows" | "today">;
  /** 档案的转化目标（List-Catalog kind=goals）：event 写了 = 由这个事件触发的目标（trigger.type event），source 不写 = ptx */
  goals: { goal_id: string; name: string; event?: string; source?: "ptx" | "pti"; where?: unknown[]; /** goal.content.type 的原样写法（4.0 老数据有大写的 EVENT）；不写 = event */ contentType?: string }[];
  /** setHeatMapWithToken 存下的热图配置（键 = 令牌） */
  heatmapLinks: Map<string, any>;
  /** setHeatMapWithToken 回的「原始地址」（键 = handleUrl(currentUrl)；真实服务按访问记录查出最常见的原始写法） */
  heatmapOrigin: Map<string, string>;
  /** 下一次 setHeatMapWithToken 回这个错误码（200 + errors） */
  heatmapFail: string | null;
  /** 档案套餐（按 sid）：没写的按全开；写了的按项覆盖；null = 查不到套餐记录 */
  packages: Map<string, FakePackage | null>;
  /** 旧套餐（按 sid，getProfilePackage）：没写的 privilege 为 null */
  legacyPackages: Map<string, { campaigns: number; useABTest: boolean; campaignsUsed?: number }>;
  /** 下一次 getProfileNpPackageInfo 回这个错误码（200 + errors） */
  packageFail: string | null;
  /** 档案的分群（按 sid；getUserGroupListByProfileId 按请求头 sid 取，backend usergroup.graphql:45-57、:68；source "default" 是自带的「全部访客」） */
  userGroups: Map<string, { id: string; name: string; source?: string; description?: string; status?: number }[]>;
  /** 体验记录（按 id） */
  engages: Map<string, FakeEngage>;
  /** 5.0 幂等键 → 记录 id（键 = sid:key） */
  assembleKeys: Map<string, string>;
  /** 这些档案建 / 发布体验记录时回 HTTP 200 + PTX_PACKAGE_LIMIT_ERROR */
  engagePlanLimit: Set<string>;
  /** 下一次（或几次）某个体验记录接口（GraphQL 字段名或 REST 路径最后一段）回这个 HTTP 状态与错误码（平铺形状） */
  engageFail: { op: string; status: number; code: string; times: number } | null;
  /** 下一次（或几次）某个体验记录接口先卡这么久再回答（模拟 Ptengine 慢 / 节点在这一步被杀） */
  engageDelay: { op: string; ms: number; times: number } | null;
  /** 这个 GraphQL 字段照常处理完、但回包换成 502（模拟「Ptengine 其实做了，Kumi 没收到回答」）；用一次就清掉 */
  engageFailAfter: string | null;
  /** 体验记录写完之后改它一下（模拟 Ptengine 把改动吞了、目标没写上……）；op = GraphQL 字段名或 REST 路径最后一段 */
  engageMangle: ((op: string, e: FakeEngage) => void) | null;
  /**
   * A/B 报告数据（按版本 id）：曝光 UU 与目标达成 UU。days（YYYY-MM-DD → 那一天的数）给了时报告按请求的日期范围相加（日成绩按天取）；
   * 胜率：对照组 1 − abProb、版本 B abProb（缺省 0.8）；任一版本曝光不到 100 时不算（null，与 Ptengine 一样）
   */
  abData: Map<string, { views: number; conversions: number; days?: Record<string, { views: number; conversions: number }> }>;
  abProb: number;
  /** 按版本 id 指定胜率（有的版本用它，没有的照 abProb 算）：同一个假后端里同时要「版本 B 胜出」与「原版胜出」的两个测试时用 */
  abProbBy: Map<string, number>;
  /** deleteAndUpdateEngageVersions 存下的被删版本（saveDeletedVersionConfigs；站内触达结束 A/B 只留胜出的版本，Task 32） */
  deletedVersions: (FakeEngageVersion & { engageId: string })[];
  /** A/B 区块数据（按版本 id × 设备 × 块名，page_block_metrics 带 experienceId 时用） */
  abBlockData: Map<string, { impressions: number; exits: number; staySec: number }>;
  /**
   * 站内触达的施策数据（按记录 id → 日期 YYYY-MM-DD → 设备）：曝光 / 点击 / 关闭 / 提交 UU 与各目标的达成 UU（Task 31）。
   * 4.0 getEngageV4MetricsReport / CurveData / InsightReport 与 5.0 data-query experience_report 都按它答（同一份数，两种形状）
   */
  onsiteData: Map<string, Record<string, Partial<Record<"pc" | "mobile" | "tablet", { views: number; clicks: number; closes: number; submits?: number; goals?: Record<string, number> }>>>>;
  /** 签一个令牌（测试用：直接造过期 / 快过半的） */
  sign: (aid: string, iatSec: number, expSec: number) => string;
  close: () => Promise<void>;
};

export const md5 = (s: string) => createHash("md5").update(s).digest("hex");

export async function startFakeBackend(o: { today?: string } = {}): Promise<FakeBackend> {
  const state: Omit<FakeBackend, "url" | "close" | "sign" | "seedSlpo"> = {
    accounts: [
      { email: "ops@kumi.example", password: "pw-ops-1", aid: "aid-ops", uid: "uid-ops", area: "JP", profiles: ["site0001", "site0002", "site0003"] },
      { email: "twofa@kumi.example", password: "pw-2fa-1", aid: "aid-2fa", uid: "uid-2fa", area: "EN", twoFactor: true, profiles: ["site0001"] },
      { email: "old@kumi.example", password: "pw-old-1", aid: "", uid: "uid-old", area: "JP", onlyPti: true, profiles: [] },
      { email: "other@kumi.example", password: "pw-other-1", aid: "aid-other", uid: "uid-other", area: "JP", profiles: ["site0009"] },
    ],
    profiles: [
      { sid: "site0001", name: "英国站", area: "EN", domain: "uk.kumi.example,shop.kumi.example", primaryDomain: "kumi.example", timeZone: "Europe/London" },
      { sid: "site0002", name: "日本站", area: "JP", domain: "jp.kumi.example", primaryDomain: "kumi.example", timeZone: "Asia/Tokyo" },
      { sid: "site0003", name: "测试站", area: "JP", domain: "", primaryDomain: "", timeZone: "Asia/Tokyo" },
      { sid: "site0009", name: "别人的站", area: "JP", domain: "other.example", primaryDomain: "other.example", timeZone: "Asia/Tokyo" },
    ],
    valid: new Map(),
    calls: [],
    renewCount: 0,
    renewDelayMs: 0,
    gqlError: null,
    tracking: new Map(),
    trackingFail: null,
    crossAny: new Set(),
    v5Off: new Set(),
    dataQueryError: null,
    dataQueryDelayMs: 0,
    blockData: new Map(),
    devicePv: new Map(),
    pageData: new Map(),
    slpo: new Map(),
    slpoDelayMs: 0,
    slpoForeign: false,
    slpoSaveFalse: false,
    slpoFail: 0,
    screenshotWrites: 0,
    data: { rows: [], today: o.today ?? "2026-11-10" },
    heatmapLinks: new Map(),
    heatmapOrigin: new Map(),
    heatmapFail: null,
    packages: new Map(),
    legacyPackages: new Map(),
    packageFail: null,
    userGroups: new Map(),
    engages: new Map(),
    assembleKeys: new Map(),
    engagePlanLimit: new Set(),
    engageFail: null,
    engageDelay: null,
    engageFailAfter: null,
    engageMangle: null,
    abData: new Map(),
    abProb: 0.8,
    abProbBy: new Map(),
    deletedVersions: [],
    abBlockData: new Map(),
    onsiteData: new Map(),
    goals: [
      { goal_id: "goal-lead-1", name: "表单提交" },
      { goal_id: "goal-buy-1", name: "checkout_completed" },
    ],
  };
  let slpoSeq = 1001;
  let blockSeq = 50_001;
  const seedSlpo: FakeBackend["seedSlpo"] = (c) => {
    const row: FakeSlpoConfig = { ...c, url: handleUrl(c.url), id: slpoSeq++, blocks: c.blocks.map((b) => ({ ...b, id: blockSeq++ })) };
    state.slpo.set(row.id, row);
    return row;
  };
  /** page_block_metrics / page_insight（形状按测试环境实测；校验照 backend scenario 的 zod 与 validateCalendarTimeRange） */
  const isUrl = (u: unknown) => {
    try {
      return /^https?:$/.test(new URL(String(u)).protocol);
    } catch {
      return false;
    }
  };
  const landingPageQuery = (sid: string, scenario: string, params: any): { error: string } | Record<string, unknown> => {
    const urls = params?.pageUrls;
    if (!Array.isArray(urls) || urls.length < 1 || (scenario === "page_block_metrics" && urls.length > 1) || !urls.every(isUrl)) return { error: "params.pageUrls: Invalid url" };
    const tr = params?.timeRange;
    if (tr && tr.key === "custom" && (!tr.startTime || !tr.endTime)) return { error: 'params.timeRange: key="custom" requires BOTH startTime and endTime' };
    if (tr && tr.key === "custom" && String(tr.endTime) < String(tr.startTime)) return { error: "params.timeRange: endTime is before startTime" };
    const goals: string[] = Array.isArray(params?.conversions) ? params.conversions.map(String) : [];
    // 认不出的转化目标：与 backend 一样照常回答，在 metadata.warnings 里列出编号
    const unknownGoals = goals.filter((g) => !state.goals.some((x) => x.goal_id === g));
    const goalWarnings = unknownGoals.length ? { warnings: [`未识别的转化 id(需用 List-Catalog(kind=goals) 里的 goal/CV id):${unknownGoals.join(", ")}`] } : {};
    const goalMeta = goals.flatMap((g) => [{ name: `goal_${g}_count`, label: `${g} Count` }, { name: `goal_${g}_rate`, label: `${g} Rate` }]);
    const timeRange = tr?.key === "custom" ? { start: `${tr.startTime} 00:00:00`, endExclusive: `${tr.endTime} 24:00:00` } : { start: "", endExclusive: "" };
    const pack = (title: string, meta: { name: string; label: string }[], rows: unknown[][], extra: Record<string, unknown>) => ({
      title,
      source: "composite",
      columns: meta.map((m) => m.label),
      rows,
      sql_description: "",
      metadata: { column_meta: meta, timeRange, ...extra, maskedFields: [] },
      row_count: rows.length,
    });
    if (scenario === "page_insight") {
      const meta = [
        ["group", "Landing Page"], ["visits", "Visits"], ["pv", "Page Views"], ["uniqueVisitors", "Unique Visitors"], ["entrances", "Entrances"], ["newVisitorRate", "New Visitor Rate"],
        ["clicks", "Clicks"], ["clickRate", "Click Rate"], ["bounceRate", "Bounce Rate"], ["fvRate", "First-View Rate"], ["fvExitRate", "FV Exit Rate"], ["exitRate", "Exit Rate"],
        ["avgPageDuration", "Avg Page Duration"], ["pageViewsPerVisit", "Page Views / Visit"],
      ].map(([name, label]) => ({ name: name!, label: label! }));
      const rows = urls.flatMap((u: string) => {
        const d = state.pageData.get(`${sid}|${handleUrl(u)}`);
        if (!d) return [];
        return [[u, d.visits, d.pv, d.visitors, d.visits, 0.5, 0, 0, d.bounceRate, 0, 0, d.exitRate, d.avgDuration, 1, ...goals.flatMap((g) => [Math.round((d.cv?.[g] ?? 0) * d.visitors), d.cv?.[g] ?? 0])]];
      });
      return pack(`Landing pages (${urls.length} URLs)`, [...meta, ...goalMeta], rows, { ...goalWarnings });
    }
    const devices: string[] = Array.isArray(params?.deviceType) ? params.deviceType.map((d: unknown) => (/^(pc|desktop)$/i.test(String(d)) ? "pc" : /^(phone|mobile)$/i.test(String(d)) ? "phone" : String(d).toLowerCase())) : [];
    if (!devices.length) return { error: "params.deviceType: Required" };
    const url = String(urls[0]);
    const meta = [
      ["pageUrl", "Landing Page"], ["deviceType", "Device"], ["blockName", "Block"], ["screenshotUrl", "Screenshot"], ["impressionNumber", "Impressions"], ["impressionRate", "Impression Rate"],
      ["exitNumber", "Exits"], ["exitRate", "Exit Rate"], ["avgStayTime", "Avg Stay Time"],
    ].map(([name, label]) => ({ name: name!, label: label! }));
    const configured: { versionId: string; pageUrl: string; deviceType: string; blockName: string }[] = [];
    const issues: { pageUrl: string; deviceType: string; message: string }[] = [];
    const rows: unknown[][] = [];
    const cfgOf = (dev: string, bucket: string) => [...state.slpo.values()].find((c) => c.profileId === sid && c.url === handleUrl(url) && c.deviceType === (dev === "pc" ? "PC" : "MOBILE") && (c.engageVersion ?? "") === bucket);
    // 按 A/B 测试的版本拆（experienceId + versionIds，landing-page-blocks.handler.ts）：对照组读页面本身的桶 ''，INLINE 的版本 B 读以版本编号为键的桶；行前置 versionId / versionName / isControlGroup
    const exp = params?.experienceId ? state.engages.get(String(params.experienceId)) : null;
    if (params?.experienceId) {
      if (!exp || exp.sid !== sid) return { error: `Experience not found in this profile: ${params.experienceId}` };
      const wanted: string[] = Array.isArray(params.versionIds) ? params.versionIds.map(String) : exp.versions.map((v) => v.id);
      const vmeta = [{ name: "versionId", label: "versionId" }, { name: "versionName", label: "Version" }, { name: "isControlGroup", label: "Control" }, ...meta];
      for (const v of exp.versions.filter((x) => wanted.includes(x.id))) {
        const bucket = v.controlGroup ? "" : v.id;
        for (const dev of devices) {
          const blocks = [...(cfgOf(dev, bucket)?.blocks ?? [])].sort((a, b) => a.yStart - b.yStart);
          for (const b of blocks) configured.push({ versionId: v.id, pageUrl: url, deviceType: dev, blockName: b.name });
          for (const b of blocks) {
            const d = state.abBlockData.get(`${v.id}|${dev}|${b.name}`);
            if (!d) continue;
            const r4 = (x: number) => Math.round(x * 10_000) / 10_000;
            rows.push([v.id, v.name, v.controlGroup, url, dev, b.name, `https://img.example/${b.id}.jpg`, d.impressions, r4(d.impressions / 1000), d.exits, r4(d.impressions ? d.exits / d.impressions : 0), d.staySec]);
          }
        }
      }
      return pack("Landing page blocks by version (1 URLs)", vmeta, rows, { configuredBlocks: configured });
    }
    for (const dev of devices) {
      const cfg = cfgOf(dev, "");
      const blocks = [...(cfg?.blocks ?? [])].sort((a, b) => a.yStart - b.yStart);
      for (const b of blocks) configured.push({ versionId: "", pageUrl: url, deviceType: dev, blockName: b.name });
      const pv = state.devicePv.get(`${sid}|${handleUrl(url)}|${dev}`) ?? 1000;
      for (const b of blocks) {
        const d = state.blockData.get(`${sid}|${handleUrl(url)}|${dev}|${b.name}`);
        if (!d) continue;
        const r4 = (x: number) => Math.round(x * 10_000) / 10_000;
        rows.push([url, dev, b.name, `https://img.example/${b.id}.jpg`, d.impressions, r4(d.impressions / pv), d.exits, r4(d.exits / pv), d.staySec, ...goals.flatMap((g) => [Math.round((d.cv?.[g] ?? 0) * d.impressions), d.cv?.[g] ?? 0])]);
      }
    }
    if (!configured.length) for (const dev of devices) issues.push({ pageUrl: url, deviceType: dev, message: `页面「${url}」在设备 ${dev} 、配置桶 engage_version='' 下**没有任何区块配置**` });
    return pack("Landing page blocks (1 URLs)", [...meta, ...goalMeta], rows, { configuredBlocks: configured, ...(issues.length ? { issues } : {}), ...goalWarnings });
  };
  const sign = (aid: string, iat: number, exp: number) => {
    const t = `h.${Buffer.from(JSON.stringify({ aid, iat, exp, n: randomUUID() })).toString("base64url")}.s`;
    state.valid.set(t, { aid, iat, exp });
    return t;
  };
  const tokenOf = (h: unknown) => {
    const m = /^Bearer (.+)$/.exec(String(h ?? ""));
    if (!m) return null;
    const v = state.valid.get(m[1]);
    return v && v.exp * 1000 > Date.now() ? { token: m[1], ...v } : null;
  };
  const json = (res: any, status: number, body: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(status, { "content-type": "application/json; charset=utf-8", ...headers });
    res.end(JSON.stringify(body));
  };
  const err = (res: any, status: number, code: string, message = code) => json(res, status, { code, message, status: "error", httpStatus: status });

  /** 一个版本在一段日期里的 A/B 数（给了 days 按日期相加；没给按总数） */
  const abIn = (id: string, range: { start: string; end: string }): { views: number; conversions: number } => {
    const d = state.abData.get(id);
    if (!d) return { views: 0, conversions: 0 };
    if (!d.days) return { views: d.views, conversions: d.conversions };
    let views = 0;
    let conversions = 0;
    for (const [day, x] of Object.entries(d.days)) if ((!range.start || day >= range.start) && (!range.end || day <= range.end)) (views += x.views), (conversions += x.conversions);
    return { views, conversions };
  };

  // ── 体验记录（engagev4 / engagev5 语义）────────────────────────
  const INLINE_SAFE = new Set([53, 54, 55, 56]);
  const uuid5 = (name: string) => {
    const b = createHash("sha1").update(name).digest().subarray(0, 16);
    b[6] = (b[6]! & 0x0f) | 0x50;
    b[8] = (b[8]! & 0x3f) | 0x80;
    const h = b.toString("hex");
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  };
  const roleOf = (aid: string) => state.accounts.find((a) => a.aid === aid)?.role ?? "OWNER";
  const memberOf = (aid: string, sid: string) => !!state.accounts.find((a) => a.aid === aid)?.profiles.includes(sid);
  /** 脚本化的失败：命中就回平铺错误（返回 true） */
  const engageFailed = (res: any, op: string): boolean => {
    const f = state.engageFail;
    if (!f || f.op !== op) return false;
    if (--f.times <= 0) state.engageFail = null;
    err(res, f.status, f.code);
    return true;
  };
  /** 脚本化的慢：命中就先等 */
  const engageDelayed = async (op: string): Promise<void> => {
    const d = state.engageDelay;
    if (!d || d.op !== op) return;
    if (--d.times <= 0) state.engageDelay = null;
    await new Promise((r) => setTimeout(r, d.ms));
  };
  const mangle = (op: string, id: unknown) => {
    const e = state.engages.get(String(id ?? ""));
    if (e && state.engageMangle) state.engageMangle(op, e);
  };
  const sanitize = (changes: unknown) => (Array.isArray(changes) ? changes.filter((c: any) => INLINE_SAFE.has(Number(c?.type))) : []);
  const engageOut = (e: FakeEngage) => ({ ...e, goals: e.goals.map((g) => ({ id: g.id })), versions: e.versions.map((v) => ({ ...v, terminals: v.terminals.map((t) => ({ ...t })) })) });
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString("utf8");
    let body: any = null;
    try {
      body = raw ? JSON.parse(raw) : null;
    } catch {
      body = raw;
    }
    const url = new URL(req.url ?? "/", "http://x");
    const call: BackendCall = { method: req.method ?? "GET", path: url.pathname + url.search, headers: req.headers, body, raw, at: Date.now() };
    state.calls.push(call);
    res.on("close", () => {
      if (!res.writableFinished) call.aborted = true;
    });
    const auth = tokenOf(req.headers.authorization);

    if (url.pathname === "/graphql" && req.method === "POST") {
      const q = String(body?.query ?? "");
      if (/newPtengineLogin/.test(q)) {
        const w = body?.variables?.where ?? {};
        if (!body?.variables?.data || typeof body.variables.data.remeberMe !== "boolean") return json(res, 400, { errors: [{ message: "Field remeberMe of required type Boolean! was not provided." }] });
        if (!w.email || !w.password) return err(res, 404, "EMAIL_PASSWORD_MISSING");
        const a = state.accounts.find((x) => x.email === w.email);
        if (!a) return err(res, 404, "ACCOUNT_NOT_FOUND", `Not found this account from ptengine, email: ${w.email}`);
        if (md5(a.password) !== w.password) return err(res, 404, "ACCOUNT_PASSWORD_NOT_MATCHED");
        const now = Math.floor(Date.now() / 1000);
        return json(res, 200, { data: { newPtengineLogin: { id: a.aid || null, ptiUid: a.uid, email: a.email, token: sign(a.aid, now, now + 7 * 86400), onlyPti: !!a.onlyPti, needSecondVerification: !!a.twoFactor, area: a.area } } });
      }
      if (/googleSecondVerification/.test(q)) return json(res, 200, { data: { googleSecondVerification: auth && body?.variables?.code === "123456" ? "success" : "failed" } });
      if (!auth) return err(res, 403, "PTX_FORBIDDEN", "This resource forbidden your access");
      if (/profilesByPermission/.test(q)) {
        const a = state.accounts.find((x) => x.aid === auth.aid);
        const list = state.profiles.filter((p) => a?.profiles.includes(p.sid)).map((p) => ({ ...p, userRole: "OWNER" }));
        return json(res, 200, { data: { profilesByPermission: list } });
      }
      // 采集域名三个接口（§5 草案）：写的先认（removeProfileTrackingDomain 里也含 ProfileTrackingDomain）
      const tm = /\b(addProfileTrackingDomain|removeProfileTrackingDomain|profileTrackingDomains)\s*\(/.exec(q);
      if (tm) {
        const field = tm[1];
        const v = body?.variables ?? {};
        const sid = String(v.sid ?? "");
        const a = state.accounts.find((x) => x.aid === auth.aid);
        const gqlErr = (code: string) => json(res, 200, { data: null, errors: [{ message: code, extensions: { code } }] });
        if (!a?.profiles.includes(sid)) return gqlErr("PROFILE_NOT_AUTHORIZED");
        if (!state.tracking.has(sid)) {
          const p = state.profiles.find((x) => x.sid === sid);
          state.tracking.set(sid, String(p?.domain ?? "").split(",").map((d) => d.trim()).filter(Boolean).map((d) => ({ domain: d, primaryDomain: d, protocolType: 2 })));
        }
        const list = state.tracking.get(sid)!;
        if (field === "profileTrackingDomains") return json(res, 200, { data: { profileTrackingDomains: { sid, crossAnyDomain: state.crossAny.has(sid), domains: list } } });
        if (a.role && a.role !== "OWNER" && a.role !== "ADMIN") return gqlErr("PTX_FORBIDDEN");
        if (state.trackingFail) {
          const code = state.trackingFail.code;
          if (--state.trackingFail.times <= 0) state.trackingFail = null;
          return gqlErr(code);
        }
        const domain = String(v.domain ?? "").trim().toLowerCase();
        if (field === "removeProfileTrackingDomain") {
          state.tracking.set(sid, list.filter((d) => d.domain !== domain));
          return json(res, 200, { data: { removeProfileTrackingDomain: { sid, crossAnyDomain: state.crossAny.has(sid), domains: state.tracking.get(sid) } } });
        }
        // 与 SDK 同口径：主机的任一上级域名在列表里就算覆盖
        const labels = domain.split(".");
        const parents = labels.map((_, i) => labels.slice(i).join("."));
        if (list.some((d) => parents.includes(d.domain))) return json(res, 200, { data: { addProfileTrackingDomain: { covered: true, added: null, domains: list } } });
        list.push({ domain, primaryDomain: domain, protocolType: 2 });
        return json(res, 200, { data: { addProfileTrackingDomain: { covered: false, added: domain, domains: list } } });
      }
      // 档案套餐（只取 ptxPrivilege.useCampaignAbTest）
      if (/\bgetProfileNpPackageInfo\s*\(/.test(q)) {
        if (state.packageFail) {
          const code = state.packageFail;
          state.packageFail = null;
          return json(res, 200, { data: null, errors: [{ message: code, extensions: { code } }] });
        }
        const sid = String(body?.variables?.profileId ?? "");
        const pkg = state.packages.has(sid) ? state.packages.get(sid)! : {};
        if (pkg === null) return json(res, 200, { data: { getProfileNpPackageInfo: null } });
        const used = pkg.campaignsUsed ?? [...state.engages.values()].filter((e) => e.sid === sid && !e.deletedAt).length;
        const full = {
          ptxPrivilege: {
            campaigns: pkg.campaigns ?? -1,
            useCampaignAbTest: pkg.useCampaignAbTest ?? true,
            useCampaignUserGroupAndSession: pkg.useCampaignUserGroupAndSession ?? true,
            useCampaignJSTrigger: pkg.useCampaignJSTrigger ?? true,
            monthlyCampaignViewUsers: pkg.monthlyCampaignViewUsers ?? -1,
          },
          ptxPrivilegeUsage: { campaigns: used, monthlyCampaignViewUsers: pkg.monthlyCampaignViewUsersUsed ?? 0 },
        };
        // 只回文档里取了的字段（GraphQL 选择集）
        const out: Record<string, unknown> = { sid };
        for (const g of ["ptxPrivilege", "ptxPrivilegeUsage"] as const) {
          const m = new RegExp(`${g}\\s*\\{([^}]*)\\}`).exec(q);
          if (m) out[g] = Object.fromEntries(Object.entries(full[g]).filter(([k]) => new RegExp(`\\b${k}\\b`).test(m[1])));
        }
        return json(res, 200, { data: { getProfileNpPackageInfo: out } });
      }
      // 档案的分群（不带参数，按请求头 sid；只回状态有效的）
      if (/\bgetUserGroupListByProfileId\b/.test(q)) {
        const sid = String(req.headers.sid ?? "");
        // 形状按测试环境只读核对（2026-11-23）：status 是数字 1、content 是对象、description 没写时是空串；一个档案可能有多个 source "default"
        const list = (state.userGroups.get(sid) ?? []).filter((g) => (g.status ?? 1) === 1);
        return json(res, 200, { data: { getUserGroupListByProfileId: list.map((g) => ({ id: g.id, name: g.name, source: g.source ?? "custom", content: { logic: "and" }, description: g.description ?? "", status: g.status ?? 1 })) } });
      }
      // 旧套餐（新套餐体系里没有的档案）
      if (/\bgetProfilePackage\s*\(/.test(q)) {
        const sid = String(body?.variables?.profileId ?? "");
        const old = state.legacyPackages.get(sid);
        const used = old?.campaignsUsed ?? [...state.engages.values()].filter((e) => e.sid === sid && !e.deletedAt).length;
        return json(res, 200, { data: { getProfilePackage: { sid, privilege: old ? { campaigns: old.campaigns, useABTest: old.useABTest } : null, usage: old ? { campaigns: used } : null } } });
      }
      // 热图深链：按令牌存配置、回原始地址
      if (/\bsetHeatMapWithToken\s*\(/.test(q)) {
        const gqlErr = (code: string) => json(res, 200, { data: null, errors: [{ message: code, extensions: { code } }] });
        if (state.heatmapFail) {
          const code = state.heatmapFail;
          state.heatmapFail = null;
          return gqlErr(code);
        }
        const input = body?.variables?.input ?? {};
        const d = input?.config?.dataParameter;
        if (!d) return gqlErr("HEAT_MAP_CACHE_ERROR_PARAM");
        if (!state.profiles.some((p) => p.sid === String(d.sid))) return gqlErr("PTX_SERVICE_ERROR");
        const current = String(input.config.pageInfo?.currentUrl ?? "");
        const origin = state.heatmapOrigin.get(handleUrl(current)) ?? current;
        state.heatmapLinks.set(String(input.token), { ...input.config, pageInfo: { ...input.config.pageInfo, currentUrl: origin } });
        return json(res, 200, { data: { setHeatMapWithToken: origin } });
      }
      // 区块配置（page-analysis）
      const lm = /\b(createSlpoConfig|updateSlpoConfig|deletePageAnalysisBE|getSlpoConfigs)\s*\(/.exec(q);
      if (lm) {
        if (state.slpoDelayMs) await new Promise((r) => setTimeout(r, state.slpoDelayMs));
        if (state.slpoFail > 0) {
          state.slpoFail--;
          return json(res, 502, { message: "bad gateway" });
        }
        const v = body?.variables ?? {};
        const keyOf = (c: { profileId: string; url: string; deviceType: string; engageVersion?: string }) => `${c.profileId}|${handleUrl(c.url)}|${c.deviceType}|${c.engageVersion ?? ""}`;
        const find = (w: any) => [...state.slpo.values()].find((c) => keyOf(c) === keyOf({ profileId: String(w.profileId), url: String(w.url), deviceType: String(w.deviceType), engageVersion: String(w.engageVersion ?? "") }));
        if (lm[1] === "getSlpoConfigs") {
          const where = Array.isArray(v.where) ? v.where : [];
          const out: any[] = [];
          for (const w of where) {
            if (w?.blockScreenshot) state.screenshotWrites++;
            const c = find(w);
            if (c) out.push({ id: c.id, name: c.name, profileId: c.profileId, url: w.url, originalUrl: c.url, deviceType: c.deviceType, engageVersion: c.engageVersion ?? "", historyHeatmap: "", blocks: c.blocks.map((b) => ({ id: b.id, name: b.name, yStart: b.yStart, yEnd: b.yEnd, elements: b.elements })) });
          }
          if (state.slpoForeign) out.push({ id: 999_999, name: "x", profileId: "site0009", url: where[0]?.url ?? "", originalUrl: "", deviceType: where[0]?.deviceType ?? "PC", engageVersion: "", historyHeatmap: "", blocks: [] });
          return json(res, 200, { data: { getSlpoConfigs: out } });
        }
        if (lm[1] === "createSlpoConfig") {
          const input = v.input ?? {};
          if (input.blocks?.length && !input.blockScreenshot) return json(res, 200, { data: null, errors: [{ message: "Cannot read properties of undefined (reading 'url')", extensions: { code: "INTERNAL_SERVER_ERROR" } }] });
          const hit = find(input);
          const c = hit ?? { id: slpoSeq++, profileId: String(input.profileId), url: handleUrl(String(input.url)), deviceType: String(input.deviceType), name: String(input.name ?? ""), blocks: [], engageVersion: String(input.engageVersion ?? "") };
          state.slpo.set(c.id, c);
          return json(res, 200, { data: { createSlpoConfig: { id: c.id, profileId: c.profileId, url: c.url, deviceType: c.deviceType } } });
        }
        if (lm[1] === "deletePageAnalysisBE") {
          const ids = new Set((Array.isArray(v.input) ? v.input : []).flatMap((c: any) => (c.blocks ?? []).map((b: any) => b.id)));
          for (const c of state.slpo.values()) c.blocks = c.blocks.filter((b) => !ids.has(b.id));
          return json(res, 200, { data: { deletePageAnalysisBE: true } });
        }
        const input = v.input ?? {};
        if (state.slpoSaveFalse) return json(res, 200, { data: { updateSlpoConfig: false } });
        const c = state.slpo.get(Number(input.id));
        if (input.name && c) c.name = String(input.name);
        if (input.blocks) {
          if (!c) return json(res, 200, { data: { updateSlpoConfig: false } });
          c.blocks = input.blocks.map((b: any) => ({ id: blockSeq++, name: String(b.name), yStart: b.yStart, yEnd: b.yEnd, elements: b.elements ?? [] }));
        }
        return json(res, 200, { data: { updateSlpoConfig: true } });
      }
      // 档案的转化目标（goal.resolver.ts getGoalsConfig：只过登录；goal 表 = ptx 目标，content 是 JSON 字符串）
      if (/\bgetGoalsConfig\s*\(/.test(q)) {
        await engageDelayed("getGoalsConfig");
        const sid = String(body?.variables?.profileId ?? "");
        const content = (g: (typeof state.goals)[number]) => JSON.stringify(g.event ? { type: g.contentType ?? "event", condition: "==", value: [g.event], ...(g.where ? { where: g.where } : {}) } : { type: "url", condition: "[()]", value: ["/thanks"] });
        return json(res, 200, { data: { getGoalsConfig: state.goals.filter((g) => (g.source ?? "ptx") === "ptx").map((g) => ({ id: g.goal_id, sid, name: g.name, content: content(g), status: 1 })) } });
      }
      // 站内触达的施策报告（4.0，backend engagev4-report.service.ts 语义：日期 yyyy/MM/dd、曲线 userCount、按 dev_type 拆 name 1 / 2 / 4）
      const rm = /\b(getEngageV4MetricsReport|getEngageV4CurveData|getEngageV4InsightReport)\s*\(/.exec(q);
      if (rm) {
        const field = rm[1]!;
        await engageDelayed(field);
        if (engageFailed(res, field)) return;
        const sid = String(req.headers.sid ?? "");
        if (!memberOf(auth.aid, sid)) return err(res, 403, "PTX_FORBIDDEN", "This resource forbidden your access");
        const w = body?.variables?.where ?? {};
        const e = state.engages.get(String(w.engageID ?? ""));
        if (!e || e.sid !== String(w.profileId ?? "")) return err(res, 404, "PTX_RESOURCE_NOT_FOUND", "engage not found");
        const range = { start: String(w.startTime ?? "").replace(/\//g, "-"), end: String(w.endTime ?? "").replace(/\//g, "-") };
        const goals = e.goals.map((g) => g.id);
        const metrics = (devs: ("pc" | "mobile" | "tablet")[], day?: string) => {
          const m = { engageView: 0, engageClick: 0, engageClose: 0, engageSubmit: 0, goal: goals.map((goalId) => ({ goalId, number: 0 })) };
          for (const [d, byDev] of Object.entries(state.onsiteData.get(e.id) ?? {})) {
            if (day ? d !== day : d < range.start || d > range.end) continue;
            for (const dev of devs) {
              const x = byDev[dev];
              if (!x) continue;
              m.engageView += x.views;
              m.engageClick += x.clicks;
              m.engageClose += x.closes;
              m.engageSubmit += x.submits ?? 0;
              for (const g of m.goal) g.number += x.goals?.[g.goalId] ?? 0;
            }
          }
          return m;
        };
        const all = ["pc", "mobile", "tablet"] as ("pc" | "mobile" | "tablet")[];
        if (field === "getEngageV4MetricsReport") return json(res, 200, { data: { getEngageV4MetricsReport: [metrics(all)] } });
        if (field === "getEngageV4InsightReport") {
          const rows = ([["2", "pc"], ["1", "mobile"], ["4", "tablet"]] as const).map(([name, dev]) => ({ name, ...metrics([dev]) })).filter((r) => r.engageView > 0 || r.name !== "4");
          return json(res, 200, { data: { getEngageV4InsightReport: rows } });
        }
        const fun = String(w.funName ?? "");
        const days = Object.keys(state.onsiteData.get(e.id) ?? {}).filter((d) => d >= range.start && d <= range.end).sort();
        const data = days.map((d) => {
          const m = metrics(all, d);
          const userCount = fun === "engageView" ? m.engageView : fun === "engageClick" ? m.engageClick : fun === "engageClose" ? m.engageClose : fun === "engageSubmit" ? m.engageSubmit : fun === "engageGoal" ? (m.goal.find((g) => g.goalId === String(w.goalID ?? ""))?.number ?? 0) : 0;
          return { date: d.replace(/-/g, "/"), count: userCount, userCount, rate: 0, value: null };
        });
        return json(res, 200, { data: { getEngageV4CurveData: [{ name: "Kumi", id: e.id, data }] } });
      }
      // 体验记录（GraphQL）
      const em = /\b(createEngageV4|updateEngageV4|deleteAndUpdateEngageVersions|getEngageV4|queryEngageV4ListWithIds|queryHarnessExperienceList|publishEngageV4|saveAndScheduleEngageV4|pauseEngageV4|deleteEngageV4|stopOtherVersionTraffic|previewKey|getMultiVersionDetailReport)\s*\(/.exec(q);
      if (em) {
        const field = em[1]!;
        const v = body?.variables ?? {};
        const sid = String(req.headers.sid ?? "");
        const ok = (data: unknown) => {
          if (state.engageFailAfter === field) {
            state.engageFailAfter = null;
            return err(res, 502, "PTX_SERVICE_ERROR", "upstream timeout");
          }
          return json(res, 200, { data: { [field]: data } });
        };
        await engageDelayed(field);
        if (engageFailed(res, field)) return;
        // RolesGuard：要 uid + sid 头、账号在这个档案里有角色
        if (!memberOf(auth.aid, sid)) return err(res, 403, "PTX_FORBIDDEN", "This resource forbidden your access");
        const role = roleOf(auth.aid);
        if (["publishEngageV4", "saveAndScheduleEngageV4", "pauseEngageV4", "stopOtherVersionTraffic"].includes(field) && !["OWNER", "ADMIN", "PUBLISHER"].includes(role)) return err(res, 403, "PTX_FORBIDDEN", "This resource forbidden your access");
        if (["createEngageV4", "updateEngageV4", "deleteAndUpdateEngageVersions"].includes(field) && !["OWNER", "ADMIN", "ANALYZER", "PUBLISHER"].includes(role)) return err(res, 403, "PTX_FORBIDDEN", "This resource forbidden your access");
        if ((field === "createEngageV4" || field === "publishEngageV4") && state.engagePlanLimit.has(sid)) return err(res, 200, "PTX_PACKAGE_LIMIT_ERROR", "Package exceeds the limit");
        if (field === "createEngageV4") {
          const i = v.input ?? {};
          const id = String(i.id || randomUUID());
          if (state.engages.has(id)) return err(res, 500, "PTX_SERVICE_ERROR", `Duplicate entry '${id}' for key 'PRIMARY'`);
          const e: FakeEngage = {
            id, sid, name: String(i.name), status: "DRAFT", engageVersion: i.engageVersion === "5.0" ? "5.0" : "4.0", engageType: String(i.engageType ?? "DEFAULT"), enableABTest: !!i.isABTest,
            trafficMode: "AVERAGE", antiFlicker: i.antiFlicker === true, hasSync: false, baseURL: String(i.baseURL ?? ""), conditions: i.conditions ?? null, usergroups: i.usergroups ?? [], schedule: i.schedule ?? null, goals: [],
            versions: (i.versions ?? []).map((x: any) => ({ id: String(x.id), name: String(x.name ?? ""), rate: Number(x.rate ?? 0), controlGroup: !!x.controlGroup, terminals: (x.terminals ?? []).map((t: any) => ({ id: String(t.id), type: Number(t.type), status: t.status ?? 1, inline: t.inline ?? [], ...(t.popup !== undefined ? { popup: t.popup } : {}), ...(t.stickybar !== undefined ? { stickybar: t.stickybar } : {}) })) })),
            firstRunTime: null,
            ...(i.trigger !== undefined ? { trigger: i.trigger } : {}),
          };
          state.engages.set(id, e);
          mangle(field, id);
          return ok({ id, sid, engageVersion: e.engageVersion, status: e.status });
        }
        if (field === "updateEngageV4" || field === "deleteAndUpdateEngageVersions") {
          let i: any;
          try {
            i = JSON.parse(gunzipSync(Buffer.from(String(v.gzipBase64Input ?? ""), "base64")).toString());
          } catch {
            return err(res, 500, "PTX_SERVICE_ERROR", "incorrect header check");
          }
          // deleteAndUpdateEngageVersions（engagev4.resolver.ts:304-333）：profileId 要等于请求头 sid；记录都在这个档案下；先存下被删版本的配置（有数据的，报告里还看得到），再整份改
          if (field === "deleteAndUpdateEngageVersions") {
            if (String(v.profileId) !== sid) return err(res, 403, "PTX_PROFILE_ACCESS_DENIED", "profile access denied");
            const target = state.engages.get(String(v.engageId));
            if (!target || target.sid !== sid || String(i.id) !== target.id) return err(res, 403, "PTX_PROFILE_ACCESS_DENIED", "engage not in profile");
            for (const vid of (v.versionIds ?? []).map(String)) {
              const old = target.versions.find((x) => x.id === vid);
              if (old && target.status !== "DRAFT") state.deletedVersions.push({ engageId: target.id, ...old });
            }
          }
          const e = state.engages.get(String(i.id));
          if (!e) return ok(false);
          if (typeof i.enableABTest === "boolean") e.enableABTest = i.enableABTest;
          if (Array.isArray(i.versions) && i.versions.filter((x: any) => x.controlGroup).length > 1) return err(res, 400, "PTX_ENGAGE_MULTIPLE_CONTROL_GROUP");
          if (i.trafficMode) e.trafficMode = i.trafficMode;
          if (typeof i.antiFlicker === "boolean") e.antiFlicker = i.antiFlicker;
          // 老后端：给了才改（engagev4.service.ts if (data.calculateConfidence) …）
          if (i.calculateConfidence) e.calculateConfidence = Number(i.calculateConfidence);
          if (i.calculateDays) e.calculateDays = Number(i.calculateDays);
          if (Array.isArray(i.goals)) e.goals = i.goals.map((g: any) => ({ id: String(g.id), mode: String(g.mode ?? "impression") }));
          // 站内触达整份重写（engagev4.service.ts updateEngageV4：给了才改）
          if (typeof i.name === "string") e.name = i.name;
          if (typeof i.engageType === "string") e.engageType = i.engageType;
          if (i.conditions !== undefined) e.conditions = i.conditions;
          if (i.usergroups !== undefined) e.usergroups = i.usergroups;
          if (i.schedule !== undefined) e.schedule = i.schedule;
          if (i.trigger !== undefined) e.trigger = i.trigger;
          if (Array.isArray(i.versions)) e.versions = i.versions.map((x: any) => ({ id: String(x.id), name: String(x.name ?? ""), rate: Number(x.rate ?? 0), controlGroup: !!x.controlGroup, terminals: (x.terminals ?? []).map((t: any) => ({ id: String(t.id), type: Number(t.type), status: t.status ?? 1, inline: t.inline ?? [], ...(t.popup !== undefined ? { popup: t.popup } : {}), ...(t.stickybar !== undefined ? { stickybar: t.stickybar } : {}) })) }));
          if (e.status === "RUNNING") e.hasSync = false;
          mangle(field, e.id);
          return ok(true);
        }
        if (field === "getEngageV4") {
          const e = state.engages.get(String(v.id));
          // 软删除的取不到（typeorm 默认不查 deletedAt 不为空的行）
          if (!e || e.deletedAt) return err(res, 500, "PTX_SERVICE_ERROR", "Cannot read properties of null (reading 'id')");
          return ok(engageOut(e));
        }
        if (field === "queryEngageV4ListWithIds") {
          const ids = new Set((v.engageIdList ?? []).map(String));
          return ok([...state.engages.values()].filter((e) => e.sid === String(v.profileId) && ids.has(e.id) && !e.deletedAt).map((e) => ({ engageConfig: { id: e.id } })));
        }
        if (field === "queryHarnessExperienceList") {
          if (String(v.profileId) !== sid) return err(res, 404, "PTX_PROFILE_ACCESS_DENIED");
          return ok([...state.engages.values()].filter((e) => e.sid === sid && e.engageVersion !== "4.0" && !e.deletedAt).map((e) => ({ id: e.id, sid: e.sid, name: e.name, status: e.status, engageVersion: e.engageVersion, engageType: e.engageType })));
        }
        if (field === "publishEngageV4") {
          const e = state.engages.get(String(v.id));
          if (!e) return err(res, 400, "BAD_REQUEST", "publish engage v4 error");
          if (!Array.isArray(e.schedule) || !e.schedule[0]?.versionData) return err(res, 500, "PTX_SERVICE_ERROR", "Cannot read properties of null (reading '0')");
          // publishCheck：排期的停止时间已经过了 → 400（:1364-1376）
          const dater = (e.schedule[0].versionData as any[]).find((d) => d?.type === "Dater");
          const dv = Array.isArray(dater?.value) ? dater.value.map(Number) : [];
          if (dv.length === 2 && Math.max(...dv) < Math.floor(Date.now() / 1000)) return err(res, 400, "BAD_REQUEST", "publish engage v4 error");
          const empty = e.engageVersion === "5.0" && e.engageType === "INLINE" ? e.versions.filter((x) => !x.controlGroup && !x.terminals.some((t) => t.status === 1 && t.inline.length)) : [];
          if (empty.length) return err(res, 400, "BAD_REQUEST", `Inline variants without changes: ${empty.map((x) => x.name).join(", ")}`);
          e.status = "RUNNING";
          e.hasSync = true;
          e.firstRunTime ??= Date.now();
          return ok({ id: e.id, status: e.status });
        }
        if (field === "saveAndScheduleEngageV4") {
          // engagev4.service.ts saveAndScheduleEngageV4（:2243-2295）：publishCheck 不过回 false；开始时间还没到 → SCHEDULED，已过 → RUNNING
          const e = state.engages.get(String(v.id));
          if (!e || !Array.isArray(e.schedule) || !e.schedule[0]?.versionData) return ok(false);
          const dater = (e.schedule[0].versionData as any[]).find((d) => d.type === "Dater");
          const vals = Array.isArray(dater?.value) ? dater.value.map(Number) : [];
          if (vals.length === 2 && Math.max(...vals) < Math.floor(Date.now() / 1000)) return ok(false);
          const later = e.schedule[0].versionMeta?.start !== "1" && vals.length >= 1 && vals[0] * 1000 > Date.now();
          e.status = later ? "SCHEDULED" : "RUNNING";
          e.hasSync = true;
          if (!later) e.firstRunTime ??= Date.now();
          return ok(true);
        }
        if (field === "pauseEngageV4") {
          const e = state.engages.get(String(v.id));
          if (e && e.sid === sid && (e.status === "RUNNING" || e.status === "SCHEDULED")) e.status = e.firstRunTime ? "PAUSE" : "DRAFT";
          return ok(true);
        }
        if (field === "deleteEngageV4") {
          // engagev4.service.ts deleteEngageV4：按 header sid + id 找，找到就软删除（运行中的同步下线）；回 { count: 档案里还剩几条 }
          if (!["OWNER", "ADMIN", "ANALYZER", "PUBLISHER"].includes(role)) return err(res, 403, "PTX_FORBIDDEN", "This resource forbidden your access");
          const e = state.engages.get(String(v.id));
          if (e && e.sid === sid && !e.deletedAt) e.deletedAt = Date.now();
          return ok({ count: [...state.engages.values()].filter((x) => x.sid === sid && !x.deletedAt).length });
        }
        if (field === "stopOtherVersionTraffic") {
          const e = state.engages.get(String(v.input?.id));
          const keep = e?.versions.find((x) => x.id === String(v.input?.versionId));
          if (!e || !keep) return ok(false);
          for (const x of e.versions) x.rate = x === keep ? 1 : 0;
          e.trafficMode = "CUSTOM";
          return ok(true);
        }
        if (field === "previewKey") {
          const c = v.data?.engageConfig ?? {};
          const e = state.engages.get(String(c.engageId));
          const ver = e?.versions.find((x) => x.id === String(c.engageVersionId));
          if (!e || !ver) return ok("engage not found");
          return ok(JSON.stringify({ previewKey: `v4-${randomUUID()}`, inlineFlag: ver.terminals.some((t) => t.inline.length > 0), redirectFlag: false }));
        }
        // getMultiVersionDetailReport（4.0 A/B 分析；日期 YYYY/MM/DD）
        const w = v.where ?? {};
        const e = state.engages.get(String(w.engageID));
        if (!e || e.sid !== String(w.profileId)) return ok([]);
        if (w.goalID && !e.goals.some((g) => g.id === String(w.goalID))) return ok(null);
        const base = e.versions[0];
        const range = { start: String(w.startTime ?? "").replace(/\//g, "-"), end: String(w.endTime ?? "").replace(/\//g, "-") };
        const data = (id: string) => abIn(id, range);
        const rateOf = (id: string) => {
          const d = data(id);
          return d.views ? d.conversions / d.views : 0;
        };
        const probOk = e.versions.every((x) => data(x.id).views >= 100);
        return ok(
          e.versions.map((x) => {
            const d = data(x.id);
            const r = rateOf(x.id);
            const b = base ? rateOf(base.id) : 0;
            return { versionId: x.id, versionRate: x.rate, name: x.name, isControl: x.controlGroup ? 1 : 0, view: d.views, engageGoalCount: d.conversions, engageGoalRate: r, uplift: x === base ? 0 : b ? (r - b) / b : null, bestRate: probOk ? (state.abProbBy.get(x.id) ?? (x.controlGroup ? 1 - state.abProb : state.abProb)) : 0, isBestVersion: false };
          }),
        );
      }
      if (state.gqlError) {
        const code = state.gqlError.code;
        if (--state.gqlError.times <= 0) state.gqlError = null;
        return json(res, 200, { data: null, errors: [{ message: code, extensions: { code, sid: req.headers.sid } }] });
      }
      return json(res, 200, { data: { echo: { headers: req.headers, variables: body?.variables ?? null } } });
    }
    if (url.pathname === "/renewAuthToken" && req.method === "POST") {
      state.renewCount++;
      if (state.renewDelayMs) await new Promise((r) => setTimeout(r, state.renewDelayMs));
      if (!auth) return err(res, 401, "PTX_UNAUTHORIZED", "The account you accessed is not authorized");
      const now = Math.floor(Date.now() / 1000);
      return json(res, 201, { token: sign(auth.aid, now, now + 7 * 86400) });
    }
    if (!auth) return err(res, 403, "PTX_FORBIDDEN", "This resource forbidden your access");
    // 5.0 体验记录（REST，engagev5.controller.ts；新版 ProfileMemberGuard：请求头 sid 要是账号能看到的档案）
    const xm = /^\/api\/v1\/experience\/(assemble_experience\/status|assemble_experience|update_experience_rates|update_experience_creatives|update_experience|preview_inline_version|experience\/([0-9a-f-]{36}))$/.exec(url.pathname);
    if (xm) {
      const op = xm[1]!.startsWith("experience/") ? "experience" : xm[1]!;
      const sid = String(req.headers.sid ?? "");
      await engageDelayed(op);
      if (engageFailed(res, op)) return;
      if (!sid) return err(res, 400, "PTX_DATA_FORMAT_ERROR", "sid header is required");
      if (!memberOf(auth.aid, sid)) return err(res, 404, "PTX_PROFILE_ACCESS_DENIED");
      const harness = (id: unknown, allowed: string[]) => {
        const e = state.engages.get(String(id ?? ""));
        if (!e || e.status === "DELETED" || e.deletedAt) return { error: () => err(res, 404, "PTX_DATA_FORMAT_ERROR", `experience ${id} not found`) };
        if (e.sid !== sid) return { error: () => err(res, 404, "PTX_PROFILE_ACCESS_DENIED") };
        if (e.engageVersion !== "5.0") return { error: () => err(res, 400, "PTX_DATA_FORMAT_ERROR", `experience ${id} is not 5.0`) };
        if (!allowed.includes(e.status)) return { error: () => err(res, 400, "PTX_DATA_FORMAT_ERROR", `experience ${id} is ${e.status}; only ${allowed.join(",")} can be updated in this phase`) };
        return { e };
      };
      if (op === "assemble_experience/status") {
        const key = url.searchParams.get("idempotencyKey") ?? "";
        if (!/^[A-Za-z0-9_-]{8,128}$/.test(key)) return err(res, 400, "PTX_DATA_FORMAT_ERROR", "idempotencyKey is required");
        const id = state.assembleKeys.get(`${sid}:${key}`);
        return json(res, 200, id ? { state: "done", experienceDraftId: id } : { state: "none" });
      }
      if (op === "experience" && req.method === "GET") {
        const h = harness(xm[2], ["DRAFT", "RUNNING", "PAUSE", "SCHEDULED"]);
        if (h.error) return h.error();
        const e = h.e!;
        const versions = [...e.versions].sort((a, b) => Number(b.controlGroup) - Number(a.controlGroup));
        return json(res, 200, { id: e.id, name: e.name, status: e.status, hasSync: e.hasSync, engageType: e.engageType, engageVersion: e.engageVersion, antiFlicker: e.antiFlicker, baseURL: e.baseURL, conditions: e.conditions, trigger: null, schedule: e.schedule, usergroups: [], goalBindings: e.goals.map((g) => ({ id: g.id, mode: g.mode, source: g.source ?? "ptx" })), versions, trafficMode: e.trafficMode, rateChanges: [] });
      }
      if (req.method !== "POST") return err(res, 404, "NOT_FOUND");
      const b = body ?? {};
      if (op === "assemble_experience") {
        if (!b.page) return err(res, 400, "PTX_DATA_FORMAT_ERROR", "page is required");
        if (!b.audience) return err(res, 400, "PTX_DATA_FORMAT_ERROR", "audience is required");
        if (!!b.creatives === !!b.inlineVariants) return err(res, 400, "PTX_DATA_FORMAT_ERROR", "exactly one of creatives / inlineVariants");
        if (!String(b.inlineBaseUrl ?? "").trim()) return err(res, 400, "PTX_DATA_FORMAT_ERROR", "inlineBaseUrl is required");
        if (!String(b.brief?.summary ?? "").trim()) return err(res, 400, "PTX_DATA_FORMAT_ERROR", "brief.summary is required");
        const key = b.idempotencyKey;
        if (key !== undefined && !/^[A-Za-z0-9_-]{8,128}$/.test(String(key))) return err(res, 400, "PTX_DATA_FORMAT_ERROR", "idempotencyKey must be 8-128 chars of [A-Za-z0-9_-]");
        const variants = b.inlineVariants as any[];
        if (!Array.isArray(variants) || variants.length < 1 || variants.length > 4) return err(res, 400, "PTX_DATA_FORMAT_ERROR", "inlineVariants must have 1-4 items");
        const rates: number[] | undefined = b.rates;
        if (rates && (rates.length !== variants.length + 1 || rates.some((r) => r < 0 || r > 1) || Math.abs(rates.reduce((x, y) => x + y, 0) - 1) > 0.001)) return err(res, 400, "PTX_DATA_FORMAT_ERROR", "rates must be [control, v1..vN] summing to 1");
        if (key) {
          const hit = state.assembleKeys.get(`${sid}:${key}`);
          if (hit) return json(res, 200, { experienceDraftId: hit, idempotentReplay: true });
        }
        const id = key ? uuid5(`assemble_experience:${sid}:${key}`) : randomUUID();
        const terms = (on: number[], changes: any[]) => [2, 1].map((type) => ({ id: randomUUID(), type, status: on.includes(type) ? 1 : 0, inline: on.includes(type) ? changes : [] }));
        const vs: FakeEngageVersion[] = [{ id: randomUUID(), name: "对照组", rate: 0, controlGroup: true, terminals: terms([], []) }];
        for (const [n, x] of variants.entries()) {
          const raw = Array.isArray(x.changes) ? x.changes : [];
          const kept = sanitize(raw);
          if (raw.length && !kept.length) return err(res, 400, "PTX_DATA_FORMAT_ERROR", `inline variant ${n + 1} has no whitelisted changes`);
          vs.push({ id: randomUUID(), name: String(x.summary ?? "").trim() || `变体 ${n + 1}`, rate: 0, controlGroup: false, terminals: terms(x.device === "both" ? [2, 1] : x.device === "mobile" ? [1] : [2], kept) });
        }
        const rs = rates ?? vs.map((_, i) => (i === 0 ? 1 - Math.floor(100 / vs.length) * (vs.length - 1) / 100 : Math.floor(100 / vs.length) / 100));
        vs.forEach((x, i) => (x.rate = rs[i]!));
        const tz = state.profiles.find((x) => x.sid === sid)?.timeZone ?? "Asia/Tokyo";
        state.engages.set(id, {
          id, sid, name: String(b.brief.summary).trim().slice(0, 250), status: "DRAFT", engageVersion: "5.0", engageType: "INLINE", enableABTest: vs.length > 1, trafficMode: rates ? "CUSTOM" : "AVERAGE",
          antiFlicker: false, hasSync: false, baseURL: String(b.inlineBaseUrl).trim(), conditions: [{ when: b.page.when ?? [] }], usergroups: [], schedule: [{ timezone: { profile: tz, useVisitor: false }, versionData: [], versionMeta: {} }],
          // 目标是尽力而为的后续写（这里建模成没写上，Kumi 要自己再调 update_experience）
          goals: [], versions: vs, firstRunTime: null, context: b.context ?? null,
        });
        if (key) state.assembleKeys.set(`${sid}:${key}`, id);
        mangle(op, id);
        return json(res, 200, { experienceDraftId: id });
      }
      if (op === "update_experience") {
        const h = harness(b.experienceId, ["DRAFT", "PAUSE", "RUNNING", "SCHEDULED"]);
        if (h.error) return h.error();
        const e = h.e!;
        const patch = b.patch ?? {};
        if (!Object.keys(patch).length) return err(res, 400, "PTX_DATA_FORMAT_ERROR", "patch is empty");
        if (patch.antiFlicker !== undefined && typeof patch.antiFlicker !== "boolean") return err(res, 400, "PTX_DATA_FORMAT_ERROR", "antiFlicker must be boolean");
        if (typeof patch.antiFlicker === "boolean") {
          e.antiFlicker = patch.antiFlicker;
          if (e.status === "RUNNING") e.hasSync = false;
        }
        if (Array.isArray(patch.goalBindings)) e.goals = patch.goalBindings.map((g: any) => ({ id: String(g.id), mode: g.mode === "interaction" ? "interaction" : "impression", source: g.source === "pti" ? "pti" : "ptx" }));
        mangle(op, e.id);
        return json(res, 200, { updated: true, experienceId: e.id });
      }
      if (op === "update_experience_rates") {
        const h = harness(b.experienceId, ["DRAFT", "PAUSE", "RUNNING", "SCHEDULED"]);
        if (h.error) return h.error();
        const e = h.e!;
        const list: any[] = Array.isArray(b.rates) ? b.rates : [];
        if (b.mode === "CUSTOM") {
          const ids = new Set(list.map((r) => String(r.versionId)));
          if (ids.size !== list.length || list.length !== e.versions.length || e.versions.some((x) => !ids.has(x.id))) return err(res, 400, "PTX_DATA_FORMAT_ERROR", "rates 必须覆盖全部版本（含对照组）");
          if (list.some((r) => r.rate < 0 || r.rate > 1) || Math.abs(list.reduce((n, r) => n + Number(r.rate), 0) - 1) > 0.001) return err(res, 400, "PTX_DATA_FORMAT_ERROR", "流量合计必须为 1");
        }
        const before = e.versions.map((x) => ({ versionId: x.id, name: x.name, controlGroup: x.controlGroup, before: x.rate }));
        for (const x of e.versions) x.rate = b.mode === "CUSTOM" ? Number(list.find((r) => r.versionId === x.id).rate) : 1 / e.versions.length;
        e.trafficMode = b.mode;
        if (e.status === "RUNNING" || e.status === "SCHEDULED") e.hasSync = false;
        return json(res, 200, { updated: true, experienceId: e.id, trafficMode: e.trafficMode, versions: before.map((x, i) => ({ ...x, after: e.versions[i]!.rate })), sync: { status: e.status === "RUNNING" ? "pending_publish" : "not_required", paths: [] } });
      }
      if (op === "update_experience_creatives") {
        // origin/develop experience-tool.service.ts:682-790：INLINE 全状态可改（只收 inlineVariants）；整表重建，对照组按 controlGroup、变体按 versionId 沿用 id；
        // 不带 rates 均分并改成 AVERAGE；不带 summary 改名「变体 N」；全部变体都空 400
        const h = harness(b.experienceId, ["DRAFT", "RUNNING", "PAUSE", "SCHEDULED"]);
        if (h.error) return h.error();
        const e = h.e!;
        const variants: any[] = Array.isArray(b.inlineVariants) ? b.inlineVariants : [];
        if (!variants.length) return err(res, 400, "PTX_DATA_FORMAT_ERROR", `experience ${e.id} is INLINE; inlineVariants is required`);
        const rates: number[] | undefined = b.rates;
        if (rates && (rates.length !== variants.length + 1 || Math.abs(rates.reduce((x, y) => x + y, 0) - 1) > 0.001)) return err(res, 400, "PTX_DATA_FORMAT_ERROR", "rates must be [control, v1..vN] summing to 1");
        const oldControl = e.versions.find((x) => x.controlGroup)!;
        const used = new Set<string>();
        const vs: FakeEngageVersion[] = [{ ...oldControl, terminals: oldControl.terminals.map((t) => ({ ...t })) }];
        for (const [n, x] of variants.entries()) {
          const prev = e.versions.find((v) => !v.controlGroup && v.id === x.versionId && !used.has(v.id));
          if (prev) used.add(prev.id);
          const kept = sanitize(x.changes);
          const on = x.device === "both" ? [2, 1] : x.device === "mobile" ? [1] : [2];
          vs.push({ id: prev?.id ?? randomUUID(), name: String(x.summary ?? "").trim() || `变体 ${n + 1}`, rate: 0, controlGroup: false, terminals: [2, 1].map((type) => ({ id: prev?.terminals.find((t) => t.type === type)?.id ?? randomUUID(), type, status: on.includes(type) ? 1 : 0, inline: on.includes(type) ? kept : [] })) });
        }
        if (vs.slice(1).every((v) => !v.terminals.some((t) => t.inline.length))) return err(res, 400, "PTX_DATA_FORMAT_ERROR", "all inline variants are empty");
        const rs = rates ?? vs.map(() => 1 / vs.length);
        vs.forEach((x, i) => (x.rate = rs[i]!));
        e.versions = vs;
        e.trafficMode = rates ? "CUSTOM" : "AVERAGE";
        if (e.status === "RUNNING") e.hasSync = false;
        mangle(op, e.id);
        return json(res, 200, { updated: true, experienceId: e.id, versionCount: vs.length });
      }
      // preview_inline_version
      const h = harness(b.experienceId, ["DRAFT", "PAUSE", "RUNNING", "SCHEDULED"]);
      if (h.error) return h.error();
      if (!Array.isArray(b.variant?.changes)) return err(res, 400, "PTX_DATA_FORMAT_ERROR", "variant.changes must be an array");
      return json(res, 200, { previewKey: `v4-${randomUUID()}`, inlineFlag: sanitize(b.variant.changes).length > 0, redirectFlag: false });
    }
    if (url.pathname === "/api/v1/data-query/stream" && req.method === "POST") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      for (let i = 1; i <= 3; i++) {
        res.write(`data: {"n":${i}}\n\n`);
        await new Promise((r) => setTimeout(r, 300));
      }
      res.end("data: [DONE]\n\n");
      return;
    }
    if (url.pathname === "/api/v1/data-query" && req.method === "POST") {
      // 脚本化的几种回答（按 scenario）：只回 401 不带错误码、档案级二次验证、非 JSON 文件、超过缓冲上限的大 JSON
      if (body?.scenario === "bare401") return void res.writeHead(401, { "content-type": "application/json" }).end("{}");
      if (body?.scenario === "tfa") return err(res, 403, "PTX_PROFILE_2FA_VERIFY_REQUIRED", "Profile requires 2FA verification");
      if (body?.scenario === "csv") return void res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=3600" }).end("<script>alert(1)</script>");
      if (body?.scenario === "big") return json(res, 201, { status: "success", results: [{ rows: [["x".repeat(5 * 1024 * 1024)]] }] }, { "cache-control": "public, max-age=3600" });
      if (state.dataQueryDelayMs) await new Promise((r) => setTimeout(r, state.dataQueryDelayMs));
      const qe = state.dataQueryError;
      if (qe && (!qe.sid || qe.sid === String(body?.profile_id))) {
        if (--qe.times <= 0) state.dataQueryError = null;
        return err(res, qe.status, qe.code);
      }
      const a = state.accounts.find((x) => x.aid === auth.aid);
      if (!a?.profiles.includes(String(body?.profile_id)) || state.v5Off.has(String(body?.profile_id))) return err(res, 403, "PROFILE_NOT_AUTHORIZED", `No permission to query profile "${body?.profile_id}"`);
      if (body?.scenario === "experience_abtest_report") {
        const e = state.engages.get(String(body?.params?.experienceId ?? ""));
        if (!e || e.sid !== String(body.profile_id)) return json(res, 200, { status: "error", error: { code: "INVALID_PARAMS", message: "experience not found" }, results: [] });
        const goals = e.goals.map((g) => ({ id: g.id, name: state.goals.find((x) => x.goal_id === g.id)?.name ?? g.id }));
        const meta: any[] = [{ name: "versionId", label: "versionId" }, { name: "versionName", label: "パターン名" }, { name: "versionRate", label: "Traffic" }, { name: "viewUU", label: "表示UU" }];
        for (const g of goals) for (const [suf, label] of [["goalUU", "ゴール到達UU"], ["goalRate", "ゴール率"], ["uplift", "成績"], ["probabilityToBeBest", "勝率"]]) meta.push({ name: `${g.name}-${suf}`, label: `${g.name}-${label}`, goalId: g.id, goalName: g.name });
        const tr = body?.params?.timeRange;
        const range = tr?.key === "custom" ? { start: String(tr.startTime), end: String(tr.endTime) } : { start: "", end: "" };
        const data = (id: string) => abIn(id, range);
        const rateOf = (id: string) => {
          const d = data(id);
          return d.views ? d.conversions / d.views : 0;
        };
        const control = e.versions.find((x) => x.controlGroup);
        const probOk = e.versions.every((x) => data(x.id).views >= 100);
        const rows = [...e.versions].sort((a, b) => Number(b.controlGroup) - Number(a.controlGroup)).map((x) => {
          const d = data(x.id);
          const r = rateOf(x.id);
          const c = control ? rateOf(control.id) : 0;
          return [x.id, x.name, x.rate, d.views, ...goals.flatMap(() => [d.conversions, r, x.controlGroup ? null : c ? (r - c) / c : null, probOk ? (state.abProbBy.get(x.id) ?? (x.controlGroup ? 1 - state.abProb : state.abProb)) : null])];
        });
        return json(res, 201, { status: "success", trace_id: "tq_ab", results: [{ title: "A/B", source: "composite", columns: meta.map((m) => m.label), rows, row_count: rows.length, metadata: { experience_id: e.id, enable_ab_test: e.enableABTest, column_meta: meta } }] });
      }
      // 站内触达的整体报告（5.0 experience_report：columns / rows / metadata.column_meta 是「列名 → 说明」的对象；dimension date / terminalType）
      if (body?.scenario === "experience_report") {
        const e = state.engages.get(String(body?.params?.experienceId ?? ""));
        if (!e || e.sid !== String(body.profile_id)) return json(res, 200, { status: "error", error: { code: "INVALID_PARAMS", message: "experience not found" }, results: [] });
        const tr = body?.params?.timeRange;
        const range = tr?.key === "custom" ? { start: String(tr.startTime), end: String(tr.endTime) } : { start: "", end: "9999" };
        const dim = body?.params?.dimension as string | undefined;
        const goals = e.goals.map((g) => ({ id: g.id, name: state.goals.find((x) => x.goal_id === g.id)?.name ?? g.id }));
        const groups = new Map<string, { v: number; c: number; x: number; s: number; g: Record<string, number> }>();
        for (const [d, byDev] of Object.entries(state.onsiteData.get(e.id) ?? {})) {
          if (d < range.start || d > range.end) continue;
          for (const [dev, x] of Object.entries(byDev)) {
            if (!x) continue;
            const key = dim === "date" ? d : dim === "terminalType" ? ({ pc: "PC", mobile: "Smartphone", tablet: "Tablet" } as Record<string, string>)[dev]! : "";
            const gr = groups.get(key) ?? { v: 0, c: 0, x: 0, s: 0, g: {} };
            gr.v += x.views;
            gr.c += x.clicks;
            gr.x += x.closes;
            gr.s += x.submits ?? 0;
            for (const g of goals) gr.g[g.id] = (gr.g[g.id] ?? 0) + (x.goals?.[g.id] ?? 0);
            groups.set(key, gr);
          }
        }
        if (!dim && !groups.size) groups.set("", { v: 0, c: 0, x: 0, s: 0, g: {} });
        const names = [...(dim ? ["dimensionValue"] : []), "viewUU", "viewCount", "clickUU", "clickRate", "closeUU", "closeRate", "submitUU", "submitRate", ...goals.flatMap((g) => [`${g.name}-goalUU`, `${g.name}-goalRate`])];
        const meta: Record<string, unknown> = Object.fromEntries(names.map((n) => [n, { label: n, ...(goals.find((g) => n.startsWith(`${g.name}-`)) ? { goalId: goals.find((g) => n.startsWith(`${g.name}-`))!.id } : {}) }]));
        const rate = (a: number, b: number) => (b ? Math.round((a / b) * 10000) / 10000 : 0);
        const rows = [...groups.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, g]) => [...(dim ? [k] : []), g.v, g.v, g.c, rate(g.c, g.v), g.x, rate(g.x, g.v), g.s, rate(g.s, g.v), ...goals.flatMap((x) => [g.g[x.id] ?? 0, rate(g.g[x.id] ?? 0, g.v)])]);
        return json(res, 201, { status: "success", results: [{ title: "report", source: "experience", columns: names, rows, row_count: rows.length, metadata: { scenario: "experience_report", column_meta: meta } }] });
      }
      if (body?.scenario === "page_block_metrics" || body?.scenario === "page_insight") {
        const r = landingPageQuery(String(body.profile_id), body.scenario, body?.params ?? {});
        if ("error" in r) return json(res, 201, { status: "error", error: { code: "INVALID_PARAMS", message: r.error }, results: [] });
        return json(res, 201, { status: "success", intent: { type: "composite", matchedBy: `scenario:${body.scenario}`, confidence: "exact" }, debug: {}, trace_id: "tq_lp", results: [r] });
      }
      if (body?.scenario !== "traffic_insight") return json(res, 201, { status: "error", error: { code: "UNKNOWN_QUERY_TYPE", message: `unknown ${body?.scenario}` }, results: [] });
      const r = trafficInsight(state.data, body?.params ?? {});
      if ("error" in r) return json(res, 201, { status: "error", error: { code: "INVALID_PARAMS", message: r.error }, results: [] });
      return json(res, 201, { status: "success", trace_id: "tq_1", intent: { type: "scenario" }, results: [r] });
    }
    if (url.pathname === "/api/v1/data-query/catalog" && req.method === "POST") {
      if (body?.kind === "goals")
        return json(res, 200, {
          status: "success",
          kind: "goals",
          // catalog-shaping.ts shapePtxGoalRow / shapePtiConversionRow
          goals: state.goals.map((g) => ({
            goal_id: g.goal_id,
            name: g.name,
            source: g.source ?? "ptx",
            description: null,
            trigger:
              g.source === "pti"
                ? { type: g.event ? "event" : "url", summary: g.name, raw: null }
                : g.event
                  ? { type: "event", summary: g.event, raw: { condition: "==", value: [g.event], sub_type: null, where: g.where ?? null, aggregate_type: null, aggregate_property: null } }
                  : { type: "url", summary: g.name, raw: { condition: "[()]", value: ["/thanks"], sub_type: null, where: null, aggregate_type: null, aggregate_property: null } },
          })),
        });
      return json(res, 200, { status: "success", kind: body?.kind, rows: [] });
    }
    if (url.pathname === "/stream/sse") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      for (let i = 1; i <= 3; i++) {
        res.write(`data: {"n":${i}}\n\n`);
        await new Promise((r) => setTimeout(r, 300));
      }
      res.end("data: [DONE]\n\n");
      return;
    }
    if (url.pathname === "/status/401") return err(res, 401, "PTX_UNAUTHORIZED");
    if (url.pathname === "/status/2fa") return err(res, 403, "PTX_PROFILE_2FA_VERIFY_REQUIRED", "Profile requires 2FA verification");
    return json(res, 200, { method: req.method, path: url.pathname + url.search, headers: req.headers, body });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const out = state as FakeBackend;
  out.url = `http://localhost:${(server.address() as { port: number }).port}`;
  out.sign = sign;
  out.seedSlpo = seedSlpo;
  out.close = async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  };
  return out;
}
