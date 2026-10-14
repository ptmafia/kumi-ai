// 等人处理（docs/superpowers/specs/2026-10-08-interactive-ui-design.md §3.3.2）：工具确认（server/engine/approval.ts）与
// 提问（ask_user，server/engine/cards/ask-user.ts）共用的暂停与恢复机制。从审批钩子里抽出来，行为不变：
//
//   - 进程内 resolver：等待方先登记（openWait）再让 actions 行可见，处理方（decideApproval / answerQuestion）先取走
//     resolver（takeWaiter）、落库，再唤醒——取走后计时器与 releasePendingWaits 不会抢跑。
//   - 跨实例：处理可能由别的实例写进 actions 行，本进程没人唤醒；等待期间每 APPROVAL_POLL_MS 读一次自己的行兜住。
//   - 超时：Agent 的 approvalTimeoutSeconds（默认 30 分钟），到点按调用方给的结果落定（确认 = 拒绝；提问 = 没人回答，不是错误）。
//   - 等了 1 分钟还没人处理：调用方给的提醒（站内通知）。
//   - 等待时间不算进运行时限：按运行累计（这次运行与它的顶层运行都算），runTimeLeftMs 扣掉它。
//   - 运行被取消 / 超时：releasePendingWaits(runId, reason) 解除这次运行名下所有等待（确认按拒绝、提问按没人回答）。
//   - 等你的时间不算运行用时（第四轮走查后裁定）：按运行记「在等人」的区间（重叠的等待只算一次），等待结束时写
//     runs.waitedMs，开始、结束各向顶层运行发一条 run_wait { waitedMs, waitingSince }——前端的「运行中 · N」等你时停住，
//     刷新后靠重放这条事件接着停 / 走；结束行「用时 N」= 结束 − 开始 − waitedMs。
// 等待期间 runs.status 是 awaiting_approval（含义是「等人处理」，前端按待处理项的 kind 显示「等你确认」或「等你回答」）。
import { repo } from "../db/data-source.ts";
import { Runs } from "../db/entities.ts";
import { rootRunOf } from "./run-tree";

type Waiter = { runId: string; settle: (v: unknown) => void; onRelease: (reason: string) => unknown };
/** actionId → 等待方。actionId 是内容寻址的哈希，跨运行不会撞；进程重启后清空（「崩溃后不重复问」靠 actions 行） */
const pending = new Map<string, Waiter>();

const waitStarts = new Map<string, { runs: string[]; t: number }>();
const waitTotals = new Map<string, number>();

/** 这次运行到现在为止等人处理的总时长（含正在等的） */
export function approvalWaitMs(runId: string, at = Date.now()): number {
  let n = waitTotals.get(runId) ?? 0;
  for (const w of waitStarts.values()) if (w.runs.includes(runId)) n += at - w.t;
  return n;
}
/** 运行结束时清掉累计 */
export function clearApprovalWait(runId: string): void {
  waitTotals.delete(runId);
  waitClocks.delete(runId);
}

// ---- 等你的时间（不算进运行用时）：每个运行一只钟，有等待开着时在走；重叠的等待只算一次
type WaitClock = { active: number; since: number; total: number };
const waitClocks = new Map<string, WaitClock>();
/** 这次运行等人处理的时间：waitedMs = 已经结束的等待累计（重叠只算一次），waitingSince = 正在等时从什么时候开始 */
export function runWaitState(runId: string): { waitedMs: number; waitingSince: number | null } {
  const c = waitClocks.get(runId);
  return { waitedMs: c?.total ?? 0, waitingSince: c && c.active > 0 ? c.since : null };
}
/** 这次运行（或它名下的子运行）现在正卡在等人处理上（停机排空用：这样的运行不值得等，见 concurrency.ts 的 finishHarnessRuns） */
export const waitingOnHuman = (runId: string): boolean => (waitClocks.get(runId)?.active ?? 0) > 0;
/** 每个运行的落库与事件串行（先开始后结束，不会乱序覆盖） */
const publishChains = new Map<string, Promise<void>>();
function publishWait(runId: string, root: boolean): void {
  const state = runWaitState(runId);
  const prev = publishChains.get(runId) ?? Promise.resolve();
  const next = prev
    .then(async () => {
      const row = await repo(Runs).findOne({ where: { id: runId }, select: { id: true, workspaceId: true } });
      if (!row) return;
      await repo(Runs).update({ id: runId }, { waitedMs: Math.round(state.waitedMs) });
      // 前端只订阅顶层运行：子运行的等待也记在顶层的钟上（openWait 把两者都登记了），事件只发给顶层
      if (root) {
        const { emit } = await import("../runtime");
        emit({ workspaceId: row.workspaceId } as Parameters<typeof emit>[0], runId, "run_wait", { waitedMs: Math.round(state.waitedMs), waitingSince: state.waitingSince });
      }
    })
    .catch(() => undefined);
  publishChains.set(runId, next);
  void next.finally(() => {
    if (publishChains.get(runId) === next) publishChains.delete(runId);
  });
}
/** 测试用：等这次运行的等待时间落库、事件发出 */
export const waitPublished = (runId: string): Promise<void> => publishChains.get(runId) ?? Promise.resolve();
function clockOpen(runs: string[], root: string, t: number): void {
  for (const r of runs) {
    const c = waitClocks.get(r) ?? { active: 0, since: t, total: 0 };
    if (c.active++ === 0) c.since = t;
    waitClocks.set(r, c);
    if (c.active === 1) publishWait(r, r === root);
  }
}
function clockClose(runs: string[], root: string, t: number): void {
  for (const r of runs) {
    const c = waitClocks.get(r);
    if (!c || c.active === 0) continue;
    if (--c.active === 0) {
      c.total += Math.max(0, t - c.since);
      publishWait(r, r === root);
    }
  }
}
/** 运行还剩多少时间：已用时间扣掉等人处理的时间 */
export function runTimeLeftMs(o: { startedAt: number; limitMs: number; waitedMs: number; now: number }): number {
  return Math.max(0, o.limitMs - (o.now - o.startedAt - o.waitedMs));
}

