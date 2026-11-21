// 外部内容（安全复审 H / I3）：一次运行里读到过工作空间之外来的内容后，记忆写入改为要确认。
// 外部内容 = 别人能控制、可能夹带指令的文字：MCP 工具结果、系统集成动作的返回（int_）、HTTP 自定义工具、沙箱里的命令输出与读到的文件
// （bash / read）、上传的附件（read_attachment、这条消息带的附件）、试调系统集成（test_integration）、子 Agent 的结果（它读到的
// 也算到父运行上）、帮助中心的页面（read_help，server/engine/read-help.ts 登记进 tc.externalTools）、
// 联网调研的搜索结果与网页（web_search / web_fetch，server/engine/web-tools.ts 同样登记进 tc.externalTools）。本体指标 / 对象查询（compute_metric、query_objects）返回的是按定义算出的结构化数，不算。
import { runOf } from "./run-context.ts";
import type { ToolContext } from "./tools.ts";

const SANDBOX_OUTPUT = new Set(["bash", "read"]);
const UPLOAD_READERS = new Set(["read_attachment", "test_integration"]);

/** 这个工具的结果算不算外部内容 */
export function isExternalContentTool(tc: Pick<ToolContext, "externalTools"> | undefined, name: string): boolean {
  return name.startsWith("mcp_") || name.startsWith("int_") || SANDBOX_OUTPUT.has(name) || UPLOAD_READERS.has(name) || !!tc?.externalTools?.has(name);
}

/** 记下这次运行（以及它的各级父运行）读到过外部内容 */
export function markExternalSeen(runId: string): void {
  const seen = new Set<string>();
  for (let id: string | undefined = runId; id && !seen.has(id); id = runOf(id)?.parentRunId) {
    seen.add(id);
    const rec = runOf(id);
    if (rec) rec.tc.externalSeen = true;
  }
}
