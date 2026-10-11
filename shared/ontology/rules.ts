/**
 * 自动规则（P1 N5–N7，设计 §4；计划 §A.5）：挂在本体下的运行时记录（onto_rules），不进定义、不出版本。
 * 「当……时（when），做……（then）」；按 check 定时检查（默认每天 9:00，本体时区）。
 * P1-0 只放类型与常量；ruleSentence 由 N7 实现（N5 先用）。
 */
import type { Locale } from "../i18n/index.ts";
import type { BuildNote } from "./build/profile.ts";
import type { Period } from "./time.ts";
import type { OntologyDef } from "./types.ts";

export type RuleOp = ">" | ">=" | "<" | "<=";
export type RuleWhen =
  /** 对象进入 / 离开一个分群 */
  | { segment: string; on: "enter" | "leave" }
  /** 指标越过阈值；of = 按哪个类型逐个看（空 = 整体） */
  | { metric: { name: string; period: Period; filters?: Record<string, unknown>; segment?: string; op: RuleOp; value: number; of?: string } }
  /** 某类对象满足表达式 */
  | { where: string; type: string }
  /** 使用缺口攒够了（E1 的事件来源） */
  | { gap: { min: number } };
export type RuleThen =
  /** owner / creator / ontology_owner / 成员 id */
  | { notify: ("owner" | "creator" | "ontology_owner" | string)[] }
  /** 请 Agent 分析 */
  | { agent: string; ask: string }
  /** 执行动作：prepare = 准备好等人确认；auto = 自动执行（四个条件同时满足才允许，90 天到期） */
  | { action: string; mode: "prepare" | "auto"; params?: Record<string, unknown> };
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
/** 同一规则 1 小时内的通知合并 */
export const RULE_NOTIFY_MERGE_MS = 3_600_000;
export const RULE_NOTIFY_LIST_MAX = 20;
export const RULE_PREPARED_TTL_MS = 24 * 3_600_000;
export const RULE_AGENT_MAX_TURNS = 20;
export const RULE_AGENT_TIMEOUT_MS = 10 * 60_000;
export const RULE_RUNS_KEEP = 30;
export const RULE_BACKTEST_DAYS = 30;
export const RULE_TICK_MINUTES = 15;
/** 环境变量（.env.example 写明）：每个工作空间每天最多请 Agent 分析几次、最多检查几次 */
export const RULE_ENV = { agentRunsPerDay: "ONTOLOGY_RULE_AGENT_RUNS_PER_DAY", checksPerDay: "ONTOLOGY_RULE_CHECKS_PER_DAY" } as const;
export const RULE_ENV_DEFAULTS = { agentRunsPerDay: 20, checksPerDay: 200 } as const;

/** 句子函数要用的定义（本体自己的定义 + 场景时的核心定义）；N1 把句子函数挪到 shared/ontology/readable.ts 后可以换成那边的目录类型 */
export type ReadableCatalog = { def: OntologyDef; core: OntologyDef | null };

/** 规则的一句话：「当『ROAS（平台口径）』连续 3 天低于 1.5 时，通知活动负责人」。N7 实现。 */
export function ruleSentence(_r: RuleDraft, _rt: ReadableCatalog, _locale: Locale): string {
  throw new Error("ruleSentence is not implemented yet (ontology P1 task N7)");
}

// ---------------------------------------------------------------- N5：检查、运行记录、通知的数据形状

/** 暂停原因：句子（三语按 message 翻译）+ 一步就能完成的下一步（沿用 P0 数据状态的 next：去连接 / 去填写 / 重新授权 / 让集成构建助手补上） */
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
  /** 最多 RULE_NOTIFY_LIST_MAX 个 */
  items: { oid: string; title: string }[];
  /** N6：有 Agent 分析 / 准备动作时的会话（只给创建者的那条带：会话是创建者的） */
  sessionId?: string;
  /** N6：这次除了通知还做了什么（只给创建者的那条带）；expired = 准备的动作过期了、没有执行 */
  response?: RuleNoticeResponse;
};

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
};
/** 运行记录里的「请 Agent 分析」：哪个运行、哪个 Agent（费用从 runs.cost 汇总到 onto_rule_runs.cost） */
export type RuleAnalysisEntry = { analysis: { runId: string; agentId: string } };
export type RuleRunAction = RuleActionEntry | RuleAnalysisEntry;
export const isRuleActionEntry = (x: unknown): x is RuleActionEntry => !!x && typeof x === "object" && typeof (x as RuleActionEntry).oid === "string" && typeof (x as RuleActionEntry).status === "string";

/** 自动规则写进 automation 会话的说明（role: custom, display: true）；details 带撤回要用的信息 */
export const RULE_NOTE_TYPE = "kumi.rule_note";
export type RuleNoteDetails = { ruleId: string; runId: string; /** 自动执行了、可以撤回的对象 */ undo?: { oid: string; title: string; actionTitle: string }[] };
