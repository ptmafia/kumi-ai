/**
 * 被接管 / 重试取代的半截回答（稳定性审查 I3：kill -9 / 同一 INSTANCE_ID 两进程，运行被别的进程接管后从头重新生成，
 * 会话里同一段回答显示两遍——827 字 / aborted 的半截 + 4354 字 / stop 的完整回答）。
 * 规则：一条中断（stopReason = "aborted"）的助手消息，同一运行里在它之后、下一条用户消息之前还有助手消息（重新生成的回答）时收起：
 * 没有调用的整条不显示（"all"），带调用的只去掉文字、步骤照旧（"text"）。用户真正手动停止的回答后面没有同一运行的助手消息，照常显示。
 * 会话详情（server/engine/session-read.ts）与运行中（src/features/conversation/model.ts）用同一个函数，两条渲染路径一致。
 */
type MessageLike = { id: string; role?: string; runId?: string | null; data?: unknown };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export function supersededAborted(messages: readonly MessageLike[]): Map<string, "all" | "text"> {
  const out = new Map<string, "all" | "text">();
  // 每个运行里还没被取代的中断消息；中间出现用户消息（插话 / 新的提问）就不算重新生成——那段半截是用户看过、接着说话的上下文
  let pending: MessageLike[] = [];
  for (const m of messages) {
    if (m.role === "user") {
      pending = [];
      continue;
    }
    if (m.role !== "assistant" || !m.runId) continue;
    for (const x of pending.filter((p) => p.runId === m.runId)) {
      const d = x.data as Record<string, unknown>;
      const calls = Array.isArray(d.content) && d.content.some((b) => isObj(b) && b.type === "toolCall");
      out.set(x.id, calls ? "text" : "all");
    }
    pending = pending.filter((p) => p.runId !== m.runId);
    if (isObj(m.data) && m.data.stopReason === "aborted") pending.push(m);
  }
  return out;
}
