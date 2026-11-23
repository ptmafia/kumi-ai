/**
 * 本体（docs/superpowers/specs/2026-10-10-ontology-design.md §1；计划 §A）：前后端共用的类型。
 * 不引用 server/。校验在 schema.ts（zod）与 validate.ts，差异在 diff.ts，分类在 classify.ts。
 */
import type { ColumnType, SelectOption, FilterOp } from "../tables.ts";
import type { Params } from "../i18n/index.ts";
import type { PeriodPreset } from "./time.ts";
import type { GapKind } from "./gaps.ts";
import type { ContextSpec } from "./context.ts";

export type { SelectOption, FilterOp };

// ── A.1 基础 ──

/** 类型、属性、关系、指标、动作名 */
export const ONTO_NAME = /^[a-z][a-z0-9_]{0,39}$/;
/** 场景标识；场景里的名字自动带「slug.」前缀 */
export const SCENARIO_SLUG = /^[a-z][a-z0-9_]{1,23}$/;
export type Layer = "core" | "scenario";
export const EXTRA_PROPERTY_TYPES = ["phone", "identifier"] as const;
export type PropertyType = ColumnType | (typeof EXTRA_PROPERTY_TYPES)[number];
export const PII_LEVELS = ["none", "contact", "personal", "sensitive"] as const;
/** sensitive 发布拒绝 */
export type PiiLevel = (typeof PII_LEVELS)[number];
export type ObjectKind = "entity" | "event";
/** source 只能在公共本体 */
export type Origin = "source" | "native";
/** P0：source 只能 live */
export type Storage = "live" | "stored";
export const TEXT_SLOTS = ["t1", "t2", "t3", "t4", "t5", "t6"] as const;
export const NUMBER_SLOTS = ["n1", "n2", "n3", "n4"] as const;
export const DATE_SLOTS = ["d1", "d2"] as const;
export const UNIQUE_SLOTS = ["u1", "u2"] as const;
export type UniqueSlot = (typeof UNIQUE_SLOTS)[number];
export type Slot = (typeof TEXT_SLOTS)[number] | (typeof NUMBER_SLOTS)[number] | (typeof DATE_SLOTS)[number] | UniqueSlot;
export const SYSTEM_PROPS = ["_oid", "_key", "_type", "_origin", "_createdAt", "_updatedAt", "_sourceUpdatedAt", "_syncedAt", "_version", "_deletedAt"] as const;
export type SystemProp = (typeof SYSTEM_PROPS)[number];
/** native 类型的主键可以写 ["_auto"]：服务端生成 uuid */
export const AUTO_KEY = "_auto";

// ── A.2 对象类型与属性 ──

export type Transitions = {
  /** 状态 → 允许去的状态 */
  allowed: Record<string, string[]>;
  /** check 用表达式（expr.ts） */
  guards?: { to: string; check: string; message: string }[];
};

export type PropertyDef = {
  name: string;
  title: string;
  description?: string;
  synonyms?: string[];
  type: PropertyType;
  required?: boolean;
  unique?: boolean;
  index?: boolean;
  maxLength?: number;
  options?: SelectOption[];
  currency?: string;
  min?: number;
  max?: number;
  /** 只允许 RE2 子集，≤200 字符 */
  pattern?: string;
  pii?: PiiLevel;
  exposeToAgent?: boolean;
  renamedFrom?: string;
  /** 只能写在 single_select 上 */
  transitions?: Transitions;
  /** 去掉属性 = 停用，由服务端写入 */
  retired?: boolean;
  /** 发布时由服务端分配，只读（slots.ts） */
  slot?: Slot;
};

