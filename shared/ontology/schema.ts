/**
 * 本体定义的形状校验（zod）：类型对、必填有、未知键剥掉。语义检查（引用、场景规则、槽位上限……）在 validate.ts。
 */
import { z } from "zod";
import { msg } from "../i18n/index.ts";
import { COLUMN_TYPES, FILTER_OPS } from "../tables.ts";
import { issue, type Issue } from "./issues.ts";
import { AGGS, CHANGE_KINDS, EXTRA_PROPERTY_TYPES, PII_LEVELS, PLATFORMS, type ChangeSet, type OntologyDef, type OntologySettings } from "./types.ts";

const str = z.string();
const nonEmpty = z.string().min(1);
const strList = z.array(z.string());
const record = z.record(z.string(), z.unknown());

const slot = z.enum(["t1", "t2", "t3", "t4", "t5", "t6", "n1", "n2", "n3", "n4", "d1", "d2", "u1", "u2"]);
const selectOption = z.object({ value: str, label: str.optional(), color: str.optional() });

export const transitionsSchema = z.object({
  allowed: z.record(z.string(), strList),
  guards: z.array(z.object({ to: str, check: str, message: str })).optional(),
});

export const propertySchema = z.object({
  name: nonEmpty,
  title: nonEmpty,
  description: str.optional(),
  synonyms: strList.optional(),
  type: z.enum([...COLUMN_TYPES, ...EXTRA_PROPERTY_TYPES]),
  required: z.boolean().optional(),
  unique: z.boolean().optional(),
  index: z.boolean().optional(),
  maxLength: z.number().int().positive().optional(),
  options: z.array(selectOption).optional(),
  currency: str.optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  pattern: str.optional(),
  pii: z.enum(PII_LEVELS).optional(),
  exposeToAgent: z.boolean().optional(),
  renamedFrom: str.optional(),
  transitions: transitionsSchema.optional(),
  retired: z.boolean().optional(),
  slot: slot.optional(),
});

const mapPath = z.object({
  path: str,
  lower: z.literal(true).optional(),
  trim: z.literal(true).optional(),
  scale: z.number().optional(),
  split: z.object({ sep: str, index: z.number().int() }).optional(),
  parseDate: z.enum(["iso", "ymd", "unix_s", "unix_ms"]).optional(),
  regex: str.optional(),
  find: z.object({ where: z.record(z.string(), str), path: str }).optional(),
  default: z.unknown().optional(),
});
const mapConst = z.object({ const: z.unknown() }).refine((o) => "const" in o);
export const mapExprSchema = z.union([str, mapPath, mapConst]);

export const pageSchema = z.object({
  style: z.enum(["cursor", "page", "offset", "link_header", "none"]),
  param: str,
  next: str.optional(),
  hasNext: str.optional(),
  total: str.optional(),
  size: z.object({ param: str, value: z.number().int().positive() }).optional(),
});

export const sourceSchema = z.object({
  id: nonEmpty,
  integration: nonEmpty,
  action: nonEmpty,
  input: record,
  items: str,
  map: z.record(z.string(), mapExprSchema),
  page: pageSchema.optional(),
  rangeChunkDays: z.number().int().positive().optional(),
  filters: z.array(z.object({ property: str, ops: z.array(z.enum(FILTER_OPS as [string, ...string[]])), param: str, template: str.optional() })).optional(),
  pack: z.object({ platform: z.enum(PLATFORMS), version: str }).optional(),
  incremental: z.unknown().optional(),
  deletes: z.enum(["full_scan", "flag", "none"]).optional(),
});

export const typeSchema = z.object({
  name: nonEmpty,
  title: nonEmpty,
  synonyms: strList.optional(),
  description: str.optional(),
  kind: z.enum(["entity", "event"]),
  origin: z.enum(["source", "native"]),
  primaryKey: strList,
  titleProperty: str,
  timeProperty: str.nullable().optional(),
  properties: z.array(propertySchema),
  uniques: z.array(strList).optional(),
  uniqueSlots: z.array(z.enum(["u1", "u2"]).nullable()).optional(),
  sources: z.array(sourceSchema).optional(),
  storage: z.enum(["live", "stored"]),
  erasure: z.enum(["delete", "detach"]).optional(),
  renamedFrom: str.optional(),
  retired: z.boolean().optional(),
});

export const linkSchema = z.object({
  name: nonEmpty,
  from: nonEmpty,
  to: nonEmpty,
  title: nonEmpty,
  inverseTitle: nonEmpty,
  cardinality: z.enum(["one_to_one", "one_to_many", "many_to_one", "many_to_many"]),
  basis: z.enum(["foreign_key", "id_rule", "manual"]),
  foreignKey: z.object({ from: strList, to: strList }).optional(),
  rule: str.optional(),
  required: z.boolean().optional(),
  description: str.optional(),
});

