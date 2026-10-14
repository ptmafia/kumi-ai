/**
 * 临时子任务（run_subtasks，docs/ui-patterns.md「工作卡片 · 同时做几件事」）：把「同时做 N 件事」这一步下面挂上每件子任务一行（伪步骤），
 * 每行再挂它自己的步骤。纯函数，model.ts 的 buildTurns 调用。
 *
 * 每件的状态按这个先后取：工具结果的 details.subtasks（做完以后最全：状态、用时、用量、没做成的原因）→ 本页面实时收到的
 * subagent_started / subagent_finished（LiveState.subtasks）→ 会话详情的 subRuns（刷新后、运行中）→ 都没有时：运行中写「排队中」，否则「未完成」。
 * 每行下面的步骤：刷新后用 subRuns 的转录（按子运行号）；运行中用转发到顶层的工具事件（名字前缀子任务标题「Meta 上周表现 · …」）。
 * 确认卡：名字前缀子任务标题的那件标成「等待你确认」，「同时做 N 件事」这一步也是。
 */
import type { SubRun } from "../../../shared/types";
import { isSubtaskDetails, SUBTASK_STEP_TOOL, SUBTASK_TOOL, subtaskTitles, type SubtaskDetails, type SubtaskInfo } from "../../../shared/subtasks";
import type { LiveSubtask, LiveTool, PendingApproval, Step, StepStatus } from "./types";
import { t } from "@/lib/i18n";

/** 伪步骤上带的信息（WorkCard 的子任务详情读它） */
export type SubtaskStepDetails = { subtask: Pick<SubtaskInfo, "goal" | "status" | "error" | "usage" | "denied"> };

export const isSubtaskStep = (s: Pick<Step, "toolName">): boolean => s.toolName === SUBTASK_STEP_TOOL;

const STATUS: Record<SubtaskInfo["status"], StepStatus> = { running: "running", queued: "running", completed: "done", failed: "error", cancelled: "stopped", skipped: "stopped" };

/** 「同时做 N 件事」下面的降级说明（名额不够按顺序做、预算到了、一件都没开始）；没有降级时 null */
export function subtaskDegradedText(d: Pick<SubtaskDetails, "degraded" | "parallel"> | null | undefined): string | null {
  switch (d?.degraded) {
    case "serial":
      return d.parallel <= 1 ? t("同时在跑的任务较多，这几件按顺序做了") : t("同时在跑的任务较多，一次只做了 {n} 件", { n: d.parallel });
    case "budget":
      return t("这一批用量到了上限，后面的没有开始，Kumi 会自己接着做");
    case "busy":
      return t("同时在跑的任务太多，这几件没有开始，Kumi 会自己按顺序做");
    default:
      return null;
  }
}

/** 一件子任务没做成 / 没开始的原因（服务端写的是给模型的中文原因，界面按状态给人话） */
export function subtaskReasonText(s: Pick<SubtaskInfo, "status" | "error">): string | null {
  if (s.status === "skipped") return /用量/.test(s.error ?? "") ? t("用量到了上限，没有开始") : /停止/.test(s.error ?? "") ? t("运行已停止，没有开始") : t("没有空闲名额，没有开始");
  if (s.status === "cancelled") return /用量/.test(s.error ?? "") ? t("用量到了上限，停下了") : /用时/.test(s.error ?? "") ? t("用时到了上限，停下了") : t("已停止");
  if (s.status === "failed") return t("没做成");
  return null;
}

type Ctx = {
  running: boolean;
  tools: Record<string, LiveTool>;
  subtasks?: Record<string, LiveSubtask>;
  subRuns?: SubRun[];
  approvals: readonly PendingApproval[];
  /** 子运行转录里的全部步骤（model.ts 递归 buildTurns） */
  childSteps: (sub: SubRun) => Step[];
  /** 转发来的一个工具事件 → 子步骤 */
  forwardedStep: (tool: LiveTool, childName: string) => Step | null;
};

