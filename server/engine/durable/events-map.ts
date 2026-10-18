// pi-durable 事件 → Kumi 运行事件（events 表 / SSE）的映射（迁移计划 §4「events.ts / run-follow.ts」、B5）。
//
// 前端（src/features/conversation/runState.ts）、run-follow、会话详情的出处读取按这里给出的事件名和字段消费；
// 来源是 pi-durable 的 watchEvents()。
// 本文件只做纯映射（有状态，但不碰数据库、不调 emit）：wiring 拿到映射结果后照旧写 events 表（toEventRows 给出行的形状）。
//
// 实测依据：tests/durable-events-map.test.ts 用 faux provider 跑出真实的 durable 事件，与旧 harness 同场景录下的 Kumi
// 事件序列逐条比对（文本回复、工具调用、审批等待、错误、中断）。几条与旧运行时不同、映射必须处理的事实：
//   [D-1] 部分输出按 settings.progress 合批提交：一批 message_update 里的 changes 按视图操作排列，不按流的先后（同一批
//         里 toolcall_start 可能排在前一块的 text_delta 前面）；第一批可能直接是 message_start 带着已有内容的块；最后
//         一段文字（最后一次部分提交之后的）不会再有 delta，只出现在 message_end 的条目里。所以这里在本地重建「当前
//         这条回答」的内容块，每次与已经发出去的文字比对、补发差额——text_delta 拼起来始终等于最终回答。
//   [D-2] 失败的模型请求（stopReason error、没有内容）也会先有 message_start 再有 message_end；旧运行时这种情况没有
//         assistant_started。这里同样不发（只影响「正在输入」的占位，不影响内容）。
//   [D-3] watchEvents 只翻译 pi.live / pi.inbox / pi.agent / pi.usage 四个文档的变化；Kumi 自己的会话文档（例如出处
//         kumi.sources）的变化不会出现在这条流里。sources_used 要由 wiring 另外 watch 那个文档，再用 sourcesUsedEvent 产出。
//   [D-4] beforeTool 等待期间（审批）没有任何 durable 事件：工具槽要等钩子放行之后才进入 running，tool_execution_start
//         排在审批之后——与旧运行时「approval_required → approval_decided → tool_started」的顺序一致。
//   [D-5] 收件箱（插话队列）事件只带提交号和模式，不带正文；正文由调用方（提交时自己知道）通过 queuedText 提供。
//
// ───────────────────────── 映射表（durable AgentEvent → Kumi 事件） ─────────────────────────
// | durable 事件                 | Kumi 事件（data 字段）                                   | 说明 |
// |------------------------------|----------------------------------------------------------|------|
// | snapshot（attach 时）        | —                                                        | 作为基线：已有条目、进行中的回答、工具槽都记为「已发过」 |
// | snapshot（溢出替换）         | 补发差额：message_saved / tool_started / tool_finished / text_delta / queue_updated | 溢出时未投递的批次被一个快照替换，按基线补齐 |
// | run_start                    | —（run_started 由 wiring 发，带 agentId / agentName / mode / reasoningLevel） | 轮次序号、推理累计从这里清零 |
// | run_end                      | —（run_finished 由 wiring 在 runs 落库后发）            | 冲掉文字缓冲、停推理计时 |
// | turn_start                   | turn_started { turn }                                    | turn 为本次运行内递增的数字序号 |
// | turn_end                     | —                                                        | 冲缓冲、停推理计时 |
// | message_start（assistant）   | assistant_started {}，随后按内容补 text_delta / reasoning_* | [D-1]；失败且无内容时不发 [D-2] |
// | message_start（其他角色）    | —                                                        | 用户 / 工具结果消息在 message_end 时落 message_saved |
// | message_update               | text_delta { delta }、reasoning_started {}、reasoning_finished { ms, totalMs } | 按重建的内容块补差额；thinking 块出现 = 开始推理，正文 / 工具调用块出现 = 推理结束 |
// | message_update（show_card）  | card_partial { callId, card }                            | 生成中的卡片骨架（shared/cards/skeleton.ts，不带数字）；结构变了立刻发、文字变化限频 CARD_PARTIAL_INTERVAL_MS |
// | message_end（可见条目）      | message_saved { id, role, content, data, runId, createdAt } + 新增 durationMs | 可见条目：pi.user / pi.assistant / pi.tool-result（visibleKinds 可改）；pi.system、pi.reset、kumi.hidden 等不发 |
// | message_end（pi.compaction） | context_compacted { reason, message }                   | 摘要条目产出 = 压缩完成；reason 取最近一次 compaction_start |
// | tool_execution_start         | tool_started { callId, name, args }                      | name 经 labelFor 换成可读标签 |
// | tool_execution_update        | —                                                        | 旧运行时也不转发工具进度；取数进度另走 tool_progress（server/ontology/live-progress.ts） |
// | tool_execution_end           | tool_finished { callId, name, isError, result } + 新增 durationMs | result = 工具结果消息的 { content, details }；没有结果条目（故障 / 孤儿）时 isError=true、content 为空 |
// | auto_retry_start / _end      | —                                                        | 冲缓冲、停推理；重试的新回答会再来一次 message_start |
// | deferred_poll                | —                                                        | |
// | inbox_update                 | queue_updated { items: [{ entryId, kind, text }] }       | entryId = 提交号；kind = steer / followUp（write 模式的被动写入不展示）；text 见 [D-5] |
// | submission                   | —                                                        | steered 仍由插话命令发 |
// | entry_appended（无 model）   | —                                                        | 只给视图 / 记账用的条目 |
// | agent_changed                | —                                                        | |
// | usage_changed                | —                                                        | 计量改在 afterResponse 钩子（计划 §4「计量」），不从事件流计 |
// | task_failed                  | —                                                        | 工具故障已由 tool_finished(isError) 体现；生成故障随 run_finished 的失败状态体现 |
// | compaction_start             | —                                                        | 冲缓冲；记下 reason |
// | compaction_end               | —                                                        | 有没有产出摘要看 pi.compaction 条目（后台压缩的摘要可能晚于 compaction_end 才写入） |
//
// 不在本映射里、仍由各自模块发的事件：run_started / run_finished / run_phase / run_notice（wiring、loop-guard）、
// approval_required / approval_decided（approval.ts，beforeTool 里）、run_wait（human-wait.ts）、input_required /
// input_answered（ask_user）、tool_progress（取数进度，只给界面，server/ontology/live-progress.ts）、sources_used（[D-3]）、steered（commands.ts）、memory_* / artifact_created / skill_* /
// preview_ready / interrupted_effects / subagent_*（各自工具）。tool_end 时把 actions 行从 approved 推进到终态
// （旧 events.ts 的副作用）改在 afterTool 钩子做，不在这里。子 Agent 工具事件转发到顶层运行（旧 forward 参数）由 wiring
// 对子会话的映射结果加前缀后另写一份。
//
// 新增字段（pi 1.1.0）：tool_finished.durationMs = 工具执行耗时；message_saved.durationMs = 模型响应耗时（assistant）
// 或工具耗时（toolResult）。只在 durable 给出时带上（旧消息、延迟取回的回答没有）。前端忽略未知字段，后续「显示耗时」直接读。
import type { AgentEvent, EntryRecord, SnapshotEvent, SubmissionId } from "@earendil-works/pi-durable";
import { createStreamRedactor, type Redactor } from "../../redact.ts";
import { createToolMarkupStream } from "../../../shared/tool-markup.ts";
import type { SourceRef } from "../../../shared/sources.ts";
import { cardSkeleton, skeletonKey, type CardSkeleton } from "../../../shared/cards/skeleton.ts";

