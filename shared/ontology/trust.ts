/**
 * 让结果看得懂、核得了（feat/trust-explain，静态稿 kumi-mockups/trust-explain.html）：前后端共用的纯函数与类型。
 *
 * - 「怎么算的」：compute_metric 工具结果的 details（MetricTrustDetails，只给界面、不进模型上下文）+ 结果本身 → show_card 出处里的
 *   MetricExplain（口径 · 范围 · 数据；没有独立核对，不写「核对」）。
 * - 「我替你做了这些选择」：同一轮里 compute_metric / resolve_entity 的参数、结果与 details → 最多 4 条 Assumption。
 *   只在真的替用户做了选择时出现：相对日期解析成具体日期、多个口径里按偏好 / 默认选了一个、按主推记录认了商品。
 *
 * 全部从工具调用的参数和服务端算出的结果确定地推出来，不让模型写；模型看到的工具结果文字不变（tests/trust-model-visible.test.ts）。
 */
import type { DateRange } from "./time.ts";

// ---------------------------------------------------------------- compute_metric / resolve_entity 的 details

/** 指标的算法（业务名，不含表达式）：比率 = 分子 ÷ 分母；简单指标 = 某类对象某个属性的合计 / 个数；派生 = 由哪些指标算出 */
export type TrustFormula =
  | { kind: "ratio"; numerator: string; denominator: string; multiplier?: number; /** 分子 / 分母是金额（结果行的分子、分母带币种） */ money?: { numerator?: true; denominator?: true } }
  | { kind: "agg"; agg: string; measure: string; on: string; property?: string; /** 度量的业务说明（含筛选条件的人话） */ condition?: string }
  | { kind: "derived"; parts: string[] };

/** 主推这类背景记录（业务数据原样） */
export type TrustRecord = { title: string; type: string; from?: string; to?: string; source?: string };
/**
 * 一个对象（商品等）。handle / status / stock 是服务端按类型定义从 detail 里认出来的：主键（链接名）、单选状态（在售）、
 * 库存类数量（属性名带 inventory / stock / available / quantity）；界面「改」的选项只写业务名、状态和件数，不露编号
 */
export type TrustObject = { oid: string; title: string; type: string; detail?: Record<string, unknown>; handle?: string; status?: string; stock?: number };
/**
 * 按主推记录认的对象：record = resolve_entity 直接按记录给出；pick = 同名几件里按记录选了一件；
 * auto = 用户问主推、compute_metric 没加筛选，自动换成主推那件；filter = 筛选写的是主推记录，换成它关联的对象
 */
/**
 * 排名 / 筛选时比率指标只比较了有意义的样本（UX 北极星 ⑤）：分子为 0 的、分母不到门槛的没比。numerator / denominator / dimension 是业务名
 */
export type TrustSample = {
  threshold: number;
  zeroNumerator: number;
  belowThreshold: number;
  kept: number;
  of: number;
  numerator: string;
  denominator: string;
  dimension: string;
  /** 分母为 0 / 没有的分组（没有花费的活动），和上面两种写进同一句（乔布斯评审 P1-6；旧记录没有） */
  noDenominator?: number;
  /** 分母是金额时的币种：门槛带币种写（「花费不到 US$40」；旧记录没有） */
  currency?: string;
  /** 用户要求全比（sample: "all"、原话核对得上）：这次比的是全部，上面几个数说明全部里有哪些（真实复测 r14 P0-2） */
  all?: true;
};
export type TrustFeatured = { via: "record" | "pick" | "auto" | "filter"; record?: TrustRecord; picked: TrustObject[]; alternatives: TrustObject[] };
/** 口径族里替用户选了一个：memory 个人记忆里的偏好 · skipped 用户跳过了选择 · nobody 没人能回答 · doc 按资产里写的标准 · only 只有这一种口径、用户没说（平台口径，乔布斯评审 P1-8：没问也要写进「我做的选择」）· team 团队定的口径（纠正后发布的） */
export type TrustBasis = { why: "memory" | "skipped" | "nobody" | "doc" | "only" | "team"; term: string; chosen: { name: string; label: string }; alternatives: { name: string; label: string }[] };

