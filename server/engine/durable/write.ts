// durable 会话的写入辅助（迁移计划 §5.2 运行批：评审结论、本体动作结果、自动规则说明等服务端往会话里追加的消息）。
//
// 这类消息在 Kumi 里是 custom 消息（role "custom"、customType、display、details，agent-types.ts 的 CustomMessage）。durable 存储里一条
// 条目的 model 只能是 pi-ai 的 Message，所以写成 kumi.note 条目：
//   - model：[一条 user 消息]，正文是 custom 消息的文字——下一轮模型看得到（与旧轨道 convertToLlm 把 custom 当 user 一致）；
//   - data.message：原样的 custom 消息——读路径（read.ts displayMessage）按它还原 role / content / data，
//     GET /sessions/:id 读出来与旧路径一致。
// 写入要持有所有权：经进程内宿主（kumiHost）打开会话，用 write 提交——空闲时立即落进记录，正在运行时排到下一个边界。
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { defineEntry } from "@earendil-works/pi-durable";
import type { JsonValue } from "@earendil-works/chord";

/** 服务端追加的可见消息（原 custom 消息） */
export type KumiNoteMessage = {
  role: "custom";
  customType: string;
  content: string | { type: string; text?: string }[];
  display: boolean;
  details?: unknown;
  timestamp?: number;
};

export const KumiNoteEntry = defineEntry<{ message: JsonValue }>("kumi.note");

function noteText(m: KumiNoteMessage): string {
  return typeof m.content === "string" ? m.content : m.content.map((b) => (b.type === "text" ? (b.text ?? "") : "")).join("\n");
}

/** kumi.note 条目（不带所有权，供宿主内 / 测试直接 commit 用） */
export function noteEntry(message: KumiNoteMessage) {
  const m = { ...message, timestamp: message.timestamp ?? Date.now() };
  return {
    kind: KumiNoteEntry.kind,
    model: [{ role: "user" as const, content: [{ type: "text" as const, text: noteText(m) }], timestamp: m.timestamp }],
    data: { message: JSON.parse(JSON.stringify(m)) as JsonValue },
  };
}

/**
 * 往 durable 会话的根 conversation 追加一条可见消息。空闲时立即落进记录；正在运行时排到下一个边界。
 * 返回 write 提交的编号（不是条目号）。
 */
export async function appendDurableNote(workspaceId: string, sessionId: string, message: KumiNoteMessage): Promise<string> {
  const { kumiHost } = await import("./kumi-run.ts");
  const s = await kumiHost().open({ workspaceId, sessionId });
  const sub = await s.root.submit({ type: "write", entry: noteEntry(message) } as never, BACKGROUND_CONTEXT);
  return String((sub as { id?: unknown }).id ?? "");
}
