/**
 * 指标页签与指标抽屉的纯逻辑（计划 M1-10；node 测试直接加载）：口径的结构化展示、维度与期间的叫法、
 * 试算结果的数字格式与分组文字、指标的版本历史、试算失败与来源出错时的原因和下一步入口。
 * 叫法参照 dbt Semantic Layer / Cube / Looker：度量（measure）、维度（dimension）、粒度（grain）、期间（period）。
 */
import { joinList, localeTag, t } from "@/lib/i18n";
import { isMetricReuse, metricKey, type Grain, type MeasureDef, type MetricDef, type OntologyDef } from "../../../shared/ontology/types.ts";
import type { PeriodPreset } from "../../../shared/ontology/time.ts";
import type { StepNext } from "../../../shared/ontology/step-next.ts";
import type { VersionEntry } from "./types";
import { integrationPrefill } from "./model";

// ── 叫法 ──

export const AGG_LABEL: Record<MeasureDef["agg"], string> = {
  sum: t("agg::求和"),
  count: t("agg::计数"),
  count_distinct: t("agg::去重计数"),
  min: t("agg::最小值"),
  max: t("agg::最大值"),
  avg: t("agg::平均值"),
};

export const GRAIN_LABEL: Record<Grain, string> = {
  day: t("grain::按日"),
  week: t("grain::按周"),
  month: t("grain::按月"),
};

export const METRIC_TYPE_LABEL: Record<MetricDef["type"], string> = {
  simple: t("metric-type::简单"),
  ratio: t("metric-type::比率"),
  derived: t("metric-type::派生"),
};

export const FORMAT_LABEL: Record<MetricDef["format"], string> = {
  number: t("format::数字"),
  currency: t("format::金额"),
  percent: t("format::百分比"),
  ratio: t("format::比值"),
};

/** 试算能选的期间（顺序即下拉顺序）；另有「自定义」 */
export const PERIOD_OPTIONS: { value: PeriodPreset; label: string }[] = [
  { value: "last_7_days", label: t("period::最近 7 天") },
  { value: "last_14_days", label: t("period::最近 14 天") },
  { value: "last_30_days", label: t("period::最近 30 天") },
  { value: "last_90_days", label: t("period::最近 90 天") },
  { value: "yesterday", label: t("period::昨天") },
  { value: "today", label: t("period::今天") },
  { value: "this_week", label: t("period::本周") },
  { value: "last_week", label: t("period::上周") },
  { value: "this_month", label: t("period::本月") },
  { value: "last_month", label: t("period::上月") },
];

// ── 找定义 ──

/** 指标定义：场景里复用（reuse）的指标到共享核心里找 */
export function metricDefOf(def: OntologyDef, core: OntologyDef | null, name: string): { def: MetricDef; reused: boolean } | null {
  const own = def.metrics.find((m) => metricKey(m) === name);
  if (own && !isMetricReuse(own)) return { def: own, reused: false };
  const c = core?.metrics.find((m) => !isMetricReuse(m) && m.name === name) as MetricDef | undefined;
  return c ? { def: c, reused: true } : null;
}

/** 度量：先在本体自己里找，再到共享核心里找 */
export const measureOf = (def: OntologyDef, core: OntologyDef | null, name: string | undefined): MeasureDef | null =>
  (name && (def.measures.find((m) => m.name === name) ?? core?.measures.find((m) => m.name === name))) || null;

const typeOf = (def: OntologyDef, core: OntologyDef | null, name: string) => def.types.find((x) => x.name === name) ?? core?.types.find((x) => x.name === name) ?? null;

export type MeasureRow = {
  role: string;
  name: string;
  title: string;
  agg: string;
  on: string;
  onTitle: string;
  property?: string;
  propertyTitle?: string;
  filter?: string;
  time?: string;
};

/** 口径的结构化展示：每个度量一行（分子 / 分母 / 度量），derived 写公式 */
export function metricMeasures(def: OntologyDef, core: OntologyDef | null, m: MetricDef): MeasureRow[] {
  const roles: [string | undefined, string][] =
    m.type === "ratio"
      ? [
          [m.numerator, t("分子")],
          [m.denominator, t("分母")],
        ]
      : m.type === "simple"
        ? [[m.measure, t("度量")]]
        : [];
  const out: MeasureRow[] = [];
  for (const [name, role] of roles) {
    const ms = measureOf(def, core, name);
    if (!name) continue;
    if (!ms) {
      out.push({ role, name, title: name, agg: "", on: "", onTitle: "" });
      continue;
    }
    const ty = typeOf(def, core, ms.on);
    const prop = ms.property ? ty?.properties.find((p) => p.name === ms.property) : undefined;
    out.push({
      role,
      name: ms.name,
      title: ms.title || ms.name,
      agg: AGG_LABEL[ms.agg] ?? ms.agg,
      on: ms.on,
      onTitle: ty?.title || ms.on,
      ...(ms.property ? { property: ms.property, propertyTitle: prop?.title || ms.property } : {}),
      ...(ms.filter ? { filter: ms.filter } : {}),
      ...(ms.time ? { time: ms.time } : {}),
    });
  }
  return out;
}

