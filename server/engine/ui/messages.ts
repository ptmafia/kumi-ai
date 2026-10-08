// 应用界面的 ui/message（交互卡片 §5.6）：Kumi 应用的工具界面以当前用户身份往会话发一条消息（外部 MCP 界面不走这里：只填进输入框）。
// 校验应用仍可用、会话的 Agent 仍开着这个应用的工具；每个视图（应用 × 步骤）每分钟最多 10 条；审计 ui.message。
import { z } from "zod";
import { audit, fail, ownSession, type Context } from "../../store";
import { appsWithToolsFor, loadApp, type AppRef } from "../apps/installs";
import { buildAppMessage } from "../../../shared/app-message.ts";

export const appMessageSourceSchema = z
  .object({ kind: z.literal("app_ui"), appRef: z.string().regex(/^(res|store):[A-Za-z0-9_-]{1,100}$/), stepId: z.string().min(1).max(200) })
  .strict();
export type AppMessageSourceInput = z.infer<typeof appMessageSourceSchema>;

export const UI_MESSAGES_PER_MINUTE = 10;
const recent = new Map<string, number[]>();

export async function appMessageInput(ctx: Context, sessionId: string, source: AppMessageSourceInput, input: string | undefined): Promise<string> {
  const text = (input ?? "").trim();
  if (!text) fail(400, "界面发来的消息是空的");
  const s = await ownSession(ctx, sessionId, "edit");
  const app = await loadApp(ctx, source.appRef as AppRef);
  if (!app.available) fail(403, app.unavailableReason!);
  if (!(await appsWithToolsFor(ctx, s.agentId)).some((x) => x.app.ref === app.ref)) fail(403, "这个会话的 Agent 已经不能用这个应用的工具");
  const key = `${ctx.workspaceId}\0${ctx.userId}\0${sessionId}\0${source.appRef}\0${source.stepId}`;
  const t = Date.now();
  const list = (recent.get(key) ?? []).filter((x) => t - x < 60_000);
  if (list.length >= UI_MESSAGES_PER_MINUTE) fail(429, "应用界面发消息太频繁（每分钟最多 {n} 条），请稍后再试", { n: UI_MESSAGES_PER_MINUTE });
  list.push(t);
  recent.set(key, list);
  if (recent.size > 5000) for (const [k, v] of recent) if (!v.some((x) => t - x < 60_000)) recent.delete(k);
  await audit(ctx, "ui.message", app.ref, { viewKind: "app", appRef: app.ref, sessionId, stepId: source.stepId, method: "ui/message", ok: true });
  return buildAppMessage(text, { appRef: app.ref, name: app.name, stepId: source.stepId });
}
