// 自动规则（本体 P1 设计 §4；计划 N5）：挂在本体（公共本体或场景）下的运行时记录（onto_rules），不进定义、不出版本。
// 本文件：服务层（建、改、暂停 / 恢复、静默、删、复制、接管、续期）+ 检查（定时任务 ontology_rules，每个本体一个任务）+
// 每日任务的注册口（ontology_daily：E1 的缺口处理、补基准题、检查变化）。响应（请 Agent 分析、准备 / 自动执行动作）由 N6 经 setRuleResponder 接上。
//
// 检查（checkDueRules）：
//   1. 到点的 active 规则；snoozed 到期改回 active；expiresAt 到了改 expired 并通知创建者；
//   2. 按「同一查询 + 同一创建者」归并（用创建者的凭据算——不放大权限；创建者不同就分开算）；先把全部命中算完再处理（冻结命中集合：
//      同一次检查里响应写回的对象不会触发别的规则）；
//   3. 与 onto_rule_states 比：进入（不在 → 在）触发；leave 规则反之；24 小时内同一对象只触发一次；一直在里面不重复；第一次检查只记下、不补发（Q12）；
//   4. 一次检查的新命中合成一条通知，按收件人拆开（负责人各收自己负责的；没有负责人 → 创建者；看不到这个本体的人 → 改给创建者并写进运行记录）；
//      同一规则 1 小时内同一收件人的未读通知合并；muted / snoozes 跳过；
//   5. 失败（缺集成、没授权、缺设置…）：这次记 failed；连续 3 次 → paused 并通知创建者下一步；用到的分群 / 指标被删或暂不可算 → 立即暂停；
//      平台限流（429）只跳过、不重试、不计失败；
//   6. 额度：每个工作空间每天最多 ONTOLOGY_RULE_CHECKS_PER_DAY 次查询（同查询合并后算一次），超了往后排 1 小时。
import { toolFailure } from "../../shared/tool-error.ts";
import { createHash, randomUUID } from "node:crypto";
import { In, IsNull, Like, MoreThan } from "typeorm";
import { repo, tx } from "../db/data-source.ts";
import { Memberships, Notifications, OntoObjects, OntoOwners, OntoRuleRuns, OntoRules, OntoRuleStates, type OntoRuleRow, type OntoRuleStateRow } from "../db/entities.ts";
import { ApiError, audit, authorize, fail, type Context } from "../store";
import { msg } from "../../shared/i18n/index.ts";
import { atLeast, permissionOf, type Level } from "../assets/acl";
import { getAsset, type LoadedAsset } from "../assets/repo";
import { notify } from "../assets/notifications";
import { log } from "../log";
import { requireEntitlement } from "../billing/subscriptions.ts";
import { ruleDailyQuota } from "../billing/limits.ts";
import { consumeDailyQuota, ensureJob, registerJobKind, releaseDailyQuota, removeJob, schedulerNow } from "../engine/scheduler.ts";
import { ontologyData, resolveOntologyId } from "./defs.ts";
import { loadRuntime, type OntologyRuntime, type RuntimeSegment } from "./runtime.ts";
import { findSegment, segmentMembers, type DailySource } from "./segments.ts";
import { computeMetric, findMetric, type GroupValue } from "./metrics.ts";
import { onPublished } from "./publish.ts";
import { ownerOf, registerMemberRemoved } from "./owners.ts";
import { recordOf } from "./target.ts";
import { dateInZone, exprCalls, exprRefs, parseExpr, ExprError } from "../../shared/ontology/expr.ts";
import { resolvePeriod } from "../../shared/ontology/time.ts";
import { resolveName, scopedName } from "../../shared/ontology/names.ts";
import { dimensionLabel, segmentCondition } from "../../shared/ontology/readable.ts";
import { isMetricReuse, type OntologyDef } from "../../shared/ontology/types.ts";
import type { BuildNote } from "../../shared/ontology/build/profile.ts";
import {
  hourlyAllowed,
  parseRuleCheck,
  RULE_AUTO_EXPIRES_DAYS,
  RULE_DEBOUNCE_MS,
  RULE_STATE_SLACK_MS,
  ruleByState,
  RULE_DEFAULTS,
  RULE_ENV,
  RULE_ENV_DEFAULTS,
  RULE_FAILURES_TO_PAUSE,
  RULE_NOTIFY_LIST_MAX,
  RULE_NOTIFY_MERGE_MS,
  RULE_RUNS_KEEP,
  type RuleCheck,
  type RuleDraft,
  type RuleFired,
  type RuleLimits,
  type RuleNoticeData,
  type RuleNoticeResponse,
  type RulePausedNoticeData,
  type RulePausedReason,
  type RuleRunDetail,
  type RuleRunStatus,
  type RuleStatus,
  type RuleThen,
  type RuleWhen,
  ruleInTrial,
  withoutRuleTrial,
  withRuleTrial,
} from "../../shared/ontology/rules.ts";

export const RULES_JOB = "ontology_rules";
export const DAILY_JOB = "ontology_daily";
const DAY_MS = 86_400_000;
/** 每日任务的时间（本体时区） */
export const DAILY_AT = "08:30";

// ---------------------------------------------------------------- 环境变量与额度

const envInt = (name: string, dflt: number) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= 0 && String(process.env[name] ?? "").trim() !== "" ? Math.floor(n) : dflt;
};
/** 每个工作空间每天：最多请 Agent 分析几次、最多检查几次（.env.example 写明）。计费 B12 起是「内部」套餐的值，其余套餐按权益（ruleQuota） */
export const ruleEnv = () => ({
  agentRunsPerDay: envInt(RULE_ENV.agentRunsPerDay, RULE_ENV_DEFAULTS.agentRunsPerDay),
  checksPerDay: envInt(RULE_ENV.checksPerDay, RULE_ENV_DEFAULTS.checksPerDay),
});

/** 工作空间每天的额度：按套餐（ruleAgentRunsPerDay / ruleChecksPerDay）；「内部」套餐与不限的用环境变量现值（计费 B12） */
export async function ruleQuota(workspaceId: string, key: "agentRunsPerDay" | "checksPerDay"): Promise<number> {
  return ruleDailyQuota(workspaceId, key === "agentRunsPerDay" ? "ruleAgentRunsPerDay" : "ruleChecksPerDay", ruleEnv()[key]);
}

/** 工作空间里的自动规则条数（套餐的 rules 上限按它算；到期了的也算，删掉才腾出名额） */
export async function ruleCount(workspaceId: string): Promise<number> {
  return repo(OntoRules).countBy({ workspaceId });
}

const hasAgent = (then: RuleThen[]) => then.some((t) => "agent" in t);

const AGENT_RUNS_NOTE = msg("今天的自动分析次数用完了");
/**
 * N6 用：请 Agent 分析之前占一次额度（这条规则每天 limits.agentRunsPerDay 次、工作空间每天按套餐 ruleAgentRunsPerDay 次，
 * 「内部」套餐是 ONTOLOGY_RULE_AGENT_RUNS_PER_DAY）。
 * 拿不到返回原因（运行记录与通知写「今天的自动分析次数用完了」）；占了但没真正跑起来时调 returnAgentRun 退回。
 */
export async function takeAgentRun(rule: Pick<RuleRecord, "id" | "workspaceId" | "limits">, now = schedulerNow()): Promise<{ ok: true } | { ok: false; reason: BuildNote }> {
  const perRule = Math.min(rule.limits.agentRunsPerDay, RULE_DEFAULTS.limits.agentRunsPerDay);
  if (!(await consumeDailyQuota(rule.workspaceId, `rule_agent:${rule.id}`, perRule, now))) return { ok: false, reason: { message: AGENT_RUNS_NOTE } };
  if (!(await consumeDailyQuota(rule.workspaceId, "rule_agent", await ruleQuota(rule.workspaceId, "agentRunsPerDay"), now))) {
    await releaseDailyQuota(rule.workspaceId, `rule_agent:${rule.id}`, now);
    return { ok: false, reason: { message: AGENT_RUNS_NOTE } };
  }
  return { ok: true };
}
export async function returnAgentRun(rule: Pick<RuleRecord, "id" | "workspaceId">, now = schedulerNow()): Promise<void> {
  await releaseDailyQuota(rule.workspaceId, `rule_agent:${rule.id}`, now);
  await releaseDailyQuota(rule.workspaceId, "rule_agent", now);
}

// ---------------------------------------------------------------- 行 ↔ 记录

export type RuleRecord = Omit<OntoRuleRow, "when" | "then" | "limits" | "pausedReason" | "followers" | "muted" | "snoozes" | "check" | "status"> & {
  when: RuleWhen;
  then: RuleThen[];
  check: RuleCheck;
  status: RuleStatus;
  limits: RuleLimits;
  pausedReason: RulePausedReason | null;
  followers: string[];
  muted: string[];
  snoozes: Record<string, number>;
};
const j = <T>(s: string | null | undefined, d: T): T => {
  if (!s) return d;
  try {
    return JSON.parse(s) as T;
  } catch {
    return d;
  }
};
export function ruleRecordOf(r: OntoRuleRow): RuleRecord {
  return {
    ...r,
    nextCheckAt: Number(r.nextCheckAt),
    lastCheckAt: r.lastCheckAt === null ? null : Number(r.lastCheckAt),
    snoozedUntil: r.snoozedUntil === null ? null : Number(r.snoozedUntil),
    expiresAt: r.expiresAt === null ? null : Number(r.expiresAt),
    createdAt: Number(r.createdAt),
    updatedAt: Number(r.updatedAt),
    when: j(r.when, {} as RuleWhen),
    then: j(r.then, [] as RuleThen[]),
    check: r.check as RuleCheck,
    status: r.status as RuleStatus,
    limits: { ...RULE_DEFAULTS.limits, ...j(r.limits, {}) },
    pausedReason: j(r.pausedReason, null),
    followers: j(r.followers, []),
    muted: j(r.muted, []),
    snoozes: j(r.snoozes, {}),
  };
}

// ---------------------------------------------------------------- 时间

/** 某时刻在时区里的墙上时间相对 UTC 的偏移（毫秒） */
function zoneOffset(ms: number, tz: string): number {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
      .formatToParts(new Date(ms))
      .map((x) => [x.type, x.value]),
  );
  return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour) % 24, Number(p.minute), Number(p.second)) - Math.floor(ms / 1000) * 1000;
}
/** 时区里的「YYYY-MM-DD HH:mm」→ UTC 毫秒 */
export function zonedTime(ymd: string, hour: number, minute: number, tz: string): number {
  const [y, m, d] = ymd.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d, hour, minute);
  const first = guess - zoneOffset(guess, tz);
  return guess - zoneOffset(first, tz);
}
const addDay = (ymd: string, n: number) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/** 下一次检查：daily@HH:mm 按本体时区的下一个 HH:mm（严格晚于 now）；hourly 下一个整点 */
export function nextCheckAt(check: RuleCheck | string, tz: string, now: number): number {
  const c = parseRuleCheck(check) ?? parseRuleCheck(RULE_DEFAULTS.check)!;
  if (c.hourly) return Math.floor(now / 3_600_000) * 3_600_000 + 3_600_000;
  const today = dateInZone(now, tz);
  const t = zonedTime(today, c.hour, c.minute, tz);
  return t > now ? t : zonedTime(addDay(today, 1), c.hour, c.minute, tz);
}
const dailyAt = (tz: string, now: number) => nextCheckAt(`daily@${DAILY_AT}`, tz, now);

// ---------------------------------------------------------------- 本体与权限

const systemCtx = (workspaceId: string): Context => ({ workspaceId, userId: "system", role: "owner", system: true });
async function ontologyAsset(workspaceId: string, id: string): Promise<LoadedAsset | null> {
  try {
    return await getAsset(systemCtx(workspaceId), id, { kinds: ["ontology"] });
  } catch {
    return null;
  }
}
const tzOf = (a: LoadedAsset) => ontologyData(a).settings?.timezone || "UTC";

/** 某个成员对本体的权限（不是成员 → none） */
async function levelOf(workspaceId: string, userId: string, a: LoadedAsset): Promise<Level> {
  const m = await repo(Memberships).findOne({ where: { workspaceId, userId } });
  if (!m) return "none";
  return permissionOf({ workspaceId, userId, role: m.role as Context["role"] }, { id: a.id, kind: "ontology", ownerId: a.ownerId, visibility: a.visibility, summary: a.summary as Record<string, unknown> });
}

/** 规则的权限要求：只通知自己 → 查看者；通知别人 / 请 Agent / 动作 → 编辑者 */
function needOf(draft: Pick<RuleDraft, "then">, userId: string): Level {
  for (const t of draft.then) {
    if ("notify" in t) {
      if (t.notify.some((x) => x !== "creator" && x !== userId)) return "edit";
    } else return "edit";
  }
  return "view";
}

async function ruleOrFail(ctx: Context, id: string): Promise<{ rule: RuleRecord; asset: LoadedAsset }> {
  const row = await repo(OntoRules).findOne({ where: { id, workspaceId: ctx.workspaceId } });
  if (!row) fail(404, "没有这条自动规则");
  const asset = await ontologyAsset(ctx.workspaceId, row!.ontologyId);
  if (!asset) fail(404, "没有这条自动规则");
  return { rule: ruleRecordOf(row!), asset: asset! };
}
/** 管理一条规则：创建者本人，或对本体有编辑权限的人 */
async function assertManage(ctx: Context, rule: RuleRecord, asset: LoadedAsset): Promise<void> {
  if (ctx.system || ctx.userId === rule.createdBy) return;
  if (!atLeast(await levelOf(ctx.workspaceId, ctx.userId, asset), "edit")) fail(403, "只有规则的创建者或能编辑这个本体的人可以改这条规则");
}

