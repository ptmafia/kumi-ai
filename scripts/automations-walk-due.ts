// 自动化走查（scripts/automations-walkthrough.mjs）的测试钩子：在走查服务运行时、同一个数据目录上把一个按时间的自动化调成「现在到点」——
// 定时任务的应到时间（scheduled_jobs.nextRunAt 与 payload.slot）改成现在。触发、只跑一次、运行与结束处理都由走查服务里的定时任务真实跑
// （服务空闲时每 30 秒找一次到点的任务）。用法：node --import tsx scripts/automations-walk-due.ts（WALK_WORKSPACE、WALK_AUTOMATION 由走查传入）
const env = process.env;
const { initDb, closeDb, repo } = await import("../server/db/data-source.ts");
await initDb();
const { ScheduledJobs, Automations } = await import("../server/db/entities.ts");
const row = await repo(Automations).findOne({ where: { id: env.WALK_AUTOMATION!, workspaceId: env.WALK_WORKSPACE! } });
if (!row) throw new Error("没有这个自动化");
const now = Date.now();
const r = await repo(ScheduledJobs).update({ workspaceId: env.WALK_WORKSPACE!, kind: "automation", key: row.id, status: "idle" }, { nextRunAt: now, payload: JSON.stringify({ slot: now }) });
await closeDb();
process.stdout.write(JSON.stringify({ ok: !!r.affected, slot: now }) + "\n");
process.exit(0);

export {};