/** 卡片骨架事件（feat/card-speed）：show_card 的参数还在生成时先给界面骨架（shared/cards/skeleton.ts，不带数字） */
export const CARD_PARTIAL_EVENT = "card_partial";
/** 同一张卡片两次骨架事件之间至少隔多久（结构变了——出现、多了一列 / 一行 / 一项——不受限） */
export const CARD_PARTIAL_INTERVAL_MS = 250;

/** 映射出的一条 Kumi 运行事件（写 events 表时 data 序列化成 JSON） */
export type KumiRunEvent = { type: string; data: Record<string, unknown> };

/** events 表的一行（与 server/runtime.ts emit() 写入的形状相同） */
export type KumiEventRow = { workspaceId: string; runId: string; type: string; data: string; createdAt: number };

export type DurableEventMapperOptions = {
  /** message_saved.runId：当前运行号。一条会话流跨多次运行时传函数，按需取当前值 */
  runId: string | (() => string);
  /** 工具名 → 可读标签（tool_started / tool_finished 的 name），默认原名 */
  labelFor?: (toolName: string) => string;
  /** 展示层脱敏（只作用于映射出的数据，不改 durable 记录），默认不脱敏 */
  redact?: Redactor;
  /** 推理计时用的时钟，默认 Date.now */
  now?: () => number;
  /** 排队插话的正文（[D-5]）；查不到时为空串 */
  queuedText?: (id: SubmissionId) => string | undefined;
  /** 会落成 message_saved 的条目类型，默认 pi.user / pi.assistant / pi.tool-result */
  visibleKinds?: readonly string[];
};