// ---------------------------------------------------------------- 校验

const clampLimits = (l: Partial<RuleLimits> | undefined): RuleLimits => {
  const d = RULE_DEFAULTS.limits;
  const pick = (v: unknown, max: number) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(max, Math.floor(v))) : max);
  return { agentRunsPerDay: pick(l?.agentRunsPerDay, d.agentRunsPerDay), actionsPerRun: pick(l?.actionsPerRun, d.actionsPerRun), actionsPerDay: pick(l?.actionsPerDay, d.actionsPerDay) };
};

/** 条件的形状、检查频率、引用的分群 / 指标 / 类型（按创建者能看到的已发布版本）；返回规范化后的条件（分群、指标写全名） */
async function validateDraft(ctx: Context, ontologyId: string, draft: RuleDraft): Promise<{ when: RuleWhen; check: RuleCheck; then: RuleThen[]; rt: OntologyRuntime }> {
  const w = draft.when as Record<string, unknown> | undefined;
  const shapes = w ? ["segment", "metric", "where", "gap"].filter((k) => k in w) : [];
  if (shapes.length !== 1) fail(400, "自动规则的条件要写一种：分群、指标、条件或改进建议", undefined, { code: "bad_rule" });
  const check = (draft.check ?? RULE_DEFAULTS.check) as RuleCheck;
  if (!parseRuleCheck(check)) fail(400, "检查时间要写成 daily@HH:mm（例如 daily@09:00）或 hourly", undefined, { code: "bad_rule_check" });
  if (check === "hourly" && !hourlyAllowed(draft.when)) fail(400, "只有「今天」的整体指标可以每小时检查，其余每天检查一次", undefined, { code: "bad_rule_check" });
  if (!Array.isArray(draft.then) || !draft.then.length) fail(400, "自动规则要写满足条件时做什么", undefined, { code: "bad_rule" });
  for (const t of draft.then) {
    const ok = t && typeof t === "object" && (("notify" in t && Array.isArray(t.notify)) || ("agent" in t && typeof t.agent === "string") || ("action" in t && (t.mode === "prepare" || t.mode === "auto")));
    if (!ok) fail(400, "自动规则的响应只能是通知、请 Agent 分析或动作", undefined, { code: "bad_rule" });
  }
  const rt = await loadRuntime({ ...ctx, trusted: false }, { ids: [ontologyId] });
  let when = draft.when;
  if ("segment" in when) {
    if (when.on !== "enter" && when.on !== "leave") fail(400, "分群条件要写进入（enter）还是离开（leave）", undefined, { code: "bad_rule" });
    when = { segment: findSegment(rt, when.segment).name, on: when.on };
  } else if ("metric" in when) {
    const m = when.metric;
    const metric = findMetric(rt, m.name);
    if (![">", ">=", "<", "<="].includes(m.op) || typeof m.value !== "number" || !Number.isFinite(m.value)) fail(400, "指标条件要写比较（> >= < <=）和一个数", undefined, { code: "bad_rule" });
    try {
      resolvePeriod(m.period, "UTC");
    } catch (e) {
      if (e instanceof ExprError) throw new ApiError(400, e.message, { params: e.params, code: "bad_period" });
      throw e;
    }
    if (m.segment) findSegment(rt, m.segment);
    if (m.of && !(metric.def.dimensions ?? []).includes(m.of)) {
      const ty = rt.types.get(m.of) ?? [...rt.types.values()].find((t) => t.name.endsWith(`.${m.of}`));
      fail(400, "「{metric}」不能按「{dim}」逐个看", { metric: metric.def.title, dim: (ty?.title || String(m.of)).slice(0, 60) }, { code: "bad_rule" });
    }
    const { crossing: _c, ...rest } = m;
    when = { metric: { ...rest, name: metric.name, ...(m.crossing === true ? { crossing: true } : {}) } };
  } else if ("where" in when) {
    const seg = adHocSegment(rt, ontologyId, when.where, when.type);
    propertyCheck(rt, seg);
    perObjectCheck(rt, ontologyId, seg);
    when = { where: when.where, type: when.type, ...(when.crossing === true ? { crossing: true } : {}) };
  }
  // 动作：认动作名、场景里的本地名，也认工具名（onto_pause_campaign——模型从本体摘要里看到的是工具名）；存运行时里的动作名，
  // 确认卡、规则说明按它找显示名（3008 演示：卡上露出「onto_pause_campaign」）；本体里没有的动作在出卡前退回
  const then = draft.then.map((t) => {
    if (!("action" in t)) return t;
    const a = findRuleAction(rt, String(t.action));
    if (!a) {
      const titles = [...rt.actions.values()].map((x) => x.title || x.name).slice(0, 12);
      fail(400, "本体里没有这个动作；能用的动作：{actions}", { actions: titles.join("、") || "—" }, { code: "unknown_action", details: { actions: [...rt.actions.keys()].slice(0, 40) } });
    }
    return { ...t, action: a!.name };
  });
  return { when, check, then, rt };
}

/** 规则里的动作引用 → 运行时里的动作：动作名、场景本地名（slug.name 的 name）、工具名（onto_ + 名字里的点换成下划线） */
export function findRuleAction(rt: OntologyRuntime, ref: string): (OntologyRuntime["actions"] extends Map<string, infer V> ? V : never) | undefined {
  const all = [...rt.actions.values()];
  return rt.actions.get(ref) ?? all.find((a) => a.name.endsWith(`.${ref}`)) ?? all.find((a) => `onto_${a.name.replace(/\./g, "_")}` === ref) ?? (ref.startsWith("onto_") ? all.find((a) => a.name.split(".").pop() === ref.slice(5)) : undefined);
}

/**
 * 临时条件里用到的指标要能按规则挂的类型逐个算（和分群同一条规矩，validate.ts 的 segment_metric_dimension）：
 * 挂错了类型（用户说「按门店逐个看」，规则挂在「门店活动」上）在出卡前退回，写明这个指标能按哪些类型逐个看（真实模型走查 11 严重 3）。
 * 文案只写显示名；details.types 给模型看类型名。
 */
function perObjectCheck(rt: OntologyRuntime, ontologyId: string, seg: RuntimeSegment): void {
  let calls: ReturnType<typeof exprCalls>;
  try {
    calls = exprCalls(parseExpr(seg.def.where));
  } catch {
    return;
  }
  const unit = rt.core?.id === ontologyId ? rt.core : rt.scenarios.find((s) => s.id === ontologyId);
  const core = unit?.layer === "scenario" ? (rt.core?.def ?? null) : null;
  const on = rt.types.get(seg.on);
  const localOn = unit?.layer === "scenario" && seg.on.startsWith(`${unit.slug}.`) ? seg.on.slice(unit.slug.length + 1) : seg.on;
  for (const n of new Set([...calls.metrics.map((x) => x.name), ...calls.daysInRow.map((x) => x.name)])) {
    const full = seg.metrics[n] ?? n;
    const m = rt.metrics.get(full) ?? [...rt.metrics.values()].find((x) => x.name.endsWith(`.${n}`) || x.def.name === n);
    if (!m) continue;
    const dims = m.def.dimensions ?? [];
    if (dims.includes(localOn) || dims.includes(seg.on)) continue;
    const typeOfDim = (d: string) => (d.includes(".") ? undefined : (rt.types.get(d) ?? [...rt.types.values()].find((t) => t.name.endsWith(`.${d}`))));
    const types = dims.map((d) => ({ d, t: typeOfDim(d) })).filter((x) => !!x.t).map((x) => ({ name: x.d, title: x.t!.title || x.d }));
    const label = (d: string) => (unit ? dimensionLabel(unit.def, core, m.def, d) : d);
    throw new ApiError(400, msg("「{metric}」不能按「{type}」逐个看（它能按 {dims} 拆）：规则挂在哪个类型上，就按那个类型逐个看"), {
      params: { metric: m.def.title || n, type: on?.title || localOn, dims: dims.filter((d) => d !== "date").map(label).join("、") || "—" },
      code: "rule_type_mismatch",
      details: { types },
    });
  }
}

/**
 * 临时条件里直接写的属性要是规则挂的类型的属性：写了不存在的名字（例如把关系那头的类型名「landing_page」当属性比）求值时永远是空、规则从不提醒，
 * 出卡前退回，写明能用哪些属性（真实模型走查 Task 17：「落地页区块」上写 landing_page == '页面名'，应写 page_name）。文案写显示名，details 给模型看属性名
 */
function propertyCheck(rt: OntologyRuntime, seg: RuntimeSegment): void {
  let props: string[];
  try {
    props = exprRefs(parseExpr(seg.def.where)).props;
  } catch {
    return;
  }
  const t = rt.types.get(seg.on);
  if (!t) return;
  const own = t.properties.filter((p) => !p.retired);
  const unknown = props.filter((n) => !own.some((p) => p.name === n) && !(n === "owner" && t.owner));
  if (!unknown.length) return;
  throw new ApiError(400, msg("条件里的「{names}」不是「{type}」的属性：能用的属性有 {props}"), {
    params: { names: unknown.join("、"), type: t.title || seg.on, props: own.slice(0, 30).map((p) => p.title || p.name).join("、") },
    code: "rule_unknown_property",
    details: { properties: own.map((p) => ({ name: p.name, title: p.title })) },
  });
}

/** 临时条件（where + type）当成一个不进本体的分群求值（同一套求值） */
function adHocSegment(rt: OntologyRuntime, ontologyId: string, where: string, type: string): RuntimeSegment {
  const unit = rt.core?.id === ontologyId ? rt.core : rt.scenarios.find((s) => s.id === ontologyId);
  if (!unit) fail(400, "这个本体还没发布，不能建自动规则", undefined, { code: "unpublished" });
  const scope = { layer: unit!.layer, slug: unit!.slug, core: rt.core?.def ?? null };
  const on = resolveName(unit!.def, scope, type, "type");
  const onName = on ? (on.layer === "core" ? on.name : scopedName("scenario", unit!.slug, on.name)) : null;
  if (!onName || !rt.types.has(onName)) fail(400, "没有对象类型「{type}」", { type: String(type).slice(0, 80) }, { code: "unknown_type" });
  try {
    parseExpr(where);
  } catch (e) {
    if (e instanceof ExprError) throw new ApiError(400, e.message, { params: e.params, code: "bad_rule" });
    throw e;
  }
  const metrics: Record<string, string> = {};
  for (const m of unit!.def.metrics ?? []) {
    const local = isMetricReuse(m) ? m.reuse : m.name;
    const full = isMetricReuse(m) || unit!.layer === "core" ? local : scopedName("scenario", unit!.slug, local);
    if (rt.metrics.has(full)) metrics[local] = full;
  }
  const links: RuntimeSegment["links"] = {};
  for (const l of rt.links.values()) {
    const local = l.ontologyId === unit!.id ? (unit!.layer === "core" ? l.name : l.name.slice(unit!.slug.length + 1)) : l.name;
    if (l.fromType === onName) links[local] = { link: l.name, dir: "out", peer: l.toType };
    else if (l.toType === onName) links[local] = { link: l.name, dir: "in", peer: l.fromType };
  }
  const name = `__rule_${createHash("sha256").update(`${onName}|${where}`).digest("hex").slice(0, 12)}`;
  return { def: { name, title: rt.types.get(onName)!.title, on: onName, where }, name, ontologyId, v: unit!.v, scope: unit!.layer === "core" ? "core" : unit!.slug, on: onName, metrics, links };
}

/** 标题：用户写的；不写时用条件那一小句（「ROAS（平台口径）连续 3 天低于 1.5」），认不出退回到分群 / 指标 / 类型的标题 */
function defaultTitle(when: RuleWhen, rt: OntologyRuntime, ontologyId: string): string {
  if ("where" in when) {
    const unit = rt.core?.id === ontologyId ? rt.core : rt.scenarios.find((s) => s.id === ontologyId);
    const cond = unit ? segmentCondition({ on: when.type, where: when.where }, { def: unit.def, core: rt.core?.def ?? null }, "zh") : null;
    if (cond) return cond.slice(0, 200);
  }
  if ("segment" in when) return rt.segments?.get(when.segment)?.def.title ?? when.segment;
  if ("metric" in when) return rt.metrics.get(when.metric.name)?.def.title ?? when.metric.name;
  if ("where" in when) return rt.types.get(when.type)?.title ?? when.type;
  return msg("本体出现新的改进建议");
}

const hasAuto = (then: RuleThen[]) => then.some((t) => "action" in t && t.mode === "auto");

// ---------------------------------------------------------------- 服务层

export type CreateRuleOptions = {
  mode: "tool" | "api";
  /** 确认卡上列出的「现在已经符合的」对象：记下来、不补发通知（不给时第一次检查只记下、不通知） */
  baseline?: string[];
  now?: number;
};

/**
 * 建规则之前的检查（确认卡与 createRule 共用）：本体在、看得到；权限（只通知自己 → 查看者；通知别人 / 请 Agent / 动作 → 编辑者；
 * 自动执行 → 编辑者且动作标了 automatable）；条件的形状、检查频率、引用的分群 / 指标 / 类型。返回规范化后的条件与运行时。
 */
