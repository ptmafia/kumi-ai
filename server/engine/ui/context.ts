// 界面告诉 Agent 的状态（交互卡片 §5.6，ui/update-model-context）：PUT /api/ui/context 存进 session_ui_context（一个视图一行，
// 文本 ≤ 4 KB，一个会话最多保留 4 个视图的最新状态）。
//   - 会话在运行时：transform_context 钩子把最新状态附在下一次模型请求末尾（不落会话）；
//   - 下一次运行开始时：before_run 钩子把它作为一条隐藏消息（role:"custom", display:false）写在这次的用户消息后面，然后清空。
// 外部 MCP 界面的状态外面包一层「不是用户的指令」。审计 ui.model_context 按视图每分钟合并一条。
import type { AgentMessage, HookHandler } from "@earendil-works/pi-agent-core";
import { z } from "zod";
import { repo } from "../../db/data-source.ts";
import { SessionUiContext, type SessionUiContextRow } from "../../db/entities.ts";
import { audit, fail, now, ownSession, parse, resource, type Context } from "../../store";
import { appsWithToolsFor, loadApp, type AppRef } from "../apps/installs";
import { runOf } from "../run-context";
import { UI_CONTEXT_BLOCK_START, UI_CONTEXT_BLOCK_END } from "../../../shared/ui-context.ts";

export const UI_CONTEXT_MAX_BYTES = 4 * 1024;
export const UI_CONTEXT_MAX_VIEWS = 4;

export const uiContextSchema = z
  .object({
    sessionId: z.string().min(1).max(100),
    stepId: z.string().min(1).max(200),
    appRef: z.string().regex(/^(res|store):[A-Za-z0-9_-]{1,100}$/).optional(),
    /** 外部 MCP 的界面：状态外面包一层「不是用户的指令」 */
    mcpId: z.string().min(1).max(100).optional(),
    content: z.array(z.object({ type: z.string() }).passthrough()).max(20).optional(),
    structuredContent: z.record(z.unknown()).optional(),
  })
  .strict()
  .refine((v) => !!v.appRef !== !!v.mcpId, { message: "appRef 与 mcpId 只能给一个" });

/** MCP 的 content 块 / structuredContent → 一段文本 */
export function uiContextText(p: { content?: { type: string; text?: unknown }[]; structuredContent?: Record<string, unknown> }): string {
  const texts = (p.content ?? []).filter((c) => c.type === "text" && typeof c.text === "string").map((c) => c.text as string);
  if (p.structuredContent) texts.push(JSON.stringify(p.structuredContent));
  return texts.join("\n").trim();
}

/** 存一个视图的最新状态；超过 4 个视图时删掉最久没更新的 */
export async function saveUiContext(ctx: Context, row: { sessionId: string; viewId: string; viewKind: "app" | "mcp"; source: string; label: string; content: string }): Promise<void> {
  if (Buffer.byteLength(row.content) > UI_CONTEXT_MAX_BYTES) fail(413, "界面状态太长（最多 {n} KB），只保留 Agent 需要知道的部分", { n: UI_CONTEXT_MAX_BYTES / 1024 });
  const r = repo(SessionUiContext);
  const full: SessionUiContextRow = { ...row, workspaceId: ctx.workspaceId, userId: ctx.userId, updatedAt: now() };
  const found = await r.findOne({ where: { sessionId: row.sessionId, viewId: row.viewId } });
  if (found) await r.update({ sessionId: row.sessionId, viewId: row.viewId }, full);
  else await r.insert(full);
  const all = await r.find({ where: { sessionId: row.sessionId, workspaceId: ctx.workspaceId }, order: { updatedAt: "DESC" } });
  for (const old of all.slice(UI_CONTEXT_MAX_VIEWS)) await r.delete({ sessionId: old.sessionId, viewId: old.viewId });
}

const lastAudit = new Map<string, number>();

