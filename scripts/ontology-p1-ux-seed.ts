// 交互核对（scripts/ontology-p1-ux-count.mjs）的一步：服务运行时、同一个数据目录上，把「P1 旅程用过之后」才会有的东西直接写进去——
// 一条自动规则（大预算营销活动进分群时提醒我）、营销活动「双 11」的一个别名「双十一大促」（改进建议自动加的）。
// 这两样在产品里只能经对话 + 确认卡产生（没有建表单），这里绕过对话只为了数界面上多出来的位置。
// 用法：node --import tsx scripts/ontology-p1-ux-seed.ts（WALK_WORKSPACE、WALK_USER 由核对脚本传入）；结果以一行 JSON 打到标准输出。
const env = process.env;
const { initDb, closeDb, repo } = await import("../server/db/data-source.ts");
await initDb();
const { OntoAliases, OntoObjects } = await import("../server/db/entities.ts");
const { getOntology } = await import("../server/ontology/defs.ts");
const R = await import("../server/ontology/rules.ts");
const { normalizeText } = await import("../shared/ontology/normalize-text.ts");

const ctx = { workspaceId: env.WALK_WORKSPACE!, userId: env.WALK_USER!, role: "owner" as const };
const core = await getOntology(ctx, "core");
const rule = await R.createRule(ctx, core.id, { title: "大预算营销活动提醒", when: { segment: "big_budget", on: "enter" }, then: [{ notify: ["creator"] }] }, { mode: "api" });
const d11 = (await repo(OntoObjects).find({ where: { workspaceId: ctx.workspaceId, type: "marketing_initiative" } })).find((o) => JSON.parse(o.value || "{}").name === "双 11");
if (!d11) throw new Error("没有「双 11」");
await repo(OntoAliases).insert({ id: "al_ux_1", workspaceId: ctx.workspaceId, ontologyId: core.id, objectId: d11.id, type: "marketing_initiative", alias: "双十一大促", aliasNorm: normalizeText("双十一大促"), source: "gap", gapId: null, by: "system", at: Date.now() });
await closeDb();
process.stdout.write(JSON.stringify({ rule: rule.id, object: d11.id }) + "\n");
process.exit(0);

export {};
