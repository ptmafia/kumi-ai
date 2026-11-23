/**
 * 首页「今天」的确定检测（shared/today.ts 写成句子）。每个检测都以**这个人自己的身份**（authorize 出来的 ctx）读数据——
 * 只看得到他有权限看的本体、规则、会话、集成，私有内容不外露；不调模型、不找话题。
 *
 *   便宜的（只读库，整点增量也跑）：
 *     - rule       最近 24 小时给他的自动规则提醒（ontology_rule 通知；本体要还看得到）；
 *     - pending    等他评审的评审单、他会话里等他确认的操作（自动规则准备好的动作 + 停在确认卡上的运行）、他建的最近 14 天里停了的自动化 / 自动规则；
 *     - connection 他看得到的系统集成授权被平台拒绝（needsReauth；全空间凭据只给所有者）、MCP 连接出错（只给所有者）。
 *   要取平台数据的（每天一次全量，复用 compute_metric 与实时缓存、按平台限流）：
 *     - anomaly    Kumi 回答用的本体里的关键指标（目标里的指标优先，再按固定顺序取 ROAS、花费、销售额、订单）：
 *                  昨天 vs 前 7 天均值，|变化| ≥ 15% 且 |z| ≥ 2（样本标准差）；前 7 天至少 5 天有值、均值不为 0；
 *     - goal       「目标与 KPI」里今天生效的目标：落后（时间过了 20% 以后）、超出、按节奏会超出、已达成；
 *     - stock      今天生效的「主推」类记录对上的商品：缺货 / 有款式缺货 / 低于低库存阈值；
 *     - site       广告落地页（./site.ts）：广告还在花、活动带来的访问跳出率飙升，或点了广告却没到网站（广告平台与 Ptengine 都接了才有）；
 *     - onsite     站内触达方案卡（server/onsite/proposals.ts）：主推商品库存低 / 当季主题刚开始，对上一个在档案域名上投放的 Kumi 落地页——只出卡，人点「生成草稿」才建。
 * 一个检测出错不影响别的，结果里 partial = true（「有的数据这次没取到」）。
 */
import { In, IsNull, MoreThan, MoreThanOrEqual } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Actions, AssetReviews, Assets, Automations, Notifications, OntoRules, ReviewReviewers, Runs, Sessions } from "../db/entities.ts";
import { resource, resources, type Context } from "../store";
import { atLeast, permissionsOf } from "../assets/acl";
import { listAssets } from "../assets/repo";
import { addDays } from "../../shared/ontology/time.ts";
import { dateInZone } from "../../shared/ontology/expr.ts";
import { isContextType } from "../../shared/ontology/context.ts";
import { mergeTodayGaps, todayGapOf, TODAY_PULSE_MAX, type TodayData, type TodayFormat, type TodayGap, type TodayKind, type TodayPulse } from "../../shared/today.ts";
import { sourcePlatform } from "../../shared/ontology/standard-actions.ts";
import { platformLabel } from "../../shared/ontology/labels.ts";
import { RULE_NOTIFY_LIST_MAX } from "../../shared/ontology/rules.ts";
import type { AgentConfig, IntegrationConfig, Resource } from "../../shared/types.ts";
import type { OntologyRuntime } from "../ontology/runtime.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** 自动规则提醒看最近多久 */
export const RULE_LOOKBACK_MS = DAY;
/** 停了的自动化 / 规则：最近 14 天里停的才提 */
export const PAUSED_LOOKBACK_MS = 14 * DAY;
/** 指标异常：相对变化与 z 的阈值、前 7 天至少几天有值 */
export const ANOMALY_MIN_CHANGE = 0.15;
export const ANOMALY_MIN_Z = 2;
export const ANOMALY_BASE_DAYS = 7;
export const ANOMALY_MIN_BASE_DAYS = 5;
/** 一次全量最多看几个指标、几个目标、几件主推商品（控制平台调用） */
export const ANOMALY_METRICS_MAX = 3;
export const GOALS_MAX = 3;
export const STOCK_PRODUCTS_MAX = 5;
/** 目标过了多少时间以后才说「落后」（月初两三天的数不说明问题） */
export const GOAL_BEHIND_AFTER = 0.2;
/** 没有目标时按这个顺序挑关键指标（本体里有、能按天算的） */
export const HEADLINE_METRICS = ["platform_roas", "roas", "spend", "order_total", "net_sales", "orders"] as const;
/** 指标高了好还是低了好（不认识的不判断，句子不写好坏） */
const BETTER: Record<string, "up" | "down"> = { platform_roas: "up", roas: "up", net_sales: "up", order_total: "up", orders: "up", aov: "up", new_customers: "up", platform_conversions: "up", platform_conversion_value: "up", platform_cpa: "down", cpc: "down" };