export type ObjectTypeDef = {
  /** 场景类型存全名「promo.target」 */
  name: string;
  title: string;
  synonyms?: string[];
  description?: string;
  kind: ObjectKind;
  origin: Origin;
  /** 1–3 个属性；native 类型可以用 ["_auto"] */
  primaryKey: string[];
  titleProperty: string;
  /** event 必填，固定占 d1 */
  timeProperty?: string | null;
  properties: PropertyDef[];
  /** 组合唯一，最多 2 组 → u1 / u2（与属性上的 unique 合计） */
  uniques?: string[][];
  /** 与 uniques 一一对应的唯一槽位；发布时由服务端分配，只读（slots.ts） */
  uniqueSlots?: (UniqueSlot | null)[];
  /** 只有 origin=source 才有 */
  sources?: SourceBinding[];
  storage: Storage;
  erasure?: "delete" | "detach";
  renamedFrom?: string;
  retired?: boolean;
  /** 负责人怎么定（P1 计划 §A.2；server/ontology/owners.ts 的 ownerOf） */
  owner?: OwnerDef;
  /** 背景信息（shared/ontology/context.ts）：团队维护的定性信息，Kumi 解释「为什么」、给建议时按时间、关联、来源引用 */
  context?: ContextSpec;
};

// ── P1 §A.2 负责人 ──

/** 按规则指定负责人：复用分组规则的匹配；user 是成员 id */
export type OwnerRuleDef = { match: GroupingRuleDef["match"]; user: string };
/**
 * 取值顺序：onto_owners 手动指定 → property → byName → from → rules（按顺序第一个命中）→ null。
 * from 写 "link.<关系名>.owner"：只走一跳、many_to_one。
 */
export type OwnerDef = {
  /** 本类型的 user 属性 */
  property?: string;
  /** 本类型的文本属性（店长、对接人）：值是工作空间成员的姓名或邮箱时归给那位成员（不分大小写；对不上或重名就看下一种取法） */
  byName?: string;
  from?: string;
  rules?: OwnerRuleDef[];
};
/** OwnerDef.from 的写法 */
export const OWNER_FROM = /^link\.([a-z][a-z0-9_.]{0,80})\.owner$/;

// ── A.3 来源绑定 ──

/**
 * 属性取值：JSON Pointer（"/id"）、常量、或带少量变换的取值。
 * input 里的模板只能引用：{{setting.<k>}} {{range.from}} {{range.to}} {{object.<p>}} {{params.<p>}} {{page.size}}
 */
export type MapExpr =
  | string
  | { const: unknown }
  | {
      path: string;
      lower?: true;
      trim?: true;
      scale?: number;
      split?: { sep: string; index: number };
      parseDate?: "iso" | "ymd" | "unix_s" | "unix_ms";
      /** 取第一个分组 */
      regex?: string;
      /** where 的值可以是 {{setting.x}} */
      find?: { where: Record<string, string>; path: string };
      /** 再乘以同一条记录里另一个字段的数（JSON Pointer），例如「跳出率 × 访问次数 = 跳出的访问」，比例按访问加权才能合计 */
      times?: string;
      default?: unknown;
    };

export type PageSpec = {
  style: "cursor" | "page" | "offset" | "link_header" | "none";
  /** 指向 input 的 JSON Pointer，例如 "/after" 或 "/variables/after" */
  param: string;
  /** 指向响应：下一个游标或页码 */
  next?: string;
  /** 指向响应：有值（布尔 true 或非空）才继续 */
  hasNext?: string;
  /** offset 用：总数 */
  total?: string;
  size?: { param: string; value: number };
};

/**
 * 条件下推：把 where 里这个属性的条件写进调用参数（template 里用 {{value}}）。
 * 有 each / join / quote 时按「搜索语法」拼：每个值先按 each 写（默认就是值本身；quote 时加引号并转义），再用 join 连起来（默认「,」），
 * 最后放进 template 的 {{value}}（例如 Shopify 的 product_ids:1,2、handle:a,b、(id:1 OR id:2)）；append：和这个参数里已有的条件并列（AND，空格隔开）。
 * lookup：条件写的是关联对象的另一个属性（款式按商品链接名筛），先按它查出关联对象（lookup.type 按 lookup.by 筛），
 * 取它们的 lookup.take 再下推（款式按商品编号查）；一个也没查到时下推一个不会命中的值。
 */
export type PushDown = {
  property: string;
  ops: FilterOp[];
  param: string;
  template?: string;
  each?: string;
  join?: string;
  quote?: boolean;
  append?: boolean;
  lookup?: { type: string; by: string; take: string };
};

export const PLATFORMS = ["meta", "google_ads", "shopify", "ga4", "ptengine", "hubspot", "unknown"] as const;
export type Platform = (typeof PLATFORMS)[number];

