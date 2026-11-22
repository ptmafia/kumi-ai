/**
 * 一次会话的实时状态与 SSE 事件 reducer（纯函数）。事件目录见 .superpowers/sdd/m1-facts.md §2。
 * memory_saved 的 toast、artifact_created 的 refresh 属于副作用，放在 useRunStream 里，不在这里。
 * epoch：每次 reset / sent 打开新一代事件订阅时自增。"event" action 必须带上派发方看到的 epoch；
 * 与当前状态的 epoch 不一致（订阅已经过期——例如"重新连接"触发了新的 reset，旧订阅还在回放）
 * 时整条事件被原样丢弃，避免过期订阅的回放污染当前这一代状态。
 */
import type { AttachmentRef } from "../../../shared/attachments";
import type { MentionRef } from "../../../shared/mention";
import { splitUserContent, type ReferenceRef } from "../../../shared/references";
import type { ChatMessage } from "../../../shared/types";
import { parseSources, type SourceRef } from "../../../shared/sources";
import { TASK_TITLE_EVENT, parseAutoTaskTitle, type AutoTaskTitle } from "../../../shared/auto-task-title";
import { FAST_ANSWER_EVENT, parseFastAnswer, type FastAnswerInfo } from "../../../shared/fast-answer";
import { CONNECT_OFFER_EVENT, parseConnectOffer, type ConnectOfferInfo } from "../../../shared/connect-first";
import type { ErrorKind, LiveNotice, LiveSubtask, LiveTool, PendingApproval, PendingQuestion, QueuedItem } from "./types";
import { joinList, locale, t } from "@/lib/i18n";
import { isHiddenMessage } from "./messageMeta";
import { TOOL_PROGRESS_EVENT, parseToolProgress } from "../../../shared/live-progress";
import { parseMcpNotice, type McpNoticeServer } from "../../../shared/mcp-health";
import { parseModelNotice } from "../../../shared/model-hint";
import { parseSkeleton, type CardSkeleton } from "../../../shared/cards/skeleton";

/** 卡片骨架事件（server/engine/durable/events-map.ts 的 CARD_PARTIAL_EVENT） */
export const CARD_PARTIAL_EVENT = "card_partial";

export type RunEvent = { id: number; type: string; data: any; createdAt: number };

/** 被中断的运行（F8）：服务滚动升级时把在途运行停掉，run_finished / runs 表的 status 是 "interrupted" */
export const INTERRUPTED_TEXT = {
  notice: t("服务升级中断了这次运行"),
  continue: t("继续"),
  // i18n-ignore：「继续」发给模型的提示词，按用户消息落库，不是界面文案
  prompt: "请继续完成刚才被中断的工作。",
} as const;

/** 给用户看的中断说明：服务升级（或没给原因）统一一句；其他原因（例如服务异常退出后的启动收尾）照写服务端的说明 */
export function interruptedText(error: string | null | undefined): string {
  // i18n-ignore：匹配服务端写进 runs.error 的固定原因（SERVER_RESTART_REASON），显示时再经 serverText 翻译
  return !error || error.includes("服务升级") ? INTERRUPTED_TEXT.notice : error;
}

