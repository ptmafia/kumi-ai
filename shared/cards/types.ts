// 交互卡片的共享类型（docs/superpowers/specs/2026-10-08-interactive-ui-design.md §3.4–§3.7）。
// 服务端（show_card、来源核对、预览）与前端（卡片组件、确认卡）共用同一份。

import type { OntologyChangesData } from "../ontology/changes.ts";
import type { CardRowRole, HighlightRelation, IsoRange } from "../declared/index.ts";

/** show_card 能画的卡片类型（模型写的） */
export const SHOW_CARD_TYPES = ["kpi", "table", "chart", "compare", "checklist", "timeline", "diff", "meta_ad", "google_ad", "email", "channel_post"] as const;
/**
 * 服务端生成的卡片：工具结果直接带上，模型不能用 show_card 画。ontology_changes：本体变更清单（save_ontology / propose_ontology_changes，计划 M2-5）；
 * ontology_action：交给主管评审的本体动作（计划 P1 N4，只读：前后对比、集成预览、参数）
 */
export const SERVER_CARD_TYPES = ["ontology_changes", "ontology_action"] as const;
export const CARD_TYPES = [...SHOW_CARD_TYPES, ...SERVER_CARD_TYPES] as const;
export type CardType = (typeof CARD_TYPES)[number];

/** 能当「写操作预览」的组件（§3.7.1） */
export const PREVIEW_COMPONENTS = ["meta_ad", "google_ad", "email", "channel_post", "diff", "table"] as const;
export type PreviewComponent = (typeof PREVIEW_COMPONENTS)[number];

export const CALC_OPS = ["sum", "avg", "min", "max", "ratio", "diff", "pct_change", "share"] as const;
export type CalcOp = (typeof CALC_OPS)[number];

/** 引用：`<toolCallId>#<JSON Pointer>` */
export type RefValue = { $ref: string };
export type CalcValue = { $calc: { op: CalcOp; args: Value[] } };
/** 卡片里的「数据字段」：直接写的数字（或数字字符串）、引用、计算 */
export type Value = number | string | RefValue | CalcValue;
/** 表格 / 图表的行整体引用：按 map 从每一行取值 */
export type RowsRef = { $ref: string; map?: Record<string, string> };

/** 图片：资产库里的图片，或本会话工具结果 / 引用资产 / 附件里出现过的 https 地址 */
export type ImageRef = { assetId: string } | { url: string };
/** 核对后的图片：url 没在本会话出现过时 trusted=false，界面先不加载（点「显示图片」才加载） */
export type ResolvedImage = { assetId: string } | { url: string; trusted: boolean };

export const META_CTAS = [
  "LEARN_MORE",
  "SHOP_NOW",
  "SIGN_UP",
  "SUBSCRIBE",
  "CONTACT_US",
  "DOWNLOAD",
  "BOOK_TRAVEL",
  "GET_OFFER",
  "GET_QUOTE",
  "APPLY_NOW",
  "ORDER_NOW",
  "WATCH_MORE",
  "SEND_MESSAGE",
  "NO_BUTTON",
] as const;
export type MetaCta = (typeof META_CTAS)[number];

export type CardActionKind = "reply" | "save" | "review" | "open";
export type CardAction = {
  id: string;
  label: string;
  kind: CardActionKind;
  style?: "primary" | "default";
  requires?: "selection";
  target?: { assetId: string } | { url: string };
};

export type CardSource = { stepId: string; label?: string };

/**
 * 卡片上的结构声明（语言无关设计 3.1，WP5）：模型声明、服务端确定性核对，不按列名 / 行名 / 副标题的文字猜。
 * - 列（表格列、图表系列、指标卡一项）：`period` 这一列的数是哪段时间（照抄所引用计算的 period）；`field` 这一列显示结果里的哪个字段（按下标引用「columns + 行」结果时必填）。
 * - 行（表格 / 图表的行对象里的保留键）：`_date` 这一行是哪一天（YYYY-MM-DD）；`_role: "total"` 合计 / 汇总行。
 * - 卡片：`compare` 对比的是哪段时间（副标题里的「对比 …」由界面按它写）；`limit` 卡片要列几个（Top N）与 `limitQuote` 用户原话；
 *   `highlights` 卡片要强调的说法（只定义结构，核对在 WP7）。
 */
