/**
 * 模型声明字段规范（设计 3.1）：字段的取值都是封闭集合或可核对的值（枚举、ID、ISO 日期、$ref 指针、用户原话片段），
 * 服务端只做确定性核对；缺了必要声明就由工具退回原因码 + 一句给模型的修正说明。
 * 「没声明」绝不能被当成「否」用于别的决定。各工作包把字段接进自己的工具参数 / 卡片 / 表单 schema，取值从这里引用。
 */
import type { DateRange } from "../ontology/time.ts";
import type { PeriodPreset } from "../ontology/time.ts";

/** 退回原因码 */
export const DECLARED_ERROR_CODES = ["missing", "enum", "iso", "range", "quote_not_found", "ref_unresolved", "mismatch"] as const;
export type DeclaredErrorCode = (typeof DECLARED_ERROR_CODES)[number];
/** 一项声明没通过：field 是字段路径（`period.from`、`needs[0].userQuote`），hint 是给模型的一句英文修正说明 */
export type DeclaredError = { code: DeclaredErrorCode; field: string; hint: string };

/** ISO 日期区间（YYYY-MM-DD，含两端） */
export type IsoRange = DateRange;

/** compute_metric / query_objects 的期间性质：日历周 / 月，还是滚动 N 天（WP8，#59） */
export const PERIOD_KINDS = ["calendar", "rolling"] as const;
export type PeriodKind = (typeof PERIOD_KINDS)[number];
/** 期间是用户说的还是默认的（WP8，#113） */
export const PERIOD_SOURCES = ["user", "default"] as const;
export type PeriodSource = (typeof PERIOD_SOURCES)[number];

/** 同名候选：只要一个还是所有变体（WP8，#29） */
export const SCOPES = ["single", "all_variants"] as const;
export type Scope = (typeof SCOPES)[number];
/** 比率指标只取分子 / 分母（WP8，#81） */
export const METRIC_PARTS = ["numerator", "denominator"] as const;
export type MetricPart = (typeof METRIC_PARTS)[number];
/** 口径出处：来自用户给的资产（WP8 / WP9，#78） */
export const BASIS_SOURCES = ["asset"] as const;
export type BasisSource = (typeof BASIS_SOURCES)[number];

/** 阈值比较（排名 / 计数的 threshold、calc 的 count_where；WP7 / WP8，#16 #82 #128） */
export const THRESHOLD_CMPS = ["gt", "gte", "lt", "lte", "eq"] as const;
export type ThresholdCmp = (typeof THRESHOLD_CMPS)[number];
export type Threshold = { cmp: ThresholdCmp; value: number };

/** ask_user 选项的角色 x-kumi-option-role（WP10，#20 #55 #63 #87） */
export const OPTION_ROLES = ["combo", "none", "other", "exclude", "new_scenario", "existing_scenario"] as const;
export type OptionRole = (typeof OPTION_ROLES)[number];

/**
 * 分群的时间窗 window（WP10，#64）：分群定义里已有的 window（metric() 不写期间时用的期间预设），再加 "cumulative"（全部时间累计）。
 * 服务端核对 window 和 where 一致：说了期间，条件里就要有按期间算的 metric() / daysInRow()；沿关系的 sum / count 是累计，要声明 "cumulative"。
 */
export const SEGMENT_CUMULATIVE = "cumulative";
export type SegmentWindow = PeriodPreset | typeof SEGMENT_CUMULATIVE;

/**
 * 上传列的角色（WP11，#34 #66 #67 #86 #153）：identifier 区分每一行的编号 / title 每一行的名字 / event_time 每一行发生的时间 /
 * measure 可以加总的数 / dimension 分组用的类别（数字写的类别也不加总）。服务端按值核对：identifier 整列唯一、没有空；
 * event_time 读得成日期；measure 读得成数。
 */
export const COLUMN_ROLES = ["identifier", "title", "event_time", "measure", "dimension"] as const;
export type ColumnRole = (typeof COLUMN_ROLES)[number];
/** 一列是某一个周期的数（「本周发言数」）：周期多长（WP11，#66 #67） */
export const PERIOD_GRAINS = ["day", "week", "month"] as const;
export type PeriodGrain = (typeof PERIOD_GRAINS)[number];
/** 从数据长出的类型：每一行是长期存在的东西，还是发生过的一件事（WP11，#86） */
export const TYPE_KINDS = ["entity", "event"] as const;
export type TypeKind = (typeof TYPE_KINDS)[number];
/** 模型可以声明的个人信息等级（WP3；只升不降。服务端另有「未判定」状态，不由模型声明） */
export const DECLARED_PII_LEVELS = ["none", "contact", "identity", "sensitive"] as const;
export type DeclaredPiiLevel = (typeof DECLARED_PII_LEVELS)[number];

/** 记忆的结构（WP4，#7 #47 #96） */
export const MEMORY_KINDS = ["preference", "definition", "format_rule", "fact"] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];
/**
 * 任一为真就拒绝写入。reply_language、accepted_choice 只由后台整理声明（真实复测 r14：「用户期望用 X 语回答」「用户接受只比有转化价值的活动」
 * 这类记忆互相矛盾、反过来改了口径）；没写按 false（remember 工具不声明这两个）
 */
export type MemoryFlags = { secret: boolean; others_pii: boolean; business_number: boolean; one_off: boolean; reply_language?: boolean; accepted_choice?: boolean };

/** show_card 表格 / 图表行的角色 `_role`（WP5，#31）：合计 / 汇总行（只有它能引用结果的 total） */
export const CARD_ROW_ROLES = ["total"] as const;
export type CardRowRole = (typeof CARD_ROW_ROLES)[number];
/** show_card 的 highlights[].relation（WP5 只定义 schema；对照数据的核对在 WP7，#36 #37） */
export const HIGHLIGHT_RELATIONS = ["highest", "lowest", "above", "below", "equal", "increase", "decrease", "only"] as const;
export type HighlightRelation = (typeof HIGHLIGHT_RELATIONS)[number];

/** 用户原话片段至少几个字素（设计 3.1「userQuote 匹配」第 2 条） */
export const MIN_QUOTE_GRAPHEMES = 2;
