/**
 * 自动规则（P1 N5–N7，设计 §4；计划 §A.5）：挂在本体下的运行时记录（onto_rules），不进定义、不出版本。
 * 「当……时（when），做……（then）」；按 check 定时检查（默认每天 9:00，本体时区）。
 * P1-0 只放类型与常量；ruleSentence 由 N7 实现（N5 先用）。
 */
import { msg, type Locale } from "../i18n/index.ts";
import type { BuildNote } from "./build/profile.ts";
import type { Period } from "./time.ts";
import { isMetricReuse, type OntologyDef } from "./types.ts";
import { CONCAT, inLocale, LOWER_FIRST_EN, metricConditionPhrase, metricDefOf, P, readableNumber, say, segmentConditionPhrase, segmentKnobs, segmentKnobsPhrase, setSegmentNumber, type Phrase, type PhraseArg, type TextMsg } from "./readable.ts";

export type RuleOp = ">" | ">=" | "<" | "<=";
export type RuleWhen =
  /** 对象进入 / 离开一个分群 */
  | { segment: string; on: "enter" | "leave" }
  /**
   * 指标越过阈值；of = 按哪个类型逐个看（空 = 整体）。默认按状态提醒：每次检查都提醒当时符合的（同一个对象一天最多一次）；
   * crossing = 只在刚变成符合时提醒（用户明确要「刚跌破时」才写，本体实测 2026-10-27 卡点 6）
   */
  | { metric: { name: string; period: Period; filters?: Record<string, unknown>; segment?: string; op: RuleOp; value: number; of?: string; crossing?: boolean } }
  /** 某类对象满足表达式（提醒方式同上） */
  | { where: string; type: string; crossing?: boolean }
  /** 改进建议攒够了（E1 的事件来源） */
  | { gap: { min: number } };
export type RuleThen =
  /** owner / creator / ontology_owner / 成员 id */
  | { notify: ("owner" | "creator" | "ontology_owner" | string)[] }
  /** 请 Agent 分析 */
  | { agent: string; ask: string }
  /**
   * 执行动作：prepare = 准备好等人确认；auto = 自动执行（四个条件同时满足才允许，90 天到期）。
   * trial：自动执行先试运行（设计 2026-11-01-rule-trial-and-session-design）——本来会自动执行的改成准备好等人确认；
   * 只由服务端写（withRuleTrial），只有人在 Kumi 里点「开始自动执行」（startRuleAuto）才去掉
   */
  | { action: string; mode: "prepare" | "auto"; params?: Record<string, unknown>; trial?: boolean };
/** daily@HH:mm（本体时区）或 hourly（只有「今天」期间的整体指标可以） */
export type RuleCheck = `daily@${string}` | "hourly";
export type RuleLimits = { agentRunsPerDay: number; actionsPerRun: number; actionsPerDay: number };
export const RULE_STATUSES = ["active", "paused", "snoozed", "expired"] as const;
export type RuleStatus = (typeof RULE_STATUSES)[number];
export type RuleDraft = { title?: string; when: RuleWhen; check?: RuleCheck; then: RuleThen[]; limits?: Partial<RuleLimits> };
export type RuleView = RuleDraft & {
  id: string;
  ontologyId: string;
  createdBy: string;
  title: string;
  check: RuleCheck;
  limits: RuleLimits;
  status: RuleStatus;
  snoozedUntil: number | null;
  expiresAt: number | null;
  pausedReason: BuildNote | null;
  followers: string[];
  muted: string[];
  snoozes: Record<string, number>;
  /** 按请求语言生成（ruleSentence） */
  sentence: string;
  month: { notified: number; agentRuns: number; agentCost: number; actions: number };
};
/** onto_rule_runs.status */
export const RULE_RUN_STATUSES = ["ok", "skipped", "failed", "paused", "queued"] as const;
export type RuleRunStatus = (typeof RULE_RUN_STATUSES)[number];

export const RULE_DEFAULTS = { check: "daily@09:00", limits: { agentRunsPerDay: 3, actionsPerRun: 5, actionsPerDay: 10 } } as const;
export const RULE_AUTO_EXPIRES_DAYS = 90;
export const RULE_EXPIRY_NOTICE_DAYS = 7;
export const RULE_FAILURES_TO_PAUSE = 3;
/** 同一对象 24 小时内最多触发一次 */
export const RULE_DEBOUNCE_MS = 24 * 3_600_000;
/** 按状态提醒的冷却留出的余量：每天同一时间检查时，前一天的提醒只早了几秒也算过了一天 */
export const RULE_STATE_SLACK_MS = 3_600_000;

/** 只在刚变成符合时提醒（声明了 crossing）；指标、临时条件默认按状态提醒；分群（进入 / 离开）、改进建议本来就是事件，不算 */
export const ruleCrossing = (w: RuleWhen): boolean => ("metric" in w ? w.metric.crossing === true : "where" in w ? w.crossing === true : false);
/**
 * 按状态提醒：每次检查都提醒当时符合的。只给只通知的规则——请 Agent 分析、准备 / 自动执行动作的规则照旧只在刚变成符合时响应
 * （按状态的话，一直不达标的活动每天都会再降一次预算、再出一张待确认的卡）
 */
