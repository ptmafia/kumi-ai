// 背景信息的检索与引用（feat/ctx-inventory）：按「时间 + 关联 + 来源」从团队维护的背景信息里找出和问题有关的条目，
// 外部事件（feat/ctx-signals：天气、节假日、热点）通过 registerContextProvider 接进同一个接口。
// - 时间：条目的生效期间和问题的期间（往前多看 14 天：档期刚结束、竞品刚降价都算）有重叠；
// - 关联：条目关联的商品 / 活动 / 品类和问题里提到的对象对得上（活动会先展开成它的主推商品和品类）；
// - 关键词：条目的标题或关联值出现在用户原话里、或关键词出现在条目里——**只加分排序，不过滤**（语言无关设计 #62：用户换一种语言问，条目照样给）；
// - id：模型传了条目 id（之前查到的）就总给、排最前，不受期间和对象限制；
// - 策略、进行中的目标：总是给（给建议必须符合策略；目标给出实际值、达成率和差距）。
// 只读；每条都带来源（对话录入 / 上传的文件 / 同步的表格或页面）和录入时间，Kumi 引用时照写，没有条目就不说。
import { ApiError, type Context } from "../../store";
import type { Locale } from "../../../shared/i18n/index.ts";
import { addDays, resolvePeriod, type DateRange, type Period } from "../../../shared/ontology/time.ts";
import { dateInZone, ExprError } from "../../../shared/ontology/expr.ts";
import { CONTEXT_ENTRIES_MAX, CONTEXT_SOURCE_PROP, contextRole, isContextType, overlaps, textLang, type ContextEntry, type ContextQuery, type ContextWhy } from "../../../shared/ontology/context.ts";
import { maskRecord } from "../../../shared/ontology/pii.ts";
import { fold } from "../../../shared/text/fold.ts";
import { pickName } from "../rt-names.ts";
import { computeMetric, findMetric } from "../metrics.ts";
import { queryObjects } from "../objects.ts";
import type { OntologyRuntime, RuntimeType } from "../runtime.ts";
import { duplicateGroups, SIMILAR_TEXT } from "./similar.ts";
import type { TrustRecord } from "../../../shared/ontology/trust.ts";
import { campaignStock, findProduct, productCatalog, splitNames, stockSentence, type CampaignRef, type StockResult } from "./stock.ts";

/**
 * 其他来源（A/B 测试结论 server/abtests/learning.ts 等）：给同一个查询，返回同一种条目。
 * usage 给了时这一类出现在结果的 types 里（Kumi 知道有这一类、查到几条、什么时候用）。
 */
export type ContextProvider = {
  id: string;
  /** 类别名（给了 locale 时按读的人的语言） */
  title: string | ((ui: Locale) => string);
  find: (ctx: Context, rt: OntologyRuntime, q: ContextQuery, o: { signal?: AbortSignal; today: string }) => Promise<ContextEntry[]>;
  /** 给了时这一类出现在结果的 types 里（条数 = 这次查到的条数） */
  usage?: string | ((ui: Locale) => string);
  locale?: (ctx: Context) => Promise<Locale>;
};
const providers = new Map<string, ContextProvider>();
export function registerContextProvider(p: ContextProvider): () => void {
  providers.set(p.id, p);
  return () => providers.delete(p.id);
}
export const contextProviders = () => [...providers.values()];

export type GoalProgress = {
  goal: string;
  metric: string;
  period: DateRange;
  /** 到今天为止（期间还没结束时截到今天） */
  measured: DateRange;
  target: number;
  direction: "at_least" | "at_most";
  actual: number | null;
  /** 实际 ÷ 目标 */
  attainment: number | null;
  /** 不低于：还差多少（目标 − 实际，已达成为 0）；不高于：还剩多少空间（目标 − 实际，超了是负数） */
  gap: number | null;
  /** 期间过了多少（0–1）；可加总的指标按这个进度推到期末 */
  elapsed: number;
  projected: number | null;
  status: "met" | "on_track" | "behind" | "exceeded" | "unknown";
  scope: string[];
  currency?: string;
  error?: string;
};