export type MetricTrustDetails = {
  kind: "metric_trust";
  v: 1;
  formula?: TrustFormula;
  period: {
    /** 模型传的期间：预设名（last_7_days…）或 { from, to } */
    arg: string | DateRange;
    /** 期间对这个指标有没有用（库存这类「现在的数」不按日期） */
    applies: boolean;
    weekStart: "monday" | "sunday";
    /** 用户原话里说时间的那几个字（compute_metric 声明的 periodQuote、对得上用户的话）：模型换算成具体日期时，界面照用户的说法写 */
    quote?: string;
    /** 模型传的结束日在今天之后、截到了今天：原本写到哪天（真实复测 r11 q7） */
    clippedFrom?: string;
    /** 时区从哪来：指标定义 / 本体设置 / 没设置（UTC） */
    tzSource: "metric" | "ontology" | "default";
  };
  /** 这次的筛选（维度标题 + 原始值；对象编号在出处里换成名字） */
  filters?: { key: string; title: string; values: string[] }[];
  featured?: TrustFeatured;
  sample?: TrustSample;
  basis?: TrustBasis;
  /** 认证（T 可信与可控）：谁、何时认证为团队口径；by 是显示名，null = 系统 / 已离开的成员（left） */
  certified?: { by: string | null; left?: true; at: number; id?: string };
  /**
   * 必述前提（本体实测 2026-10-27 P0-3）：text = 本体里挂在这个指标上的说明（「已退款的金额没有扣掉」，本体的原文）；
   * message / params = 这次取数没取全的提醒（结构，界面按界面语言翻）。「我替你做了这些选择」常显一行「前提」
   */
  premises?: TrustPremise[];
};
export type TrustPremise = { text: string } | { message: string; params?: Record<string, string | number> };
export type ResolveTrustDetails = { kind: "resolve_trust"; v: 1; featured: TrustFeatured };

const isObj = (x: unknown): x is Record<string, any> => !!x && typeof x === "object" && !Array.isArray(x);
export const isMetricTrust = (x: unknown): x is MetricTrustDetails => isObj(x) && x.kind === "metric_trust" && x.v === 1 && isObj(x.period);
export const isResolveTrust = (x: unknown): x is ResolveTrustDetails => isObj(x) && x.kind === "resolve_trust" && x.v === 1 && isObj(x.featured);

/** 筛选值 → 字符串列表（"<oid>"、["a","b"]、{ in: [...] }、{ eq: x }） */
export function filterValueList(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String);
  if (isObj(v)) {
    if (Array.isArray(v.in)) return v.in.map(String);
    if (v.eq !== undefined) return [String(v.eq)];
    return [];
  }
  return v === null || v === undefined ? [] : [String(v)];
}

// ---------------------------------------------------------------- 「怎么算的」（show_card 出处里）

/** incomplete：这一天（周、月）只取到一部分 / 完全没取到，不给数（value 是 null；fix/live-partial-1016） */
export type ExplainRow = { label: string; value: number | null; numerator?: number | null; denominator?: number | null; currency?: string; incomplete?: "partial" | "missing" };
export type MetricExplain = {
  formula?: TrustFormula;
  /** 期间（对这个指标有用时） */
  period?: DateRange & { arg?: string };
  /** 现在的数（库存这类，不按日期） */
  current?: true;
  timezone?: string;
  grain?: string;
  /** 分组维度的标题 */
  groupBy?: string[];
  filters?: { title: string; values: string[] }[];
  featured?: TrustFeatured;
  /** 取全了：没被截断、没有来源失败 */
  complete: boolean;
  /** 合计类（求和、计数）：取不全时数字偏小；比率、平均这类只是按取到的部分算，不一定偏小（旧卡片没有，按合计类说） */
  summable?: boolean;
  coverage?: { rows: number; ratio: number | null; through?: string; reason?: string; /** 只取到一部分 / 完全没取到的日子（YYYY-MM-DD） */ partialDays?: string[]; missingDays?: string[] };
  /** 这次失败、结果里不含的来源 */
  failedSources?: string[];
  /** 短期缓存：数据是多少秒前取的 */
  cacheAgeSeconds?: number;
  /** 参与计算的结果行（按天 / 按分组；最多 EXPLAIN_ROWS_MAX 行） */
  rows?: ExplainRow[];
  rowCount?: number;
  /** 界面算的（不在工具结果里）：这次取数没取全，但卡片只引用了其中取全的这几行（真实复测 r5 q8） */
  usedOnly?: string[];
  format?: string;
  currency?: string;
  /** 分子、分母的叫法（结果行表格的列名）与是不是金额 */
  parts?: { numerator: string; denominator: string; money?: { numerator?: true; denominator?: true } };
  /** 按日期分组（结果行的分组是日期，界面按范围同样的「10/9」写） */
  byDate?: true;
};