export const ruleByState = (w: RuleWhen, then: readonly RuleThen[]): boolean => ("metric" in w || "where" in w) && !ruleCrossing(w) && then.every((t) => "notify" in t);
/** 同一规则 1 小时内的通知合并 */
export const RULE_NOTIFY_MERGE_MS = 3_600_000;
export const RULE_NOTIFY_LIST_MAX = 20;
export const RULE_PREPARED_TTL_MS = 24 * 3_600_000;
export const RULE_AGENT_MAX_TURNS = 20;
export const RULE_AGENT_TIMEOUT_MS = 10 * 60_000;
export const RULE_RUNS_KEEP = 30;
/** 同一条规则多少天内再触发时续进上次的会话（设计 2026-11-01：同一件事续在同一会话，用户在里面说过的话继续算数） */
export const RULE_SESSION_REUSE_DAYS = 7;

type ActionThen = Extract<RuleThen, { action: string }>;
const isAutoAction = (t: RuleThen): t is ActionThen & { mode: "auto" } => "action" in t && t.mode === "auto";
/** 还在试运行的自动执行（规则抽屉的「开始自动执行」、句子里的「试运行中」） */
export const ruleInTrial = (then: readonly RuleThen[]): boolean => then.some((t) => isAutoAction(t) && t.trial === true);
/** 键排好序的 JSON；空参数与不写参数相同（模型重发 then 时键的顺序、{} 与不写都可能变，不算改了要做的事） */
const stableJson = (v: unknown): string =>
  JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, (x as Record<string, unknown>)[k]])) : x));
const paramsKey = (p: Record<string, unknown> | undefined) => (p && Object.keys(p).length ? stableJson(p) : "");
/** 同一个动作（动作名 + 参数）：试运行沿用、「本来会自动执行」计数都按它认 */
export const sameRuleAction = (a: { action: string; params?: Record<string, unknown> }, b: { action: string; params?: Record<string, unknown> }) => a.action === b.action && paramsKey(a.params) === paramsKey(b.params);
const sameAction = (a: ActionThen, b: ActionThen) => sameRuleAction(a, b);
/**
 * 服务端统一决定试运行（忽略调用方传来的 trial）：新的自动执行先试运行；改规则时动作名与参数都没变的沿用原来的状态，
 * 改了就重新试运行（人信任的是改之前的那件事）。准备动作不带 trial。
 */
export function withRuleTrial(next: readonly RuleThen[], prev: readonly RuleThen[] = []): RuleThen[] {
  return next.map((t) => {
    if (!("action" in t)) return t;
    const { trial: _drop, ...rest } = t;
    if (t.mode !== "auto") return rest;
    const old = prev.find((p): p is ActionThen & { mode: "auto" } => isAutoAction(p) && sameAction(p, t));
    return old && old.trial !== true ? rest : { ...rest, trial: true };
  });
}
/** 结束试运行：去掉所有自动执行上的 trial */
export const withoutRuleTrial = (then: readonly RuleThen[]): RuleThen[] =>
  then.map((t) => {
    if (!("action" in t) || t.trial === undefined) return t;
    const { trial: _drop, ...rest } = t;
    return rest;
  });
export const RULE_BACKTEST_DAYS = 30;
export const RULE_TICK_MINUTES = 15;
/** 环境变量（.env.example 写明）：每个工作空间每天最多请 Agent 分析几次、最多检查几次 */
export const RULE_ENV = { agentRunsPerDay: "ONTOLOGY_RULE_AGENT_RUNS_PER_DAY", checksPerDay: "ONTOLOGY_RULE_CHECKS_PER_DAY" } as const;
export const RULE_ENV_DEFAULTS = { agentRunsPerDay: 20, checksPerDay: 200 } as const;

/** 句子函数要用的定义（本体自己的定义 + 场景时的公共本体定义）；N1 把句子函数挪到 shared/ontology/readable.ts 后可以换成那边的目录类型 */
export type ReadableCatalog = { def: OntologyDef; core: OntologyDef | null };

/** 句子里的人名、Agent 名（定义里没有，调用方给；不给时用「我」「成员」「Agent」） */
export type RuleNames = { creator?: string; user?: (id: string) => string | undefined; agent?: (id: string) => string | undefined };

