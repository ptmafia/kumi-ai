/**
 * 会话页的运行状态 hook：加载会话、订阅运行事件（SSE）、发送 / 插话 / 停止。
 * SSE 读取与重试策略从旧 Conversations.tsx 原样搬来（基线 §1）：fetch + ReadableStream 按空行切帧，
 * 读 "data: " 行；断线最多重试 4 次（只统计连续失败——某次尝试只要收到过事件就把计数清零）、
 * 间隔 800ms、带 after=<游标> 续传；连续失败用尽后提示并重新拉取会话。
 * 每次订阅都带着当次的 epoch（对应 runState.ts 里 reset/sent 自增的代次），派发事件时原样带上，
 * 交给 reducer 判断是否过期；订阅的依赖数组包含 epoch，所以"重新连接"（重新 load() 触发 reset）
 * 即使 activeRun 没变也会重新以 after=0 订阅一次，回放期间的审批与流式文本才能被重建。
 * "流意外结束"：读取循环正常关闭（服务端/代理提前断开连接）但期间没有收到 run_finished 时，
 * 视为连接中断而不是运行正常结束——提示"重新连接"并重新拉取消息，但不自动重试，避免死循环。
 */
import { useCallback, useEffect, useReducer, useRef } from "react";
import { toast } from "sonner";
import { api, post, workspaceId } from "@/api";
import type { ChatMessage, Run, Session } from "../../../shared/types";
import { initialLive, liveReducer, type RunEvent } from "./runState";

export type SessionDetail = { session: Session; messages: ChatMessage[]; runs: Run[] };
export type SendResult = { ok: true } | { ok: false; status?: number; message: string };
export const NETWORK_SEND_FAILED = "网络连接失败，消息没有发出";

export function useRunStream(opts: { sessionId: string; onFinished: () => void; onArtifactCreated: () => void }) {
  const { sessionId } = opts;
  const [live, dispatch] = useReducer(liveReducer, initialLive([], null));
  const cbs = useRef(opts);
  cbs.current = opts;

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
  const epoch = live.epoch;
  useEffect(() => {
    if (!runId || !running) return;
    const controller = new AbortController();
    const myEpoch = epoch;
    /** 回放期间（after=0 重放历史事件）不重复触发一次性副作用：只有"新鲜"事件（订阅开始前后
     * 5 秒内产生的）才弹 toast / 触发 refresh。run_finished 不受此限——回放到它就说明运行已经
     * 结束，必须重新拉取消息。 */
    const since = Date.now();
    let sawFinish = false;
    const onEvent = (e: RunEvent) => {
      dispatch({ type: "event", event: e, epoch: myEpoch });
      if (e.type === "run_finished") sawFinish = true;
      const fresh = e.createdAt >= since - 5000;
      // F5：回调本身抛出的异常不能被外层 catch 当成网络错误去重试连接。
      if (e.type === "memory_saved" && fresh) {
        try {
          toast.success("已保存记忆：" + e.data?.name);
        } catch (err) {
          console.error(err);
        }
      }
      if (e.type === "artifact_created" && fresh) {
        try {
          cbs.current.onArtifactCreated();
        } catch (err) {
          console.error(err);
        }
      }
      if (e.type === "run_finished") {
        try {
          cbs.current.onFinished();
        } catch (err) {
          console.error(err);
        }
      }
    };
    let cursor = 0;
    let consecutiveFailures = 0;
    void (async () => {
      while (!controller.signal.aborted) {
        let receivedAny = false;
        try {
          const response = await fetch(`/api/runs/${runId}/events?after=${cursor}`, {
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
              if (line) {
                const e: RunEvent = JSON.parse(line.slice(6));
                receivedAny = true;
                cursor = Math.max(cursor, e.id);
                onEvent(e);
              }
            }
          }
          if (controller.signal.aborted) return;
          // F2：流正常关闭但没等到 run_finished——服务端/代理提前断开，不是运行结束，不自动重连。
          if (!sawFinish) {
            dispatch({ type: "streamLost", message: "与运行的连接已断开，可以重新连接查看最新状态。" });
            void reload().catch(() => {});
          }
          return;
        } catch {
          if (controller.signal.aborted) return;
          // F4：本次尝试只要收到过事件，就不计入连续失败次数。
          if (receivedAny) {
            consecutiveFailures = 0;
          } else {
            consecutiveFailures++;
            if (consecutiveFailures >= 4) {
              dispatch({ type: "streamLost", message: "事件连接中断，可以重新打开此会话恢复查看。" });
              void reload().catch(() => {});
              return;
            }
          }
          await new Promise((r) => setTimeout(r, 800));
        }
      }
    })();
    return () => controller.abort();
  }, [runId, running, epoch, reload]);

  /**
   * 失败时带回 HTTP status（网络错误没有 status）和错误文案：会话页据此决定要不要重新同步——
   * 409（会话正在运行）或网络错误时，运行可能其实已经在服务端建好了。
   */
  const send = useCallback(
    async (input: string): Promise<SendResult> => {
      dispatch({ type: "sending", input });
      try {
        const r = await post<{ runId: string }>(`/sessions/${sessionId}/runs`, { input });
        dispatch({ type: "sent", runId: r.runId, input });
        return { ok: true };
      } catch (e) {
        const status = (e as { status?: number }).status;
        // 没有 status 就是网络层失败（fetch 本身报错，浏览器给的是英文 "Failed to fetch"）
        const message = status === undefined ? NETWORK_SEND_FAILED : (e as Error).message;
        dispatch({ type: "sendFailed", input, message });
        return { ok: false, status, message };
      }
    },
    [sessionId],
  );

  const steer = useCallback(
    async (input: string, mode: "steer" | "followUp") => {
      if (!runId || !running) return false;
      try {
        await post(`/runs/${runId}/steer`, { input, mode });
        toast.success(mode === "steer" ? "已插入本轮" : "已排队，本次任务收尾后执行");
        return true;
      } catch (e) {
        toast.error((e as Error).message);
        return false;
      }
    },
    [runId, running],
  );

  const stop = useCallback(async () => {
    if (!runId || !running) return;
    try {
      await post(`/runs/${runId}/cancel`);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, [runId, running]);

  /** 审批决策提交成功后立即移除卡片（旧版同样本地先移除，approval_decided 事件随后到达，两者幂等）。 */
  const dismissApproval = useCallback((actionId: string) => dispatch({ type: "dismissApproval", actionId }), []);

  return { live, load, reload, send, steer, stop, dismissApproval };
}