export async function checkRuleDraft(ctx: Context, ontologyRef: string, draft: RuleDraft): Promise<{ ontologyId: string; asset: LoadedAsset; level: Level; tz: string; when: RuleWhen; check: RuleCheck; then: RuleThen[]; rt: OntologyRuntime }> {
  if (ctx.apiKeyId) fail(403, "自动规则需要登录 Kumi");
  const ontologyId = await resolveOntologyId(ctx, ontologyRef);
  const asset = await ontologyAsset(ctx.workspaceId, ontologyId);
  if (!asset) fail(404, "没有这个本体");
  const level = ctx.system ? "manage" : await levelOf(ctx.workspaceId, ctx.userId, asset!);
  if (!atLeast(level, "view")) fail(404, "没有这个本体");
  if (needOf(draft, ctx.userId) === "edit" && !atLeast(level, "edit")) fail(403, "通知别人、请 Agent 分析或执行动作需要这个本体的编辑权限；只提醒自己的规则谁都可以建");
  const v = await validateDraft(ctx, ontologyId, draft);
  for (const t of v.then)
    if ("action" in t && t.mode === "auto") {
      const a = [...v.rt.actions.values()].find((x) => x.name === t.action || x.name.endsWith(`.${t.action}`));
      if (!a?.automatable) fail(400, "动作「{action}」没有标「可在自动规则里自动执行」，只能准备好等人确认", { action: String(t.action).slice(0, 80) }, { code: "not_automatable" });
    }
  return { ontologyId, asset: asset!, level, tz: tzOf(asset!), ...v };
}

/** 看的人对本体的权限（抽屉分组、能不能管）；看不到 404 */
export async function ontologyAccess(ctx: Context, ontologyRef: string): Promise<{ ontologyId: string; asset: LoadedAsset; level: Level; tz: string }> {
  const ontologyId = await resolveOntologyId(ctx, ontologyRef);
  const asset = await ontologyAsset(ctx.workspaceId, ontologyId);
  if (!asset) fail(404, "没有这个本体");
  const level = ctx.system ? "manage" : await levelOf(ctx.workspaceId, ctx.userId, asset!);
  if (!atLeast(level, "view")) fail(404, "没有这个本体");
  return { ontologyId, asset: asset!, level, tz: tzOf(asset!) };
}

/** 能不能给别人发提醒（确认卡上「通知负责人」能不能选） */
export const canNotifyOthers = (level: Level) => atLeast(level, "edit");

/**
 * 建规则前的套餐检查（计费 B12）：条数到了套餐上限、或要请 Agent 分析而套餐不含 → 402 plan_required（前端弹统一的升级对话框）。
 * 确认卡点「允许执行」时（server/engine/approval.ts 的确认前检查）与 createRule 都调。
 */
export async function requireRulePlan(ctx: Context, then: RuleThen[], rt?: OntologyRuntime): Promise<void> {
  await requireEntitlement(ctx, "rules", () => ruleCount(ctx.workspaceId));
  if (hasAgent(then)) await requireEntitlement(ctx, "ruleAgent");
  // 自动执行写回广告平台的动作（计费走查 B11）：套餐不含 writeActions 时建规则就拦——不让人以为建好了会自动改平台、
  // 结果每次都只是准备动作。「准备动作」（要人点允许执行）照常能建，点的时候再弹升级对话框
  if (rt && autoWritesPlatform(rt, then)) await requireEntitlement(ctx, "writeActions");
}

/** then 里有没有「自动执行」的集成动作（写回广告平台） */
const autoWritesPlatform = (rt: OntologyRuntime, then: RuleThen[]): boolean =>
  then.some((t) => "action" in t && t.mode === "auto" && [...rt.actions.values()].find((x) => x.name === t.action || x.name.endsWith(`.${t.action}`))?.kind === "integration");

/** 建规则。权限见 checkRuleDraft；套餐见 requireRulePlan */
export async function createRule(ctx: Context, ontologyRef: string, draft: RuleDraft, o: CreateRuleOptions = { mode: "tool" }): Promise<RuleRecord> {
  const now = o.now ?? schedulerNow();
  const v = await checkRuleDraft(ctx, ontologyRef, draft);
  await requireRulePlan(ctx, v.then, v.rt);
  const { ontologyId, asset } = v;
  const tz = v.tz;
  const id = `rule_${randomUUID().replaceAll("-", "")}`;
  const row: OntoRuleRow = {
    id,
    workspaceId: ctx.workspaceId,
    ontologyId,
    createdBy: ctx.userId,
    title: (draft.title?.trim() || defaultTitle(v.when, v.rt, ontologyId)).slice(0, 200),
    when: JSON.stringify(v.when),
    check: v.check,
    then: JSON.stringify(withRuleTrial(v.then)),
    limits: JSON.stringify(clampLimits(draft.limits)),
    status: "active",
    snoozedUntil: null,
    expiresAt: hasAuto(v.then) ? now + RULE_AUTO_EXPIRES_DAYS * DAY_MS : null,
    pausedReason: null,
    failures: 0,
    followers: "[]",
    muted: "[]",
    snoozes: "{}",
    nextCheckAt: nextCheckAt(v.check, tz, now),
    lastCheckAt: o.baseline ? now : null,
    createdAt: now,
    updatedAt: now,
  };
  await tx(async () => {
    await repo(OntoRules).insert(row);
    if (o.baseline?.length) await repo(OntoRuleStates).insert([...new Set(o.baseline)].slice(0, 2000).map((objectId) => ({ id: newId("rs"), workspaceId: ctx.workspaceId, ruleId: id, objectId, inSince: now, leftAt: null, lastFiredAt: null })));
    await ensureJob(ctx.workspaceId, RULES_JOB, ontologyId, row.nextCheckAt);
  });
  await ensureDigestJob(ctx.workspaceId, now);
  await audit(ctx, "ontology.rule.create", id, { ontologyId, title: row.title, when: v.when, check: v.check, then: v.then.map((t) => Object.keys(t)[0]), via: o.mode });
  return ruleRecordOf(row);
}

const newId = (p: string) => `${p}_${randomUUID().replaceAll("-", "")}`;

export type RulePatch = { title?: string; when?: RuleWhen; check?: RuleCheck; then?: RuleThen[]; limits?: Partial<RuleLimits> };

/** 键排好序的 JSON（比较两份条件 / 响应是否相同：键的顺序不同不算改了） */
const stableJson = (v: unknown): string =>
  JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, (x as Record<string, unknown>)[k]])) : x));

/**
 * 运行身份（安全修复：本体编辑者借规则创建者身份读数据、发给自己）：会影响「读什么数据、做什么、发给谁」的改动——
 * 条件（when，读哪些数据、阈值）、响应（then：通知谁、请 Agent 分析什么、执行什么动作）、调高动作 / 分析次数上限。
 * 不是运行身份本人的人做了这些改动，运行身份就换成他（之后按他当时的权限检查与响应）。只改标题、检查时间不换。
 */
export function ruleExecChanges(rule: Pick<RuleRecord, "when" | "then" | "limits">, next: { when: RuleWhen; then: RuleThen[]; limits?: Partial<RuleLimits> }): string[] {
  const out: string[] = [];
  if (stableJson(next.when) !== stableJson(rule.when)) out.push("when");
  // 试运行只由服务端决定（withRuleTrial），不算「要做的事改了」：两边去掉 trial 再比
  if (stableJson(withoutRuleTrial(next.then)) !== stableJson(withoutRuleTrial(rule.then))) out.push("then");
  const l = clampLimits({ ...rule.limits, ...(next.limits ?? {}) });
  if ((Object.keys(l) as (keyof RuleLimits)[]).some((k) => l[k] > rule.limits[k])) out.push("limits");
  return out;
}

/** 运行身份换成 ctx：写 createdBy（调用方的事务里）、审计 ontology.rule.run_as、通知原运行身份「之后以 Y 的身份运行」 */
async function switchRuleRunner(ctx: Context, rule: RuleRecord, ontologyName: string, o: { via: "edit" | "run" | "takeover"; fields?: string[] }): Promise<void> {
  await repo(OntoRules).update({ id: rule.id }, { createdBy: ctx.userId });
  await audit(ctx, "ontology.rule.run_as", rule.id, { ontologyId: rule.ontologyId, from: rule.createdBy, to: ctx.userId, via: o.via, ...(o.fields ? { fields: o.fields } : {}) });
  if (await repo(Memberships).existsBy({ workspaceId: ctx.workspaceId, userId: rule.createdBy }))
    await notify({ workspaceId: ctx.workspaceId, userId: rule.createdBy, actorId: ctx.userId, kind: "run_as_changed", assetId: rule.ontologyId, data: { name: ontologyName, assetKind: "ontology", ruleId: rule.id, title: rule.title, via: o.via } });
}

/** 改规则（创建者或本体编辑者）。改了条件就清掉状态，下一次检查重新记基线（不把已经在里面的当成新进入） */
export async function updateRule(ctx: Context, id: string, patch: RulePatch, o: { now?: number } = {}): Promise<RuleRecord> {
  const now = o.now ?? schedulerNow();
  const { rule, asset } = await ruleOrFail(ctx, id);
  await assertManage(ctx, rule, asset);
  const draft: RuleDraft = { title: patch.title ?? rule.title, when: patch.when ?? rule.when, check: patch.check ?? rule.check, then: patch.then ?? rule.then, limits: { ...rule.limits, ...(patch.limits ?? {}) } };
  // 不是运行身份本人：按自己的权限校验（看不到的分群、指标在这里就拒绝）；改了要做的事就换成自己的身份运行
  const other = !ctx.system && ctx.userId !== rule.createdBy;
  const checked = await validateDraft(ctx, rule.ontologyId, draft);
  // 试运行由服务端决定：动作名与参数都没变的沿用原来的状态，改了就重新试运行
  const v = { ...checked, then: withRuleTrial(checked.then, rule.then) };
  const changes = other ? ruleExecChanges(rule, { when: v.when, then: v.then, limits: patch.limits }) : [];
  const runner = changes.length ? ctx.userId : rule.createdBy;
  if (needOf(draft, runner) === "edit" && !ctx.system && !atLeast(await levelOf(ctx.workspaceId, ctx.userId, asset), "edit")) fail(403, "通知别人、请 Agent 分析或执行动作需要这个本体的编辑权限；只提醒自己的规则谁都可以建");
  if (changes.length) {
    // 换成自己运行：自己是查看者不行；自动执行的动作要标了 automatable（与建规则同一套）
    if (ctx.role === "viewer" || ctx.apiKeyId) fail(403, "查看者不能改别人的自动规则要做的事");
    for (const t of v.then)
      if ("action" in t && t.mode === "auto") {
        const a = [...v.rt.actions.values()].find((x) => x.name === t.action || x.name.endsWith(`.${t.action}`));
        if (!a?.automatable) fail(400, "动作「{action}」没有标「可在自动规则里自动执行」，只能准备好等人确认", { action: String(t.action).slice(0, 80) }, { code: "not_automatable" });
      }
  }
  // 套餐（计费 B12）：只拦新加的「请 Agent 分析」；降级前就有的照常能改别的
  if (hasAgent(v.then) && !hasAgent(rule.then)) await requireEntitlement(ctx, "ruleAgent");
  if (autoWritesPlatform(v.rt, v.then) && !autoWritesPlatform(v.rt, rule.then)) await requireEntitlement(ctx, "writeActions");
  // 换了运行身份也重新记基线：命中按新身份算，不把「换人后才看得到的」当成新进入
  const whenChanged = JSON.stringify(v.when) !== JSON.stringify(rule.when) || changes.length > 0;
  const set: Partial<OntoRuleRow> = {
    title: (patch.title?.trim() || rule.title).slice(0, 200),
    when: JSON.stringify(v.when),
    check: v.check,
    then: JSON.stringify(v.then),
    limits: JSON.stringify(clampLimits(draft.limits)),
    nextCheckAt: v.check !== rule.check ? nextCheckAt(v.check, tzOf(asset), now) : rule.nextCheckAt,
    expiresAt: hasAuto(v.then) ? (rule.expiresAt ?? now + RULE_AUTO_EXPIRES_DAYS * DAY_MS) : null,
    updatedAt: now,
    ...(whenChanged ? { lastCheckAt: null } : {}),
  };
  await tx(async () => {
    await repo(OntoRules).update({ id }, set);
    if (whenChanged) await repo(OntoRuleStates).delete({ workspaceId: ctx.workspaceId, ruleId: id });
    await ensureJob(ctx.workspaceId, RULES_JOB, rule.ontologyId, set.nextCheckAt!);
    if (changes.length) await switchRuleRunner(ctx, { ...rule, title: set.title! }, asset.name, { via: "edit", fields: changes });
  });
  await audit(ctx, "ontology.rule.update", id, { ontologyId: rule.ontologyId, fields: Object.keys(patch) });
  return ruleRecordOf((await repo(OntoRules).findOne({ where: { id } }))!);
}

/** 暂停 / 恢复（创建者或本体编辑者）。恢复时清掉失败次数与暂停原因，下一次检查按时间表 */
export async function setRuleStatus(ctx: Context, id: string, status: "active" | "paused", o: { now?: number } = {}): Promise<RuleRecord> {
  const now = o.now ?? schedulerNow();
  const { rule, asset } = await ruleOrFail(ctx, id);
  await assertManage(ctx, rule, asset);
  if (status === "active" && rule.status === "expired") fail(409, "这条规则已到期，续期后才能恢复");
  if (status === "active" && rule.status === "paused" && rule.pausedReason?.code === "member_left" && ctx.userId !== rule.createdBy) fail(409, "创建者已经离开工作空间：接管后才能恢复");
  const next = nextCheckAt(rule.check, tzOf(asset), now);
  await repo(OntoRules).update({ id }, status === "active" ? { status, failures: 0, pausedReason: null, snoozedUntil: null, nextCheckAt: next, updatedAt: now } : { status, updatedAt: now });
  if (status === "active") await ensureJob(ctx.workspaceId, RULES_JOB, rule.ontologyId, next);
  await audit(ctx, status === "active" ? "ontology.rule.resume" : "ontology.rule.pause", id, { ontologyId: rule.ontologyId });
  return ruleRecordOf((await repo(OntoRules).findOne({ where: { id } }))!);
}