export type DeclaredColumn = { period?: IsoRange; field?: string };
/** 表格 / 图表行里的保留键（不是列） */
export const ROW_DATE_KEY = "_date";
export const ROW_ROLE_KEY = "_role";
export type CardHighlight = { rows: number[]; column?: string; relation: HighlightRelation; against?: { rows?: number[]; column?: string; value?: Value } };
export type { CardRowRole };

/** show_card 的参数（模型写的） */
export type CardSpec = {
  type: CardType;
  title: string;
  subtitle?: string;
  data: Record<string, unknown>;
  sources?: CardSource[];
  actions?: CardAction[];
  note?: string;
  /** 对比的是哪段时间（ISO）：副标题的「对比 …」由界面按它写，服务端核对卡片确实引用了这段时间的计算 */
  compare?: IsoRange;
  /** 卡片要列几个（Top N）：行数（不含 `_role: "total"`）要等于它 */
  limit?: number;
  /** 用户说 N 的原话片段（可选）：要在用户这轮的话里找得到 */
  limitQuote?: string;
  /** 卡片文字的语言（模型声明，BCP 47）：列名整个是本体中文叫法的，界面按它换成这种语言的叫法（真实复测 r15：西语卡片列名是中文） */
  lang?: string;
  /** 卡片要强调的说法（结构见 CardHighlight；核对在 WP7） */
  highlights?: CardHighlight[];
};

/** 渠道规则的一条提示：level=warn 超出建议值（卡片照样显示，标出来） */
export type ChannelWarning = {
  /** 字段路径，例如 headlines/3、subject */
  path: string;
  rule: ChannelRule;
  /** 上限（字符数或 Google 的计数宽度） */
  max?: number;
  /** 实际长度 */
  actual?: number;
};
export type ChannelRule =
  | "google_headline_length"
  | "google_description_length"
  | "google_path_length"
  | "meta_primary_text_length"
  | "meta_headline_length"
  | "meta_description_length"
  | "email_subject_length"
  | "email_preheader_length"
  | "email_unsubscribe_missing";

// ---- 核对后的卡片（details.card） ----------------------------------------------------------

export type KpiItem = {
  label: string;
  value: number | null;
  unit?: string;
  compare?: { value: number | null; label: string; period?: IsoRange };
  goodWhen?: "up" | "down";
  /** 服务端核对时标的：这一项（或它的对比值）引用的计算没取全——界面不显示涨跌方向，改写中性提示（真实复测 r14 P1-8） */
  incomplete?: true;
} & DeclaredColumn;
export type TableColumnType = "text" | "number" | "currency" | "percent" | "date" | "link";
export type TableColumn = {
  key: string;
  label: string;
  type: TableColumnType;
  priority?: 1 | 2 | 3;
  unit?: string;
  /** 服务端核对时标的：这张表要回答的数字列（排名依据那一列；两期对比的一对「前 / 后」列）——窄屏和名称列一起留着，不收进「更多」（真实复测 r14 P1-3） */
  focus?: true;
} & DeclaredColumn;
export type TableRow = Record<string, string | number | null>;
export type ChartKind = "line" | "bar" | "stacked_bar" | "donut";
export type CompareItem = { id: string; title: string; body: string; image?: ResolvedImage; meta?: { label: string; value: string }[]; tags?: string[] };
/** 清单条目；severity "ok" 是通过项（「通过」标签，不带采纳 / 忽略，不算可处理的条目） */
export type ChecklistItem = { id: string; text: string; detail?: string; severity?: "high" | "medium" | "low" | "ok" };