export type LiveState = {
  runId: string | null;
  running: boolean;
  messages: ChatMessage[];
  partial: string;
  tools: Record<string, LiveTool>;
  approvals: PendingApproval[];
  /** 等你回答的提问（ask_user） */
  questions: PendingQuestion[];
  notices: LiveNotice[];
  error: string | null;
  /** 错误来源：决定会话页给"重试"（重发同一段输入）还是"重新连接"（重新加载会话） */
  errorKind: ErrorKind | null;
  lastInput: string | null;
  cursor: number;
  /** 当前这一代事件订阅的代次，reset/sent 时自增，见文件头注释 */
  epoch: number;
  /** 已发送但还没收到落库的 message_saved 确认的用户输入，用于乐观显示（Task 9 消费） */
  pendingUser: string | null;
  /** 随待发送输入一起发出的附件（已上传好的）：乐观显示在用户气泡里，不等服务端保存 */
  pendingAttachments: AttachmentRef[] | null;
  /** 随 pendingUser 一起发出的引用：乐观显示在那条用户消息上 */
  pendingReferences: ReferenceRef[] | null;
  /** 最近一次发送带的引用：「重试」时一起重发 */
  lastReferences: ReferenceRef[] | null;
  /** 随 pendingUser 一起发出的点名（会话里 @ 点名 Agent）：乐观显示「@ Y」与署名 */
  pendingMention: MentionRef | null;
  /** 最近一次发送点名的 Agent：「重试」时由它回答 */
  lastMention: MentionRef | null;
  /** 随 pendingUser 一起发出的编辑器上下文是版本 B（落地页编辑器的 AI 面板）：乐观显示「在版本 B 里」小标签 */
  pendingEditorB: boolean;
  /** 正在跑（或刚跑完）的这次运行由谁回答：run_started 事件带的 agentId / agentName / mentioned */
  runAgent: { runId: string | null; agentId?: string; agentName?: string; mentioned?: boolean } | null;
  /** 运行当前所处的阶段（run_phase 事件）："sandbox" = 正在准备沙箱；null = 没有特别的阶段（显示「正在思考…」） */
  phase: string | null;
  /** 这次运行开始的时间（run_started 事件的服务端时间）：输入框底栏的总时长从这里算；还没收到时是 null */
  runStartedAt: number | null;
  /** 这次运行里已经结束的「等你确认 / 回答」累计时长（毫秒，run_wait 事件）：用时不算它 */
  waitedMs: number;
  /** 正在等你时从什么时候开始等（run_wait 事件；事件还没到时先用 approval_required / input_required 的时间）；没在等是 null */
  waitingSince: number | null;
  /** 模型正在推理（reasoning_started 之后、reasoning_finished 之前）：since 是开始时间；没有在推理时是 null */
  reasoning: { since: number } | null;
  /** 这次运行里推理的累计时长（毫秒，reasoning_finished 的 totalMs）：「思考了 N 秒」 */
  reasoningMs: number;
  /** 最近一次 run_finished 的状态（completed / failed / cancelled / interrupted）：读屏播「回答完成 / 没能完成 / 已停止」 */
  finishedStatus: string | null;
  /** 最近一次 run_finished 带的运行保护摘要（达到上限、收尾轮给出了总结时读屏播「已达到上限，已给出总结」） */
  finishedGuard: import("../../../shared/types").RunGuard | null;
  /** 运行中排队的插话，queue_updated 每次整体覆盖；运行结束清空 */
  queue: QueuedItem[];
  /** 事件连接断了、正在自动重连（F1）：会话页显示一行安静的"重新连接中…"，不是错误 */
  reconnecting: boolean;
  /** 这次运行被服务升级 / 重启中断了（F8）：显示中断提示与「继续」，不是错误；值是提示文本 */
  interrupted: string | null;
  /** 这一代订阅是从头回放（reset：打开页面时运行已经在跑）还是本页面刚发起的（sent）；判断一次性副作用是否新鲜用 */
  replay: boolean;
  /** 正在跑（或刚跑完）的这次运行用到的出处（sources_used 事件，每次整体覆盖）：回答上方的「用到：」一行；没有时 null */
  liveSources: { runId: string | null; items: SourceRef[] } | null;
  /** 本页面实时收到的任务标题兜底（task_title 事件，模型没调 set_task_title 时服务端按用户请求给的）：runId → 标题结构 */
  liveTasks: Record<string, AutoTaskTitle>;
  /** 本页面实时收到的快速通道记录（fast_answer 事件：首张卡片的时间、回答下面的下一步）：runId → 记录 */
  liveFast: Record<string, FastAnswerInfo>;
  /** 本页面实时收到的「连接 X / 上传表格」（connect_offer 事件：问到没接的平台）：runId → 记录 */
  liveOffers: Record<string, ConnectOfferInfo>;
  /** 这次运行里临时子任务（run_subtasks）的开始 / 结束：子运行号 → 状态（model.ts 画「同时做 N 件事」下面的每一行） */
  subtasks: Record<string, LiveSubtask>;
  /** 排队中（名额满了，server/engine/run-queue.ts）：前面还有几个、从什么时候开始排；开始（run_started）或结束后为 null */
  queued: { position: number; since: number } | null;
  /** 还在生成的卡片的骨架（card_partial 事件，feat/card-speed）：调用号 → 骨架（不带数字）；调用落库后由步骤接手，运行结束清空 */
  cardDrafts: Record<string, CardSkeleton>;
};