let pollMs = Math.max(20, Number(process.env.APPROVAL_POLL_MS) || 1000);
export function _setApprovalPollMsForTests(ms: number | undefined) {
  pollMs = ms === undefined ? Math.max(20, Number(process.env.APPROVAL_POLL_MS) || 1000) : Math.max(5, ms);
}
let remindMs = 60_000;
export function _setApprovalRemindMsForTests(ms: number | undefined) {
  remindMs = ms ?? 60_000;
}

export type WaitHandle<T> = {
  readonly actionId: string;
  readonly promise: Promise<T>;
  readonly settled: boolean;
  /** 唯一的落定入口（重复调用无害） */
  settle(v: T): void;
  /** 撤销登记（INSERT 失败时；等待结束时 waitForHuman 自己会调） */
  unregister(): void;
};

/**
 * 登记一个等待方。必须在 actions 行以「待处理」状态可见之前调用（见文件头），INSERT 失败时 unregister。
 * onRelease：运行被取消 / 超时时（releasePendingWaits）这次等待按什么结果落定。
 */
export function openWait<T>(o: { actionId: string; runId: string; onRelease: (reason: string) => T }): WaitHandle<T> {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  let settled = false;
  const root = rootRunOf(o.runId);
  const clockRuns = [...new Set([o.runId, root])];
  let clockOpened = true;
  const stopClock = () => {
    if (!clockOpened) return;
    clockOpened = false;
    clockClose(clockRuns, root, Date.now());
  };
  const settle = (v: T) => {
    if (settled) return;
    settled = true;
    stopClock();
    const w = waitStarts.get(o.actionId);
    if (w) {
      waitStarts.delete(o.actionId);
      for (const r of w.runs) waitTotals.set(r, (waitTotals.get(r) ?? 0) + (Date.now() - w.t));
    }
    resolve(v);
  };
  const waiter: Waiter = { runId: o.runId, settle: settle as (v: unknown) => void, onRelease: o.onRelease };
  pending.set(o.actionId, waiter);
  waitStarts.set(o.actionId, { runs: clockRuns, t: Date.now() });
  clockOpen(clockRuns, root, Date.now());
  return {
    actionId: o.actionId,
    promise,
    get settled() {
      return settled;
    },
    settle,
    unregister: () => {
      if (pending.get(o.actionId) === waiter) {
        pending.delete(o.actionId);
        waitStarts.delete(o.actionId);
      }
      stopClock();
    },
  };
}

/** 这个等待方还在本进程里登记着（计时器只在这时生效） */
const registered = (h: WaitHandle<unknown>) => pending.get(h.actionId)?.settle === (h.settle as unknown);

/**
 * 等人处理：计时器、跨实例轮询、一段时间没人处理的提醒，以及 runs.status 的「等人处理」标记。
 *   poll：读自己的 actions 行，已经处理了就返回结果，否则 undefined；
 *   onTimeout：到点按什么结果落定；remind：等了一段时间还没人处理时调用一次。
 */
