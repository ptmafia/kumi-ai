// runs.lane 的写法（恢复批 V3）：durable 下 call_agent 的子运行跑在任务拥有的子 conversation 上，runs.lane 记 `conv:<子 conversation 号>`，
// 会话详情按它读子 Agent 的消息。旧运行时的 `sub:<runId>`（子 lane）与迁来的老会话（durable/migrate-sessions.ts）不受影响。
// 单独成文件：读路径（session-read.ts）只要这两个函数，不加载 pi-durable 运行时。

/** 子运行的 runs.lane */
export const conversationLane = (conversationId: unknown): string => `conv:${String(conversationId)}`;

/** runs.lane → 子 conversation 号；不是 durable 子运行的 lane 返回 undefined */
export function laneConversation(lane: string | null | undefined): number | undefined {
  const m = /^conv:(\d+)$/.exec(lane ?? "");
  return m ? Number(m[1]) : undefined;
}
