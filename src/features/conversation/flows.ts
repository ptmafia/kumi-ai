/**
 * 会话编排里不依赖 React 的部分：从 ConversationPage 原样搬出，由 useConversation 注入依赖后调用。
 * 抽成普通函数是为了能测（tests/conversation-flows.test.ts）——这些正是 Task 5、Task 9 修过好几轮的地方。
 * 这里不能 import "@/api"：它在模块顶层读 localStorage，Node 测试里没有。
 */
import { provisionalTitle } from "../../../shared/session-title";
import { splitUserContent, type ReferenceRef } from "../../../shared/references";
import type { ChatMessage } from "../../../shared/types";
import { shouldSendOutbox } from "./outbox";
import { resyncOutcome } from "./resync";
import { lastUserText } from "./runState";
import type { PendingApproval } from "./types";
import type { SendResult, SessionDetail } from "./useRunStream";
import { t } from "@/lib/i18n";

const errorMessage = (e: unknown) => (e as Error)?.message ?? String(e);
const statusOf = (e: unknown) => (e as { status?: number })?.status;
/** 没有 HTTP status 的加载失败：网络层失败、超时，或代理返回的不是 JSON */
const NETWORK_LOAD_FAILED = t("网络连接失败，请检查网络后重试。");

/**
 * 打开会话：加载 → 先把会话显示出来 → 再按规则取用 outbox（spec §6）。
 * 404 是"会话不存在"；403 是"没有权限看"（走查 K-27）；其他错误（网络断开、500、代理 502）原地报错并提供重试（I2，spec §14.2）。
 * 加载失败时不碰 outbox：重试成功后它还在，照原规则取用。
 * isStale：这次调用已经过期（切走了，或 StrictMode 的第一次 effect 被清理了）就什么都不做。
 */
export async function openConversation(deps: {
  load: () => Promise<SessionDetail>;
  takeOutbox: () => string | null;
  /** 不会 reject（发送失败在 sendWithResync 里处理）；带回发送结果 */
  send: (input: string) => Promise<SendResult | void>;
  /** 首页带来的第一条被硬拒绝（排队已满）、会话还是空的：撤掉这个为它新建的空会话，输入还回首页输入框 */
  discardEmpty?: (input: string) => Promise<void> | void;
  onLoaded: (d: SessionDetail) => void;
  onNotFound: () => void;
  /** 403：会话在、但我没有权限看（走查 K-27），message 是服务端的说明（可以请谁分享） */
  onForbidden: (message: string) => void;
  onError: (message: string) => void;
  isStale: () => boolean;
}): Promise<void> {
  let d: SessionDetail;
  try {
    d = await deps.load();
  } catch (e) {
    if (deps.isStale()) return;
    const status = statusOf(e);
    if (status === 404) deps.onNotFound();
    else if (status === 403) deps.onForbidden(errorMessage(e));
    else deps.onError(status === undefined ? NETWORK_LOAD_FAILED : errorMessage(e));
    return;
  }
  if (deps.isStale()) return;
  deps.onLoaded(d);
  const pending = deps.takeOutbox();
  if (!pending || !shouldSendOutbox(d)) return;
  const r = await deps.send(pending);
  if (r && rejectedForGood(r) && !deps.isStale()) await deps.discardEmpty?.(pending);
}

/**
 * 发送被真正的硬上限拒绝（排队已满，server/engine/run-queue.ts 的 queue_full）：这条消息没有发出、也不会自动开始。
 * 不出错误卡片（「重试」马上点也还是满的），输入还回输入框，提示原因。
 */
export const rejectedForGood = (r: SendResult): boolean => !r.ok && r.status === 429 && r.code === "queue_full";