export type ContextResult = {
  entries: ContextEntry[];
  /** 本体里有哪几类背景信息（含没命中的，方便说「代言人里没有这段时间的记录」） */
  types: {
    name: string;
    title: string;
    kind: string;
    usage: string;
    /** 这一类的全部条数 */
    count: number;
    /** 这次返回了几条（和 entries 里这一类的条数一致） */
    returned: number;
    /** 没返回的：不在这个时间段（带标题与日期，最多 3 条）、和问到的对象 / 关键词无关、超出一次最多几条 */
    outside?: { n: number; samples: string[] };
    unrelated?: number;
    overLimit?: number;
  }[];
  goals: GoalProgress[];
  stock: StockResult | null;
  stockNotes: string[];
  truncated: boolean;
  errors: string[];
  /** 结果里有外部来源的内容（只当资料；之后写记忆要确认） */
  external: boolean;
  /** 外部信号设置（实时天气按它的地区坐标查） */
  signalSettings: unknown;
  /** 可能重复的几组（同一类、同一时间段、同一关联……，server/ontology/context/similar.ts）：引用时只引一条，并问用户要不要删掉多余的 */
  duplicates: { type: string; typeTitle: string; why: string; entries: { id: string; title: string }[] }[];
};

const norm = (s: unknown) => fold(String(s ?? ""));
const ymd = (v: unknown): string | null => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
const LOOKBACK_DAYS = 14;
const ROWS_PER_TYPE = 500;
const GOALS_MAX = 8;

function fmtDate(d: string | null | undefined): string {
  if (!d) return "";
  const [, m, day] = d.split("-");
  return `${Number(m)}/${Number(day)}`;
}

/** 一类背景信息的全部条目（最多 500 条） */
export async function rowsOf(ctx: Context, rt: OntologyRuntime, t: RuntimeType): Promise<{ rows: Record<string, unknown>[]; truncated: boolean }> {
  const rows: Record<string, unknown>[] = [];
  let cursor: string | null = null;
  do {
    const r = await queryObjects(ctx, rt, t.name, { limit: 200, ...(cursor ? { cursor } : {}) });
    rows.push(...(r.rows as Record<string, unknown>[]));
    cursor = r.nextCursor;
  } while (cursor && rows.length < ROWS_PER_TYPE);
  return { rows: maskRecordList(t, rows), truncated: !!cursor };
}
const maskRecordList = (t: RuntimeType, rows: Record<string, unknown>[]) => rows.map((r) => maskRecord(t.properties, r));

/** 问题里提到的对象 → 用来对条目的名字（活动展开成主推商品与品类） */
async function expandObjects(ctx: Context, rt: OntologyRuntime, names: string[], o: { signal?: AbortSignal }): Promise<{ names: Set<string>; campaigns: CampaignRef[]; stock: StockResult | null; errors: string[] }> {
  const out = new Set(names.map(norm).filter(Boolean));
  const errors: string[] = [];
  const campaigns: CampaignRef[] = [];
  if (!names.length) return { names: out, campaigns, stock: null, errors };
  // 哪些名字是广告活动：实时取活动列表按名称对（最多 1,000 个）
  if (rt.types.has("campaign")) {
    try {
      const { fetchLive } = await import("../live.ts");
      const r = await fetchLive(ctx, rt, "campaign", { signal: o.signal });
      for (const n of names) {
        const k = norm(n);
        const hit = r.rows.find((x) => norm(x.name) === k || norm(x.external_id) === k) ?? (k.length >= 2 ? r.rows.find((x) => norm(x.name).includes(k)) : undefined);
        if (hit) campaigns.push({ oid: String(hit._oid), id: String(hit.external_id ?? ""), name: String(hit.name ?? n) });
      }
    } catch (e) {
      errors.push(e instanceof Error ? e.message : String(e));
    }
  }
  let stock: StockResult | null = null;
  if (campaigns.length) {
    stock = await campaignStock(ctx, rt, campaigns, o).catch((e) => {
      errors.push(e instanceof Error ? e.message : String(e));
      return null;
    });
    for (const c of stock?.items ?? []) for (const p of c.products) (out.add(norm(p.title)), out.add(p.handle), p.type && out.add(norm(p.type)));
    for (const c of campaigns) out.add(norm(c.name));
  }
  // 问题里直接提到的商品（不是活动）→ 品类（季节主题按品类对）：只按名称 / 链接名精确取这几件商品，不翻全店
  const productNames = names.filter((n) => !campaigns.some((c) => norm(c.name) === norm(n)));
  if (productNames.length && rt.types.has("product")) {
    const cat = await productCatalog(ctx, rt, { signal: o.signal, handles: productNames, titles: productNames, variants: false, fallback: false }).catch(() => null);
    for (const n of productNames) {
      const p = cat ? findProduct(cat.products, n, true) : null;
      if (p?.type) out.add(norm(p.type));
      if (p) out.add(norm(p.title));
    }
  }
  return { names: out, campaigns, stock, errors };
}