export type Detected = { items: TodayData[]; partial: boolean; errors: string[]; /** 没取到的：哪一类、哪个平台、为什么（fix/today-partial） */ gaps: TodayGap[]; /** 昨天的数（h 流 2.1；与异常检测同一次计算） */ pulse?: TodayPulse[] };

/** 检测过程中记下的问题：errors 只进日志，gaps 给界面写「哪一类、哪个平台没取到」 */
type Sink = { errors: string[]; gaps: TodayGap[] };
const note = (sink: Sink, check: TodayKind, e: unknown, o: { whole?: boolean; platform?: string | null } = {}) => {
  sink.errors.push(`${check}: ${typeof e === "object" && e && !(e instanceof Error) ? JSON.stringify(e).slice(0, 300) : errText(e)}`);
  sink.gaps.push(todayGapOf(check, e, o));
};

/** 一个类型的数据来自哪个平台（只有一个平台时给显示名，否则 null） */
function platformOfType(rt: OntologyRuntime, typeName: string): string | null {
  const t = rt.types.get(typeName);
  const ps = [...new Set((t?.sources ?? []).map((s) => sourcePlatform(s)).filter((p) => p !== "unknown"))];
  return ps.length === 1 ? platformLabel(ps[0], ps[0]) : null;
}
/** 一个指标的数据来自哪个平台（用到的度量所在类型只有一个平台时） */
async function platformOfMetric(rt: OntologyRuntime, name: string | null): Promise<string | null> {
  const m = name ? rt.metrics.get(name) : undefined;
  if (!m) return null;
  const { baseMeasures } = await import("../ontology/metrics.ts");
  const ps = [...new Set(baseMeasures(rt, m).map((x) => (x ? platformOfType(rt, x.onType) : null)))];
  return ps.length === 1 ? ps[0] : null;
}
const errText = (e: unknown) => String(e instanceof Error ? e.message : e).slice(0, 300);
const json = <T>(s: string | null | undefined, fallback: T): T => {
  try {
    return s ? (JSON.parse(s) as T) : fallback;
  } catch {
    return fallback;
  }
};

/** 他现在看得到的资产（按 id；看不到 / 删了的不在结果里） */
async function visibleIds(ctx: Context, ids: string[]): Promise<Set<string>> {
  const uniq = [...new Set(ids.filter(Boolean))];
  if (!uniq.length) return new Set();
  const rows = await repo(Assets).find({ where: { id: In(uniq), workspaceId: ctx.workspaceId, deletedAt: IsNull() }, select: { id: true, kind: true, ownerId: true, visibility: true, summary: true } });
  const perms = await permissionsOf(ctx, rows);
  return new Set(rows.filter((r) => atLeast(perms.get(r.id) ?? "none", "view")).map((r) => r.id));
}

// ---------------------------------------------------------------- 自动规则提醒

type RuleNotice = { ruleId?: string; title?: string; typeTitle?: string; count?: number; items?: { oid?: string; title?: string; values?: Record<string, number | null> }[]; sessionId?: string; response?: { prepared?: number; action?: string; expired?: boolean } };

