import type { MentionRef } from "../../../shared/mention";
/**
 * 首页 → 会话页之间传递"待发送的第一条输入"。首页先建会话、放进 outbox、再跳转；
 * 会话页加载后取出并发送——第一次运行失败时，错误与重试都在会话页原地显示（spec §6）。
 * 只在内存里，刷新页面即丢失（此时会话已存在，用户在会话页重新输入即可）。
 */
import type { ReferenceRef } from "../../../shared/references";
import type { SessionDetail } from "./useRunStream";
import type { ComposerAttachment } from "./Composer";

const box = new Map<string, string>();
/** 首页 @ 的资产：随第一条输入一起交给会话页发送 */
const refs = new Map<string, ReferenceRef[]>();
/** 首页选的 / 技能或模板（已经解析成请求体）与这一条的推理深度 */
/** mention：这一条由哪个 Agent 回答（会话里 @ 点名；不给 = 会话的主 Agent） */
/** attachments：首页上传、建会话时已认领进这个会话的附件（待发送）；previewUrl 是首页的本地预览，交给会话页继续用 */
export type OutboxExtras = {
  command?: { template: string; args: string[] } | { skill: string; input?: string };
  reasoningLevel?: string | null;
  mention?: MentionRef | null;
  attachments?: ComposerAttachment[];
};
const extras = new Map<string, OutboxExtras>();
export const setOutbox = (sessionId: string, input: string, references?: ReferenceRef[], more?: OutboxExtras) => {
  box.set(sessionId, input);
  if (references?.length) refs.set(sessionId, references);
  else refs.delete(sessionId);
  if (more?.command || more?.reasoningLevel || more?.mention || more?.attachments?.length) extras.set(sessionId, more);
  else extras.delete(sessionId);
};
/** 取出 outbox 里这条输入的命令与推理深度（取一次就没了） */
export function takeOutboxExtras(sessionId: string): OutboxExtras | null {
  const v = extras.get(sessionId) ?? null;
  extras.delete(sessionId);
  return v;
}
export function takeOutbox(sessionId: string): string | null {
  const v = box.get(sessionId) ?? null;
  box.delete(sessionId);
  return v;
}
/** 取出 outbox 里这条输入带的引用（取一次就没了） */
export function takeOutboxReferences(sessionId: string): ReferenceRef[] | null {
  const v = refs.get(sessionId) ?? null;
  refs.delete(sessionId);
  return v;
}

/**
 * 取出的 outbox 要不要真的发：只有会话既没有在途运行、也没有任何消息时才发（它确实是第一条）。
 * 否则说明这条输入已经发出过（例如 StrictMode 下 effect 跑了两次、或加载前就切走又切回来），丢弃，不重复发送。
 */
export const shouldSendOutbox = (detail: SessionDetail) => !detail.session.activeRun && detail.messages.length === 0;