export const EXPLAIN_ROWS_MAX = 30;

/** 本体对象编号（o + 20 位） */
const OID = /^o[a-z2-7]{20}$/;

/**
 * 本会话结果里能认出的对象名（编号 → 名字）：resolve_entity 的候选、compute_metric 的分组值（{ id, title }）、query_objects 的行
 * （_oid + 名字列）。handleOf 给 resolve 候选补链接名（同一款的几个颜色同名）。先出现的说法优先。
 */
export function objectTitles(results: { tool: string; value: unknown }[], handleOf?: (type: string, detail: Record<string, unknown> | undefined) => string | undefined): Map<string, string> {
  const out = new Map<string, string>();
  const put = (oid: unknown, title: unknown) => {
    if (typeof oid !== "string" || !OID.test(oid) || typeof title !== "string" || !title.trim()) return;
    // 先出现的说法优先；后来的更具体（「名字（链接名）」包含了原来的名字）时换成后来的
    const had = out.get(oid);
    if (!had || (title !== had && title.includes(had))) out.set(oid, title);
  };
  for (const r of results) {
    const v = r.value;
    if (!isObj(v)) continue;
    if (r.tool === "resolve_entity" && Array.isArray(v.candidates))
      for (const c of v.candidates) {
        if (!isObj(c) || typeof c.title !== "string") continue;
        const h = handleOf?.(String(c.type ?? ""), isObj(c.detail) ? c.detail : undefined);
        put(c._oid, h && !/^\d{6,}$/.test(h) && h !== c.title && !c.title.includes(h) ? `${c.title}（${h}）` : c.title);
      }
    if (Array.isArray(v.rows))
      for (const row of v.rows) {
        if (!isObj(row)) continue;
        if (isObj(row.group)) for (const g of Object.values(row.group)) if (isObj(g)) put(g.id, g.title);
        put(row._oid, row.title ?? row.name ?? row.display_name);
      }
  }
  return out;
}

/**
 * 结果行的分组值 → 一段文字（对象写标题，日期原样，多个维度用 · 连）。同一件东西按两个维度分组（「商品」和「商品名称」）时，
 * 被另一段包含的那段不重复写（真实复测 r3 q4b：「…ショートブーツ（boots-reginapro-almondblack） · …ショートブーツ」）
 */
function groupLabel(g: unknown): string {
  if (!isObj(g)) return "";
  const parts = Object.values(g).map((v) => (isObj(v) ? String(v.title ?? v.id ?? "") : v === null || v === undefined ? "—" : String(v)));
  const key = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, "");
  return parts
    .filter((p, i) => {
      const k = key(p);
      if (k.length < 2) return true;
      return !parts.some((q, j) => j !== i && (key(q) === k ? j < i : key(q).includes(k)));
    })
    .join(" · ");
}

/**
 * compute_metric 的结果（模型看到的那份 JSON 解析后）+ details → 「怎么算的」。titleOf：对象编号 → 名字（本会话 resolve_entity / query_objects 的结果里有的）。
 * 结果不是指标结果时返回 null。
 */
