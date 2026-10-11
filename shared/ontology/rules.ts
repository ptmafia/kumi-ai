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
