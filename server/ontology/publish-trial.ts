/**
 * 发布前的试算（本体实测 2026-10-27 P0-2：Gemini 把「ROAS（自有口径）」的分子换成一个没有数据的新字段，发布后分子、分母都是 0，
 * 团队指标被改坏了，确认卡上看不出来）。复用发布门槛（publishCheck / publish 的 problems）与指标试算（同一套 computeMetric）：
 * 这次口径变了的指标（口径签名不同，或新加的）按改后的定义算最近 30 天，改了的再按已发布的算一次对照——
 *   - 比率的分子 / 分母改之前有数、改之后一个数都没有（换成了没有数据的字段）；
 *   - 改之前算得出数、改之后算不出（0 ÷ 0、全空）；
 *   - 分子有数、分母一直是 0（新加的也算）。
 * 这些拦下发布，原因和改法用业务话写（有现成的同名指标时点名用它）。算不了的（要先同步、取数出错、超时）不拦——没有证据就不挡。
 * 要取平台数据，所以在发布事务外面算（publish.ts 把结果和草稿哈希一起带进事务）。只给人发布（kind = publish）。
 */
import type { Context } from "../store";
import { msg } from "../../shared/i18n/index.ts";
import { issue, type Issue } from "../../shared/ontology/issues.ts";
import { normalizeText } from "../../shared/ontology/normalize-text.ts";
import { scopedName } from "../../shared/ontology/names.ts";
import { isMetricReuse, type Layer, type MetricDef, type OntologyDef } from "../../shared/ontology/types.ts";
import { metricSignature } from "../../shared/ontology/version.ts";

export const TRIAL_PERIOD = "last_30_days";
/** 一次发布最多试算几个改了口径的指标（每个最多算两次） */
export const TRIAL_MAX_METRICS = 6;
/** 每次试算的时限 */
export const TRIAL_TIMEOUT_MS = 15_000;

export const TRIAL_PART_EMPTY = msg("「{metric}」按改后的算法试算最近 30 天，「{part}」一个数都取不到，算不出结果（改之前是 {before}）。发布后大家问到它都会是空的。改法：换成已经有数的字段或现成的指标，或撤回这次改动、保持原来的算法");
export const TRIAL_PART_EMPTY_USE = msg("「{metric}」按改后的算法试算最近 30 天，「{part}」一个数都取不到，算不出结果（改之前是 {before}）。发布后大家问到它都会是空的。改法：直接用现成的指标「{suggest}」，或撤回这次改动、保持原来的算法");
export const TRIAL_EMPTY = msg("「{metric}」按改后的算法试算最近 30 天算不出结果（改之前是 {before}）。发布后大家问到它都会是空的。改法：换成已经有数的字段或现成的指标，或撤回这次改动、保持原来的算法");
export const TRIAL_DEN_ZERO = msg("「{metric}」按改后的算法试算最近 30 天，分母「{part}」一直是 0，算不出结果。改法：分母换成有数的量，或撤回这次改动");

type Total = { value: number | null; numerator?: number | null; denominator?: number | null };
type Calc = { total: Total; parts?: { numerator?: string; denominator?: string } } | null;

const finite = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const shown = (v: number) => String(Math.round(v * 100) / 100);

/**
 * 这次口径变了的指标（本地名）：已发布过、口径签名变了的。新加的不试算（没有改坏的对照：广告停投、刚开始记留资时分母本来就是 0），
 * 第一次发布（套模板、先答后建）也不试算
 */
export function changedMetrics(published: OntologyDef | null, next: OntologyDef): string[] {
  if (!published) return [];
  const out: string[] = [];
  for (const m of next.metrics) {
    if (isMetricReuse(m)) continue;
    const before = published.metrics.find((x) => !isMetricReuse(x) && x.name === m.name);
    if (before && metricSignature(published, m.name) !== metricSignature(next, m.name)) out.push(m.name);
  }
  return out;
}

/** 同一份草稿（本体 + 草稿哈希 + 已发布版本）的试算结果留一会儿：发布对话框、检查卡、等前后对比时反复读检查，不重复取数 */
const cache = new Map<string, { at: number; issues: Promise<Issue[]> }>();
const CACHE_MS = 10 * 60_000;

/** 带缓存的试算（key 由调用方给：工作空间、本体、草稿哈希、已发布版本） */
export function cachedTrialProblems(ctx: Context, key: string, o: Parameters<typeof trialProblems>[1]): Promise<Issue[]> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.issues;
  if (cache.size > 200) cache.delete(cache.keys().next().value!);
  const issues = trialProblems(ctx, o).catch((e) => {
    cache.delete(key);
    throw e;
  });
  cache.set(key, { at: Date.now(), issues });
  return issues;
}

