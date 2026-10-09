import { workspaceId } from "@/api";
import { locale, t } from "@/lib/i18n";

/**
 * 宿主桥的 invoke：POST /api/apps/:ref/invoke。非流式能力返回 JSON {value}；流式能力（agents.chat）返回 SSE：
 * data: {"chunk":…} / data: {"done":true,"value":…} / data: {"error":{status,message}}。
 */
export async function invokeApp(ref: string, capability: string, args: unknown, onChunk: (c: unknown) => void, signal: AbortSignal): Promise<unknown> {
  const r = await fetch(`/api/apps/${encodeURIComponent(ref)}/invoke`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-workspace-id": workspaceId, "x-locale": locale() },
    body: JSON.stringify({ capability, args }),
    signal,
  });
  if (!(r.headers.get("content-type") ?? "").includes("text/event-stream")) {
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(body.error || t("调用失败")), { status: r.status, ...(body.code ? { code: body.code } : {}), ...(body.details ? { details: body.details } : {}) });
    return body.value;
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
      if (m.done) return m.value;
      if (m.chunk !== undefined) onChunk(m.chunk);
    }
  }
  throw Object.assign(new Error(t("应用调用中断")), { status: 502 });
}
