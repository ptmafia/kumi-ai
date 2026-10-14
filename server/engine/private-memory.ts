// 共享会话里的个人记忆（安全复审 N / M5）：会话分享给别人查看 / 编辑时，主人的个人记忆不能借会话露出去——
// 「用到」里的记忆出处（名字就是记忆内容的摘录）、search_memory 的结果、保存 / 删除个人记忆的提示，对不是会话主人的人
// 一律换成「个人记忆（仅会话主人可见）」。会话详情（readSessionDetail）与运行事件流（GET /runs/:id/events）都过这一层。
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import type { SourceRef } from "../../shared/sources.ts";

export const PRIVATE_MEMORY_TEXT = msg("个人记忆（仅会话主人可见）");
/** search_memory 在事件里的名字（tool_started / tool_finished 的 name 是标签） */
const SEARCH_MEMORY = new Set(["search_memory", "检索记忆"]);

export type MemoryMask = { text: string };
/** 遮住的记忆出处的 id 前缀（前端据此不给「管理」） */
export const PRIVATE_SOURCE_PREFIX = "private:";

/** 这个人看这个会话要不要遮住个人记忆：不是会话主人就遮（系统身份也遮——它没有主人的记忆可言） */
export function memoryMaskFor(viewer: string | undefined, owner: string | null | undefined, locale: Locale = "zh"): MemoryMask | null {
  if (viewer && owner && viewer === owner) return null;
  return { text: translate(locale, PRIVATE_MEMORY_TEXT) };
}

export function maskSources<T extends SourceRef>(items: T[], m: MemoryMask): T[] {
  return items.map((s, i) => (s.kind === "memory" ? { ...s, id: `${PRIVATE_SOURCE_PREFIX}${i}`, name: m.text } : s));
}

const isSearchMemoryResult = (msgLike: { role?: unknown; data?: { toolName?: unknown } | null }) =>
  msgLike?.role === "toolResult" && SEARCH_MEMORY.has(String(msgLike.data?.toolName ?? ""));

/** 会话详情里的一条消息（ChatMessage：content 是文字，data 是原消息） */
export function maskMessage<T extends { role: string; content: string; data: any }>(m: T, mask: MemoryMask): T {
  if (!isSearchMemoryResult(m)) return m;
  return { ...m, content: mask.text, data: { ...m.data, content: [{ type: "text", text: mask.text }], details: undefined } };
}

/** 运行事件流里的一条事件 */
export function maskEvent<T extends { type: string; data: any }>(e: T, mask: MemoryMask): T {
  const d = e.data;
  if (!d || typeof d !== "object") return e;
  if (e.type === "sources_used" && Array.isArray(d.items)) return { ...e, data: { ...d, items: maskSources(d.items, mask) } };
  if (e.type === "message_saved" && isSearchMemoryResult(d)) return { ...e, data: { ...d, content: mask.text, data: { ...d.data, content: [{ type: "text", text: mask.text }], details: undefined } } };
  if (e.type === "tool_finished" && SEARCH_MEMORY.has(String(d.name ?? ""))) return { ...e, data: { ...d, result: { content: [{ type: "text", text: mask.text }] } } };
  if ((e.type === "memory_saved" || e.type === "memory_forgotten") && d.personal) return { ...e, data: { ...d, name: mask.text } };
  return e;
}