/** 条目关联值里有没有对上的名字（互相包含，至少 2 个字） */
const matches = (values: string[], names: Set<string>) =>
  values.some((v) => {
    const k = norm(v);
    if (!k) return false;
    for (const n of names) if (n === k || (n.length >= 2 && k.includes(n)) || (k.length >= 2 && n.includes(k))) return true;
    return false;
  });

/** 目标：按目标期间（截到今天）算实际值，和目标比 */
export async function goalProgress(ctx: Context, rt: OntologyRuntime, t: RuntimeType, r: Record<string, unknown>, today: string, o: { signal?: AbortSignal }): Promise<GoalProgress | null> {
  const g = t.context?.goal;
  const time = t.context?.time;
  if (!g) return null;
  const metricName = String(r[g.metric] ?? "").trim();
  const target = Number(r[g.target]);
  if (!metricName || !Number.isFinite(target)) return null;
  const from = ymd(time ? r[time.from] : null) ?? today.slice(0, 8) + "01";
  const to = ymd(time?.to ? r[time.to] : null) ?? today;
  const measuredTo = to < today ? to : today;
  const direction = String(r[g.direction ?? ""] ?? "") === "at_most" ? "at_most" : "at_least";
  const scope: string[] = [];
  const out: GoalProgress = { goal: String(r[t.titleProperty] ?? metricName), metric: metricName, period: { from, to }, measured: { from, to: measuredTo }, target, direction, actual: null, attainment: null, gap: null, elapsed: 0, projected: null, status: "unknown", scope };
  const total = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000) + 1;
  out.elapsed = from > today ? 0 : Math.min(1, total(from, measuredTo) / total(from, to));
  if (from > today) return out;
  try {
    // 先在目标所在的本体（一般是公共本体）里按名字、标题、同义词找：场景里同名的「花费」不算歧义
    const n = metricName.trim().toLowerCase();
    const own = [...rt.metrics.values()].filter((x) => x.ontologyId === t.ontologyId && [x.name, x.def.title, ...(x.def.synonyms ?? [])].some((v) => String(v ?? "").trim().toLowerCase() === n));
    const m = own.length === 1 ? own[0] : findMetric(rt, metricName);
    out.metric = m.def.title || m.name;
    const filters: Record<string, unknown> = {};
    const channel = g.channel ? String(r[g.channel] ?? "").trim() : "";
    if (channel && m.def.dimensions.includes("platform")) {
      const v = /meta|facebook|fb|instagram/i.test(channel) ? "meta" : /google/i.test(channel) ? "google_ads" : channel;
      filters.platform = v;
      scope.push(channel);
    }
    const campaign = g.campaign ? String(r[g.campaign] ?? "").trim() : "";
    if (campaign && m.def.dimensions.includes("campaign")) {
      filters.campaign = campaign;
      scope.push(campaign);
    }
    const res = await computeMetric(ctx, rt, { metric: m.name, period: { from, to: measuredTo }, ...(Object.keys(filters).length ? { filters } : {}), signal: o.signal });
    const actual = res.total.value;
    out.actual = actual;
    if (res.total.currency) out.currency = res.total.currency;
    if (actual !== null && target) {
      out.attainment = Math.round((actual / target) * 1000) / 1000;
      out.gap = Math.round((target - actual) * 100) / 100;
      // 可加总的（花费、订单金额）按进度推到期末；比率（ROAS、CPA）不推
      if (m.def.type === "simple" && out.elapsed > 0 && out.elapsed < 1) out.projected = Math.round((actual / out.elapsed) * 100) / 100;
      const done = measuredTo >= to;
      const basis = out.projected ?? actual;
      if (direction === "at_least") out.status = actual >= target ? "met" : done ? "behind" : basis >= target ? "on_track" : "behind";
      else out.status = actual > target ? "exceeded" : basis > target && !done ? "behind" : done ? "met" : "on_track";
      if (direction === "at_least" && out.gap < 0) out.gap = 0;
    }
  } catch (e) {
    out.error = e instanceof Error ? e.message : String(e);
  }
  return out;
}

