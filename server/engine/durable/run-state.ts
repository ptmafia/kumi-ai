// durable 轨道（KUMI_RUNTIME=durable）下「这个会话当前的 Kumi 运行」登记（迁移计划 §5.2 R3 / R6）。
//
// 一个 Kumi 会话 = 一个 Harness（host.ts），扩展（钩子、section）按会话构造一次、被多次运行复用。钩子拿到的只有
// HookApi（conversationId / taskId），没有 Kumi 的运行号；会话级互斥（sessions.activeRun）保证同一会话同一时刻只有一次
// 顶层运行，所以按 sessionId 登记「当前运行号」就够：wiring 在 submit 之前登记、运行收尾时注销，钩子 / section 用
// currentRun(sessionId) 取运行注册表（run-context.ts）里的整份记录（ctx、agent、tc、guard、meter…）。
import { runOf, type RunRecord } from "../run-context.ts";
import { ASK_REMINDERS, TOOL_REMINDERS } from "../../../shared/run-guard.ts";

const active = new Map<string, string>();

/** 运行开始（submit 之前）登记；返回注销函数（只删自己那次登记） */
export function setActiveRun(sessionId: string, runId: string): () => void {
  active.set(sessionId, runId);
  return () => {
    if (active.get(sessionId) === runId) active.delete(sessionId);
  };
}

export function activeRunId(sessionId: string): string | undefined {
  return active.get(sessionId);
}

/** 这个会话当前运行的登记（没有在跑 / 已收尾时为 undefined） */
export function currentRun(sessionId: string): RunRecord | undefined {
  const id = active.get(sessionId);
  return id ? runOf(id) : undefined;
}

/** 是否走 durable 运行时（本批的双轨开关，收尾批删除） */
export function durableRuntime(): boolean {
  return process.env.KUMI_RUNTIME === "durable";
}

/** onYield 续一轮写进记录的是一条普通用户消息；正文是运行保护固定的提醒文字，读路径 / 事件按它隐藏 */
const NUDGE_TEXTS = new Set<string>(
  [...Object.values(ASK_REMINDERS), ...Object.values(TOOL_REMINDERS).flatMap((x) => Object.values(x))].map((t) => String(t).trim()),
);

/** 这条用户消息是不是运行保护补的隐藏提醒（会话里不显示） */
export function isNudgeText(text: string | undefined | null): boolean {
  return !!text && NUDGE_TEXTS.has(text.trim());
}