/** 清单里要人处理的条目（去掉通过项）：采纳 / 忽略、卡片动作、评审都只认这些 */
export const actionableChecklistItems = <T extends { severity?: unknown }>(items: readonly T[]): T[] => items.filter((i) => i.severity !== "ok");
export type TimelineItem = { id: string; start: string; end?: string; title: string; channel?: string; status?: string };
export type DiffRow = { label: string; before: number | string | null; after: number | string | null; unit?: string; /** 单选 / 多选属性的选项（显示选项名，不显示原始值；只在确认卡的预览里有） */ options?: { value: string; label: string }[] };

export type CardData = {
  kpi: { items: KpiItem[] };
  table: { columns: TableColumn[]; rows: TableRow[]; select?: "none" | "single" | "multi" };
  chart: { kind: ChartKind; x: { key: string; label: string; type: "category" | "time" }; series: ({ key: string; label: string; /** 这个系列自己的单位（和图表的 unit 不同时写，例如花费是金额、ROAS 是倍数）；量级差得多时它画在右轴上 */ unit?: string } & DeclaredColumn)[]; rows: TableRow[]; unit?: string };
  compare: { items: CompareItem[]; select?: "single" | "multi"; score?: "none" | "stars" };
  checklist: { items: ChecklistItem[] };
  timeline: { items: TimelineItem[] };
  diff: { rows: DiffRow[] };
  meta_ad: {
    pageName: string;
    pageAvatar?: ResolvedImage;
    placement: "feed" | "story";
    primaryText: string;
    headline?: string;
    description?: string;
    media: ResolvedImage[];
    cta: MetaCta;
    linkUrl: string;
    displayUrl?: string;
  };
  google_ad: {
    type: "responsive_search";
    headlines: string[];
    descriptions: string[];
    finalUrl: string;
    path1?: string;
    path2?: string;
    sitelinks?: { text: string; url: string; description1?: string; description2?: string }[];
  };
  email: { fromName: string; fromAddress: string; subject: string; preheader?: string; html?: string; text?: string; recipients?: number | null; sendAt?: string; /** 退订链接（地址或发送平台的占位符）：写了就不再提示「没有退订链接」 */ unsubscribeUrl?: string };
  channel_post: { platform: string; account: string; avatar?: ResolvedImage; text: string; media?: ResolvedImage[]; link?: string; scheduledAt?: string };
  ontology_changes: OntologyChangesData;
  ontology_action: OntologyActionCardData;
};

/**
 * 交给评审的本体动作（server/ontology/action-review.ts 生成；评审单与会话里只读显示）。
 * 评审人只能通过或退回：args 是评审时定下的参数，通过后服务端以发起人的身份按它重新检查、再执行。
 */
export type OntologyActionCardData = {
  /** 动作所在的本体；ids = 计划时用的运行时（Agent 绑定的本体） */
  ontologyId: string;
  ids: string[];
  /** 动作全名与标题 */
  action: string;
  title: string;
  /** 作用的对象名（用户内容）：卡片标题「动作「对象」」在界面上按界面语言重拼（N9a-2） */
  objectTitle?: string;
  args: { object?: string; toIds?: string[]; params?: Record<string, unknown> };
  /** 和确认卡同一份预览（前后对比、集成预览、data.ontologyAction），只读 */
  preview: PreviewView;
  /** 本体作者写的评审原因（review.note）与解析出的评审人 */
  review: { note: string; reviewers: { id: string; name: string }[] };
  /** 谁发起的：agent / automation:<id> / app:<ref> */
  via: string;
  agentId?: string;
  /** 评审时的计划指纹：通过后重新计划，不一致就不执行 */
  fingerprint: string;
};

export type ResolvedCard<T extends CardType = CardType> = {
  type: T;
  title: string;
  /** 引用的编号抄错了、服务端按期间自动对正过（真实复测 r10 q10；审计用：from → to） */
  realigned?: { from: string; to: string; label?: string; why: "period" | "only" }[];
  subtitle?: string;
  /** 声明的对比期间：界面在副标题后面写「对比 10/5–10/11」 */
  compare?: IsoRange;
  /** 声明的 Top N */
  limit?: number;
  /** 声明的强调说法（WP7 核对） */
  highlights?: CardHighlight[];
  data: CardData[T];
  /** 出处：模型写的 sources 加上 $ref 引用到的步骤，带上工具的显示名 */
  sources: CardSourceInfo[];
  actions: CardAction[];
  note?: string;
  warnings: ChannelWarning[];
  /** 引用到没取全的日子的格子（路径 data/rows/i/key → 只取到一部分 / 没取到）：不是「没有出处」，界面写字不写数 */
  gaps?: Record<string, "partial" | "missing">;
};

