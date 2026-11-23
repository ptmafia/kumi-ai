// Ptengine 数据包（营销起步模板的「网站分析」平台，取代 GA4；GA4 数据包保留，套用 / 从零搭建仍可用）。
// 来源优先是资产库里导入的 Ptengine 档案（设计 2026-11-19 §14、§15：经 Kumi 的 Ptengine 代理、用档案连接凭证，server/integrations/ptengine/source.ts）；
// 没导入档案时用 Ptengine 官方的 MCP 服务（https://mcp.ptengine.com/open-api/v1/mcp，OAuth 2.0 + PKCE，scope query:read）——两者在内存里都当成集成用
// （server/ontology/mcp-source.ts），动作名与参数相同（Run-Query 背后就是 Ptengine 的 /api/v1/data-query 场景），实时取数照旧走 live.ts（分块 / 缓存 / 限流 / 进度 / 截断标记）。
// 时间参数：Ptengine 11 月起所有入口（/api/v1、MCP、custom-app）只认 timeRange 对象（CalendarTimeRange：{ key: "custom", startTime, endTime } 含两端、
// { key: "lastDays", days }），旧的 customStart / customEnd / 预设串一律 INVALID_PARAMS（backend scenario-registry/param-normalize.ts），2026-11-22 按测试环境核对。
// 官方文档：https://helps.ptengine.com/en/ai/mcp ；工具与返回结构按 2026-10 真实调用核对（Run-Query traffic_insight：
// { title, columns, rows: [[…]], row_count, time_range: { start, endExclusive }, metadata }，一次只能按一个维度分组）。
// 落地页区块（v3，计划 2026-11-22-ptengine-native Task 17）：Kumi 落地页每个顶层区块一行（区块名、第几块、选择器、对应企划段落 + 这一版上线以来的曝光率 / 平均停留 / 流失率与上一版对比），
// 来源是 Kumi 自己答的读动作 List-Page-Blocks（server/integrations/ptengine/source.ts → server/landing-pages/ontology.ts blockRecords）：
// 按页面所在域名的档案经服务端内部调用取数（server/landing-pages/block-metrics.ts blockMetrics，与编辑器数据层同一份数），每行带「站点」（档案 sid），
// 不依赖本体设置里选的那一个站点——一个本体接多个档案（C1，2026-11-22-ontology-multi-site.md）时照样按站点分。
// A/B 测试（v4，计划 2026-11-22-ptengine-native Task 23；设计 §4.5）：「A/B 测试」「测试版本」「测试日成绩」三个 Kumi 原生类型（Kumi 自己写对象，
// 写法与「落地页每日数据」相同：server/abtests/ontology.ts 的可恢复定时任务 abtest_daily 按 Ptengine 的 A/B 报告写；对象编号由测试 + 版本 + 日期定，重跑幂等）。
// 每行带「站点」（档案 sid，C1 的 site.site_id）；「A/B 测试 → 落地页」两边都在本体里才连（templates/index.ts withSiteLinks、landing-pages/ontology.ts）。
// 人群（v5，计划 2026-11-22-ptengine-native Task 28；设计 §9.7）：「人群」= 档案里的 Ptengine 分群（Ptengine 在访客浏览器之外按访问行为判定谁属于它），
// Kumi 原生类型、每行带「站点」（档案 sid）与分群编号，主键 [site, segment_id]（两个站点不会撞键，C1 的 site.site_id 可直接外键连）；
// 由 server/onsite/audience.ts 从档案的分群列表同步（只读 Ptengine），站内触达按它投放（USER_GROUP），企划画像可以关联它。
// 站内触达（v6，计划 2026-11-22-ptengine-native Task 31；设计 §9.11）：「站内触达」「触达日成绩」两个 Kumi 原生类型（server/onsite/ontology.ts 的可恢复定时任务 onsite_daily
// 按 Ptengine 施策报告 + Kumi 答卷写，写法与 A/B 测试日成绩相同）；关系 触达日成绩 → 站内触达、站内触达 → 人群（[site, segment_id]）、站内触达 → 落地页（两边都在时）。
// 每行带「站点」（档案 sid）。画像、转化目标、客户站网址是属性（画像是企划里的，不是本体对象；C1 的站点实体按 site 外键连）。
// 站内触达的可选 A/B（v7，计划 2026-11-22-ptengine-native Task 32；设计 §9.12）：「站内触达」多三个属性——A/B 测试（显示 vs 不显示 / 两版创意）、A/B 结果、
// A/B 判出胜者时间（每一轮只记第一次，「判出胜者」提醒按它只发一次；server/onsite/ontology.ts）。
// 写类能力（站内弹窗、A/B、个性化）Ptengine MCP 现在还没开放：数据包不预设动作；平台在 MCP 里加了写类工具后，
// 连接测试刷新出工具清单，就能用 ptengine.<工具名> 绑成本体动作（走确认卡，见 shared/ontology/standard-actions.ts mcpWriteRef）。
import { msg } from "../../../shared/i18n/index.ts";
import type { LinkDef, MapExpr, MetricDef, ObjectTypeDef, OntologyDef, PropertyDef, SourceBinding } from "../../../shared/ontology/types.ts";
import type { IntegrationAction } from "../../../shared/types.ts";
import { metric, prop, txOf, type Tx } from "./build.ts";
import type { PackFragmentInput, PlatformPack } from "./types.ts";

export const PTENGINE_PACK_VERSION = "7";
const pack = { platform: "ptengine" as const, version: PTENGINE_PACK_VERSION };
const NONE = { style: "none" as const, param: "" };

/** 按一个维度分组的来源每天一块：日期取自返回的 time_range（这一块的第一天） */
const DAY_OF_CHUNK: MapExpr = { path: "/_top/time_range/start", regex: "^(\\d{4}-\\d{2}-\\d{2})", parseDate: "ymd" };
/** 维度值：平台对拿不到的（没带活动参数的访问）回空串——记成 (not set)，和 GA4 的写法一致，也是主键的一部分（不然整组被丢掉） */
const dimValue = (path: string): MapExpr => ({ path, regex: "^([\\s\\S]+)$", default: "(not set)" });
/** 每天每个维度最多取这么多组（平台默认 10,000；按访问次数排在前面的） */
const TOP_N = 500;

/** traffic_insight 的访问指标（按列名取；比例按访问次数折算成次数，合计时才能按访问加权） */
const visitMap: Record<string, MapExpr> = {
  sessions: "/sessions",
  visitors: "/user_count",
  bounced_sessions: { path: "/bounce_rate", times: "/sessions" },
  pageviews: "/page_view_count",
  clicks: "/page_click_count",
  duration_seconds: { path: "/avg_session_duration", scale: 0.001, times: "/sessions" },
};

const query = (params: Record<string, unknown>) => ({ queryType: "traffic_insight", profileId: "{{setting.ptengine_profile_id}}", params });
/** 本体取数的日期范围（含两端，按站点时区） */
const RANGE = { key: "custom", startTime: "{{range.from}}", endTime: "{{range.to}}" };
const byDay = (dimension: string, extra: Record<string, unknown> = {}) => query({ dimension, timeRange: RANGE, limit: TOP_N, ...extra });

function visitProps(tx: Tx): PropertyDef[] {
  return [
    prop(tx, "sessions", "number", msg("访问次数"), msg("这一天这一组的访问次数（会话数）。"), { synonyms: ["访问", "会话", "sessions", "visits", "セッション", "訪問"] }),
    prop(tx, "visitors", "number", msg("访客数"), msg("这一天这一组来了多少个不同的人（独立访客，UV）。")),
    prop(tx, "bounced_sessions", "number", msg("跳出的访问"), msg("只看了一个页面就离开的访问次数，按 Ptengine 的跳出率 × 访问次数折算。")),
    prop(tx, "pageviews", "number", msg("浏览量"), msg("页面被打开的总次数（PV）。")),
    prop(tx, "clicks", "number", msg("页面点击"), msg("访客在页面上点击的总次数。")),
    prop(tx, "duration_seconds", "number", msg("访问总时长（秒）"), msg("这些访问一共停留了多少秒，按平均访问时长 × 访问次数折算；除以访问次数就是平均访问时长。")),
  ];
}

// ── 落地页区块（v3）──────────────────────────────────────────────────────

/** 落地页区块的类型名、Kumi 自己答的读动作（不调 Ptengine 的这一层：Kumi 按页面所在档案经服务端内部调用取数） */
export const BLOCK_TYPE = "landing_page_block";
export const BLOCK_ACTION = "List-Page-Blocks";
/**
 * Kumi 自己答的 Ptengine 读动作（导入的档案、MCP 连接当成的集成都带上，调用不经档案 / MCP 分派：server/ontology/mcp-source.ts sourceCaller → server/integrations/ptengine/source.ts callKumiAction）：
 *   List-Page-Blocks { pageIds? } → { records: [每个落地页 × 设备 × 区块一行] }（按落地页筛选下推成 pageIds；只看了一部分页面时调用结果带 notice）
 */
