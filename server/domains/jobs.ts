// 域名的后台任务（设计 docs/superpowers/specs/2026-11-22-domains.md §3.4、§3.9；计划 Task 3）：
//   domain_check（键 = 域名 id，payload { trashedAt?, restartedAt? } 只用来叫醒正在跑的那一轮；7 天计时起点在 domains.verifySince）——验证所有权、建自定义主机名、等证书、已连接后每天巡检、
//   进回收站时释放主机名。认领、心跳、崩溃接手由 scheduled_jobs 负责（server/engine/scheduler.ts）；同一域名与「立即检测」之间再用租约互斥。
//   Cloudflare 暂时不通时由 runCheck 返回推迟的时间（不改状态、不算失败）；其它错误抛出，按定时任务的失败重试与退避处理。
//   domain_sync（平台级 _platform，键按 KV 键 keyJobKey，payload { key, seq }）——边缘 KV 键没写成（KV 不通、限流、别的节点正在写这个键）后的重试：
//   host:<主机> 按现在的认领整份重写或删键，alias:<slug> / script:<脚本> 按落地页现在的状态写或删（server/landing-pages/edge.ts）；
//   限流（KV 同键每秒 1 次）按 retryAfterMs 推迟、不算失败。
//   domain_reconcile（平台级 _platform / daily）——每天比对库、KV、自定义主机名，修 KV，检查分发 Worker 的绑定；报告写回任务行，平台管理「域名健康」读它（server/domains/routes.ts）。
import { registerJobKind } from "../engine/scheduler.ts";
import { CHECK_JOB, runCheck } from "./service.ts";
import { RECONCILE_JOB, SYNC_JOB, runReconcileJob, runSyncJob } from "./routes.ts";

/** 登记定时任务种类（server/index.ts 启动时调用；只有 worker 节点认领） */
export function registerDomainJobs(): void {
  registerJobKind(CHECK_JOB, {
    timeoutMs: 90_000,
    async handler(ctx, job) {
      const r = await runCheck(ctx.workspaceId, job.key);
      // expectPayload：跑的过程中 payload 被改过（进回收站、恢复、重新开始、重新签发）就不按这次的结果推迟，马上再跑一次
      return { nextRunAt: r.nextRunAt, expectPayload: job.payload };
    },
  });
  registerJobKind(SYNC_JOB, {
    timeoutMs: 60_000,
    // 跑的时候又有人要求同步（payload 换了新序号）：跑完不删，1 秒后再整份写一次
    rerunDelayMs: 1_000,
    async handler(_ctx, job) {
      return { nextRunAt: await runSyncJob(job.payload) };
    },
  });
  registerJobKind(RECONCILE_JOB, {
    timeoutMs: 15 * 60_000,
    async handler() {
      return runReconcileJob();
    },
  });
}