export function metricExplainOf(value: unknown, trust: unknown, titleOf: (oid: string) => string | undefined = () => undefined): MetricExplain | null {
  if (!isObj(value) || !isObj(value.metric) || !isObj(value.period)) return null;
  const t = isMetricTrust(trust) ? trust : null;
  const applies = t ? t.period.applies : true;
  const coverage = isObj(value.coverage) ? value.coverage : null;
  const failed = Array.isArray(value.sourceErrors) ? value.sourceErrors.map((e: any) => String(e?.source ?? "")).filter(Boolean) : [];
  const rows = Array.isArray(value.rows) ? (value.rows as any[]) : [];
  const groupTitles = isObj(value.groupByTitles) ? value.groupByTitles : {};
  const groupBy = Array.isArray(value.groupBy) ? (value.groupBy as unknown[]).map((g) => String(groupTitles[String(g)] ?? g)) : [];
  const f = t?.formula;
  const days = (x: unknown): string[] => (Array.isArray(x) ? x.filter((d): d is string => typeof d === "string") : []);
  const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : x === null ? null : undefined);
  const out: MetricExplain = {
    ...(f ? { formula: f } : {}),
    ...(applies && typeof value.period.from === "string" ? { period: { from: value.period.from, to: String(value.period.to), ...(t && typeof t.period.arg === "string" ? { arg: t.period.arg } : {}) } } : { current: true as const }),
    ...(typeof value.timezone === "string" ? { timezone: value.timezone } : {}),
    ...(typeof value.grain === "string" ? { grain: value.grain } : {}),
    ...(groupBy.length ? { groupBy } : {}),
    ...(t?.filters?.length
      ? {
          filters: t.filters.map((x) => ({
            title: x.title,
            // 认不出名字的对象编号写空串（界面写「某个商品」），不露编号
            values: x.values.map((v) => titleOf(v) ?? t.featured?.picked.find((p) => p.oid === v)?.title ?? (OID.test(v) ? "" : v)),
          })),
        }
      : {}),
    ...(t?.featured ? { featured: t.featured } : {}),
    complete: value.truncated !== true && !failed.length,
    summable: value.metric.type === "simple" && (!f || (f.kind === "agg" && (f.agg === "sum" || f.agg === "count"))),
    ...(value.truncated === true && coverage ? { coverage: { rows: Number(coverage.rows) || 0, ratio: typeof coverage.ratio === "number" ? coverage.ratio : null, ...(typeof coverage.through === "string" ? { through: coverage.through } : {}), ...(typeof coverage.reason === "string" ? { reason: coverage.reason } : {}), ...(days(coverage.partialDays).length ? { partialDays: days(coverage.partialDays) } : {}), ...(days(coverage.missingDays).length ? { missingDays: days(coverage.missingDays) } : {}) } } : {}),
    ...(failed.length ? { failedSources: failed } : {}),
    ...(typeof value.dataAgeSeconds === "number" ? { cacheAgeSeconds: value.dataAgeSeconds } : {}),
    ...(typeof value.metric.format === "string" ? { format: value.metric.format } : {}),
    ...(typeof value.currency === "string" ? { currency: value.currency } : {}),
    ...(f?.kind === "ratio" ? { parts: { numerator: f.numerator, denominator: f.denominator, ...(f.money ? { money: f.money } : {}) } } : {}),
    ...(Array.isArray(value.groupBy) && value.groupBy.length === 1 && value.groupBy[0] === "date" ? { byDate: true as const } : {}),
  };
  // 按天 / 按分组的结果行（单个数没有分组时就一行合计，不列）
  if (rows.length && (groupBy.length || rows.length > 1)) {
    out.rowCount = rows.length;
    out.rows = rows.slice(0, EXPLAIN_ROWS_MAX).map((r) => {
      const n = num(r.numerator);
      const d = num(r.denominator);
      return { label: groupLabel(r.group), value: num(r.value) ?? null, ...(n !== undefined ? { numerator: n } : {}), ...(d !== undefined ? { denominator: d } : {}), ...(typeof r.currency === "string" ? { currency: r.currency } : {}), ...(r.incomplete === "partial" || r.incomplete === "missing" ? { incomplete: r.incomplete } : {}) };
    });
  }
  return out;
}

// ---------------------------------------------------------------- 「我替你做了这些选择」