export async function waitForHuman<T>(
  h: WaitHandle<T>,
  o: {
    runId: string;
    timeoutMs: number;
    onTimeout: () => T;
    poll: () => Promise<T | undefined>;
    /** stillWaiting：发通知前再问一次——提醒自己要查库，查完可能已经有人处理了 */
    remind?: (stillWaiting: () => boolean) => Promise<void>;
    /**
     * durable 轨道（恢复批 V2）：钩子的中止信号。Harness 关闭（停机、所有权被接管）时中止：等待以 WaitAbortedError 结束，
     * 不按超时 / 拒绝落定、不改 actions 行，也不把运行改回 running——重开后钩子重跑，接着等同一张审批卡。
     */
    signal?: AbortSignal;
  },
): Promise<T> {
  let aborted = false;
  const onAbort = () => {
    if (h.settled) return;
    aborted = true;
    // 不经 settle：settle 会把等待时长算进运行；这里只让等待方以中止结束
    rejectAborted?.(new WaitAbortedError());
  };
  let rejectAborted: ((e: Error) => void) | undefined;
  const abortable = o.signal
    ? new Promise<never>((_, reject) => {
        rejectAborted = reject;
      })
    : undefined;
  abortable?.catch(() => undefined);
  if (o.signal?.aborted) onAbort();
  else o.signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => {
    if (registered(h as WaitHandle<unknown>)) h.settle(o.onTimeout());
  }, o.timeoutMs);
  // 「还在等人」以等待方是否仍登记为准，不看 h.settled：处理方 takeWaiter 取走等待方之后、落库
  // 唤醒之前（pg 上这段要几次往返），h.settled 仍是 false——只看它的话，人已经点了确认，
  // 提醒照样发出一条「还在等你确认」。与上面超时计时器的判断一致。
  const stillWaiting = () => registered(h as WaitHandle<unknown>);
  /** 在途的提醒：等待结束时等它写完，不让通知在等待（乃至运行）结束之后才落库 */
  let reminding: Promise<void> | undefined;
  const remind = o.remind
    ? setTimeout(() => {
        if (stillWaiting()) reminding = o.remind!(stillWaiting).catch(() => undefined);
      }, remindMs)
    : undefined;
  remind?.unref?.();
  let polling = false;
  const poller = setInterval(() => {
    if (h.settled || polling) return;
    polling = true;
    // 整段 catch：repo() 在数据源已关闭时同步抛错（测试里模拟崩溃的用例会遇到），不能变成 uncaughtException
    (async () => {
      const v = await o.poll();
      if (v !== undefined && !h.settled) h.settle(v);
    })()
      .catch(() => undefined)
      .finally(() => {
        polling = false;
      });
  }, pollMs);
  // 轮询不该独自撑着进程不退出（等待方 promise 已经在撑）
  poller.unref();
  try {
    if (!h.settled && !aborted) await repo(Runs).update({ id: o.runId }, { status: "awaiting_approval" });
    return await (abortable ? Promise.race([h.promise, abortable]) : h.promise);
  } finally {
    o.signal?.removeEventListener("abort", onAbort);
    clearInterval(poller);
    clearTimeout(timer);
    if (remind) clearTimeout(remind);
    h.unregister();
    if (reminding) await reminding;
    // 中止（关闭 / 交接）时运行还没结束：保持「等人处理」，重开后接着等
    if (!aborted)
      await repo(Runs)
        .update({ id: o.runId }, { status: "running" })
        .catch(() => undefined);
  }
}

/** 等人处理被钩子的中止信号打断（Harness 关闭）：这次等待没有结果，审批卡仍然有效 */
export class WaitAbortedError extends Error {
  constructor() {
    super("等待被中止（服务关闭或会话交接），重开后接着等");
    this.name = "AbortError";
  }
}

/**
 * 处理方取走等待方（同步）：之后计时器与 releasePendingWaits 都不再认它，处理方保证落库后一定调用返回的函数
 * （落库失败时也要按失败的结果唤醒，免得等待方挂到永远）。本进程没有等待方时返回 undefined——驱动实例会在轮询里落定。
 */
export function takeWaiter<T = unknown>(actionId: string): ((v: T) => void) | undefined {
  const w = pending.get(actionId);
  if (!w) return undefined;
  pending.delete(actionId);
  return w.settle as (v: T) => void;
}

/**
 * 解除某次运行名下所有仍在等人处理的等待（原 forceRejectPendingApprovals）：确认按拒绝、提问按没人回答，结果由各自的
 * onRelease 决定。等待方醒来后照常落库（确认落 rejected、提问落 expired），审计记录完整。必须与 lane.requestAbort()
 * 一起调用：requestAbort 拦住下一次被 gate 挡住的操作，这里解除当前卡在等待里的这一次。返回唤醒了几个。
 */
export function releasePendingWaits(runId: string, reason: string): number {
  let n = 0;
  for (const [aid, w] of [...pending]) {
    if (w.runId !== runId) continue;
    pending.delete(aid);
    w.settle(w.onRelease(reason));
    n++;
  }
  return n;
}
