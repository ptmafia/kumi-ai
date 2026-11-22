// 落地页的 Ptengine 分析状态与区块数据（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 13；设计 2026-11-22-ptengine-native-design.md §3.1–§3.3）。
// 发布页（Task 14）、编辑器数据层（Task 15）、Agent 工具（Task 16）、本体与企划（Task 17）共用这一份类型；状态由服务端 server/landing-pages/block-metrics.ts 统一推导。

/** 发布到域名、区块配置写进 Ptengine 之后，通常多久能看到区块数据（检查点 CP-3 / PQ-7：答复后只改这个常量，文案写「通常 N 分钟」） */
export const BLOCK_DATA_DELAY_MIN = 30;
/** 曝光少于这么多次的区块标「样本不足」（设计 §3.2） */
export const BLOCK_LOW_SAMPLE = 100;
/** 同参数的区块数据缓存多久（设计 §3.2：5 分钟，跨节点失效） */
export const BLOCK_METRICS_CACHE_MS = 5 * 60_000;
/** 档案标着「未开通新版分析」且最近一次检查早于这么多分钟时，取区块数据会顺带只读探测一次（开通后不用人去点「重新检查」） */
export const V5_RECHECK_STALE_MIN = 30;
/** Ptengine 转化目标编号（List-Catalog kind=goals 的 goal_id：uuid 或数字） */
export const GOAL_ID_RE = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d{1,20})$/i;
/** Kumi 表单提交在 Ptengine 里的转化目标名（发布时 ptengine.track 的事件名） */
export const KUMI_FORM_SUBMIT = "kumi_form_submit";
/**
 * 这一页算转化率用哪个转化目标（发布页、编辑器数据层、Agent 的区块数据工具同一套）：页面设置里存的（settings.analysisGoal）还在档案的目标里 → 它；
 * 否则档案里名为 kumi_form_submit 的目标；都没有为 null。
 */
export function defaultGoal(goals: { id: string; name: string }[], saved: string | null): string | null {
  if (saved && goals.some((g) => g.id === saved)) return saved;
  return goals.find((g) => g.name === KUMI_FORM_SUBMIT)?.id ?? null;
}
/** 自定义时间范围最长多少天 */
export const BLOCK_RANGE_MAX_DAYS = 366;

/**
 * 分析状态（按优先级从前往后判，第一个成立的就是）：
 *   not_published 还没发布 / kumi_address 发在 Kumi 地址上（Ptengine 只采集自己域名上的页面）/ domain_issue 域名现在不可用 /
 *   no_profile 域名没绑档案 / no_access 你看不到这个域名所属的档案 / reconnect 档案需要重新连接 / awaiting_registration 等 Ptengine 登记 /
 *   v5_not_enabled 档案未开通新版分析 /
 *   blocks_pending 区块配置还没写进 Ptengine（正在写，或需要触发一次）/ blocks_waiting_ptengine 写区块配置的开关没开（CP-4）/
 *   blocks_conflict 这个地址上已有不是 Kumi 写的区块，等你决定 / blocks_denied 发布人没有写这个档案的权限 / blocks_failed 写区块配置失败（reason）/
 *   collecting 采集中（区块配置写进去不到 BLOCK_DATA_DELAY_MIN 分钟）/ ready 就绪。
 * level：此刻能取到什么数——none 什么都取不到 / page 只有页面级指标（区块状态不是就绪时退到页面级，CP-4）/ blocks 区块级。
 */
export const ANALYSIS_STATES = [
  "not_published",
  "kumi_address",
  "domain_issue",
  "no_profile",
  "no_access",
  "reconnect",
  "awaiting_registration",
  "v5_not_enabled",
  "blocks_pending",
  "blocks_waiting_ptengine",
  "blocks_conflict",
  "blocks_denied",
  "blocks_failed",
  "collecting",
  "ready",
] as const;
export type AnalysisStateKind = (typeof ANALYSIS_STATES)[number];
export type AnalysisLevel = "none" | "page" | "blocks";

/**
 * 下一步动作（第一个是主按钮）。allowed = 调用者自己能不能做；不能做时 contact 是该找谁（档案 / 页面的所有者）。
 * api：服务端接口（POST，路径相对 /api）；href：外部链接（Ptengine）。界面文案由各界面按 kind 写。
 */
