// Harness 事件 -> 现有 SSE 事件 的映射层（第 2 期 Task 12）。
//
// 目的：让前端完全不用改动——继续按 server/runtime.ts 现有的事件名/字段消费 SSE
// （见 src/components/Conversations.tsx 的事件处理分支），而底层从「Agent 自己
// 驱动」换成「AgentHarness + lane.watch()」。
//
// 本文件的映射结论均来自 Task 12 Step 1 的真实实测（见
// .superpowers/sdd/2026-09-22-harness-migration-phase2/task-12-report.md），
// 不是照类型定义猜出来的。三条关键结论：
//
//   [E-1] 用 lane.watch()，不是 harness.events（spec §3.1.3 与 spike-findings.md
//   Q3 已有结论，本任务重新验证过一次）。harness.events 粒度太粗，看不到
//   message_update 的 text_delta、tool_start/tool_end 这些前端需要的细节。
//
//   [E-2] lane.watch().start(listener) 给到 listener 的是内存里的 HarnessEvent
//   完整对象，不是 LaneWatchEvent/LaneTranscriptSnapshot 那个「面向跨进程订阅者
//   的 strict-JSON 快照」类型。实测证据：agent-harness.d.ts 里
//   LaneWatchSourceEvent 对 message_update 这一支用
//   `Omit<Extract<HarnessEvent,{type:"message_update"}>, "event">`——也就是说
//   序列化给远端消费者的版本会把 event 字段整个剔除，而 event.delta 正是
//   text_delta 需要的字段。本项目单进程内直接订阅，用内存对象即可，且必须用
//   内存对象——序列化路径会直接丢掉 text_delta 需要的字段，不是「可选优化」。
//
//   [E-3] compaction_end 的映射看 status，不看 reason。实测三种 reason
//   （manual via lane.compact()、threshold via 极小 contextWindow/maxTokens、
//   overflow via 构造一个能被 isContextOverflow() 识别的模型错误）在成功时
//   status 都是 "completed"，且 entryId 指向一条真实产出摘要正文的
//   CompactionEntry（summary 字段非空）——不区分 reason，统一映射成
//   context_compacted。status "declined"（没有新内容可摘要，比如连续调用两次
//   lane.compact()）和 "failed"（摘要请求本身失败）在 Harness 里没有对应的
//   「静默丢弃但流程继续」路径（这是旧 runtime.ts 的 summarizeDropped()
//   失败兜底才有的语义，Harness 的失败会让整个 compaction/run 直接失败终止），
//   所以旧的 context_trimmed 事件在 Harness 下没有自然的触发点：这里只在
//   status==="completed" 时才转发，declined/failed 都不转发（declined 什么也
//   没发生，不需要通知前端；failed 会随 run 失败一起体现在 run 的失败状态里，
//   编造一条 context_trimmed 反而会掩盖真实错误）。
import { BACKGROUND_CONTEXT } from "./agent-types.ts";
import { type AgentLane, type HarnessEvent } from "@earendil-works/pi-agent-core";
import { emit, enqueueRunWrite } from "../runtime";
import { markUsageDone, runOf } from "./run-context";
import { now, type Context } from "../store";
import { repo } from "../db/data-source.ts";
import { Actions } from "../db/entities.ts";
import { createStreamRedactor, workspaceRedactor, type Redactor } from "../redact.ts";
import { meterModelUsage } from "../billing/meter.ts";

/** 从 AgentMessage 里抽取纯文本，与 server/runtime.ts 里未导出的 messageText 逻辑
 * 等价（那个不是导出成员，且 runtime.ts 第 3 期要整体删除，不值得为了复用去改它
 * 的导出面）。 */
function messageText(m: any): string {
  return typeof m.content === "string"
    ? m.content
    : (m.content || [])
        .filter((x: any) => x.type === "text")
        .map((x: any) => x.text)
        .join("\n");
}

