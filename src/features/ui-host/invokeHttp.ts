// 能力调用的 HTTP 往返（发布后的应用 POST /api/apps/:ref/invoke 与预览 POST /api/apps/preview/invoke 共用）。
// 非流式能力返回 JSON {value}；需要使用者确认时返回 {confirm}；流式能力（agents.chat）返回 SSE：
// data: {"chunk":…} / data: {"done":true,"value":…} / data: {"error":{status,message}}。
// 不用 @/ 别名、不依赖界面库：tests/app-preview-sdk.test.ts 用 esbuild 把预览宿主单独打包进真实浏览器。
import type { PreviewView } from "../../../shared/cards/types";

/** 服务端要使用者确认时返回的请求（server/engine/apps/capabilities.ts 的 CapabilityConfirm） */
export type CapabilityConfirm = { label: string; args: Record<string, unknown>; preview?: PreviewView; field?: string };

export type InvokeError = Error & { status: number; code?: string; details?: unknown };
const err = (message: string, status: number, code?: string, details?: unknown): InvokeError =>
  Object.assign(new Error(message), { status, ...(code ? { code } : {}), ...(details !== undefined ? { details } : {}) });

export async function postInvoke(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  onChunk: (c: unknown) => void,
  signal: AbortSignal,
  text: { failed: string; interrupted: string },
  fetcher: typeof fetch = fetch,
): Promise<{ value: unknown } | { confirm: CapabilityConfirm }> {
  const r = await fetcher(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body), signal });
  if (!(r.headers.get("content-type") ?? "").includes("text/event-stream")) {
    const b = await r.json().catch(() => ({}));
    if (!r.ok) throw err(b.error || text.failed, r.status, b.code, b.details);
    if (b.confirm && typeof b.confirm === "object") return { confirm: b.confirm as CapabilityConfirm };
    return { value: b.value };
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
      if (m.error) throw err(m.error.message, m.error.status, m.error.code);
      if (m.done) return { value: m.value };
      if (m.chunk !== undefined) onChunk(m.chunk);
    }
  }
  throw err(text.interrupted, 502);
}

/** 使用者确认：允许后返回（可能改过的）参数，拒绝返回 null */
export type ConfirmFn = (req: { label: string; args: Record<string, unknown>; preview?: PreviewView }) => Promise<Record<string, unknown> | null>;

/**
 * 发一次调用；要确认时用 confirm 弹 Kumi 的确认卡，允许后把参数放回 args[field]、带 confirmed: true 再发；拒绝时抛 403 rejected。
 * send(args, confirmed) 负责真正的请求（发布后与预览的地址、请求体不同）。
 */
export async function invokeWithConfirm(
  send: (args: unknown, confirmed: boolean) => Promise<{ value: unknown } | { confirm: CapabilityConfirm }>,
  args: unknown,
  confirm: ConfirmFn | undefined,
  text: { needConfirm: string; rejected: string; failed: string },
): Promise<unknown> {
  const first = await send(args, false);
  if (!("confirm" in first)) return first.value;
  const req = first.confirm;
  if (!confirm) throw err(text.needConfirm, 409, "confirmation_required");
  const approved = await confirm({ label: req.label, args: req.args, ...(req.preview ? { preview: req.preview } : {}) });
  if (!approved) throw err(text.rejected, 403, "rejected");
  const next = req.field && args && typeof args === "object" ? { ...(args as Record<string, unknown>), [req.field]: approved } : approved;
  const second = await send(next, true);
  if ("confirm" in second) throw err(text.failed, 500);
  return second.value;
}