export type AnalysisActionKind =
  | "publish" // 发布这一页
  | "publish_to_domain" // 发布到我的域名（滚到地址行并展开下拉）
  | "open_domain" // 打开域名详情处理
  | "choose_profile" // 给域名选择档案
  | "request_access" // 向档案所有者要查看权限（看不到这个域名所属的档案）
  | "reconnect" // 重新连接档案（管理者）
  | "open_ptengine_settings" // 打开 Ptengine 档案设置（手动登记采集域名）
  | "recheck_registration" // 重新检查登记
  | "enable_v5" // 到 Ptengine 开通新版分析
  | "recheck_v5" // 重新检查开通情况（只读探测；对档案有 view 就能点，api = /landing-pages/:id/analysis/recheck）
  | "takeover_blocks" // 接管这个地址上的区块配置（确认后整份覆盖）
  | "keep_blocks" // 保留 Ptengine 里原有的区块配置（记在服务端，全团队一致；保留期间不写入，之后可改为接管；api 带 { keep: true }，撤回带 { keep: false }）
  | "retry_blocks" // 重新写区块配置
  | "view_data" // 在编辑器里看区块数据
  | "open_ptengine" // 在 Ptengine 打开这个档案（热图深链开关 PTENGINE_HEATMAP_LINK 关着时）
  | "open_heatmap"; // 打开这一页的热图（开关开着时代替 open_ptengine；api = POST /landing-pages/:id/heatmap-link { device }，回叠加热图的客户页面地址——长期有效的分享链接，要页面 edit）
/** needs：不能做是因为要登录 Kumi（用 API Key 调的），不是缺权限——这时 contact 没意义 */
export type AnalysisAction = { kind: AnalysisActionKind; allowed: boolean; api?: string; href?: string; contact?: { name: string } | null; needs?: "login" };

export type AnalysisState = {
  pageId: string;
  state: AnalysisStateKind;
  level: AnalysisLevel;
  /** blocks_failed / blocks_denied / reconnect 的原因码（measure_timeout / measure_crash / measure_unavailable / SAVE_REJECTED / no_user / role / profile_edit / expired …） */
  reason: string | null;
  actions: AnalysisAction[];
  /** 线上版本与地址（没发布为 null） */
  version: number | null;
  url: string | null;
  /** 这一版上线的时间（「这一版上线以来」从这里起算） */
  publishedAt: number | null;
  /** 草稿有没发布的改动（数据是线上那一版的） */
  draftChanged: boolean;
  /** id 只给对域名有 view 的人（看不到域名的人只看到主机名） */
  domain: { id: string | null; host: string } | null;
  /** 调用者看不到档案时为 null（state = no_access） */
  profile: { id: string; name: string; sid: string } | null;
  /** 在 Ptengine 里打开这个档案（首页；看不到档案时 null）——热图菜单底部、去 Ptengine 建转化目标等用 */
  ptengineUrl?: string | null;
  /** collecting：预计什么时候有区块数据（写进区块配置 / 上线时间 + BLOCK_DATA_DELAY_MIN） */
  readyAt: number | null;
  /** blocks_pending：后台正在写（true）还是要触发一次（false，给 retry_blocks） */
  pending: boolean;
  /** 区块配置写进 Ptengine 的区块数（written 时） */
  blocks: number | null;
  /** blocks_conflict：有人选了「保留」Ptengine 里原有的区块配置（谁、什么时候；保留期间不写入），没选过为 null */
  kept?: { by: string; at: number } | null;
};

/** POST /landing-pages/:id/heatmap-link 的结果：打开就能看到叠加热图的客户页面地址（带 ptengine_heatmap_token 与 pt_sid——长期有效的分享链接，拿到的人都能看、目前无法作废）与实际用的设备、日期 */
export type HeatmapLink = { url: string; device: BlockDevice; from: string; to: string };

export type BlockDevice = "pc" | "phone";
export const BLOCK_DEVICES: readonly BlockDevice[] = ["pc", "phone"];
export type BlockRangeKind = "since_version" | "7d" | "30d" | "custom";
export const BLOCK_RANGE_KINDS: readonly BlockRangeKind[] = ["since_version", "7d", "30d", "custom"];

/** 一个区块（或全页平均）的四项指标与曝光、流失次数。比率是 0–1；平均停留是秒；conversionRate 只在选了转化目标时有 */
export type BlockMetricValues = { impressions: number; impressionRate: number; avgStaySec: number; exits: number; exitRate: number; conversionRate: number | null };
/** 页面级指标（Ptengine page_insight，全部设备合计） */
export type PageMetricValues = { visits: number; pv: number; visitors: number; avgDurationSec: number; bounceRate: number; exitRate: number; conversionRate: number | null };

