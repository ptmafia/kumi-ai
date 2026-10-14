// durable 会话的写入辅助（迁移计划 §5.2 运行批：评审结论、本体动作结果、自动规则说明等服务端往会话里追加的消息）。
//
// 这类消息在 Kumi 里是 custom 消息（role "custom"、customType、display、details，agent-types.ts 的 CustomMessage）。durable 存储里一条
// 条目的 model 只能是 pi-ai 的 Message，所以写成 kumi.note 条目：
//   - model：[一条 user 消息]，正文是 custom 消息的文字——下一轮模型看得到（与旧轨道 convertToLlm 把 custom 当 user 一致）；
//   - data.message：原样的 custom 消息——读路径（read.ts displayMessage）按它还原 role / content / data，
//     GET /sessions/:id 读出来与旧路径一致。
// 写入要持有所有权：经进程内宿主（kumiHost）打开会话，用 write 提交——空闲时立即落进记录，正在运行时排到下一个边界。
// 多实例部署下写完就交出所有权（withOneShotSession）；会话被别的实例占着时排进待写队列重试，不丢、不抛给调用方。
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { defineEntry } from "@earendil-works/pi-durable";
import type { JsonValue } from "@earendil-works/chord";
import type { HostedSession, OpenOptions } from "./host.ts";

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

const warn = (what: string, e: unknown) => console.warn(`[durable-write] ${what}：` + (e instanceof Error ? e.message : String(e)));

/** 多实例部署（设了 INSTANCE_ID）：一次性用完会话就交出所有权，别的实例马上能接手（与 kumi-run.ts releaseAfterRun 同一判断） */
const multiInstance = () => !!process.env.INSTANCE_ID;

/**
 * 一次性用一下会话（写一条说明、切分支、打标签、读分支上下文）：经宿主 use 打开并持有，用完 release；多实例部署下随即
 * closeIfIdle 交出所有权——否则租约留在本实例，别的实例要等空闲回收（SESSION_IDLE_MS，缺省 10 分钟）才打得开这个会话。
 * 会话正被本进程的运行持有 / 有活时 closeIfIdle 不关，由运行收尾释放。fn 的第二个参数：会话是不是这次新打开的。
 */
export async function withOneShotSession<T>(
  workspaceId: string,
  sessionId: string,
  fn: (s: HostedSession, created: boolean) => Promise<T>,
  options: OpenOptions = {},
): Promise<T> {
  const { kumiHost } = await import("./kumi-run.ts");
  const host = kumiHost();
  const u = await host.use({ workspaceId, sessionId }, options);
  try {
    return await fn(u.session, u.created);
  } finally {
    u.release();
    if (multiInstance()) await host.closeIfIdle(sessionId).catch((e) => warn("用完会话后交出所有权失败", e));
  }
}

/** 空闲会话上的写入一般立即落定；等它落定再交出所有权，最多等这么久（会话恰好开始运行时写入要排到边界，不一直等） */
const WRITE_SETTLE_MS = 5000;

async function writeNotes(workspaceId: string, sessionId: string, messages: readonly KumiNoteMessage[]): Promise<string> {
  return withOneShotSession(workspaceId, sessionId, async (s) => {
    // 没有输入在跑：写入马上落定，等它（多实例下随后关掉会话交出所有权）；正在运行：排到下一个边界，不等
    const idle = !(await s.busy(false));
    let last: { id?: unknown; wait?: (c: unknown) => Promise<unknown> } | undefined;
    for (const message of messages) last = (await s.root.submit({ type: "write", entry: noteEntry(message) } as never, BACKGROUND_CONTEXT)) as typeof last;
    if (idle && last?.wait) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([last.wait(BACKGROUND_CONTEXT).catch(() => undefined), new Promise((r) => (timer = setTimeout(r, WRITE_SETTLE_MS)))]);
      clearTimeout(timer);
    }
    return String(last?.id ?? "");
  });
}

// ---- 会话被别的实例占着（SessionBusyError）时的待写队列：按会话排队、退避重试，不丢 ----

type PendingNotes = { workspaceId: string; sessionId: string; messages: KumiNoteMessage[]; attempt: number; firstAt: number; timer?: ReturnType<typeof setTimeout> };
const pendingNotes = new Map<string, PendingNotes>();
const pendingKey = (workspaceId: string, sessionId: string) => `${workspaceId}\u0000${sessionId}`;
let retryBaseMs = 1000;
const RETRY_MAX_MS = 30_000;
/** 排队超过这么久仍写不进去就放弃（只记日志）：别的实例长时间占着会话，说明那边出了问题 */
const PENDING_MAX_AGE_MS = 30 * 60_000;

function scheduleRetry(p: PendingNotes): void {
  const delay = Math.min(RETRY_MAX_MS, retryBaseMs * 2 ** Math.min(p.attempt, 10));
  p.timer = setTimeout(() => void retryPending(p), delay);
  p.timer.unref?.();
}

async function retryPending(p: PendingNotes): Promise<void> {
  const key = pendingKey(p.workspaceId, p.sessionId);
  if (pendingNotes.get(key) !== p) return;
  const batch = [...p.messages];
  try {
    await writeNotes(p.workspaceId, p.sessionId, batch);
    p.messages.splice(0, batch.length);
    if (p.messages.length) {
      p.attempt = 0;
      scheduleRetry(p);
    } else pendingNotes.delete(key);
  } catch (e) {
    const { SessionBusyError } = await import("./host.ts");
    if (e instanceof SessionBusyError && Date.now() - p.firstAt < PENDING_MAX_AGE_MS) {
      p.attempt++;
      scheduleRetry(p);
      return;
    }
    pendingNotes.delete(key);
    warn(`会话 ${p.sessionId} 的 ${batch.length} 条待写说明放弃写入`, e);
  }
}

/**
 * 往 durable 会话的根 conversation 追加一条可见消息。空闲时立即落进记录；正在运行时排到下一个边界。
 * 返回 write 提交的编号（不是条目号）。会话正由另一个实例占着（SessionBusyError）时不抛错：排进本进程的待写队列，
 * 退避重试直到写进去（同一会话的待写说明保持先后顺序），返回空串。
 */
export async function appendDurableNote(workspaceId: string, sessionId: string, message: KumiNoteMessage): Promise<string> {
  const key = pendingKey(workspaceId, sessionId);
  const queued = pendingNotes.get(key);
  if (queued) {
    // 前面还有没写进去的：排在它们后面，保持顺序
    queued.messages.push(message);
    return "";
  }
  try {
    return await writeNotes(workspaceId, sessionId, [message]);
  } catch (e) {
    const { SessionBusyError } = await import("./host.ts");
    if (!(e instanceof SessionBusyError)) throw e;
    const p: PendingNotes = { workspaceId, sessionId, messages: [message], attempt: 0, firstAt: Date.now() };
    pendingNotes.set(key, p);
    scheduleRetry(p);
    return "";
  }
}

/** 测试用：重试间隔基数、待写条数 */
export function _setNoteRetryMsForTests(ms: number): void {
  retryBaseMs = ms;
}
export function _pendingNoteCount(): number {
  let n = 0;
  for (const p of pendingNotes.values()) n += p.messages.length;
  return n;
}
