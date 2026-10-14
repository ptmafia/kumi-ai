/**
 * 对账（计划 M2-3 reconcile；设计 §3.2、§3.4 第 9 步）：同一段时间，本体路径算出的合计 vs 平台原生合计
 * （Meta 账户级 insights、Google Ads customer 级、Shopify ordersCount）。花费 ±1%，订单数 ±2%（数据包的 reconcile 里写容差）。
 * - 本体这边：对度量建一个临时的简单指标，用 computeMetric 算（同一套实时读取、时区、过滤、币种），只取这个来源的记录；
 * - 平台这边：用运行者的凭据调数据包指定的读动作（按标准动作的分页约定翻页），按 total 取值求和；
 * - 结果带差异百分比、是否在容差内、差异来源提示（币种、时区、截断）。不落盘。
 */
import { ApiError, resources, type Context } from "../../store";
import { callIntegration, engineMaxResponseBytes } from "../../integrations/engine.ts";
import { msg, type Params } from "../../../shared/i18n/index.ts";
import { applyMapExpr, getPointer, setPointer } from "../../../shared/ontology/map-expr.ts";
import { renderInput } from "../../../shared/ontology/template.ts";
import { sourcePlatform, standardAction } from "../../../shared/ontology/standard-actions.ts";
import { platformLabel } from "../../../shared/ontology/labels.ts";
import { resolvePeriod, type Period } from "../../../shared/ontology/time.ts";
import { compareTotals, type TotalsComparison } from "../../../shared/ontology/build/reconcile.ts";
import type { MapExpr, MetricDef, Platform, SourceBinding } from "../../../shared/ontology/types.ts";
import type { IntegrationConfig, Resource } from "../../../shared/types";
import { computeMetric, type Note } from "../metrics.ts";
import { LIVE_MAX_CALLS } from "../live.ts";
import type { OntologyRuntime, RuntimeMetric } from "../runtime.ts";

/** 数据包里的对账项（M2-2 PlatformPack.reconcile；total 可以带 scale，例如 Google 的 cost_micros） */
export type ReconcileSpec = {
  /** 度量名（公共本体） */
  measure: string;
  /** 平台原生合计用的读动作（标准读动作名） */
  action: string;
  /** 动作的入参模板：{{setting.x}} {{range.from}} {{range.to}} */
  input: Record<string, unknown>;
  /** 合计在响应里的位置：JSON Pointer 或带 scale 的取值；给了 items 时对每条记录取值再相加 */
  total: MapExpr;
  /** 记录数组的位置（Meta 的 /data、Google 的 /results） */
  items?: string;
  /** 取到的值再乘这个数（数据包写法：total 是指针、scale 单独写；Google 的 cost_micros × 1e-6） */
  scale?: number;
  /** 容差（0.01 = ±1%） */
  tolerance: number;
  /** 只对这个平台的来源（不给就按集成里有没有这个动作判断） */
  platform?: Platform;
  title?: string;
};

export type ReconcileResult = {
  measure: string;
  title: string;
  source: string;
  platform: Platform;
  integration: string;
  comparison?: TotalsComparison;
  /** 算不了的原因（没接集成、没连接、度量不存在……） */
  error?: Note;
};

export type ReconcileReport = { period: { from: string; to: string }; results: ReconcileResult[]; allWithin: boolean; notes: Note[] };

async function integrationsBySlug(ctx: Context): Promise<Map<string, Resource<IntegrationConfig>>> {
  const out = new Map<string, Resource<IntegrationConfig>>();
  for (const r of await resources(ctx, "integration")) {
    const slug = (r.data as IntegrationConfig | undefined)?.slug;
    if (slug && !out.has(slug)) out.set(slug, r as Resource<IntegrationConfig>);
  }
  return out;
}

const num = (v: unknown): number | null => {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
};

/** 平台原生合计：调读动作、翻页、取值相加 */
async function platformTotal(ctx: Context, integ: Resource<IntegrationConfig>, platform: Platform, spec: ReconcileSpec, range: { from: string; to: string }, setting: Record<string, unknown>, signal?: AbortSignal): Promise<{ total: number | null } | { error: Note }> {
  const page = standardAction(platform, spec.action)?.page;
  let input = renderInput(structuredClone(spec.input), { setting, range, page: page?.size ? { size: page.size.value } : {} });
  if (page?.size?.param && getPointer(input, page.size.param) === undefined) input = setPointer(input, page.size.param, page.size.value);
  let total: number | null = null;
  for (let call = 0; call < LIVE_MAX_CALLS; call++) {
    let res;
    try {
      res = await callIntegration(ctx, integ, spec.action, input, { signal, maxBytes: engineMaxResponseBytes() });
    } catch (e) {
      if (e instanceof ApiError) return { error: e.code === "integration_not_connected" ? { message: msg("「{name}」还没连接，连接后才能对账"), params: { name: integ.name } } : { message: e.source, params: e.params } };
      throw e;
    }
    if (!res.ok) return { error: { message: msg("「{name}」返回了错误（HTTP {status}），这次没对上账"), params: { name: integ.name, status: res.status } } };
    const data = res.data;
    const records = spec.items ? getPointer(data, spec.items) : [data];
    for (const rec of Array.isArray(records) ? records : records ? [records] : []) {
      const v = num(applyMapExpr(rec, spec.total, { setting }));
      if (v !== null) total = (total ?? 0) + v * (spec.scale ?? 1);
    }
    if (!spec.items || !page || page.style !== "cursor") break;
    const more = page.hasNext ? getPointer(data, page.hasNext) : true;
    const next = page.next ? getPointer(data, page.next) : undefined;
    if (!more || next === undefined || next === null || next === "") break;
    input = setPointer(input, page.param, next);
  }
  return { total: total === null ? 0 : Math.round(total * 1e6) / 1e6 };
}