/** 检索：给 Kumi 的 find_context、回答附带、外部事件共用 */
export async function findContext(ctx: Context, rt: OntologyRuntime, q: ContextQuery, o: { signal?: AbortSignal; now?: number; withGoals?: boolean } = {}): Promise<ContextResult> {
  const tz = rt.settings.timezone || "UTC";
  const today = dateInZone(o.now ?? Date.now(), tz);
  const period = q.period ?? null;
  const window = period ? { from: addDays(period.from, -LOOKBACK_DAYS), to: period.to } : null;
  const errors: string[] = [];
  const all = [...rt.types.values()].filter((t) => isContextType(t));
  const wanted = q.types?.length
    ? all.filter((t) => q.types!.some((n) => n === t.name || pickName(new Map([[t.name, t]]), n, (x) => [x.title, ...(x.synonyms ?? [])]) === t.name))
    : all;
  const expanded = await expandObjects(ctx, rt, q.objects ?? [], o);
  errors.push(...expanded.errors);
  // 用户原话、关键词：fold 后比较（大小写、全半角、重音），只用来加分
  const about = fold(q.about ?? "");
  const keywords = [...new Set((q.keywords ?? []).map(fold).filter((k) => k.length >= 2))];
  const ids = new Set((q.ids ?? []).map((x) => String(x).trim()).filter(Boolean));
  const entries: (ContextEntry & { score: number; sortDate: string })[] = [];
  const types: ContextResult["types"] = [];
  const goals: GoalProgress[] = [];
  const duplicates: ContextResult["duplicates"] = [];
  let truncated = false;
  for (const t of wanted) {
    const c = t.context!;
    // 外部事件（kind signal）按地区、关键词检索，在下面和没写说明的事件型背景表一起查
    if (c.kind === "signal") continue;
    const { rows, truncated: cut } = await rowsOf(ctx, rt, t).catch((e) => {
      errors.push(e instanceof Error ? e.message : String(e));
      return { rows: [] as Record<string, unknown>[], truncated: false };
    });
    truncated ||= cut;
    const tinfo: ContextResult["types"][number] = { name: t.name, title: t.title || t.name, kind: c.kind, usage: c.usage, count: rows.length, returned: 0 };
    types.push(tinfo);
    // 没返回的条目记下原因（演示复测：代言档期 10/20 起，按本月至今查时模型不知道还有这一条）
    const outsideOf = (r: Record<string, unknown>, from: string | null, to: string | null) => {
      tinfo.outside ??= { n: 0, samples: [] };
      tinfo.outside.n++;
      if (tinfo.outside.samples.length < 3) tinfo.outside.samples.push(`「${String(r[t.titleProperty] ?? "").slice(0, 40)}」（${from ? fmtDate(from) : ""}${to && to !== from ? `–${fmtDate(to)}` : from && c.time?.to ? " 起" : ""}${!from && to ? `到 ${fmtDate(to)}` : ""}）`);
    };
    const unrelated = () => (tinfo.unrelated = (tinfo.unrelated ?? 0) + 1);
    for (const g of duplicateGroups(t, rows))
      if (duplicates.length < 5) duplicates.push({ type: t.name, typeTitle: t.title || t.name, why: SIMILAR_TEXT[g.reason], entries: g.rows.map((r) => ({ id: String(r._oid), title: String(r[t.titleProperty] ?? "").slice(0, 80) })) });
    if (c.kind === "mapping" && !q.types?.length) continue; // 对照表只用来对活动 → 商品（库存里已经体现）
    const props = t.properties.filter((p) => !p.retired);
    for (const r of rows) {
      const from = c.time ? ymd(r[c.time.from]) : null;
      const to = c.time?.to ? ymd(r[c.time.to]) : null;
      const span = { from, to: c.time?.to ? to : from };
      const timeOk = !c.time || !window ? true : !from && !to ? true : overlaps(c.time.to ? { from, to } : { from, to: from }, window);
      const relVals = (c.relates ?? []).flatMap((x) => splitNames(r[x.property]));
      const title = String(r[t.titleProperty] ?? "");
      const why: ContextWhy[] = [];
      const asked = ids.has(String(r._oid));
      if (asked) why.push("id");
      if (relVals.length && matches(relVals, expanded.names)) why.push("object");
      const said = (about && [title, ...relVals].some((v) => fold(v).length >= 2 && about.includes(fold(v)))) || (keywords.length && keywords.some((k) => fold([title, ...relVals, ...Object.values(r).filter((x) => typeof x === "string")].join(" ")).includes(k)));
      if (said) why.push("keyword");
      const standing = c.kind === "strategy" || c.kind === "goal";
      // 策略：还在生效（或问的期间里生效）就给；目标：期间和问题（没给就是今天）重叠
      const activeNow = !c.time || ((!from || from <= (period?.to ?? today)) && (!to || to >= (period?.from ?? today)));
      // 有时间字段、却一个日期都没填：当长期有效（演示复测：日文版季节主题没填起止日期，按时间查就漏了）
      const undated = !!c.time && !from && !to;
      if (asked) {
        // 点名要的条目：不按期间、对象筛
      } else if (standing) {
        if (!activeNow) {
          outsideOf(r, from, to);
          continue;
        }
        why.push("standing");
      } else {
        if (!timeOk) {
          outsideOf(r, from, to);
          continue;
        }
        if (window && c.time && (from || to)) why.push("time");
        // 问到了具体对象（关联结构）：只给对得上的，和没有关联的（例如全局的竞品动态）。用户原话、关键词不收窄（#62）
        const narrowed = (q.objects?.length ?? 0) > 0;
        if (narrowed && !why.includes("object") && relVals.length) {
          unrelated();
          continue;
        }
        if (undated && !why.length) why.push("standing");
        // 没有时间字段的一类（长期有效的事实）：总在候选里，关键词只决定先后
        if (!c.time && !why.length) why.push("standing");
        if (!why.length && !narrowed && !window) why.push("time");
      }
      if (!why.length) {
        unrelated();
        continue;
      }
      const fields: Record<string, unknown> = {};
      for (const p of props) if (p.name !== CONTEXT_SOURCE_PROP && r[p.name] !== null && r[p.name] !== undefined && r[p.name] !== "") fields[p.title || p.name] = r[p.name];
      const at = typeof r._createdAt === "number" ? (r._createdAt as number) : null;
      const label = String(r[CONTEXT_SOURCE_PROP] ?? "").trim() || "团队录入";
      const when = from ? (span.to && span.to !== from ? `${fmtDate(from)}–${fmtDate(span.to)}` : c.time?.to ? `${fmtDate(from)} 起` : fmtDate(from)) : "";
      const relates = (c.relates ?? []).flatMap((x) => splitNames(r[x.property]).map((v) => ({ type: rt.types.get(x.type)?.title || x.type, title: v })));
      entries.push({
        type: t.name,
        typeTitle: t.title || t.name,
        kind: c.kind,
        id: String(r._oid),
        title,
        fields,
        ...(c.time ? { time: { from, to: span.to } } : {}),
        ...(relates.length ? { relates } : {}),
        source: { label, at },
        why,
        ...(() => {
          const lang = textLang([title, ...props.filter((p) => (p.type === "text" || p.type === "long_text") && p.name !== CONTEXT_SOURCE_PROP).map((p) => String(r[p.name] ?? ""))].join(" "));
          return lang ? { lang } : {};
        })(),
        cite: `「${title}」（${t.title || t.name}${when ? `，${when}` : ""}；来源：${label}${at ? `，${fmtDate(dateInZone(at, tz))} 录入` : ""}）`,
        score: (asked ? 10 : 0) + (why.includes("object") ? 4 : 0) + (why.includes("keyword") ? 2 : 0) + (why.includes("time") ? 1 : 0) + (standing ? 3 : 0),
        sortDate: span.to || from || "",
      });
      // 目标逐条实时算实际值：一次最多算 GOALS_MAX 条（再多的只列条目，不算）
      if (c.kind === "goal" && o.withGoals !== false && goals.length < GOALS_MAX) {
        const gp = await goalProgress(ctx, rt, t, r, today, o);
        if (gp) goals.push(gp);
      }
    }
  }
  // 外部事件（天气、节假日、热点……；server/ontology/signals/find.ts）：按期间、地区、关键词（问到的对象与展开出的商品、品类）
  let external = false;
  let signalSettings: unknown = null;
  {
    const { signalEntries } = await import("../signals/find.ts");
    const names = [...new Set([...(q.objects ?? []), ...(q.keywords ?? []), ...expanded.names])].filter((x) => x.trim().length >= 2);
    const got = await signalEntries(ctx, rt, q, { names, today, limit: CONTEXT_ENTRIES_MAX }).catch((e) => {
      errors.push(e instanceof Error ? e.message : String(e));
      return null;
    });
    if (got) {
      signalSettings = got.settings;
      truncated ||= got.truncated;
      for (const t of got.types) if (!types.some((x) => x.name === t.name)) types.push({ name: t.name, title: t.title, kind: "signal", usage: rt.types.get(t.name)?.context?.usage ?? "", count: t.count, returned: 0 });
      for (const e of got.entries) {
        external ||= !!e.external;
        entries.push({ ...e, score: (e.why.includes("keyword") ? 2 : 0) + (e.why.includes("object") ? 3 : 0) + 1, sortDate: e.time?.to || e.time?.from || "" });
      }
    }
  }
  // 其他来源（registerContextProvider）
  for (const p of providers.values()) {
    try {
      const got = await p.find(ctx, rt, q, { signal: o.signal, today });
      for (const e of got) (external ||= !!e.external), entries.push({ ...e, score: (e.why.includes("id") ? 10 : 0) + (e.why.includes("object") ? 4 : 0) + (e.why.includes("keyword") ? 2 : 0) + (e.why.includes("time") ? 1 : 0), sortDate: e.time?.to || e.time?.from || "" });
      if (p.usage && got.length && !types.some((x) => x.name === p.id)) {
        const ui = p.locale ? await p.locale(ctx).catch(() => "zh" as Locale) : "zh";
        const text = (v: string | ((u: Locale) => string)) => (typeof v === "function" ? v(ui) : v);
        types.push({ name: p.id, title: text(p.title), kind: "fact", usage: text(p.usage), count: got.length, returned: 0 });
      }
    } catch (e) {
      errors.push(`${typeof p.title === "function" ? p.title("zh") : p.title}：${e instanceof Error ? e.message : String(e)}`);
    }
  }
  entries.sort((a, b) => b.score - a.score || b.sortDate.localeCompare(a.sortDate));
  const limit = Math.max(1, Math.min(q.limit ?? CONTEXT_ENTRIES_MAX, CONTEXT_ENTRIES_MAX));
  const stock = expanded.stock;
  const picked = entries.slice(0, limit).map(({ score: _s, sortDate: _d, ...e }) => e);
  // 每类实际返回了几条；被一次最多几条截掉的写清
  for (const t of types) {
    t.returned = picked.filter((e) => e.type === t.name).length;
    const selected = entries.filter((e) => e.type === t.name).length;
    if (selected > t.returned) t.overLimit = selected - t.returned;
  }
  const stockNotes = (stock?.items ?? []).map((s) => stockSentence(s, stock!.threshold)).filter((x): x is string => !!x);
  return {
    entries: picked,
    types,
    goals,
    stock,
    stockNotes,
    truncated: truncated || entries.length > limit,
    errors: [...new Set(errors)],
    external,
    signalSettings,
    duplicates,
  };
}