const RS = {
  daily: msg("rule::每天 {time} 检查：{when}，{then}。"),
  hourly: msg("rule::每小时检查：{when}，{then}。"),
  dailyOnly: msg("rule::每天 {time} 检查：{when}。"),
  hourlyOnly: msg("rule::每小时检查：{when}。"),
  segEnter: msg("rule::当{type}进入「{segment}」时"),
  segLeave: msg("rule::当{type}离开「{segment}」时"),
  whereCond: msg("rule::当出现{cond}的{type}时"),
  whereAny: msg("rule::当出现符合条件的{type}时"),
  metricAll: msg("rule::当{cond}时"),
  metricOf: msg("rule::当出现{cond}的{type}时"),
  // 只在刚变成符合时提醒（crossing）
  condNew: msg("rule::当新出现{cond}的{type}时"),
  anyNew: msg("rule::当新出现符合条件的{type}时"),
  allNew: msg("rule::当{cond}时（只在刚越过时提醒）"),
  onlySegment: msg("rule::（只看「{segment}」）"),
  gap: msg("rule::当本体出现新的改进建议时"),
  gapMin: msg("rule::当本体攒够 {n} 条新的待处理时"),
  notify: msg("rule::通知{who}"),
  owner: msg("rule::负责人"),
  ontologyOwner: msg("rule::本体所有者"),
  me: msg("rule::我"),
  member: msg("rule::成员"),
  agent: msg("rule::请「{agent}」分析：{ask}"),
  agentPlain: msg("rule::请「{agent}」分析"),
  agentLimit: msg("rule::（每天最多 {n} 次）"),
  agentFallback: msg("rule::Agent"),
  prepare: msg("rule::准备好「{action}」等你确认"),
  auto: msg("rule::自动执行「{action}」"),
  autoTrial: msg("rule::自动执行「{action}」（试运行中：先准备好等你确认）"),
  autoLimit: msg("rule::（每次最多 {run} 个，每天最多 {day} 次）"),
  actionFallback: msg("rule::这个动作"),
  and: msg("rule::，并"),
  sep: msg("rule::，"),
  whoSep: msg("rule::、"),
};

/** 本体里的名字：全名（场景的「slug.name」）或本地名都认 */
const byName = <T extends { name: string }>(list: T[] | undefined, n: string): T | undefined => list?.find((x) => x.name === n) ?? list?.find((x) => n.endsWith(`.${x.name}`));
const typeTitle = (cat: ReadableCatalog, n: string) => (byName(cat.def.types, n) ?? byName(cat.core?.types, n))?.title || n;
const lower = (s: string): Phrase => P(LOWER_FIRST_EN, { text: s });
const cat2 = (a: PhraseArg, b: PhraseArg): Phrase => P(CONCAT, { a, b });
const joinWith = (items: PhraseArg[], sep: string): PhraseArg => (items.length ? items.slice(1).reduce<PhraseArg>((acc, x) => cat2(cat2(acc, P(sep)), x), items[0]) : "");

function whenPhrase(w: RuleWhen, cat: ReadableCatalog): Phrase {
  if ("segment" in w) {
    const seg = byName(cat.def.segments, w.segment) ?? byName(cat.core?.segments, w.segment);
    return P(w.on === "leave" ? RS.segLeave : RS.segEnter, { type: lower(seg ? typeTitle(cat, seg.on) : ""), segment: seg?.title || w.segment });
  }
  if ("where" in w) {
    const type = lower(typeTitle(cat, w.type));
    const cond = segmentConditionPhrase({ on: byName(cat.def.types, w.type)?.name ?? byName(cat.core?.types, w.type)?.name ?? w.type, where: w.where }, cat);
    if (w.crossing === true) return cond ? P(RS.condNew, { cond, type }) : P(RS.anyNew, { type });
    return cond ? P(RS.whereCond, { cond, type }) : P(RS.whereAny, { type });
  }
  if ("metric" in w) {
    const m = w.metric;
    const local = m.name.includes(".") && !metricDefOf(cat.def, cat.core, m.name) ? m.name.slice(m.name.indexOf(".") + 1) : m.name;
    const title = metricDefOf(cat.def, cat.core, local)?.def.title || local;
    const cond = metricConditionPhrase({ metric: title, period: typeof m.period === "string" ? m.period : `${m.period.from}~${m.period.to}`, op: m.op, value: m.value });
    const cross = m.crossing === true;
    const out = m.of ? P(cross ? RS.condNew : RS.metricOf, { cond, type: lower(typeTitle(cat, m.of)) }) : P(cross ? RS.allNew : RS.metricAll, { cond });
    if (!m.segment) return out;
    const seg = byName(cat.def.segments, m.segment) ?? byName(cat.core?.segments, m.segment);
    return cat2(out, P(RS.onlySegment, { segment: seg?.title || m.segment }));
  }
  return w.gap.min > 1 ? P(RS.gapMin, { n: w.gap.min }) : P(RS.gap);
}

/** 规则里动作的显示名：动作名 / 全名 / 工具名（onto_ + 名字里的点换成下划线）都认；本体里没有返回 undefined */
function actionTitle(cat: ReadableCatalog, ref: string): string | undefined {
  const found = byName(cat.def.actions, ref) ?? byName(cat.core?.actions, ref);
  if (found) return found.title || undefined;
  if (!ref.startsWith("onto_")) return undefined;
  const tail = ref.slice(5);
  const all = [...(cat.def.actions ?? []), ...(cat.core?.actions ?? [])];
  return all.find((a) => a.name.replace(/\./g, "_") === tail || tail.endsWith(`_${a.name.replace(/\./g, "_")}`))?.title || undefined;
}