/**
 * 本体指标的出处（compute_metric 的结果，计划 M1-8）：卡片底部「来源：」按界面语言写「ROAS（平台口径）· 平台口径 v1 · 实时 · 含 Meta、Google Ads」
 * （shared/ontology/labels.ts metricSourceLabel），悬停看口径一句话；截断、多币种时卡片上提示。字段与 compute_metric 的 provenance 对应。
 */
export type CardSourceMetric = {
  name: string;
  title: string;
  perspective: "ours" | "platform";
  version: number;
  /** "core" 或场景标识 */
  scope: string;
  /** 指标所在的本体资产 id（卡片上点出处打开只读的指标抽屉；旧卡片没有） */
  ontologyId?: string;
  /** 算这个数时本体的版本（卡片上点出处时按它取当时的口径；旧卡片没有） */
  ontologyV?: number;
  scenarioTitle?: string;
  variantLabel?: string;
  mode: "live" | "stored";
  /** 读的是同步到 Kumi 的来源数据（S 按需同步）：出处写「已同步 · 含 X」 */
  synced?: true;
  /** 同步数据还没覆盖整段（回填中，或同步窗口晚于期间起点）：只含 from 以后的数据，卡片下面写明 */
  syncPartial?: { from: string; backfilling: boolean; /** 回填预计还要多久（秒） */ etaSeconds?: number; /** 实际算的期间（只算了都覆盖到的那段） */ to?: string; /** 问的是按月 / 周，已同步的不到两个整段，先按细一级给 */ grainFrom?: "month" | "week"; /** 实际按什么给的 */ grainTo?: "week" | "day" };
  /** 界面用（不来自服务端）：回填完以后，这张是更早给的部分结果（后面的回答有完整结果） */
  syncSuperseded?: { from: string; to?: string };
  /** 按订单归因：没对上广告活动的订单笔数与金额、同名对上多个的笔数（卡片下面写明） */
  attribution?: { unmatched: number; ambiguous: number; unmatchedAmount?: number; share?: number; currency?: string; type: string; target: string };
  asOf?: number;
  fetchedAt?: number;
  /** 实际取到数据的来源（显示名） */
  platforms: string[];
  /** 跨平台的口径每一边用了哪些量、来自哪里（P 流）：来源行写「已同步：花费、点击来自 Meta；活动访问次数来自 Ptengine」 */
  parts?: { what: string[]; platforms: string[] }[];
  /** 算的时候公共本体还是没确认的默认口径（先答后建）：出处写「默认口径」；确认后界面不再写 */
  defaultBasis?: true;
  /** 认证（T 可信与可控）：谁、何时认证为团队口径（compute_metric 只给界面的 details）；by 是显示名，null = 系统 / 已离开的成员 */
  certified?: { by: string | null; left?: true; at: number; /** 认证人 id（是自己时写「你」） */ id?: string };
  /** 口径一句话 */
  summary?: string;
  /** 实时查询有上限，数据不全 */
  truncated?: boolean;
  /** 结果里有多个币种（按币种分行，没有跨币种合计） */
  currencies?: string[];
  /** 英文 / 日文提问时指标名的译名（compute_metric 结果的 display）：界面是这个语言时「来源」写它（2026-10-14 走查：来源行指标名没翻译） */
  display?: { title: string; lang: "en" | "ja" };
  /** 「怎么算的」：口径算法、范围（期间、时区、分组、筛选）、数据（取全了没有、取到多少）与结果行（feat/trust-explain；旧卡片没有） */
  explain?: import("../ontology/trust.ts").MetricExplain;
};
/** 卡片的一个出处。platformReported：卡片上标了自有口径指标名的数字，引用的却是平台自报的字段（不是 compute_metric）——底部加「平台口径」 */
export type CardSourceInfo = {
  stepId: string;
  label: string;
  metric?: CardSourceMetric;
  platformReported?: true;
  /** 卡片只引用了这次结果的这几行（rows/N）：没取全的提示、「怎么算的」按这几行写（真实复测 r5 q8）。引用了合计 / 整个 rows 时没有 */
  refRows?: number[];
};

