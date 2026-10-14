// 运行启动打点：从收到发送请求到这次运行的第一条用户消息提交进 durable 会话，各阶段各花多久。
// 用 AsyncLocalStorage 挂在 runWithHarness 的调用链上（resolveKumiConfig 时还没有 runId），
// 下游（driveKumiRun → driveDurableRun → submitKumiTurn）用 startupStep 包住要量的阶段；不在这条链上时是空操作。
// 结果写进根 span 的属性（kumi.run 的 startup.*），KUMI_RUN_TIMING=1 时再打一行日志（scripts/bench/run-startup.mjs 读它）。
import { AsyncLocalStorage } from "node:async_hooks";

export type StartupStep = { name: string; at: number; ms: number };
export type StartupTrace = { t0: number; runId?: string; startedAt?: number; steps: StartupStep[]; done?: number };

const als = new AsyncLocalStorage<StartupTrace>();
const r1 = (x: number) => Math.round(x * 10) / 10;

/** 在一次运行的启动链上跑 fn（runWithHarness 入口） */
export function withStartupTrace<T>(fn: () => T): T {
  return als.run({ t0: performance.now(), steps: [] }, fn);
}

/** 当前链上的打点（没有时 undefined） */
export const currentStartup = (): StartupTrace | undefined => als.getStore();

/** 量一个阶段；并行的阶段各自记开始时刻与耗时 */
export async function startupStep<T>(name: string, fn: () => Promise<T> | T): Promise<T> {
  const tr = als.getStore();
  if (!tr || tr.done !== undefined) return fn();
  const at = performance.now();
  try {
    return await fn();
  } finally {
    tr.steps.push({ name, at: r1(at - tr.t0), ms: r1(performance.now() - at) });
  }
}

/** run_started 发出的时刻 */
export function startupRunStarted(runId: string): void {
  const tr = als.getStore();
  if (!tr) return;
  tr.runId = runId;
  tr.startedAt = r1(performance.now() - tr.t0);
}

/** 第一条用户消息提交进会话：收尾，返回摘要（毫秒，相对收到请求） */
export function startupDone(): { total: number; fromRunStarted: number; steps: StartupStep[] } | undefined {
  const tr = als.getStore();
  if (!tr || tr.done !== undefined) return undefined;
  tr.done = r1(performance.now() - tr.t0);
  const out = { total: tr.done, fromRunStarted: r1(tr.done - (tr.startedAt ?? 0)), steps: tr.steps };
  if (process.env.KUMI_RUN_TIMING === "1") console.log(`[run-startup] ${JSON.stringify({ runId: tr.runId, startedAt: tr.startedAt, ...out })}`);
  return out;
}