export type LiveAction =
  | { type: "reset"; messages: ChatMessage[]; runId: string | null }
  | { type: "messages"; messages: ChatMessage[] }
  /** 长会话往上滚取到的更早消息：拼到前面（去重），实时状态不动 */
  | { type: "prepend"; messages: ChatMessage[] }
  | { type: "sending"; input: string; attachments?: AttachmentRef[]; references?: ReferenceRef[]; mention?: MentionRef | null; editorB?: boolean }
  /** queued：发出时服务端说排进了队列，前面还有几个（不给 = 已经开始） */
  | { type: "sent"; runId: string; input: string; queued?: number }
  | { type: "sendFailed"; input: string; message: string }
  /** 发送被积分拦下（402 credits_exhausted，计费 B11）：这条没发出去——撤掉乐观显示的提问，不出错误卡片；原因由输入框上方的提示条说，文字留在输入框 */
  | { type: "sendBlocked" }
  | { type: "streamLost"; message: string }
  | { type: "streamStatus"; reconnecting: boolean }
  | { type: "dismissApproval"; actionId: string }
  | { type: "dismissQuestion"; actionId: string }
  /** 取消排队有了结果（撤回 / 已被读到 / 已不在队列）：当场从排队列表去掉，不等 queue_updated */
  | { type: "dismissQueued"; entryId: string }
  | { type: "event"; event: RunEvent; epoch: number };

export const initialLive = (messages: ChatMessage[], runId: string | null): LiveState => ({
  runId,
  running: !!runId,
  messages,
  partial: "",
  tools: {},
  approvals: [],
  questions: [],
  notices: [],
  error: null,
  errorKind: null,
  lastInput: null,
  cursor: 0,
  epoch: 0,
  pendingUser: null,
  pendingAttachments: null,
  pendingReferences: null,
  lastReferences: null,
  pendingMention: null,
  pendingEditorB: false,
  lastMention: null,
  runAgent: null,
  phase: null,
  runStartedAt: null,
  waitedMs: 0,
  waitingSince: null,
  reasoning: null,
  reasoningMs: 0,
  finishedStatus: null,
  finishedGuard: null,
  queue: [],
  reconnecting: false,
  interrupted: null,
  replay: !!runId,
  liveSources: null,
  liveTasks: {},
  liveFast: {},
  liveOffers: {},
  subtasks: {},
  queued: null,
  cardDrafts: {},
});

const COMPACTED = t("较早的对话已压缩为摘要");

/** 最后一条用户消息的文本（trim 后）；没有用户消息时为 null。判断"某段输入是否已经落库"都用它。 */
export function lastUserText(messages: ChatMessage[]): string | null {
  const m = messages.filter((x) => x.role === "user").at(-1);
  // 带附件 / 引用的消息正文后面拼着附件清单块与引用块：比较的是用户原文
  return m ? splitUserContent(m.content ?? "").text.trim() : null;
}

/** 取消排队的服务端结果 → 界面怎么做：三种都从列表去掉（这条已经不会再被处理）；撤回成功不提示，另外两种说一句为什么 */
export function cancelQueuedOutcome(kind: unknown): { dismiss: true; notice?: string } {
  if (kind === "already_consumed") return { dismiss: true, notice: t("这条插话已经被读到，来不及取消了") };
  if (kind === "not_found") return { dismiss: true, notice: t("这条已经不在队列里了") };
  return { dismiss: true };
}

