export {};
// p2 走查（scripts/p2-walkthrough.mjs）在 d 流准备（scripts/d-walk-setup.ts）之后多做的：
//   - 团队的「策略与原则」两条（评审的参考对照它们）；
//   - 一条已过门槛的「补上 TikTok Ads 数据」建议（所有者说过想要），在「等你处理」里点「补上」开搭建会话（看会话顶部的横幅）。
// 用法：node --import tsx scripts/p2-walk-setup.ts（环境变量由走查传入：DATA_DIR、D_WORKSPACE、D_OWNER）。
const env = process.env;
env.KUMI_SKIP_DOTENV ??= "1";
const { initDb, closeDb, repo } = await import("../server/db/data-source.ts");
await initDb();
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const ws = env.D_WORKSPACE!;
const owner = { workspaceId: ws, userId: env.D_OWNER!, role: "owner" as const };

const { defineContextType } = await import("../server/ontology/context/tools.ts");
const r = await defineContextType({ ctx: owner, sessionId: "", runId: "" } as never, { template: "strategy" } as never);
const { loadInstanceRuntime } = await import("../server/ontology/catalog.ts");
const { insertObject } = await import("../server/ontology/objects.ts");
const irt = await loadInstanceRuntime(ws);
for (const row of [
  { principle: "新客获取优先", area: "budget", detail: "Q4 预算向拉新倾斜，再营销预算占比不超过 40%" },
  { principle: "不打价格战", area: "brand", detail: "大促不做低于 8 折的折扣，用赠品和满减" },
])
  await insertObject({ ...owner, trusted: false } as never, irt, r.type.name, { ...row, source: "对话录入" });

const { Suggestions, SuggestionHits } = await import("../server/db/entities.ts");
const now = Date.now();
await repo(Suggestions).insert({ id: "sg_p2_walk", workspaceId: ws, kind: "connection", key: "tiktok", term: "TikTok Ads", detail: JSON.stringify({ platform: "tiktok", term: "TikTok Ads" }), wishedBy: owner.userId, status: "open", until: null, since: now - 3_600_000, fillSessionId: null, receiptId: null, decidedBy: null, decidedAt: null, doneAt: null, result: null, firstSeenAt: now - 86_400_000, lastSeenAt: now - 3_600_000 });
await repo(SuggestionHits).insert({ id: "sh_p2_walk", workspaceId: ws, suggestionId: "sg_p2_walk", sessionId: "s_p2_walk", runId: "r_p2_walk", userId: owner.userId, at: now - 3_600_000 });
console.log(JSON.stringify({ strategyType: r.type.name, published: r.published }));
await closeDb();