function thenPhrases(r: RuleDraft, cat: ReadableCatalog, names: RuleNames): Phrase[] {
  const out: Phrase[] = [];
  const limits = { ...RULE_DEFAULTS.limits, ...(r.limits ?? {}) };
  const notifies = r.then.filter((t): t is { notify: string[] } => "notify" in t).flatMap((t) => t.notify);
  if (notifies.length) {
    const who = [...new Set(notifies)].map((x): PhraseArg =>
      x === "owner" ? P(RS.owner) : x === "ontology_owner" ? P(RS.ontologyOwner) : x === "creator" ? names.creator || P(RS.me) : names.user?.(x) || P(RS.member),
    );
    out.push(P(RS.notify, { who: joinWith(who, RS.whoSep) }));
  }
  for (const t of r.then) {
    if ("agent" in t) {
      const agent = names.agent?.(t.agent) || P(RS.agentFallback);
      const ask = t.ask?.trim().replace(/\s+/g, " ").slice(0, 120);
      out.push(cat2(ask ? P(RS.agent, { agent, ask }) : P(RS.agentPlain, { agent }), P(RS.agentLimit, { n: limits.agentRunsPerDay })));
    } else if ("action" in t) {
      // 动作名、场景本地名、工具名（onto_…）都认；找不到时不露内部标识，写「这个动作」
      const action = actionTitle(cat, String(t.action)) || P(RS.actionFallback);
      out.push(
        t.mode !== "auto" ? P(RS.prepare, { action }) : t.trial ? P(RS.autoTrial, { action }) : cat2(P(RS.auto, { action }), P(RS.autoLimit, { run: limits.actionsPerRun, day: limits.actionsPerDay })),
      );
    }
  }
  return out;
}

/**
 * 规则的一句话（确认卡、抽屉、通知、会话页头共用；确定性，不调模型）：
 * 「每天 09:00 检查：当出现 ROAS（平台口径）连续 3 天低于 1.5 的广告活动时，通知负责人，并请「投放分析」分析：看看原因（每天最多 3 次）。」
 * 名字（成员、Agent）定义里没有，由 names 给；不给时写「我」「成员」「Agent」。
 */
export function ruleSentence(r: RuleDraft, rt: ReadableCatalog, locale: Locale, names: RuleNames = {}): string {
  return inLocale(locale, () => say(rulePhrase(r, rt, names)));
}

/**
 * 去掉规则句子开头的「检查时间 + 冒号」（「每天 09:00 检查：」「Checked daily at 09:00: 」「毎日 09:00 にチェック：」「每小时检查：」），
 * 只留条件与响应（自动化列表的描述、规则的自动标题）。时间里的冒号（两边都是数字）不算前缀的结尾；没有前缀时原样返回。
 */
export function ruleConditionText(sentence: string): string {
  return sentence.replace(/^(?:[^：:]|(?<=\d)[：:](?=\d)){1,48}(?:(?<!\d)[：:]|[：:](?!\d))\s*/, "");
}

/** 同一句话的结构（不绑语言，N9a-2）：确认卡落库存它（toMsg），显示时按界面语言翻 */
export function rulePhrase(r: RuleDraft, rt: ReadableCatalog, names: RuleNames = {}): Phrase {
  const when = whenPhrase(r.when, rt);
  const parts = thenPhrases(r, rt, names);
  const then: PhraseArg = parts.length > 1 ? cat2(cat2(joinWith(parts.slice(0, -1), RS.sep), P(RS.and)), parts.at(-1)!) : (parts[0] ?? "");
  const c = parseRuleCheck(r.check ?? RULE_DEFAULTS.check);
  if (c && c.hourly) return then ? P(RS.hourly, { when, then }) : P(RS.hourlyOnly, { when });
  const time = c ? `${String(c.hour).padStart(2, "0")}:${String(c.minute).padStart(2, "0")}` : "09:00";
  return then ? P(RS.daily, { time, when, then }) : P(RS.dailyOnly, { time, when });
}

// ---------------------------------------------------------------- 句子里能直接改的数字（抽屉「即改即存」、确认卡「修改」）

/** key：value（整体 / 逐个指标的阈值）、where:<i>（临时条件里第 i 个数字：阈值、连续天数）、time（每天几点检查） */
export type RuleKnob = { key: string; label: string; value: number | string; kind: "number" | "time" };
const KNOB = { value: msg("rule::阈值"), time: msg("rule::检查时间") };

export function ruleKnobs(r: Pick<RuleDraft, "when" | "check">, cat: ReadableCatalog, locale: Locale): RuleKnob[] {
  return inLocale(locale, () => ruleKnobsPhrase(r, cat).map((k) => ({ ...k, label: say(k.label) })));
}