export async function detectRules(ctx: Context, now: number): Promise<TodayData[]> {
  if (!ctx.userId) return [];
  const rows = await repo(Notifications).find({
    where: { workspaceId: ctx.workspaceId, userId: ctx.userId, kind: "ontology_rule", createdAt: MoreThan(now - RULE_LOOKBACK_MS) },
    order: { createdAt: "DESC", id: "DESC" },
    take: 50,
  });
  const open = await visibleIds(ctx, rows.map((r) => r.assetId ?? ""));
  const latest = new Map<string, { n: (typeof rows)[number]; d: RuleNotice }>();
  for (const n of rows) {
    const d = json<RuleNotice>(n.data, {});
    if (!d.ruleId || !n.assetId || !open.has(n.assetId) || latest.has(d.ruleId)) continue;
    latest.set(d.ruleId, { n, d });
  }
  if (!latest.size) return [];
  // 规则删了不提；类型名（准备暂停只给广告活动）：条件里写了类型的直接用，分群的按发布定义里分群的类型
  const rules = new Map((await repo(OntoRules).find({ where: { workspaceId: ctx.workspaceId, id: In([...latest.keys()]) }, select: { id: true, when: true, title: true, ontologyId: true } })).map((r) => [r.id, r]));
  const segTypes = new Map<string, Map<string, string>>();
  const typeOf = async (ontologyId: string, when: Record<string, unknown>): Promise<string | undefined> => {
    if (typeof when.type === "string") return when.type;
    if (typeof when.segment !== "string") return undefined;
    if (!segTypes.has(ontologyId)) {
      const m = new Map<string, string>();
      try {
        const { getOntology, ontologyData } = await import("../ontology/defs.ts");
        for (const s of ontologyData(await getOntology(ctx, ontologyId)).published?.segments ?? []) m.set(s.name, s.on);
      } catch {
        /* 看不到定义：不判断类型 */
      }
      segTypes.set(ontologyId, m);
    }
    const name = String(when.segment);
    return segTypes.get(ontologyId)!.get(name) ?? segTypes.get(ontologyId)!.get(name.split(".").pop() ?? name);
  };
  const out: TodayData[] = [];
  for (const [ruleId, { n, d }] of latest) {
    const r = rules.get(ruleId);
    if (!r) continue;
    const prepared = d.response?.prepared && !d.response.expired ? d.response.prepared : 0;
    const typeName = await typeOf(r.ontologyId, json<Record<string, unknown>>(r.when, {}));
    out.push({
      kind: "rule",
      ruleId,
      ontologyId: r.ontologyId,
      title: d.title || r.title,
      ...(typeName ? { typeName } : {}),
      ...(d.typeTitle ? { typeTitle: d.typeTitle } : {}),
      count: Number(d.count) || (d.items?.length ?? 0),
      // 对象编号连同名字、这次的数一起带上（整体指标的「metric:…」不是对象，不带）
      objects: (d.items ?? [])
        .filter((x) => typeof x.oid === "string" && x.oid && !x.oid.startsWith("metric:"))
        .slice(0, RULE_NOTIFY_LIST_MAX)
        .map((x) => ({ oid: String(x.oid), title: String(x.title ?? "") || String(x.oid), ...(x.values && typeof x.values === "object" ? { values: x.values } : {}) })),
      ...(prepared ? { prepared } : {}),
      ...(d.response?.action ? { action: d.response.action } : {}),
      ...(d.sessionId ? { sessionId: d.sessionId } : {}),
      at: Number(n.createdAt),
    });
  }
  return out;
}

// ---------------------------------------------------------------- 等你处理

