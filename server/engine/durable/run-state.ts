//「这个会话当前的 Kumi 运行」登记（迁移计划 §5.2 R3 / R6）。
//
// 一个 Kumi 会话 = 一个 Harness（host.ts），扩展（钩子、section）按会话构造一次、被多次运行复用。钩子拿到的只有
// HookApi（conversationId / taskId），没有 Kumi 的运行号；会话级互斥（sessions.activeRun）保证同一会话同一时刻只有一次
// 顶层运行，所以按 sessionId 登记「当前运行号」就够：wiring 在 submit 之前登记、运行收尾时注销，钩子 / section 用
// currentRun(sessionId) 取运行注册表（run-context.ts）里的整份记录（ctx、agent、tc、guard、meter…）。
// 子 Agent（恢复批 V3）跑在同一个 Harness 的子 conversation 上：钩子拿 api.conversationId，用 currentRun(sessionId, conversationId)
// 取子运行自己的登记（setConversationRun）。
import { runOf, type RunRecord } from "../run-context.ts";
import { ASK_REMINDERS, isCountReminder, isCurrencyReminder, stripLanguageAnchor, TOOL_REMINDERS } from "../../../shared/run-guard.ts";

const active = new Map<string, string>();
/** 子 conversation（call_agent 的任务拥有的子会话，恢复批 V3）的运行：`${sessionId}\0${conversationId}` → 运行号 */
const conversations = new Map<string, string>();
/** 根 conversation 的编号（pi-durable 的 ROOT_CONVERSATION_ID；这里不 import 运行时包，免得读路径也要加载它） */
const ROOT_CONVERSATION = "1";
const convKey = (sessionId: string, conversationId: unknown) => `${sessionId}\0${String(conversationId)}`;
const isRoot = (conversationId: unknown) => conversationId === undefined || conversationId === null || String(conversationId) === ROOT_CONVERSATION;

/** 运行开始（submit 之前）登记；返回注销函数（只删自己那次登记） */
export function setActiveRun(sessionId: string, runId: string): () => void {
  active.set(sessionId, runId);
  return () => {
    if (active.get(sessionId) === runId) active.delete(sessionId);
  };
}

/**
 * 子 conversation 上的运行（call_agent 子 Agent）：钩子 / section / 工具按 api.conversationId 找到它自己的运行登记
 * （子 Agent 的 agent、tc、运行保护、计量），不拿父运行的。返回注销函数（只删自己那次登记）。
 */
export function setConversationRun(sessionId: string, conversationId: unknown, runId: string): () => void {
  const k = convKey(sessionId, conversationId);
  conversations.set(k, runId);
  retired.delete(k);
  for (const wake of waiters.get(k)?.splice(0) ?? []) wake();
  waiters.delete(k);
  return () => {
    if (conversations.get(k) !== runId) return;
    conversations.delete(k);
    // 子运行收尾了：之后这个 conversation 上还没停下的钩子（例如父运行停止时正在准备的请求）不再等登记
    retired.add(k);
    for (const wake of waiters.get(k)?.splice(0) ?? []) wake();
    waiters.delete(k);
  };
}

/** 这个会话（某个 conversation）当前的运行号：不给 conversationId 或是根 conversation 时取顶层运行；子 conversation 只认自己登记的 */
export function activeRunId(sessionId: string, conversationId?: unknown): string | undefined {
  return isRoot(conversationId) ? active.get(sessionId) : conversations.get(convKey(sessionId, conversationId));
}

const waiters = new Map<string, (() => void)[]>();
/** 本进程里已收尾的子 conversation（不再等它登记） */
const retired = new Set<string>();

/** 子 conversation 的运行还没登记时最多等多久（重启后 resume：子 Agent 的生成 / 工具任务可能先于 call_agent 重跑补登记被调度） */
export const CHILD_RUN_WAIT_MS = 30_000;