/** 算作「替你选了时间」的期间预设：滚动的最近 N 天（不含今天）、本周 / 上周（一周从哪天起）、本月（到今天为止） */
export function periodIsChoice(arg: unknown): arg is string {
  if (typeof arg !== "string") return false;
  if (arg === "this_week" || arg === "last_week" || arg === "this_month") return true;
  const m = /^last_(\d{1,3})_days$/.exec(arg);
  return !!m && Number(m[1]) >= 2;
}
/** 改时间时给的几个选项（按顺序，去掉当前这个） */
export const PERIOD_OPTIONS = ["last_7_days", "last_14_days", "last_30_days", "last_week", "this_month"] as const;
/** 这个预设含不含今天（最近 N 天不含；本周、本月到今天为止） */
export const periodIncludesToday = (arg: string): boolean | null => (/^last_\d+_days$/.test(arg) ? false : arg === "this_week" || arg === "this_month" ? true : null);

export type Assumption =
  | { kind: "basis"; key: string; term: string; chosen: string; why: TrustBasis["why"]; options: string[] }
  | { kind: "period"; key: string; arg: string; from: string; to: string; timezone?: string; tzSource?: MetricTrustDetails["period"]["tzSource"]; weekStart?: "monday" | "sunday"; /** 用户原话里说时间的那几个字（模型换算成具体日期时照它写） */ quote?: string; /** 含不含今天（按取数时间在时区里的「今天」算；算不出时界面按预设推） */ includesToday?: boolean; /** 原本写到哪天、截到了今天 */ clippedFrom?: string; /** 这一段里模型又补取过的子区间（不另列） */ refetched?: { from: string; to: string }[]; options: string[] }
  | { kind: "featured"; key: string; picked: TrustObject[]; record?: TrustRecord; via: TrustFeatured["via"]; options: TrustObject[] }
  /** 排名 / 筛选只比较了有意义的样本：没比的有几个、为什么；可改成「包括没有{分子}的」 */
  | ({ kind: "sample"; key: string } & TrustSample)
  /** 必述前提（不是替用户做的选择，没有可换的选项）：本体里挂在指标上的说明，或这次没取全 */
  | ({ kind: "premise"; key: string; metric?: string } & TrustPremise);

/**
 * 模型补取用的子区间（真实复测 r13 q3b：「最近 30 天」9/17–10/16 没取全，又补取了 9/25–10/16、10/7–10/16，选择块把这两段也写成「按『最近 30 天』」）：
 * 同一个说法、同一个时区、完全落在已经列出的另一段里的，不单列，记到那一段的 refetched 下（界面写「其中 … 重新取过一次」）
 */
function mergeRefetched(list: Assumption[]): Assumption[] {
  const periods = list.filter((a): a is Extract<Assumption, { kind: "period" }> => a.kind === "period");
  const inside = (x: { from: string; to: string }, y: { from: string; to: string }) => y.from <= x.from && x.to <= y.to && (y.from !== x.from || y.to !== x.to);
  const out: Assumption[] = [];
  for (const a of list) {
    if (a.kind !== "period") {
      out.push(a);
      continue;
    }
    const host = periods.find((y) => y !== a && y.arg === a.arg && (y.timezone ?? "") === (a.timezone ?? "") && inside(a, y) && !periods.some((z) => z !== y && inside(y, z) && z.arg === y.arg));
    if (!host) {
      out.push(a);
      continue;
    }
    host.refetched = [...(host.refetched ?? []), { from: a.from, to: a.to }];
  }
  return out;
}

/** 一次工具调用（界面上的步骤）：结果是模型看到的那段文字（开头可能有 [step:…]），details 只给界面 */
export type TrustCall = { /** 工具调用编号（卡片 $ref 引用它） */ id?: string; tool: string; args: Record<string, unknown>; result?: string; details?: unknown; ok: boolean };

export const ASSUMPTIONS_MAX = 4;
/** 必述前提最多几条（在选择之外另算） */
export const PREMISES_MAX = 3;

function parseResult(text: string | undefined): Record<string, any> | null {
  if (!text) return null;
  try {
    const v = JSON.parse(text.replace(/^\[step:[^\]]+\]\s*/, ""));
    return isObj(v) ? v : null;
  } catch {
    return null;
  }
}