/** 同上，标签是结构（N9a-2） */
export function ruleKnobsPhrase(r: Pick<RuleDraft, "when" | "check">, cat: ReadableCatalog): (Omit<RuleKnob, "label"> & { label: Phrase })[] {
  const out: (Omit<RuleKnob, "label"> & { label: Phrase })[] = [];
  const w = r.when;
  if ("metric" in w) {
    const title = metricDefOf(cat.def, cat.core, w.metric.name)?.def.title;
    out.push({ key: "value", label: title ? P("{a} · {b}", { a: title, b: P(KNOB.value) }) : P(KNOB.value), value: w.metric.value, kind: "number" });
  } else if ("where" in w) {
    const on = byName(cat.def.types, w.type)?.name ?? byName(cat.core?.types, w.type)?.name ?? w.type;
    segmentKnobsPhrase({ on, where: w.where }, cat).forEach((k, i) => out.push({ key: `where:${i}`, label: k.label, value: k.value, kind: "number" }));
  }
  const c = parseRuleCheck(r.check ?? RULE_DEFAULTS.check);
  if (c && !c.hourly) out.push({ key: "time", label: P(KNOB.time), value: `${String(c.hour).padStart(2, "0")}:${String(c.minute).padStart(2, "0")}`, kind: "time" });
  return out;
}

/** 按 key 改句子里的数字，返回新的条件与检查时间；不认识的 key、不合法的值抛 Error（调用方转 400） */
export function applyRuleNumbers(r: Pick<RuleDraft, "when" | "check">, cat: ReadableCatalog, numbers: Record<string, number | string>): { when: RuleWhen; check: RuleCheck } {
  let when = r.when;
  let check = (r.check ?? RULE_DEFAULTS.check) as RuleCheck;
  const knobs = "where" in when ? segmentKnobs({ on: byName(cat.def.types, when.type)?.name ?? byName(cat.core?.types, when.type)?.name ?? when.type, where: when.where }, cat) : [];
  const whereEdits: { i: number; v: number }[] = [];
  for (const [key, raw] of Object.entries(numbers)) {
    if (key === "time") {
      const next = `daily@${String(raw)}`;
      if (!parseRuleCheck(next) || check === "hourly") throw new Error("bad_time");
      check = next as RuleCheck;
      continue;
    }
    const v = typeof raw === "number" ? raw : Number(raw);
    if (!Number.isFinite(v)) throw new Error("bad_number");
    if (key === "value" && "metric" in when) when = { metric: { ...when.metric, value: v } };
    else if (key.startsWith("where:") && "where" in when && knobs[Number(key.slice(6))]) whereEdits.push({ i: Number(key.slice(6)), v });
    else throw new Error("unknown_knob");
  }
  if (whereEdits.length && "where" in when) {
    let where = when.where;
    for (const e of whereEdits.sort((a, b) => knobs[b.i].pos - knobs[a.i].pos)) where = setSegmentNumber(where, knobs[e.i], e.v);
    when = { where, type: when.type };
  }
  return { when, check };
}

/** 本体里能当规则对象的指标（句子、确认卡用）；reuse 的到公共本体里找 */
export const ruleMetricTitle = (cat: ReadableCatalog, name: string): string => metricDefOf(cat.def, cat.core, name)?.def.title || (cat.def.metrics.find((m) => !isMetricReuse(m) && name.endsWith(`.${m.name}`)) as { title?: string } | undefined)?.title || name;
export { readableNumber };

// ---------------------------------------------------------------- N5：检查、运行记录、通知的数据形状

/** 暂停原因：句子（三语按 message 翻译）+ 一步就能完成的下一步（沿用 P0 数据状态的 next：去连接 / 去填写 / 重新授权 / 让接入数据（Kumi）补上） */
export type RulePausedReason = BuildNote & {
  /** failed：连续 3 次检查失败；unavailable：用到的分群 / 指标被删或暂不可算；member_left：创建者离开了工作空间；expired：到期 */
  code: "failed" | "unavailable" | "member_left" | "expired";
  next?: Record<string, unknown>;
};

/** 一次检查里触发的对象（通知、运行记录、N6 的响应都用它）。整体指标的「对象」是 `metric:<指标>` */
export type RuleFired = { oid: string; title: string; /** 这次的数（分群里的 metric / daysInRow 值、整体指标的值） */ values?: Record<string, number | null> };

/** onto_rule_runs.fired（JSON） */
export type RuleRunDetail = {
  /** 触发的对象（最多 RULE_NOTIFY_LIST_MAX × 5 个；总数看 hits / count） */
  objects: RuleFired[];
  count: number;
  /** 24 小时内已经提醒过、这次没再提醒的对象数 */
  debounced: number;
  /** 第一次检查：已经符合的对象只记下来、不补发通知（Q12） */
  baseline?: boolean;
  /** 收件人 → 收到几个对象 */
  recipients: Record<string, number>;
  /** 给人看的说明（改发给创建者、静默跳过、口径从 vN 起、今天的检查次数用完了…） */
  notes: BuildNote[];
  /** 用到的分群 / 指标的版本（口径变了时运行记录写「从 vN 起用新口径」） */
  v?: number;
  /**
   * 提醒还没发完：检查写了运行记录（下一次检查已经排到下个检查时间），正在做响应或发提醒。发完去掉；
   * 中途服务重启时由接手的实例补发（门槛 G08：重启后当天只提醒 1 次，不漏发）。
   */
  pendingDelivery?: { type: string | null; typeTitle?: string; event: "enter" | "leave" };
};

