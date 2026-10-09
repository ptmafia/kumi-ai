import { post } from "@/api";
import { t } from "@/lib/i18n";
import type { CallToolResult } from "./schema";
import type { ToolConfirmRequest } from "./UiPrompts";
import type { PreviewView } from "../../../shared/cards/types";

type Outcome =
  | { status: "done"; result: CallToolResult }
  | { status: "confirm"; tool: { name: string; label: string }; args: Record<string, unknown>; preview?: PreviewView };

/**
 * 界面的 tools/call（交互卡片 §5.6）：POST /api/ui/calls。写工具第一次只拿到确认请求，由用户在 Kumi 的确认卡上允许（可改可编辑的字段）
 * 后带 confirmed 再发一次；拒绝时抛 {status: 403, code: "rejected"}，界面收到 KumiError。
 */
export async function uiToolCall(
  o: ({ appRef: string } | { mcpId: string }) & { sessionId?: string; stepId?: string },
  name: string,
  args: Record<string, unknown>,
  confirm: (req: ToolConfirmRequest) => Promise<Record<string, unknown> | null>,
): Promise<CallToolResult> {
  const body = { ...("appRef" in o ? { appRef: o.appRef } : { mcpId: o.mcpId }), ...(o.sessionId ? { sessionId: o.sessionId } : {}), ...(o.stepId ? { stepId: o.stepId } : {}), method: "tools/call" as const };
  const first = await post<Outcome>("/ui/calls", { ...body, params: { name, arguments: args } });
  if (first.status === "done") return first.result;
  const approved = await confirm({ label: first.tool.label, args: first.args, preview: first.preview });
  if (!approved) throw Object.assign(new Error(t("你拒绝了这次操作")), { status: 403, code: "rejected" });
  const second = await post<Outcome>("/ui/calls", { ...body, params: { name, arguments: approved }, confirmed: true });
  if (second.status !== "done") throw Object.assign(new Error(t("调用失败")), { status: 500 });
  return second.result;
}
