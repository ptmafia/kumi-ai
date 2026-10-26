// r 流走查（scripts/r-walkthrough.mjs）的数据准备，和服务共用同一个数据目录（环境变量由走查传入：DATA_DIR 等）：
//   R_MODE=copy-rule：把 R_FROM 工作空间的第一条自动规则复制一条到 R_TO（模拟「过几天在别处建了第一条规则」，环在对话以外合上）；
//   R_MODE=age：把 R_WS 里 R_USER 的上手时间点（孵化各格的时刻、走完的时间）与规则的建立时间往前挪 8 天（「7 天后」）。
// 用法：node --import tsx scripts/r-walk-setup.ts
export {};
const env = process.env;
env.KUMI_SKIP_DOTENV ??= "1";
const { initDb, closeDb, repo } = await import("../server/db/data-source.ts");
await initDb();
const { Onboarding, OntoRules } = await import("../server/db/entities.ts");
const DAY = 86_400_000;
if (env.R_MODE === "copy-rule") {
  const src = await repo(OntoRules).findOneOrFail({ where: { workspaceId: env.R_FROM! }, order: { createdAt: "ASC" } });
  await repo(OntoRules).insert({ ...src, id: `rule_walk_${Date.now()}`, workspaceId: env.R_TO!, createdAt: Date.now() });
} else if (env.R_MODE === "age") {
  const shift = 8 * DAY;
  const row = await repo(Onboarding).findOneByOrFail({ workspaceId: env.R_WS!, userId: env.R_USER! });
  const s = JSON.parse(row.state);
  for (const k of ["startedAt", "confirmedAt", "connectedAt", "answeredAt", "ruleAt", "birthAt", "hatchedAt"]) if (typeof s.hatch?.[k] === "number") s.hatch[k] -= shift;
  await repo(Onboarding).update({ workspaceId: row.workspaceId, userId: row.userId }, { state: JSON.stringify(s), ...(row.finishedAt ? { finishedAt: Number(row.finishedAt) - shift } : {}) });
  for (const r of await repo(OntoRules).find({ where: { workspaceId: env.R_WS! } })) await repo(OntoRules).update({ id: r.id }, { createdAt: Number(r.createdAt) - shift });
} else throw new Error("R_MODE 要是 copy-rule 或 age");
await closeDb();
process.stdout.write("{}\n");
process.exit(0);