export const KUMI_READ_ACTIONS: readonly IntegrationAction[] = [
  { name: BLOCK_ACTION, title: BLOCK_ACTION, description: "", method: "MCP" as never, path: "", input: { type: "object", properties: { pageIds: { type: "array", items: { type: "string" } } } }, effect: "read" } as IntegrationAction,
];
export const isKumiReadAction = (action: string) => KUMI_READ_ACTIONS.some((a) => a.name === action);
/** 区块 → 落地页（Kumi 官方模块的原生类型 landing_page，发布页面时建）：两边都在本体里才加（templates/index.ts withSiteLinks、landing-pages/ontology.ts） */
export const BLOCK_PAGE_LINK = "landing_page_block_page";
/** 两版都有数的区块（与上一版比时只算它们） */
const BLOCK_COMPARABLE = "impressions > 0 && prev_impressions > 0";
export function blockPageLink(tx: Tx): LinkDef {
  return {
    name: BLOCK_PAGE_LINK,
    from: BLOCK_TYPE,
    to: "landing_page",
    title: tx(msg("link-verb::属于")),
    inverseTitle: tx(msg("link-verb::有")),
    cardinality: "many_to_one",
    basis: "foreign_key",
    foreignKey: { from: ["page_id"], to: ["page_id"] },
    description: tx(msg("每个区块按落地页编号对应到它所在的落地页；从落地页就能看到它的各个区块和区块数据。")),
  };
}

/** 区块数据状态（与编辑器数据层同一套）。区块数据还没接上、这次没取到的页面不出行（取数结果里另有说明） */
const blockStatusOptions = (tx: Tx) => [
  { value: "ok", label: tx(msg("block-status::正常")) },
  { value: "low_sample", label: tx(msg("block-status::样本不足")) },
  { value: "no_data", label: tx(msg("block-status::还没人看到")) },
  { value: "not_tracked", label: tx(msg("block-status::这台设备上没有")) },
];

function blockType(tx: Tx, integration: string): ObjectTypeDef {
  const n = (name: string, title: string, description: string, extra: Partial<PropertyDef> = {}) => prop(tx, name, "number", title, description, extra);
  const field = (k: string): MapExpr => `/${k}`;
  const props: PropertyDef[] = [
    prop(tx, "label", "text", msg("区块"), msg("哪个落地页的第几块、叫什么、哪种设备，例如「春季试用 · #4 价格说明 · 手机」。")),
    prop(tx, "page_name", "text", msg("落地页"), msg("这个区块所在的 Kumi 落地页。"), { synonyms: ["落地页", "LP", "landing page", "ランディングページ"] }),
    prop(tx, "position", "number", msg("第几块"), msg("这个区块在页面上从上往下是第几块（按线上这一版）。"), { synonyms: ["第几块", "位置", "position", "何番目"] }),
    prop(tx, "block_name", "text", msg("区块名"), msg("区块的名字：编辑器里起的名字，或做成页面时对应的企划段落、区块里的第一个标题。"), { synonyms: ["区块", "区块名", "块", "block", "section", "セクション"] }),
    prop(tx, "section", "text", msg("对应企划段落"), msg("这个区块是从企划构成的哪一段做出来的；不是从企划做的页面为空。"), { synonyms: ["企划段落", "构成", "段落", "outline section", "構成"] }),
    prop(tx, "device", "single_select", msg("设备"), msg("区块数据按 PC 和手机分开算（同一块在两种设备上的位置和高度不同）。"), {
      options: [
        { value: "pc", label: "PC" },
        { value: "phone", label: tx(msg("手机")) },
      ],
    }),
    prop(tx, "status", "single_select", msg("数据状态"), msg("这块现在的数可不可信：正常 / 样本不足（曝光不到 100 次）/ 还没人看到 / 这台设备上没有这块。"), { options: blockStatusOptions(tx) }),
    n("impression_rate", msg("曝光率（%）"), msg("这台设备上打开页面的人里，有多少看到了这一块。")),
    n("avg_stay_seconds", msg("平均停留（秒）"), msg("看到这一块的人平均在这块停留了多少秒。")),
    n("exit_rate", msg("流失率（%）"), msg("看到这一块的人里，有多少在这一块离开了页面。")),
    n("prev_impression_rate", msg("上一版曝光率（%）"), msg("上一版同一块的曝光率；上一版没有这块或没有冻结下来时为空。")),
    n("prev_avg_stay_seconds", msg("上一版平均停留（秒）"), msg("上一版同一块的平均停留。")),
    n("prev_exit_rate", msg("上一版流失率（%）"), msg("上一版同一块的流失率。")),
    n("exit_rate_change", msg("流失率比上一版（百分点）"), msg("这一版的流失率减上一版的流失率，单位是百分点：12 表示比上一版高 12 个百分点，负数表示降低。"), { synonyms: ["流失率变化", "比上一版", "exit rate change"] }),
    prop(tx, "is_new", "boolean", msg("这一版新加的"), msg("上一版没有这一块（新加的区块没有上一版可比）。")),
    n("impressions", msg("曝光次数"), msg("这一块被看到的次数。"), { min: 0 }),
    n("device_pv", msg("这台设备上的浏览量"), msg("这台设备上页面被打开的次数（算曝光率的分母）。"), { min: 0 }),
    n("exits", msg("流失次数"), msg("在这一块离开页面的次数。"), { min: 0 }),
    n("stay_seconds", msg("停留总时长（秒）"), msg("看到这一块的人在这块一共停留了多少秒（平均停留 × 曝光次数）。"), { min: 0 }),
    n("prev_impressions", msg("上一版曝光次数"), msg("上一版同一块被看到的次数。"), { min: 0 }),
    n("prev_exits", msg("上一版流失次数"), msg("上一版在同一块离开页面的次数。"), { min: 0 }),
    n("version", msg("线上版本"), msg("这些数是落地页第几版的。"), { min: 0 }),
    prop(tx, "since", "date", msg("统计开始"), msg("从哪天开始算（这一版上线那天，按档案时区）。")),
    prop(tx, "site_name", "text", msg("所属站点"), msg("页面所在域名归属的站点（Ptengine 档案）的名字。")),
    prop(tx, "site", "identifier", msg("站点编号"), msg("所属站点在 Ptengine 里的档案编号（技术细节，按站点筛选、关联时用）。")),
    prop(tx, "page_id", "identifier", msg("落地页编号"), msg("落地页在 Kumi 资产库里的编号，landing_page_ 开头（技术细节；不是对象编号，按落地页筛选用「落地页」名字更直观）。")),
    prop(tx, "block_id", "identifier", msg("区块编号"), msg("区块在页面里的编号，发布后的页面上是 data-pt-block（技术细节）。")),
    prop(tx, "selector", "text", msg("选择器"), msg("在发布后的页面上找到这一块的 CSS 选择器，Ptengine 的区块配置也用它（技术细节）。")),
  ];
  return {
    name: BLOCK_TYPE,
    title: tx(msg("落地页区块")),
    synonyms: ["区块", "落地页区块", "页面区块", "第几块", "block", "landing page section", "セクション", "LP セクション"],
    description: tx(
      msg("Kumi 落地页上的每一块（从上往下第几块、叫什么、对应企划的哪一段），以及这一块在 PC / 手机上这一版上线以来的曝光率、平均停留、流失率和与上一版的对比（来自页面所在的 Ptengine 档案）。只有区块数据已经接上的页面才有。看「哪一块没留住人」「改版后哪块变差了」就用它。"),
    ),
    kind: "entity",
    origin: "source",
    storage: "live",
    primaryKey: ["page_id", "device", "block_id"],
    titleProperty: "label",
    properties: props,
    sources: [
      {
        id: "ptengine_page_blocks",
        integration,
        pack,
        action: BLOCK_ACTION,
        input: {},
        items: "/records",
        page: NONE,
        // 按落地页筛（从落地页对象走到它的区块、问「这一页哪块…」）：只取这几页，不翻全部在线页面
        filters: [{ property: "page_id", ops: ["in"], param: "/pageIds" }],
        map: Object.fromEntries(props.map((p) => [p.name, field(p.name)])),
      },
    ],
  };
}