export function liveReducer(s: LiveState, a: LiveAction): LiveState {
  switch (a.type) {
    case "reset":
      return { ...initialLive(a.messages, a.runId), lastInput: s.lastInput, lastReferences: s.lastReferences, lastMention: s.lastMention, epoch: s.epoch + 1 };
    case "messages": {
      // 重新拉取（运行结束 / 断线 / 发送失败后重新同步）时，待发送的那条已经落库：不再乐观显示
      const landed = s.pendingUser !== null && lastUserText(a.messages) === s.pendingUser.trim();
      return { ...s, messages: a.messages, pendingUser: landed ? null : s.pendingUser, pendingAttachments: landed ? null : s.pendingAttachments, pendingReferences: landed ? null : s.pendingReferences, pendingMention: landed ? null : s.pendingMention, pendingEditorB: landed ? false : s.pendingEditorB };
    }
    case "prepend": {
      const have = new Set(s.messages.map((m) => m.id));
      return { ...s, messages: [...a.messages.filter((m) => !have.has(m.id)), ...s.messages] };
    }
    case "sending":
      // 上一次的错误与提示要清掉，否则发送期间它们会被 buildTurns 挪到 pending 轮里再显示一次；
      // 上一次运行的回答者也清掉：发送瞬间就画出的署名按这一条的点名（没有就是主 Agent），不能沿用上一次的
      return { ...s, liveSources: null, pendingUser: a.input, pendingAttachments: a.attachments?.length ? a.attachments : null, pendingReferences: a.references?.length ? a.references : null, lastReferences: a.references?.length ? a.references : null, pendingMention: a.mention ?? null, pendingEditorB: !!a.editorB, lastMention: a.mention ?? null, runAgent: null, error: null, errorKind: null, notices: [], interrupted: null, phase: null, runStartedAt: Date.now(), waitedMs: 0, waitingSince: null, reasoning: null, reasoningMs: 0, finishedStatus: null, finishedGuard: null };
    case "sent":
      return { ...s, queued: a.queued !== undefined ? { position: a.queued, since: Date.now() } : null, runId: a.runId, running: true, runAgent: s.pendingMention ? { runId: a.runId, agentId: s.pendingMention.id, agentName: s.pendingMention.name, mentioned: true } : null, partial: "", tools: {}, subtasks: {}, cardDrafts: {}, approvals: [], questions: [], notices: [], queue: [], runStartedAt: s.runStartedAt ?? Date.now(), waitedMs: 0, waitingSince: null, reasoning: null, reasoningMs: 0, error: null, errorKind: null, lastInput: a.input, cursor: 0, epoch: s.epoch + 1, reconnecting: false, interrupted: null, replay: false };
    case "sendFailed":
      return { ...s, running: false, error: a.message, errorKind: "send", lastInput: a.input };
    case "sendBlocked":
      return { ...s, running: false, pendingUser: null, pendingAttachments: null, pendingReferences: null, pendingMention: null, pendingEditorB: false, runStartedAt: null, error: null, errorKind: null };
    case "streamLost":
      return { ...s, error: a.message, errorKind: "stream", reconnecting: false };
    case "streamStatus":
      return s.reconnecting === a.reconnecting ? s : { ...s, reconnecting: a.reconnecting };
    case "dismissApproval":
      return { ...s, approvals: s.approvals.filter((x) => x.actionId !== a.actionId) };
    case "dismissQuestion":
      return { ...s, questions: s.questions.filter((x) => x.actionId !== a.actionId) };
    case "dismissQueued":
      return s.queue.some((q) => q.entryId === a.entryId) ? { ...s, queue: s.queue.filter((q) => q.entryId !== a.entryId) } : s;
    case "event":
      return a.epoch !== s.epoch ? s : reduceEvent({ ...s, cursor: Math.max(s.cursor, a.event.id) }, a.event);
  }
}