/** Kumi 工具参数里的期间（预设或 {from,to}）→ 日期范围 */
export function contextPeriod(rt: OntologyRuntime, p: Period | undefined, now = Date.now()): DateRange | undefined {
  if (!p) return undefined;
  // 写成 JSON 串（"{\"from\": …}"，DeepSeek 常这样写；compute_metric 同样认，normalizeMetricArgs）：解析后再用
  if (typeof p === "string" && p.trim().startsWith("{")) {
    try {
      p = JSON.parse(p) as Period;
    } catch {
      /* 原样交给期间解析报错 */
    }
  }
  try {
    return resolvePeriod(p, rt.settings.timezone || "UTC", now, { weekStart: rt.settings.weekStart });
  } catch (e) {
    // 期间写错：转成带参数的接口错误（ExprError 原样抛出时，给模型的原因里露「{period}」「{presets}」占位符）
    if (e instanceof ExprError) throw new ApiError(400, e.message, { params: e.params, code: "bad_period" });
    throw e;
  }
}

/**
 * 同名候选分不出时，看团队记下的背景信息（本月主推、活动主推商品……，关联到这个类型、今天还在生效的）写的是哪一件：
 * 记录里写了某个候选的编号 / 链接名（「…（ブラック、リンク名 boots-reginapro-black）」）就选它。只在 resolve_entity 声明了 featured: true 时调用
 * （用户说的是主推那件，任何语言由模型声明；不再从原话里认「主推」，审计 #10）。
 * 只有一件对得上时返回它和引用；对不上、对上好几件都返回 null（照旧让用户选）
 */