export type CardVerification = {
  status: "verified" | "degraded" | "no_numbers";
  /** 核对了几个数字 */
  checked: number;
  /** 没核对上的数字的路径（data.items/0/value 这种写法） */
  unverified: string[];
  /** 写了但找不到 / 不能当出处的 stepId */
  invalidSources: string[];
  /**
   * 指标口径一致（评估指标 metric_consistency，绑了本体的运行才有）：标签对上本体指标名称 / 同义词的数字有几个（labeled），
   * 其中引用了同一指标 compute_metric 结果的有几个（consistent）
   */
  metricConsistency?: { labeled: number; consistent: number };
};

/** show_card 工具结果的 details */
export type CardDetails = { kind: "card"; v: 1; card: ResolvedCard; verification: CardVerification };

// ---- 先预览后确认（§3.7） ------------------------------------------------------------------

export type PreviewImpactFormat = "count" | "currency" | "percent" | "datetime" | "text";
export type PreviewSpec = {
  component: PreviewComponent;
  /** 组件字段 ← 参数的 JSON Pointer（以 / 开头）、lookup:<id>#<pointer>，或常量（不以 / 开头的字符串、数字、布尔） */
  fields: Record<string, unknown>;
  lookups?: { id: string; action: string; input?: Record<string, unknown> }[];
  impact?: { label: string; value: string; format?: PreviewImpactFormat }[];
  editable?: string[];
};

/** 确认卡上的预览（存进 actions.preview，随 approval_required 发）。review：发起评审（start_review）的确认卡，不是渠道组件 */
/** 发布应用（publish_app）确认卡的数据（server/engine/apps/publish-preview.ts 生成，src/features/conversation/approvalSummary.ts 按它写「新建」/「更新已有应用「X」」） */
export type AppPublishPreviewData = {
  mode: "create" | "update";
  /** 发布后的显示名 */
  title: string;
  /** 地址标识 */
  address: string;
  /** 发布后的版本号 */
  version: number;
  /** 更新时：被更新的应用现在的名字与版本 */
  current?: { id: string; name: string; version: number };
  /** 更新别人的应用时：作者的名字 */
  owner?: string;
  /** 工作空间里另一个你看得到的应用也叫这个名字（不拦，只提醒） */
  sameName?: string;
  visibility: "private" | "workspace" | "folder";
};

/**
 * 保存 Agent（Kumi 的「新建 Agent」搭建，save_agent）确认卡的数据（server/engine/agent-build-tools.ts agentSavePreview 生成，
 * src/features/conversation/approvalSummary.ts 写成摘要）：引用的能力都换成名字，确认方式是按工作空间上限收紧后的值。
 */
export type AgentSavePreviewData = {
  mode: "create" | "update";
  name: string;
  /** 更新时：现在的名字（改名时与 name 不同） */
  currentName?: string;
  description: string;
  instructions: string;
  /** 模型连接名（· 档位）；没有可用模型时空串 */
  model: string;
  /** 技能 / 工具 / MCP / 系统集成 / 本体 / 子 Agent 的名字 */
  capabilities: { skills: string[]; tools: string[]; mcps: string[]; integrations: string[]; ontologies: string[]; agents: string[] };
  approval: "ask" | "sandbox" | "solo";
  /** 要的确认方式比工作空间上限宽：按上限保存（approval 已是收紧后的值） */
  capped?: boolean;
  visibility: "workspace" | "private";
  /** 保存后直接发布（发布了才能 @ 它、被 Kumi 委派） */
  publish: boolean;
  /** 工作空间里另一个你看得到的 Agent 也叫这个名字（不拦，只提醒） */
  sameName?: boolean;
};

