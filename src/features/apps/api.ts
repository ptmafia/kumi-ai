import { workspaceId } from "@/api";
import { locale, t } from "@/lib/i18n";
import type { ToolConfirmRequest } from "../ui-host/UiPrompts";
import type { PreviewView } from "../../../shared/cards/types";

/** 服务端要使用者确认时返回的请求（server/engine/apps/capabilities.ts 的 CapabilityConfirm） */
type CapabilityConfirm = { label: string; args: Record<string, unknown>; preview?: PreviewView; field?: string };

/**
 * 宿主桥的 invoke：POST /api/apps/:ref/invoke。非流式能力返回 JSON {value}；流式能力（agents.chat）返回 SSE：
 * data: {"chunk":…} / data: {"done":true,"value":…} / data: {"error":{status,message}}。
 * 需要使用者确认的调用（应用调系统集成的写动作）第一次返回 {confirm}：与界面 tools/call 同一流程——用 confirm 弹 Kumi 的确认卡，
 * 允许后把（可能改过的）参数放回 args[field]、带 confirmed: true 再发一次；拒绝时抛 {status: 403, code: "rejected"}，应用收到 KumiError。
 * confirmed 只由这里在用户点了「允许执行」后带上，应用（另一个源的 iframe）经宿主转发时只能给 capability 与 args。
 */
export async function invokeApp(
  ref: string,
  capability: string,
  args: unknown,
  onChunk: (c: unknown) => void,
  signal: AbortSignal,
  confirm?: (req: ToolConfirmRequest) => Promise<Record<string, unknown> | null>,
): Promise<unknown> {
  const first = await send(ref, capability, args, onChunk, signal, false);
  if (!("confirm" in first)) return first.value;
  const req = first.confirm;
  if (!confirm) throw Object.assign(new Error(t("这个操作需要你确认后才会执行")), { status: 409, code: "confirmation_required" });
  const approved = await confirm({ label: req.label, args: req.args, ...(req.preview ? { preview: req.preview } : {}) });
  if (!approved) throw Object.assign(new Error(t("你拒绝了这次操作")), { status: 403, code: "rejected" });
  const next = req.field && args && typeof args === "object" ? { ...(args as Record<string, unknown>), [req.field]: approved } : approved;
  const second = await send(ref, capability, next, onChunk, signal, true);
  if ("confirm" in second) throw Object.assign(new Error(t("调用失败")), { status: 500 });
  return second.value;
}

async function send(ref: string, capability: string, args: unknown, onChunk: (c: unknown) => void, signal: AbortSignal, confirmed: boolean): Promise<{ value: unknown } | { confirm: CapabilityConfirm }> {
  const r = await fetch(`/api/apps/${encodeURIComponent(ref)}/invoke`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-workspace-id": workspaceId, "x-locale": locale() },
    body: JSON.stringify(confirmed ? { capability, args, confirmed: true } : { capability, args }),
    signal,
  });
  if (!(r.headers.get("content-type") ?? "").includes("text/event-stream")) {
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(body.error || t("调用失败")), { status: r.status, ...(body.code ? { code: body.code } : {}), ...(body.details ? { details: body.details } : {}) });
    if (body.confirm && typeof body.confirm === "object") return { confirm: body.confirm as CapabilityConfirm };
    return { value: body.value };
  }
  const reader = r.body!.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const line = block.split("\n").find((l) => l.startsWith("data: "));
      if (!line) continue;
      const m = JSON.parse(line.slice(6)) as { chunk?: unknown; done?: boolean; value?: unknown; error?: { status: number; message: string; code?: string } };
      if (m.error) throw Object.assign(new Error(m.error.message), { status: m.error.status, ...(m.error.code ? { code: m.error.code } : {}) });
      if (m.done) return { value: m.value };
      if (m.chunk !== undefined) onChunk(m.chunk);
    }
  }
  throw Object.assign(new Error(t("应用调用中断")), { status: 502 });
}
