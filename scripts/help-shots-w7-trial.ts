// 帮助站截图 W7（scripts/help-shots-w7.mjs）的造数：把演示工作空间换成「专业版试用」——新用户在生产环境里建工作空间时的默认状态。
// 截图服务不在 NODE_ENV=production 下跑，新工作空间默认是「不计费（internal）」，套餐与账单、用量、升级对话框都看不出真实的样子。
// 做法：在服务运行时、同一个数据目录上删掉这个工作空间的订阅、余额与积分批次，清掉所有者的试用名额记录，再走产品自己的
// startTrialIfEligible（与新建工作空间时同一个函数）。权益缓存在服务进程里，最多 ENTITLEMENT_CACHE_MS 后生效。
// 用法：c.runTs(本文件, { WALK_WORKSPACE, WALK_LOCALE })；结果以一行 JSON 打到标准输出。
const env = process.env;
const { initDb, closeDb, repo } = await import("../server/db/data-source.ts");
await initDb();
const { BillingSubscriptions, CreditBalances, CreditGrants, CreditLedger, TrialClaims, Workspaces, Users, Memberships } = await import("../server/db/entities.ts");
const { startTrialIfEligible } = await import("../server/billing/trial.ts");

const workspaceId = env.WALK_WORKSPACE!;
const ws = await repo(Workspaces).findOneBy({ id: workspaceId });
if (!ws) throw new Error("没有这个工作空间");
const owner = await repo(Memberships).findOneBy({ workspaceId, role: "owner" as never });
const user = await repo(Users).findOneBy({ id: owner!.userId });
if (!user) throw new Error("没有所有者");
const before = await repo(BillingSubscriptions).findOneBy({ workspaceId });
if (before?.status === "trialing") {
  await closeDb();
  process.stdout.write(JSON.stringify({ ok: true, already: true }) + "\n");
  process.exit(0);
}
await repo(BillingSubscriptions).delete({ workspaceId });
await repo(CreditBalances).delete({ workspaceId });
await repo(CreditGrants).delete({ workspaceId });
await repo(CreditLedger).delete({ workspaceId });
await repo(TrialClaims).delete({ userId: user.id });
// 试用从 3 天前开始（套餐页显示「还剩 11 天」，比刚开始更像在用的状态）
const ok = await startTrialIfEligible({ id: workspaceId, createdAt: Date.now() - 3 * 86_400_000 }, { id: user.id, email: user.email }, (env.WALK_LOCALE ?? "zh") as never);
await closeDb();
process.stdout.write(JSON.stringify({ ok }) + "\n");
process.exit(0);

export {};