export interface DurableEventMapper {
  /** attach 时的快照（watchEvents 返回的 stream.snapshot）：作为基线，不产出事件 */
  attach(snapshot: SnapshotEvent): void;
  /** 映射一批 durable 事件（watchEvents 每次提交投递一批） */
  map(events: readonly AgentEvent[]): KumiRunEvent[];
  /** 把文字脱敏缓冲里剩下的发出来（退订 / 收尾时调用） */
  flush(): KumiRunEvent[];
  /** 本次运行累计推理时长（毫秒），收尾写 runs.reasoningMs */
  readonly reasoningMs: number;
  /** 本次运行已开始的轮数 */
  readonly turns: number;
}

export const DEFAULT_VISIBLE_KINDS = ["pi.user", "pi.assistant", "pi.tool-result"] as const;
export const CONTEXT_COMPACTED_MESSAGE = "较早的对话已压缩成摘要并保留在系统提示词中，原始会话不受影响。";

type Msg = { role: string; content?: unknown; stopReason?: string; timestamp?: number; durationMs?: number; display?: boolean; toolCallId?: string; isError?: boolean; details?: unknown };
type Block = { type: string; text?: string; thinking?: string; id?: string; name?: string; arguments?: unknown };

/** 部分参数里 path 指向的字符串追加 delta（toolcall_delta）；沿路复制，不改 durable 的对象 */
function appendAt(root: unknown, path: readonly (string | number)[], delta: string): unknown {
  if (!path.length) return (typeof root === "string" ? root : "") + delta;
  const [k, ...rest] = path;
  const base: any = Array.isArray(root) ? [...root] : root && typeof root === "object" ? { ...(root as object) } : typeof k === "number" ? [] : {};
  base[k as never] = appendAt(base[k as never], rest, delta);
  return base;
}
/** 骨架的结构（出现、列 / 行 / 项 / 系列的个数）：变了就立刻发，不等间隔 */
const shapeOf = (s: CardSkeleton) => [s.type, s.columns?.length ?? 0, s.rows?.length ?? 0, s.items?.length ?? 0, s.series?.length ?? 0, s.rowsRef ? 1 : 0].join("|");

/** 消息纯文本（与 events.ts / session-read.ts 的 messageText 同一口径） */
function messageText(m: Msg): string {
  return typeof m.content === "string"
    ? m.content
    : ((m.content as Block[] | undefined) ?? [])
        .filter((x) => x.type === "text")
        .map((x) => x.text ?? "")
        .join("\n");
}

const identity = ((v: unknown) => v) as unknown as Redactor;
const firstMessage = (entry: EntryRecord | undefined): Msg | undefined => entry?.model?.[0] as Msg | undefined;
const duration = (m: Msg | undefined) => (typeof m?.durationMs === "number" ? { durationMs: m.durationMs } : {});

