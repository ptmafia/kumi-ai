/**
 * 发送失败（409 或网络错误）后重新拉取会话，按服务端的真实状态决定草稿怎么处理（修复第 1 轮 F1）：
 * - clear：输入其实已经发出去了（已落库，或网络错误但服务端已经建好了运行）——清空草稿，不再提示；
 * - keep：409 且服务端有别的在途运行——这段输入确实没发出去，草稿留着（可以插话）；
 * - restore：没有在途运行、也没落库——把输入还给输入框并提示原因。
 */
import { lastUserText } from "./runState";
import type { SessionDetail } from "./useRunStream";

export type ResyncOutcome = "clear" | "keep" | "restore";

export function resyncOutcome(detail: SessionDetail, input: string, status: number | undefined): ResyncOutcome {
  if (lastUserText(detail.messages) === input.trim()) return "clear";
  if (status === undefined && detail.session.activeRun) return "clear";
  if (status === 409 && detail.session.activeRun) return "keep";
  return "restore";
}