/** ontology_rule 通知的 data（站内铃铛、每日汇总邮件都读它；同一规则同一收件人 1 小时内合并） */
export type RuleNoticeData = {
  /** 本体名（通知列表的 name） */
  name: string;
  assetKind: "ontology";
  ruleId: string;
  runId: string;
  title: string;
  /** 对象的类型标题（「广告活动」）；整体指标没有 */
  typeTitle?: string;
  event: "enter" | "leave";
  count: number;
  /**
   * 最多 RULE_NOTIFY_LIST_MAX 个；values 是这次检查算出的数（「metric:<指标>@<期间>」/「daysInRow:…」→ 值），首页「今天」与对话复用它，不重算；
   * asset：对象就是 Kumi 的一个资产时（A/B 测试等，server/ontology/rules.ts registerRuleItemLinker）直接打开它，intent 是打开后要做的事（promote 推全版本 B / keep 保留原版并结束）
   */
  items: { oid: string; title: string; values?: Record<string, number | null>; asset?: RuleItemAsset }[];
  /** 对象的类型名（有类型时） */
  type?: string;
  /** N6：有 Agent 分析 / 准备动作时的会话（只给创建者的那条带：会话是创建者的） */
  sessionId?: string;
  /** N6：这次除了通知还做了什么（只给创建者的那条带）；expired = 准备的动作过期了、没有执行 */
  response?: RuleNoticeResponse;
};

/** 规则命中的对象对应的 Kumi 资产（通知上「打开」直接去那个资产；intent 是去了之后要做的事） */
export type RuleItemAsset = { kind: string; id: string; intent?: string };

/** 通知里「这次做了什么」：准备了几个等确认、自动执行了几个、提交了几个评审、有没有请 Agent 分析；action = 动作标题 */
export type RuleNoticeResponse = { prepared?: number; done?: number; review?: number; analysis?: boolean; action?: string; expired?: boolean };

/** ontology_rule_paused 通知的 data（reason = "expiring" 是 N6 的到期提醒） */
export type RulePausedNoticeData = { name: string; assetKind: "ontology"; ruleId: string; title: string; reason: RulePausedReason["code"] | "expiring"; note?: BuildNote; next?: Record<string, unknown>; /** expiring：到期时间（同一个到期时间只提醒一次） */ expiresAt?: number };

/** daily@HH:mm 的时与分；不合法返回 null */
export function parseRuleCheck(check: string): { hourly: true } | { hourly: false; hour: number; minute: number } | null {
  if (check === "hourly") return { hourly: true };
  const m = /^daily@([01]\d|2[0-3]):([0-5]\d)$/.exec(check);
  return m ? { hourly: false, hour: Number(m[1]), minute: Number(m[2]) } : null;
}

/** 只有「今天」期间的整体指标可以每小时检查（Q4） */
export const hourlyAllowed = (when: RuleWhen): boolean => "metric" in when && when.metric.period === "today" && !when.metric.of;

// ---------------------------------------------------------------- N6：响应（请 Agent 分析、准备动作、自动执行、撤回）

/**
 * 运行记录里一个对象上的动作（onto_rule_runs.actions 的一项）。
 * status：prepared 准备好等确认 · done 已执行 · unknown 调了平台但结果不明 · failed 执行失败（不重试）· review 提交了评审 ·
 * skipped 没做（前置条件不满足、超出上限…，原因在 note）· rejected 有人拒绝了 · expired 24 小时没人处理。
 */
export type RuleActionEntry = {
  oid: string;
  title: string;
  /** 动作全名与标题 */
  action: string;
  actionTitle: string;
  mode: "prepare" | "auto";
  status: "prepared" | "done" | "unknown" | "failed" | "review" | "skipped" | "rejected" | "expired";
  /** 挂起的确认（actions 行 id）；自动执行时是审计用的动作 id */
  actionId?: string;
  reviewId?: string;
  /** 没做 / 降级的原因（句子，三语按 message 翻译） */
  note?: BuildNote;
  /** 执行前对象的属性值（撤回时给反向动作填参数：改回原预算） */
  before?: Record<string, unknown>;
  params?: Record<string, unknown>;
  /** 撤回：为反向动作准备的确认 */
  undo?: { actionId: string; sessionId: string };
  /** 试运行：本来会自动执行（四个条件都满足），这次准备好等人确认 */
  trial?: true;
};
/** 运行记录里的「请 Agent 分析」：哪个运行、哪个 Agent（费用从 runs.cost 汇总到 onto_rule_runs.cost） */
export type RuleAnalysisEntry = { analysis: { runId: string; agentId: string } };
export type RuleRunAction = RuleActionEntry | RuleAnalysisEntry;
export const isRuleActionEntry = (x: unknown): x is RuleActionEntry => !!x && typeof x === "object" && typeof (x as RuleActionEntry).oid === "string" && typeof (x as RuleActionEntry).status === "string";