/** 维度的叫法：度量所在类型的属性用属性标题；对象类型用类型标题；「类型.属性」写「类型 · 属性」；date 是「日期」 */
export function dimensionLabel(def: OntologyDef, core: OntologyDef | null, m: MetricDef, dim: string): string {
  if (dim === "date") return t("日期");
  const base = measureOf(def, core, m.measure ?? m.numerator ?? m.denominator);
  const baseType = base ? typeOf(def, core, base.on) : null;
  const prop = baseType?.properties.find((p) => p.name === dim);
  if (prop) return prop.title || dim;
  const [head, tail] = dim.includes(".") ? [dim.slice(0, dim.lastIndexOf(".")), dim.slice(dim.lastIndexOf(".") + 1)] : [dim, ""];
  const ty = typeOf(def, core, head);
  const link = def.links.find((l) => l.name === head) ?? core?.links.find((l) => l.name === head);
  const headTitle = ty?.title || link?.title || head;
  if (!tail) return headTitle;
  const target = ty ?? (link ? typeOf(def, core, link.to) : null);
  return `${headTitle} · ${target?.properties.find((p) => p.name === tail)?.title || tail}`;
}

/** 指标能怎么试算：可分组的维度（不含 date）、可选的粒度 */
export function tryOptionsOf(m: MetricDef): {
  dims: string[];
  grains: Grain[];
} {
  return {
    dims: (m.dimensions ?? []).filter((d) => d !== "date"),
    grains: (m.dimensions ?? []).includes("date") ? (m.grains?.length ? m.grains : ["day"]) : [],
  };
}

// ── 数字与分组 ──

/** 指标值按格式显示：金额带币种、百分比、比值两位小数；null（分母为 0、没有数据）显示「—」 */
export function formatMetricValue(v: number | null | undefined, format: MetricDef["format"], currency?: string): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const tag = localeTag();
  try {
    if (format === "currency" && currency)
      return new Intl.NumberFormat(tag, {
        style: "currency",
        currency,
        maximumFractionDigits: 2,
      }).format(v);
    if (format === "percent")
      return new Intl.NumberFormat(tag, {
        style: "percent",
        maximumFractionDigits: 2,
      }).format(v);
    if (format === "ratio")
      return new Intl.NumberFormat(tag, {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }).format(v);
  } catch {
    /* 不认识的币种：按数字显示 */
  }
  return new Intl.NumberFormat(tag, { maximumFractionDigits: 2 }).format(v);
}

/** 度量本身（分子、分母）按数字显示 */
export const formatNumber = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(v) ? "—" : new Intl.NumberFormat(localeTag(), { maximumFractionDigits: 2 }).format(v));

/** 相对上一期的变化：+12.5% / −3% */
export function formatChange(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const s = new Intl.NumberFormat(localeTag(), {
    style: "percent",
    maximumFractionDigits: 1,
    signDisplay: "exceptZero",
  }).format(v);
  return s.replace("-", "−");
}

export type GroupValue = string | null | { id?: string; title: string; unlinked?: true };

/** 分组的值：对象维度用标题；没关联的写「未关联」；空值写「（空）」 */
export function groupText(g: GroupValue | undefined): string {
  if (g === null || g === undefined || g === "") return t("（空）");
  if (typeof g === "string") return g;
  if (g.unlinked) return t("（未关联）");
  return g.title;
}

/** 平台标识的显示名（结果里 platform 维度是原始值 meta / google_ads） */
const PLATFORM: Record<string, string> = {
  meta: "Meta",
  google_ads: "Google Ads",
  shopify: "Shopify",
  ga4: "GA4",
  hubspot: "HubSpot",
};
export const groupDisplay = (dim: string, g: GroupValue | undefined) => (dim === "platform" && typeof g === "string" && PLATFORM[g] ? PLATFORM[g] : groupText(g));

// ── 版本历史 ──

export type MetricVersionEntry = {
  version: number;
  v: number;
  at: number;
  by: string;
  kind: VersionEntry["kind"];
};

/** 指标的版本历史：本体每次发布记了各指标的版本，口径变了（版本号变了）的那次算一条；新的在前 */
export function metricHistory(versions: Pick<VersionEntry, "v" | "metricVersions" | "publishedAt" | "publishedBy" | "kind">[], name: string): MetricVersionEntry[] {
  const out: MetricVersionEntry[] = [];
  let last: number | undefined;
  for (const x of [...versions].sort((a, b) => a.v - b.v)) {
    const ver = x.metricVersions?.[name];
    if (ver === undefined) {
      last = undefined;
      continue;
    }
    if (ver !== last)
      out.push({
        version: ver,
        v: x.v,
        at: x.publishedAt,
        by: x.publishedBy,
        kind: x.kind,
      });
    last = ver;
  }
  return out.reverse();
}