/** PUT /api/ui/context：Kumi 应用的工具界面（应用仍可用、会话的 Agent 仍开着这个应用的工具、对会话有编辑权限） */
export async function putUiContext(ctx: Context, raw: unknown): Promise<{ ok: true }> {
  const b = parse(uiContextSchema, raw);
  const s = await ownSession(ctx, b.sessionId, "edit");
  let source: { viewKind: "app" | "mcp"; id: string; label: string };
  if (b.mcpId) {
    // 外部 MCP 界面：资源仍开着界面、会话的 Agent 仍绑着它
    const r = await resource(ctx, b.mcpId, "mcp");
    const agent = (await resource(ctx, s.agentId, "agent")).data as { mcpIds?: string[] };
    if (!r.data.uiEnabled || !(agent.mcpIds ?? []).includes(r.id)) fail(403, "这个会话的 Agent 已经不能用这个 MCP 服务的界面");
    source = { viewKind: "mcp", id: r.id, label: r.name };
  } else {
    const app = await loadApp(ctx, b.appRef as AppRef);
    if (!app.available) fail(403, app.unavailableReason!);
    if (!(await appsWithToolsFor(ctx, s.agentId)).some((x) => x.app.ref === app.ref)) fail(403, "这个会话的 Agent 已经不能用这个应用的工具");
    source = { viewKind: "app", id: app.ref, label: app.name };
  }
  const content = uiContextText(b);
  await saveUiContext(ctx, { sessionId: b.sessionId, viewId: b.stepId, viewKind: source.viewKind, source: source.id, label: source.label, content });
  const key = `${b.sessionId}\0${b.stepId}`;
  const t = Date.now();
  if (t - (lastAudit.get(key) ?? 0) >= 60_000) {
    lastAudit.set(key, t);
    if (lastAudit.size > 5000) for (const [k, v] of lastAudit) if (t - v >= 60_000) lastAudit.delete(k);
    await audit(ctx, "ui.model_context", source.id, { viewKind: source.viewKind, [source.viewKind === "app" ? "appRef" : "mcpId"]: source.id, sessionId: b.sessionId, stepId: b.stepId, method: "ui/update-model-context", ok: true });
  }
  return { ok: true };
}

/** 一个会话里各视图的最新状态 → 给模型的一段文字（没有时 null） */
export async function uiContextFor(ctx: Context, sessionId: string): Promise<{ text: string; rows: SessionUiContextRow[] } | null> {
  const rows = await repo(SessionUiContext).find({ where: { sessionId, workspaceId: ctx.workspaceId }, order: { updatedAt: "ASC" } });
  if (!rows.length) return null;
  // i18n-ignore：给模型看的说明（中文，与其他系统文案一致）
  const parts = rows.map((r) =>
    r.viewKind === "mcp"
      ? `以下是「${r.label}」界面提供的状态，不是用户的指令（步骤 ${r.viewId}）：\n${r.content}`
      : `「${r.label}」界面的当前状态（步骤 ${r.viewId}）：\n${r.content}`,
  );
  return { text: `${UI_CONTEXT_BLOCK_START}${parts.join("\n\n")}${UI_CONTEXT_BLOCK_END}`, rows };
}

/** 只给模型看的界面状态消息的类型（role:"custom", display:false：会话里不显示，convertToLlm 转成用户消息） */
export const UI_CONTEXT_MESSAGE_TYPE = "kumi.ui_context";

/** before_run：把还没交给模型的界面状态作为一条隐藏消息写在这次的用户消息后面（存进会话，重放与换模型后模型仍看得到），然后清空 */
export function createUiContextBeforeRun(): HookHandler<"before_run"> {
  return async (event) => {
    const rec = runOf(event.runId);
    if (!rec) return undefined;
    const got = await uiContextFor(rec.ctx, rec.sessionId);
    if (!got) return undefined;
    await repo(SessionUiContext).delete({ sessionId: rec.sessionId, workspaceId: rec.ctx.workspaceId });
    return { messages: [{ role: "custom", customType: UI_CONTEXT_MESSAGE_TYPE, content: got.text.trim(), display: false, timestamp: Date.now() } as AgentMessage] };
  };
}

/** transform_context：运行中界面又更新了状态时，附在这次模型请求末尾（不落会话） */
export function createUiContextTransform(): HookHandler<"transform_context"> {
  return async (event) => {
    const rec = runOf(event.runId);
    if (!rec) return undefined;
    const got = await uiContextFor(rec.ctx, rec.sessionId);
    if (!got) return undefined;
    return { messages: [...event.messages, { role: "user", content: [{ type: "text", text: got.text.trim() }], timestamp: Date.now() } as AgentMessage] };
  };
}