export async function featuredPick(
  ctx: Context,
  rt: OntologyRuntime,
  candidates: { _oid: string; type: string; title: string; detail?: Record<string, unknown> }[],
  o: { now?: number } = {},
): Promise<{ oid: string; cite: string; parts: TrustRecord } | null> {
  if (candidates.length < 2) return null;
  const type = candidates[0].type;
  if (candidates.some((c) => c.type !== type)) return null;
  const tz = rt.settings.timezone || "UTC";
  const today = dateInZone(o.now ?? Date.now(), tz);
  const marks = (c: (typeof candidates)[number]) => Object.values(c.detail ?? {}).filter((v): v is string => typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9_\-.]{2,}$/.test(v));
  const hits = new Map<string, string>();
  const partsOf = new Map<string, TrustRecord>();
  for (const t of rt.types.values()) {
    const c = t.context;
    if (!isContextType(t) || !c || (c.kind !== "fact" && c.kind !== "mapping")) continue;
    const rel = (c.relates ?? []).filter((r) => r.type === type);
    if (!rel.length) continue;
    const { rows } = await rowsOf(ctx, rt, t).catch(() => ({ rows: [] as Record<string, unknown>[] }));
    for (const r of rows) {
      const from = c.time ? ymd(r[c.time.from]) : null;
      const to = c.time?.to ? ymd(r[c.time.to]) : null;
      if ((from && from > today) || (to && to < today)) continue;
      const text = rel.map((x) => String(r[x.property] ?? "")).join(" ");
      for (const cand of candidates) {
        if (!marks(cand).some((m) => new RegExp(`(^|[^A-Za-z0-9_\\-])${m.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^A-Za-z0-9_\\-])`).test(text))) continue;
        const label = String(r[CONTEXT_SOURCE_PROP] ?? "").trim() || "团队录入";
        hits.set(cand._oid, `「${String(r[t.titleProperty] ?? "").slice(0, 80)}」（${t.title || t.name}${from ? `，${fmtDate(from)}${to ? `–${fmtDate(to)}` : " 起"}` : ""}；来源：${label}）`);
        partsOf.set(cand._oid, { title: String(r[t.titleProperty] ?? "").slice(0, 80), type: t.title || t.name, ...(from ? { from } : {}), ...(to ? { to } : {}), source: label });
      }
    }
  }
  if (hits.size !== 1) return null;
  const [oid, cite] = [...hits][0];
  return { oid, cite, parts: partsOf.get(oid)! };
}

