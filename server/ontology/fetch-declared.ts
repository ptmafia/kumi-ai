// 取数参数声明（语言无关设计 3.1、计划 WP8；审计 #10 #29 #59 #81 #103 #113 #128）：compute_metric / query_objects / resolve_entity
// 由模型声明「用户说的是哪种期间、是不是主推那件、要不要同名的几件都算、要分子还是分母、阈值是多少」，服务端只做确定性核对、按声明执行。
// 不再从用户原话里认「上周」「主推」「所有颜色」「2 以上」——那些正则只认中英日（weekFixed、featuredAuto、wantsAllVariants、
// saidTime、questionThresholds、relativePhrasesOf 已删）。口径（basis / basisQuote / remember）的核对在 basis.ts 的 basisGate。
//
// 能由服务端从参数确定推出的不让模型写（北极星：快）：
//   - periodKind 不在 schema 里：预设本身就是性质（last_week 是自然周、last_N_days 是滚动），内部调用写了照样核对；
//   - periodQuote 只在模型传具体日期时写（预设期间的说法界面按预设写）；
//   - 「用户没说时间」只在模型自己补默认期间时写 defaultPeriod: true。
import type { Period } from "../../shared/ontology/time.ts";
import { checkEnum, checkQuote, checkThreshold, declaredError, isOneOf, METRIC_PARTS, PERIOD_KINDS, SCOPES, verifyPeriodKind, verifyQuote, type DeclaredError, type MetricPart, type PeriodKind, type PeriodSource, type Scope, type Threshold } from "../../shared/declared/index.ts";
import type { ToolContext } from "../engine/tools.ts";

/** 取数工具上的声明字段（compute_metric 全部；query_objects 只有期间三项与 featured） */
export type FetchDeclared = {
  /** 用户说的期间是自然周 / 月（calendar）还是滚动 N 天（rolling） */
  periodKind?: PeriodKind;
  /** 模型传具体日期时，用户原话里说那段时间的字（「최근 30일」）：写进「我替你做了这些选择」 */
  periodQuote?: string;
  /** 用户没说时间、期间是模型自己补的：算出 0 时提醒「多半是时段不对」 */
  defaultPeriod?: boolean;
  /** 同名的几件（各颜色、各款）都算，还是只算一件 */
  scope?: Scope;
  /** 比率指标只要分子 / 分母 */
  part?: MetricPart;
  /** 排名 / 计数的阈值：结果附上满足它的个数 */
  threshold?: Threshold;
};

/** 期间预设本身是哪种：this / last_week、this / last_month 是 calendar，last_N_days 是 rolling；today / yesterday、具体日期两种都行（null） */
export function periodKindOfPreset(period: unknown): PeriodKind | null {
  if (typeof period !== "string") return null;
  // i18n-ignore：结构（期间预设名是工具参数的固定取值，不是自然语言；没命中返回 null，按「两种都行」处理）
  if (/^(this|last)_(week|month)$/.test(period)) return "calendar";
  // i18n-ignore：结构（期间预设名，不是自然语言；没命中返回 null，按「两种都行」处理）
  if (/^last_\d+_days$/.test(period)) return "rolling";
  return null;
}

/** 这次期间的性质：声明了就用声明的，没声明按预设推（具体日期、今天 / 昨天推不出时 null） */
export const periodKindOf = (period: unknown, declared: unknown): PeriodKind | null => (isOneOf(declared, PERIOD_KINDS) ? declared : periodKindOfPreset(period));

/** 期间是不是模型自己补的默认值：只有模型写了 defaultPeriod: true 才算（没写按用户说了时间处理，不拿「没声明」去提醒「时段不对」） */
export const periodSourceOf = (defaultPeriod: unknown): PeriodSource => (defaultPeriod === true ? "default" : "user");

/** 这次运行的输入、运行中的插话、本会话最近 20 条用户消息（userQuote 匹配用；读不到的按没有） */
async function userTexts(tc: Pick<ToolContext, "ctx" | "runId" | "userText" | "sessionId">): Promise<string[]> {
  const out = tc.userText ? [tc.userText] : [];
  try {
    const { userTextsOfRun } = await import("../engine/apps/session-target.ts");
    out.push(...(await userTextsOfRun(tc)));
  } catch {
    /* 读不到插话按没有 */
  }
  try {
    const { recentUserTexts } = await import("../engine/durable/read.ts");
    out.push(...(await recentUserTexts({ workspaceId: tc.ctx.workspaceId, sessionId: tc.sessionId }, 20)));
  } catch {
    /* 读不到历史按没有 */
  }
  return out;
}