/** 自动规则写进 automation 会话的说明（role: custom, display: true）；details 带撤回要用的信息 */
export const RULE_NOTE_TYPE = "kumi.rule_note";
export type RuleNoteDetails = { ruleId: string; runId: string; /** 自动执行了、可以撤回的对象 */ undo?: { oid: string; title: string; actionTitle: string }[]; /** 说明的结构（N9a-2）：界面按界面语言显示；content 是给模型看的、按创建者语言写好的文字 */ text?: TextMsg };

// ---------------------------------------------------------------- N7：确认卡（tc.previews 的 ontology_rule）与抽屉

/** 试跑：最近 30 天按天回放（与真实检查同一套求值、边沿与防抖），会提醒几次、每次是谁 */
export type RuleBacktest = {
  /** 实际回放了几天（超时只看了一部分时小于 30） */
  days: number;
  count: number;
  /** 每次提醒（新的在前，最多 10 次；每次最多列 5 个对象） */
  fires: { day: string; objects: { title: string; owner?: string }[]; more: number }[];
};
export type RulePreviewData = {
  op: "create" | "update" | "pause" | "resume";
  ruleId?: string;
  /** 改别人的规则（看卡的人不是运行身份）时才有：fromName = 现在的运行身份；switches = 确认后改为以你的身份运行（改了条件、提醒谁、分析或动作；原运行身份会收到通知） */
  runAs?: { fromName: string; switches: boolean };
  ontology: { id: string; name: string };
  title: string;
  /** 句子（结构，N9a-2：确认卡按界面语言显示，切换语言跟着变） */
  sentence: TextMsg;
  /** 改规则：改之前的句子 */
  before?: TextMsg;
  /** 句子里能改的数字（确认卡「修改」）；标签是结构 */
  knobs: (Omit<RuleKnob, "label"> & { label: TextMsg })[];
  /** 临时条件里每个数字的位置（改阈值时写回 /when/where，readable.ts writeKnobs） */
  where?: { text: string; knobs: { label: TextMsg; value: number; pos: number; len: number }[] };
  /** null：这类规则不试跑（缺口）；failed：试跑出错（说明按界面语言翻译；原因是接口错误时也是结构）；currentOnly：条件里有 stock()（库存只有当前值），不回放历史，写现在的状态 */
  backtest: RuleBacktest | { failed: TextMsg } | { currentOnly: TextMsg } | null;
  /** 现在已经符合的：按跨越提醒的不补发（Q12）；byState = 按状态提醒（默认），下一次检查就会提醒它们 */
  current: { count: number; titles: string[]; truncated: boolean; byState?: true } | null;
  /** 收件人：能不能通知别人（编辑者）；现在是不是通知负责人 */
  recipients: { canOthers: boolean; owner: boolean; hasOwner: boolean };
  /** 请 Agent 分析（确认卡上可以打开 / 关掉）：Agent 名、现在开没开、每天上限 */
  agent?: { id: string; name: string; on: boolean; perDay: number; ask: string };
  /** 勾了自动执行：会改哪些平台（卡片用警示色） */
  auto?: { platforms: string[]; actions: string[]; /** 先试运行：命中时准备好等人确认，人在规则里点「开始自动执行」后才直接执行 */ trial?: true };
  /** 数据从哪来：实时查询哪些平台、每次检查约几次调用；native = 只读 Kumi 里的数据 */
  sources: { platforms: string[]; calls: number } | { native: true } | null;
  /** 同一个对话里上一版（被拒绝或改过的）卡上的句子：条件不一样时写出来，用户看得出改了什么（真实模型走查 11 严重 3） */
  previous?: TextMsg;
  /** 条件钉住了具体对象（商品链接名 == …）：盯的是哪几件（类型、名称、主键值；商品带现在的可售库存），卡上用业务话写出来 */
  watching?: { type: string; title: string; key: string; stock?: number | null }[];
  /** 不能开始运行的原因（试跑没能完成）：确认按钮禁用 */
  blocked?: TextMsg;
  /** 费用上限（一句话）：这条规则每天最多请 Agent 分析几次、整个工作空间每天最多几次（按套餐，与执行时 takeAgentRun 用的同一个数；0 = 套餐不含请 Agent 分析） */
  quota?: { perRule: number; workspace: number };
};