/** 「主推」类的背景信息类型：结构标记 role: "featured"（自建的一类由 define_context_type 声明；按「本月主推」「活动主推商品」模板建的自带）。不按名字认（审计 #60） */
export function featuredTypes(rt: OntologyRuntime): RuntimeType[] {
  return [...rt.types.values()].filter((t) => {
    const c = t.context;
    return isContextType(t) && !!c && (c.kind === "fact" || c.kind === "mapping") && contextRole(c) === "featured";
  });
}

/** 一条主推记录指向的对象 */
/** parts：记录的业务字段（给界面写「按「本月主推」记录」，feat/trust-explain；不进给模型的结果） */
/** sameName：按名称找时顺带看到的同名其他几件（记录里写了链接名、按主键直接取时没有——不为它另翻一遍商品列表） */
export type FeaturedObject = { type: string; row: Record<string, unknown>; cite: string; record: { type: string; oid: string }; parts: TrustRecord; sameName?: { _oid: string; title: string; detail?: Record<string, unknown> }[] };

/** 记录里写的编号 / 链接名（带连字符、下划线或数字的英数串，例如 boots-reginapro-black） */
const handleTokens = (s: string) => [...new Set((s.match(/[A-Za-z0-9][A-Za-z0-9_\-.]{2,}/g) ?? []).filter((x) => /[-_\d]/.test(x)).map((x) => x.replace(/[.]+$/, "")))];
/** 去掉名字后面括号里的补充（「Regina…（ブラック、リンク名 …）」→「Regina…」） */
const bareName = (s: string) => s.replace(/[（(][^（）()]*[）)]\s*$/, "").trim();

/**
 * 主推记录 → 它关联的对象（商品）：今天还在生效的记录（或指定的几条记录），关联属性里写了对象的主键（链接名）就按主键取；
 * 只写了名称时按名称精确找，同名的几件里按记录里的链接名定，定不了就都给（让用户选）。
 * targetType 只要这个类型的对象（例如 product）；contextType / recordOids 限定记录
 */
