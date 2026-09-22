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
import { BACKGROUND_CONTEXT, type AgentLane, type HarnessEvent } from "@earendil-works/pi-agent-core";
import { emit } from "../runtime";
import type { Context } from "../store";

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
): Promise<() => void> {
  let turnCounter = 0;
  const watch = await lane.watch(BACKGROUND_CONTEXT);

  watch.start((event: HarnessEvent) => {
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
        if (event.event.type === "text_delta") {
          emit(ctx, runId, "text_delta", { delta: event.event.delta });
        }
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
          emit(ctx, runId, "message_saved", {
            id: event.entry.id,
            role: m.role,
            content: messageText(m),
            data: m,
            runId,
            createdAt: event.entry.timestamp,
          });
        }
        break;
      }
      case "tool_start": {
        emit(ctx, runId, "tool_started", {
          callId: event.toolCallId,
          name: labelFor(event.toolName),
          args: event.args,
        });
        break;
      }
      case "tool_end": {
        emit(ctx, runId, "tool_finished", {
          callId: event.toolCallId,
          name: labelFor(event.toolName),
          isError: event.isError,
          result: event.result,
        });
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

  return () => watch.unsubscribe();
}