export async function detectPending(ctx: Context, now: number): Promise<TodayData[]> {
  if (!ctx.userId) return [];
  // 评审：我是评审人、还没提交、评审单还开着、没过截止时间
  const mine = await repo(ReviewReviewers).find({ where: { userId: ctx.userId, respondedAt: IsNull() }, select: { reviewId: true } });
  const open = mine.length ? await repo(AssetReviews).find({ where: { id: In(mine.map((x) => x.reviewId).slice(0, 200)), workspaceId: ctx.workspaceId, status: "open", dueAt: MoreThan(now) }, select: { id: true, createdAt: true }, order: { createdAt: "DESC" } }) : [];
  const reviewNames = new Map((open.length ? await repo(Assets).find({ where: { id: In(open.map((r) => r.id)), workspaceId: ctx.workspaceId, deletedAt: IsNull() }, select: { id: true, name: true } }) : []).map((a) => [a.id, a.name]));
  const reviews = open.filter((r) => reviewNames.has(r.id)).map((r) => ({ id: r.id, name: reviewNames.get(r.id)! }));

  // 等我确认的操作：我的会话里自动规则准备好的动作（没过期），和停在确认卡上的运行
  const sessions = await repo(Sessions).find({ where: { workspaceId: ctx.workspaceId, createdBy: ctx.userId, archived: false, updatedAt: MoreThan(now - 7 * DAY) }, select: { id: true, name: true }, take: 200, order: { updatedAt: "DESC" } });
  const prepared: { sessionId: string; title: string; count: number }[] = [];
  if (sessions.length) {
    const runs = await repo(Runs).find({ where: { workspaceId: ctx.workspaceId, sessionId: In(sessions.map((s) => s.id)) }, select: { id: true, sessionId: true, status: true } });
    const bySession = new Map<string, number>();
    const detached = runs.length ? await repo(Actions).find({ where: { workspaceId: ctx.workspaceId, runId: In(runs.map((r) => r.id)), detached: 1, status: "awaiting_approval" }, select: { id: true, runId: true, expiresAt: true } }) : [];
    const sessionOfRun = new Map(runs.map((r) => [r.id, r.sessionId]));
    for (const a of detached) if (a.expiresAt === null || a.expiresAt === undefined || Number(a.expiresAt) > now) bySession.set(sessionOfRun.get(a.runId)!, (bySession.get(sessionOfRun.get(a.runId)!) ?? 0) + 1);
    for (const r of runs) if (r.status === "awaiting_approval") bySession.set(r.sessionId, (bySession.get(r.sessionId) ?? 0) + 1);
    for (const s of sessions) if (bySession.get(s.id)) prepared.push({ sessionId: s.id, title: s.name, count: bySession.get(s.id)! });
  }

  // 我建的、最近 14 天里停了的自动化与自动规则（到期不算「停了」：到期另有续期提醒）
  const paused: { kind: "automation" | "rule"; id: string; title: string; ontologyId?: string }[] = [];
  const autos = await repo(Automations).find({ where: { workspaceId: ctx.workspaceId, createdBy: ctx.userId, status: "paused", updatedAt: MoreThanOrEqual(now - PAUSED_LOOKBACK_MS) }, select: { id: true }, take: 20 });
  const autoNames = new Map((autos.length ? await repo(Assets).find({ where: { id: In(autos.map((a) => a.id)), workspaceId: ctx.workspaceId, deletedAt: IsNull() }, select: { id: true, name: true } }) : []).map((a) => [a.id, a.name]));
  for (const a of autos) if (autoNames.has(a.id)) paused.push({ kind: "automation", id: a.id, title: autoNames.get(a.id)! });
  const rules = await repo(OntoRules).find({ where: { workspaceId: ctx.workspaceId, createdBy: ctx.userId, status: "paused", updatedAt: MoreThanOrEqual(now - PAUSED_LOOKBACK_MS) }, select: { id: true, title: true, ontologyId: true }, take: 20 });
  const ruleOk = await visibleIds(ctx, rules.map((r) => r.ontologyId));
  for (const r of rules) if (ruleOk.has(r.ontologyId)) paused.push({ kind: "rule", id: r.id, title: r.title, ontologyId: r.ontologyId });

  if (!reviews.length && !prepared.length && !paused.length) return [];
  return [{ kind: "pending", reviews: reviews.slice(0, 10), prepared: prepared.slice(0, 10), paused: paused.slice(0, 10), at: now }];
}

// ---------------------------------------------------------------- 连接需要重新授权

export async function detectConnections(ctx: Context, now: number): Promise<TodayData[]> {
  const items: { id: string; name: string; mcp: boolean }[] = [];
  const integs = (await resources(ctx, "integration")) as Resource<IntegrationConfig>[];
  if (integs.length) {
    const { connectionsOf } = await import("../integrations/credentials.ts");
    const conns = await connectionsOf(ctx, integs);
    for (const r of integs) {
      const c = conns[r.id];
      // 全空间的凭据只有所有者能重新授权
      if (c?.needsReauth && (c.scope === "user" || ctx.role === "owner")) items.push({ id: r.id, name: r.name, mcp: false });
    }
  }
  if (ctx.role === "owner") {
    for (const r of (await resources(ctx, "mcp")) as Resource<{ auth?: string; status?: string }>[])
      if (r.data?.auth === "oauth" && r.hasSecret && r.data?.status === "error") items.push({ id: r.id, name: r.name, mcp: true });
  }
  return items.length ? [{ kind: "connection", items: items.slice(0, 10), at: now }] : [];
}

// ---------------------------------------------------------------- 要取平台数据的：异常、目标、库存