/** 区块指标（按区块看；没有时间维度：数是线上这一版上线以来的） */
function blockMetrics(tx: Tx, o: PackFragmentInput): MetricDef[] {
  const dims = [BLOCK_TYPE, "page_name", "device", "section", "block_name", "position", "site"];
  const base = { dimensions: dims, perspective: "platform" as const, grains: [] as MetricDef["grains"] };
  return [
    metric(tx, o, { ...base, name: "block_exit_rate", title: msg("区块流失率"), synonyms: ["流失率", "区块流失", "block exit rate", "離脱率"], description: msg("看到这一块的人里有多少在这一块离开了页面：流失次数 ÷ 曝光次数（这一版上线以来）。"), type: "ratio", numerator: "block_exits", denominator: "block_impressions", format: "percent" }),
    metric(tx, o, { ...base, name: "block_impression_rate", title: msg("区块曝光率"), synonyms: ["曝光率", "到达率", "看到这块的比例", "block reach", "到達率"], description: msg("这台设备上打开页面的人里有多少看到了这一块：曝光次数 ÷ 这台设备上的浏览量（这一版上线以来）。"), type: "ratio", numerator: "block_impressions", denominator: "block_device_pv", format: "percent" }),
    metric(tx, o, { ...base, name: "block_avg_stay", title: msg("区块平均停留（秒）"), synonyms: ["平均停留", "停留时间", "block dwell time", "滞在時間"], description: msg("看到这一块的人平均在这块停留多少秒：停留总时长 ÷ 曝光次数（这一版上线以来）。"), type: "ratio", numerator: "block_stay", denominator: "block_impressions", format: "number" }),
    metric(tx, o, { ...base, name: "block_prev_exit_rate", title: msg("上一版区块流失率"), synonyms: ["上一版流失率", "改版前流失率", "previous exit rate"], description: msg("上一版同一块的流失率：上一版流失次数 ÷ 上一版曝光次数（上一版在线那几天，覆盖前冻结的数）。"), type: "ratio", numerator: "block_prev_exits", denominator: "block_prev_impressions", format: "percent" }),
    metric(tx, o, { ...base, name: "block_exit_rate_cmp", title: msg("区块流失率（与上一版同一批区块）"), synonyms: ["可比区块流失率", "comparable exit rate"], description: msg("只算两版都有数的区块的流失率（流失次数 ÷ 曝光次数）：和「上一版区块流失率（同一批区块）」放在一起比，新加的区块不会把这一版拉高或拉低。"), type: "ratio", numerator: "block_cmp_exits", denominator: "block_cmp_impressions", format: "percent" }),
    metric(tx, o, { ...base, name: "block_prev_exit_rate_cmp", title: msg("上一版区块流失率（同一批区块）"), synonyms: ["可比上一版流失率"], description: msg("只算两版都有数的区块，上一版的流失率（上一版流失次数 ÷ 上一版曝光次数）。"), type: "ratio", numerator: "block_cmp_prev_exits", denominator: "block_cmp_prev_impressions", format: "percent" }),
    metric(tx, o, {
      ...base,
      name: "block_exit_rate_change",
      title: msg("区块流失率比上一版（百分点）"),
      synonyms: ["流失率变化", "比上一版高", "改版后流失率", "exit rate change"],
      description: msg("这一版的区块流失率减上一版的，单位是百分点：12 表示比上一版高 12 个百分点。只算两版都有数的区块——按区块看是那一块自己的变化；按页面合计时是同一批区块合起来的变化，新加的区块不算在内。"),
      type: "derived",
      expr: "(block_exit_rate_cmp - block_prev_exit_rate_cmp) * 100",
      format: "number",
    }),
  ];
}

// ── 人群（v5）──────────────────────────────────────────────────────

export const AUDIENCE_TYPE = "audience_segment";
export function audienceType(tx: Tx): ObjectTypeDef {
  return {
    name: AUDIENCE_TYPE,
    title: tx(msg("audience::人群")),
    synonyms: ["人群", "分群", "受众", "访客分群", "segment", "audience", "user group", "セグメント", "オーディエンス", "ユーザーグループ"],
    description: tx(
      msg("网站访客里按访问行为圈出来的一群人（Ptengine 分群，例如「来过 2 次以上、看过试用装、没提交表单」）：谁属于这个人群由 Ptengine 在访客访问时判定。对某一群人说话（站内触达的弹窗 / 悬浮条）、企划画像对应到真实访客，就用它。"),
    ),
    kind: "entity",
    origin: "native",
    storage: "stored",
    primaryKey: ["site", "segment_id"],
    titleProperty: "name",
    properties: [
      prop(tx, "name", "text", msg("audience::人群名"), msg("人群在 Ptengine 里的名字。"), { required: true, index: true }),
      prop(tx, "rule", "text", msg("audience::条件"), msg("这群人是怎么圈出来的（Ptengine 分群的说明，例如「来过 ≥ 2 次 · 看过 CICA 试用装 · 没提交领取表单」）；Ptengine 里没写说明时为空。")),
      prop(tx, "site_name", "text", msg("所属站点"), msg("这个人群属于哪个站点（Ptengine 档案）：访客身份按站点算，一个人群只在它的站点上有效。")),
      prop(tx, "site", "identifier", msg("站点编号"), msg("所属站点在 Ptengine 里的档案编号（技术细节，按站点筛选、关联时用）。"), { required: true, index: true }),
      prop(tx, "segment_id", "identifier", msg("分群编号"), msg("这个人群在 Ptengine 里的分群编号（技术细节，投放时按它引用）。"), { required: true }),
    ],
  };
}

// ── 站内触达（v6）──────────────────────────────────────────────────────

export const ONSITE_TYPE = "onsite_message";
export const ONSITE_DAILY_TYPE = "onsite_daily";
/** 站内触达 → 落地页（两边都在本体里才加） */
export const ONSITE_PAGE_LINK = "onsite_message_page";
export function onsitePageLink(tx: Tx): LinkDef {
  return {
    name: ONSITE_PAGE_LINK,
    from: ONSITE_TYPE,
    to: "landing_page",
    title: tx(msg("link-verb::投在")),
    inverseTitle: tx(msg("link-verb::有")),
    cardinality: "many_to_one",
    basis: "foreign_key",
    foreignKey: { from: ["page_id"], to: ["page_id"] },
    description: tx(msg("站内触达按落地页编号对应到它投放的 Kumi 落地页（投在多个页面时对应第一个）；从落地页就能看到上面投过哪些弹窗、悬浮条、效果如何。")),
  };
}