/**
 * 试算出来的问题（空 = 没发现问题）。o.id：本体 id；o.next：要发布的定义（已分配槽位与 availability）。
 * 只读：不写库、不改草稿。
 */
export async function trialProblems(ctx: Context, o: { id: string; layer: Layer; slug: string; published: OntologyDef | null; next: OntologyDef }): Promise<Issue[]> {
  const names = changedMetrics(o.published, o.next).slice(0, TRIAL_MAX_METRICS);
  if (!names.length) return [];
  const { loadRuntime, measureOf } = await import("./runtime.ts");
  const { computeMetric } = await import("./metrics.ts");
  const full = (n: string) => scopedName(o.layer, o.slug, n);
  let draftRt: Awaited<ReturnType<typeof loadRuntime>>;
  let pubRt: Awaited<ReturnType<typeof loadRuntime>> | null = null;
  try {
    draftRt = await loadRuntime(ctx, { ids: [o.id] }, { draft: true, drafts: { [o.id]: o.next } });
    if (o.published) pubRt = await loadRuntime(ctx, { ids: [o.id] });
  } catch (e) {
    console.warn("[ontology] 发布试算装不起运行时，不拦：" + (e instanceof Error ? e.message : String(e)));
    return [];
  }
  const calc = async (rt: typeof draftRt, name: string): Promise<Calc> => {
    const m = rt.metrics.get(name);
    if (!m) return null;
    try {
      const r = await computeMetric(ctx, rt, { metric: name, period: TRIAL_PERIOD, signal: AbortSignal.timeout(TRIAL_TIMEOUT_MS) });
      if (r.totals?.length || r.truncated || r.sourceErrors?.length) return null;
      const d = m.def as { type?: string; numerator?: string; denominator?: string };
      const title = (x?: string) => (x ? measureOf(rt, m, x)?.title || undefined : undefined);
      return { total: r.total, ...(d.type === "ratio" ? { parts: { numerator: title(d.numerator), denominator: title(d.denominator) } } : {}) };
    } catch {
      // 要先同步、暂不可算、取数出错、超时：没有证据，不拦
      return null;
    }
  };
  const one = async (local: string): Promise<Issue | null> => {
    const name = full(local);
    const def = draftRt.metrics.get(name)?.def as MetricDef | undefined;
    if (!def) return null;
    // 改之前、改之后同时算
    const [now, was] = await Promise.all([calc(draftRt, name), pubRt ? calc(pubRt, name) : Promise.resolve(null)]);
    if (!now || !was || !finite(was.total.value)) return null;
    const title = def.title || local;
    const t = now.total;
    const path = `metrics.${local}`;
    const before = shown(was.total.value);
    // 改之前分母有数、改之后分母一直是 0，分子有数
    if (def.type === "ratio" && finite(t.numerator) && t.numerator !== 0 && t.denominator === 0 && finite(was.total.denominator) && was.total.denominator !== 0)
      return issue("trial_empty", path, TRIAL_DEN_ZERO, { metric: title, part: now.parts?.denominator ?? "" });
    // 比率：改之前有数的分子 / 分母，改之后一个数都没有
    if (def.type === "ratio") {
      const empty = (["numerator", "denominator"] as const).find((k) => finite(was.total[k]) && was.total[k] !== 0 && (t[k] === 0 || t[k] === null || t[k] === undefined));
      if (empty) {
        const part = now.parts?.[empty] ?? "";
        const suggest = suggestMetric(draftRt, part, name);
        return suggest ? issue("trial_empty", path, TRIAL_PART_EMPTY_USE, { metric: title, part, before, suggest }) : issue("trial_empty", path, TRIAL_PART_EMPTY, { metric: title, part, before });
      }
    }
    // 改之前算得出（不是 0），改之后算不出或全是 0
    if (was.total.value !== 0 && (!finite(t.value) || t.value === 0)) return issue("trial_empty", path, TRIAL_EMPTY, { metric: title, before });
    return null;
  };
  return (await Promise.all(names.map(one))).filter((x): x is Issue => !!x);
}

/** 现成的、同名的指标（「净销售额（扣退款）」这个量本体里已经有现成的指标）：改法里点名用它 */
function suggestMetric(rt: { metrics: Map<string, { name: string; def: MetricDef }> }, title: string, self: string): string | null {
  const want = normalizeText(title);
  if (want.length < 2) return null;
  for (const m of rt.metrics.values()) if (m.name !== self && normalizeText(m.def.title ?? "") === want) return m.def.title;
  return null;
}