/** Kumi 回答用的本体里，他看得到、已经发布的（与首页输入框下的一行、运行时同一份 resolveKumiConfig） */
export async function kumiOntologyIds(ctx: Context): Promise<string[]> {
  const published = (await listAssets({ ...ctx, trusted: false, system: false }, { kinds: ["ontology"], withData: false })).filter((a) => Number((a.summary as { v?: unknown } | undefined)?.v) > 0).map((a) => a.id);
  if (!published.length) return [];
  try {
    const { kumiAgentId, resolveKumiConfig } = await import("../engine/kumi.ts");
    const row = await resource({ ...ctx, trusted: true }, await kumiAgentId(ctx), "agent");
    const cfg: AgentConfig = await resolveKumiConfig(ctx, row);
    const ids = new Set(cfg.ontology?.ids ?? []);
    return published.filter((id) => ids.has(id));
  } catch {
    return [];
  }
}

const formatOf = (f: string | undefined): TodayFormat => (f === "currency" || f === "percent" || f === "ratio" ? f : "number");
const round = (v: number, d = 4) => Math.round(v * 10 ** d) / 10 ** d;

/** 均值、样本标准差 */
export function meanSd(xs: number[]): { mean: number; sd: number } {
  const mean = xs.reduce((a, x) => a + x, 0) / xs.length;
  const sd = xs.length > 1 ? Math.sqrt(xs.reduce((a, x) => a + (x - mean) ** 2, 0) / (xs.length - 1)) : 0;
  return { mean, sd };
}

/**
 * 昨天和前 7 天均值比（纯函数）：base 是前 7 天的值（null = 那天没有值），y 是昨天。
 * 前 7 天至少 5 天有值、均值不为 0；|变化| ≥ 15% 且（标准差为 0 时只看变化）|z| ≥ 2 才算异常。
 */
export function anomalyOf(base: (number | null)[], y: number | null): { mean: number; change: number; z: number | null; days: number } | null {
  const xs = base.filter((x): x is number => typeof x === "number" && Number.isFinite(x));
  if (y === null || !Number.isFinite(y) || xs.length < ANOMALY_MIN_BASE_DAYS) return null;
  const { mean, sd } = meanSd(xs);
  if (!mean) return null;
  const change = (y - mean) / Math.abs(mean);
  const z = sd > 0 ? (y - mean) / sd : null;
  if (Math.abs(change) < ANOMALY_MIN_CHANGE) return null;
  if (z !== null && Math.abs(z) < ANOMALY_MIN_Z) return null;
  return { mean, change, z, days: xs.length };
}

/**
 * 昨天的数的一格（纯函数）：昨天没有值 → null；前 7 天至少 5 天有值、均值不为 0 时给均值与变化，否则只写昨天的值（mean / change 为 null）。
 * 不看阈值（这不是异常，是每天都有的一行）。
 */
export function pulseStat(base: (number | null)[], y: number | null): { mean: number | null; change: number | null } | null {
  if (y === null || !Number.isFinite(y)) return null;
  const xs = base.filter((x): x is number => typeof x === "number" && Number.isFinite(x));
  if (xs.length < ANOMALY_MIN_BASE_DAYS) return { mean: null, change: null };
  const { mean } = meanSd(xs);
  if (!mean) return { mean: null, change: null };
  return { mean, change: (y - mean) / Math.abs(mean) };
}

type GoalRow = { metricName: string | null; direction: "at_least" | "at_most" };