/**
 * 立刻检查一次（自动化页「立刻检查一次」；创建者或本体编辑者）：只把这条规则的下一次检查挪到现在，交给定时任务照常检查——
 * 同一套边沿、防抖、额度、通知与失败处理，不另走一条路。暂停 / 静默 / 到期的不检查（先恢复）。
 */
export async function checkRuleNow(ctx: Context, id: string, o: { now?: number; takeover?: boolean } = {}): Promise<RuleRecord> {
  const now = o.now ?? schedulerNow();
  const { rule, asset } = await ruleOrFail(ctx, id);
  await assertManage(ctx, rule, asset);
  if (rule.status !== "active") fail(409, "规则没有在运行：先恢复再检查");
  // 只有运行身份本人或工作空间所有者（先接管：之后以他的身份运行、通知原创建者）能立刻检查——不能用别人的身份立刻跑一次
  const other = !ctx.system && ctx.userId !== rule.createdBy;
  if (other && (ctx.role !== "owner" || ctx.apiKeyId)) fail(403, "只有运行身份本人或工作空间所有者可以立刻检查；改过它要做的事之后就由你的身份运行", undefined, { code: "not_runner" });
  if (other && !o.takeover) fail(409, "立刻检查会改为以你的身份运行，原创建者会收到通知：确认后再检查", undefined, { code: "run_as_required" });
  await tx(async () => {
    if (other) await switchRuleRunner(ctx, rule, asset.name, { via: "run" });
    await repo(OntoRules).update({ id, status: "active" }, { nextCheckAt: now, updatedAt: now });
  });
  await ensureJob(ctx.workspaceId, RULES_JOB, rule.ontologyId, now);
  await audit(ctx, "ontology.rule.check", id, { ontologyId: rule.ontologyId });
  return ruleRecordOf((await repo(OntoRules).findOne({ where: { id } }))!);
}

/**
 * 静默 days 天。self：只静默自己（收件人谁都可以，记在 snoozes[userId]）；否则静默整条（创建者或本体编辑者，status = snoozed）。
 * days = 0 取消静默。
 */
export async function snoozeRule(ctx: Context, id: string, days: number, o: { self: boolean; now?: number }): Promise<RuleRecord> {
  const now = o.now ?? schedulerNow();
  const { rule, asset } = await ruleOrFail(ctx, id);
  const until = days > 0 ? now + Math.min(90, Math.max(1, Math.floor(days))) * DAY_MS : null;
  if (o.self) {
    if (!atLeast(await levelOf(ctx.workspaceId, ctx.userId, asset), "view")) fail(404, "没有这条自动规则");
    const snoozes = { ...rule.snoozes };
    if (until) snoozes[ctx.userId] = until;
    else delete snoozes[ctx.userId];
    await repo(OntoRules).update({ id }, { snoozes: JSON.stringify(snoozes), updatedAt: now });
  } else {
    await assertManage(ctx, rule, asset);
    if (rule.status === "expired") fail(409, "这条规则已到期，续期后才能恢复");
    await repo(OntoRules).update({ id }, until ? { status: "snoozed", snoozedUntil: until, updatedAt: now } : { status: rule.status === "snoozed" ? "active" : rule.status, snoozedUntil: null, updatedAt: now });
    if (until) await ensureJob(ctx.workspaceId, RULES_JOB, rule.ontologyId, until);
  }
  await audit(ctx, "ontology.rule.snooze", id, { ontologyId: rule.ontologyId, days, self: o.self });
  return ruleRecordOf((await repo(OntoRules).findOne({ where: { id } }))!);
}

/** 也提醒我（关注）/ 不再提醒我（静音）：自己对一条规则的订阅；能看到本体的人都可以 */
export async function setRuleFollow(ctx: Context, id: string, o: { follow?: boolean; mute?: boolean }): Promise<RuleRecord> {
  const { rule, asset } = await ruleOrFail(ctx, id);
  if (!atLeast(await levelOf(ctx.workspaceId, ctx.userId, asset), "view")) fail(404, "没有这条自动规则");
  const followers = new Set(rule.followers);
  const muted = new Set(rule.muted);
  if (o.follow !== undefined) o.follow ? followers.add(ctx.userId) : followers.delete(ctx.userId);
  if (o.mute !== undefined) {
    if (o.mute) {
      muted.add(ctx.userId);
      followers.delete(ctx.userId);
    } else muted.delete(ctx.userId);
  }
  if (o.follow) muted.delete(ctx.userId);
  await repo(OntoRules).update({ id }, { followers: JSON.stringify([...followers]), muted: JSON.stringify([...muted]), updatedAt: schedulerNow() });
  await audit(ctx, "ontology.rule.update", id, { ontologyId: rule.ontologyId, follow: o.follow, mute: o.mute });
  return ruleRecordOf((await repo(OntoRules).findOne({ where: { id } }))!);
}

/** 删规则（创建者或本体编辑者）：状态、运行记录一起删；本体下没有规则了就删掉检查任务 */
export async function deleteRule(ctx: Context, id: string): Promise<void> {
  const { rule, asset } = await ruleOrFail(ctx, id);
  await assertManage(ctx, rule, asset);
  // 删的是自动建的模板规则：记进本体设置，之后不再自动建回
  const tplKey = templateKeyOf(rule.when);
  if (tplKey) await markTemplateOff(ctx.workspaceId, rule.ontologyId, tplKey).catch((e) => log.warn("[rules] 没记下删掉的模板规则", { id, err: e instanceof Error ? e.message : String(e) }));
  await tx(async () => {
    await repo(OntoRuleStates).delete({ workspaceId: ctx.workspaceId, ruleId: id });
    await repo(OntoRuleRuns).delete({ workspaceId: ctx.workspaceId, ruleId: id });
    await repo(OntoRules).delete({ id });
    if (!(await repo(OntoRules).existsBy({ workspaceId: ctx.workspaceId, ontologyId: rule.ontologyId }))) await removeJob(ctx.workspaceId, RULES_JOB, rule.ontologyId);
  });
  await audit(ctx, "ontology.rule.delete", id, { ontologyId: rule.ontologyId, title: rule.title });
}

/** 复制给自己：同样的条件与响应，创建者换成自己（权限按自己算） */
export async function copyRule(ctx: Context, id: string, o: { now?: number } = {}): Promise<RuleRecord> {
  const { rule, asset } = await ruleOrFail(ctx, id);
  if (!atLeast(await levelOf(ctx.workspaceId, ctx.userId, asset), "view")) fail(404, "没有这条自动规则");
  return createRule(ctx, rule.ontologyId, { title: rule.title, when: rule.when, check: rule.check, then: rule.then.map((t) => ("notify" in t ? { notify: t.notify.map((x) => (x === rule.createdBy ? "creator" : x)) } : t)), limits: rule.limits }, { mode: "api", now: o.now });
}

/** 接管：本体编辑者把规则换成自己的身份运行（创建者离开、失去权限后），恢复运行 */
export async function takeoverRule(ctx: Context, id: string, o: { now?: number } = {}): Promise<RuleRecord> {
  const now = o.now ?? schedulerNow();
  const { rule, asset } = await ruleOrFail(ctx, id);
  if (!atLeast(await levelOf(ctx.workspaceId, ctx.userId, asset), "edit")) fail(403, "只有能编辑这个本体的人可以接管自动规则");
  const next = nextCheckAt(rule.check, tzOf(asset), now);
  await tx(async () => {
    await repo(OntoRules).update({ id }, { createdBy: ctx.userId, status: rule.status === "expired" ? "expired" : "active", failures: 0, pausedReason: null, nextCheckAt: next, updatedAt: now });
    // 换了运行身份：通知原创建者（还在工作空间时）
    if (rule.createdBy !== ctx.userId) {
      if (await repo(Memberships).existsBy({ workspaceId: ctx.workspaceId, userId: rule.createdBy }))
        await notify({ workspaceId: ctx.workspaceId, userId: rule.createdBy, actorId: ctx.userId, kind: "run_as_changed", assetId: rule.ontologyId, data: { name: asset.name, assetKind: "ontology", ruleId: rule.id, title: rule.title, via: "takeover" } });
    }
  });
  await ensureJob(ctx.workspaceId, RULES_JOB, rule.ontologyId, next);
  await audit(ctx, "ontology.rule.takeover", id, { ontologyId: rule.ontologyId, from: rule.createdBy });
  return ruleRecordOf((await repo(OntoRules).findOne({ where: { id } }))!);
}

/** 续期（带自动执行的规则 90 天到期）：再给 90 天，到期了的恢复运行 */
export async function renewRule(ctx: Context, id: string, o: { now?: number } = {}): Promise<RuleRecord> {
  const now = o.now ?? schedulerNow();
  const { rule, asset } = await ruleOrFail(ctx, id);
  await assertManage(ctx, rule, asset);
  const next = nextCheckAt(rule.check, tzOf(asset), now);
  await repo(OntoRules).update(
    { id },
    { expiresAt: hasAuto(rule.then) ? now + RULE_AUTO_EXPIRES_DAYS * DAY_MS : null, ...(rule.status === "expired" ? { status: "active", pausedReason: null, failures: 0, nextCheckAt: next } : {}), updatedAt: now },
  );
  if (rule.status === "expired") await ensureJob(ctx.workspaceId, RULES_JOB, rule.ontologyId, next);
  await audit(ctx, "ontology.rule.renew", id, { ontologyId: rule.ontologyId });
  return ruleRecordOf((await repo(OntoRules).findOne({ where: { id } }))!);
}

/**
 * 开始自动执行（结束试运行，设计 2026-11-01）：只有登录的人在 Kumi 里点（路由 requireInteractive；API Key、外部 AI 客户端不行），
 * 要能管理这条规则并且能编辑这个本体。不是运行身份本人点的，之后以点的人的身份运行（谁打开开关谁负责）。没有在试运行的 409。
 */
export async function startRuleAuto(ctx: Context, id: string, o: { now?: number; expectedUpdatedAt?: number } = {}): Promise<RuleRecord> {
  const now = o.now ?? schedulerNow();
  if (ctx.apiKeyId || ctx.system) fail(403, "开始自动执行需要登录后在 Kumi 里操作");
  if (ctx.role === "viewer") fail(403, "开始自动执行需要这个本体的编辑权限");
  const { rule, asset } = await ruleOrFail(ctx, id);
  await assertManage(ctx, rule, asset);
  if (!atLeast(await levelOf(ctx.workspaceId, ctx.userId, asset), "edit")) fail(403, "开始自动执行需要这个本体的编辑权限");
  if (!ruleInTrial(rule.then)) fail(409, "这条规则没有在试运行", undefined, { code: "not_in_trial" });
  // 看到的和开启的要是同一版：抽屉打开后别人改过（例如换了参数、重新试运行），要先刷新再决定
  if (o.expectedUpdatedAt !== undefined && o.expectedUpdatedAt !== rule.updatedAt) fail(409, "这条规则刚被改过，刷新后再决定要不要开始自动执行", undefined, { code: "rule_changed" });
  const then = withoutRuleTrial(rule.then);
  const switching = ctx.userId !== rule.createdBy;
  // 换成点的人运行：按他的权限校验一遍（看不到的分群、指标在这里拒绝），并重新记基线——不把换人后才看得到的对象当成新进入、直接自动执行
  if (switching) await validateDraft(ctx, rule.ontologyId, { title: rule.title, when: rule.when, check: rule.check, then, limits: rule.limits });
  await tx(async () => {
    // 开始自动执行时顺带续期：试运行用掉的天数不算进 90 天
    await repo(OntoRules).update({ id }, { then: JSON.stringify(then), expiresAt: now + RULE_AUTO_EXPIRES_DAYS * DAY_MS, updatedAt: now, ...(switching ? { lastCheckAt: null } : {}) });
    if (switching) {
      await repo(OntoRuleStates).delete({ workspaceId: ctx.workspaceId, ruleId: id });
      await switchRuleRunner(ctx, rule, asset.name, { via: "edit", fields: ["then"] });
    }
  });
  await audit(ctx, "ontology.rule.start_auto", id, { ontologyId: rule.ontologyId, runner: ctx.userId });
  return ruleRecordOf((await repo(OntoRules).findOne({ where: { id } }))!);
}

export async function getRule(ctx: Context, id: string): Promise<RuleRecord> {
  const { rule, asset } = await ruleOrFail(ctx, id);
  if (!ctx.system && !atLeast(await levelOf(ctx.workspaceId, ctx.userId, asset), "view")) fail(404, "没有这条自动规则");
  return rule;
}

/** 一个本体下的全部规则（N7 的抽屉按「我建的 / 提醒我的 / 其他人的」分组；这里不判权限，调用方先判） */
export async function rulesOf(workspaceId: string, ontologyId: string): Promise<RuleRecord[]> {
  return (await repo(OntoRules).find({ where: { workspaceId, ontologyId }, order: { createdAt: "ASC" } })).map(ruleRecordOf);
}

/** 用到某个分群的规则数（改 / 删分群的确认卡） */
export async function rulesUsingSegment(workspaceId: string, ontologyId: string, segment: string): Promise<number> {
  const same = (n: string | undefined) => !!n && (n === segment || n.endsWith(`.${segment}`) || segment.endsWith(`.${n}`));
  return (await rulesOf(workspaceId, ontologyId)).filter((r) => ("segment" in r.when && same(r.when.segment)) || ("metric" in r.when && same(r.when.metric.segment))).length;
}

