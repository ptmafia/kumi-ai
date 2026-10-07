// 服务生命周期（零停机发布，docs/DEPLOY.md）：
//   starting  进程已起、还在迁移 / 启动收尾：/api/readyz 回 503（端口此时可能还没开）
//   ready     正常服务
//   draining  收到 SIGTERM：/api/readyz 回 503 让负载均衡摘掉本实例；不再接新运行（503 + Retry-After，
//             前端 / 负载均衡换个实例重试）；在途运行继续跑完；其余请求（读、SSE、审批）照常
// 只进不退：draining 之后不会回到 ready。
import { ApiError } from "./store";
import { msg } from "../shared/i18n/index.ts";

export type Phase = "starting" | "ready" | "draining";

let current: Phase = "starting";
let drainingSince = 0;

export const phase = (): Phase => current;
export const isDraining = (): boolean => current === "draining";
export const drainingStartedAt = (): number => drainingSince;

export function markReady(): void {
  if (current === "starting") current = "ready";
}

export function beginDrain(): void {
  if (current === "draining") return;
  current = "draining";
  drainingSince = Date.now();
}

/** 新运行的入口（API 发起的顶层运行、nextRun 接力）调用：排空中直接拒绝。call_agent 子运行属于在途运行，不检查。 */
export function assertAcceptingRuns(): void {
  if (current === "draining") throw new ApiError(503, msg("服务正在升级，请稍后重试"), { retryAfter: 2 });
}

export function _resetForTests(): void {
  current = "starting";
  drainingSince = 0;
}