function onsiteTypes(tx: Tx): { types: ObjectTypeDef[]; links: LinkDef[] } {
  const n = (name: string, title: string, description: string, extra: Partial<PropertyDef> = {}) => prop(tx, name, "number", title, description, extra);
  const site = [
    prop(tx, "site_name", "text", msg("所属站点"), msg("这条站内触达投放在哪个站点（Ptengine 档案）。")),
    prop(tx, "site", "identifier", msg("站点编号"), msg("所属站点在 Ptengine 里的档案编号（技术细节，按站点筛选、关联时用）。"), { index: true }),
  ];
  const onsiteId = prop(tx, "onsite_id", "identifier", msg("站内触达编号"), msg("站内触达在 Kumi 资产库里的编号，onsite_message_ 开头（技术细节）。"), { required: true, index: true });
  const main: ObjectTypeDef = {
    name: ONSITE_TYPE,
    title: tx(msg("站内触达")),
    synonyms: ["弹窗", "悬浮条", "on-site message", "popup", "Web接客"],
    description: tx(
      msg("网页上对一群人说的一句话（弹窗或悬浮条）：说给谁、在哪个页面、何时出现、说了什么、效果如何。看「哪条弹窗效果好」「对这个人群说过什么」「这页上投着什么」就用它。"),
    ),
    kind: "entity",
    origin: "native",
    storage: "stored",
    primaryKey: ["onsite_id"],
    titleProperty: "name",
    owner: { property: "owner" },
    properties: [
      prop(tx, "name", "text", msg("名称"), msg("这条站内触达的名字。"), { required: true, index: true }),
      prop(tx, "form", "single_select", msg("onsite-type::形式"), msg("弹窗（页面中间或右下角弹出）或悬浮条（贴在页面顶部 / 底部的一条）。"), {
        options: [
          { value: "popup", label: tx(msg("弹窗")) },
          { value: "sticky_bar", label: tx(msg("悬浮条")) },
        ],
      }),
      prop(tx, "status", "single_select", msg("状态"), msg("草稿（访客看不到）→ 投放中 / 已排期 → 已停止；发布中、更新投放中是正在写进 Ptengine。"), {
        options: [
          { value: "draft", label: tx(msg("onsite-status::草稿")) },
          { value: "publishing", label: tx(msg("onsite-status::发布中")) },
          { value: "scheduled", label: tx(msg("onsite-status::已排期")) },
          { value: "live", label: tx(msg("onsite-status::投放中")) },
          { value: "updating", label: tx(msg("onsite-status::更新投放中")) },
          { value: "stopped", label: tx(msg("onsite-status::已停止")) },
        ],
      }),
      prop(tx, "copy", "text", msg("文案"), msg("访客看到的那句话（弹窗 / 悬浮条的标题）。")),
      prop(tx, "audience", "text", msg("人群"), msg("说给谁：全部访客、某个人群（Ptengine 分群）、企划画像对应的人群，或一组条件（新访客、来自广告……）。")),
      prop(tx, "segment_name", "text", msg("人群名"), msg("投给的人群（本体里的「人群」）；全部访客或条件人群时为空。"), { index: true }),
      prop(tx, "persona", "text", msg("企划画像"), msg("从哪个企划画像出发做的（画像名）；不是从画像出发的为空。")),
      prop(tx, "plan_name", "text", msg("企划"), msg("画像所在的企划。")),
      prop(tx, "pages", "text", msg("页面"), msg("投放在哪些页面（Kumi 落地页名或客户站网址）。"), { index: true }),
      prop(tx, "start_rule", "text", msg("何时出现"), msg("访客在页面上做了什么时出现（进入几秒后、滚动到哪、想离开时、填表停下时……）。")),
      prop(tx, "goal", "text", msg("转化目标"), msg("希望访客做什么（Kumi 表单提交或档案里的转化目标）；没设为空。")),
      n("views", msg("曝光人数"), msg("这一轮投放（最近一次开始投放那天）到今天（停止了到停止那天）看到它的人数（去重）。"), { min: 0 }),
      n("clicks", msg("点击人数"), msg("看到后点了里面按钮 / 链接的人数（去重）。"), { min: 0 }),
      n("closes", msg("关闭人数"), msg("看到后主动关掉它的人数（去重）。"), { min: 0 }),
      n("submits", msg("表单提交"), msg("从它里面的 Kumi 表单提交的答卷数（Kumi 收到的，按来源核对过）。"), { min: 0 }),
      n("click_rate", msg("点击率（%）"), msg("点击人数 ÷ 曝光人数。")),
      n("close_rate", msg("关闭率（%）"), msg("关闭人数 ÷ 曝光人数（越低越好）。")),
      n("submit_rate", msg("提交率（%）"), msg("表单提交 ÷ 曝光人数。")),
      n("goal_rate", msg("目标达成率（%）"), msg("完成转化目标的人数 ÷ 曝光人数；没设目标为空。")),
      n("ctr_down_days", msg("点击率连续下降天数"), msg("按天看点击率，连续几天比前一天低（只算一天曝光满 30 人的日子）；没在下降为 0。"), { min: 0 }),
      prop(tx, "no_views_alert_at", "datetime", msg("没有曝光提醒时间"), msg("这一轮开始投放满 24 小时还没有一个人看到它时记下的时间（客户站可能没装上追踪代码），每一轮只记一次；之后有了曝光也保留，现在有没有曝光看「曝光人数」。")),
      prop(tx, "ab_kind", "single_select", msg("A/B 测试"), msg("这条在做的 A/B 测试：显示 vs 不显示（一部分访客不显示，测它有没有用）或两版创意（两版文案比哪个好）；没在做为空。"), {
        options: [
          { value: "holdout", label: tx(msg("onsite-ab::显示 vs 不显示")) },
          { value: "creative", label: tx(msg("onsite-ab::两版创意")) },
        ],
      }),
      prop(tx, "ab_result", "text", msg("A/B 结果"), msg("A/B 测试现在的结论（样本还不够 / 还在等胜率或天数 / 谁胜出、胜率多少）。")),
      prop(tx, "ab_winner_found_at", "datetime", msg("A/B 判出胜者时间"), msg("这一轮 A/B 测试第一次判出胜者的时间（只记第一次）；「判出胜者」的提醒按它发一次。")),
      prop(tx, "started_at", "datetime", msg("开始投放时间"), msg("这一轮开始投放的时间（停止后重新开始投放时更新）。")),
      prop(tx, "stopped_at", "datetime", msg("停止时间"), msg("停止投放的时间；还在投放为空。")),
      prop(tx, "owner", "user", msg("负责人"), msg("建这条站内触达的人；点击率下降、没有曝光的提醒发给他。")),
      ...site,
      onsiteId,
      prop(tx, "segment_id", "identifier", msg("分群编号"), msg("投给的人群在 Ptengine 里的分群编号（技术细节，按它连到「人群」）。")),
      prop(tx, "page_id", "identifier", msg("落地页编号"), msg("投放的第一个 Kumi 落地页在资产库里的编号，landing_page_ 开头（技术细节；按落地页筛选用「页面」更直观）。")),
    ],
  };
  const daily: ObjectTypeDef = {
    name: ONSITE_DAILY_TYPE,
    title: tx(msg("触达日成绩")),
    synonyms: ["弹窗每天", "daily on-site results"],
    description: tx(msg("站内触达每天的曝光、点击、关闭、表单提交与目标达成。看「这条弹窗这几天是不是越来越没人点」「昨天带来了几条线索」就用它。")),
    kind: "event",
    origin: "native",
    storage: "stored",
    primaryKey: ["onsite_id", "day"],
    titleProperty: "label",
    timeProperty: "day",
    properties: [
      prop(tx, "label", "text", msg("日成绩"), msg("哪条站内触达、哪一天。")),
      prop(tx, "onsite_name", "text", msg("站内触达"), msg("属于哪条站内触达。"), { index: true }),
      prop(tx, "day", "date", msg("日期"), msg("哪一天（档案时区）。"), { required: true }),
      n("views", msg("曝光人数"), msg("这一天看到它的人数（当天去重；跨天来过的同一个人每天各算一次）。"), { min: 0 }),
      n("clicks", msg("点击人数"), msg("这一天看到后点了的人数（当天去重）。"), { min: 0 }),
      n("closes", msg("关闭人数"), msg("这一天看到后关掉的人数（当天去重）。"), { min: 0 }),
      n("submits", msg("表单提交"), msg("这一天从它里面的 Kumi 表单提交的答卷数。"), { min: 0 }),
      n("goal_conversions", msg("目标达成人数"), msg("这一天完成转化目标的人数；没设目标为空。"), { min: 0 }),
      n("click_rate", msg("点击率（%）"), msg("这一天的点击人数 ÷ 曝光人数。")),
      ...site,
      onsiteId,
    ],
  };
  return {
    types: [main, daily],
    links: [
      { name: "onsite_daily_message", from: ONSITE_DAILY_TYPE, to: ONSITE_TYPE, title: tx(msg("link-verb::属于")), inverseTitle: tx(msg("link-verb::有")), cardinality: "many_to_one", basis: "foreign_key", foreignKey: { from: ["onsite_id"], to: ["onsite_id"] }, description: tx(msg("每天的成绩按站内触达编号对应到它的站内触达。")) },
      { name: "onsite_message_segment", from: ONSITE_TYPE, to: AUDIENCE_TYPE, title: tx(msg("link-verb::投给")), inverseTitle: tx(msg("link-verb::收到")), cardinality: "many_to_one", basis: "foreign_key", foreignKey: { from: ["site", "segment_id"], to: ["site", "segment_id"] }, description: tx(msg("站内触达按站点与分群编号对应到它投给的人群；从人群就能看到对它说过什么、效果如何。")) },
    ],
  };
}

/** 站内触达的指标：每天的曝光、点击率、提交率（按天去重的人数相加） */
function onsiteMetrics(tx: Tx, o: PackFragmentInput): MetricDef[] {
  const dims = ["onsite_name", "site", "date"];
  return [
    metric(tx, o, { name: "onsite_daily_views", title: msg("每日触达曝光人数"), synonyms: ["弹窗曝光", "触达曝光", "on-site views"], description: msg("站内触达每天看到的人数（当天去重，几天相加时同一个人会算几次）。"), type: "simple", measure: "onsite_daily_views", dimensions: dims, perspective: "platform", format: "number" }),
    metric(tx, o, { name: "onsite_click_rate", title: msg("触达点击率"), synonyms: ["弹窗点击率", "点击率", "CTR", "on-site click rate"], description: msg("站内触达的点击率：点击人数 ÷ 曝光人数（按天去重的人数相加后再除）。"), type: "ratio", numerator: "onsite_daily_clicks", denominator: "onsite_daily_views", dimensions: dims, perspective: "platform", format: "percent" }),
    metric(tx, o, { name: "onsite_submits", title: msg("触达表单提交"), synonyms: ["弹窗线索", "弹窗表单提交", "on-site leads"], description: msg("从站内触达里的 Kumi 表单提交的答卷数。"), type: "simple", measure: "onsite_daily_submits", dimensions: dims, perspective: "platform", format: "number" }),
    metric(tx, o, { name: "onsite_submit_rate", title: msg("触达提交率"), synonyms: ["弹窗提交率", "on-site submit rate"], description: msg("站内触达的表单提交率：表单提交 ÷ 曝光人数。"), type: "ratio", numerator: "onsite_daily_submits", denominator: "onsite_daily_views", dimensions: dims, perspective: "platform", format: "percent" }),
  ];
}

// ── A/B 测试（v4）──────────────────────────────────────────────────────

export const AB_TEST_TYPE = "ab_test";
export const AB_VARIANT_TYPE = "ab_test_variant";
export const AB_DAILY_TYPE = "ab_test_daily";
/** A/B 测试 → 落地页（两边都在本体里才加） */
export const AB_PAGE_LINK = "ab_test_page";
export function abTestPageLink(tx: Tx): LinkDef {
  return {
    name: AB_PAGE_LINK,
    from: AB_TEST_TYPE,
    to: "landing_page",
    title: tx(msg("link-verb::测的是")),
    inverseTitle: tx(msg("link-verb::有")),
    cardinality: "many_to_one",
    basis: "foreign_key",
    foreignKey: { from: ["page_id"], to: ["page_id"] },
    description: tx(msg("每个 A/B 测试按落地页编号对应到它测的落地页；从落地页就能看到做过哪些测试、结论是什么。")),
  };
}

const variantOptions = (tx: Tx) => [
  { value: "control", label: tx(msg("abtest-variant::原版")) },
  { value: "b", label: tx(msg("abtest-variant::版本 B")) },
];