async function detectGoals(ctx: Context, rt: OntologyRuntime, today: string, o: { signal?: AbortSignal; now: number }, out: TodayData[], sink: Sink): Promise<GoalRow[]> {
  const failed: { e: unknown; metric: string | null }[] = [];
  let tried = 0;
  const finish = async () => {
    for (const f of failed) note(sink, "goal", f.e, { whole: tried > 0 && failed.length === tried, platform: await platformOfMetric(rt, f.metric) });
  };
  const { goalProgress, rowsOf } = await import("../ontology/context/retrieve.ts");
  const { findMetric } = await import("../ontology/metrics.ts");
  const found: GoalRow[] = [];
  let n = 0;
  for (const t of rt.types.values()) {
    const c = t.context;
    if (!isContextType(t) || c?.kind !== "goal" || !c.goal) continue;
    const { rows } = await rowsOf(ctx, rt, t).catch((e) => (note(sink, "goal", e, { whole: true }), { rows: [] as Record<string, unknown>[] }));
    for (const r of rows) {
      if (n >= GOALS_MAX) return (await finish(), found);
      const from = typeof r[c.time?.from ?? ""] === "string" ? String(r[c.time!.from]).slice(0, 10) : null;
      const to = c.time?.to && typeof r[c.time.to] === "string" ? String(r[c.time.to]).slice(0, 10) : null;
      if ((from && from > today) || (to && to < today)) continue;
      n++;
      const gp = await goalProgress(ctx, rt, t, r, today, { signal: o.signal });
      if (!gp) continue;
      let metricName: string | null = null;
      try {
        metricName = findMetric(rt, String(r[c.goal.metric] ?? "")).name;
      } catch {
        /* 目标写的指标找不到：只算目标进度时 goalProgress 已经记了错 */
      }
      found.push({ metricName, direction: gp.direction });
      tried++;
      if (gp.error || gp.actual === null) {
        if (gp.error) failed.push({ e: gp.error, metric: metricName });
        continue;
      }
      const m = metricName ? rt.metrics.get(metricName) : undefined;
      const daysLeft = Math.max(0, Math.round((Date.parse(gp.period.to + "T00:00:00Z") - Date.parse(today + "T00:00:00Z")) / DAY));
      const base = { kind: "goal" as const, ontologyId: t.ontologyId, goal: gp.goal, metric: gp.metric, direction: gp.direction, target: gp.target, actual: round(gp.actual, 2), projected: gp.projected === null ? null : round(gp.projected, 2), daysLeft, format: formatOf(m?.def.format), ...(gp.currency ? { currency: gp.currency } : {}), at: o.now };
      if (gp.direction === "at_least") {
        if (gp.status === "met") out.push({ ...base, status: "met" });
        else if (gp.status === "behind" && gp.elapsed >= GOAL_BEHIND_AFTER) out.push({ ...base, status: "behind" });
      } else {
        if (gp.status === "exceeded") out.push({ ...base, status: "exceeded" });
        else if (gp.status === "behind") out.push({ ...base, status: "at_risk" });
      }
    }
  }
  await finish();
  return found;
}

/**
 * 要看的关键指标：目标里的指标优先，再按 HEADLINE_METRICS 的顺序。口径族里团队定了口径的（纠正后发布的「ROAS（Shopify 实收）」），
 * 关键指标换成团队口径（本体实测 2026-10-27 P0-2：首页也要按团队的新口径算）；团队口径要先同步、而且已经同步好的也能按天算
 */
export async function headlineMetrics(rt: OntologyRuntime, goals: Pick<GoalRow, "metricName" | "direction">[]): Promise<{ name: string; better: "up" | "down" | null }[]> {
  const { basisAvailable, familyOf, teamBasis } = await import("../ontology/basis.ts");
  // 能按天算：实时的；团队口径还可以是已经同步好的
  const daily = (name: string, synced = false) => {
    const m = rt.metrics.get(name);
    return !!m && (m.def.dimensions ?? []).includes("date") && (m.def.grains?.length ? m.def.grains.includes("day") : true) && (m.def.availability?.live !== false || (synced && basisAvailable(rt, m))) && !m.def.attribution;
  };
  const team = (name: string) => {
    const f = rt.metrics.has(name) ? familyOf(rt, name) : null;
    const t = f ? teamBasis(rt, f) : null;
    return t && t !== name && daily(t, true) ? t : name;
  };
  const picked: { name: string; better: "up" | "down" | null }[] = [];
  for (const g of goals) if (g.metricName && daily(g.metricName) && !picked.some((p) => p.name === g.metricName)) picked.push({ name: g.metricName, better: g.direction === "at_least" ? "up" : "down" });
  for (const h of HEADLINE_METRICS) {
    const name = team(h);
    if (daily(name, name !== h) && !picked.some((p) => p.name === name)) picked.push({ name, better: BETTER[name] ?? BETTER[h] ?? null });
  }
  return picked;
}