export async function featuredObjects(
  ctx: Context,
  rt: OntologyRuntime,
  o: { contextType?: string; recordOids?: string[]; targetType?: string; signal?: AbortSignal; now?: number } = {},
): Promise<FeaturedObject[]> {
  const tz = rt.settings.timezone || "UTC";
  const today = dateInZone(o.now ?? Date.now(), tz);
  const out: FeaturedObject[] = [];
  const seen = new Set<string>();
  const { fetchLive } = await import("../live.ts");
  const { resolveEntity } = await import("../resolve.ts");
  for (const t of featuredTypes(rt)) {
    if (o.contextType && t.name !== o.contextType) continue;
    const c = t.context!;
    const rel = (c.relates ?? []).filter((r) => !r.match && (!o.targetType || r.type === o.targetType) && rt.types.has(r.type));
    if (!rel.length) continue;
    const { rows } = await rowsOf(ctx, rt, t).catch(() => ({ rows: [] as Record<string, unknown>[] }));
    for (const r of rows) {
      if (o.recordOids?.length) {
        if (!o.recordOids.includes(String(r._oid))) continue;
      } else {
        const from = c.time ? ymd(r[c.time.from]) : null;
        const to = c.time?.to ? ymd(r[c.time.to]) : null;
        if ((from && from > today) || (to && to < today)) continue;
      }
      const from = c.time ? ymd(r[c.time.from]) : null;
      const to = c.time?.to ? ymd(r[c.time.to]) : null;
      const label = String(r[CONTEXT_SOURCE_PROP] ?? "").trim() || "团队录入";
      const cite = `「${String(r[t.titleProperty] ?? "").slice(0, 80)}」（${t.title || t.name}${from ? `，${fmtDate(from)}${to ? `–${fmtDate(to)}` : " 起"}` : ""}；来源：${label}）`;
      const parts: TrustRecord = { title: String(r[t.titleProperty] ?? "").slice(0, 80), type: t.title || t.name, ...(from ? { from } : {}), ...(to ? { to } : {}), source: label };
      for (const x of rel) {
        const target = rt.types.get(x.type)!;
        const raw = r[x.property];
        const texts = (Array.isArray(raw) ? raw : [raw]).map((v) => String(v ?? "").trim()).filter(Boolean);
        for (const text of texts) {
          const add = (row: Record<string, unknown>, sameName?: FeaturedObject["sameName"]) => {
            const k = `${target.name}|${row._oid}`;
            if (seen.has(k)) return;
            seen.add(k);
            out.push({ type: target.name, row, cite, record: { type: t.name, oid: String(r._oid) }, parts, ...(sameName?.length ? { sameName } : {}) });
          };
          const pk = target.primaryKey.length === 1 && target.primaryKey[0] !== "_auto" ? target.primaryKey[0] : null;
          const tokens = handleTokens(text);
          let found = false;
          // 记录里写了主键（链接名）：按主键取，一次调用
          if (pk && tokens.length) {
            try {
              const got =
                target.origin === "native"
                  ? (await queryObjects(ctx, rt, target.name, { where: { [pk]: { in: tokens } }, limit: 20 })).rows
                  : (await fetchLive(ctx, rt, target.name, { where: { [pk]: tokens.length === 1 ? tokens[0] : { in: tokens.slice(0, 20) } }, signal: o.signal })).rows;
              for (const row of got as Record<string, unknown>[]) (add(row), (found = true));
            } catch (e) {
              if (o.signal?.aborted) throw e;
            }
          }
          if (found) continue;
          // 只写了名称：按名称精确找；同名的几件里按记录里的编号定
          const name = bareName(text);
          if (!name) continue;
          try {
            const res = await resolveEntity(ctx, rt, { text: name, type: target.name, signal: o.signal });
            const exact = res.candidates.filter((cand) => cand.exact);
            const pickByToken = exact.filter((cand) => tokens.some((tk) => Object.values(cand.detail ?? {}).some((v) => String(v) === tk)));
            const chosen = pickByToken.length === 1 ? pickByToken : exact.length ? exact : res.coverage === "full" ? res.candidates.slice(0, 1) : [];
            // 按记录里的编号从同名几件里选了一件：其余同名的几件一并带上（用户问「每个颜色 / 加起来」时要算它们）
            const others = chosen.length === 1 ? exact.filter((cand) => cand !== chosen[0]).map((cand) => ({ _oid: cand._oid, title: cand.title, ...(cand.detail ? { detail: cand.detail } : {}) })) : [];
            for (const cand of chosen) {
              const row = target.origin === "native" ? null : (await fetchLive(ctx, rt, target.name, { where: { _oid: cand._oid }, signal: o.signal }).catch(() => null))?.rows[0];
              add(row ?? { _oid: cand._oid, [target.titleProperty]: cand.title, ...(cand.detail ?? {}) }, others);
            }
          } catch (e) {
            if (o.signal?.aborted) throw e;
          }
        }
      }
    }
  }
  return out;
}