export type SourceBinding = {
  id: string;
  /** 用户集成的 slug */
  integration: string;
  /** 标准读动作名（standard-actions.ts） */
  action: string;
  input: Record<string, unknown>;
  /** JSON Pointer 指向记录数组 */
  items: string;
  /** 属性名 → 取值 */
  map: Record<string, MapExpr>;
  page?: PageSpec;
  rangeChunkDays?: number;
  filters?: PushDown[];
  pack?: { platform: Platform; version: string };
  /** P1 才用，P0 只做校验后原样保存 */
  incremental?: unknown;
  deletes?: "full_scan" | "flag" | "none";
};

// ── A.4 关系、验证规则、AI 指令（guidance）、分组规则 ──

export type Cardinality = "one_to_one" | "one_to_many" | "many_to_one" | "many_to_many";
export type LinkBasis = "foreign_key" | "id_rule" | "manual";

export type LinkDef = {
  name: string;
  from: string;
  to: string;
  title: string;
  inverseTitle: string;
  cardinality: Cardinality;
  basis: LinkBasis;
  /** to 必须等于目标主键 */
  foreignKey?: { from: string[]; to: string[] };
  /** id_rule：P0 只起草，不执行 */
  rule?: string;
  required?: boolean;
  description?: string;
};

/**
 * title：给人看的名字（可选；没有时界面显示「（未命名验证规则）」）；triggers：用户的话里出现这些词时，工具结果带上这条验证规则（P1 §A.7）。
 * excludeFromStats：这条规则的本意是「这些数据不算进统计」（结构标记，任何语言由写规则的模型声明；审计 #41）——验证规则只在录入时检查，
 * 作用类型上要有带筛选的度量才真的排除，没有就退回保存、规则页写明实际行为（shared/ontology/constraint-claims.ts）
 */
export type ConstraintDef = { name: string; title?: string; on: string; check: string; severity: "error" | "warn"; message: string; description?: string; triggers?: string[]; excludeFromStats?: boolean };
/** text ≤ 1000；metric：挂在指标上；triggers：用户的话里出现这些词时，工具结果带上这条说明（P1 §A.7）；
 *  from / to：说明管的时段（ISO 日期，例如大促 2026-11-01 至 2026-11-11；审计 #101）——取数的期间和它重叠时随结果给出、大促时段进背景，
 *  不再从说明文字里认日期；
 *  legacy = 读取时从旧写法的验证规则转来、还没处理（发布检查提示，不挡发布；shared/ontology/upgrade.ts） */
export type GuidanceDef = { name: string; text: string; on?: string; metric?: string; triggers?: string[]; from?: string; to?: string; legacy?: boolean };
/** 触发词：每条说明 / 验证规则最多几个、每个最多几个字；一次工具结果最多带几条 notes */
export const TRIGGERS_MAX = 8;
export const TRIGGER_LEN_MAX = 20;
export const NOTES_MAX = 5;

/** 分组规则：营销活动 ← 广告活动 */
export type GroupingRuleDef = {
  name: string;
  /** 给人看的名字（「双 11 的广告活动」）：确认卡、待处理、规则列表显示它，不露出 name 这种标识 */
  title?: string;
  /** 一条 manual 关系 */
  link: string;
  target: { type: string; key: string };
  match: { property: string; prefix?: string; regex?: string; where?: string };
};

/** P0 原样保存、评审，不执行（设计 §2.3） */
export type IdentityRuleDef = Record<string, unknown>;

// ── A.5 度量、指标、动作 ──

export const AGGS = ["sum", "count", "count_distinct", "min", "max", "avg"] as const;
export type MeasureDef = {
  name: string;
  on: string;
  agg: (typeof AGGS)[number];
  property?: string;
  filter?: string;
  time?: string;
  title: string;
  /** 业务说明（可选） */
  description?: string;
};

export type Grain = "day" | "week" | "month";

