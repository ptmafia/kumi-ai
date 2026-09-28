/**
 * 一次会话的实时状态与 SSE 事件 reducer（纯函数）。事件目录见 .superpowers/sdd/m1-facts.md §2。
 * memory_saved 的 toast、artifact_created 的 refresh 属于副作用，放在 useRunStream 里，不在这里。
 */
import type { ChatMessage } from "../../../shared/types";
import type { ErrorKind, LiveNotice, LiveTool, PendingApproval } from "./types";

export type RunEvent = { id: number; type: string; data: any; createdAt: number };

export type LiveState = {
  runId: string | null;
  running: boolean;
  messages: ChatMessage[];
  partial: string;
  tools: Record<string, LiveTool>;
  approvals: PendingApproval[];
  notices: LiveNotice[];
  error: string | null;
  /** 错误来源：决定会话页给"重试"（重发同一段输入）还是"重新连接"（重新加载会话） */
  errorKind: ErrorKind | null;
  lastInput: string | null;
  cursor: number;
};

export type LiveAction =
  | { type: "reset"; messages: ChatMessage[]; runId: string | null }
  | { type: "messages"; messages: ChatMessage[] }
  | { type: "sent"; runId: string; input: string }
  | { type: "sendFailed"; input: string; message: string }
  | { type: "streamLost"; message: string }
  | { type: "event"; event: RunEvent };

export const initialLive = (messages: ChatMessage[], runId: string | null): LiveState => ({
  runId,
  running: !!runId,
  messages,
  partial: "",
  tools: {},
  approvals: [],
  notices: [],
  error: null,
  errorKind: null,
  lastInput: null,
  cursor: 0,
});

const COMPACTED = "较早的对话已压缩为摘要";

export function liveReducer(s: LiveState, a: LiveAction): LiveState {
  switch (a.type) {
    case "reset":
      return { ...initialLive(a.messages, a.runId), lastInput: s.lastInput };
    case "messages":
      return { ...s, messages: a.messages };
    case "sent":
      return { ...s, runId: a.runId, running: true, partial: "", tools: {}, approvals: [], notices: [], error: null, errorKind: null, lastInput: a.input, cursor: 0 };
    case "sendFailed":
      return { ...s, running: false, error: a.message, errorKind: "send", lastInput: a.input };
    case "streamLost":
      return { ...s, error: a.message, errorKind: "stream" };
    case "event":
      return reduceEvent({ ...s, cursor: Math.max(s.cursor, a.event.id) }, a.event);
  }
}

function reduceEvent(s: LiveState, e: RunEvent): LiveState {
  const d = e.data ?? {};
  switch (e.type) {
    case "run_started":
      return { ...s, running: true, error: null, errorKind: null };
    case "assistant_started":
      return { ...s, partial: "" };
    case "text_delta":
      return { ...s, partial: s.partial + (d.delta ?? "") };
    case "message_saved": {
      const exists = s.messages.some((m) => m.id === d.id);
      return {
        ...s,
        messages: exists ? s.messages : [...s.messages, d as ChatMessage],
        partial: d.role === "assistant" ? "" : s.partial,
      };
    }
    case "tool_started":
      return {
        ...s,
        tools: { ...s.tools, [d.callId]: { callId: d.callId, name: d.name, args: d.args, status: "running", startedAt: e.createdAt || Date.now() } },
      };
    case "tool_finished": {
      const prev = s.tools[d.callId];
      return {
        ...s,
        tools: {
          ...s.tools,
          [d.callId]: {
            callId: d.callId,
            name: d.name ?? prev?.name ?? "",
            args: prev?.args ?? {},
            startedAt: prev?.startedAt ?? (e.createdAt || Date.now()),
            status: d.isError ? "error" : "done",
            result: d.result,
            finishedAt: e.createdAt || Date.now(),
          },
        },
      };
    }
    case "approval_required":
      return s.approvals.some((x) => x.actionId === d.actionId) ? s : { ...s, approvals: [...s.approvals, d as PendingApproval] };
    case "approval_decided":
      return { ...s, approvals: s.approvals.filter((x) => x.actionId !== d.actionId) };
    case "context_compacted":
    case "context_trimmed":
      return s.notices.some((n) => n.text === COMPACTED) ? s : { ...s, notices: [...s.notices, { id: `notice-${e.id}`, tone: "info", text: COMPACTED }] };
    case "interrupted_effects": {
      const labels = (d.interrupted ?? []).map((t: { label: string }) => `「${t.label}」`).join("、");
      const text = d.message || `上次运行执行${labels}时服务中断，结果未知`;
      return { ...s, notices: [...s.notices, { id: `notice-${e.id}`, tone: "warn", text }] };
    }
    case "run_finished": {
      const base = { ...s, running: false, partial: "", approvals: [] as PendingApproval[] };
      if (d.status === "cancelled") return { ...base, notices: [...s.notices, { id: `notice-${e.id}`, tone: "info", text: d.error || "已停止运行" }] };
      return { ...base, error: d.error || null, errorKind: d.error ? "run" : null };
    }
    default:
      return s;
  }
}
