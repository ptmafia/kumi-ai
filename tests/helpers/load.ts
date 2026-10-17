// 机器高负载（多会话并行跑测试，load 40–50）下也站得住的等待与计时工具。
// 原则：等的是条件（事件、文件、端口、数据库行），条件一满足立刻返回；上限只是兜底，给足——正常机器上远用不到，
// 负载下进程启动、tsx 编译慢几倍也不会误报。性能预算平时只断言宽松上限（能抓数量级退化），PERF=1 时按原预算严格断言。

/** 等条件的兜底上限（毫秒）。可用 TEST_WAIT_CAP_MS 调；条件满足就返回，不会因为它变长而拖慢通过的测试 */
export const WAIT_CAP_MS = Number(process.env.TEST_WAIT_CAP_MS) > 0 ? Number(process.env.TEST_WAIT_CAP_MS) : 300_000;

/** PERF=1：性能预算按原值严格断言（在空闲机器上量性能时用）；平时放宽 */
export const PERF = process.env.PERF === "1";

/**
 * 性能预算：PERF=1 时就是 strictMs；平时是 strictMs × looseFactor。
 * 理由：负载 40–50 时单次操作被调度拖慢 10 倍以上是常态，绝对阈值只会误报；而性能用例要抓的退化（全表扫描、N+1、平方级）
 * 是数量级的，放宽 10 倍照样抓得到。
 */
export const perfBudget = (strictMs: number, looseFactor = 10): number => (PERF ? strictMs : strictMs * looseFactor);

/** 等 fn 返回非 undefined（抛错算没好），间隔 intervalMs；超过 capMs 报「等待超时：what」 */
export async function waitUntil<T>(fn: () => T | undefined | Promise<T | undefined>, what: string | (() => string), capMs = WAIT_CAP_MS, intervalMs = 50): Promise<T> {
  const deadline = Date.now() + capMs;
  for (;;) {
    const v = await Promise.resolve()
      .then(fn)
      .catch(() => undefined);
    if (v !== undefined) return v;
    if (Date.now() > deadline) throw new Error(`等待超时（${capMs}ms）：${typeof what === "function" ? what() : what}`);
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

export const median = (a: number[]): number => {
  const s = [...a].sort((x, y) => x - y);
  return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

/** 跑 n 次 fn，返回每次的毫秒数（同步与异步都行） */
export async function timeRuns(n: number, fn: () => unknown): Promise<number[]> {
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = performance.now();
    await fn();
    out.push(performance.now() - t);
  }
  return out;
}

/** 同步版：给纯同步的被测函数用（不让出事件循环） */
export function timeRunsSync(n: number, fn: () => unknown): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = performance.now();
    fn();
    out.push(performance.now() - t);
  }
  return out;
}