/**
 * 发送一条输入。成功 → 清空草稿、安静刷新侧栏。
 * 409（会话正在运行）或网络错误：运行可能其实已经在服务端建好了——重新同步一次，再按服务端的真实状态
 * 处理草稿（resync.ts）：clear 清空（用户已经接着改了草稿时不动）、keep 保留、restore 还回输入框并提示原因。
 * 400 之类的错误不重新同步：错误和重试已经由 runState 显示在 pending 轮里。
 * 与搬迁前唯一的区别：返回的 promise 在重新同步结束后才 resolve（原来是发出重新同步就返回）；调用方都不依赖这个时点。
 */
export async function sendWithResync(
  deps: {
    send: (input: string) => Promise<SendResult>;
    load: () => Promise<SessionDetail>;
    setSending: (v: boolean) => void;
    setDraft: (update: (v: string) => string) => void;
    onResynced: (d: SessionDetail) => void;
    refreshQuietly: () => void;
    toastError: (message: string) => void;
  },
  input: string,
): Promise<SendResult> {
  deps.setSending(true);
  const r = await deps.send(input);
  deps.setSending(false);
  if (r.ok) {
    deps.setDraft(() => "");
    deps.refreshQuietly();
    return r;
  }
  if (rejectedForGood(r)) {
    deps.setDraft((v) => v || input);
    deps.toastError(r.message);
    return r;
  }
  if (r.status !== 409 && r.status !== undefined) return r;
  let d: SessionDetail;
  try {
    d = await deps.load();
  } catch {
    return r;
  }
  deps.onResynced(d);
  deps.refreshQuietly();
  // 重新同步会清掉发送失败的提示，所以按服务端的真实状态处理草稿
  const outcome = resyncOutcome(d, input, r.status);
  if (outcome === "clear") {
    deps.setDraft((v) => (v.trim() === input.trim() ? "" : v));
  } else if (outcome === "restore") {
    deps.setDraft((v) => v || input);
    deps.toastError(r.message);
  }
  return r;
}

/** args：修改后执行时改过的参数（只在 approved 时有效） */
export type ApprovalDecision = { approved: boolean; reason: string; alwaysAllow: boolean; args?: Record<string, unknown>; /** 「这次搭建里不再询问构建命令」 */ buildScope?: boolean; /** 「不，改成…」：拒绝并把 reason 当修改意见交回给 Kumi（T 可信与可控） */ revise?: boolean };

/**
 * 提交审批决策。"以后自动允许"要先调 auto-approve 再调 decision（基线 §1）；auto-approve 成功后安静刷新
 * 一次 bootstrap（M3）：否则前端的 Agent 配置里 autoApprove 还是旧值，之后在编辑器里整份保存会把它覆盖掉。
 * 409：这条审批已经处理或已过期（超时现在会发 approval_decided expired，卡片先换成「已过期」；多个标签页、晚到的点击仍可能 409）——移除卡片并说清没有生效。
 */
export async function decideApproval(
  deps: {
    post: (path: string, body: unknown) => Promise<unknown>;
    dismiss: (actionId: string) => void;
    refreshQuietly: () => void;
    toastError: (message: string) => void;
    /** 替用户在这个会话里说一句（挂起的确认点了「不，改成…」：没有运行在等，Kumi 新开一轮按这句重新准备） */
    ask?: (text: string) => void;
  },
  a: PendingApproval,
  d: ApprovalDecision,
): Promise<void> {
  try {
    if (d.alwaysAllow && a.tool) {
      await deps.post(`/agents/${a.agentId}/auto-approve`, { tool: a.tool, enabled: true });
      deps.refreshQuietly();
    }
    const revise = !d.approved && d.revise === true;
    await deps.post(`/actions/${a.actionId}/decision`, { approved: d.approved, reason: d.reason, ...(d.approved && d.args ? { args: d.args } : {}), ...(d.approved && d.buildScope && a.buildScope ? { scope: "build" } : {}), ...(revise ? { revise: true } : {}) });
    deps.dismiss(a.actionId);
    if (revise && a.expiresAt && deps.ask) deps.ask(t("不，改成：{text}", { text: d.reason }));
  } catch (e) {
    // 409：确认已经过期（或在别处处理过）——你这次的选择没有生效，照实说清，并告诉用户可以重新发起（调研 ③：不静默丢掉）
    if (statusOf(e) === 409) {
      deps.dismiss(a.actionId);
      deps.toastError(t("这张确认卡已经过期或处理过了，你刚才的选择没有生效；需要的话在对话里让 Kumi 重新提交"));
      return;
    }
    deps.toastError(errorMessage(e));
  }
}