export const constraintSchema = z.object({ name: nonEmpty, title: str.optional(), on: nonEmpty, check: nonEmpty, severity: z.enum(["error", "warn"]), message: nonEmpty, description: str.optional() });
export const guidanceSchema = z.object({ name: nonEmpty, text: nonEmpty, on: str.optional(), legacy: z.boolean().optional() });
export const groupingRuleSchema = z.object({
  name: nonEmpty,
  link: nonEmpty,
  target: z.object({ type: nonEmpty, key: nonEmpty }),
  match: z.object({ property: nonEmpty, prefix: str.optional(), regex: str.optional(), where: str.optional() }),
});
export const measureSchema = z.object({ name: nonEmpty, on: nonEmpty, agg: z.enum(AGGS), property: str.optional(), filter: str.optional(), time: str.optional(), title: nonEmpty, description: str.optional() });

export const metricDefSchema = z.object({
  name: nonEmpty,
  title: nonEmpty,
  synonyms: strList.optional(),
  description: str,
  type: z.enum(["simple", "ratio", "derived"]),
  measure: str.optional(),
  numerator: str.optional(),
  denominator: str.optional(),
  /** ratio 的结果再乘这个数（每千次阅读成本 × 1000；真实模型走查 10 严重 1） */
  multiplier: z.number().positive().optional(),
  expr: str.optional(),
  dimensions: strList,
  grains: z.array(z.enum(["day", "week", "month"])),
  timezone: str,
  currency: str.optional(),
  perspective: z.enum(["ours", "platform"]),
  counterpart: str.optional(),
  format: z.enum(["number", "currency", "percent", "ratio"]),
  attribution: record.optional(),
  variantOf: str.optional(),
  variantLabel: str.optional(),
  reason: str.optional(),
  overrides: str.optional(),
  version: z.number().int().positive().optional(),
  availability: z.object({ live: z.boolean(), reason: str.optional() }).optional(),
});
export const metricReuseSchema = z.object({ reuse: nonEmpty });
/** 有 reuse 键的按复用解析，其余按完整指标 */
export const metricSchema = z.union([metricReuseSchema, metricDefSchema]);

export const actionSchema = z.object({
  name: nonEmpty,
  title: nonEmpty,
  description: str.optional(),
  on: str.optional(),
  kind: z.literal("internal"),
  op: z.enum(["create", "update", "delete", "link", "unlink"]),
  link: str.optional(),
  parameters: record,
  effects: z.array(z.object({ set: z.record(z.string(), str) })).optional(),
  preconditions: strList.optional(),
  approval: z.object({ when: nonEmpty, note: nonEmpty }).optional(),
});

export const ontologyDefSchema = z.object({
  description: str.optional(),
  types: z.array(typeSchema).default([]),
  links: z.array(linkSchema).default([]),
  constraints: z.array(constraintSchema).default([]),
  guidance: z.array(guidanceSchema).default([]),
  measures: z.array(measureSchema).default([]),
  metrics: z.array(metricSchema).default([]),
  actions: z.array(actionSchema).default([]),
  groupingRules: z.array(groupingRuleSchema).optional(),
  identityRules: z.array(record).optional(),
  uses: strList.optional(),
  extends: z.record(z.string(), z.object({ properties: z.array(propertySchema) })).optional(),
  profiles: z.record(z.string(), record).optional(),
  reviewed: z.record(z.string(), z.object({ by: str, at: z.number(), verdict: z.enum(["approve", "reject"]), hash: str.optional(), comment: str.optional(), reviewId: str.optional() })).optional(),
  build: record.optional(),
});

export const settingsSchema = z.object({
  autoApply: z.boolean().default(true),
  values: z.record(z.string(), str).default({}),
  timezone: str.default("UTC"),
  currency: str.default("USD"),
  benchmarkSetId: str.optional(),
  piiAccess: strList.optional(),
});

export const changeOpSchema = z.object({
  id: str.default(""),
  op: z.enum(["add", "update", "remove"]),
  kind: z.enum(CHANGE_KINDS),
  type: str.optional(),
  name: nonEmpty,
  value: z.unknown().optional(),
  before: z.unknown().optional(),
  reason: str.optional(),
  evidence: z
    .object({ profile: str.optional(), coverage: z.number().optional(), reportColumn: str.optional(), preview: z.unknown().optional(), samples: z.array(z.unknown()).optional() })
    .optional(),
  group: z.enum(["metric", "identity", "grouping", "structure", "action", "guidance"]).optional(),
});
export const changeSetSchema = z.object({ target: nonEmpty, changes: z.array(changeOpSchema), summary: str.optional() });

/** zod 的错误 → Issue（路径用点连接） */
export function zodIssues(err: z.ZodError, prefix = ""): Issue[] {
  return err.issues.map((i) => {
    const path = [prefix, ...i.path.map(String)].filter(Boolean).join(".");
    return issue("shape", path, msg("定义里「{path}」的格式不对"), { path: path || "/" });
  });
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; issues: Issue[] };
const parseWith =
  <T>(schema: z.ZodTypeAny) =>
  (raw: unknown): Parsed<T> => {
    const r = schema.safeParse(raw);
    return r.success ? { ok: true, value: r.data as T } : { ok: false, issues: zodIssues(r.error) };
  };

/** 解析定义：剥掉未知键、补默认的空数组 */
export const parseDef = parseWith<OntologyDef>(ontologyDefSchema);
export const parseSettings = parseWith<OntologySettings>(settingsSchema);
/** 解析变更集（id / group 可以缺，由 diff.ts 的 normalizeChange 补） */
export const parseChangeSet = parseWith<ChangeSet>(changeSetSchema);