/**
 * 区块状态：ok / low_sample 曝光不到 BLOCK_LOW_SAMPLE / no_data 这段时间没人看到这块（新加的区块同理，看 isNew）/
 * not_tracked 这块在这个设备上没进 Ptengine 的区块配置（这个宽度下不显示或高度为 0）。
 */
export type BlockStatus = "ok" | "low_sample" | "no_data" | "not_tracked";
export type BlockMetricsBlock = {
  /** 块 id = 成品里的 data-pt-block（= 源里的 data-pt-id） */
  id: string;
  name: string;
  /** 对应的企划段落（交接时记下的），没有为 null */
  section: string | null;
  /** 这一版新加的（上一版的区块清单里没有） */
  isNew: boolean;
  status: BlockStatus;
  metrics: BlockMetricValues | null;
  /** 上一版同一块（上一版的区块数据在改版写入新配置前冻结一份；没有就是 null） */
  previous: BlockMetricValues | null;
};

/**
 * 退到页面级的原因：区块配置不是 written（同 state）；no_config——Ptengine 里这个地址这个设备没有任何区块配置（被删了）；
 * unmatched——Ptengine 里有区块配置，但块名对不上 Kumi 写的区块（被人在 Ptengine 里改过 / 换成了别人的）；
 * 或 frozen_missing——看的是以前的版本，但那一版的区块数据没有冻结下来（那一版在线时区块配置没写进 Ptengine）。
 */
export type BlockFallback = AnalysisStateKind | "no_config" | "unmatched" | "frozen_missing";

export type BlockMetricsResult = {
  state: AnalysisState;
  level: AnalysisLevel;
  fallback: BlockFallback | null;
  version: number | null;
  device: BlockDevice;
  /** 实际查的日期（档案时区，两端都含）；spansVersions = 起点早于这一版上线那天（更早的访问也按这一版的区块位置算） */
  range: { kind: BlockRangeKind; from: string; to: string; spansVersions: boolean } | null;
  goal: string | null;
  blocks: BlockMetricsBlock[];
  /** 全页平均：有数据的区块的平均（平均停留按曝光加权） */
  average: BlockMetricValues | null;
  page: PageMetricValues | null;
  /**
   * 上一版（线上这一版之前最后上线的那一版）：页面级按它在线的日期实时取（不在同一地址时 null）；区块级用冻结的数据（冻结时的地址不是现在这个时不给）。
   * 日期：它在线跨两天以上时结束日取这一版上线的前一天；只在线了一天以内时 to = 这一版上线那天、overlap = true（那天两版的访问都在里面）。
   */
  previous: { version: number; from: string; to: string; overlap: boolean; page: PageMetricValues | null; average: BlockMetricValues | null; frozenAt: number | null } | null;
  draftChanged: boolean;
  /** 样本不足：区块级时每块曝光都不到 BLOCK_LOW_SAMPLE；页面级时页面浏览不到 BLOCK_LOW_SAMPLE */
  insufficient: boolean;
  /** 数据取于什么时候（命中缓存时是当初取的时间） */
  fetchedAt: number | null;
};

/** 冻结的一块：原始计数（之后按任意冻结过的转化目标重算）；devicePv 由 Ptengine 的曝光率反推（曝光 ÷ 曝光率），算不出为 null */
export type FrozenBlockRow = { id: string; impressions: number; exits: number; avgStaySec: number; devicePv: number | null; goals: Record<string, { count: number; rate: number }> };

/**
 * 冻结下来的某一版区块数据（对象存储里的 JSON；landing_page_versions.blockMetricsSha）。按「版本 + 这段在线的起点 since」认：
 * 同一版回滚后再上线（publishedAt 变了）会重新冻结覆盖。from / to / overlap 同 BlockMetricsResult.previous 的日期口径。
 * goals：一起冻结的转化目标（档案的转化目标，最多 20 个，Kumi 表单提交在前）；取不到目标列表时 goalsUnavailable 写原因。
 * unavailable：冻结不了的原因（profile_gone / no_geometry / ptengine_v5_off / transient_exhausted / Ptengine 的错误码 …），有它就没有 devices。
 */
export type FrozenBlockMetrics = {
  v: 1;
  version: number;
  sid: string;
  url: string;
  since: number;
  from: string;
  to: string;
  overlap: boolean;
  frozenAt: number;
  goals: string[];
  goalsUnavailable?: string;
  unavailable?: string;
  devices?: Record<BlockDevice, { configured: string[]; rows: FrozenBlockRow[] }>;
};
