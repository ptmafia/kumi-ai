// 按活动分组时活动名取不到（3008 真实例：仍在花钱的 2023 年活动显示成「未命名广告活动（尾号 260009）」）：
// - 分组超过 50 个活动时按编号分批下推（每批 ≤ PUSHDOWN_VALUES_MAX），不再整个账户翻一遍——账户活动超过实时上限（1,000 条）时，
//   排在列表最后的老活动以前取不到名字；
// - 活动列表里没有这个活动（已删除等）：用同一次取数里花费行自带的活动名（Meta insights 的 campaign_name）；
// - 都没有才用「未命名广告活动（尾号 …）」。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { startFakePlatforms } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore } from "./helpers/ontology-live.ts";

await setupTestDb("ontology-campaign-name-fallback");
await import("../server/assets/hooks");
const fake = await startFakePlatforms();
after(async () => {
  await fake.close();
  await teardownTestDb();
});
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { metricResult } = await import("../server/ontology/tools.ts");

const ws = "ws_onto_campaign_name";
const { ctx } = await seedWorkspace({ workspaceId: ws, userId: "u_campaign_name", name: "Campaign name" });
await addFakeIntegrations(ctx, fake);
const coreId = await publishDtcCore(ctx);
const rt = await loadRuntime(ctx, { ids: [coreId] });

const DAY = "2026-10-24";
const cid = (i: number) => `1202474322${String(10_000_000 + i)}`;
const OLD = "120202504277260009"; // 在活动列表最后（老活动），花费行不带名字
const GONE_NAMED = "120202504277270009"; // 不在活动列表里，花费行带名字
const GONE = "120202504277280009"; // 不在活动列表里，花费行也不带名字
fake.meta.campaigns.splice(0, Infinity);
fake.meta.insights.splice(0, Infinity);
fake.google.rows.splice(0, Infinity);
fake.google.campaigns.splice(0, Infinity);
// 账户里 1,100 个活动（新的在前），老活动排在最后
for (let i = 0; i < 1100; i++) fake.meta.campaigns.push({ id: cid(i), name: `活动 ${i}`, status: "ACTIVE" });
fake.meta.campaigns.push({ id: OLD, name: "【xn】【普通】【通投】SALE-2023M12W31225-SALE页【测】", status: "ACTIVE" });
const named = new Map<string, string | undefined>([...Array.from({ length: 55 }, (_, i) => [cid(i), `活动 ${i}`] as [string, string]), [OLD, undefined], [GONE_NAMED, "已删除的活动 A"], [GONE, undefined]]);
const spending = [...named.keys()];
for (const [id, name] of named)
  fake.meta.insights.push({
    campaign_id: id,
    ...(name ? { campaign_name: name } : {}),
    date_start: DAY,
    spend: "10",
    account_currency: "CNY",
  });

const titleOf = (row: any) => (row.group.campaign as { title: string }).title;

test("按活动分组：超过 50 个活动时老活动也取到名字；列表里没有的用花费行自带的名字；都没有才写「未命名」", async () => {
  const out: any = await metricResult(ctx, rt, { metric: "spend", period: { from: DAY, to: DAY }, groupBy: ["campaign"] });
  assert.equal(out.rows.length, spending.length);
  const titles = out.rows.map(titleOf);
  assert.ok(titles.includes("【xn】【普通】【通投】SALE-2023M12W31225-SALE页【测】"), "排在账户活动列表最后的老活动也取到名字");
  assert.ok(titles.includes("已删除的活动 A"), "活动列表里没有：用花费行自带的活动名");
  assert.ok(titles.includes(`未命名广告活动（尾号 ${GONE.slice(-6)}）`), "都没有才用占位名");
  assert.equal(titles.filter((t: string) => t.startsWith("未命名")).length, 1);
  // 按编号分批下推：每次请求活动列表都带 id 筛选，不整个账户翻
  const lists = fake.callsOf("meta").filter((c) => c.path.endsWith("/campaigns"));
  assert.ok(lists.length >= 2, "分批");
  for (const c of lists) {
    const f = JSON.parse(c.query.filtering ?? "[]") as { field: string; value: string[] }[];
    assert.ok(f.some((x) => x.field === "id" && x.value.length <= 50), "每批 ≤ 50 个编号");
  }
});
