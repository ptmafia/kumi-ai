/**
 * 本体（docs/superpowers/specs/2026-10-10-ontology-design.md §1；计划 §A）：前后端共用的类型。
 * 不引用 server/。校验在 schema.ts（zod）与 validate.ts，差异在 diff.ts，分类在 classify.ts。
 */
import type { ColumnType, SelectOption, FilterOp } from "../tables.ts";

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
/** source 只能在核心 */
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
};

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

/** template 里用 {{value}} */
export type PushDown = { property: string; ops: FilterOp[]; param: string; template?: string };

export const PLATFORMS = ["meta", "google_ads", "shopify", "ga4", "hubspot", "unknown"] as const;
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

// ── A.4 关系、约束、说明、分组规则 ──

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

/** title：给人看的名字（可选；没有时界面显示「（未命名约束）」） */
export type ConstraintDef = { name: string; title?: string; on: string; check: string; severity: "error" | "warn"; message: string; description?: string };
/** text ≤ 1000；legacy = 读取时从旧写法的约束转来、还没处理（发布检查提示，不挡发布；shared/ontology/upgrade.ts） */
export type GuidanceDef = { name: string; text: string; on?: string; legacy?: boolean };

/** 分组规则：营销活动 ← 广告活动 */
export type GroupingRuleDef = {
  name: string;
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
  /** 场景口径覆盖核心指标，必须写 reason */
  overrides?: string;
  /** 发布时由服务端维护（version.ts） */
  version?: number;
  /** 发布时由服务端算 */
  availability?: { live: boolean; reason?: string };
};
/** 场景复用核心指标 */
export type MetricReuse = { reuse: string };
export const isMetricReuse = (m: MetricDef | MetricReuse): m is MetricReuse => typeof (m as MetricReuse).reuse === "string";
/** 指标在列表里的键：定义取 name，复用取 reuse */
export const metricKey = (m: MetricDef | MetricReuse) => (isMetricReuse(m) ? m.reuse : m.name);

/** P0 只有 internal */
export type ActionDef = {
  name: string;
  title: string;
  description?: string;
  /** create 动作可以没有 */
  on?: string;
  kind: "internal";
  op: "create" | "update" | "delete" | "link" | "unlink";
  link?: string;
  /** JSON Schema，根节点是 object */
  parameters: Record<string, unknown>;
  effects?: { set: Record<string, string> }[];
  preconditions?: string[];
  approval?: { when: string; note: string };
};

// ── A.7 本体资产、变更集与分类 ──

/** 画像：只有聚合统计（M2 定细节） */
export type SourceProfile = Record<string, unknown>;
/** 构建进度（M2 定细节） */
export type BuildProgress = Record<string, unknown>;

export type OntologyDef = {
  description?: string;
  types: ObjectTypeDef[];
  links: LinkDef[];
  constraints: ConstraintDef[];
  guidance: GuidanceDef[];
  measures: MeasureDef[];
  metrics: (MetricDef | MetricReuse)[];
  actions: ActionDef[];
  groupingRules?: GroupingRuleDef[];
  /** 只在核心 */
  identityRules?: IdentityRuleDef[];
  /** 场景：引用的核心类型 */
  uses?: string[];
  /** 场景对核心类型的扩展 */
  extends?: Record<string, { properties: PropertyDef[] }>;
  profiles?: Record<string, SourceProfile>;
  /** 键是 changeId */
  /** 评审结论（键是变更 id；hash 是评审时的变更内容哈希，内容改了就作废；comment 是退回的批注；计划 M2-5） */
  reviewed?: Record<string, { by: string; at: number; verdict: "approve" | "reject"; hash?: string; comment?: string; reviewId?: string }>;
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
  benchmarkSetId?: string;
  piiAccess?: string[];
};

/** 资产库里看到的 data（decodeDetail 产出） */
export type OntologyAssetData = {
  /** 核心固定为 "core" */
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
] as const;
export type ChangeKind = (typeof CHANGE_KINDS)[number];
export type ChangeGroup = "metric" | "identity" | "grouping" | "structure" | "action" | "guidance";

/**
 * 一条定义变更（diff.ts 的约定）：
 * - type：name = 类型名；add 的 value 是完整类型，update 的 value / before 是「外壳」（不含 properties、sources、synonyms、description）。
 * - property / source：type = 类型名，name = 属性名 / 来源 id；property 的 update 不含 synonyms、description。
 * - synonym：name = 归属（见 ownerRef），op 恒为 update，value / before 是整组同义词。
 * - description：name = 归属，value 是新说明（remove 时没有）。
 * - extension：type = 被扩展的核心类型，name = 扩展属性名。uses：name = 核心类型。setting：name = 设置键。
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
  evidence?: { profile?: string; coverage?: number; reportColumn?: string; preview?: unknown; samples?: unknown[] };
  group: ChangeGroup;
};
export type ChangeSet = { target: "core" | string; changes: ChangeOp[]; summary?: string };
export type ChangeClass = "auto" | "review" | "owner";