/**
 * 用户原话片段核对（设计 3.1「userQuote 匹配」）：先看这次运行的输入（不读库，绝大多数时候一次就对上），对不上再看这次运行的插话与本会话最近 20 条用户消息。
 * 通过返回 null；没写 → missing，不在原话里 → quote_not_found。
 */
export async function heard(tc: Pick<ToolContext, "ctx" | "runId" | "userText" | "sessionId">, field: string, quote: unknown): Promise<DeclaredError | null> {
  const first = checkQuote(field, quote, tc.userText ? [tc.userText] : []);
  if (!first || first.code === "missing") return first;
  return checkQuote(field, quote, await userTexts(tc));
}

/** 用户说的期间片段对不对得上（只用来写「我替你做了这些选择」里用户的说法：对不上就不写，不退回——不影响数字） */
export async function heardPeriod(tc: Pick<ToolContext, "ctx" | "runId" | "userText" | "sessionId">, quote: unknown): Promise<string | null> {
  if (typeof quote !== "string" || !quote.trim()) return null;
  if (verifyQuote(quote, tc.userText ? [tc.userText] : [])) return quote.trim();
  return verifyQuote(quote, await userTexts(tc)) ? quote.trim() : null;
}

/**
 * compute_metric / query_objects 的期间与其余取值声明的确定性核对（不读库）：periodKind 和预设一致、scope / part 在枚举里、threshold 是 { cmp, value }。
 * 有问题返回错误（工具退回原因码 + 一句英文修正说明）。
 */
export function fetchDeclaredErrors(p: { period?: Period | unknown; periodKind?: unknown; scope?: unknown; part?: unknown; threshold?: unknown }): DeclaredError[] {
  const out: DeclaredError[] = [];
  if (p.periodKind !== undefined && p.periodKind !== null && p.period !== undefined) {
    const bad = verifyPeriodKind(p.period as Period, p.periodKind as PeriodKind);
    if (bad)
      out.push(
        bad.code === "mismatch" && p.periodKind === "calendar" && /^last_\d+_days$/.test(String(p.period))
          ? declaredError("mismatch", "periodKind", `${String(p.period)} is a rolling window, but periodKind says the user meant a calendar period: for "last week" use period "last_week" (for "this week" "this_week", "last month" "last_month"); keep last_N_days only when the user said "last N days".`)
          : bad,
      );
  }
  const scope = checkEnum("scope", p.scope, SCOPES, { optional: true });
  if (scope) out.push(scope);
  const part = checkEnum("part", p.part, METRIC_PARTS, { optional: true });
  if (part) out.push(part);
  const th = checkThreshold("threshold", p.threshold, { optional: true });
  if (th) out.push(th);
  return out;
}

/**
 * basisAsset（审计 #78）：用户问的是某份工作空间资产里写的标准（「según el informe」「보고서에 적힌 기준」），模型声明按哪份资产算。
 * 只核对这次运行确实读过它（read_reference / query_table 成功）；没读过退回，先读再算。通过返回 null。
 */
export function checkBasisAsset(assetId: unknown, read: ReadonlySet<string> | undefined): DeclaredError | null {
  if (typeof assetId !== "string" || !assetId.trim()) return declaredError("missing", "basisAsset", "basisAsset is the id of the workspace asset whose standard the user asks about.");
  if (!read?.has(assetId.trim())) return declaredError("ref_unresolved", "basisAsset", `Asset ${assetId.trim()} was not read in this run: read it first (read_reference, or query_table for a table), then compute with the basis it states.`);
  return null;
}

/** 阈值的比较 */
export function meetsThreshold(v: number, t: Threshold): boolean {
  switch (t.cmp) {
    case "gt":
      return v > t.value;
    case "gte":
      return v >= t.value;
    case "lt":
      return v < t.value;
    case "lte":
      return v <= t.value;
    case "eq":
      return v === t.value;
  }
}

/** 筛选里声明的 featured: true（「主推商品」「producto estrella」「주력 상품」：任何语言都由模型写这一项）拆出来；类型上真有叫 featured 的属性 / 维度时照常当筛选 */
export function splitFeatured(filters: Record<string, unknown> | undefined, isRealFilter: (key: string) => boolean): { featured: boolean; rest: Record<string, unknown> | undefined } {
  if (!filters || filters.featured !== true || isRealFilter("featured")) return { featured: false, rest: filters };
  const { featured: _f, ...rest } = filters;
  return { featured: true, rest: Object.keys(rest).length ? rest : undefined };
}
