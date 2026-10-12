/**
 * 会话条目的两条元信息（pi-durable 迁移 R4）：
 * - 耗时：durable 运行时在 message_saved / 会话详情里给 assistant（模型响应耗时）与 toolResult（工具耗时）带 durationMs，
 *   顶层或 data 里都可能有；旧运行时没有，返回 undefined（界面就不显示）。
 * - 隐藏条目：只给模型看的提示（role custom 且 display:false，或 kumi.hidden 条目）不渲染成消息。服务端读会话详情时
 *   已经过滤，这里是兜底（实时事件、旧数据）。
 */
import type { ChatMessage } from "../../../shared/types";

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined);

/** 这条消息的耗时（毫秒）：先读顶层 durationMs，再读 data.durationMs */
export function messageDurationMs(m: Pick<ChatMessage, "data"> & { durationMs?: unknown }): number | undefined {
  return num(m.durationMs) ?? num(m.data?.durationMs);
}

/** 只给模型看、不该出现在会话里的条目 */
export function isHiddenMessage(m: Pick<ChatMessage, "role" | "data"> | null | undefined): boolean {
  if (!m) return false;
  const d = m.data ?? {};
  if (d.kind === "kumi.hidden" || d.type === "kumi.hidden" || d.customType === "kumi.hidden") return true;
  if (m.role === "custom" && d.display === false) return true;
  return typeof d.customType === "string" && d.customType.startsWith("kumi.") && d.display === false;
}