/**
 * 限制 F：哪些事件意味着当前 assistant 文本块已经结束或被打断，需要把 text_delta
 * 保留缓冲里剩下的文本发出去。显式白名单，未知事件类型一律不冲（对照
 * pi-agent-core harness/agent-harness.d.ts 的 HarnessEventPayload 与 pi-ai
 * types.d.ts 的 AssistantMessageEvent 逐个核过）：
 * - message_update 的子类型：text_start / text_end（文本块边界）、thinking_start /
 *   thinking_end、toolcall_start / toolcall_end（同一消息里转入别的内容块）、done /
 *   error（流结束）。text_delta 本身、thinking_delta / toolcall_delta 不冲。
 * - message_start / message_end：消息边界。entry_added 只在追加的是消息时（assistant
 *   消息落盘紧跟 message_end，保证 text_delta 排在 message_saved 之前）。
 * - tool_start：工具开始执行，文本必然已结束。
 * - turn_end / run_end / run_suspend / operation_abort：轮次或运行结束、挂起、中止。
 * - retry_scheduled / retry_start、compaction_start、navigation_start：模型流被放弃
 *   或会话被改写之前。
 * 不冲：queue_update（steer/followUp/nextRun/cancelQueued）、config_update、
 * value_update、usage、fault、handler_error、lane_created、run_start / run_resume、
 * turn_start、tool_update / tool_end、retry_end、compaction_end、navigation_end，
 * 以及以后新增的任何类型。退订时另外冲一次，兜住所有剩余。
 */
const FLUSH_ON_EVENT = new Set([
  "message_start",
  "message_end",
  "tool_start",
  "turn_end",
  "run_end",
  "run_suspend",
  "operation_abort",
  "retry_scheduled",
  "retry_start",
  "compaction_start",
  "navigation_start",
]);
const FLUSH_ON_MESSAGE_UPDATE = new Set([
  "text_start",
  "text_end",
  "thinking_start",
  "thinking_end",
  "toolcall_start",
  "toolcall_end",
  "done",
  "error",
]);
export function endsTextBlock(event: { type: string; [k: string]: any }): boolean {
  if (event.type === "message_update") return FLUSH_ON_MESSAGE_UPDATE.has(event.event?.type);
  if (event.type === "entry_added") return event.entry?.type === "message";
  return FLUSH_ON_EVENT.has(event.type);
}

/**
 * 订阅一条 lane 的增量事件，把 Harness 的事件转成现有前端认识的 SSE 事件（通过
 * emit() 写进 events 表，与 server/runtime.ts 现有的写法完全一致）。
 *
 * 返回值是异步的（brief 草稿里写的 `subscribeLaneEvents(...): () => void` 是同步
 * 签名，但 lane.watch() 本身是 async——同步返回一个「稍后才真正挂上监听器」的
 * unsubscribe 函数会有竞态：调用方紧接着 lane.prompt() 时监听器可能还没装上，
 * 会漏掉最早的 run_start/message_start 等事件。这里改成 Promise<() => void>，
 * 调用方必须 await 完再发起 prompt()，语义更对，行为不变——与 Task 7 处理
 * harness.prompt() 不存在时的做法一致：发现 brief 假设与实际 API 不符，按实测
 * 改写方法体，断言意图不变。）
 */
