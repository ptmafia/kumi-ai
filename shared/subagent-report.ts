// 后台子 Agent 做完后写回会话的说明（pi-durable 迁移恢复批 V3：call_agent 的 background: true）。
// 服务端写成 role: custom、customType = SUBAGENT_REPORT_TYPE 的可见消息（模型也看得到正文），界面按 details 显示成一张说明卡。

export const SUBAGENT_REPORT_TYPE = "kumi.subagent_report";

export type SubagentReportDetails = {
  /** 子 Agent 的名字 */
  agent: string;
  status: "completed" | "failed" | "cancelled";
  /** 子运行号 */
  runId: string;
  /** 子 Agent 的回答（完成时），或没能完成的原因 */
  text: string;
};
