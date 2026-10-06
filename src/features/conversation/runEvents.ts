/**
 * 运行事件（SSE）的读取循环，不依赖 React（I6）。从 useRunStream 原样抽出，行为不变：
 * - fetch + ReadableStream 按空行切帧，读 "data: " 行（服务端不用 SSE 原生的 event: 字段，见 m1-facts §2）；
 * - 断线重试最多 4 次、间隔 800ms，只统计**连续**失败：某次尝试只要收到过事件就把计数清零（F4）；
 * - 本地维护游标，重试时带 after=<最新游标> 续传；
 * - 流正常关闭却没等到 run_finished：服务端或代理提前断开，不是运行结束——返回 lost，不自动重连（F2）；
 * - abort 之后不再派发任何事件；onEvent 自己抛的异常只记日志，不当成网络错误去重连（F5）。
 * 返回值里 lost 带上原因：两种断线给用户的提示不同（见 useRunStream）。
 */
import type { RunEvent } from "./runState";

export type RunEventsResult = { outcome: "finished" } | { outcome: "aborted" } | { outcome: "lost"; reason: "retries" | "closed" };

export const MAX_CONSECUTIVE_FAILURES = 4;
export const RETRY_DELAY_MS = 800;

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function readRunEvents(opts: {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  runId: string;
  /** 起始游标（默认 0：从头回放） */
  after?: number;
  headers?: Record<string, string>;
  onEvent: (e: RunEvent) => void;
  signal: AbortSignal;
  sleep?: (ms: number) => Promise<void>;
}): Promise<RunEventsResult> {
  const { signal, sleep = defaultSleep } = opts;
  let cursor = opts.after ?? 0;
  let consecutiveFailures = 0;
  let sawFinish = false;
  const deliver = (e: RunEvent) => {
    if (e.type === "run_finished") sawFinish = true;
    try {
      opts.onEvent(e);
    } catch (err) {
      console.error(err);
    }
  };

  while (!signal.aborted) {
    let receivedAny = false;
    try {
      const response = await opts.fetch(`/api/runs/${opts.runId}/events?after=${cursor}`, { headers: opts.headers, signal });
      if (!response.ok) throw new Error(`无法连接运行事件（HTTP ${response.status}）`);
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
          if (signal.aborted) {
            void reader.cancel().catch(() => {});
            return { outcome: "aborted" };
          }
          const line = chunk.split("\n").find((l) => l.startsWith("data: "));
          if (!line) continue;
          const e: RunEvent = JSON.parse(line.slice(6));
          receivedAny = true;
          cursor = Math.max(cursor, e.id);
          deliver(e);
        }
      }
      if (signal.aborted) return { outcome: "aborted" };
      return sawFinish ? { outcome: "finished" } : { outcome: "lost", reason: "closed" };
    } catch {
      if (signal.aborted) return { outcome: "aborted" };
      if (receivedAny) consecutiveFailures = 0;
      else if (++consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) return { outcome: "lost", reason: "retries" };
      await sleep(RETRY_DELAY_MS);
    }
  }
  return { outcome: "aborted" };
}

/** 回放期间（after=0 重放历史事件）不重复触发一次性副作用：只有订阅开始前 5 秒以内产生的事件才算"新鲜"。 */
export const FRESH_WINDOW_MS = 5000;

export type RunEventEffect =
  | { type: "memorySaved"; name: string }
  | { type: "artifactCreated" }
  | { type: "skillCreated"; name: string; replaced: boolean }
  | { type: "finished" };

/**
 * 一条事件要触发的副作用（toast / refresh / 运行结束后重新拉取），纯函数。
 * memory_saved、artifact_created 只在新鲜时触发；run_finished 一律触发——回放到它就说明运行已经结束，
 * 必须重新拉取消息。
 */
export function runEventEffect(e: RunEvent, subscribedAt: number): RunEventEffect | null {
  if (e.type === "run_finished") return { type: "finished" };
  const fresh = e.createdAt >= subscribedAt - FRESH_WINDOW_MS;
  if (!fresh) return null;
  if (e.type === "memory_saved") return { type: "memorySaved", name: String(e.data?.name ?? "") };
  if (e.type === "artifact_created") return { type: "artifactCreated" };
  if (e.type === "skill_created") return { type: "skillCreated", name: String(e.data?.name ?? ""), replaced: e.data?.replaced === true };
  return null;
}