/** 这一轮卡片（show_card）引用到的步骤：$ref 与 sources 里写的 */
function cardRefs(calls: TrustCall[]): Set<string> {
  const out = new Set<string>();
  const walk = (v: unknown, depth = 0): void => {
    if (depth > 10) return;
    if (Array.isArray(v)) return v.forEach((x) => walk(x, depth + 1));
    if (!isObj(v)) return;
    if (typeof v.$ref === "string") out.add(v.$ref.split("#")[0]);
    for (const x of Object.values(v)) walk(x, depth + 1);
  };
  for (const c of calls)
    if (c.tool === "show_card") {
      walk(c.args.data);
      for (const s of Array.isArray(c.args.sources) ? c.args.sources : []) if (isObj(s) && typeof s.stepId === "string") out.add(s.stepId);
      // 解析后的卡片实际用到的出处（服务端按期间把抄错的编号自动对正后，参数里还是抄错的那个：真实复测 r10 q10）
      const card = isObj(c.details) && isObj(c.details.card) ? c.details.card : null;
      for (const s of card && Array.isArray(card.sources) ? card.sources : []) if (isObj(s) && typeof s.stepId === "string") out.add(s.stepId);
    }
  return out;
}

/** 某个时刻在时区里是哪一天（YYYY-MM-DD） */
function dayIn(ms: number, tz: string): string | null {
  try {
    const p = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
    return /^\d{4}-\d{2}-\d{2}$/.test(p) ? p : null;
  } catch {
    return null;
  }
}

/** 一次调用的参数里用到了哪些对象编号（compute_metric 的 filters、query_objects 的 where） */
function oidsUsed(c: TrustCall): Set<string> {
  const out = new Set<string>();
  const take = (o: unknown) => {
    if (!isObj(o)) return;
    for (const v of Object.values(o)) for (const s of filterValueList(v)) out.add(s);
  };
  take(c.args.filters);
  take(c.args.where);
  return out;
}

/**
 * 这一轮替用户做的选择（最多 4 条，口径 → 认成的对象 → 时间）。同一件事只写一次；没有选择时是空数组。
 * 按主推记录认的对象只在后面真的按它算了（筛选里用了它的编号）时才算。
 */