/** 抽屉里的一条规则（GET /ontology/:id/rules）。分组：我建的 / 提醒我的 / 其他人的（只有编辑者看得到） */
export type RuleListItem = {
  id: string;
  ontologyId: string;
  title: string;
  /** 按请求语言 */
  sentence: string;
  status: RuleStatus;
  snoozedUntil: number | null;
  expiresAt: number | null;
  /** 暂停原因（句子按界面语言翻译）与一步就能完成的下一步 */
  pausedReason: RulePausedReason | null;
  createdBy: string;
  createdByName: string;
  group: "mine" | "forMe" | "others";
  /** 能开关、静默整条、改数字、删除（创建者或本体编辑者） */
  canManage: boolean;
  /** 能接管（本体编辑者，规则不是自己的） */
  canTakeover: boolean;
  /** 「也提醒我」：别人的、只通知的规则 */
  following: boolean;
  /** 「不再提醒我」 */
  muted: boolean;
  /** 只静默了自己（到什么时候） */
  mySnoozeUntil: number | null;
  /** 只有通知（没有请 Agent 分析、没有动作）：别人可以「也提醒我」 */
  notifyOnly: boolean;
  hasAuto: boolean;
  /** 自动执行还在试运行：最近 30 次运行记录里「本来会自动执行」了几个对象（没有试运行是 null） */
  trial: { wouldAuto: number } | null;
  /** 上限（「开始自动执行」的确认框写清每次、每天最多几个） */
  limits: RuleLimits;
  /** 「开始自动执行」带上：看到的和开启的是同一版，期间别人改过就 409 */
  updatedAt: number;
  knobs: RuleKnob[];
  month: { notified: number; agentRuns: number; agentCost: number; actions: number };
  /** 今天提醒了几次（概览「管理」一行写「今天提醒 1 次」） */
  todayFired: number;
  lastRunAt: number | null;
};
export type RulesOverview = {
  rules: RuleListItem[];
  /** 「在会话里修改」打开哪个 Agent（绑定了这个本体、你能用的第一个） */
  editAgent: { id: string; name: string } | null;
};
/** 运行记录里的一次检查（GET /ontology/rules/:id/runs） */
export type RuleRunView = {
  id: string;
  at: number;
  status: RuleRunStatus;
  hits: number;
  count: number;
  objects: { oid: string; title: string }[];
  more: number;
  baseline: boolean;
  notes: BuildNote[];
  error: BuildNote | null;
  recipients: number;
  sessionId: string | null;
  reviewIds: string[];
  actions: { title: string; actionTitle: string; status: RuleActionEntry["status"]; /** 试运行：本来会自动执行 */ trial?: true }[];
  cost: number | null;
};

/** automation 会话的页头：哪条规则建的、这次为什么触发（GET /sessions/:id 的 automation） */
export type AutomationInfo = { ruleId: string; ontologyId: string; title: string; status: RuleStatus | null; canManage: boolean; why: { count: number; titles: string[]; typeTitle?: string } | null };

/** 概览「管理」里「自动规则」一行的现状：「3 条在运行 · 今天提醒 1 次」；有暂停 / 失败时提醒色写原因 */
export function rulesRowSummary(rules: Pick<RuleListItem, "status" | "todayFired" | "pausedReason" | "group">[]): { running: number; firedToday: number; problem: RuleListItem["pausedReason"]; paused: number } {
  const running = rules.filter((r) => r.status === "active" || r.status === "snoozed").length;
  // 自己手动暂停的没有原因，不算问题；检查失败、用到的东西没了、创建者离开、到期才用提醒色写原因
  const problems = rules.filter((r) => (r.status === "paused" || r.status === "expired") && !!r.pausedReason);
  return { running, firedToday: rules.reduce((n, r) => n + r.todayFired, 0), problem: problems[0]?.pausedReason ?? null, paused: rules.filter((r) => r.status === "paused" || r.status === "expired").length };
}

// ---------------------------------------------------------------- 推荐规则（模板的开场问题，第一次给 Agent 绑定本体后出现）

/** 三条推荐规则（设计 §4.1）：默认不打开，作为 Agent 的开场问题——用户点一下就是「说一句话」，Agent 调 create_rule 出确认卡 */
export const RULE_STARTERS = {
  roas: msg("rule-starter::ROAS 连续 3 天低于 1.5 时提醒负责人"),
  budget: msg("rule-starter::营销活动预算花掉 80% 时提醒负责人"),
  ungrouped: msg("rule-starter::出现没归组的新广告活动时提醒我"),
} as const;

/** 这套本体用得上的推荐规则（源文案）：要的指标、类型、关系、属性都在才给（营销模板都有；别的本体没有就不给） */
export function ruleStartersFor(def: Pick<OntologyDef, "types" | "metrics" | "links"> | null | undefined): string[] {
  if (!def) return [];
  const type = (n: string) => def.types.find((t) => t.name === n);
  const metric = (n: string) => def.metrics.some((m) => (isMetricReuse(m) ? m.reuse : m.name) === n);
  const out: string[] = [];
  if (type("campaign") && metric("platform_roas")) out.push(RULE_STARTERS.roas);
  if (type("marketing_initiative")?.properties.some((p) => p.name === "budget") && metric("spend")) out.push(RULE_STARTERS.budget);
  if (type("campaign") && def.links.some((l) => l.name === "initiative_campaigns")) out.push(RULE_STARTERS.ungrouped);
  return out;
}