/** 能把一个来源的记录单独挑出来的属性（各来源映射成不同常量的属性，例如 platform） */
function isolateBy(sources: SourceBinding[], s: SourceBinding): Record<string, unknown> | null {
  if (sources.length === 1) return {};
  for (const prop of Object.keys(s.map)) {
    const consts = sources.map((x) => {
      const m = x.map[prop];
      return m && typeof m === "object" && "const" in m ? JSON.stringify(m.const) : null;
    });
    if (consts.every((c) => c !== null) && new Set(consts).size === sources.length) return { [prop]: (s.map[prop] as { const: unknown }).const };
  }
  return null;
}

/**
 * 按数据包的对账项逐个对账。rt 用 loadRuntime（发布版或 draft: true）；period 默认最近 7 天（平台回补窗口外的数更稳）。
 */
export async function reconcile(ctx: Context, rt: OntologyRuntime, specs: ReconcileSpec[], o: { period?: Period; signal?: AbortSignal } = {}): Promise<ReconcileReport> {
  const tz = rt.settings.timezone || "UTC";
  const period = resolvePeriod(o.period ?? "last_7_days", tz);
  const integrations = await integrationsBySlug(ctx);
  const results: ReconcileResult[] = [];
  for (const spec of specs) {
    const measure = rt.measures.get(spec.measure);
    const title = spec.title ?? measure?.title ?? spec.measure;
    if (!measure || !rt.core) {
      results.push({ measure: spec.measure, title, source: "", platform: spec.platform ?? "unknown", integration: "", error: { message: msg("没有度量「{name}」，这一项没法对账"), params: { name: spec.measure } } });
      continue;
    }
    const type = rt.types.get(measure.onType);
    const sources = type?.sources ?? [];
    const picked = sources.filter((s) => (spec.platform ? sourcePlatform(s) === spec.platform : true) && (integrations.get(s.integration)?.data.actions ?? []).some((a) => a.name === spec.action));
    if (!picked.length) {
      const s = sources.find((x) => !spec.platform || sourcePlatform(x) === spec.platform);
      const label = platformLabel(spec.platform ?? (s ? sourcePlatform(s) : "unknown"), s?.integration ?? "");
      results.push({ measure: spec.measure, title, source: label, platform: spec.platform ?? "unknown", integration: s?.integration ?? "", error: s && integrations.get(s.integration) ? { message: msg("集成「{name}」没有对账要用的读动作「{action}」：让 Kumi 补上"), params: { name: integrations.get(s.integration)!.name, action: spec.action } } : { message: msg("还没接入{platform}，接入后才能对账"), params: { platform: label || spec.platform || "" } } });
      continue;
    }
    // 临时的简单指标：只有这个度量、没有维度
    const isCurrency = !!measure.property && type?.properties.find((p) => p.name === measure.property)?.type === "currency";
    const def: MetricDef = { name: `__reconcile_${spec.measure}`, title, description: "", type: "simple", measure: spec.measure, dimensions: [], grains: ["day"], timezone: tz, currency: rt.settings.currency, perspective: "platform", format: isCurrency ? "currency" : "number", version: 1, availability: { live: true } };
    const temp: RuntimeMetric = { def, name: def.name, ontologyId: rt.core.id, v: rt.core.v, definitionHash: rt.core.definitionHash, scope: "core" };
    const rt2: OntologyRuntime = { ...rt, metrics: new Map(rt.metrics).set(def.name, temp) };
    for (const s of picked) {
      const platform = sourcePlatform(s);
      const integ = integrations.get(s.integration)!;
      const source = platformLabel(platform, integ.name);
      const base = { measure: spec.measure, title, source, platform, integration: s.integration };
      const filters = isolateBy(sources, s);
      if (filters === null) {
        results.push({ ...base, error: { message: msg("「{type}」有多个来源，分不出哪些记录来自{source}，这一项没法单独对账"), params: { type: type?.title ?? measure.onType, source } } });
        continue;
      }
      let ours: number | null = null;
      let truncated = false;
      let currency: string | undefined;
      try {
        const r = await computeMetric(ctx, rt2, { metric: def.name, period, filters, signal: o.signal });
        truncated = r.truncated;
        if (r.totals && r.totals.length > 1) {
          results.push({ ...base, error: { message: msg("{source}的数据有多个币种（{currencies}），按币种分开对账"), params: { source, currencies: r.totals.map((t) => t.currency).join("、") } } });
          continue;
        }
        ours = r.total.value ?? 0;
        currency = r.currency;
      } catch (e) {
        if (e instanceof ApiError) {
          results.push({ ...base, error: { message: e.source, params: e.params as Params } });
          continue;
        }
        throw e;
      }
      const theirs = await platformTotal(ctx, integ, platform, spec, period, rt.settings.values ?? {}, o.signal);
      if ("error" in theirs) {
        results.push({ ...base, error: theirs.error });
        continue;
      }
      const comparison = compareTotals(ours, theirs.total, spec.tolerance, { title, source, truncated, currencies: { ours: currency } });
      results.push({ ...base, comparison });
    }
  }
  const allWithin = results.length > 0 && results.every((r) => r.comparison?.within);
  const ok = results.filter((r) => r.comparison?.within).length;
  const notes: Note[] = [{ message: msg("对账 {from} 到 {to}：{ok} / {n} 项在容差内"), params: { from: period.from, to: period.to, ok, n: results.length } }];
  return { period, results, allWithin, notes };
}