export type MetricDef = {
  name: string;
  title: string;
  synonyms?: string[];
  description: string;
  type: "simple" | "ratio" | "derived";
  measure?: string;
  numerator?: string;
  denominator?: string;
  /** ratio 的结果再乘这个数（例如每千次阅读成本：成本 ÷ 阅读 × 1000） */
  multiplier?: number;
  /** derived 只能引用指标名 */
  expr?: string;
  /** "platform" | "campaign" | "campaign.platform" | "marketing_initiative" | "date" */
  dimensions: string[];
  grains: Grain[];
  timezone: string;
  currency?: string;
  perspective: "ours" | "platform";
  counterpart?: string;
  format: "number" | "currency" | "percent" | "ratio";
  /** P0：有这一项的指标 = 暂不可算（需要落盘） */
  attribution?: Record<string, unknown>;
  variantOf?: string;
  variantLabel?: string;
  reason?: string;
  /** 场景口径覆盖公共指标，必须写 reason */
  overrides?: string;
  /** 平台回补窗口：最近这么多天的数之后还会变（0 = 不回补；审计 #124，lint 只看这个字段，不看说明文字） */
  restatementDays?: number;
  /** 发布时由服务端维护（version.ts） */
  version?: number;
  /** 发布时由服务端算 */
  availability?: { live: boolean; reason?: string };
  /**
   * 认证（T 可信与可控）：谁、何时把这个口径定为团队口径。发布时由服务端维护（version.ts certifyMetrics）：
   * 人发布（publish / rollback）时口径新增或变了的记发布人；没变的沿用；默认本体、自动应用不记。草稿里写的不信
   */
  certified?: { by: string; at: number };
};
/** 场景复用公共指标 */
export type MetricReuse = { reuse: string };
export const isMetricReuse = (m: MetricDef | MetricReuse): m is MetricReuse => typeof (m as MetricReuse).reuse === "string";
/** 指标在列表里的键：定义取 name，复用取 reuse */
export const metricKey = (m: MetricDef | MetricReuse) => (isMetricReuse(m) ? m.reuse : m.name);

// ── P1 §A.3 集成动作与评审 ──

/** 成员 id | "role:owner" | "role:core_maintainer" | "role:scenario_owner" */
export type ReviewerRef = string;
export const REVIEWER_ROLES = ["role:owner", "role:core_maintainer", "role:scenario_owner"] as const;
export type IntegrationBinding = {
  /** 表达式，按对象选平台，例如 "platform == 'meta'" */
  when?: string;
  /**
   * 标准写动作 "<platform>.<action>"（standard-actions.ts 的 STANDARD_WRITE_ACTIONS）；
   * 走 MCP 的平台（Ptengine）写 "<platform>.<MCP 工具名>"（mcpWriteRef：平台在 MCP 里开放的写类工具，发现后才能执行）
   */
  standard: string;
  /** 绑定的集成资产 id（数据包套用时写；空 = 按平台找已发布的集成） */
  integration?: string;
  /** 模板：{{object.x}} / {{params.x}} / {{setting.x}} */
  input: Record<string, unknown>;
};
export const ACTION_KINDS = ["internal", "integration"] as const;
export type ActionKind = (typeof ACTION_KINDS)[number];

/** internal：改本体里团队维护的数据；integration：经集成改平台（P1） */
export type ActionDef = {
  name: string;
  title: string;
  description?: string;
  /** create 动作可以没有 */
  on?: string;
  kind: ActionKind;
  op: "create" | "update" | "delete" | "link" | "unlink";
  link?: string;
  /** JSON Schema，根节点是 object */
  parameters: Record<string, unknown>;
  effects?: { set: Record<string, string> }[];
  preconditions?: string[];
  approval?: { when: string; note: string };
  /** kind = integration 时必填，≥ 1 */
  integration?: IntegrationBinding[];
  /** 撤回用的反向动作名 */
  inverse?: string;
  /** 主管评审：when 成立时要评审单通过才执行 */
  review?: { when: string; note: string; reviewers: ReviewerRef[] };
  /** 自动规则能不能自动执行；默认 false；改它 = 动作类变更，必须评审 */
  automatable?: boolean;
};

// ── P1 §A.1 分群 ──