export function assumptionsOf(calls: TrustCall[]): Assumption[] {
  const ok = calls.filter((c) => c.ok);
  const all = ok.filter((c) => c.tool === "compute_metric").map((c) => ({ c, trust: isMetricTrust(c.details) ? c.details : null, value: parseResult(c.result) }));
  // 以卡片最终引用的那几次计算为准（真实复测 r2 q3b：重算了一次，卡片用第二次，选择却写第一次）；这一轮没出卡片时，每个指标按最后一次
  const referenced = cardRefs(ok);
  const byRef = all.filter((m) => m.c.id && referenced.has(m.c.id));
  const lastOf = new Map<string, (typeof all)[number]>();
  for (const m of all) lastOf.set(String(m.value?.metric?.name ?? m.c.args.metric ?? ""), m);
  const metrics = byRef.length ? byRef : [...lastOf.values()];
  const used = new Set(ok.flatMap((c) => (c.tool === "compute_metric" || c.tool === "query_objects" ? [...oidsUsed(c)] : [])));
  const basis: Assumption[] = [];
  const featured: Assumption[] = [];
  const period: Assumption[] = [];
  const sample: Assumption[] = [];
  const seen = new Set<string>();
  const add = (list: Assumption[], a: Assumption) => {
    if (seen.has(a.key)) return;
    seen.add(a.key);
    list.push(a);
  };
  for (const { c, trust, value } of metrics) {
    if (!trust || !value) continue;
    if (trust.basis) add(basis, { kind: "basis", key: `basis:${trust.basis.term}:${trust.basis.chosen.name}`, term: trust.basis.term, chosen: trust.basis.chosen.label, why: trust.basis.why, options: trust.basis.alternatives.map((a) => a.label) });
    if (trust.sample) add(sample, { kind: "sample", key: `sample:${trust.sample.dimension}:${trust.sample.threshold}:${trust.sample.zeroNumerator}:${trust.sample.belowThreshold}${trust.sample.all ? ":all" : ""}`, ...trust.sample });
    if (trust.featured?.picked.length) {
      const f = trust.featured;
      add(featured, { kind: "featured", key: `featured:${f.picked.map((p) => p.oid).join(",")}`, picked: f.picked, ...(f.record ? { record: f.record } : {}), via: f.via, options: f.alternatives });
    }
    // 这次写的是具体日期、同一轮前面同一个指标按预设算过、而且两段日期有重叠（「最近 30 天」9/16–10/15 重算成 9/17–10/16）：是同一次的重算，
    // 照最终的日期写，说法按前面那个预设。日期不重叠的是另一次计算（真实复测 r7 q10：「上上周」写成 9/28–10/4，前面「上周」10/5–10/11
    // 那次的「按「上周（自然周）」」不能挪过来）——具体日期本来就不算替用户做的选择
    let arg = trust.period.arg;
    // 模型按用户说的期间（「最近 30 天」「최근 30일」）自己换算成了具体日期：照这次的日期写，说法照用户原话（periodQuote，真实复测 r8 q3b）
    const quote = !periodIsChoice(arg) && typeof trust.period.quote === "string" && trust.period.quote.trim() ? trust.period.quote.trim() : undefined;
    if (!periodIsChoice(arg) && !quote && isObj(value.period)) {
      const name = value.metric?.name;
      const from = String(value.period.from ?? "");
      const to = String(value.period.to ?? "");
      const overlaps = (p: unknown) => isObj(p) && String(p.from ?? "") <= to && String(p.to ?? "") >= from;
      const before = all.slice(0, all.findIndex((m) => m.c === c)).reverse().find((m) => m.value?.metric?.name === name && m.trust && periodIsChoice(m.trust.period.arg) && overlaps(m.value?.period));
      if (before) arg = before.trust!.period.arg;
    }
    if (trust.period.applies && (periodIsChoice(arg) || quote) && isObj(value.period)) {
      const key = typeof arg === "string" ? arg : "dates";
      const today = typeof value.fetchedAt === "number" && typeof value.timezone === "string" ? dayIn(value.fetchedAt, value.timezone) : null;
      add(period, {
        kind: "period",
        key: `period:${key}:${value.period.from}:${value.period.to}`,
        arg: key,
        from: String(value.period.from),
        to: String(value.period.to),
        ...(typeof value.timezone === "string" ? { timezone: value.timezone } : {}),
        tzSource: trust.period.tzSource,
        weekStart: trust.period.weekStart,
        ...(quote ? { quote } : {}),
        ...(today ? { includesToday: String(value.period.to) >= today } : {}),
        ...(trust.period.clippedFrom ? { clippedFrom: trust.period.clippedFrom } : {}),
        options: PERIOD_OPTIONS.filter((p) => p !== key),
      });
    }
  }
  for (const c of ok) {
    if (c.tool !== "resolve_entity" || !isResolveTrust(c.details)) continue;
    const f = c.details.featured;
    if (!f.picked.length || !f.picked.some((p) => used.has(p.oid))) continue;
    add(featured, { kind: "featured", key: `featured:${f.picked.map((p) => p.oid).join(",")}`, picked: f.picked, ...(f.record ? { record: f.record } : {}), via: f.via, options: f.alternatives });
  }
  // 前提常显：不占「选择」的名额，最多 PREMISES_MAX 条
  const premises: Assumption[] = [];
  for (const { trust } of metrics)
    for (const p of trust?.premises ?? []) {
      const key = `premise:${"text" in p ? p.text : `${p.message}|${JSON.stringify(p.params ?? {})}`}`;
      if (!seen.has(key) && premises.length < PREMISES_MAX) {
        seen.add(key);
        premises.push({ kind: "premise", key, ...p });
      }
    }
  return [...[...basis, ...featured, ...sample, ...mergeRefetched(period)].slice(0, ASSUMPTIONS_MAX), ...premises];
}