// ---------------------------------------------------------------- 暂停与通知

async function pauseRule(rule: RuleRecord, reason: RulePausedReason, ontologyName: string, now: number, notifyTo?: string[]): Promise<void> {
  const status = reason.code === "expired" ? "expired" : "paused";
  const r = await repo(OntoRules).update({ id: rule.id, status: In(["active", "snoozed", ...(reason.code === "member_left" ? ["paused"] : [])]) }, { status, pausedReason: JSON.stringify(reason), updatedAt: now });
  if (!r.affected) return;
  const data: RulePausedNoticeData = { name: ontologyName, assetKind: "ontology", ruleId: rule.id, title: rule.title, reason: reason.code, note: { message: reason.message, ...(reason.params ? { params: reason.params } : {}) }, ...(reason.next ? { next: reason.next } : {}) };
  for (const userId of new Set(notifyTo ?? [rule.createdBy])) await notify({ workspaceId: rule.workspaceId, userId, actorId: "system", kind: "ontology_rule_paused", assetId: rule.ontologyId, data });
  await audit(systemCtx(rule.workspaceId), "ontology.rule.pause", rule.id, { ontologyId: rule.ontologyId, reason: reason.code, auto: true });
}

/**
 * 成员离开工作空间（server/assets/ownership.ts 的 removeMember 调用）：暂停他建的规则，通知本体所有者（场景所有者 / 公共本体的管理者）可以接管；
 * 也从各规则的关注、静音、静默名单里去掉他。
 */
export async function onMemberRemoved(ctx: Context, userId: string): Promise<number> {
  const now = schedulerNow();
  const rows = (await repo(OntoRules).find({ where: { workspaceId: ctx.workspaceId, createdBy: userId } })).map(ruleRecordOf);
  let n = 0;
  for (const rule of rows) {
    if (rule.status === "expired") continue;
    const asset = await ontologyAsset(ctx.workspaceId, rule.ontologyId);
    const to = asset && asset.ownerId !== userId ? [asset.ownerId] : (await repo(Memberships).find({ where: { workspaceId: ctx.workspaceId, role: "owner" } })).map((m) => m.userId).filter((u) => u !== userId);
    await pauseRule(rule, { code: "member_left", message: msg("创建者已经离开工作空间，规则暂停了；能编辑这个本体的人可以接管") }, asset?.name ?? "", now, to);
    n++;
  }
  for (const r of (await repo(OntoRules).find({ where: { workspaceId: ctx.workspaceId } })).map(ruleRecordOf)) {
    if (!r.followers.includes(userId) && !r.muted.includes(userId) && !(userId in r.snoozes)) continue;
    const snoozes = { ...r.snoozes };
    delete snoozes[userId];
    await repo(OntoRules).update({ id: r.id }, { followers: JSON.stringify(r.followers.filter((x) => x !== userId)), muted: JSON.stringify(r.muted.filter((x) => x !== userId)), snoozes: JSON.stringify(snoozes) });
  }
  return n;
}

// 成员移除流程（server/api.ts → owners.onMemberRemoved）跑登记的钩子：这里登记规则那一半
registerMemberRemoved(async (ctx, userId) => {
  await onMemberRemoved({ ...ctx, system: true }, userId);
});

// ---------------------------------------------------------------- 可替换的部分（N2 负责人、N6 响应、E1 缺口）

/** 对象 → 负责人（成员 id）。默认读 onto_owners（手动指定的）；N2 的 ownerOf 接上后用 setRuleOwnerResolver 换掉 */
export type RuleOwnerResolver = (ctx: Context, rt: OntologyRuntime, type: string | null, oids: string[]) => Promise<Map<string, string | null>>;
const tableOwners: RuleOwnerResolver = async (ctx, _rt, _type, oids) => {
  const out = new Map<string, string | null>();
  for (let i = 0; i < oids.length; i += 500) {
    const rows = await repo(OntoOwners).find({ where: { workspaceId: ctx.workspaceId, objectId: In(oids.slice(i, i + 500)) }, select: { objectId: true, userId: true } });
    for (const r of rows) out.set(r.objectId, r.userId);
  }
  return out;
};
/**
 * 默认：N2 的 ownerOf（手动指定 → 属性 → 跟着关系那一端 → 规则；类型没配负责人时为 null）。团队维护的类型读库拿到属性；
 * 来源类型只给 _oid（手动指定与跟着关系的继承照常，按属性 / 规则的取不到——这时回退到创建者）。出错时退回只读手动指定。
 */
const ownersOfObjects: RuleOwnerResolver = async (ctx, rt, type, oids) => {
  if (!type || !rt.types.has(type)) return tableOwners(ctx, rt, type, oids);
  const t = rt.types.get(type)!;
  let rows: Record<string, unknown>[] = oids.map((oid) => ({ _oid: oid }));
  if (t.origin !== "source") {
    const byId = new Map<string, Record<string, unknown>>();
    for (let i = 0; i < oids.length; i += 500) {
      const found = await repo(OntoObjects).find({ where: { workspaceId: ctx.workspaceId, id: In(oids.slice(i, i + 500)), deletedAt: IsNull() } });
      for (const r of found) byId.set(r.id, { ...(recordOf(t, [], r as never) as Record<string, unknown>), _oid: r.id });
    }
    rows = oids.map((oid) => byId.get(oid) ?? { _oid: oid });
  }
  try {
    return await ownerOf(ctx, rt, type, rows);
  } catch (e) {
    log.warn("自动规则取负责人失败，改读手动指定", { err: e });
    return tableOwners(ctx, rt, type, oids);
  }
};
let ownerResolver: RuleOwnerResolver = ownersOfObjects;
/** 测试 / 以后换取法用（不传恢复默认） */
export function setRuleOwnerResolver(fn: RuleOwnerResolver | undefined): void {
  ownerResolver = fn ?? ownersOfObjects;
}

/** N6：通知之外的响应（请 Agent 分析、准备 / 自动执行动作）。返回值写进运行记录 */
export type RuleResponse = { sessionId?: string | null; reviewIds?: string[]; actions?: unknown[]; cost?: number | null; notes?: BuildNote[]; /** 给创建者的通知里「这次做了什么」 */ notice?: RuleNoticeResponse };
export type RuleResponder = (ctx: Context, rule: RuleRecord, fired: RuleFired[], run: { id: string; at: number }) => Promise<RuleResponse | void>;
let responder: RuleResponder | null = null;
export function setRuleResponder(fn: RuleResponder | null): void {
  responder = fn;
}

/** E1：「出现新的待处理改进建议」的来源；E1 之前没有缺口 */
export type GapSource = (ctx: Context, ontologyId: string, since: number) => Promise<{ id: string; term: string }[]>;
let gapSource: GapSource = async () => [];
export function setGapSource(fn: GapSource | undefined): void {
  gapSource = fn ?? (async () => []);
}

// ---------------------------------------------------------------- 检查

export type Hits = { oids: Set<string>; titles: Map<string, string>; values: Record<string, Record<string, number | null>>; truncated: boolean; typeTitle?: string; type: string | null; v?: number };
type Failure = { kind: "rate_limited" | "definition" | "failure"; note: BuildNote; next?: Record<string, unknown> };

const GENERIC_FAILURE = msg("检查出错：{error}");
const UNKNOWN_FAILURE = msg("检查出错了，下次会照常再查");
const TIMEOUT_FAILURE = msg("检查超时了，下次会照常再查");
const CHECKS_USED = msg("今天的检查次数用完了，1 小时后再查");
const PAUSED_SKIP = msg("规则已暂停，这次没有检查");
const RATE_LIMITED = msg("平台限流了，这次跳过，下次照常检查");
const REDIRECTED = msg("{n} 个收件人看不到这个本体，改发给了创建者");
const NEW_VERSION = msg("从 v{v} 起用新口径");
const BASELINE = msg("第一次检查：现在已经符合的 {n} 个只记下来，不补发通知");
const REDELIVERED = msg("服务重启打断了这次检查的提醒，重启后已补发");
const REDELIVERED_NO_RESPONSE = msg("服务重启打断了这次检查的提醒，重启后已补发；交给 Kumi 的分析与动作没有做完，需要的话手动再问一次");
const DEFINITION_CODES = new Set(["unknown_segment", "unknown_metric", "segment_unavailable", "metric_unavailable", "unknown_type", "bad_segment", "bad_filter", "bad_group_by", "unpublished"]);

function classify(e: unknown): Failure {
  if (e instanceof ApiError) {
    const note: BuildNote = { message: e.source, ...(e.params ? { params: e.params } : {}) };
    const details = (e.details ?? {}) as { next?: Record<string, unknown>; sources?: { error?: { code?: string; next?: Record<string, unknown> } }[] };
    const sources = details.sources ?? [];
    if (e.status === 429 || (sources.length && sources.every((s) => s.error?.code === "rate_limited"))) return { kind: "rate_limited", note: { message: RATE_LIMITED } };
    if (e.code && DEFINITION_CODES.has(e.code)) return { kind: "definition", note };
    const next = details.next ?? sources.find((s) => s.error?.next)?.error?.next;
    return { kind: "failure", note, ...(next ? { next } : {}) };
  }
  return { kind: "failure", note: failureNote(e) };
}

/** 「检查出错：原因」：原因是人话（shared/tool-error.ts；英文 / 堆栈这类原文不给人看，稳定性反馈 M7），原文记在 detail 里（排查用，界面不显示） */
function failureNote(e: unknown): BuildNote {
  const raw = String(e instanceof Error ? e.message : e).slice(0, 500);
  const f = toolFailure(raw);
  // Kumi 自己写的中文说明照写；超时、HTTP 失败、英文 / 堆栈这类原文换成固定的一句（按界面语言出）
  if (f.kind === "message") return { message: GENERIC_FAILURE, params: { error: f.text.slice(0, 200), detail: raw } };
  if (f.kind === "timeout") return { message: TIMEOUT_FAILURE, params: { detail: raw } };
  return { message: UNKNOWN_FAILURE, params: { detail: raw } };
}

/** 一个查询的键（同一键、同一创建者的规则只算一次） */
function queryKey(r: RuleRecord): string {
  const h = (x: unknown) => createHash("sha256").update(JSON.stringify(x)).digest("hex").slice(0, 16);
  const w = r.when;
  const k = "segment" in w ? `segment:${w.segment}` : "metric" in w ? `metric:${h(w.metric)}` : "where" in w ? `where:${h([w.where, w.type])}` : "gap";
  return `${k}|${r.createdBy}`;
}

const cmp = (a: number, op: string, b: number) => (op === ">" ? a > b : op === ">=" ? a >= b : op === "<" ? a < b : a <= b);

async function nativeTitles(ctx: Context, rt: OntologyRuntime, type: string, oids: string[]): Promise<Map<string, string>> {
  const t = rt.types.get(type);
  const out = new Map<string, string>();
  if (!t || t.origin === "source" || !oids.length) return out;
  for (let i = 0; i < oids.length; i += 500) {
    const rows = await repo(OntoObjects).find({ where: { workspaceId: ctx.workspaceId, id: In(oids.slice(i, i + 500)), deletedAt: IsNull() } });
    for (const r of rows) {
      const rec = recordOf(t, [], r as never) as Record<string, unknown>;
      const v = rec[t.titleProperty];
      out.set(r.id, v === null || v === undefined || v === "" ? String(rec._key ?? r.id) : String(v));
    }
  }
  return out;
}

/** 算一个查询现在命中谁（用创建者的凭据；now 决定「今天」）。试跑（N7）也用它：daily 给按天的指标（一次取够、按天切） */
export async function computeHits(ctx: Context, rt: OntologyRuntime, rule: Pick<RuleRecord, "when" | "ontologyId" | "createdBy" | "lastCheckAt">, tz: string, now: number, signal?: AbortSignal, o: { daily?: DailySource } = {}): Promise<Hits> {
  const w = rule.when;
  const at = dateInZone(now, tz);
  if ("segment" in w || "where" in w) {
    let name: string;
    let r: RuntimeRef;
    if ("segment" in w) {
      const seg = findSegment(rt, w.segment);
      name = seg.name;
      r = { rt, seg };
    } else {
      const seg = adHocSegment(rt, rule.ontologyId, w.where, w.type);
      const segments = new Map(rt.segments ?? []);
      segments.set(seg.name, seg);
      name = seg.name;
      r = { rt: { ...rt, segments }, seg };
    }
    const m = await segmentMembers(ctx, r.rt, name, { userId: rule.createdBy, at, signal, ...(o.daily ? { daily: o.daily } : {}) });
    const titles = new Map(m.sample.map((s) => [s.oid, s.title]));
    for (const [oid, title] of Object.entries((m as { titles?: Record<string, string> }).titles ?? {})) titles.set(oid, title);
    return { oids: new Set(m.oids), titles, values: m.values, truncated: m.truncated, typeTitle: rt.types.get(r.seg.on)?.title, type: r.seg.on, v: r.seg.v };
  }
  if ("metric" in w) {
    const mm = w.metric;
    const metric = findMetric(rt, mm.name);
    const range = resolvePeriod(mm.period, metric.def.timezone || tz, now);
    const filters = { ...(mm.filters ?? {}), ...(mm.segment ? { segment: mm.segment } : {}) };
    const res = await computeMetric(ctx, rt, { metric: mm.name, period: range, filters, ...(mm.of ? { groupBy: [mm.of] } : {}), signal });
    if (res.sourceErrors?.length) {
      const allLimited = res.sourceErrors.every((s) => s.code === "rate_limited");
      throw new ApiError(allLimited ? 429 : 502, res.sourceErrors[0].message, { params: res.sourceErrors[0].params, code: "live_failed", details: { sources: res.sourceErrors.map((s) => ({ error: s })), ...(res.sourceErrors[0].next ? { next: res.sourceErrors[0].next } : {}) } });
    }
    const key = `metric:${metric.name}@${typeof mm.period === "string" ? mm.period : `${range.from}~${range.to}`}`;
    const hits: Hits = { oids: new Set(), titles: new Map(), values: {}, truncated: res.truncated, type: mm.of ?? null, v: res.metric.version };
    if (mm.of) {
      hits.typeTitle = rt.types.get(mm.of)?.title;
      for (const row of res.rows) {
        const g: GroupValue | undefined = row.group[mm.of];
        const oid = g && typeof g === "object" ? g.id : typeof g === "string" ? g : null;
        if (!oid || row.value === null || !cmp(row.value, mm.op, mm.value)) continue;
        hits.oids.add(oid);
        hits.titles.set(oid, g && typeof g === "object" ? g.title : oid);
        hits.values[oid] = { [key]: row.value };
      }
    } else if (res.total.value !== null && cmp(res.total.value, mm.op, mm.value)) {
      const oid = `metric:${metric.name}`;
      hits.oids.add(oid);
      hits.titles.set(oid, metric.def.title);
      hits.values[oid] = { [key]: res.total.value };
    }
    return hits;
  }
  const gaps = await gapSource(ctx, rule.ontologyId, rule.lastCheckAt ?? now - DAY_MS);
  return { oids: new Set(gaps.map((g) => g.id)), titles: new Map(gaps.map((g) => [g.id, g.term])), values: {}, truncated: false, type: null };
}
type RuntimeRef = { rt: OntologyRuntime; seg: RuntimeSegment };