/** 给 Agent 打开本体动作（enable_ontology_action）确认卡的数据：「给『投放分析』打开『暂停广告活动』」 */
export type OntologyEnableActionData = { agentName: string; actionTitle: string; action: string };

/** 本体动作确认卡上的一条提醒（见 OntologyActionPreviewData.warnings） */
export type OntologyActionWarning = { message: string; params?: Record<string, string | number>; author?: boolean };

/** 本体动作（onto_*）确认卡的 data.ontologyAction（server/ontology/action-preview.ts 生成，src/features/cards/PreviewPanel.tsx 渲染） */
export type OntologyActionPreviewData = {
  name: string;
  title: string;
  op: "create" | "update" | "delete" | "link" | "unlink";
  typeTitle: string;
  object: { _oid: string; title: string } | null;
  link?: { name: string; title: string };
  linksAdded: { oid: string; title: string }[];
  linksRemoved: { oid: string; title: string }[];
  /**
   * 提醒：author = 违反的 warn 验证规则（本体作者写的说明，界面原样插值显示）；
   * 其余是 Kumi 自己的提醒（10 分钟内结果不明、上次被拒……）：message 是源文案、params 插值，前端按界面语言翻译
   */
  warnings: OntologyActionWarning[];
  /** approval.when 为真：必须由人确认的原因（本体作者写的） */
  forcedNote?: string;
  /** 集成动作（P1 N3）：经哪个集成改哪个平台；确认卡写「会改 Meta 里的设置」，每次都要人确认 */
  integration?: { platform: string; name: string; standard: string };
  /** 前置条件（表达式，界面用 shared/ontology/action-readable.ts 写成句子，不直接显示）与句子要用的属性标题 */
  preconditions?: string[];
  props?: { name: string; title: string; type: string; options?: { value: string; label?: string }[] }[];
  /** 定义要求先请别人评审（P1 N4），但没有别的评审人：改为本人确认；值是本体作者写的评审原因 */
  selfReview?: string;
  /**
   * 批量（一次对多个对象做同样的事，工具参数 objects）：要做的对象（名字 + 编号尾号，可以取消勾选）、跳过的（不满足前置条件，
   * 例如已经暂停的）与原因（message 是源文案、params 插值，前端按界面语言翻译）。确认卡只出一张：「暂停 13 个」
   */
  batch?: {
    objects: {
      oid: string;
      title: string;
      tail?: string;
      /** 同名对象的区分说法（状态、预算……，与排名卡上的后缀同一套；真实复测 r15 P0） */
      distinct?: string;
      /** 不在本会话刚给过的名单里、只是和名单里某一行同名（提醒写在 warnings 里） */
      offList?: true;
      /** 这次取不到它现在的状态：照样列出、由人确认（真实复测 r14 P0-3） */ unknown?: true;
    }[]; skipped: { oid: string; title: string; message: string; params?: Record<string, string | number> }[] };
};

/** save_benchmark_questions 的确认卡（只有会删掉已有的题时才要确认）：加几道、改几道、会删掉哪些、保存后一共几道 */
export type BenchmarkSavePreviewData = { ontologyName: string; added: number; updated: number; removed: string[]; total: number };

