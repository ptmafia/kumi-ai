// 长时间取数的分步进度（借 TIS ChatBI「每步推进度」的思路，但只推用户看得懂的文字；见 shared/live-progress.ts）。
//
// 通道：实时取数（live.ts）在分段取完、限流等待、拆小再取、按商品读库存时调 progress 回调 →
// compute_metric / query_objects 给这次调用建的 reporter（节流：最多每 300 毫秒推一次，结束时把最后一次推出去）→
// 运行事件 tool_progress { callId, items }（runtime.ts emit：写 events 表、唤醒 SSE；刷新 / 断线重连时随事件重放）→
// 前端 runState 记在这一步上，工作卡片显示；tool_finished 到了就整条换成结果，进度不留在历史里。
//
// 不走工具的 onUpdate：durable 的 onUpdate 写 api.details，工具结果没给 details 时最后一次 details 会变成结果的 details
// （留在历史里冒充结果）。这里只是旁路通知：不改工具结果、不进模型上下文、不改取数（回调抛错一律吞掉）。
//
// 取数的调用方很多（指标、明细、关系遍历、背景附带…），不逐层传参：工具调用期间用 AsyncLocalStorage 挂上 reporter，
// live.ts 的 progressSink 在 LiveQuery.onProgress 没给时取当前这个。不在工具调用里（后台任务、接口）时没有，什么也不推。
import { AsyncLocalStorage } from "node:async_hooks";
import type { LiveProgressItem } from "../../shared/live-progress.ts";

export type LiveProgressSink = (p: LiveProgressItem) => void;

const current = new AsyncLocalStorage<LiveProgressSink>();

/**
 * 取数里用的回调：显式给的优先，否则用当前工具调用挂上的；都没有时 undefined（调用处 `progress?.(…)` 什么也不做）。
 * 包一层 try / catch：回调出错不影响取数。
 */
export function progressSink(explicit?: LiveProgressSink): LiveProgressSink | undefined {
  const f = explicit ?? current.getStore();
  if (!f) return undefined;
  return (p) => {
    try {
      f(p);
    } catch {
      /* 进度只是旁路通知 */
    }
  };
}

/** 最多每这么多毫秒推一次 */
export const PROGRESS_INTERVAL_MS = 300;

export type ProgressReporter = { push: LiveProgressSink; close(): void };

/**
 * 一次工具调用的进度：按平台记最新的状态，节流推送（最多每 intervalMs 一次；间隔内的变化合到下一次），
 * close 时把还没推的那次推出去，之后再来的一律不推。send 抛错吞掉。
 * 限流等待单独记：等待期间同一平台别的几路还在报「已取几段」，等待不被它们盖掉——推送时等待还没结束就一起带上
 * （seconds 是推送那一刻还要等几秒），界面在等待结束前显示等待、结束后显示取数（toolProgress.ts）。
 */
export function createProgressReporter(send: (items: LiveProgressItem[]) => void, o: { intervalMs?: number; now?: () => number } = {}): ProgressReporter {
  const interval = o.intervalMs ?? PROGRESS_INTERVAL_MS;
  const now = o.now ?? Date.now;
  const latest = new Map<string, LiveProgressItem>();
  const waits = new Map<string, number>();
  const order: string[] = [];
  let dirty = false;
  let closed = false;
  let lastSent = -Infinity;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const items = (): LiveProgressItem[] => {
    const t = now();
    const out: LiveProgressItem[] = [];
    for (const platform of order) {
      const until = waits.get(platform);
      if (until !== undefined && until > t) out.push({ platform, kind: "wait", seconds: Math.max(1, Math.ceil((until - t) / 1000)) });
      const it = latest.get(platform);
      if (it) out.push(it);
    }
    return out;
  };
  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (!dirty || closed) return;
    dirty = false;
    lastSent = now();
    try {
      const list = items();
      if (list.length) send(list);
    } catch {
      /* 推不出去不影响取数 */
    }
  };
  return {
    push(p) {
      if (closed || !p || typeof p.platform !== "string") return;
      if (!order.includes(p.platform)) order.push(p.platform);
      if (p.kind === "wait") waits.set(p.platform, Math.max(waits.get(p.platform) ?? 0, now() + p.seconds * 1000));
      else latest.set(p.platform, p);
      dirty = true;
      const wait = lastSent + interval - now();
      if (wait <= 0) flush();
      else if (!timer) {
        timer = setTimeout(flush, wait);
        (timer as { unref?: () => void }).unref?.();
      }
    },
    close() {
      flush();
      closed = true;
    },
  };
}

/** 跑一次工具调用：期间实时取数的进度经 send 推出去；结束（成功或失败）时推最后一次、关掉 */
export async function withLiveProgress<T>(send: ((items: LiveProgressItem[]) => void) | null, fn: () => Promise<T>): Promise<T> {
  if (!send) return fn();
  const reporter = createProgressReporter(send);
  try {
    return await current.run(reporter.push, fn);
  } finally {
    reporter.close();
  }
}