function abTestTypes(tx: Tx): { types: ObjectTypeDef[]; links: LinkDef[] } {
  const n = (name: string, title: string, description: string, extra: Partial<PropertyDef> = {}) => prop(tx, name, "number", title, description, extra);
  const site = [
    prop(tx, "site_name", "text", msg("所属站点"), msg("测试所在的站点（Ptengine 档案）的名字。")),
    prop(tx, "site", "identifier", msg("站点编号"), msg("所属站点在 Ptengine 里的档案编号（技术细节，按站点筛选、关联时用）。"), { index: true }),
  ];
  const testId = prop(tx, "test_id", "identifier", msg("A/B 测试编号"), msg("A/B 测试在 Kumi 资产库里的编号，ab_test_ 开头（技术细节）。"), { required: true, index: true });
  const test: ObjectTypeDef = {
    name: AB_TEST_TYPE,
    title: tx(msg("A/B 测试")),
    synonyms: ["A/B 测试", "AB 测试", "测试", "A/B test", "split test", "A/Bテスト"],
    description: tx(
      msg("Kumi 落地页上做的 A/B 测试：测的是哪个落地页、为什么觉得版本 B 会更好（假设）、按哪个转化目标比、现在测到第几天、判出胜者了没有、结论是什么。看「哪个测试有结果了」「这页测过什么」就用它。"),
    ),
    kind: "entity",
    origin: "native",
    storage: "stored",
    primaryKey: ["test_id"],
    titleProperty: "name",
    owner: { property: "owner" },
    properties: [
      prop(tx, "name", "text", msg("测试名"), msg("A/B 测试的名字。"), { required: true, index: true }),
      prop(tx, "page_name", "text", msg("落地页"), msg("测的是哪个 Kumi 落地页。"), { index: true, synonyms: ["落地页", "LP", "landing page"] }),
      prop(tx, "status", "single_select", msg("状态"), msg("草稿（还没发布，访客看不到版本 B）→ 测试中（真实访客按比例分到两个版本）→ 已推全 / 保留原版 / 已停止。"), {
        options: [
          { value: "draft", label: tx(msg("abtest::草稿")) },
          { value: "publishing", label: tx(msg("abtest::发布中")) },
          { value: "running", label: tx(msg("abtest::测试中")) },
          { value: "promoting", label: tx(msg("abtest::推全中")) },
          { value: "promoted", label: tx(msg("abtest::已推全")) },
          { value: "kept", label: tx(msg("abtest::保留原版")) },
          { value: "stopped", label: tx(msg("abtest::已停止")) },
        ],
      }),
      prop(tx, "hypothesis", "text", msg("假设"), msg("为什么觉得版本 B 会更好。")),
      prop(tx, "goal", "text", msg("转化目标"), msg("两个版本比的是哪个转化目标（例如 Kumi 表单提交、点击「领取试用装」）。")),
      prop(tx, "judgement", "single_select", msg("判胜进度"), msg("样本不足（有版本曝光不到 100 人或达成不够）/ 等胜率或天数（样本够了，胜率或测试天数还没到）/ 判出胜者（判胜条件全部满足）。"), {
        options: [
          { value: "insufficient", label: tx(msg("abtest-judge::样本不足")) },
          { value: "pending", label: tx(msg("abtest-judge::等胜率或天数")) },
          { value: "winner", label: tx(msg("abtest-judge::判出胜者")) },
        ],
      }),
      prop(tx, "winner", "single_select", msg("胜出版本"), msg("判出胜者时是哪个版本；还没判出时为空。"), { options: variantOptions(tx) }),
      prop(tx, "leader", "single_select", msg("现在领先"), msg("胜率最高的版本（还没判出胜者时只说明趋势，不是结论）。"), { options: variantOptions(tx) }),
      n("win_rate", msg("胜率（%）"), msg("领先版本比另一个更好的把握（Ptengine 算的胜率）；每个版本曝光满 100 人才有。")),
      n("uplift", msg("提升（%）"), msg("版本 B 的达成率比原版高多少（相对值）：12 表示高 12%，负数表示更低。")),
      n("days", msg("已测天数"), msg("从发布那天到今天（结束了到结束那天）一共几天，首尾都算，按档案时区。"), { min: 0 }),
      n("estimate_days", msg("预计还需天数"), msg("按现在每天的曝光与达成速度，还要几天才够判胜的样本与天数；胜率要看两个版本真实差多少，估不出。")),
      n("traffic_b", msg("版本 B 流量（%）"), msg("真实访客里分给版本 B 的比例，剩下的看原版。")),
      prop(tx, "conclusion", "single_select", msg("结论"), msg("测试结束时记的结论：版本 B 胜出 / 原版胜出 / 未判出胜者。"), {
        options: [
          { value: "b_won", label: tx(msg("abtest-conclusion::版本 B 胜出")) },
          { value: "control_won", label: tx(msg("abtest-conclusion::原版胜出")) },
          { value: "no_winner", label: tx(msg("abtest-conclusion::未判出胜者")) },
        ],
      }),
      prop(tx, "winner_found_at", "datetime", msg("判出胜者时间"), msg("第一次判出胜者的时间；之后数据波动、判胜进度变回去也不清掉（判出胜者的提醒按它对每个测试只发一次）。还没判出过为空。")),
      prop(tx, "original_releases", "text", msg("测试期间原版发布"), msg("测试进行中原版又发布过的版本与日期（例如「第 5 版（2026-11-20）」）：从那天起两个版本里没在测试的块都换成了新内容，前后的数据不完全可比。没有为空。")),
      prop(tx, "started_at", "datetime", msg("开始时间"), msg("发布给真实访客的时间。")),
      prop(tx, "ended_at", "datetime", msg("结束时间"), msg("停止、推全或保留原版的时间。")),
      prop(tx, "owner", "user", msg("负责人"), msg("建这个测试的人；判出胜者的提醒发给他。")),
      ...site,
      testId,
      prop(tx, "page_id", "identifier", msg("落地页编号"), msg("落地页在 Kumi 资产库里的编号，landing_page_ 开头（技术细节；按落地页筛选用「落地页」名字更直观）。"), { index: true }),
      prop(tx, "plan_id", "identifier", msg("企划编号"), msg("页面是从哪份企划做出来的（技术细节）；不是从企划做的为空。")),
    ],
  };
  const variant: ObjectTypeDef = {
    name: AB_VARIANT_TYPE,
    title: tx(msg("测试版本")),
    synonyms: ["测试版本", "版本 B", "原版", "对照组", "variant", "テストパターン"],
    description: tx(msg("A/B 测试里的两个版本（原版、版本 B）从发布到今天的成绩：多少人看到、多少人达成、达成率、比原版提升多少、胜率。比两个版本谁好就用它。")),
    kind: "entity",
    origin: "native",
    storage: "stored",
    primaryKey: ["test_id", "variant"],
    titleProperty: "label",
    properties: [
      prop(tx, "label", "text", msg("版本"), msg("哪个测试的哪个版本，例如「首屏信赖诉求 · 版本 B」。")),
      prop(tx, "test_name", "text", msg("测试名"), msg("属于哪个 A/B 测试。"), { index: true }),
      prop(tx, "variant", "single_select", msg("版本"), msg("原版（对照组）或版本 B。"), { options: variantOptions(tx) }),
      n("traffic", msg("流量（%）"), msg("真实访客里分给这个版本的比例。")),
      n("visitors", msg("曝光人数"), msg("从发布到今天看到这个版本的人数（去重）。"), { min: 0 }),
      n("conversions", msg("达成人数"), msg("看到这个版本、又完成了转化目标的人数（去重）。"), { min: 0 }),
      n("conversion_rate", msg("达成率（%）"), msg("达成人数 ÷ 曝光人数。")),
      n("uplift", msg("提升（%）"), msg("版本 B 的达成率比原版高多少（相对值）；原版为空。")),
      n("win_rate", msg("胜率（%）"), msg("这个版本比另一个更好的把握（Ptengine 算的）；每个版本曝光满 100 人才有。")),
      prop(tx, "is_winner", "boolean", msg("胜出"), msg("判胜条件全部满足、这个版本胜出。")),
      ...site,
      testId,
    ],
  };
  const daily: ObjectTypeDef = {
    name: AB_DAILY_TYPE,
    title: tx(msg("测试日成绩")),
    synonyms: ["测试日成绩", "A/B 测试每天", "每日成绩", "daily test results", "日別テスト成績"],
    description: tx(msg("A/B 测试每个版本每天的成绩：这一天多少人看到、多少人达成、达成率。看「版本 B 这几天是不是一直比原版好」「哪天开始拉开差距」就用它。")),
    kind: "event",
    origin: "native",
    storage: "stored",
    primaryKey: ["test_id", "variant", "day"],
    titleProperty: "label",
    timeProperty: "day",
    properties: [
      prop(tx, "label", "text", msg("日成绩"), msg("哪个测试、哪个版本、哪一天。")),
      prop(tx, "test_name", "text", msg("测试名"), msg("属于哪个 A/B 测试。"), { index: true }),
      prop(tx, "variant", "single_select", msg("版本"), msg("原版（对照组）或版本 B。"), { options: variantOptions(tx) }),
      prop(tx, "day", "date", msg("日期"), msg("哪一天（档案时区）。"), { required: true }),
      n("visitors", msg("曝光人数"), msg("这一天看到这个版本的人数（当天去重；跨天来过的同一个人每天各算一次）。"), { min: 0 }),
      n("conversions", msg("达成人数"), msg("这一天看到这个版本、又完成了转化目标的人数（当天去重）。"), { min: 0 }),
      n("conversion_rate", msg("达成率（%）"), msg("这一天的达成人数 ÷ 曝光人数。")),
      ...site,
      testId,
    ],
  };
  const link = (name: string, from: string, to: string, keys: string[], description: string): LinkDef => ({
    name,
    from,
    to,
    title: tx(msg("link-verb::属于")),
    inverseTitle: tx(msg("link-verb::有")),
    cardinality: "many_to_one",
    basis: "foreign_key",
    foreignKey: { from: keys, to: keys },
    description: tx(description),
  });
  return {
    types: [test, variant, daily],
    links: [
      link("ab_test_variant_test", AB_VARIANT_TYPE, AB_TEST_TYPE, ["test_id"], msg("每个测试版本按测试编号对应到它的 A/B 测试。")),
      link("ab_test_daily_variant", AB_DAILY_TYPE, AB_VARIANT_TYPE, ["test_id", "variant"], msg("每天的成绩按测试编号与版本对应到测试版本。")),
    ],
  };
}

