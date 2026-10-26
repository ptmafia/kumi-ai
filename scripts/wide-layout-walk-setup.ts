// 大屏版式走查（scripts/wide-layout-walkthrough.mjs）的准备：门槛种子数据之后、服务启动之前，在同一个数据目录上给主工作空间建几条按时间的自动化
// （列表与详情页要有内容；用户截到的「周一投放复盘」也在里面），再存一条回复（资产详情的阅读列）。
// 用法：node --import tsx scripts/wide-layout-walk-setup.ts（环境变量由走查传入：WALK_WORKSPACE、WALK_OWNER）；结果以一行 JSON 打到标准输出。
const env = process.env;
env.KUMI_SKIP_DOTENV ??= "1";
const { initDb, closeDb } = await import("../server/db/data-source.ts");
await initDb();
await import("../server/assets/hooks");
const { createAutomation } = await import("../server/automations/service.ts");
const ctx = { workspaceId: env.WALK_WORKSPACE!, userId: env.WALK_OWNER!, role: "owner" as const };
const drafts = [
  {
    title: "周一投放复盘",
    instruction: "用公共本体算上周（周一到周日）各渠道的花费、ROAS（平台口径）与环比；列出表现最好和最差的 3 个活动；给出下周预算建议。",
    schedule: { freq: "weekly", days: [1], time: "10:00" },
    recipients: ["me"],
    saveToLibrary: true,
  },
  { title: "每日花费速报", instruction: "每天早上汇总昨天各平台的花费与转化，异常的渠道标出来。", schedule: { freq: "daily", time: "09:00" }, recipients: ["me"] },
  { title: "月度会员复购", instruction: "每月 1 号统计上月会员复购率与客单价，对比前一个月。", schedule: { freq: "monthly", dayOfMonth: 1, time: "10:00" }, recipients: ["me"], saveToLibrary: true },
];
const ids: string[] = [];
for (const d of drafts) {
  try {
    ids.push((await createAutomation(ctx as never, d, { via: "api" })).id);
  } catch (e) {
    process.stderr.write(`建自动化「${d.title}」失败：${(e as Error).message}\n`);
  }
}
// 存下来的一条回复（资产详情的阅读列）
const { createAsset } = await import("../server/assets/repo");
const message = await createAsset(ctx as never, "message", "上周投放复盘 · 结论", {
  content: "**结论**：上周整体 ROAS（平台口径）1.62，比前一周低 0.21；Meta 花费占 68%，拉低了整体。\n\n| 渠道 | 花费 | ROAS（平台口径） |\n| --- | --- | --- |\n| Meta | ¥28,400 | 1.31 |\n| Google Ads | ¥13,200 | 2.29 |\n\n**下周建议**：Meta 预算下调 15%，转给「搜索 · 品牌词」。",
  sessionId: "",
  entryId: "",
  agentId: "",
});
await closeDb();
console.log(JSON.stringify({ automations: ids, message: message.id }));

export {};