function addNotice(s: LiveState, id: string, tone: LiveNotice["tone"], text: string): LiveState {
  return s.notices.some((n) => n.id === id) ? s : { ...s, notices: [...s.notices, { id, tone, text }] };
}
/** MCP 用到时连不上：并进这次运行已有的那一行（同一服务只记一次；回放同一事件不重复） */
function addMcpNotice(s: LiveState, m: McpNoticeServer, text: string): LiveState {
  const i = s.notices.findIndex((n) => n.mcp);
  if (i < 0) return { ...s, notices: [...s.notices, { id: "notice-mcp", tone: "warn", text, mcp: [m] }] };
  const cur = s.notices[i];
  if (cur.mcp!.some((x) => x.id === m.id)) return s;
  const notices = [...s.notices];
  notices[i] = { ...cur, mcp: [...cur.mcp!, m] };
  return { ...s, notices };
}

function reduceEvent(s: LiveState, e: RunEvent): LiveState {
  const d = e.data ?? {};
  switch (e.type) {
    case "run_queued": {
      // 排队中的消息还没提交进会话：刷新后从头回放时，按事件里的原文乐观显示这条消息（开始后 message_saved 照常替换它）
      const input = typeof d.input === "string" ? d.input : null;
      const landed = s.messages.some((m) => m.role === "user" && !!m.runId && m.runId === s.runId);
      const show = !!input && s.pendingUser === null && !landed;
      return {
        ...s,
        running: true,
        queued: { position: Math.max(0, Number(d.position) || 0), since: s.queued?.since ?? (e.createdAt || Date.now()) },
        ...(show ? { pendingUser: input, pendingMention: d.mentioned && typeof d.agentId === "string" ? { id: d.agentId, name: String(d.agentName ?? "") } : s.pendingMention } : {}),
      };
    }
    case "run_started":
      return {
        ...s,
        queued: null,
        running: true,
        error: null,
        errorKind: null,
        runStartedAt: e.createdAt || Date.now(),
        waitedMs: 0,
        waitingSince: null,
        // 上一次运行留下的「确认已过期」卡片：新的运行开始就收起（新运行里重新提交会再出一张）
        approvals: s.approvals.filter((x) => !x.expired),
        runAgent: { runId: s.runId, ...(typeof d.agentId === "string" ? { agentId: d.agentId } : {}), ...(typeof d.agentName === "string" ? { agentName: d.agentName } : {}), mentioned: !!d.mentioned },
      };
    case "assistant_started":
      return { ...s, partial: "" };
    case CARD_PARTIAL_EVENT: {
      // 服务端已经去掉了数字（shared/cards/skeleton.ts）；这里再过一遍，只认骨架的形状。运行已经结束的（事件晚到、重放）不再加
      const sk = typeof d.callId === "string" && s.running ? parseSkeleton(d.card) : null;
      return sk ? { ...s, cardDrafts: { ...s.cardDrafts, [d.callId]: sk } } : s;
    }
    case "text_delta":
      return { ...s, partial: s.partial + (d.delta ?? "") };
    case "message_saved": {
      // 只给模型看的条目（kumi.hidden、display:false）不进消息列表（服务端也会过滤，这里兜底）
      if (isHiddenMessage(d)) return s;
      const exists = s.messages.some((m) => m.id === d.id);
      return {
        ...s,
        messages: exists ? s.messages : [...s.messages, d as ChatMessage],
        partial: d.role === "assistant" ? "" : s.partial,
        pendingUser: d.role === "user" ? null : s.pendingUser,
        pendingAttachments: d.role === "user" ? null : s.pendingAttachments,
        pendingReferences: d.role === "user" ? null : s.pendingReferences,
        pendingMention: d.role === "user" ? null : s.pendingMention,
        pendingEditorB: d.role === "user" ? false : s.pendingEditorB,
      };
    }
    case "message_hidden":
      // 运行保护让模型重写了整段回答：被替换的那条不再显示；带调用的（先写结论再出卡片）只去掉文字，卡片照旧（服务端会话详情同样处理）
      if (d.textOnly)
        return {
          ...s,
          messages: s.messages.map((m) => {
            if (m.id !== String(d.id)) return m;
            const data = m.data as { content?: { type?: string }[] } | undefined;
            return { ...m, content: "", ...(Array.isArray(data?.content) ? { data: { ...data, content: data.content.filter((b) => b?.type !== "text") } } : {}) } as typeof m;
          }),
        };
      return { ...s, messages: s.messages.filter((m) => m.id !== String(d.id)) };
    case "tool_started":
      return {
        ...s,
        tools: { ...s.tools, [d.callId]: { callId: d.callId, name: d.name, args: d.args, status: "running", startedAt: e.createdAt || Date.now() } },
      };
    case TOOL_PROGRESS_EVENT: {
      // 取数进度（只给界面）：记在还在跑的那一步上；已经结束的（事件晚到、重放）不再改
      const p = parseToolProgress(d);
      const tool = p ? s.tools[p.callId] : undefined;
      if (!p || !tool || tool.status !== "running") return s;
      return { ...s, tools: { ...s.tools, [p.callId]: { ...tool, progress: { items: p.items, at: e.createdAt || Date.now() } } } };
    }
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
            ...(typeof d.durationMs === "number" ? { durationMs: d.durationMs } : {}),
          },
        },
      };
    }
    case "subagent_started":
    case "subagent_finished": {
      // 临时子任务（run_subtasks）才带 subtask；call_agent 的子 Agent 照旧靠转发来的工具事件
      const st = d.subtask as Partial<LiveSubtask> | undefined;
      if (!st || typeof d.runId !== "string" || typeof st.callId !== "string" || typeof st.index !== "number") return s;
      const prev = s.subtasks[d.runId];
      const status: LiveSubtask["status"] = e.type === "subagent_started" ? (prev?.status ?? "running") : d.status === "completed" || d.status === "failed" || d.status === "cancelled" ? d.status : "failed";
      const next: LiveSubtask = {
        runId: d.runId,
        callId: st.callId,
        index: st.index,
        title: String(st.title ?? d.agent ?? ""),
        total: Number(st.total) || 0,
        parallel: Number(st.parallel) || 0,
        status,
        startedAt: prev?.startedAt ?? (e.createdAt || Date.now()),
        ...(typeof st.durationMs === "number" ? { durationMs: st.durationMs } : prev?.durationMs !== undefined ? { durationMs: prev.durationMs } : {}),
      };
      return { ...s, subtasks: { ...s.subtasks, [d.runId]: next } };
    }
    case "approval_required":
      return s.approvals.some((x) => x.actionId === d.actionId) ? s : { ...s, approvals: [...s.approvals, { ...(d as PendingApproval), createdAt: (d as PendingApproval).createdAt ?? (e.createdAt || Date.now()) }], waitingSince: s.waitingSince ?? (e.createdAt || Date.now()) };
    case "approval_decided":
      // 超时：卡片留在原位、换成「确认已过期，没有执行」（不再能点，也不显示成通过）；人做了决定、运行终止时移除
      if (d.expired) return { ...s, approvals: s.approvals.map((x) => (x.actionId === d.actionId ? { ...x, expired: true as const } : x)) };
      return { ...s, approvals: s.approvals.filter((x) => x.actionId !== d.actionId) };
    case "input_required":
      return s.questions.some((x) => x.actionId === d.actionId) ? s : { ...s, questions: [...s.questions, d as PendingQuestion], waitingSince: s.waitingSince ?? (e.createdAt || Date.now()) };
    case "run_wait":
      // 服务端的等你计时（server/engine/human-wait.ts）：等你时「运行中 · N」停住，处理完接着走
      return { ...s, waitedMs: typeof d.waitedMs === "number" ? d.waitedMs : s.waitedMs, waitingSince: typeof d.waitingSince === "number" ? d.waitingSince : null };
    case "input_answered":
      return { ...s, questions: s.questions.filter((x) => x.actionId !== d.actionId) };
    case "run_phase":
      return { ...s, phase: typeof d.phase === "string" ? d.phase : null };
    case "reasoning_started":
      return { ...s, reasoning: { since: e.createdAt || Date.now() } };
    case "reasoning_finished": {
      const total = typeof d.totalMs === "number" ? d.totalMs : s.reasoningMs + (typeof d.ms === "number" ? d.ms : 0);
      return { ...s, reasoning: null, reasoningMs: Math.max(s.reasoningMs, total) };
    }
    case "sources_used":
      // 出处（server/engine/sources.ts）：事件带这次运行到目前为止的全部出处
      return { ...s, liveSources: { runId: s.runId, items: parseSources(d) } };
    case TASK_TITLE_EVENT: {
      const auto = parseAutoTaskTitle(d);
      return auto && s.runId ? { ...s, liveTasks: { ...s.liveTasks, [s.runId]: auto } } : s;
    }
    case FAST_ANSWER_EVENT: {
      const fast = parseFastAnswer(d);
      return fast && s.runId ? { ...s, liveFast: { ...s.liveFast, [s.runId]: fast } } : s;
    }
    case CONNECT_OFFER_EVENT: {
      const offer = parseConnectOffer(d);
      return offer && s.runId ? { ...s, liveOffers: { ...s.liveOffers, [s.runId]: offer } } : s;
    }
    case "queue_updated":
      return { ...s, queue: Array.isArray(d.items) ? (d.items as QueuedItem[]) : [] };
    case "context_compacted":
    case "context_trimmed":
      return s.notices.some((n) => n.text === COMPACTED) ? s : { ...s, notices: [...s.notices, { id: `notice-${e.id}`, tone: "info", text: COMPACTED }] };
    case "run_notice": {
      // MCP 服务用到时连不上（server/engine/mcp-notice.ts）：同一运行的几个服务合成一行
      const mcp = parseMcpNotice(d.mcp);
      if (mcp) return addMcpNotice(s, mcp, String(d.text ?? ""));
      // Kumi 的模型低于推荐水平、到了关键环节（server/engine/model-hint.ts）：一行带「换模型」
      const model = parseModelNotice(d.model);
      if (model) return s.notices.some((n) => n.id === `notice-${e.id}`) ? s : { ...s, notices: [...s.notices, { id: `notice-${e.id}`, tone: "info", text: String(d.text ?? ""), model }] };
      // 服务端的运行期提示（Phase 9：沙箱不可用等）：一条提示条，不是错误
      return addNotice(s, `notice-${e.id}`, d.tone === "info" ? "info" : "warn", String(d.text ?? ""));
    }
    case "interrupted_effects": {
      const labels = joinList((d.interrupted ?? []).map((x: { label: string }) => (locale() === "en" ? `"${x.label}"` : `「${x.label}」`)));
      const text = d.message || t("上次运行执行{labels}时服务中断，结果未知", { labels });
      return addNotice(s, `notice-${e.id}`, "warn", text);
    }
    case "run_finished": {
      // 过期的确认卡运行结束后照样留着（重新打开会话、重放事件也一样），直到下一次运行开始
      const base = { ...s, cardDrafts: {}, queued: null, running: false, waitingSince: null, partial: "", approvals: s.approvals.filter((x) => x.expired), questions: [] as PendingQuestion[], pendingUser: null, pendingAttachments: null, pendingReferences: null, pendingMention: null, pendingEditorB: false, phase: null, reasoning: null, finishedStatus: typeof d.status === "string" ? d.status : null, finishedGuard: d.guard && typeof d.guard === "object" ? d.guard : null, queue: [] as QueuedItem[], reconnecting: false };
      if (d.status === "cancelled") return addNotice(base, `notice-${e.id}`, "info", d.error || t("已停止运行"));
      if (d.status === "interrupted") return { ...base, interrupted: interruptedText(d.error) };
      return { ...base, error: d.error || null, errorKind: d.error ? "run" : null };
    }
    default:
      return s;
  }
}
