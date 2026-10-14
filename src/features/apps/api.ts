import { post, workspaceId } from "@/api";
import type { AppDetail } from "../../../shared/types";
import { locale, t } from "@/lib/i18n";
import type { ToolConfirmRequest } from "../ui-host/UiPrompts";
import { invokeWithConfirm, postInvoke } from "../ui-host/invokeHttp";

/**
 * 宿主桥的 invoke：POST /api/apps/:ref/invoke。非流式能力返回 JSON {value}；流式能力（agents.chat）返回 SSE：
 * data: {"chunk":…} / data: {"done":true,"value":…} / data: {"error":{status,message}}。
 * 需要使用者确认的调用（应用调系统集成的写动作）第一次返回 {confirm}：与界面 tools/call 同一流程——用 confirm 弹 Kumi 的确认卡，
 * 允许后把（可能改过的）参数放回 args[field]、带 confirmed: true 再发一次；拒绝时抛 {status: 403, code: "rejected"}，应用收到 KumiError。
 * confirmed 只由这里在用户点了「允许执行」后带上，应用（另一个源的 iframe）经宿主转发时只能给 capability 与 args。
 * 发布前的预览走 src/features/ui-host/previewHost.ts（同一套往返与确认，换成预览令牌）。
 */
export async function invokeApp(
  ref: string,
  capability: string,
  args: unknown,
  onChunk: (c: unknown) => void,
  signal: AbortSignal,
  confirm?: (req: ToolConfirmRequest) => Promise<Record<string, unknown> | null>,
): Promise<unknown> {
  const text = { failed: t("调用失败"), interrupted: t("应用调用中断") };
  return invokeWithConfirm(
    (a, confirmed) =>
      postInvoke(
        `/api/apps/${encodeURIComponent(ref)}/invoke`,
        { "x-workspace-id": workspaceId, "x-locale": locale() },
        confirmed ? { capability, args: a, confirmed: true } : { capability, args: a },
        onChunk,
        signal,
        text,
      ),
    args,
    confirm,
    { needConfirm: t("这个操作需要你确认后才会执行"), rejected: t("你拒绝了这次操作"), failed: t("调用失败") },
  );
}

/** 缺权限的一键处理（MissingPermissionBar）：授予已申请的，或补上申请并授予自己；返回最新的应用详情 */
export const fixAppPermission = (ref: string, scope: string) => post<AppDetail>(`/apps/${encodeURIComponent(ref)}/permissions`, { scope });
