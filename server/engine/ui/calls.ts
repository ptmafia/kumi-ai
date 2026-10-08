// 界面发起的 tools/call（交互卡片 §5.6）：应用页、会话里的工具界面经宿主转到 POST /api/ui/calls，在服务端重新校验、以当前用户执行、审计。
//
// - 只能调本应用 manifest 里的工具（含 visibility: ["app"] 的）；应用已安装、可用；参数按工具的 schema 校验。
// - 带会话时（会话里的工具界面）：要能编辑这个会话，会话的 Agent 仍开着这个应用的工具。
// - 写工具（effect: write 或 approval: true）：没确认时只返回 {status:"confirm"}（带预览，不执行），由 Kumi 页面弹同一个确认卡；
//   用户确认后页面带 confirmed: true 再发一次才执行。界面（另一个源的 iframe）碰不到这个接口：没有 Kumi 的 Cookie，跨源请求也会被拒。
// - 审计 ui.tool_call：viewKind、来源、会话、步骤、方法、工具、是否确认、成败。
import { validateToolArguments } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { z } from "zod";
import { audit, fail, ownSession, parse, type Context } from "../../store";
import { appsWithToolsFor, getInstall, loadApp, type AppRef } from "../apps/installs";
import { callAppTool, toCallToolResult, type CallToolResult } from "../apps/app-tools";
import { takeRate } from "../apps/capabilities";
import { appToolPreview } from "../cards/preview";
import type { PreviewView } from "../../../shared/cards/types.ts";

export const uiCallSchema = z
  .object({
    appRef: z.string().regex(/^(res|store):[A-Za-z0-9_-]{1,100}$/),
    sessionId: z.string().min(1).max(100).optional(),
    stepId: z.string().min(1).max(200).optional(),
    method: z.literal("tools/call"),
    params: z.object({ name: z.string().min(1).max(40), arguments: z.record(z.unknown()).optional() }).strict(),
    /** 用户已在 Kumi 的确认卡上点了「允许执行」 */
    confirmed: z.boolean().optional(),
  })
  .strict();
export type UiCall = z.infer<typeof uiCallSchema>;

export type UiCallOutcome =
  | { status: "done"; result: CallToolResult }
  | { status: "confirm"; tool: { name: string; label: string; effect: "read" | "write" }; args: Record<string, unknown>; preview?: PreviewView };

export async function uiToolCall(ctx: Context, raw: unknown, signal?: AbortSignal): Promise<UiCallOutcome> {
  const b = parse(uiCallSchema, raw);
  const ref = b.appRef as AppRef;
  const app = await loadApp(ctx, ref);
  if (!app.available) fail(403, app.unavailableReason!);
  const install = await getInstall(ctx, ref);
  if (!install.installed) fail(403, "还没有安装这个应用");
  const tool = app.manifest.tools.find((t) => t.name === b.params.name);
  if (!tool) fail(404, "应用没有声明工具 {tool}", { tool: b.params.name });
  if (b.sessionId) {
    // 会话里的工具界面：对会话有编辑权限，会话的 Agent 仍开着这个应用的工具
    const s = await ownSession(ctx, b.sessionId, "edit");
    if (!(await appsWithToolsFor(ctx, s.agentId)).some((x) => x.app.ref === ref)) fail(403, "这个会话的 Agent 已经不能用这个应用的工具");
  }
  takeRate(`${ref}\0${ctx.workspaceId}\0${ctx.userId}`);
  const args = (b.params.arguments ?? {}) as Record<string, unknown>;
  try {
    validateToolArguments({ name: tool!.name, description: "", parameters: Type.Unsafe(tool!.parameters as any) } as any, { type: "toolCall", id: "ui", name: tool!.name, arguments: args } as any);
  } catch (e) {
    fail(400, "参数不符合工具「{tool}」的要求：{reason}", { tool: tool!.name, reason: (e instanceof Error ? e.message : String(e)).slice(0, 500) });
  }
  const base = { viewKind: "app", appRef: ref, sessionId: b.sessionId ?? null, stepId: b.stepId ?? null, method: b.method, tool: tool!.name };
  const needsConfirm = tool!.effect === "write" || tool!.approval === true;
  if (needsConfirm && !b.confirmed) {
    const preview = tool!.preview ? await appToolPreview(ctx, app, install, tool!.name, args) : undefined;
    return { status: "confirm", tool: { name: tool!.name, label: `${app.name} · ${tool!.description}`, effect: tool!.effect }, args, ...(preview ? { preview } : {}) };
  }
  try {
    const result = toCallToolResult(await callAppTool(ctx, app, install, tool!.name, args, signal));
    await audit(ctx, "ui.tool_call", ref, { ...base, confirmed: needsConfirm, ok: !result.isError });
    return { status: "done", result };
  } catch (e) {
    await audit(ctx, "ui.tool_call", ref, { ...base, confirmed: needsConfirm, ok: false, error: String((e as Error)?.message ?? e).slice(0, 200) });
    throw e;
  }
}
