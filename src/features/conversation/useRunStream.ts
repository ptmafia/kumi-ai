/**
 * 会话页的运行状态 hook：加载会话、订阅运行事件（SSE）、发送 / 插话 / 停止。
 * SSE 读取与重试策略从旧 Conversations.tsx 原样搬来（基线 §1）：fetch + ReadableStream 按空行切帧，
 * 读 "data: " 行；断线最多重试 4 次、间隔 800ms、带 after=<游标> 续传；最终失败提示并重新加载会话。
 */
import { useCallback, useEffect, useReducer, useRef } from "react";
import { toast } from "sonner";
import { api, post, workspaceId } from "@/api";
import type { ChatMessage, Run, Session } from "../../../shared/types";
import { initialLive, liveReducer, type RunEvent } from "./runState";

export type SessionDetail = { session: Session; messages: ChatMessage[]; runs: Run[] };

export function useRunStream(opts: { sessionId: string; onFinished: () => void; onArtifactCreated: () => void }) {
  const { sessionId } = opts;
  const [live, dispatch] = useReducer(liveReducer, initialLive([], null));
  const cbs = useRef(opts);
  cbs.current = opts;
  const cursorRef = useRef(0);
  cursorRef.current = live.cursor;

  /** 首次加载：以接口为准重置实时状态（activeRun 非空时会订阅事件，after=0 回放重建审批与流式文本）。 */
  const load = useCallback(async (): Promise<SessionDetail> => {
    const r = await api<SessionDetail>(`/sessions/${sessionId}`);
    dispatch({ type: "reset", messages: r.messages, runId: r.session.activeRun || null });
    return r;
  }, [sessionId]);
  /** 运行结束或断线后重新拉取：只替换消息，保留错误与提示。 */
  const reload = useCallback(async (): Promise<SessionDetail> => {
    const r = await api<SessionDetail>(`/sessions/${sessionId}`);
    dispatch({ type: "messages", messages: r.messages });
    return r;
  }, [sessionId]);

  const runId = live.runId;
  const running = live.running;
  useEffect(() => {
    if (!runId || !running) return;
    const controller = new AbortController();
    const onEvent = (e: RunEvent) => {
      dispatch({ type: "event", event: e });
      if (e.type === "memory_saved") toast.success("已保存记忆：" + e.data?.name);
      if (e.type === "artifact_created") cbs.current.onArtifactCreated();
      if (e.type === "run_finished") cbs.current.onFinished();
    };
    void (async () => {
      for (let attempt = 0; attempt < 4 && !controller.signal.aborted; attempt++) {
        try {
          const response = await fetch(`/api/runs/${runId}/events?after=${cursorRef.current}`, {
            headers: { "x-workspace-id": workspaceId },
            signal: controller.signal,
          });
          if (!response.ok) throw new Error((await response.json()).error || "无法连接运行事件");
          if (!response.body) throw new Error("浏览器不支持流式读取");
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const chunks = buffer.split("\n\n");
            buffer = chunks.pop() || "";
            for (const chunk of chunks) {
              const line = chunk.split("\n").find((l) => l.startsWith("data: "));
              if (line) onEvent(JSON.parse(line.slice(6)));
            }
          }
          return;
        } catch {
          if (controller.signal.aborted) return;
          if (attempt === 3) {
            dispatch({ type: "streamLost", message: "事件连接中断，可以重新打开此会话恢复查看。" });
            void reload().catch(() => {});
            return;
          }
          await new Promise((r) => setTimeout(r, 800));
        }
      }
    })();
    return () => controller.abort();
  }, [runId, running, reload]);

  const send = useCallback(
    async (input: string) => {
      try {
        const r = await post<{ runId: string }>(`/sessions/${sessionId}/runs`, { input });
        dispatch({ type: "sent", runId: r.runId, input });
        return true;
      } catch (e) {
        dispatch({ type: "sendFailed", input, message: (e as Error).message });
        return false;
      }
    },
    [sessionId],
  );

  const steer = useCallback(
    async (input: string, mode: "steer" | "followUp") => {
      if (!runId) return false;
      try {
        await post(`/runs/${runId}/steer`, { input, mode });
        toast.success(mode === "steer" ? "已插入本轮" : "已排队，本次任务收尾后执行");
        return true;
      } catch (e) {
        toast.error((e as Error).message);
        return false;
      }
    },
    [runId],
  );

  const stop = useCallback(async () => {
    if (!runId) return;
    try {
      await post(`/runs/${runId}/cancel`);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, [runId]);

  /** 审批决策提交成功后立即移除卡片（旧版同样本地先移除，approval_decided 事件随后到达，两者幂等）。id=0 不推进游标。 */
  const dismissApproval = useCallback(
    (actionId: string) => dispatch({ type: "event", event: { id: 0, type: "approval_decided", data: { actionId }, createdAt: Date.now() } }),
    [],
  );

  return { live, load, reload, send, steer, stop, dismissApproval };
}
