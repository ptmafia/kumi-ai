// agents.chat（spec 2026-10-06 §4.2 / §4.4）：应用按插槽调用安装者选定的 Agent，流式返回回复。
//
// 会话：新建的会话记下 appRef（会话列表里能看出来自哪个应用）；续聊只能续本应用建的会话。
// 审批：需审批的工具调用照常走 Kumi 的审批（approval_required），应用只收到 approval_pending——
// 批准由宿主在应用栏里让用户亲自点（POST /actions/:id/decision），应用没有批准接口。
// 中止：调用方断开（应用关闭 / 取消）时取消这次运行。
import { isFetchTool } from "../../../shared/final-answer.ts";
import { z } from "zod";
import { repo } from "../../db/data-source.ts";
import { Runs } from "../../db/entities.ts";
import { fail, ownSession, requireAgentScope, requireRun } from "../../store";
import { followRunEvents } from "../run-follow";
import { createSession } from "../sessions";
import { cancelKumiRun, runWithHarness } from "../wiring";
import type { Capability } from "./capabilities";

type ChatArgs = { slot: string; input: string; sessionId?: string };

export const agentsChatCapability: Capability<ChatArgs> = {
  name: "agents.chat",
  stream: true,
  write: true,
  scope: (a) => `agents.chat:${a.slot}`,
  schema: z
    .object({
      slot: z.string().min(1).max(32),
      input: z.string().trim().min(1).max(30000),
      sessionId: z.string().min(1).max(100).optional(),
    })
    .strict(),
  async handler({ ctx, app, install, signal }, a, emit) {
    requireRun(ctx);
    const agentId = install.agentBindings[a.slot];
    if (!agentId) fail(409, "插槽「{slot}」还没有选 Agent，请在应用的授权页里选择", { slot: a.slot });
    requireAgentScope(ctx, agentId);
    let sessionId: string;
    if (a.sessionId) {
      const s = (await ownSession(ctx, a.sessionId, "edit")) as { id: string; agentId: string; appRef?: string | null; appUserId?: string | null };
      if (s.appRef !== app.ref || s.appUserId !== ctx.userId) fail(403, "只能继续你在这个应用里发起的会话");
      if (s.agentId !== agentId) fail(409, "这个会话属于另一个 Agent");
      sessionId = s.id;
    } else sessionId = (await createSession(ctx, agentId, app.manifest.name.slice(0, 60), { appRef: app.ref, appUserId: ctx.userId, kind: "app" })).id;

    const { runId } = await runWithHarness(ctx, agentId, sessionId, a.input);
    let text = "";
    // 调用方中止（应用关掉 / 取消）时取消运行，并再跟随最多 60 秒等它落定；取消没生效（例如卡在审批）也不会无限轮询
    const follow = new AbortController();
    let giveUp: ReturnType<typeof setTimeout> | undefined;
    const onAbort = () => {
      void cancelKumiRun(ctx, runId).catch(() => {});
      giveUp = setTimeout(() => follow.abort(), 60_000);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    // 在启动运行期间就已经断开：对已中止的 signal 加监听不会触发，这里补一次
    if (signal?.aborted) onAbort();
    try {
      await followRunEvents(ctx, runId, (e) => {
        const d = e.data ?? {};
        switch (e.type) {
          case "text_delta":
            if (typeof d.delta === "string") emit({ kind: "delta", text: d.delta });
            break;
          case "tool_started":
            emit({ kind: "tool", name: d.name, status: "started" });
            break;
          case "tool_finished":
            emit({ kind: "tool", name: d.name, status: "finished", isError: !!d.isError });
            break;
          case "approval_required":
            emit({ kind: "approval_pending", actionId: d.actionId, name: d.name });
            break;
          case "approval_decided":
            emit({ kind: "approval_decided", actionId: d.actionId, approved: !!d.approved });
            break;
          case "message_saved":
            // 回答是最后一次取数之后的文字（shared/final-answer.ts）：带取数调用的消息里的话是过程话，清掉重新攒
            if (d.role === "assistant") {
              const blocks: { type?: string; name?: string; text?: string }[] = Array.isArray(d.data?.content) ? d.data.content : [];
              if (blocks.some((b) => b?.type === "toolCall" && typeof b.name === "string" && isFetchTool(b.name))) text = "";
              else if (typeof d.content === "string" && d.content.trim()) text = text ? `${text}\n\n${d.content}` : d.content;
            }
            break;
        }
      }, { signal: follow.signal });
    } finally {
      signal?.removeEventListener("abort", onAbort);
      if (giveUp) clearTimeout(giveUp);
    }
    const run = await repo(Runs).findOne({ where: { id: runId }, select: { id: true, status: true, error: true } });
    return { sessionId, runId, status: run?.status ?? "failed", text, ...(run?.error ? { error: run.error } : {}) };
  },
};
