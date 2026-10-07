/**
 * 退避与自动重试（F1 / F7 共用）。不依赖浏览器。
 */

/** 第 attempt 次（从 0 起）重试前等多久：base·2^attempt 封顶，再乘 [0.5, 1] 的抖动，避免发布后所有客户端同时重连 */
export function backoffDelay(attempt: number, random: () => number = Math.random, base = 500, max = 30_000): number {
  const d = Math.min(max, base * 2 ** Math.min(attempt, 30));
  return Math.round(d / 2 + (random() * d) / 2);
}

/**
 * 自动重试：start() 按 delay(第几次) 排下一次；now() 立即重试（例如网络恢复）并重新排下一次；stop() 之后什么都不做。
 * run 结束（不论成败）后排下一次——成功时调用方通常会卸载并 stop()。上一次还没结束时不会并发再跑。
 */
export function createAutoRetry(run: () => Promise<unknown>, opts: { delay?: (attempt: number) => number } = {}) {
  const delay = opts.delay ?? ((n: number) => backoffDelay(n, Math.random, 2000, 30_000));
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let running = false;
  const schedule = () => {
    if (stopped) return;
    clearTimeout(timer);
    timer = setTimeout(fire, delay(attempt++));
  };
  function fire() {
    if (stopped || running) return;
    clearTimeout(timer);
    running = true;
    let p: Promise<unknown>;
    try {
      p = Promise.resolve(run());
    } catch (e) {
      p = Promise.reject(e);
    }
    void p
      .catch(() => {})
      .finally(() => {
        running = false;
        schedule();
      });
  }
  return {
    start: schedule,
    now: fire,
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