async function detectAnomalies(ctx: Context, rt: OntologyRuntime, yesterday: string, goals: GoalRow[], o: { signal?: AbortSignal; now: number }, out: TodayData[], sink: Sink, pulse: TodayPulse[] = []): Promise<void> {
  const { computeMetric, rankOptions } = await import("../ontology/metrics.ts");
  const picked = await headlineMetrics(rt, goals);
  const from = addDays(yesterday, -ANOMALY_BASE_DAYS);
  const metrics = picked.slice(0, ANOMALY_METRICS_MAX);
  // 没取到的（来源报错、没取全、出错）先记下，看完再判断是不是整类都没取到
  const missed: { e: unknown; metric: string }[] = [];
  let computed = 0;
  for (const p of metrics) {
    try {
      const res = await computeMetric(ctx, rt, { metric: p.name, period: { from, to: yesterday }, groupBy: ["date"], grain: "day", signal: o.signal });
      // 取得不全、有来源出错、多个币种：不下结论
      if (res.sourceErrors?.length) {
        for (const e of res.sourceErrors) missed.push({ e, metric: p.name });
        continue;
      }
      if (res.truncated) {
        const failed = res.coverage?.failed ?? [];
        if (failed.length) for (const f of failed) missed.push({ e: { source: f.source, code: f.timeout ? "timeout" : "platform_error" }, metric: p.name });
        else missed.push({ e: { code: "truncated" }, metric: p.name });
        continue;
      }
      computed++;
      if (res.totals?.length) continue;
      const additive = rankOptions(rt, p.name).additive;
      const byDay = new Map<string, number | null>();
      for (const r of res.rows) {
        const day = typeof r.group.date === "string" ? r.group.date : null;
        if (day) byDay.set(day, r.incomplete ? null : r.value);
      }
      // 可加总的指标某天没有记录就是 0（那天没花钱）；比率没有就是没有值
      const val = (d: string) => (byDay.has(d) ? byDay.get(d)! : additive && res.rows.length ? 0 : null);
      const base = Array.from({ length: ANOMALY_BASE_DAYS }, (_, i) => val(addDays(from, i)));
      const m = rt.metrics.get(p.name)!;
      const ps = pulseStat(base, val(yesterday));
      if (ps && pulse.length < TODAY_PULSE_MAX) {
        const currency = res.currency || res.total.currency;
        pulse.push({ metric: p.name, title: m.def.title || m.name, ontologyId: m.ontologyId, day: yesterday, value: round(val(yesterday)!), mean: ps.mean === null ? null : round(ps.mean), change: ps.change === null ? null : round(ps.change), format: formatOf(m.def.format), ...(currency ? { currency } : {}), better: p.better, platforms: [...(res.provenance?.platforms ?? [])] });
      }
      const a = anomalyOf(base, val(yesterday));
      if (!a) continue;
      const value = val(yesterday)!;
      out.push({
        kind: "anomaly",
        ontologyId: m.ontologyId,
        metric: p.name,
        metricTitle: m.def.title || m.name,
        day: yesterday,
        value: round(value),
        mean: round(a.mean),
        change: round(a.change),
        changePct: round(Math.abs(a.change) * 100, 2),
        z: a.z === null ? null : round(a.z, 2),
        baseDays: a.days,
        format: formatOf(m.def.format),
        ...(res.currency || res.total.currency ? { currency: res.currency || res.total.currency } : {}),
        better: p.better,
        provenance: res.provenance,
        at: o.now,
      });
    } catch (e) {
      if (o.signal?.aborted) throw e;
      missed.push({ e, metric: p.name });
    }
  }
  for (const m of missed) note(sink, "anomaly", m.e, { whole: computed === 0, platform: await platformOfMetric(rt, m.metric) });
}

