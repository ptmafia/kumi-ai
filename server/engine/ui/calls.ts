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
import { audit, fail, ownSession, parse, resource, type Context } from "../../store";
import { appsWithToolsFor, getInstall, loadApp, type AppRef } from "../apps/installs";
import { callAppTool, toCallToolResult, type CallToolResult } from "../apps/app-tools";
import { takeRate } from "../apps/capabilities";
import { appToolPreview } from "../cards/preview";
import type { PreviewView } from "../../../shared/cards/types.ts";

export const uiCallSchema = z
  .object({
    /** Kumi 应用的界面 */
    appRef: z.string().regex(/^(res|store):[A-Za-z0-9_-]{1,100}$/).optional(),
    /** 外部 MCP 的界面（交互卡片 §5.7）：必须带会话 */
    mcpId: z.string().min(1).max(100).optional(),
    sessionId: z.string().min(1).max(100).optional(),
    stepId: z.string().min(1).max(200).optional(),
    method: z.literal("tools/call"),
    params: z.object({ name: z.string().min(1).max(200), arguments: z.record(z.unknown()).optional() }).strict(),
    /** 用户已在 Kumi 的确认卡上点了「允许执行」 */
    confirmed: z.boolean().optional(),
  })
  .strict()
  .refine((v) => !!v.appRef !== !!v.mcpId, { message: "appRef 与 mcpId 只能给一个" });
export type UiCall = z.infer<typeof uiCallSchema>;

export type UiCallOutcome =
  | { status: "done"; result: CallToolResult }
  | { status: "confirm"; tool: { name: string; label: string; effect: "read" | "write" }; args: Record<string, unknown>; preview?: PreviewView };

export async function uiToolCall(ctx: Context, raw: unknown, signal?: AbortSignal): Promise<UiCallOutcome> {
  const b = parse(uiCallSchema, raw);
  if (b.mcpId) return mcpUiToolCall(ctx, b as UiCall & { mcpId: string }, signal);
  const ref = b.appRef as AppRef;
  const app = await loadApp(ctx, ref);
  if (!app.available) fail(403, app.unavailableReason!);
  const install = await getInstall(ctx, ref);
  if (!install.installed) fail(403, "还没有安装这个应用");
  if (b.params.name.length > 40) fail(404, "应用没有声明工具 {tool}", { tool: b.params.name.slice(0, 40) });
  const tool = app.manifest.tools.find((t) => t.name === b.params.name);
  if (!tool) fail(404, "应用没有声明工具 {tool}", { tool: b.params.name });
  if (b.sessionId) {
    // 会话里的工具界面：对会话有编辑权限，会话的 Agent 仍开着这个应用的工具
    const s = await ownSession(ctx, b.sessionId, "edit");
    if (!(await appsWithToolsFor(ctx, s.agentId)).some((x) => x.app.ref === ref)) fail(403, "这个会话的 Agent 已经不能用这个应用的工具");
  }
  await takeRate(`${ref}\0${ctx.workspaceId}\0${ctx.userId}`);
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

/**
 * 外部 MCP 界面的 tools/call（交互卡片 §5.6）：必须带会话（对会话有编辑权限、会话的 Agent 仍绑着这个 MCP、资源仍开着界面）；
 * 只能调这个 MCP 资源已启用的工具（含只给界面用的）；资源要求确认、或工具没有 readOnlyHint 时先确认；以当前用户、用这个资源的连接执行；审计 ui.tool_call。
 */
async function mcpUiToolCall(ctx: Context, b: UiCall & { mcpId: string }, signal?: AbortSignal): Promise<UiCallOutcome> {
  if (!b.sessionId) fail(400, "外部界面的调用必须在会话里");
  const s = await ownSession(ctx, b.sessionId!, "edit");
  const r = await resource(ctx, b.mcpId, "mcp");
  const agent = (await resource(ctx, s.agentId, "agent")).data as { mcpIds?: string[] };
  if (!r.data.uiEnabled || !(agent.mcpIds ?? []).includes(r.id)) fail(403, "这个会话的 Agent 已经不能用这个 MCP 服务的界面");
  if (!(r.data.enabledTools ?? []).includes(b.params.name)) fail(403, "MCP 服务「{name}」没有启用工具 {tool}", { name: r.name, tool: b.params.name });
  const args = (b.params.arguments ?? {}) as Record<string, unknown>;
  const base = { viewKind: "mcp", mcpId: r.id, sessionId: s.id, stepId: b.stepId ?? null, method: b.method, tool: b.params.name };
  const { connectMcp } = await import("../../mcp");
  const conn = await connectMcp(ctx, r.id, signal);
  try {
    const t = conn.tools.find((x: { name: string }) => x.name === b.params.name);
    if (!t) fail(404, "MCP 服务「{name}」现在没有工具 {tool}", { name: r.name, tool: b.params.name });
    const needsConfirm = r.data.approval === true || !t.annotations?.readOnlyHint;
    if (needsConfirm && !b.confirmed) return { status: "confirm", tool: { name: t.name, label: `${r.name} · ${t.description || t.name}`, effect: t.annotations?.readOnlyHint ? "read" : "write" }, args };
    try {
      const result = toCallToolResult(await conn.callTool({ name: t.name, arguments: args }, { signal, timeout: 45_000 }));
      await audit(ctx, "ui.tool_call", r.id, { ...base, confirmed: needsConfirm, ok: !result.isError });
      return { status: "done", result };
    } catch (e) {
      await audit(ctx, "ui.tool_call", r.id, { ...base, confirmed: needsConfirm, ok: false, error: String((e as Error)?.message ?? e).slice(0, 200) });
      throw e;
    }
  } finally {
    await conn.close().catch(() => undefined);
  }
}
