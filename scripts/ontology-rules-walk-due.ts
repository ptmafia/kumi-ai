// 自动规则走查（scripts/ontology-rules-walkthrough.mjs）的一步：在走查服务运行时、同一个数据目录上让一条规则马上到点；
// 检查与响应由走查服务里的定时任务真实跑。用法：node --import tsx scripts/ontology-rules-walk-due.ts（WALK_WORKSPACE、WALK_RULE 由走查传入）
const env = process.env;
const { initDb, closeDb } = await import("../server/db/data-source.ts");
await initDb();
const { repo } = await import("../server/db/data-source.ts");
const { OntoRules } = await import("../server/db/entities.ts");
const R = await import("../server/ontology/rules.ts");
const { ensureJob } = await import("../server/engine/scheduler.ts");
const rule = await repo(OntoRules).findOne({ where: { id: env.WALK_RULE!, workspaceId: env.WALK_WORKSPACE! } });
if (!rule) throw new Error("没有这条规则");
const now = Date.now();
await repo(OntoRules).update({ id: rule.id }, { nextCheckAt: now });
await ensureJob(env.WALK_WORKSPACE!, R.RULES_JOB, rule.ontologyId, now);
await closeDb();
process.stdout.write(JSON.stringify({ ok: true }) + "\n");
process.exit(0);

export {};
