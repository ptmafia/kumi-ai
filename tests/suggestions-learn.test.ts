// 缺什么自己提 × 学一下（流 g 设计 §7）：学一下确认记下的条目里点名了还没接的标准平台（GA4），生成一条「建议补上」——
// 算明说想要（一次就提）、写明出自哪份材料；已经接好的平台（Meta、Shopify）不提；没点名平台的不提。sqlite / pg 都跑。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { learnSetup, MINUTES } from "./helpers/learn-setup.ts";

await setupTestDb("suggestions-learn");
const env = await learnSetup();
after(async () => {
  await stopInflightRuns();
  await env.close();
  await teardownTestDb();
});
const { planLearning } = await import("../server/learn/plan.ts");
const S = await import("../server/learn/service.ts");
const SG = await import("../server/suggestions/service.ts");
const { repo } = await import("../server/db/data-source.ts");
const { Suggestions } = await import("../server/db/entities.ts");

const NOTE_GA4 = { kind: "note", title: "大促看 GA4 的转化", after: "大促期间转化按 GA4 的购买事件算，不看平台自报", usage: "问大促转化时按 GA4 算", quote: "大促看 ROAS 一律按我们自己的订单" };
const NOTE_META = { kind: "note", title: "Meta 放到七成", after: "双 11 这十天 Meta 花费放到七成", usage: "按七成算", quote: "双 11 这十天 Meta 放到七成" };

test("学一下记下的条目依赖还没接的 GA4：生成建议补上（明说想要、写明出处）；已经接好的 Meta 不提", async () => {
  const tc = env.tcFor(env.owner, { userText: MINUTES, sessionId: "" });
  await S.applyLearning(tc, await planLearning(tc, { title: "双 11 复盘会纪要", source: { kind: "conversation" }, items: [NOTE_GA4, NOTE_META] as never }), new Set());
  const rows = await repo(Suggestions).find({ where: { workspaceId: env.ws } });
  assert.deepEqual(rows.map((r) => [r.kind, r.key]), [["connection", "ga4"]], "只提还没接的 GA4");
  assert.ok(rows[0].wishedBy, "算明说想要");
  assert.equal(JSON.parse(rows[0].detail).via.title, "双 11 复盘会纪要");
  const open = await SG.openSuggestions(env.ws);
  assert.equal(open.length, 1, "一次就进「等你处理」");
});