/** A/B 测试的指标：按版本看的达成率（从发布到今天，没有时间维度）与每天的成绩 */
function abMetrics(tx: Tx, o: PackFragmentInput): MetricDef[] {
  const variantDims = [AB_VARIANT_TYPE, "test_name", "variant", "site"];
  const dailyDims = ["test_name", "variant", "site", "date"];
  return [
    metric(tx, o, { name: "ab_conversion_rate", title: msg("测试版本达成率"), synonyms: ["达成率", "转化率", "测试转化率", "conversion rate", "CV 率"], description: msg("A/B 测试每个版本从发布到今天的达成率：达成人数 ÷ 曝光人数（都是去重的人数）。"), type: "ratio", numerator: "ab_conversions", denominator: "ab_visitors", dimensions: variantDims, perspective: "platform", format: "percent", grains: [] }),
    metric(tx, o, { name: "ab_daily_visitors", title: msg("每日测试曝光人数"), synonyms: ["每天曝光", "daily visitors"], description: msg("A/B 测试每个版本每天看到的人数（当天去重）。"), type: "simple", measure: "ab_daily_visitors", dimensions: dailyDims, perspective: "platform", format: "number" }),
    metric(tx, o, { name: "ab_daily_conversions", title: msg("每日测试达成人数"), synonyms: ["每天达成", "daily conversions"], description: msg("A/B 测试每个版本每天达成转化目标的人数（当天去重）。"), type: "simple", measure: "ab_daily_conversions", dimensions: dailyDims, perspective: "platform", format: "number" }),
    metric(tx, o, { name: "ab_daily_conversion_rate", title: msg("每日测试达成率"), synonyms: ["每天达成率", "daily conversion rate"], description: msg("A/B 测试每个版本每天的达成率：当天的达成人数 ÷ 当天的曝光人数。"), type: "ratio", numerator: "ab_daily_conversions", denominator: "ab_daily_visitors", dimensions: dailyDims, perspective: "platform", format: "percent" }),
  ];
}

