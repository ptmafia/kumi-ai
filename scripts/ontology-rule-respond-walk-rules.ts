// 自动规则响应走查（scripts/ontology-rule-respond-walkthrough.mjs）的一步：在走查服务运行时、同一个数据目录上建两条规则并让它们马上到点。
// 建规则的对话入口（create_rule）是 N7 的事，这里直接调服务层；检查与响应由走查服务里的定时任务真实跑。
// 用法：node --import tsx scripts/ontology-rule-respond-walk-rules.ts（WALK_WORKSPACE、WALK_USER 由走查传入）；结果以一行 JSON 打到标准输出。
const env = process.env;
const { initDb, closeDb } = await import("../server/db/data-source.ts");
await initDb();
const { repo } = await import("../server/db/data-source.ts");
const { OntoRules } = await import("../server/db/entities.ts");
const R = await import("../server/ontology/rules.ts");
const { ensureJob } = await import("../server/engine/scheduler.ts");
const ctx = { workspaceId: env.WALK_WORKSPACE!, userId: env.WALK_USER!, role: "owner" as const };
const when = { where: "budget >= 4000", type: "initiative" };
const prepare = await R.createRule(ctx, "core", { title: "大预算活动先加预算", when, then: [{ notify: ["creator"] }, { action: "set_budget", mode: "prepare", params: { amount: 6000 } }] }, { mode: "api", baseline: [] });
const auto = await R.createRule(ctx, "core", { title: "大预算活动自动暂停", when, then: [{ notify: ["creator"] }, { action: "pause_initiative", mode: "auto" }] }, { mode: "api", baseline: [] });
const now = Date.now();
for (const r of [prepare, auto]) await repo(OntoRules).update({ id: r.id }, { nextCheckAt: now });
await ensureJob(ctx.workspaceId, R.RULES_JOB, prepare.ontologyId, now);
await closeDb();
process.stdout.write(JSON.stringify({ prepare: prepare.id, auto: auto.id }) + "\n");
process.exit(0);

export {};