export function createDurableEventMapper(o: DurableEventMapperOptions): DurableEventMapper {
  const hide: Redactor = o.redact ?? identity;
  const labelFor = o.labelFor ?? ((name: string) => name);
  const clock = o.now ?? Date.now;
  const runIdOf = typeof o.runId === "function" ? o.runId : () => o.runId as string;
  const visible = new Set<string>(o.visibleKinds ?? DEFAULT_VISIBLE_KINDS);

  let out: KumiRunEvent[] = [];
  const push = (type: string, data: Record<string, unknown> = {}) => out.push({ type, data });
  const redacted = createStreamRedactor(hide, (delta) => push("text_delta", { delta }));
  // 模型把工具调用标记当文字写进来的（DeepSeek 类模型）先去掉，再脱敏（shared/tool-markup.ts；前端显示历史时同样去掉）
  const markup = createToolMarkupStream((delta) => redacted.push(delta));
  const deltas = {
    push: (delta: string) => markup.push(delta),
    flush: () => {
      markup.flush();
      redacted.flush();
    },
  };

  let attached = false;
  let turns = 0;
  let reasoningMs = 0;
  let thinkingSince: number | null = null;
  /** 当前这条回答（本地重建的内容块）与每块已经发出去的文字 [D-1] */
  let current: { blocks: Block[]; sent: Map<number, string>; thought: boolean } | null = null;
  /** 已经落过 message_saved 的条目、已开始 / 已结束的工具调用、最近一次压缩原因、上一次的排队列表 */
  const saved = new Set<unknown>();
  const started = new Set<string>();
  const finished = new Set<string>();
  let compactionReason: string | undefined;
  let lastQueue = "[]";

  const endReasoning = () => {
    if (thinkingSince === null) return;
    const ms = Math.max(0, clock() - thinkingSince);
    thinkingSince = null;
    reasoningMs += ms;
    push("reasoning_finished", { ms, totalMs: reasoningMs });
  };
  const breakText = () => {
    deltas.flush();
    endReasoning();
  };

  /** 当前回答的内容块有了变化：推理起止、补发文字差额（按块序） */
  /** 每张生成中的卡片上一次发出的骨架：调用号 → 内容 / 结构 / 时刻 */
  const cardsSent = new Map<string, { key: string; shape: string; at: number }>();
  const cardPartials = (blocks: Block[]) => {
    for (const b of blocks) {
      if (b?.type !== "toolCall" || b.name !== "show_card" || !b.id) continue;
      const sk = cardSkeleton(b.arguments);
      if (!sk) continue;
      const key = skeletonKey(sk);
      const prev = cardsSent.get(b.id);
      if (prev?.key === key) continue;
      const shape = shapeOf(sk);
      const at = clock();
      if (prev && prev.shape === shape && at - prev.at < CARD_PARTIAL_INTERVAL_MS) continue;
      cardsSent.set(b.id, { key, shape, at });
      // 卡片前面那段文字已经写完：先把缓冲里的文字发出去，界面上文字在卡片前面
      deltas.flush();
      push(CARD_PARTIAL_EVENT, { callId: b.id, card: hide(sk) });
    }
  };

  const sync = () => {
    if (!current) return;
    const { blocks, sent } = current;
    const hasThinking = blocks.some((b) => b?.type === "thinking");
    const hasAnswer = blocks.some((b) => b && b.type !== "thinking");
    // 推理与正文在同一批里出现时，起表后立刻停表（时长按合批间隔内的实际时钟计）
    if (hasThinking && !current.thought) {
      current.thought = true;
      thinkingSince = clock();
      push("reasoning_started");
    }
    if (hasAnswer) endReasoning();
    blocks.forEach((b, i) => {
      if (b?.type !== "text") return;
      const text = b.text ?? "";
      const before = sent.get(i);
      // 新的文本块：前面的块（另一段正文 / 推理 / 工具调用）已经结束，先把缓冲冲掉
      if (before === undefined && sent.size > 0) deltas.flush();
      const prev = before ?? "";
      if (text.length > prev.length && text.startsWith(prev)) deltas.push(text.slice(prev.length));
      sent.set(i, text);
    });
    cardPartials(blocks);
  };

  const startAnswer = (m: Msg) => {
    breakText();
    current = { blocks: Array.isArray(m.content) ? (m.content as Block[]).map((b) => ({ ...b })) : [], sent: new Map(), thought: false };
    // [D-2] 失败 / 中止且没有任何内容的回答：旧运行时没有 assistant_started
    const empty = !messageText(m) && !current.blocks.length;
    if (!(empty && (m.stopReason === "error" || m.stopReason === "aborted"))) push("assistant_started");
    sync();
  };

  const applyChanges = (changes: readonly any[]) => {
    if (!current) current = { blocks: [], sent: new Map(), thought: false };
    for (const c of changes) {
      const i = c.contentIndex as number;
      if (c.type === "message") current.blocks = ((c.message?.content ?? []) as Block[]).map((b) => ({ ...b }));
      else if (c.type === "text_start" || c.type === "thinking_start" || c.type === "toolcall_start" || c.type === "block") current.blocks[i] = { ...c.block };
      else if (c.type === "text_delta") current.blocks[i] = { ...(current.blocks[i] ?? { type: "text" }), text: (current.blocks[i]?.text ?? "") + c.delta };
      else if (c.type === "thinking_delta") current.blocks[i] = { ...(current.blocks[i] ?? { type: "thinking" }), thinking: (current.blocks[i]?.thinking ?? "") + c.delta };
      // toolcall_delta：参数里某个字符串的增量。只有 show_card 用得上（卡片骨架），别的工具旧运行时也不展示
      else if (c.type === "toolcall_delta") {
        const b = current.blocks[i];
        if (b?.type === "toolCall" && b.name === "show_card") current.blocks[i] = { ...b, arguments: appendAt(b.arguments, c.path ?? [], String(c.delta ?? "")) };
      }
    }
    sync();
  };

  const toolFinished = (callId: string, name: string, entry: EntryRecord | undefined) => {
    if (finished.has(callId)) return;
    finished.add(callId);
    const m = firstMessage(entry);
    push("tool_finished", {
      callId,
      name: labelFor(name),
      isError: m ? m.isError === true : true,
      result: hide(m ? { content: m.content, ...(m.details !== undefined ? { details: m.details } : {}) } : { content: [] }),
      ...duration(m),
    });
  };

  const toolStarted = (callId: string, name: string, args: unknown) => {
    if (started.has(callId)) return;
    started.add(callId);
    breakText();
    push("tool_started", { callId, name: labelFor(name), args: hide(args) });
  };

  const entryEnded = (entry: EntryRecord) => {
    if (saved.has(entry.id)) return;
    saved.add(entry.id);
    const m = firstMessage(entry);
    if (entry.kind === "pi.compaction") {
      breakText();
      push("context_compacted", { reason: compactionReason ?? "threshold", message: CONTEXT_COMPACTED_MESSAGE });
      return;
    }
    if (m?.role === "assistant") {
      // [D-1] 最后一段文字只在条目里：先补齐差额再落消息
      if (!current) startAnswer(m);
      if (current) {
        current.blocks = Array.isArray(m.content) ? (m.content as Block[]).map((b) => ({ ...b })) : [];
        sync();
      }
      breakText();
      current = null;
    }
    if (!m || !visible.has(entry.kind)) return;
    // 只给模型看的说明（旧格式 role:"custom", display:false）不推给前端
    if (m.role === "custom" && m.display === false) return;
    push("message_saved", {
      // 条目号转成字符串：与会话详情（session-read.ts）的消息 id 同一类型，前端按字符串用（存消息、编辑重发 / 重新生成的 entryId）
      id: String(entry.id),
      role: m.role,
      content: hide(messageText(m)),
      data: hide(m),
      runId: runIdOf(),
      createdAt: m.timestamp ?? clock(),
      ...(m.role === "assistant" || m.role === "toolResult" ? duration(m) : {}),
    });
  };

  const queueUpdated = (items: readonly { id: SubmissionId; mode: string }[]) => {
    const list = items
      .filter((q) => q.mode === "steer" || q.mode === "followUp")
      .map((q) => ({ entryId: String(q.id), kind: q.mode, text: hide(o.queuedText?.(q.id) ?? "") }));
    const key = JSON.stringify(list);
    if (key === lastQueue) return;
    lastQueue = key;
    push("queue_updated", { items: list });
  };

  const baseline = (s: SnapshotEvent) => {
    for (const e of s.entries) saved.add(e.id);
    for (const slot of s.tools) {
      if (slot.status !== "pending") started.add(slot.callId);
      if (slot.status === "done") finished.add(slot.callId);
    }
    const partial = s.generation?.message as Msg | undefined;
    if (partial) {
      current = { blocks: Array.isArray(partial.content) ? (partial.content as Block[]).map((b) => ({ ...b })) : [], sent: new Map(), thought: true };
      current.blocks.forEach((b, i) => b?.type === "text" && current!.sent.set(i, b.text ?? ""));
    }
    lastQueue = JSON.stringify(s.inbox.filter((q) => q.mode === "steer" || q.mode === "followUp").map((q) => ({ entryId: String(q.id), kind: q.mode, text: hide(o.queuedText?.(q.id) ?? "") })));
    attached = true;
  };

  /** 溢出：未投递的批次被一个快照替换，按基线补齐 */
  const catchUp = (s: SnapshotEvent) => {
    const byCall = new Map<string, EntryRecord>();
    for (const e of s.entries) {
      const m = firstMessage(e);
      if (m?.role === "toolResult" && m.toolCallId) byCall.set(m.toolCallId, e);
    }
    for (const slot of s.tools) if (slot.status !== "pending") toolStarted(slot.callId, slot.name, {});
    for (const e of s.entries) {
      if (saved.has(e.id)) continue;
      const m = firstMessage(e);
      if (m?.role === "toolResult" && m.toolCallId && started.has(m.toolCallId)) toolFinished(m.toolCallId, (m as { toolName?: string }).toolName ?? "", e);
      entryEnded(e);
    }
    // 开始了、但快照里既没在跑也没有结果的工具：故障或随运行结束
    for (const callId of started) {
      if (finished.has(callId) || byCall.has(callId)) continue;
      const slot = s.tools.find((t) => t.callId === callId);
      if (!slot || slot.status === "done") toolFinished(callId, slot?.name ?? "", undefined);
    }
    const partial = s.generation?.message as Msg | undefined;
    if (partial) {
      if (!current) startAnswer(partial);
      else {
        current.blocks = Array.isArray(partial.content) ? (partial.content as Block[]).map((b) => ({ ...b })) : [];
        sync();
      }
    }
    queueUpdated(s.inbox);
  };

  const one = (e: AgentEvent) => {
    switch (e.type) {
      case "snapshot":
        if (!attached) baseline(e);
        else catchUp(e);
        break;
      case "run_start":
        turns = 0;
        reasoningMs = 0;
        break;
      case "run_end":
      case "turn_end":
      case "auto_retry_start":
        breakText();
        if (e.type !== "turn_end") current = null;
        break;
      case "turn_start":
        turns++;
        push("turn_started", { turn: turns });
        break;
      case "message_start": {
        const m = e.message as Msg;
        if (m.role === "assistant") startAnswer(m);
        break;
      }
      case "message_update":
        applyChanges(e.changes);
        break;
      case "message_end":
        entryEnded(e.entry);
        break;
      case "tool_execution_start":
        toolStarted(e.toolCallId, e.toolName, e.args);
        break;
      case "tool_execution_end":
        toolFinished(e.toolCallId, e.toolName, e.entry);
        break;
      case "inbox_update":
        queueUpdated(e.items);
        break;
      case "compaction_start":
        breakText();
        compactionReason = e.reason;
        break;
      case "compaction_end":
        compactionReason = e.reason;
        break;
      default:
        // tool_execution_update、auto_retry_end、deferred_poll、submission、entry_appended、agent_changed、usage_changed、
        // task_failed，以及以后新增的类型：不产出事件（见文件头映射表）
        break;
    }
  };

  return {
    attach(snapshot) {
      baseline(snapshot);
    },
    map(events) {
      out = [];
      for (const e of events) one(e);
      const result = out;
      out = [];
      return result;
    },
    flush() {
      out = [];
      deltas.flush();
      const result = out;
      out = [];
      return result;
    },
    get reasoningMs() {
      return reasoningMs;
    },
    get turns() {
      return turns;
    },
  };
}

/** 映射结果 → events 表的行（createdAt 默认当前时间；与 emit() 一样就地序列化） */
export function toEventRows(events: readonly KumiRunEvent[], at: { workspaceId: string; runId: string; createdAt?: number }): KumiEventRow[] {
  const createdAt = at.createdAt ?? Date.now();
  return events.map((e) => ({ workspaceId: at.workspaceId, runId: at.runId, type: e.type, data: JSON.stringify(e.data), createdAt }));
}

/** 出处文档（kumi.sources）变化时由 wiring 调用，产出与 server/engine/sources.ts 相同的 sources_used 事件 [D-3] */
export function sourcesUsedEvent(items: readonly SourceRef[]): KumiRunEvent {
  return { type: "sources_used", data: { items: [...items] } };
}