export const ptenginePack: PlatformPack = {
  platform: "ptengine",
  version: PTENGINE_PACK_VERSION,
  apiVersion: "data-query scenarios (Kumi proxy / MCP)",
  verifiedAt: "2026-11-22",
  detect: () => 0,
  requiredActions: [],
  scopes: ["query:read"],
  settings: [
    {
      key: "ptengine_profile_id",
      title: msg("Ptengine 站点"),
      help: msg("要看哪个网站：Ptengine 里的站点（profile）。连接后可以直接从列表里选。"),
      required: true,
      from: { action: "List-Profiles", items: "/profiles", value: "/id", label: "/name" },
    },
    {
      key: "ptengine_site_domain",
      title: msg("Ptengine 站点域名"),
      help: msg("选好站点时自动带上，用来和广告落地页对上；不用填。"),
      required: false,
      siteDomain: true,
      from: { action: "List-Profiles", items: "/profiles", value: "/domain", label: "/name" },
    },
    {
      key: "ptengine_goal_id",
      title: msg("留资 / 转化目标"),
      help: msg("Ptengine 里哪个目标算留资或转化（例如提交表单、下单完成）。「留资数」「转化率」按它算；先选好站点，再从目标列表里选。"),
      required: false,
      metric: true,
      impact: msg("「留资数」「转化率」改按新的目标算"),
      from: { action: "List-Catalog", input: { kind: "goals", profileId: "{{setting.ptengine_profile_id}}" }, items: "/goals", value: "/goal_id", label: "/name" },
    },
  ],
  fragment(o): OntologyDef {
    const tx = txOf(o.locale);
    const s = (x: Omit<SourceBinding, "integration" | "pack" | "action" | "items" | "page">): SourceBinding => ({ ...x, action: "Run-Query", items: "/records", page: NONE, integration: o.integration, pack });
    const date = prop(tx, "visit_date", "date", msg("日期"), msg("访问发生在哪一天，按 Ptengine 站点的时区划分。"));
    const visits = visitProps(tx);
    const utm = () => prop(tx, "utm_campaign", "text", msg("活动参数（UTM）"), msg("访问带的 utm_campaign（广告给落地页加的活动参数）；没带参数的访问记为 (not set)。"), { synonyms: ["UTM", "utm_campaign", "活动参数", "キャンペーンパラメータ"] });
    const daily = (x: Omit<ObjectTypeDef, "kind" | "origin" | "storage" | "timeProperty">): ObjectTypeDef => ({ ...x, kind: "event", origin: "source", storage: "live", timeProperty: "visit_date" });
    const ab = abTestTypes(tx);
    const onsite = onsiteTypes(tx);
    const types: ObjectTypeDef[] = [
      daily({
        name: "site_visit_daily",
        title: tx(msg("网站每日访问")),
        synonyms: ["网站访问", "流量", "访问量", "PV", "UV", "traffic", "サイト訪問"],
        description: tx(msg("整个网站每天的访问次数、访客数、浏览量和跳出情况（来自 Ptengine）。看网站整体表现就用它。")),
        primaryKey: ["visit_date"],
        titleProperty: "visit_date",
        properties: [date, ...visits],
        sources: [s({ id: "ptengine_site_daily", input: query({ dimension: "date", timeRange: RANGE }), map: { visit_date: { path: "/date", parseDate: "ymd" }, ...visitMap } })],
      }),
      daily({
        name: "channel_visit_daily",
        title: tx(msg("每日来源访问")),
        synonyms: ["来源", "渠道", "流量来源", "traffic source", "channel", "流入元"],
        description: tx(msg("网站每天的访问按来源渠道分开（广告、搜索、直接访问、社交……）。看访问从哪里来就用它。")),
        primaryKey: ["visit_date", "source_channel"],
        titleProperty: "source_channel",
        properties: [
          date,
          prop(tx, "source_channel", "text", msg("来源渠道"), msg("Ptengine 认出的来源，例如「Campaign $$ facebook」（带活动参数的 Facebook 广告）、「Search $$ google」、「Direct」。")),
          prop(tx, "channel_type", "text", msg("渠道类型"), msg("来源渠道的前半段：Campaign（带活动参数的广告）、Search（搜索）、Direct（直接访问）、Referral（外链）、Social（社交）等。"), { synonyms: ["渠道类型", "channel type"] }),
          prop(tx, "source", "text", msg("来源"), msg("来源渠道的后半段，例如 facebook、google、line；直接访问没有。"), { synonyms: ["来源", "source"] }),
          ...visits,
        ],
        sources: [
          s({
            id: "ptengine_channel_daily",
            input: byDay("source_channel"),
            map: { visit_date: DAY_OF_CHUNK, source_channel: dimValue("/source_channel"), channel_type: { path: "/source_channel", split: { sep: " $$ ", index: 0 }, trim: true }, source: { path: "/source_channel", split: { sep: " $$ ", index: 1 }, trim: true }, ...visitMap },
            rangeChunkDays: 1,
          }),
        ],
      }),
      daily({
        name: "campaign_visit_daily",
        title: tx(msg("每日活动访问（UTM）")),
        synonyms: ["活动访问", "广告带来的访问", "UTM", "campaign traffic", "キャンペーン訪問"],
        description: tx(msg("网站每天的访问按活动参数（utm_campaign）分开。看哪个广告活动带来了多少访问、跳出多不多就用它；活动参数通常就是广告活动名称。")),
        primaryKey: ["visit_date", "utm_campaign"],
        titleProperty: "utm_campaign",
        properties: [date, utm(), ...visits],
        sources: [s({ id: "ptengine_campaign_daily", input: byDay("campaign"), map: { visit_date: DAY_OF_CHUNK, utm_campaign: dimValue("/campaign"), ...visitMap }, rangeChunkDays: 1 })],
      }),
      daily({
        name: "landing_page_visit_daily",
        title: tx(msg("每日落地页访问")),
        synonyms: ["落地页", "着陆页", "landing page", "ランディングページ"],
        description: tx(msg("每个落地页（访问进入网站的第一个页面）每天的访问次数和跳出情况。看哪个页面接住了广告带来的流量就用它。")),
        primaryKey: ["visit_date", "landing_page"],
        titleProperty: "landing_page",
        properties: [
          date,
          prop(tx, "landing_page", "link", msg("落地页"), msg("访问进入网站的第一个页面（不带查询参数）；拿不到时是 (not set)。")),
          prop(tx, "product_handle", "identifier", msg("商品链接名"), msg("落地页是商品页（网址里有 /products/…）时，那一段商品链接名；接了 Shopify 时按它对到商品。不是商品页时是空的。")),
          ...visits,
        ],
        sources: [
          s({
            id: "ptengine_landing_daily",
            input: byDay("landing_page"),
            map: { visit_date: DAY_OF_CHUNK, landing_page: dimValue("/landing_page"), product_handle: { path: "/landing_page", regex: "/products/([^/?#]+)", lower: true }, ...visitMap },
            rangeChunkDays: 1,
          }),
        ],
      }),
      daily({
        name: "goal_conversion_daily",
        title: tx(msg("每日留资 / 转化")),
        synonyms: ["留资", "线索", "转化", "表单提交", "leads", "conversions", "コンバージョン", "リード"],
        description: tx(msg("每天完成「留资 / 转化目标」的人数，按活动参数（utm_campaign）分开；目标在本体设置「留资 / 转化目标」里选。看哪个广告活动带来的留资多就用它。")),
        primaryKey: ["visit_date", "utm_campaign"],
        titleProperty: "utm_campaign",
        properties: [
          date,
          utm(),
          prop(tx, "converters", "number", msg("完成目标的人数"), msg("这一天这一组里完成了留资 / 转化目标的人数。"), { synonyms: ["留资数", "转化人数", "leads", "conversions"] }),
          prop(tx, "active_visitors", "number", msg("活跃访客"), msg("这一天这一组里来过网站的人数，算转化率的分母。")),
        ],
        sources: [
          s({
            id: "ptengine_goal_daily",
            input: byDay("campaign", { conversions: ["{{setting.ptengine_goal_id}}"] }),
            map: {
              visit_date: DAY_OF_CHUNK,
              utm_campaign: dimValue("/campaign"),
              converters: { path: "/_cells", find: { where: { name: "goal_{{setting.ptengine_goal_id}}_count" }, path: "/value" } },
              active_visitors: "/conversion_base",
            },
            rangeChunkDays: 1,
          }),
        ],
      }),
      {
        name: "campaign_param",
        title: tx(msg("活动参数（UTM）")),
        synonyms: ["UTM", "utm_campaign", "活动参数", "キャンペーンパラメータ"],
        description: tx(msg("网站最近 90 天出现过的活动参数（utm_campaign），每个一条。广告活动的落地页带的活动参数按它对上，就能从广告活动查到它带来的访问和留资。")),
        kind: "entity",
        origin: "source",
        storage: "live",
        primaryKey: ["utm_campaign"],
        titleProperty: "utm_campaign",
        properties: [utm(), prop(tx, "sessions_90d", "number", msg("近 90 天访问次数"), msg("最近 90 天带这个活动参数的访问次数。"))],
        sources: [s({ id: "ptengine_utm_campaigns", input: query({ dimension: "campaign", timeRange: { key: "lastDays", days: 90 }, limit: 1000 }), map: { utm_campaign: dimValue("/campaign"), sessions_90d: "/sessions" } })],
      },
      blockType(tx, o.integration),
      ...ab.types,
      audienceType(tx),
      ...onsite.types,
    ];
    const daily_dims = (...xs: string[]) => [...xs, "date"];
    const ratio = (name: string, title: string, synonyms: string[], description: string, numerator: string, denominator: string, dimensions: string[], format: "percent" | "number" = "percent") =>
      metric(tx, o, { name, title, synonyms, description, type: "ratio", numerator, denominator, dimensions, perspective: "platform", format });
    const simple = (name: string, title: string, synonyms: string[], description: string, measure: string, dimensions: string[]) =>
      metric(tx, o, { name, title, synonyms, description, type: "simple", measure, dimensions, perspective: "platform", format: "number" });
    const site = daily_dims();
    const channel = daily_dims("channel_type", "source", "source_channel");
    const campaign = daily_dims("utm_campaign");
    const landing = daily_dims("landing_page");
    return {
      types,
      links: [
        {
          name: "campaign_visit_utm",
          from: "campaign_visit_daily",
          to: "campaign_param",
          title: tx(msg("link-verb::属于")),
          inverseTitle: tx(msg("link-verb::有")),
          cardinality: "many_to_one",
          basis: "foreign_key",
          foreignKey: { from: ["utm_campaign"], to: ["utm_campaign"] },
          description: tx(msg("每天的活动访问按活动参数自动对应到活动参数（UTM）。")),
        },
        {
          name: "goal_conversion_utm",
          from: "goal_conversion_daily",
          to: "campaign_param",
          title: tx(msg("link-verb::属于")),
          inverseTitle: tx(msg("link-verb::有")),
          cardinality: "many_to_one",
          basis: "foreign_key",
          foreignKey: { from: ["utm_campaign"], to: ["utm_campaign"] },
          description: tx(msg("每天的留资 / 转化按活动参数自动对应到活动参数（UTM）。")),
        },
        ...ab.links,
        ...onsite.links,
      ],
      constraints: [],
      guidance: [
        {
          name: "ptengine_data_note",
          on: "site_visit_daily",
          text: tx(msg("Ptengine 今天的数还在增加；访客数按天相加，跨天来过几次的同一个人会算几次；跳出率和平均访问时长按访问次数加权折算，和 Ptengine 后台可能差 1% 左右。收入以店铺订单为准。")),
          triggers: ["访客", "UV", "跳出", "今天", "visitors", "bounce", "直帰"],
        },
        {
          name: "ptengine_utm_match",
          on: "campaign_visit_daily",
          text: tx(msg("活动参数（utm_campaign）通常就是广告活动名称，但要以广告落地页实际带的参数为准：Meta 的「活动落地页」里有它带的活动参数，对不上时说明是按名称对的。没带活动参数的访问不在任何活动下。")),
          triggers: ["UTM", "活动", "广告带来", "campaign", "キャンペーン"],
        },
        {
          name: "ptengine_block_note",
          on: BLOCK_TYPE,
          text: tx(
            msg(
              "落地页区块的数是线上这一版上线以来（按页面所在 Ptengine 档案的时区，含上线当天）的；「上一版」是上一版在线那几天、在它被新版覆盖前冻结下来的数。比较流失率、曝光率写「高 / 低几个百分点」，不写百分之几；曝光不到 100 次的区块样本不足，不下结论。说第几块时按「第几块」属性。只看某一个落地页时按「落地页」（page_name == '落地页名'）筛；落地页编号（page_id）是 landing_page_ 开头的资产编号，不是对象编号（_oid）。",
            ),
          ),
          triggers: ["区块", "第几块", "流失率", "曝光率", "停留", "block", "セクション", "離脱"],
        },
        {
          name: "ptengine_abtest_note",
          on: AB_TEST_TYPE,
          text: tx(
            msg(
              "A/B 测试判出胜者要同时满足：每个版本曝光满 100 人、每个版本达成人数不少于判胜条件（至少 30）、测试天数够、领先版本的胜率达到门槛。没判出时只能说「现在领先」，不能说谁赢了。「测试版本」里的人数是从发布到今天去重的；「测试日成绩」是每天各自去重的，几天相加会比去重的人数多，算整段的达成率用「测试版本」。提升是相对值（版本 B 的达成率 ÷ 原版的 − 1）。",
            ),
          ),
          triggers: ["A/B", "测试", "版本 B", "胜出", "胜率", "达成率", "A/Bテスト"],
        },
        {
          name: "ptengine_onsite_note",
          on: ONSITE_TYPE,
          text: tx(
            msg(
              "站内触达的「曝光 / 点击 / 关闭人数」是从投放到今天去重的；「触达日成绩」是每天各自去重的，几天相加会比去重的人数多，算整段的点击率用「站内触达」。表单提交是 Kumi 收到的答卷数（弹窗里的 Kumi 表单），不是 Ptengine 记的。曝光不到 100 人时数据还少，不下结论、不比较。说效果时带上人群、页面和出现时机（「对回访的换季敏感人群、CICA 页离开时弹出……」），结论要能被下一次企划直接用。",
            ),
          ),
          triggers: ["弹窗", "悬浮条", "站内触达", "点击率", "线索", "popup", "ポップアップ", "Web接客"],
        },
      ],
      measures: [
        { name: "site_visits", on: "site_visit_daily", agg: "sum", property: "sessions", title: tx(msg("访问次数")) },
        { name: "site_visitors", on: "site_visit_daily", agg: "sum", property: "visitors", title: tx(msg("访客数")) },
        { name: "site_pageviews", on: "site_visit_daily", agg: "sum", property: "pageviews", title: tx(msg("浏览量")) },
        { name: "site_bounced", on: "site_visit_daily", agg: "sum", property: "bounced_sessions", title: tx(msg("跳出的访问")) },
        { name: "site_duration", on: "site_visit_daily", agg: "sum", property: "duration_seconds", title: tx(msg("访问总时长（秒）")) },
        { name: "channel_visits", on: "channel_visit_daily", agg: "sum", property: "sessions", title: tx(msg("来源访问次数")) },
        { name: "channel_bounced", on: "channel_visit_daily", agg: "sum", property: "bounced_sessions", title: tx(msg("来源跳出的访问")) },
        { name: "campaign_visits", on: "campaign_visit_daily", agg: "sum", property: "sessions", title: tx(msg("活动访问次数")) },
        { name: "campaign_bounced", on: "campaign_visit_daily", agg: "sum", property: "bounced_sessions", title: tx(msg("活动跳出的访问")) },
        { name: "landing_page_visits", on: "landing_page_visit_daily", agg: "sum", property: "sessions", title: tx(msg("落地页访问次数")) },
        { name: "landing_page_bounced", on: "landing_page_visit_daily", agg: "sum", property: "bounced_sessions", title: tx(msg("落地页跳出的访问")) },
        { name: "goal_converters", on: "goal_conversion_daily", agg: "sum", property: "converters", title: tx(msg("留资数")) },
        { name: "goal_active_visitors", on: "goal_conversion_daily", agg: "sum", property: "active_visitors", title: tx(msg("活跃访客")) },
        { name: "block_impressions", on: BLOCK_TYPE, agg: "sum", property: "impressions", title: tx(msg("区块曝光次数")) },
        { name: "block_device_pv", on: BLOCK_TYPE, agg: "sum", property: "device_pv", title: tx(msg("这台设备上的浏览量")) },
        { name: "block_exits", on: BLOCK_TYPE, agg: "sum", property: "exits", title: tx(msg("区块流失次数")) },
        { name: "block_stay", on: BLOCK_TYPE, agg: "sum", property: "stay_seconds", title: tx(msg("区块停留总时长（秒）")) },
        { name: "block_prev_impressions", on: BLOCK_TYPE, agg: "sum", property: "prev_impressions", title: tx(msg("上一版区块曝光次数")) },
        { name: "block_prev_exits", on: BLOCK_TYPE, agg: "sum", property: "prev_exits", title: tx(msg("上一版区块流失次数")) },
        // 与上一版比：只算两版都有数的区块（新加的、这一版还没人看到的不进分子分母，按页面合计时也是同一批区块比）
        { name: "block_cmp_impressions", on: BLOCK_TYPE, agg: "sum", property: "impressions", filter: BLOCK_COMPARABLE, title: tx(msg("区块曝光次数（两版都有数的区块）")) },
        { name: "block_cmp_exits", on: BLOCK_TYPE, agg: "sum", property: "exits", filter: BLOCK_COMPARABLE, title: tx(msg("区块流失次数（两版都有数的区块）")) },
        { name: "block_cmp_prev_impressions", on: BLOCK_TYPE, agg: "sum", property: "prev_impressions", filter: BLOCK_COMPARABLE, title: tx(msg("上一版区块曝光次数（两版都有数的区块）")) },
        { name: "block_cmp_prev_exits", on: BLOCK_TYPE, agg: "sum", property: "prev_exits", filter: BLOCK_COMPARABLE, title: tx(msg("上一版区块流失次数（两版都有数的区块）")) },
        { name: "ab_visitors", on: AB_VARIANT_TYPE, agg: "sum", property: "visitors", title: tx(msg("测试曝光人数")) },
        { name: "ab_conversions", on: AB_VARIANT_TYPE, agg: "sum", property: "conversions", title: tx(msg("测试达成人数")) },
        { name: "ab_daily_visitors", on: AB_DAILY_TYPE, agg: "sum", property: "visitors", title: tx(msg("每日测试曝光人数")) },
        { name: "ab_daily_conversions", on: AB_DAILY_TYPE, agg: "sum", property: "conversions", title: tx(msg("每日测试达成人数")) },
        { name: "onsite_daily_views", on: ONSITE_DAILY_TYPE, agg: "sum", property: "views", title: tx(msg("每日触达曝光人数")) },
        { name: "onsite_daily_clicks", on: ONSITE_DAILY_TYPE, agg: "sum", property: "clicks", title: tx(msg("每日触达点击人数")) },
        { name: "onsite_daily_submits", on: ONSITE_DAILY_TYPE, agg: "sum", property: "submits", title: tx(msg("每日触达表单提交")) },
      ],
      metrics: [
        simple("site_visits", msg("网站访问次数"), ["访问量", "访问次数", "会话数", "流量", "sessions", "visits", "セッション数", "訪問数"], msg("整个网站的访问次数（会话数），回答「网站来了多少访问」。"), "site_visits", site),
        simple("site_visitors", msg("网站访客数"), ["UV", "访客", "独立访客", "visitors", "ユーザー数"], msg("每天来网站的不同访客数相加；跨天来过几次的同一个人会算几次。"), "site_visitors", site),
        simple("site_pageviews", msg("网站浏览量"), ["PV", "页面浏览", "pageviews", "ページビュー"], msg("网站页面被打开的总次数。"), "site_pageviews", site),
        ratio("site_bounce_rate", msg("网站跳出率"), ["跳出率", "bounce rate", "直帰率"], msg("只看了一个页面就离开的访问占多少：跳出的访问 ÷ 访问次数（按访问次数加权）。"), "site_bounced", "site_visits", site),
        ratio("site_avg_visit_seconds", msg("平均访问时长（秒）"), ["停留时长", "访问时长", "average visit duration", "平均滞在時間"], msg("平均每次访问停留多少秒：访问总时长 ÷ 访问次数。"), "site_duration", "site_visits", site, "number"),
        simple("channel_visits", msg("来源访问次数"), ["渠道访问", "来源流量", "traffic by source", "流入数"], msg("按来源渠道分开的访问次数，回答「访问从哪里来」。"), "channel_visits", channel),
        ratio("channel_bounce_rate", msg("来源跳出率"), ["渠道跳出率", "bounce rate by source"], msg("每个来源渠道的访问里有多少只看了一个页面就走：跳出的访问 ÷ 访问次数。"), "channel_bounced", "channel_visits", channel),
        simple("campaign_visits", msg("活动访问次数"), ["广告带来的访问", "UTM 访问", "campaign sessions", "キャンペーン訪問数"], msg("按活动参数（utm_campaign）分开的访问次数，回答「哪个广告活动带来了多少访问」。"), "campaign_visits", campaign),
        ratio("campaign_bounce_rate", msg("活动跳出率"), ["广告流量跳出率", "campaign bounce rate"], msg("每个活动参数带来的访问里有多少只看了一个页面就走：跳出的访问 ÷ 访问次数。"), "campaign_bounced", "campaign_visits", campaign),
        simple("landing_page_visits", msg("落地页访问次数"), ["落地页流量", "landing page sessions", "LP 訪問数"], msg("按落地页分开的访问次数，回答「哪个页面来的人最多」。"), "landing_page_visits", landing),
        ratio("landing_page_bounce_rate", msg("落地页跳出率"), ["LP 跳出率", "landing page bounce rate", "LP 直帰率"], msg("每个落地页的访问里有多少只看了一个页面就走，回答「哪个页面没接住流量」。"), "landing_page_bounced", "landing_page_visits", landing),
        simple("goal_conversions", msg("留资数"), ["留资", "线索数", "转化人数", "表单提交数", "leads", "conversions", "リード数", "CV 数"], msg("完成「留资 / 转化目标」的人数（按天、按活动参数相加），回答「来了多少线索」。"), "goal_converters", campaign),
        ratio("goal_conversion_rate", msg("留资率"), ["转化率", "留资转化率", "lead rate", "conversion rate", "CVR", "CV 率"], msg("来过网站的人里有多少完成了留资 / 转化目标：留资数 ÷ 活跃访客。"), "goal_converters", "goal_active_visitors", campaign),
        ...blockMetrics(tx, o),
        ...abMetrics(tx, o),
        ...onsiteMetrics(tx, o),
      ],
      actions: [],
    };
  },
  sampleChecks: [
    { source: "ptengine_site_daily", items: "/records", required: ["/date", "/sessions"], types: { "/date": "string", "/sessions": "number" } },
    { source: "ptengine_channel_daily", items: "/records", required: ["/source_channel", "/sessions"], types: { "/source_channel": "string" } },
    { source: "ptengine_campaign_daily", items: "/records", required: ["/campaign", "/sessions"], types: {} },
    { source: "ptengine_landing_daily", items: "/records", required: ["/landing_page", "/sessions"], types: {} },
    { source: "ptengine_goal_daily", items: "/records", required: ["/campaign", "/conversion_base"], types: {} },
  ],
  backfill: { days: 1, reason: msg("Ptengine 今天的数据还在增加。") },
  pitfalls: [
    { id: "one_dimension", text: msg("Run-Query 一次只能按一个维度分组：按来源、活动参数、落地页分开的来源每天取一次（日期取自返回的 time_range），天数多时调用次数多。") },
    { id: "profile_access", text: msg("Ptengine 的查询权限按站点逐个开通：没开通的站点连上、授权都成功，查出来也没有数，要请 Ptengine 客户经理开通。") },
    { id: "rates", text: msg("跳出率、平均访问时长按访问次数折算成次数再加总；Ptengine 返回的比例保留 4 位小数，合计和后台可能差 1% 左右。") },
    { id: "read_only", text: msg("Ptengine MCP 现在只开放读取（scope query:read），站内弹窗、A/B 测试、个性化这些还改不了；平台开放写类工具后在 MCP 连接里刷新工具清单就能绑成本体动作。") },
    { id: "profile_v5", text: msg("经导入的档案取数要求这个档案在 Ptengine 开通了新版数据（ptengineV5）：没开通时 Ptengine 回 PROFILE_NOT_AUTHORIZED，到 Ptengine 开通后再查。") },
  ],
  decisions: ["ptengine_goal"],
};