export type CheckResult = { checked: number; fired: number; nextAt: number | null };

/**
 * 检查一个本体下到点的规则（定时任务 ontology_rules 的处理函数；每个本体一个任务）。返回下一次该醒的时间（没有规则了是 null：删掉任务）。
 */
export async function checkDueRules(ctx: Context, ontologyId: string, now = schedulerNow(), o: { signal?: AbortSignal } = {}): Promise<CheckResult> {
  const ws = ctx.workspaceId;
  const asset = await ontologyAsset(ws, ontologyId);
  if (!asset) return { checked: 0, fired: 0, nextAt: null };
  const tz = tzOf(asset);
  let rules = (await repo(OntoRules).find({ where: { workspaceId: ws, ontologyId } })).map(ruleRecordOf);
  if (!rules.length) return { checked: 0, fired: 0, nextAt: null };

  // 1. 静默到期 → active；到期 → expired 并通知
  for (const r of rules) {
    if (r.status === "snoozed" && (r.snoozedUntil ?? 0) <= now) {
      const next = Math.max(r.nextCheckAt, now);
      await repo(OntoRules).update({ id: r.id, status: "snoozed" }, { status: "active", snoozedUntil: null, nextCheckAt: next });
      Object.assign(r, { status: "active", snoozedUntil: null, nextCheckAt: next });
    }
    if ((r.status === "active" || r.status === "snoozed" || r.status === "paused") && r.expiresAt !== null && r.expiresAt <= now) {
      await pauseRule(r, { code: "expired", message: msg("带自动执行的规则 90 天到期，已停止；续期后接着运行") }, asset.name, now);
      r.status = "expired";
    }
  }
  // 暂停的规则到点不检查，运行记录写一条「已暂停」，下一次排到下一个检查时间（计划 M.2 第 7 段：停了以后到点不检查，运行记录写「已暂停」）
  for (const r of rules) {
    if (r.status !== "paused" || r.nextCheckAt > now) continue;
    const next = nextCheckAt(r.check, tz, now);
    // 先挪下一次（条件更新）：并发的两次检查只有一次写记录
    const moved = await repo(OntoRules).update({ id: r.id, status: "paused", nextCheckAt: r.nextCheckAt }, { nextCheckAt: next });
    r.nextCheckAt = next;
    if (!moved.affected) continue;
    await writeRun(r, now, "paused", 0, { objects: [], count: 0, debounced: 0, recipients: {}, notes: [{ message: PAUSED_SKIP }] }).catch((e) => log.warn("自动规则暂停记录写入失败", { ruleId: r.id, err: e }));
  }
  // 上一次检查写了运行记录、提醒还没发完就被重启打断的：先补发（门槛 G08）
  await redeliverPending(rules, asset, now);
  const due = rules.filter((r) => r.status === "active" && r.nextCheckAt <= now);

  // 2. 按查询 + 创建者归并，先全部算完（冻结命中集合）
  const groups = new Map<string, RuleRecord[]>();
  for (const r of due) groups.set(queryKey(r), [...(groups.get(queryKey(r)) ?? []), r]);
  const runtimes = new Map<string, { ctx: Context; rt: OntologyRuntime } | null>();
  const computed = new Map<string, { hits: Hits } | { failure: Failure } | { quota: true }>();
  for (const [key, list] of groups) {
    // 停机中止：这一组不算检查（不记失败、不挪下一次检查时间），接手的实例到点照常检查（门槛 G08）
    if (o.signal?.aborted) break;
    const creator = list[0].createdBy;
    if (!runtimes.has(creator)) {
      const cctx = await authorize(creator, ws).catch(() => null);
      runtimes.set(creator, cctx ? { ctx: cctx, rt: await loadRuntime({ ...cctx, trusted: false }, { ids: [ontologyId] }) } : null);
    }
    const env = runtimes.get(creator);
    if (!env) {
      computed.set(key, { failure: { kind: "definition", note: { message: msg("创建者已经离开工作空间，规则暂停了；能编辑这个本体的人可以接管") } } });
      continue;
    }
    if (!(await consumeDailyQuota(ws, "rule_checks", await ruleQuota(ws, "checksPerDay"), now))) {
      computed.set(key, { quota: true });
      continue;
    }
    try {
      computed.set(key, { hits: await computeHits(env.ctx, env.rt, list[0], tz, now, o.signal) });
    } catch (e) {
      if (o.signal?.aborted) {
        // 停机中止（例如平台请求挂着）：不是这条规则的失败，额度还回去，交给接手的实例补跑
        await releaseDailyQuota(ws, "rule_checks", now).catch(() => undefined);
        break;
      }
      computed.set(key, { failure: classify(e) });
    }
  }

  // 3. 逐条处理
  let fired = 0;
  for (const [key, list] of groups) {
    const c = computed.get(key);
    if (!c) continue;
    for (const rule of list) {
      try {
        if ("quota" in c) {
          await writeRun(rule, now, "skipped", 0, { objects: [], count: 0, debounced: 0, recipients: {}, notes: [{ message: CHECKS_USED }] });
          await repo(OntoRules).update({ id: rule.id }, { nextCheckAt: now + 3_600_000 });
          rule.nextCheckAt = now + 3_600_000;
        } else if ("failure" in c) {
          await onFailure(rule, c.failure, asset.name, now, tz);
        } else {
          fired += await processHits(rule, c.hits, asset, runtimes.get(rule.createdBy)!, now, tz);
        }
      } catch (e) {
        log.warn("自动规则处理失败", { ruleId: rule.id, err: e });
      }
    }
  }

  // 4. 下一次醒来：最早的 nextCheckAt / 静默到期 / 到期
  rules = (await repo(OntoRules).find({ where: { workspaceId: ws, ontologyId } })).map(ruleRecordOf);
  if (!rules.length) return { checked: due.length, fired, nextAt: null };
  const times = rules.flatMap((r) => [r.status === "active" || r.status === "paused" ? r.nextCheckAt : null, r.status === "snoozed" ? r.snoozedUntil : null, r.status !== "expired" ? r.expiresAt : null]).filter((t): t is number => t !== null);
  const earliest = times.length ? Math.min(...times) : now + DAY_MS;
  return { checked: due.length, fired, nextAt: Math.max(now + 60_000, Math.min(earliest, now + DAY_MS)) };
}

async function onFailure(rule: RuleRecord, f: Failure, ontologyName: string, now: number, tz: string): Promise<void> {
  const next = nextCheckAt(rule.check, tz, now);
  if (f.kind === "rate_limited") {
    await writeRun(rule, now, "skipped", 0, { objects: [], count: 0, debounced: 0, recipients: {}, notes: [f.note] });
    await repo(OntoRules).update({ id: rule.id }, { lastCheckAt: rule.lastCheckAt, nextCheckAt: next });
    return;
  }
  if (f.kind === "definition") {
    await writeRun(rule, now, "paused", 0, { objects: [], count: 0, debounced: 0, recipients: {}, notes: [f.note] }, f.note);
    const code = f.note.message.includes("离开工作空间") ? "member_left" : "unavailable";
    await pauseRule(rule, { code, ...f.note }, ontologyName, now);
    return;
  }
  const failures = rule.failures + 1;
  const pause = failures >= RULE_FAILURES_TO_PAUSE;
  await writeRun(rule, now, pause ? "paused" : "failed", 0, { objects: [], count: 0, debounced: 0, recipients: {}, notes: [f.note] }, f.note);
  await repo(OntoRules).update({ id: rule.id }, { failures, nextCheckAt: next });
  if (pause) await pauseRule({ ...rule, failures }, { code: "failed", ...f.note, ...(f.next ? { next: f.next } : {}) }, ontologyName, now);
}

async function writeRun(rule: RuleRecord, at: number, status: RuleRunStatus, hits: number, detail: RuleRunDetail, error?: BuildNote): Promise<string> {
  const id = newId("rrun");
  await repo(OntoRuleRuns).insert({ id, workspaceId: rule.workspaceId, ruleId: rule.id, at, status, hits, fired: JSON.stringify(detail), actions: "[]", sessionId: null, reviewIds: null, error: error ? JSON.stringify(error) : null, cost: null });
  // 每条规则只留最近 30 次
  const old = await repo(OntoRuleRuns).find({ where: { workspaceId: rule.workspaceId, ruleId: rule.id }, order: { at: "DESC", id: "DESC" }, skip: RULE_RUNS_KEEP, take: 200, select: { id: true } });
  if (old.length) await repo(OntoRuleRuns).delete({ id: In(old.map((r) => r.id)) });
  return id;
}

/** 一个对象在规则里的状态（onto_rule_states 的两列；试跑回放用内存里的同一份） */
export type EdgeState = { inSince: number | null; lastFiredAt: number | null };

/**
 * 边沿 + 防抖（真实检查与试跑回放共用，两边的触发次数因此一致）：进入（不在 → 在）、离开（在 → 不在，结果被截断时不判断离开）；
 * leave 规则看离开；同一对象 24 小时内只触发一次；baseline（第一次检查）只记、不触发。
 * state（指标、临时条件默认，本体实测 2026-10-27 卡点 6）：每次检查都提醒当时符合的（已经在里面的也提醒），冷却留出检查时间的小抖动
 * （RULE_STATE_SLACK_MS：每天同一时间检查，前一天晚几秒提醒的照样提醒）；调用方决定 state 规则的第一次检查要不要只记。
 */
export function ruleEdges(o: { states: Map<string, Pick<EdgeState, "inSince" | "lastFiredAt"> | { inSince: unknown; lastFiredAt: unknown }>; hits: Set<string>; truncated: boolean; leave: boolean; baseline: boolean; now: number; state?: boolean }): { entered: string[]; left: string[]; fire: string[]; debounced: number } {
  const entered: string[] = [];
  const left: string[] = [];
  for (const oid of o.hits) if (!o.states.get(oid)?.inSince) entered.push(oid);
  if (!o.truncated) for (const [oid, s] of o.states) if (s.inSince && !o.hits.has(oid)) left.push(oid);
  const fire: string[] = [];
  let debounced = 0;
  const byState = !!o.state && !o.leave;
  const cooldown = byState ? RULE_DEBOUNCE_MS - RULE_STATE_SLACK_MS : RULE_DEBOUNCE_MS;
  if (!o.baseline)
    for (const oid of o.leave ? left : byState ? [...o.hits] : entered) {
      const last = o.states.get(oid)?.lastFiredAt;
      if (last && o.now - Number(last) < cooldown) debounced++;
      else fire.push(oid);
    }
  return { entered, left, fire, debounced };
}

/** 把一次边沿写回内存里的状态（试跑回放用；真实检查写 onto_rule_states）。按状态提醒时，一直在里面、这次提醒了的也记下提醒时间 */
export function stepStates(states: Map<string, EdgeState>, e: { entered: string[]; left: string[]; fire: string[] }, now: number): void {
  const fired = new Set(e.fire);
  for (const oid of e.entered) states.set(oid, { inSince: now, lastFiredAt: fired.has(oid) ? now : (states.get(oid)?.lastFiredAt ?? null) });
  for (const oid of e.left) states.set(oid, { inSince: null, lastFiredAt: fired.has(oid) ? now : (states.get(oid)?.lastFiredAt ?? null) });
  const moved = new Set([...e.entered, ...e.left]);
  for (const oid of e.fire) if (!moved.has(oid)) states.set(oid, { inSince: states.get(oid)?.inSince ?? now, lastFiredAt: now });
}

/** 对象 → 负责人（试跑写「负责人 Yuki」用同一套取法） */
export const ruleOwnersOf = (ctx: Context, rt: OntologyRuntime, type: string | null, oids: string[]) => ownerResolver(ctx, rt, type, oids);