async function detectStock(ctx: Context, rt: OntologyRuntime, o: { signal?: AbortSignal; now: number }, out: TodayData[], sink: Sink): Promise<void> {
  const { featuredObjects, featuredTypes, rowsOf } = await import("../ontology/context/retrieve.ts");
  const { productStocks, stockReady } = await import("../ontology/context/stock.ts");
  if (!stockReady(rt) || !rt.types.has("product")) return;
  const platform = platformOfType(rt, "product_variant") ?? platformOfType(rt, "product");
  /** 要看的商品：链接名 → 按哪类记录（「本月主推」）、属于哪个本体 */
  const want = new Map<string, { record: string; ontologyId: string }>();
  for (const f of (await featuredObjects(ctx, rt, { targetType: "product", signal: o.signal, now: o.now })).slice(0, STOCK_PRODUCTS_MAX)) {
    const h = String(f.row.handle ?? "").toLowerCase();
    if (h && !want.has(h)) want.set(h, { record: f.parts.type, ontologyId: rt.types.get(f.record.type)?.ontologyId ?? "" });
  }
  if (!want.size) {
    // 一件都没对上：可能是平台没回（featuredObjects 不报错，只是没有结果）。今天生效的主推记录里写了链接名的，按链接名直接读一次库存
    const today = dateInZone(o.now, rt.settings.timezone || "UTC");
    for (const t of featuredTypes(rt)) {
      const c = t.context!;
      const rel = (c.relates ?? []).filter((x) => x.type === "product");
      if (!rel.length) continue;
      for (const r of (await rowsOf(ctx, rt, t).catch(() => ({ rows: [] as Record<string, unknown>[] }))).rows) {
        const from = c.time ? String(r[c.time.from] ?? "").slice(0, 10) : "";
        const to = c.time?.to ? String(r[c.time.to] ?? "").slice(0, 10) : "";
        if ((from && from > today) || (to && to < today)) continue;
        for (const x of rel)
          for (const m of String(r[x.property] ?? "").match(/[A-Za-z0-9][A-Za-z0-9_\-.]{2,}/g) ?? [])
            if (/[-_\d]/.test(m) && want.size < STOCK_PRODUCTS_MAX && !want.has(m.toLowerCase())) want.set(m.toLowerCase(), { record: t.title || t.name, ontologyId: t.ontologyId });
      }
    }
    if (!want.size) return;
  }
  const { stocks, threshold, errors } = await productStocks(ctx, rt, [...want.keys()], { signal: o.signal });
  // 一件都没读到就是整类没取到（主推库存这次没法提醒）
  for (const e of errors) note(sink, "stock", e, { whole: !stocks.size, platform });
  for (const [h, w] of want) {
    const s = stocks.get(h);
    if (!s || (s.level !== "out" && s.level !== "low")) continue;
    out.push({ kind: "stock", ontologyId: w.ontologyId, product: s.title, handle: s.handle, level: s.level, available: s.available, variants: s.variants, outVariants: s.outVariants, threshold, record: w.record, at: o.now });
  }
}

/** 要取平台数据的三种检测（本体逐个，同一个人的实时缓存共用）；没有本体时 items 为空 */
export async function detectData(ctx: Context, now: number, o: { signal?: AbortSignal } = {}): Promise<Detected & { ontologies: number }> {
  const items: TodayData[] = [];
  const sink: Sink = { errors: [], gaps: [] };
  const errors = sink.errors;
  const ids = await kumiOntologyIds(ctx);
  if (!ids.length) return { items, partial: false, errors, gaps: [], ontologies: 0 };
  const { loadRuntime } = await import("../ontology/runtime.ts");
  const rt = await loadRuntime(ctx, { ids });
  const tz = rt.settings.timezone || "UTC";
  const today = dateInZone(now, tz);
  const yesterday = addDays(today, -1);
  // 一个运行时里装着 Kumi 用的全部本体（公共本体 + 场景）：每种检测跑一次，各条记下属于哪个本体
  // 一类整个出错（或这个人的检测时限到了还没轮到）：整类没取到
  const pulse: TodayPulse[] = [];
  const run = async (name: TodayKind, fn: () => Promise<unknown>) => {
    if (o.signal?.aborted) return note(sink, name, new Error("今天的检测超时"), { whole: true });
    try {
      await fn();
    } catch (e) {
      note(sink, name, o.signal?.aborted ? new Error("今天的检测超时") : e, { whole: true });
    }
  };
  let goals: GoalRow[] = [];
  await run("goal", async () => (goals = await detectGoals(ctx, rt, today, { signal: o.signal, now }, items, sink)));
  await run("anomaly", () => detectAnomalies(ctx, rt, yesterday, goals, { signal: o.signal, now }, items, sink, pulse));
  await run("stock", () => detectStock(ctx, rt, { signal: o.signal, now }, items, sink));
  // 广告落地页（广告 × Ptengine，./site.ts）：没接其中一边时直接跳过
  await run("site", async () => {
    const { detectSite } = await import("./site.ts");
    await detectSite(ctx, rt, yesterday, { signal: o.signal, now }, items, (e, x) => note(sink, "site", e, x));
  });
  // 站内触达方案卡（server/onsite/proposals.ts，Task 31）：用上面库存检测的结果与当季主题，对上一个在投放的 Kumi 落地页；只出卡、不建
  await run("onsite", async () => {
    const { detectOnsiteProposals } = await import("../onsite/proposals.ts");
    await detectOnsiteProposals(ctx, rt, today, { now }, items);
  });
  const gaps = mergeTodayGaps(sink.gaps);
  return { items, partial: gaps.length > 0 || !!o.signal?.aborted, errors, gaps, ontologies: ids.length, pulse };
}