/**
 * 同 currentRun，但子 conversation 的运行还没登记时等它登记（最多 timeoutMs）：重启后 harness.resume() 同时调度
 * 父运行里重跑的 call_agent 与子 conversation 里没跑完的生成 / 工具任务，后者的钩子、section、工具上下文要等前者补登记，
 * 否则会拿不到子运行（工具会用错上下文、系统提示词少节）。根 conversation 不等。
 */
export async function awaitRun(sessionId: string, conversationId: unknown, o: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<RunRecord | undefined> {
  const now = currentRun(sessionId, conversationId);
  const k = convKey(sessionId, conversationId);
  if (now || isRoot(conversationId) || retired.has(k) || o.signal?.aborted) return now;
  await new Promise<void>((resolve) => {
    const list = waiters.get(k) ?? [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = () => {
      if (timer) clearTimeout(timer);
      o.signal?.removeEventListener("abort", done);
      const l = waiters.get(k);
      const i = l?.indexOf(done) ?? -1;
      if (l && i >= 0) l.splice(i, 1);
      resolve();
    };
    list.push(done);
    waiters.set(k, list);
    // 任务被中止（父运行停止、Harness 关闭）时立即放开，不拖住中止
    o.signal?.addEventListener("abort", done, { once: true });
    timer = setTimeout(done, o.timeoutMs ?? CHILD_RUN_WAIT_MS);
    timer.unref?.();
  });
  return currentRun(sessionId, conversationId);
}

/** chord Context 上的中止信号（钩子 / section / 工具拿到的 context） */
export const signalOf = (context: unknown): AbortSignal | undefined => (context as { abortSignal?: AbortSignal } | undefined)?.abortSignal;

/** 这个会话（某个 conversation）当前运行的登记（没有在跑 / 已收尾时为 undefined）；conversationId 同 activeRunId */
export function currentRun(sessionId: string, conversationId?: unknown): RunRecord | undefined {
  const id = activeRunId(sessionId, conversationId);
  return id ? runOf(id) : undefined;
}


/** onYield 续一轮写进记录的是一条普通用户消息；正文是运行保护固定的提醒文字，读路径 / 事件按它隐藏 */
const NUDGE_TEXTS = new Set<string>(
  [...Object.values(ASK_REMINDERS), ...Object.values(TOOL_REMINDERS).flatMap((x) => Object.values(x))].map((t) => String(t).trim()),
);

/** 这条用户消息是不是运行保护补的隐藏提醒（会话里不显示） */
export function isNudgeText(text: string | undefined | null): boolean {
  return !!text && (NUDGE_TEXTS.has(stripLanguageAnchor(text).trim()) || isCountReminder(text) || isCurrencyReminder(text));
}

/** 要求重写整段回答的提醒（绝对化用语、多口径数字没跟对口径）：重写后的回答替换它前面那条回答（会话里不显示被替换的，门槛 H01） */
const REWRITE_TEXTS = new Set<string>([TOOL_REMINDERS.copyRule, TOOL_REMINDERS.grounding, TOOL_REMINDERS.cardText, TOOL_REMINDERS.leak, TOOL_REMINDERS.leakJudged, TOOL_REMINDERS.phantomCard, TOOL_REMINDERS.confirmedCard].flatMap((x) => Object.values(x)).map((t) => String(t).trim()));
/** 「声称有确认卡 / 还要确认」的重写提醒（phantomCard、confirmedCard）：重写稿要是还带元叙述（「我上一条说」），保留原回答、只删那一句 */
const CLAIM_REWRITE_TEXTS = new Set<string>([TOOL_REMINDERS.phantomCard, TOOL_REMINDERS.confirmedCard].flatMap((x) => Object.values(x)).map((t) => String(t).trim()));
export function isClaimRewriteText(text: string | undefined | null): boolean {
  return !!text && CLAIM_REWRITE_TEXTS.has(stripLanguageAnchor(text).trim());
}
export function isRewriteNudgeText(text: string | undefined | null): boolean {
  return !!text && (REWRITE_TEXTS.has(stripLanguageAnchor(text).trim()) || isCountReminder(text) || isCurrencyReminder(text));
}