/** 边沿 + 防抖 + 通知 + 响应；返回这次触发了几个对象 */
async function processHits(rule: RuleRecord, hits: Hits, asset: LoadedAsset, env: { ctx: Context; rt: OntologyRuntime }, now: number, tz: string): Promise<number> {
  const ws = rule.workspaceId;
  const states = new Map((await repo(OntoRuleStates).find({ where: { workspaceId: ws, ruleId: rule.id } })).map((s) => [s.objectId, s]));
  const leaveRule = "segment" in rule.when && rule.when.on === "leave";
  // 按状态提醒的规则第一次检查也提醒（现在已经符合的，下一次检查就提醒）；跨越、分群照旧只记
  const state = ruleByState(rule.when, rule.then);
  const baseline = rule.lastCheckAt === null && !state;
  const { entered, left, fire, debounced } = ruleEdges({ states, hits: hits.oids, truncated: hits.truncated, leave: leaveRule, baseline, now, state });
  // 状态落库
  const fireSet = new Set(fire);
  const inserts: OntoRuleStateRow[] = [];
  for (const oid of entered) {
    const s = states.get(oid);
    const lastFiredAt = fireSet.has(oid) ? now : (s?.lastFiredAt ?? null);
    if (s) await repo(OntoRuleStates).update({ id: s.id }, { inSince: now, lastFiredAt });
    else inserts.push({ id: newId("rs"), workspaceId: ws, ruleId: rule.id, objectId: oid.slice(0, 64), inSince: now, leftAt: null, lastFiredAt });
  }
  for (let i = 0; i < inserts.length; i += 200) await repo(OntoRuleStates).insert(inserts.slice(i, i + 200));
  for (const oid of left) await repo(OntoRuleStates).update({ id: states.get(oid)!.id }, { inSince: null, leftAt: now, ...(fireSet.has(oid) ? { lastFiredAt: now } : {}) });
  // 按状态提醒：一直在里面、这次又提醒了的，记下提醒时间（冷却按它算）
  const moved = new Set([...entered, ...left]);
  for (const oid of fire) if (!moved.has(oid) && states.get(oid)) await repo(OntoRuleStates).update({ id: states.get(oid)!.id }, { lastFiredAt: now });

  // 运行记录里的版本：口径变了写一句
  const notes: BuildNote[] = [];
  if (hits.v) {
    const prev = await repo(OntoRuleRuns).findOne({ where: { workspaceId: ws, ruleId: rule.id, status: "ok" }, order: { at: "DESC" } });
    const pv = prev ? (j<RuleRunDetail | null>(prev.fired, null)?.v ?? null) : null;
    if (pv !== null && pv !== hits.v) notes.push({ message: NEW_VERSION, params: { v: hits.v } });
  }
  if (baseline) notes.push({ message: BASELINE, params: { n: hits.oids.size } });
  // 标题：没取到的团队维护对象读库
  const missing = fire.filter((oid) => !hits.titles.has(oid));
  if (missing.length && hits.type) for (const [oid, t] of await nativeTitles(env.ctx, env.rt, hits.type, missing)) hits.titles.set(oid, t);
  const firedObjects: RuleFired[] = fire.map((oid) => ({ oid, title: hits.titles.get(oid) ?? "", ...(hits.values[oid] ? { values: hits.values[oid] } : {}) }));
  const detail: RuleRunDetail = { objects: firedObjects.slice(0, RULE_NOTIFY_LIST_MAX * 5), count: fire.length, debounced, recipients: {}, notes, ...(hits.v ? { v: hits.v } : {}), ...(baseline ? { baseline: true } : {}) };
  // 有要提醒的：先记「提醒还没发完」，发完再去掉——中途重启时接手的实例按它补发（redeliverPending）
  if (fire.length) detail.pendingDelivery = { type: hits.type, ...(hits.typeTitle ? { typeTitle: hits.typeTitle } : {}), event: leaveRule ? "leave" : "enter" };
  const runId = await writeRun(rule, now, "ok", hits.oids.size, detail);
  delete detail.pendingDelivery;
  await repo(OntoRules).update({ id: rule.id }, { lastCheckAt: now, nextCheckAt: nextCheckAt(rule.check, tz, now), failures: 0 });
  if (!fire.length) return 0;

  // 响应（N6：请 Agent 分析、准备 / 自动执行动作）先做：创建者的通知要带上会话链接和这次做了什么
  let resp: RuleResponse | void = undefined;
  if (responder && rule.then.some((t) => !("notify" in t)))
    try {
      resp = await responder(env.ctx, rule, firedObjects, { id: runId, at: now });
    } catch (e) {
      notes.push(failureNote(e));
    }
  if (resp?.notes) notes.push(...resp.notes);
  const creatorExtra: Pick<RuleNoticeData, "sessionId" | "response"> = { ...(resp?.sessionId ? { sessionId: resp.sessionId } : {}), ...(resp?.notice ? { response: resp.notice } : {}) };
  // 通知：按收件人拆开
  const { byUser, redirected } = await recipientsOf(rule, firedObjects, asset, env, now, hits.type);
  if (redirected) notes.push({ message: REDIRECTED, params: { n: redirected } });
  for (const [userId, items] of byUser) {
    detail.recipients[userId] = items.length;
    await notifyFired(rule, userId, items, asset, runId, hits, leaveRule ? "leave" : "enter", now, userId === rule.createdBy ? creatorExtra : {});
  }
  await repo(OntoRuleRuns).update(
    { id: runId },
    { fired: JSON.stringify(detail), ...(resp?.actions ? { actions: JSON.stringify(resp.actions) } : {}), ...(resp?.sessionId ? { sessionId: resp.sessionId } : {}), ...(resp?.reviewIds?.length ? { reviewIds: JSON.stringify(resp.reviewIds) } : {}), ...(typeof resp?.cost === "number" ? { cost: resp.cost } : {}) },
  );
  await audit({ workspaceId: ws, userId: rule.createdBy, role: "member" }, "ontology.rule.fire", rule.id, { ontologyId: rule.ontologyId, runId, count: fire.length, recipients: Object.keys(detail.recipients).length });
  return fire.length;
}

/**
 * 补发被重启打断的提醒（门槛 G08）：运行记录是 ok、还带着 pendingDelivery 的——上一次检查已经写了记录、挪了下一次检查时间，
 * 但提醒没发完。这个本体的检查同一时间只有一个实例在跑（定时任务认领），所以开始检查时还挂着的就是被打断的。
 * 按记录里的对象重新算收件人、发提醒（同一规则同一收件人 1 小时内未读的会合并，不会重复）；交给 Kumi 的分析与动作不重做，运行记录里写明。
 */
async function redeliverPending(rules: RuleRecord[], asset: LoadedAsset, now: number): Promise<void> {
  if (!rules.length) return;
  const ws = rules[0].workspaceId;
  const runs = await repo(OntoRuleRuns).find({ where: { workspaceId: ws, ruleId: In(rules.map((r) => r.id)), status: "ok", fired: Like('%"pendingDelivery"%') }, take: 50 });
  for (const run of runs) {
    const detail = j<RuleRunDetail | null>(run.fired, null);
    const rule = rules.find((r) => r.id === run.ruleId);
    const pd = detail?.pendingDelivery;
    if (!detail || !pd || !rule) continue;
    try {
      const cctx = await authorize(rule.createdBy, ws).catch(() => null);
      if (cctx && detail.objects.length) {
        const env = { ctx: cctx, rt: await loadRuntime({ ...cctx, trusted: false }, { ids: [rule.ontologyId] }) };
        const lite: Hits = { oids: new Set(), titles: new Map(), values: {}, truncated: false, type: pd.type, ...(pd.typeTitle ? { typeTitle: pd.typeTitle } : {}) };
        const { byUser, redirected } = await recipientsOf(rule, detail.objects, asset, env, now, pd.type);
        if (redirected) detail.notes.push({ message: REDIRECTED, params: { n: redirected } });
        for (const [userId, items] of byUser) {
          detail.recipients[userId] = items.length;
          await notifyFired(rule, userId, items, asset, run.id, lite, pd.event, now);
        }
      }
      detail.notes.push({ message: rule.then.some((t) => !("notify" in t)) ? REDELIVERED_NO_RESPONSE : REDELIVERED });
      delete detail.pendingDelivery;
      await repo(OntoRuleRuns).update({ id: run.id }, { fired: JSON.stringify(detail) });
    } catch (e) {
      log.warn("补发自动规则提醒失败", { ruleId: rule.id, runId: run.id, err: e });
    }
  }
}

/** 收件人 → 自己的那部分对象。看不到本体的人改给创建者（返回改了几个人） */
async function recipientsOf(rule: RuleRecord, fired: RuleFired[], asset: LoadedAsset, env: { ctx: Context; rt: OntologyRuntime }, now: number, type: string | null): Promise<{ byUser: Map<string, RuleFired[]>; redirected: number }> {
  const add = (m: Map<string, RuleFired[]>, u: string, items: RuleFired[]) => m.set(u, [...(m.get(u) ?? []), ...items]);
  const want = new Map<string, RuleFired[]>();
  const notifies = rule.then.filter((t): t is { notify: string[] } => "notify" in t).flatMap((t) => t.notify);
  if (!notifies.length) add(want, rule.createdBy, fired);
  for (const target of new Set(notifies)) {
    if (target === "creator") add(want, rule.createdBy, fired);
    else if (target === "ontology_owner") add(want, asset.ownerId, fired);
    else if (target === "owner") {
      const objects = fired.filter((f) => !f.oid.startsWith("metric:"));
      const owners = objects.length && "gap" in rule.when === false ? await ownerResolver(env.ctx, env.rt, type, objects.map((f) => f.oid)).catch(() => new Map<string, string | null>()) : new Map<string, string | null>();
      for (const f of fired) add(want, ("gap" in rule.when ? asset.ownerId : owners.get(f.oid)) || rule.createdBy, [f]);
    } else add(want, target, fired);
  }
  for (const u of rule.followers) add(want, u, fired);
  const out = new Map<string, RuleFired[]>();
  let redirected = 0;
  for (const [u, items] of want) {
    let to = u;
    if (u !== rule.createdBy && !atLeast(await levelOf(rule.workspaceId, u, asset), "view")) {
      to = rule.createdBy;
      redirected++;
    }
    if (rule.muted.includes(to) || (rule.snoozes[to] ?? 0) > now) continue;
    const seen = new Set((out.get(to) ?? []).map((x) => x.oid));
    add(out, to, items.filter((x) => !seen.has(x.oid) && seen.add(x.oid)));
  }
  return { byUser: out, redirected };
}

/** 通知里存的数：保留 4 位小数，最多 6 个 */
const roundValues = (v: Record<string, number | null>): Record<string, number | null> =>
  Object.fromEntries(Object.entries(v).slice(0, 6).map(([k, x]) => [k, typeof x === "number" &&Number.isFinite(x) ? Math.round(x * 1e4) / 1e4 : null]));

// ---------------------------------------------------------------- 规则模板与通知上的资产

/**
 * 规则模板：Kumi 预置的自动规则（条件固定、挂在 Kumi 自己写对象的原生类型上），由对应功能在合适的时候建一次（ensureRuleTemplate），之后与人建的规则完全一样
 * （抽屉里能看、能改、能暂停 / 删；通知上能静默、「不再提醒我」）。认它是不是已经建了：公共本体里有没有条件逐字相同的规则。
 *   ab_test_winner：A/B 测试判出胜者（server/abtests/ontology.ts；计划 2026-11-22-ptengine-native Task 23）——「A/B 测试」对象刚变成「测试中且判出胜者」时提醒它的负责人（建测试的人），
 *   同一个测试只提醒一次（crossing）；通知上给「推全版本 B」/「保留原版并结束」直接打开这个测试的结论处。
 *   onsite_ctr_falling / onsite_no_views：站内触达点击率连续下降、24 小时没有曝光（server/onsite/ontology.ts；Task 31）——「站内触达」对象刚变成符合时提醒负责人（建这条的人），
 *   通知上「看看」打开这条的数据页签。
 *   onsite_ab_winner：站内触达的可选 A/B 判出胜者（server/onsite/ontology.ts；Task 32）——同 ab_test_winner 按「A/B 判出胜者时间」（每一轮只记第一次），
 *   通知上「看看」打开这条的数据页签（顶上就是 A/B 的结论与收尾按钮）。
 */
export const RULE_TEMPLATES = {
  // 按「判出胜者时间」（第一次判出时记下、之后不清掉）而不是「判胜进度」：数据波动让进度在判出 / 没判出之间来回时也只提醒一次
  ab_test_winner: { when: { where: "status == 'running' && winner_found_at != null", type: "ab_test", crossing: true } as RuleWhen, then: [{ notify: ["owner"] }] as RuleThen[] },
  // 站内触达（server/onsite/ontology.ts；Task 31）：点击率连续 3 天下降（按天、曝光够的日子）；发布 24 小时后还没有曝光（客户站可能没装上追踪代码，每一轮投放只提醒一次）。
  // 「更新投放中」也算在投放（访客照样看得到）：只写 live 时更新投放前后会从不符合变回符合，crossing 又提醒一次
  onsite_ctr_falling: { when: { where: "(status == 'live' || status == 'updating') && ctr_down_days >= 3", type: "onsite_message", crossing: true } as RuleWhen, then: [{ notify: ["owner"] }] as RuleThen[] },
  onsite_no_views: { when: { where: "(status == 'live' || status == 'updating') && no_views_alert_at != null", type: "onsite_message", crossing: true } as RuleWhen, then: [{ notify: ["owner"] }] as RuleThen[] },
  // 站内触达的可选 A/B 判出胜者（Task 32）：这一轮第一次判出时记下的时间（abWonAt），只提醒一次
  onsite_ab_winner: { when: { where: "(status == 'live' || status == 'updating') && ab_winner_found_at != null", type: "onsite_message", crossing: true } as RuleWhen, then: [{ notify: ["owner"] }] as RuleThen[] },
} as const;
export type RuleTemplateKey = keyof typeof RULE_TEMPLATES;

