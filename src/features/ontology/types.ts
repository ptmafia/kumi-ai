/**
 * 本体界面用到的接口形状（与 server/ontology/defs.ts、publish.ts 的返回一致）。定义本身的类型在 shared/ontology/types.ts。
 */
import type { VersionReview } from "../../../shared/ontology/review-log.ts";
import type { AssetPermission } from "../../../shared/types";
import type { Issue } from "../../../shared/ontology/issues.ts";
import type { ChangeClass, ChangeOp, Grain, Layer, OntologyAssetData } from "../../../shared/ontology/types.ts";
import type { GroupValue, LiveNext, SourceError } from "./metricsModel";

export type OntologySummary = {
  id: string;
  name: string;
  description: string;
  ownerId: string;
  layer: Layer;
  slug: string;
  v: number;
  dirty: boolean;
  types: number;
  metrics: number;
  actions: number;
  /** 场景：引用的公共类型数 */
  uses: number;
  /** 绑定了它的 Agent 数 */
  agents: number;
  /** 公共本体：检查变化发现、还没处理掉的条目数（计划 M2-7；老数据没有） */
  pending?: number;
  publishedAt: number | null;
  updatedAt: number;
  permission: AssetPermission;
};

/** GET /ontology */
export type OntologyOverview = {
  core: OntologySummary | null;
  /** 公共本体在回收站里（总览不会自动另建） */
  coreTrashed: { id: string; name: string; deletedAt: number } | null;
  scenarios: OntologySummary[];
};

/** GET /ontology/:id */
export type OntologyDetail = {
  id: string;
  name: string;
  description: string;
  ownerId: string;
  updatedAt: number;
  permission: AssetPermission;
  data: OntologyAssetData;
  canEdit: boolean;
  canPublish: boolean;
  counts: { types: number; links: number; constraints: number; metrics: number; actions: number; objects: number };
  boundAgents: { id: string; name: string }[];
  /** 场景：引用的公共本体（总是用它最新的已发布版本） */
  core: { id: string; v: number } | null;
  /** 场景：公共本体「待处理」里有几项（场景里改公共本体的条目拆进了公共本体草稿） */
  corePending?: number;
  /** 数据包升级在草稿里等发布、自己不能发布时：能发布公共本体的人（名字） */
  packPublishers?: string[];
  /** 正在用的集成动作（Agent 选中、没过期的自动规则用到）：「能读，不能改」只看这些（P1 N6） */
  actionsInUse?: string[];
};

export type ClassifiedChange = ChangeOp & { class: ChangeClass };

export type PublishPlan = {
  changes: ClassifiedChange[];
  metricVersions: Record<string, { from: number | null; to: number }>;
  availability: Record<string, { live: boolean; reason?: string }>;
  affectedScenarios: { id: string; name: string; issues: Issue[] }[];
  affectedAgents: { id: string; name: string }[];
  needsOwner: boolean;
};

/** GET /ontology/:id/publish-check */
export type PublishCheck = { ok: boolean; problems: Issue[]; warnings: Issue[]; v: number; draftHash: string; plan: PublishPlan };

export type VersionEntry = {
  v: number;
  kind: "publish" | "auto_apply" | "rollback" | "default";
  definitionHash: string;
  publishedBy: string;
  publishedAt: number;
  changes: number;
  metricVersions: Record<string, number>;
  /** 这一版里的改动由谁评审 / 确认（server/ontology/review-log.ts） */
  reviews?: VersionReview[];
};

export type Person = { id: string; name: string; email: string; role: string };

// ── 界面 B（计划 M1-10）：试算结果、实时查询、对象、关系、违反 ──


export type MetricTotal = { value: number | null; numerator?: number | null; denominator?: number | null; currency?: string };
export type MetricRow = { group: Record<string, GroupValue>; value: number | null; numerator?: number | null; denominator?: number | null; currency?: string; previous?: number | null; change?: number | null };

/** POST /ontology/metrics/:name/try（server/ontology/metrics.ts 的 MetricResult） */
export type MetricResult = {
  metric: { name: string; version: number; title: string; summary: string; perspective: "ours" | "platform"; scope: string; scenarioTitle?: string; variantLabel?: string; format: "number" | "currency" | "percent" | "ratio"; type: string };
  ontology: { id: string; v: number };
  mode: "live" | "stored";
  asOf?: number;
  fetchedAt?: number;
  period: { from: string; to: string };
  timezone: string;
  grain?: Grain;
  groupBy: string[];
  sources: string[];
  sourceLabel: string;
  truncated: boolean;
  coverage?: { rows: number; ratio: number | null; through?: string };
  rows: MetricRow[];
  total: MetricTotal;
  totals?: MetricTotal[];
  currency?: string;
  currencyWarning?: { message: string; params?: Record<string, string | number> };
  warnings: { message: string; params?: Record<string, string | number> }[];
  sourceErrors?: SourceError[];
  previous?: { period: { from: string; to: string }; total: MetricTotal; totals?: MetricTotal[]; truncated: boolean };
  counterpart?: { name: string; title: string; perspective: "ours" | "platform"; version: number; total?: MetricTotal; totals?: MetricTotal[]; rows?: MetricRow[]; unavailable?: { message: string; params?: Record<string, string | number> } };
};

/** 对象（已存的带版本；实时的带来源） */
export type ObjectRow = Record<string, unknown> & { _oid: string; _key: string; _type: string; _origin: string; _version?: number; _createdAt?: number; _updatedAt?: number; _createdBy?: string; _updatedBy?: string; _source?: string; _platform?: string; /** 负责人从哪来（P1 N2）：手动指定、属性、跟着所属的对象、规则 */ _ownerVia?: "manual" | "property" | "name" | "from" | "rule" | null; _ownerName?: string; _ownerLeft?: boolean };

export type LiveSourceReport = { id: string; integration: string; integrationId?: string; platform: string; label: string; calls: number; rows: number; truncated: boolean; error?: SourceError };

/** GET /ontology/live/:type */
export type LiveResult = {
  rows: ObjectRow[];
  fetchedAt: number;
  truncated: boolean;
  range?: { from: string; to: string };
  coverage: { rows: number; ratio: number | null; through?: string };
  sources: LiveSourceReport[];
  platforms: string[];
  warnings: { message: string; params?: Record<string, string | number> }[];
};

export type RelatedGroup = {
  link: string;
  title: string;
  dir: "out" | "in";
  basis: string;
  peerType: string;
  peerTitle: string;
  peerOrigin: "native" | "source";
  manual: boolean;
  items: { linkId: string; oid: string; title: string; found: boolean }[];
  partial?: boolean;
};

export type ObjectViolation = { constraint: string; message: string; severity: "error" | "warn"; firstSeenAt: number };

/** GET /ontology/:id/violations */
export type ConstraintViolations = { name: string; fullName: string; on: string; severity: "error" | "warn"; count: number | null; items: { oid: string; title: string }[] };

export type { LiveNext };
