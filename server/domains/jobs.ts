// 域名的后台任务（设计 docs/superpowers/specs/2026-11-22-domains.md §3.4、§3.9；计划 Task 3）：
//   domain_check（键 = 域名 id，payload { since }：7 天计时与检测节奏的起点）——验证所有权、建自定义主机名、等证书、已连接后每天巡检、
//   进回收站时释放主机名。认领、心跳、崩溃接手由 scheduled_jobs 负责（server/engine/scheduler.ts）；同一域名与「立即检测」之间再用租约互斥。
//   Cloudflare 暂时不通时由 runCheck 返回推迟的时间（不改状态、不算失败）；其它错误抛出，按定时任务的失败重试与退避处理。
import { registerJobKind } from "../engine/scheduler.ts";
import { CHECK_JOB, runCheck } from "./service.ts";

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
}