/** 给「同时做 N 件事」这一步挂上每件子任务（就地改 step.children 与状态） */
export function attachSubtasks(step: Step, c: Ctx): void {
  if (step.toolName !== SUBTASK_TOOL) return;
  const raw = Array.isArray(step.args.tasks) ? (step.args.tasks as { title?: unknown; goal?: unknown }[]) : [];
  const details = isSubtaskDetails(step.details) ? step.details : null;
  const titles = details ? details.subtasks.map((x) => x.title) : subtaskTitles(raw.map((x) => x?.title));
  const live = Object.values(c.subtasks ?? {}).filter((x) => x.callId === step.id);
  const subs = (c.subRuns ?? []).filter((x) => x.parentToolCallId === step.id);
  const stepRunning = step.status === "running" || step.status === "awaiting";
  const children: Step[] = titles.map((title, i) => {
    const info = details?.subtasks[i];
    const lv = live.find((x) => x.index === i) ?? live.find((x) => x.title === title);
    const runId = info?.runId ?? lv?.runId;
    const sub = (runId ? subs.find((x) => x.runId === runId) : undefined) ?? subs.find((x) => x.agentName === title);
    const goal = info?.goal ?? String(raw[i]?.goal ?? "");
    let status: StepStatus;
    let queued = false;
    let durationMs: number | undefined;
    if (info) {
      status = STATUS[info.status];
      queued = info.status === "queued" && stepRunning;
      durationMs = info.durationMs;
    } else if (lv) {
      status = lv.status === "running" ? "running" : lv.status === "completed" ? "done" : lv.status === "failed" ? "error" : "stopped";
      durationMs = lv.durationMs;
    } else if (sub) {
      status = sub.status === "completed" ? "done" : sub.status === "failed" ? "error" : sub.status === "running" || sub.status === "awaiting_approval" ? "running" : "stopped";
      if (sub.startedAt && sub.finishedAt) durationMs = Math.max(0, sub.finishedAt - sub.startedAt);
    } else {
      status = stepRunning ? "running" : "stopped";
      queued = stepRunning;
    }
    // 运行已经结束、这件还写着进行中（实时事件没赶上）：按未完成
    if (!c.running && status === "running") status = "stopped";
    const own = sub ? c.childSteps(sub) : [];
    if (!own.length) {
      const prefix = title + " · ";
      for (const tool of Object.values(c.tools)) {
        if (!tool.name.startsWith(prefix)) continue;
        const child = c.forwardedStep(tool, tool.name.slice(prefix.length));
        if (child) own.push(child);
      }
    }
    // 这件里有确认卡在等：这一行、子步骤都写「等待你确认」
    const waiting = c.running && c.approvals.some((a) => a.name.startsWith(title + " · "));
    if (waiting) {
      status = "awaiting";
      const target = own.find((x) => x.status === "running");
      if (target) target.status = "awaiting";
    }
    const reason = info ? subtaskReasonText(info) : null;
    const s: Step = {
      id: `${step.id}#${i}`,
      kind: "subagent",
      kindLabel: t("kind::子任务"),
      name: title,
      toolName: SUBTASK_STEP_TOOL,
      args: { goal },
      argsSummary: "",
      status,
      ...(durationMs !== undefined ? { durationMs } : {}),
      ...(queued && !waiting ? { queued: true } : {}),
      ...(reason ? { result: reason } : {}),
      details: { subtask: { goal, status: info?.status ?? (queued ? "queued" : status === "done" ? "completed" : "running"), ...(info?.error ? { error: info.error } : {}), ...(info?.usage ? { usage: info.usage } : {}), ...(info?.denied ? { denied: info.denied } : {}) } } satisfies SubtaskStepDetails,
      children: own,
    };
    return s;
  });
  step.children = children;
  if (c.running && children.some((x) => x.status === "awaiting") && step.status === "running") step.status = "awaiting";
}

/** 「同时做 N 件事」的步骤名：件数、做完以后按实际同时做了几件 */
export function subtaskStepName(n: number): string {
  return n === 1 ? t("同时做 1 件事") : t("同时做 {n} 件事", { n });
}