/**
 * 服务端给"新会话"起的临时名（server/api.ts POST /sessions/:id/runs）：第一条输入按词组边界截到 32 字加「…」
 * （shared/session-title.ts）；也认旧写法「前 32 个字」，两边不同步部署时不误判。
 */
const provisionalNames = (messages: ChatMessage[]): string[] => {
  const first = messages.find((m) => m.role === "user");
  if (!first) return [];
  // 带附件 / 引用的第一条消息：临时名按用户原文起（与服务端一致）
  const text = splitUserContent(first.content ?? "").text.trim();
  return [provisionalTitle(text), text.slice(0, 32)];
};

/**
 * 自动命名后要不要补一次刷新（M2）：标题是在第一次运行发起后异步生成的，与运行并行；
 * 运行先结束时，run_finished 之后那次刷新拿到的还是临时名，而当前会话不参与轮询，之后就再也不会更新。
 * 条件：真实模型（mode === "live"，演示模式不生成标题）的第一次运行已经结束，并且名字仍然等于临时名。
 */
export function needsTitleRefresh(detail: SessionDetail): boolean {
  const [first, ...rest] = detail.runs;
  if (!first || rest.length || first.mode !== "live") return false;
  if (first.status === "running" || first.status === "awaiting_approval" || first.status === "queued") return false;
  return provisionalNames(detail.messages).some((p) => !!p && detail.session.name === p);
}

/**
 * 「重试」重发哪段输入（I5）：本页面里发过的（live.lastInput）优先；刚打开的页面没有，
 * 但最后一次运行失败并带着原因时（会补显示一个错误项），用最后一条用户消息，让「重试」可用。
 * 运行在 accept 之前就失败（LaneBusy、接受失败）时，这次的输入没有落库，最后一条用户消息是上一轮的：
 * 它早于这次运行创建，不能拿来重试，否则会把上一轮已经执行过的问题再发一遍（N1）。
 */
export function retryInputFor(
  lastInput: string | null,
  lastRun: { status: string; error?: string | null; createdAt?: number } | undefined,
  messages: ChatMessage[],
): string | null {
  if (lastInput) return lastInput;
  if (lastRun?.status !== "failed" || !lastRun.error) return null;
  const lastUser = messages.filter((m) => m.role === "user").at(-1);
  if (!lastUser || (lastRun.createdAt !== undefined && lastUser.createdAt < lastRun.createdAt)) return null;
  return lastUserText(messages);
}

/**
 * 「重试」时一起重发的引用：与 retryInputFor 同一套来源——本页面发过的就用当时带的引用；
 * 刚打开的页面用最后一条用户消息里的引用（条件与 retryInputFor 相同，不能重试时返回 undefined）。
 */
export function retryReferencesFor(
  lastInput: string | null,
  lastReferences: ReferenceRef[] | null,
  lastRun: { status: string; error?: string | null; createdAt?: number } | undefined,
  messages: ChatMessage[],
): ReferenceRef[] | undefined {
  if (lastInput) return lastReferences?.length ? lastReferences : undefined;
  if (retryInputFor(null, lastRun, messages) === null) return undefined;
  const lastUser = messages.filter((m) => m.role === "user").at(-1);
  const refs = lastUser ? splitUserContent(lastUser.content ?? "").refs : [];
  return refs.length ? refs : undefined;
}
