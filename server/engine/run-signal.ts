// 运行事件的进程内唤醒（性能报告 2026-10-13 §3.3）：本实例往 events 表写完一条事件就唤醒正在跟随这次运行的 SSE
// （run-follow.ts），不用等下一次轮询。只在同一进程内有效；别的实例写的事件仍靠轮询发现。不依赖任何模块（runtime.ts 引用它）。

const listeners = new Map<string, Set<() => void>>();

/** 这次运行有新事件落库了 */
export function signalRun(runId: string): void {
  const set = listeners.get(runId);
  if (set) for (const f of [...set]) f();
}

/** 订阅一次运行的唤醒：fired 记着订阅以来有没有被唤醒过；wait 等到唤醒、超时或中止 */
export function subscribeRun(runId: string): { readonly fired: boolean; reset(): void; wait(ms: number, signal?: AbortSignal): Promise<void>; close(): void } {
  let fired = false;
  let wake: (() => void) | null = null;
  const onSignal = () => {
    fired = true;
    wake?.();
  };
  let set = listeners.get(runId);
  if (!set) listeners.set(runId, (set = new Set()));
  set.add(onSignal);
  return {
    get fired() {
      return fired;
    },
    reset() {
      fired = false;
    },
    wait(ms, signal) {
      if (fired || signal?.aborted) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", done);
          wake = null;
          resolve();
        };
        const timer = setTimeout(done, ms);
        signal?.addEventListener("abort", done, { once: true });
        wake = done;
      });
    },
    close() {
      set!.delete(onSignal);
      if (!set!.size && listeners.get(runId) === set) listeners.delete(runId);
      wake?.();
    },
  };
}
