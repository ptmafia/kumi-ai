// 线上质量把关的类型（设计 §3.7；server/engine/quality/pipeline.ts）。只放类型，检查模块与 loop-guard 都从这里引用，彼此不互相 import。
import type { RunRecord } from "../run-context";
import type { LoopGuardState } from "../loop-guard.ts";

/** 补一轮隐藏提醒的种类（runs.guard.toolNudged / askNudged 记的就是它） */
export type NudgeKind = "ask" | "intent" | "swallowed" | "confirm" | "grounding" | "copyRule" | "count" | "fetch" | "markup" | "cardText" | "leak" | "total" | "phantomCard" | "confirmedCard" | "ungrounded";
/** 要补的那一轮：种类、给模型的提醒正文（已带用户原话）、是哪项检查发现的 */
export type AskNudge = { kind: NudgeKind; content: string; check?: string };

export type Msg = { role?: string; content?: unknown; stopReason?: string; usage?: { output?: number; reasoning?: number } };

/** 一项检查看到的东西：这次运行、运行保护状态、最后一条回答 */
export type QualityInput = {
  rec: RunRecord;
  st: LoopGuardState;
  /** 最后一条助手消息 */
  last: Msg;
  /** 最后一条助手消息的文字 */
  text: string;
  /** 这次回答的整段文字（最后一次取数之后、夹着出卡片的几段 + text） */
  answer: string;
  /** 用户这次的问题 */
  question?: string;
  /** 这次运行可用的工具 */
  tools: Set<string>;
  /** 能不能再补一轮（评估运行、已取消的不能） */
  wrapUp: boolean;
};

/** 检查发现的问题：补哪种提醒、提醒正文（不含语言锚，管线统一加）、记进 span 的几个短字段（不含用户原文） */
export type Finding = { kind: NudgeKind; content: string; detail?: Record<string, string | number | boolean> };

/**
 * 动作：resend = 请模型重发调用；nudge = 提醒去做说了要做的事；rewrite = 重写整段回答；log = 只记录。
 * 前三种共用「每次运行一次」的补轮机会（正文数字另有一次，见 pipeline.ts）。
 */
export type Severity = "resend" | "nudge" | "rewrite" | "log";

/** 确定性的一项检查（结构信号或规则快路）：同步，命中即确定 */
export type QualityCheck = {
  /** 稳定的标识：span kumi.quality.<id>、管理端统计的行 */
  id: string;
  severity: Severity;
  /** structure = 看运行记录的结构；rule = 确定性核对或规则快路（规则只认「命中即确定」的写法） */
  via: "structure" | "rule";
  /** 要能再补一轮才查（结构类的 markup / swallowed 不受限：重发调用不算收尾） */
  needsWrapUp: boolean;
  run(x: QualityInput): Finding | null;
};