export async function subscribeLaneEvents(
  lane: AgentLane,
  ctx: Context,
  runId: string,
  // Task 15b 修复 P1-1：tool_started/tool_finished 的 name 字段同样应该是人类可读
  // 标签（镜像 server/runtime.ts:1309/1316 的 `labels.get(event.toolName) ||
  // event.toolName`），此前这里一直原样透传 event.toolName（内部原始工具名）。
  // 省略时默认恒等函数，保持加入前的行为不变。
  labelFor: (toolName: string) => string = (toolName) => toolName,
  // 限制 C：call_agent 子运行订阅时传入。子运行的全部事件照常记在它自己的
  // runId 下；另外把工具开始/结束转发到顶层运行（前端只订阅那一条流），标签
  // 前缀子 Agent 名，让人看得出是谁在调用。文本增量与消息不转发——它们会混进
  // 父 Agent 自己的回复里。
  forward?: { runId: string; agentName: string },
  // 限制 F：展示层脱敏。只作用于写进 events 表 / SSE 的数据与 actions.result——
  // 事件对象本身（模型那一侧的内存消息）不被修改，JSONL 与模型输入保持原文。
  // 省略时用工作区的"活"脱敏函数（先在这里 await 加载一次密钥，事件回调本身是同步的）。
  redact?: Redactor,
): Promise<() => void> {
  const hide: Redactor = redact ?? (await workspaceRedactor(ctx.workspaceId));
  const forwardTool = (type: string, data: { name: string }) => {
    if (forward)
      emit(ctx, forward.runId, type, {
        ...data,
        name: `${forward.agentName} · ${data.name}`,
      });
  };
  let turnCounter = 0;
  // 限制 F：文本增量带保留缓冲脱敏（见 createStreamRedactor）。一条 lane 同一时刻只有
  // 一条 assistant 消息在流式输出，一个缓冲就够。
  const deltas = createStreamRedactor(hide, (delta) =>
    emit(ctx, runId, "text_delta", { delta }),
  );
  // 推理计时（运行状态）：thinking 块开始起表，到推理结束就停表。实测 pi-ai 的 OpenAI 兼容流（reasoning_content）
  // 要等整条消息流完才发 thinking_end（正文已经输出完了），所以正文 / 工具调用一开始（text_start / toolcall_start）
  // 也算推理结束，取先到的。累计记在本运行（子运行记在子运行上，不转发给父运行），收尾写 runs.reasoningMs。
  let thinkingSince: number | null = null;
  const endReasoning = () => {
    if (thinkingSince === null) return;
    const ms = Math.max(0, now() - thinkingSince);
    thinkingSince = null;
    const rec = runOf(runId);
    if (rec) rec.reasoningMs = (rec.reasoningMs ?? 0) + ms;
    emit(ctx, runId, "reasoning_finished", { ms, totalMs: rec?.reasoningMs ?? ms });
  };
  const watch = await lane.watch(BACKGROUND_CONTEXT);

  watch.start((event: HarnessEvent) => {
    // 只在真正结束 / 打断当前文本块的事件上把缓冲剩余部分发出去（白名单，见
    // endsTextBlock）。queue_update（插话）、config_update、value_update、usage 这类
    // 来自独立异步命令的事件可能夹在流式输出中间，冲掉缓冲会把正在输出的密钥劈开。
    if (endsTextBlock(event)) deltas.flush();
    switch (event.type) {
      case "turn_start": {
        turnCounter++;
        emit(ctx, runId, "turn_started", { turn: turnCounter });
        break;
      }
      case "message_start": {
        if (event.message.role === "assistant") {
          emit(ctx, runId, "assistant_started", {});
        }
        break;
      }
      case "message_update": {
        // 只算这条 lane 自己的推理（与 usage 同样防一手跨 lane 的事件）
        const updateLane = (event as any).lane;
        if (typeof updateLane === "string" && updateLane !== lane.name) break;
        const t = event.event.type;
        if (t === "text_delta") {
          deltas.push(event.event.delta);
        } else if (t === "thinking_start") {
          if (thinkingSince === null) {
            thinkingSince = now();
            emit(ctx, runId, "reasoning_started", {});
          }
        } else if (t === "thinking_end" || t === "text_start" || t === "toolcall_start" || t === "done" || t === "error") {
          endReasoning();
        }
        break;
      }
      case "message_end":
      case "turn_end":
      case "run_end":
      case "operation_abort": {
        // 消息被打断 / 运行结束时还在推理：按已经推理的时长收尾
        endReasoning();
        break;
      }
      case "entry_added": {
        // 会话正文已经在 JsonlSessionRepo 落盘了（lane.prompt() 内部完成），这里
        // 只转发做 SSE 推送，绝不能再往 messages 表 INSERT——否则第 3 期把
        // messages 表退役时，存量数据会跟 JSONL 对不上（见 brief 的硬约束）。
        // 只有 type==="message" 的条目才对应一条可展示的聊天消息；compaction /
        // branch_summary / custom 条目不是消息，不转发成 message_saved。
        if (event.entry.type === "message") {
          const m = event.entry.message as any;
          // 只给模型看的说明（role:"custom", display:false）不推给前端，与
          // server/api.ts 的 jsonlMessages 同一口径。
          if (m.role === "custom" && m.display === false) break;
          emit(ctx, runId, "message_saved", {
            id: event.entry.id,
            role: m.role,
            content: hide(messageText(m)),
            data: hide(m),
            runId,
            createdAt: event.entry.timestamp,
          });
        }
        break;
      }
      case "tool_start": {
        const started = {
          callId: event.toolCallId,
          name: labelFor(event.toolName),
          args: hide(event.args),
        };
        emit(ctx, runId, "tool_started", started);
        forwardTool("tool_started", started);
        break;
      }
      case "tool_end": {
        // 工具执行完毕，把 actions 表里对应那行从 "approved" 推进到终态。
        //
        // 为什么这一步必须有：审批通过只是「允许执行」，actions 行停在 approved；
        // 真正执行完之后要落终态，否则界面上那条审批记录会永远显示成「已批准」而
        // 不是「已完成」，也拿不到 result。旧运行时在 perform() 的 try/catch 里做
        // 这件事（runtime.ts 的 `UPDATE actions SET status='completed',result=...`），
        // 迁移到 harness 后工具由 Harness 自己调用，perform() 那层外壳不复存在，
        // 这一步一度整个丢失——直到 Task 17 把默认运行时切过来、integration 测试
        // 第一次真正跑新路径才暴露出来（在那之前那些端到端用例跑的一直是旧路径）。
        //
        // 用 toolCallId 定位而不是重算 actionId：actions 表本来就存了 toolCallId，
        // 而 tool_end 事件正好带这个字段，不需要再拿 args 去做一次 sha。
        //
        // 只更新 status='approved' 的行：rejected / expired 的行不该被执行结果覆盖
        // （被拒绝的调用压根不会走到 tool_end，但万一状态机出别的岔子，限定条件能
        // 保证这里不会把一条「已拒绝」改写成「已完成」）。不需要审批的工具没有
        // actions 行，这条 UPDATE 影响 0 行，无副作用。
        //
        // 与旧实现的一处已知差异：旧的 perform() 对「对外有副作用的工具」失败时
        // 落 "unknown"（意为无法确定远端是否已经生效）而不是 "failed"，而 tool_end
        // 事件不携带「这个工具是否对外」的信息，这里统一落 "failed"。
        //
        // 这里是同步的事件回调，没法 await：写入排进本运行的事件链
        // （enqueueRunWrite），保证它先于下面的 tool_finished 落库——与原先同步
        // 写入时"先落终态、再发事件"的先后一致；运行收尾处 await eventsFlushed
        // 之后，这条更新也必然已经落库。
        const values = {
          status: event.isError ? "failed" : "completed",
          result: JSON.stringify(hide(event.result)),
          updatedAt: now(),
        };
        const toolCallId = event.toolCallId;
        enqueueRunWrite(runId, "actions.tool_end", () =>
          repo(Actions).update({ runId, toolCallId, status: "approved" }, values),
        );
        const finished = {
          callId: event.toolCallId,
          name: labelFor(event.toolName),
          isError: event.isError,
          result: hide(event.result),
        };
        emit(ctx, runId, "tool_finished", finished);
        forwardTool("tool_finished", finished);
        break;
      }
      case "usage": {
        // 成本累计（Phase 6）：pi-ai 按 model.cost 算好了每条 usage 行的 cost.total，这里按运行累加。
        // 终审 C1：lane.watch() 对 usage 事件不按 lane 过滤——主 lane 的订阅会收到子 lane 的 usage 行，
        // 不过滤的话父运行会把子运行的成本再加一遍。
        const usageLane = (event as any).lane;
        if (typeof usageLane === "string" && usageLane !== lane.name) break;
        const rec = runOf(runId);
        const u = (event as any).row?.usage as { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; cost?: { total?: number } } | undefined;
        const total = u?.cost?.total;
        const priced = typeof total === "number" && Number.isFinite(total) && total > 0;
        if (rec && priced) rec.cost = (rec.cost ?? 0) + total;
        if (!rec || !u) break;
        // 计量（计费 B2，设计 4.2）：缓存 tokens 当场累计；每次模型请求记一行 usage_events（按生效价算成本，Kumi 模型记积分）。
        // 写库排进本运行的事件链（不阻塞事件回调）；收尾前 await eventsFlushed 之后 rec 上的积分与估算成本都已累计完。
        rec.cacheReadTokens = (rec.cacheReadTokens ?? 0) + (u.cacheRead || 0);
        rec.cacheWriteTokens = (rec.cacheWriteTokens ?? 0) + (u.cacheWrite || 0);
        // 计费 B3：记下收到一次 usage，处理完（扣减落库或不用记）再 markUsageDone，下一次请求前据此等扣减落库
        rec.usageSeen = (rec.usageSeen ?? 0) + 1;
        const m = rec.meter;
        const usage = { input: u.input || 0, output: u.output || 0, cacheRead: u.cacheRead || 0, cacheWrite: u.cacheWrite || 0 };
        if (!m || !(usage.input || usage.output || usage.cacheRead || usage.cacheWrite)) {
          markUsageDone(rec);
          break;
        }
        const at = now();
        enqueueRunWrite(runId, "usage_events", async () => {
          try {
            const r = await meterModelUsage({ ...m, runId, usage, at });
            rec.credits = (rec.credits ?? 0) + r.credits;
            if (r.out) rec.creditsOut = true;
            // 连接上没填单价（pi-ai 算出 0）：runs.cost 按价目表的参考成本记，不再一直是 0
            if (!priced) rec.cost = (rec.cost ?? 0) + r.costMicros / 1_000_000;
          } finally {
            markUsageDone(rec);
          }
        });
        break;
      }
      case "queue_update": {
        // 排队中的插话（steer / followUp / nextRun）。custom 类型的排队写入不展示。
        // 只给模型看的隐藏消息（role:"custom", display:false，例如说要提问却没调 ask_user 时的提醒）不显示在排队里
        const items = (event.queues ?? [])
          .filter((q) => q.type === "message" && !((q as { message?: { role?: string; display?: boolean } }).message?.role === "custom" && (q as { message?: { display?: boolean } }).message?.display === false))
          .map((q) => ({
            entryId: q.entryId,
            kind: q.kind,
            text: hide(messageText((q as { message: unknown }).message)),
          }));
        emit(ctx, runId, "queue_updated", { items });
        break;
      }
      case "compaction_end": {
        // 见文件顶部 [E-3]：只有真正产出摘要（status==="completed"）才映射成
        // context_compacted，三种 reason 一视同仁；declined/failed 都不转发。
        if (event.status === "completed") {
          emit(ctx, runId, "context_compacted", {
            reason: event.reason,
            message:
              "较早的对话已压缩成摘要并保留在系统提示词中，原始会话不受影响。",
          });
        }
        break;
      }
      default:
        break;
    }
  });

  return () => {
    watch.unsubscribe();
    deltas.flush();
  };
}
