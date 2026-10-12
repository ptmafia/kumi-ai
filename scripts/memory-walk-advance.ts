// 个人记忆走查（scripts/memory-walkthrough.mjs）的一步「把时钟推进 30 分钟」：走查服务是生产构建、用真实时钟，
// 这里在同一个数据目录上把这段会话的最后活动时间与整理任务的到点时间往前拨 31 分钟——对整理任务来说等价于时钟推进了 31 分钟；
// 整理由走查服务里的定时任务真实执行。用法：node --import tsx scripts/memory-walk-advance.ts（WALK_WORKSPACE、WALK_SESSION 由走查传入）
const env = process.env;
const { initDb, closeDb, repo } = await import("../server/db/data-source.ts");
await initDb();
const { Sessions, ScheduledJobs } = await import("../server/db/entities.ts");
const SHIFT = 31 * 60_000;
const s = await repo(Sessions).findOne({ where: { id: env.WALK_SESSION!, workspaceId: env.WALK_WORKSPACE! } });
if (!s?.lastFinishedAt) throw new Error("会话还没有结束的运行");
await repo(Sessions).update({ id: s.id }, { lastFinishedAt: Number(s.lastFinishedAt) - SHIFT, updatedAt: Number(s.updatedAt) - SHIFT });
const job = await repo(ScheduledJobs).findOne({ where: { workspaceId: env.WALK_WORKSPACE!, kind: "memory", key: s.id } });
if (!job) throw new Error("运行结束后没有排整理任务");
await repo(ScheduledJobs).update({ id: job.id }, { nextRunAt: Number(job.nextRunAt) - SHIFT });
await closeDb();
process.stdout.write(JSON.stringify({ ok: true, nextRunAt: Number(job.nextRunAt) - SHIFT, now: Date.now() }) + "\n");
process.exit(0);

export {};