// ── 出错时的原因与下一步 ──

/** 与 shared/ontology/step-next.ts 的 StepNext 同一个形状（add_actions：给已有集成补标准读动作，M2-2） */
export type LiveNext = StepNext;

/** 界面上的一个问题：原因（已翻译）+ 下一步（按钮） */
export type Problem = {
  message: string;
  next?: LiveNext;
  counterpart?: { name: string; title: string; available: boolean };
};

type ApiErr = { message?: string; code?: string; details?: Record<string, unknown> } | null | undefined;

/**
 * 试算 / 实时查询失败 → 原因与下一步：
 * - 暂不可算：原因 + 「改用对照指标」；
 * - 全部来源都失败（缺集成、没连接、平台出错）：服务端 details.next 指向下一步；
 * - 其他：只有原因。message 已经是按界面语言翻译过的（服务端按 Accept-Language 翻译）。
 */
export function problemOf(e: ApiErr): Problem {
  const message = e?.message || t("出错了，请稍后再试");
  const d = e?.details ?? {};
  if (e?.code === "metric_unavailable") {
    const cp = d.counterpart as Problem["counterpart"] | undefined;
    return { message, ...(cp ? { counterpart: cp } : {}) };
  }
  const next = d.next as LiveNext | undefined;
  return next ? { message, next } : { message };
}

export type SourceError = {
  code: string;
  message: string;
  params?: Record<string, string | number>;
  next?: LiveNext;
  source?: string;
};

/** 部分来源出错（其余照常算了）：每个来源一条，原因是源文案，按界面语言翻译 */
export const sourceProblems = (errors: SourceError[] | undefined): Problem[] =>
  (errors ?? []).map((e) => ({
    message: t(e.message, e.params),
    ...(e.next ? { next: e.next } : {}),
  }));

/** 下一步按钮的文字 */
export function nextLabel(n: LiveNext): string {
  switch (n.kind) {
    case "build_integration":
      return t("用集成构建助手接入");
    case "add_actions":
      return t("让集成构建助手补上");
    case "connect":
      return t("去连接");
    case "fix_integration":
      return t("去检查集成");
    case "settings":
      return t("去填写");
    case "retry":
      return t("重试");
  }
}

/** 缺集成时给集成构建助手的预填（平台标识 + 本体要用的标准读动作；下一步里带了 actions 时直接用） */
export function buildPrefill(n: Extract<LiveNext, { kind: "build_integration" }>, def: OntologyDef | null, core: OntologyDef | null): string {
  if (n.actions?.length) return integrationPrefill([{ slug: n.integration, actions: [...n.actions].sort() }]);
  const actions = [...new Set([...(def?.types ?? []), ...(core?.types ?? [])].flatMap((ty) => (ty.sources ?? []).filter((s) => s.integration === n.integration).map((s) => s.action)))].sort();
  return t("接入 {slug}，给本体用：按标准读动作 {actions} 建", {
    slug: n.integration,
    actions: joinList(actions.length ? actions : [n.integration]),
  });
}

/** 截断与覆盖率的说明：「只取到前 1,000 条（约覆盖 62%，到 11-06），数字偏小。缩小期间或按渠道筛选后再试」 */
export function coverageNote(r: { truncated: boolean; coverage?: { rows: number; ratio: number | null; through?: string } | null }): string | null {
  if (!r.truncated) return null;
  const rows = new Intl.NumberFormat(localeTag()).format(r.coverage?.rows ?? 0);
  const ratio = r.coverage?.ratio;
  const pct =
    ratio === null || ratio === undefined
      ? null
      : new Intl.NumberFormat(localeTag(), {
          style: "percent",
          maximumFractionDigits: 0,
        }).format(ratio);
  const through = r.coverage?.through;
  if (pct && through) return t("只取到前 {rows} 条（约覆盖 {pct}，到 {date}），数字偏小。缩小期间或加筛选后再试。", { rows, pct, date: through });
  if (pct) return t("只取到前 {rows} 条（约覆盖 {pct}），数字偏小。缩小期间或加筛选后再试。", { rows, pct });
  return t("只取到前 {rows} 条，数字偏小。缩小期间或加筛选后再试。", { rows });
}

/** 口径说明行：「ROAS（平台口径） · 平台口径 v1 · 实时 · 含 Meta、Google Ads · 2026-11-01 ~ 2026-11-11 · Asia/Shanghai」 */
export function resultCaption(r: { period: { from: string; to: string }; timezone: string; grain?: Grain; sourceLabel: string }): string {
  return [r.sourceLabel, `${r.period.from} ~ ${r.period.to}`, r.timezone, r.grain ? GRAIN_LABEL[r.grain] : ""].filter(Boolean).join(" · ");
}