/** 这条规则的条件是不是某个模板的（条件逐字相同） */
function templateKeyOf(when: RuleWhen): RuleTemplateKey | null {
  const w = JSON.stringify(when);
  return (Object.keys(RULE_TEMPLATES) as RuleTemplateKey[]).find((k) => JSON.stringify(RULE_TEMPLATES[k].when) === w) ?? null;
}

/** 本体设置 ruleTemplatesOff 记下这个模板（系统身份写：删规则的人不一定能改本体设置） */
async function markTemplateOff(workspaceId: string, ontologyId: string, key: RuleTemplateKey): Promise<void> {
  const { lockOntology, writeOntology } = await import("./defs.ts");
  const { transaction } = await import("../store");
  const sys: Context = { workspaceId, userId: "", role: "owner", system: true };
  await transaction(async () => {
    await lockOntology(sys, ontologyId);
    const cur = await getAsset(sys, ontologyId, { kinds: ["ontology"] });
    const s0 = ontologyData(cur).settings;
    if (!s0 || (s0.ruleTemplatesOff ?? []).includes(key)) return;
    await writeOntology(sys, cur, { settings: { ...s0, ruleTemplatesOff: [...(s0.ruleTemplatesOff ?? []), key] } }, "edit");
  });
}

/**
 * 公共本体里确保有这条模板规则（以 ctx 的身份建；已经有条件相同的就返回它的 id）。类型还没发布等建不了的情况返回 null（不抛）；
 * 人删掉过（本体设置 ruleTemplatesOff）就不再建，返回 null
 */
export async function ensureRuleTemplate(ctx: Context, key: RuleTemplateKey, title: string): Promise<string | null> {
  const tpl = RULE_TEMPLATES[key];
  let ontologyId: string;
  try {
    ontologyId = await resolveOntologyId(ctx, "core");
  } catch {
    return null;
  }
  try {
    const a = await getAsset({ ...ctx, system: true }, ontologyId, { kinds: ["ontology"] });
    if ((ontologyData(a).settings?.ruleTemplatesOff ?? []).includes(key)) return null;
  } catch {
    return null;
  }
  const want = JSON.stringify(tpl.when);
  const same = (await repo(OntoRules).find({ where: { workspaceId: ctx.workspaceId, ontologyId }, select: { id: true, when: true } })).find((r) => r.when === want);
  if (same) return same.id;
  try {
    // baseline: []：这一刻已经符合的对象不当作「第一次检查只记下」——模板建好之后第一次检查就照常按「刚变成符合」提醒
    return (await createRule(ctx, ontologyId, { title, when: tpl.when, then: [...tpl.then] }, { mode: "api", baseline: [] })).id;
  } catch (e) {
    // 类型还没发布（数据包升级进了草稿）、没有本体权限、套餐不含自动规则……：这次不建，下次再试
    if (e instanceof ApiError) return null;
    throw e;
  }
}

/** 命中的对象 → 它对应的 Kumi 资产（按类型登记；通知上「打开」直接去那个资产） */
export type RuleItemLinker = (workspaceId: string, oids: string[]) => Promise<Map<string, { kind: string; id: string; intent?: string }>>;
const itemLinkers = new Map<string, RuleItemLinker>();
export function registerRuleItemLinker(type: string, fn: RuleItemLinker): void {
  itemLinkers.set(type, fn);
}

/** 一条通知；同一规则同一收件人 1 小时内还没读的合并（照评审回复的合并写法） */
async function notifyFired(rule: RuleRecord, userId: string, items: RuleFired[], asset: LoadedAsset, runId: string, hits: Hits, event: "enter" | "leave", now: number, extra: Pick<RuleNoticeData, "sessionId" | "response"> = {}): Promise<void> {
  // 对象编号与这次的数一起存（首页「今天」的「准备暂停」按编号出确认卡、「看看」直接用这次的数，不再让人找编号、不重算）
  const linker = hits.type ? itemLinkers.get(hits.type) : undefined;
  const links = linker ? await linker(rule.workspaceId, items.slice(0, RULE_NOTIFY_LIST_MAX).map((f) => f.oid)).catch(() => new Map()) : new Map();
  const list = items.map((f) => ({ oid: f.oid, title: f.title, ...(f.values && Object.keys(f.values).length ? { values: roundValues(f.values) } : {}), ...(links.has(f.oid) ? { asset: links.get(f.oid) } : {}) }));
  // 通知的 createdAt 是墙上时间（notify 写的），合并窗口也按墙上时间算
  const wall = Date.now();
  try {
    const recent = await repo(Notifications).find({
      where: { workspaceId: rule.workspaceId, userId, kind: "ontology_rule", assetId: rule.ontologyId, readAt: IsNull(), createdAt: MoreThan(wall - RULE_NOTIFY_MERGE_MS) },
      order: { createdAt: "DESC" },
      take: 20,
    });
    const same = recent.find((n) => j<{ ruleId?: string }>(n.data, {}).ruleId === rule.id);
    if (same) {
      const d = j<RuleNoticeData>(same.data, {} as RuleNoticeData);
      const seen = new Set(d.items.map((x) => x.oid));
      const fresh = list.filter((x) => !seen.has(x.oid));
      const merged: RuleNoticeData = { ...d, ...extra, runId, count: d.count + fresh.length, items: [...d.items, ...fresh].slice(0, RULE_NOTIFY_LIST_MAX) };
      await repo(Notifications).update({ id: same.id }, { createdAt: wall, data: JSON.stringify(merged) });
      return;
    }
  } catch (e) {
    log.warn("合并自动规则通知失败", { err: e });
  }
  const data: RuleNoticeData = { name: asset.name, assetKind: "ontology", ruleId: rule.id, runId, title: rule.title, ...(hits.typeTitle ? { typeTitle: hits.typeTitle } : {}), ...(hits.type ? { type: hits.type } : {}), event, count: list.length, items: list.slice(0, RULE_NOTIFY_LIST_MAX), ...extra };
  await notify({ workspaceId: rule.workspaceId, userId, actorId: "system", kind: "ontology_rule", assetId: rule.ontologyId, data });
}

// ---------------------------------------------------------------- 发布后：用到的分群 / 指标还在不在

/** 发布后（事务里）：用到的分群 / 指标被删或暂不可算的规则暂停并写原因；顺手确保每日任务在 */
async function afterPublishRules(input: { ctx: Context; ontology: { id: string; name: string; layer: string; slug: string }; next: OntologyDef; core: OntologyDef | null }): Promise<void> {
  const ws = input.ctx.workspaceId;
  const now = schedulerNow();
  const a = await ontologyAsset(ws, input.ontology.id);
  await ensureJob(ws, DAILY_JOB, input.ontology.id, dailyAt(a ? tzOf(a) : "UTC", now));
  const rules = (await repo(OntoRules).find({ where: { workspaceId: ws, ontologyId: input.ontology.id, status: In(["active", "snoozed"]) } })).map(ruleRecordOf);
  if (!rules.length) return;
  const local = (n: string) => (input.ontology.layer !== "core" && n.startsWith(`${input.ontology.slug}.`) ? n.slice(input.ontology.slug.length + 1) : n);
  for (const r of rules) {
    let reason: BuildNote | null = null;
    if ("segment" in r.when) {
      const name = local(r.when.segment);
      const seg = (input.next.segments ?? []).find((s) => s.name === name);
      if (!seg) reason = { message: msg("用到的分群「{name}」已经删除"), params: { name } };
      else if (seg.availability && !seg.availability.live) reason = { message: msg("用到的分群「{name}」暂不可算：{reason}"), params: { name: seg.title, reason: seg.availability.reason ?? "" } };
    } else if ("metric" in r.when) {
      const name = local(r.when.metric.name);
      const own = (input.next.metrics ?? []).some((m) => (isMetricReuse(m) ? m.reuse : m.name) === name);
      const inCore = input.ontology.layer !== "core" && !r.when.metric.name.includes(".") && (input.core?.metrics ?? []).some((m) => !isMetricReuse(m) && m.name === name);
      if (!own && !inCore) reason = { message: msg("用到的指标「{name}」已经删除"), params: { name } };
    }
    if (reason) await pauseRule(r, { code: "unavailable", ...reason }, input.ontology.name, now);
  }
}
onPublished(afterPublishRules as never);

// ---------------------------------------------------------------- 每日任务

export type DailyStep = (ctx: Context, ontologyId: string, now: number) => Promise<unknown>;
const dailySteps = new Map<string, DailyStep>();
/**
 * 登记每日任务的一步（每个已发布的本体每天 08:30（本体时区）跑一次；步骤按登记顺序执行，一步出错不影响下一步）。
 * ctx 是工作空间的系统身份；要用某个人的身份（读集成）时自己 authorize。例：E1 `registerDailyStep("gaps", processGaps)`、
 * `registerDailyStep("benchmark", supplementBenchmark)`。同名再登记会覆盖。
 */
export function registerDailyStep(name: string, fn: DailyStep): void {
  dailySteps.set(name, fn);
}
export const dailyStepNames = () => [...dailySteps.keys()];

/** 每日任务：依次跑登记的步骤；本体没了就删掉任务 */
export async function runDailySteps(ctx: Context, ontologyId: string, now: number): Promise<{ ran: string[]; failed: string[]; nextAt: number | null }> {
  const a = await ontologyAsset(ctx.workspaceId, ontologyId);
  if (!a || !ontologyData(a).v) return { ran: [], failed: [], nextAt: null };
  const ran: string[] = [];
  const failed: string[] = [];
  for (const [name, fn] of dailySteps) {
    try {
      await fn(ctx, ontologyId, now);
      ran.push(name);
    } catch (e) {
      failed.push(name);
      log.warn("本体每日任务的一步失败", { step: name, ontologyId, err: e });
    }
  }
  return { ran, failed, nextAt: dailyAt(tzOf(a), now) };
}

/**
 * 检查变化（M2-7）挂到公共本体的每日任务上：以最近一次发布公共本体的人的身份跑（读集成要有人的凭据；他确认了现在的来源绑定）。
 * 不用本体所有者：来源绑定（调哪个集成的哪个动作、带什么参数）编辑者就能改并发布，用所有者的凭据跑就成了借身份（安全修复）。
 */
registerDailyStep("drift", async (ctx, ontologyId) => {
  const a = await ontologyAsset(ctx.workspaceId, ontologyId);
  if (!a || ontologyData(a).layer !== "core") return;
  const { publisherCtx } = await import("./defs.ts");
  const runner = await publisherCtx(ctx.workspaceId, ontologyId);
  if (!runner) return;
  const { checkDrift } = await import("./drift.ts");
  await checkDrift(runner);
});

// ---------------------------------------------------------------- 定时任务登记

registerJobKind(RULES_JOB, {
  timeoutMs: 10 * 60_000,
  async handler(ctx, job, o) {
    const r = await checkDueRules(ctx, job.key, o.now, { signal: o.signal });
    return { nextRunAt: r.nextAt };
  },
});
registerJobKind(DAILY_JOB, {
  timeoutMs: 20 * 60_000,
  async handler(ctx, job, o) {
    const r = await runDailySteps(ctx, job.key, o.now);
    return { nextRunAt: r.nextAt };
  },
});

/** 每日汇总邮件的任务（server/ontology/rule-mail.ts 实现；这里只在建规则时确保它在） */
let digestEnsurer: (workspaceId: string, now: number) => Promise<void> = async () => {};
export function setDigestEnsurer(fn: (workspaceId: string, now: number) => Promise<void>): void {
  digestEnsurer = fn;
}
async function ensureDigestJob(workspaceId: string, now: number): Promise<void> {
  try {
    await digestEnsurer(workspaceId, now);
  } catch (e) {
    log.warn("建每日汇总邮件任务失败", { err: e });
  }
}

// ---------------------------------------------------------------- 账户菜单的邮件开关

/**
 * 账户菜单「自动规则的提醒同时发邮件（每天一封）」：部署配了邮件服务、且这个工作空间至少有一条通知别人的规则时才出现。
 * 出现时返回这个人现在的开关（memberships.ruleMail），不出现返回 null。
 */
export async function ruleMailSetting(ctx: Context): Promise<boolean | null> {
  if (ctx.apiKeyId || !ctx.userId) return null;
  const { mailConfigured } = await import("../mail.ts");
  if (!mailConfigured()) return null;
  const rows = await repo(OntoRules).find({ where: { workspaceId: ctx.workspaceId, status: In(["active", "snoozed", "paused"]) }, select: { id: true, then: true, createdBy: true }, take: 500 });
  const othersNotified = rows.some((r) => j<RuleThen[]>(r.then, []).some((t) => "notify" in t && t.notify.some((x) => x !== "creator" && x !== r.createdBy)));
  if (!othersNotified) return null;
  const m = await repo(Memberships).findOne({ where: { workspaceId: ctx.workspaceId, userId: ctx.userId } });
  return (m?.ruleMail ?? 1) !== 0;
}

/** PATCH /api/me/membership { ruleMail }：自己在这个工作空间收不收每日汇总邮件 */
export async function setRuleMail(ctx: Context, on: boolean): Promise<{ ruleMail: boolean }> {
  if (ctx.apiKeyId) fail(403, "这个接口只对登录用户开放");
  await repo(Memberships).update({ workspaceId: ctx.workspaceId, userId: ctx.userId }, { ruleMail: on ? 1 : 0 });
  return { ruleMail: on };
}
