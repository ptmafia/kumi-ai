// 后台子 Agent 的任务定义（恢复批 V3，上游 example 23）：call_agent 的 background: true。
//
//   kumi.subagent-anchor    锚任务：后台任务（background），一建就结束。它拥有子 Agent 的子 conversation——后台任务是边界，
//                           父运行的停止与等待到不了子 conversation，子 Agent 在父运行结束后照样做完。
//   kumi.subagent-reporter  投递任务（也是后台任务）：deliver 把子任务交给子 conversation（requestId 防重）、等它答完、收尾子运行行；
//                           report 把结果写回会话（kumi.subagent_report 说明，requestId 防重）。每个阶段结束存检查点，重启后从
//                           最后一个检查点接着做（写进 checkpoint 的结果不再重算）。
//   kumi.subagents          会话文档：call_agent 的工具任务号 → 它建的子 conversation / 投递任务 / 子运行号（call_agent 重跑时找回，不再建一份）。
//
// 任务的实际工作在 subagent.ts（这里动态 import，避免与 kumi-run.ts 循环引用）。
import { defineDoc, defineExtension, defineTask, type Extension, type TaskId } from "@earendil-works/pi-durable";

/** 投递任务的输入：子运行要的 Kumi 上下文（重启后据此重建运行登记） */
export type ReporterInput = {
  workspaceId: string;
  /** 发起人（按他的权限编译子 Agent 的工具、计量记在他名下） */
  userId: string;
  sessionId: string;
  parentRunId: string;
  agentId: string;
  childRunId: string;
  conversationId: number;
  input: string;
  /** 父运行的委派链（子 Agent 再委派时的环检测 / 深度） */
  chain: string[];
  depth: number;
  locale?: string;
  timeZone?: string;
};

/** report 阶段的检查点：deliver 定下的结果 */
export type ReportCheckpoint = { phase: "report"; status: "completed" | "failed" | "cancelled"; agent: string; text: string };
type ReporterState = { phase: "deliver" } | ReportCheckpoint;

export const SubagentAnchor = defineTask<null, { phase: "done" }, null>({
  name: "kumi.subagent-anchor",
  version: 1,
  initial: () => ({ phase: "done" }),
  phases: {
    done: (_anchor, runtime, context) => runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), context),
  },
  abort: (_anchor, runtime, context) => runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});

export const SubagentReporter = defineTask<ReporterInput, ReporterState, null>({
  name: "kumi.subagent-reporter",
  version: 1,
  initial: () => ({ phase: "deliver" }),
  phases: {
    deliver: async (task, runtime, context) => {
      const { deliverBackground } = await import("./subagent.ts");
      const r = await deliverBackground(task.input, String(task.id), runtime, context);
      await runtime.commit(() => ({ status: "running", checkpoint: { phase: "report", ...r } }), context);
    },
    report: async (task, runtime, context) => {
      const { writeBackgroundReport } = await import("./subagent.ts");
      await writeBackgroundReport(task.input, task.state.checkpoint as ReportCheckpoint, String(task.id));
      await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), context);
    },
  },
  abort: async (task, runtime, context) => {
    const { abortBackground } = await import("./subagent.ts");
    await abortBackground(task.input).catch(() => undefined);
    await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context);
  },
});

/** call_agent 的工具任务号 → 后台子 Agent（call_agent 重跑时找回同一个） */
export const KumiSubagentsDoc = defineDoc<{ byTask: Record<string, { conversationId: number; reporter: string; childRunId: string }> }>({
  kind: "kumi.subagents",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ byTask: {} }),
  // 只记增量（1.1 时没写即不写基线；1.4 起必须显式给出）
  checkpointWhen: () => false,
});

export function subagentTasksExtension(): Extension {
  return defineExtension({ name: "kumi-subagent-tasks", tasks: [SubagentAnchor, SubagentReporter] });
}

export type { TaskId };