export type PreviewView = {
  /** review：发起评审（start_review）；app_publish：发布应用（publish_app，确认卡写成一段摘要，src/features/conversation/approvalSummary.ts）；
   *  ontology_changes：本体变更清单（save_ontology / propose_ontology_changes，data 是 OntologyChangesData，可以逐条取消勾选、改名称和说明）；
   *  ontology_enable_action：给 Agent 打开本体动作（enable_ontology_action，data 是 OntologyEnableActionData，确认卡只有一句话，没有面板）；
   *  ontology_rule：自动规则（create_rule / update_rule / pause_rule，data 是 shared/ontology/rules.ts 的 RulePreviewData：一句话、试跑、现在符合的、费用与来源）；
   *  integration_save：保存系统集成（save_integration，data 是 IntegrationSavePreviewData：新建 / 更新、动作的增删改名与被删动作的使用方，确认卡写成摘要）；
   *  benchmark_save：保存基准问题时要删掉已有的题（save_benchmark_questions，data 是 BenchmarkSavePreviewData，确认卡写「会删掉 N 道」）；
   *  ontology_publish：在会话里发布本体（publish_ontology，data 是 server/ontology/checks.ts 的 OntologyPublishPreviewData，面板按它现取发布检查）；
   *  automation：按时间的自动化（create_automation / update_automation，data 是 shared/automations.ts 的 AutomationCardData）；
   *  external_signals：接入 / 采集外部信号（setup_external_signals / collect_external_signals，data 是 server/ontology/signals/tools.ts 的 ExternalSignalsCardData：
   *  会访问的外部来源、地区、关键词；没有面板，确认卡写成摘要）；
   *  ui_config：修改界面（update_ui_config，data 是 shared/ui-config.ts 的 UiConfigCardData：侧栏与首页「今天」的迷你前后对比）；
   *  ontology_sync：把数据同步到 Kumi（sync_data，data 是 shared/ontology/sync-card.ts 的 SyncCardData：同步什么、回填多久、条数与容量、之后怎么更新）；
 *  learn：学一下（save_learnings，data 是 shared/learn.ts 的 LearnCardData：学到的 N 条，勾选框改参数 skip）；
 *  module_publish：发布 / 暂停 / 恢复表单或落地页（module_publish，data 是 server/modules/tools.ts 的 { assetId, module, name, action, note?, url?, summary, blocking }）；
 *  domain_add：添加客户自定义域名（domain_add，data 是 shared/domains/agent-card.ts 的 DomainAddPreviewData：主机名、档案、两条 DNS 记录、Ptengine 登记情况）；
 *  abtest_publish：发布 A/B 测试（abtest_publish，data 是 shared/abtests/publish.ts 的 AbPublishPlan：改了哪几块、并集重新发布、档案、比例、目标、提醒；与界面的发布对话框同一份）；
 *  abtest_promote / abtest_keep_original / abtest_delete：推全版本 B / 保留原版并结束 / 删除测试（data 是 shared/abtests/promote.ts 的 AbPromotePlan / AbKeepPlan / AbDeletePlan；与界面的对话框同一份）；
 *  onsite_publish / onsite_update / onsite_stop：发布 / 更新投放 / 停止站内触达（data 是 shared/onsite/publish.ts 的 OnsitePlan：形式 + 一句文案、人群、页面、时机、频次、排期、档案、配额；
 *  批量列 N 条；更新只列改动、人群 / 页面高亮；与编辑页的对话框同一份）；
 *  onsite_job / onsite_delete：停在某一步失败后接着做 / 放弃、删除草稿或已停止的站内触达（同一个 OnsitePlan，action retry / discard / delete，正文是 facts）；
 *  onsite_ab_end：结束站内触达的可选 A/B、留下一版继续投放（Task 32；同一个 OnsitePlan，action end_ab，正文同更新投放卡：改了什么 + 判胜结论与结论记不记） */
  component: PreviewComponent | "review" | "app_publish" | "ontology_changes" | "ontology_enable_action" | "ontology_rule" | "integration_save" | "benchmark_save" | "ontology_publish" | "automation" | "agent_save" | "external_signals" | "ui_config" | "ontology_sync" | "learn" | "module_publish" | "domain_add" | "abtest_publish" | "abtest_traffic" | "abtest_stop" | "abtest_promote" | "abtest_keep_original" | "abtest_delete" | "onsite_publish" | "onsite_update" | "onsite_stop" | "onsite_job" | "onsite_delete" | "onsite_ab_end";
  data: Record<string, unknown>;
  impact: { label: string; value: unknown; format?: PreviewImpactFormat; failed?: boolean }[];
  editable: string[];
  /** 动作参数的 JSON Schema（修改后执行时校验用） */
  schema: Record<string, unknown>;
  /** 组件字段 ← 参数路径（界面把可编辑的字段映射回参数） */
  fields: Record<string, string>;
  warnings: ChannelWarning[];
  lookupErrors?: string[];
};