/** 按条件圈出的一组对象（「高潜活动」） */
export type SegmentDef = {
  /** snake_case，本体内唯一（与指标、类型名不冲突） */
  name: string;
  title: string;
  synonyms?: string[];
  /** 对象类型名 */
  on: string;
  /** ≤ SEGMENT_DESCRIPTION_MAX */
  description?: string;
  /** 表达式（P0 expr + metric() / daysInRow() / me() / owner） */
  where: string;
  /**
   * 分群看的时间段：期间预设（metric() 不写期间时用它；默认 "last_7_days"），或 "cumulative"（全部时间累计，沿关系的 sum / count）。
   * 条件只有累计（沿关系的汇总、没有 metric() / daysInRow()）时必须声明 "cumulative"；和 where 对不上的保存时退回（WP10，#64）
   */
  window?: PeriodPreset | "cumulative";
  /** 发布时由服务端算（同指标 availability） */
  availability?: { live: boolean; reason?: string; params?: Params };
};
export const SEGMENT_DESCRIPTION_MAX = 300;
export const SEGMENT_DEFAULT_WINDOW: PeriodPreset = "last_7_days";
/** 基于指标的分群最多看几个对象（= P0 METRIC_GROUPS_MAX） */
export const SEGMENT_OBJECTS_MAX = 500;
export const DAYS_IN_ROW_LOOKBACK = 14;

// ── A.7 本体资产、变更集与分类 ──

/** 画像：只有聚合统计（M2 定细节） */
export type SourceProfile = Record<string, unknown>;
/** 构建进度（M2 定细节） */
export type BuildProgress = Record<string, unknown>;

/** 场景的种类（结构标记；审计 #99）：promo = 大促 / 促销类，用户泛指「大促」「促销」时进候选 */
export const SCENARIO_KINDS = ["promo"] as const;
export type ScenarioKind = (typeof SCENARIO_KINDS)[number];

export type OntologyDef = {
  description?: string;
  /** 只在场景：场景的种类（新建场景时声明，内置模板直接写） */
  kind?: ScenarioKind;
  types: ObjectTypeDef[];
  links: LinkDef[];
  constraints: ConstraintDef[];
  guidance: GuidanceDef[];
  measures: MeasureDef[];
  metrics: (MetricDef | MetricReuse)[];
  actions: ActionDef[];
  /** 分群（P1） */
  segments?: SegmentDef[];
  groupingRules?: GroupingRuleDef[];
  /** 只在公共本体 */
  identityRules?: IdentityRuleDef[];
  /** 场景：引用的公共类型 */
  uses?: string[];
  /** 场景对公共类型的扩展 */
  extends?: Record<string, { properties: PropertyDef[] }>;
  profiles?: Record<string, SourceProfile>;
  /** 键是 changeId */
  /**
   * 评审结论（键是变更 id；hash 是评审时的变更内容哈希，内容改了就作废；comment 是退回的批注；计划 M2-5）。
   * via / sessionId：怎么评审的（确认卡 + 会话、评审单、本页直接）；发布时随版本记进发布审计，评审记录与版本历史按它对上
   */
  reviewed?: Record<string, { by: string; at: number; verdict: "approve" | "reject"; hash?: string; comment?: string; reviewId?: string; via?: "confirmed" | "review" | "direct"; sessionId?: string }>;
  build?: BuildProgress;
};

export const emptyDef = (): OntologyDef => ({ types: [], links: [], constraints: [], guidance: [], measures: [], metrics: [], actions: [] });

export type OntologySettings = {
  /** 默认 true */
  autoApply: boolean;
  /** setting.*，不放密钥 */
  values: Record<string, string>;
  timezone: string;
  currency: string;
  /** 一周从哪天开始（「上周」「本周」按它切；默认周一） */
  weekStart?: "monday" | "sunday";
  benchmarkSetId?: string;
  piiAccess?: string[];
  /** 可见范围：P1 只有 all（不按负责人限定，只留钩子），P2 才有别的值 */
  access?: { mode: "all" };
  /**
   * 先答后建（docs/ARCHITECTURE.md「默认本体」）：公共本体是按数据包的默认口径自动生成并发布的（kind = default）。
   * state = default：已生效、能直接问，但口径还没人确认（卡片出处写「默认口径」）；confirmed：能发布公共本体的人确认过，或之后正常发布过一次。
   * 只由服务端写（设置接口不收这个字段）
   */
  defaultBasis?: DefaultBasis;
  /**
   * 数据包的版本记录（server/ontology/default-core.ts upgradePlatformPack）：每个平台最后一次按哪个版本合并 / 尝试升级过。
   * 升级只认这里，不从来源上的 pack 标记推（来源会被人改、自建来源也可能带标记）；进了草稿也记，草稿被拒掉后不会反复加回。
   * upgrade：最近一次升级进了草稿等人确认（从哪版到哪版、几项），本体页「待处理」与「等你处理」据此说明。只由服务端写
   */
  packs?: Partial<Record<Platform, PackRecord>>;
  /**
   * 人删掉过的规则模板（server/ontology/rules.ts RULE_TEMPLATES 的键，例如 ab_test_winner）：删了就记下，之后不再自动建回。只由服务端写
   */
  ruleTemplatesOff?: string[];
};

/** 一个平台的数据包版本记录（OntologySettings.packs） */
export type PackRecord = { version: string; at: number; upgrade?: { from: string; to: string; changes: number; at: number } };

/** 默认本体的口径状态（OntologySettings.defaultBasis） */
export type DefaultBasis = {
  state: "default" | "confirmed";
  /** 默认本体里的平台（按数据包） */
  platforms: string[];
  /** 生成（或最近一次按新接的平台补上）的时间、版本 */
  at: number;
  v: number;
  confirmedAt?: number;
  confirmedBy?: string;
  /** 怎么确认的：在提示上点「确认」，或正常发布了一版公共本体 */
  confirmedVia?: "confirm" | "publish";
};

/** 资产库里看到的 data（decodeDetail 产出） */
export type OntologyAssetData = {
  /** 公共本体固定为 "core" */
  layer: Layer;
  slug: string;
  draft: OntologyDef;
  published: OntologyDef | null;
  /** 0 = 从未发布 */
  v: number;
  draftHash: string;
  publishedHash: string | null;
  settings: OntologySettings;
  publishedAt: number | null;
};

export const CHANGE_KINDS = [
  "type", "property", "link", "constraint", "guidance", "measure", "metric", "action",
  "groupingRule", "identityRule", "source", "synonym", "description", "setting", "extension", "uses",
  // P1：分群归 metric 组，负责人（类型上的 owner）归 structure 组
  "segment", "owner",
] as const;
export type ChangeKind = (typeof CHANGE_KINDS)[number];
export type ChangeGroup = "metric" | "identity" | "grouping" | "structure" | "action" | "guidance";

/**
 * 一条定义变更（diff.ts 的约定）：
 * - type：name = 类型名；add 的 value 是完整类型，update 的 value / before 是「外壳」（不含 properties、sources、synonyms、description）。
 * - property / source：type = 类型名，name = 属性名 / 来源 id；property 的 update 不含 synonyms、description。
 * - synonym：name = 归属（见 ownerRef），op 恒为 update，value / before 是整组同义词。
 * - description：name = 归属，value 是新说明（remove 时没有）。
 * - extension：type = 被扩展的公共类型，name = 扩展属性名。uses：name = 公共类型。setting：name = 设置键。
 * - 其余（link、constraint、guidance、measure、metric、action、groupingRule、identityRule）：name = 条目名。
 */
export type ChangeOp = {
  /** 稳定 id：sha256(kind + type + name + op) 的前 12 位 */
  id: string;
  op: "add" | "update" | "remove";
  kind: ChangeKind;
  type?: string;
  name: string;
  value?: unknown;
  before?: unknown;
  reason?: string;
  evidence?: {
    profile?: string;
    coverage?: number;
    reportColumn?: string;
    preview?: unknown;
    samples?: unknown[];
    /** 改进建议（P1 E1）：这条变更由哪个缺口提出 */
    usage?: { gapId: string; kind: GapKind; count: number; users: number; lastSeenAt: number; term?: string };
  };
  group: ChangeGroup;
};
export type ChangeSet = { target: "core" | string; changes: ChangeOp[]; summary?: string };
export type ChangeClass = "auto" | "review" | "owner";
