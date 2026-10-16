/**
 * 比率没取全时给模型的 warnings 不写「数字偏小」（真实复测 2026-10-16：ROAS 部分取数 2.65、全量 2.654，模型照着说「偏小」）：
 * 合计类（求和、计数）照旧写偏小；比率、平均写「只按取到的部分算、可能和全量有出入（不一定偏小）」。与 answerNotes、界面同一说法。
 * 以下是复用的环境说明（取数正确性，真实复测 2026-10-16，演示空间 v9 本体）：
 * 1. 「最近 30 天每天的 ROAS」超时截断时，正在翻页的那一天只取到一部分（9/18 花费 8,566，实际 12,179）却当成完整的一天：
 *    只取到一部分的日期要标出来、不给数（coverage.partialDays、行的 incomplete），给模型的结果也写明；有数的每一行都要是完整一天的真值。
 *    模型再问一次时接着用上一次已取完的日期块，覆盖率不降，几次之内取全。
 * 2. 按商品链接名「包含」找同名商品（handle contains reginapro）：Shopify 不支持子串搜索，只能取回来在内存里筛；
 *    原来按「要的条数」估调用次数，翻 4 页（1,000 件）就停，后面的颜色全漏了。要翻完（或明确标出没取全）。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";
import { startFakePlatforms, FAKE_IDS, type MetaInsight } from "./helpers/fake-ad-platforms.ts";

await setupTestDb("ratio-truncation-text");
const fake = await startFakePlatforms();
const app = await startApp();
after(async () => {
  await app.close();
  await fake.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships } = await import("../server/db/entities.ts");
const { addResource } = await import("../server/store.ts");
const { saveDraft, getOntology, patchOntology } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { computeMetric } = await import("../server/ontology/metrics.ts");
const { metricResult } = await import("../server/ontology/tools.ts");
const { invalidateLiveCache } = await import("../server/ontology/live-cache.ts");
const { addDays } = await import("../shared/ontology/time.ts");

const ws = app.workspace;
const owner = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ctx = { workspaceId: ws, userId: owner, role: "owner" as const };

const defs = fake.integrations();
await addResource(ctx, "integration", defs.shopify.name, defs.shopify.data, defs.shopify.secret);
await addResource(ctx, "integration", defs.meta.name, { ...defs.meta.data, slug: "meta-ads-walkthrough8" }, defs.meta.secret);
{
  const def = JSON.parse(readFileSync(new URL("./fixtures/ontology/demo-core-v9.json", import.meta.url), "utf8"));
  delete def._note;
  const cur = await getOntology(ctx, "core");
  await saveDraft(ctx, "core", { definition: def, expectedDraftHash: cur.data.draftHash });
  await publish(ctx, "core");
  await patchOntology(ctx, "core", { settings: { values: { meta_account_id: FAKE_IDS.metaAccount, meta_conversion_action: "omni_purchase" }, timezone: "Asia/Shanghai", currency: "USD" } as never });
}
const coreId = (await getOntology(ctx, "core")).id;
const rt = await loadRuntime(ctx, { ids: [coreId] });

// ---------------------------------------------------------------- Meta：30 天 × 150 个活动（每天 150 行，一页 100 行）
const PERIOD = { from: "2026-09-16", to: "2026-10-15" };
const days: string[] = [];
for (let d = PERIOD.from; d <= PERIOD.to; d = addDays(d, 1)) days.push(d);
const insights: MetaInsight[] = [];
for (const [di, d] of days.entries())
  for (let c = 0; c < 150; c++) {
    const spend = 10 + ((di * 7 + c * 13) % 90);
    insights.push({ campaign_id: `2385${String(c).padStart(8, "0")}`, campaign_name: `活动 ${c}`, date_start: d, date_stop: d, spend: spend.toFixed(2), account_currency: "USD", action_values: [{ action_type: "omni_purchase", value: (spend * (1.5 + ((c + di) % 5) / 10)).toFixed(2) }] } as MetaInsight);
  }
fake.meta.insights.splice(0, Infinity, ...insights);
const truth = new Map<string, { spend: number; value: number }>();
for (const r of insights) {
  const t = truth.get(r.date_start) ?? { spend: 0, value: 0 };
  t.spend += Number(r.spend);
  t.value += Number(r.action_values![0].value);
  truth.set(r.date_start, t);
}
const dayOf = (g: unknown) => String(g && typeof g === "object" ? ((g as { id?: string; title?: string }).id ?? (g as { title?: string }).title) : g);
const slow = () => {
  fake.reset();
  invalidateLiveCache(ws);
  fake.delayFn.meta = (c) => (/\/insights/.test(String(c.path ?? "")) ? 250 : 0);
};


const msgsOf = (r: { warnings?: { message: string; params?: Record<string, unknown> }[] }) => (r.warnings ?? []).map((w) => w.message);

test("比率（ROAS）没取全：warnings 不说偏小、说只按取到的部分算；合计（花费）没取全照旧说偏小", async () => {
  process.env.ONTOLOGY_LIVE_SLOW_TIMEOUT_MS = "1500";
  process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "0";
  try {
    slow();
    const roas = await computeMetric(ctx, rt, { metric: "platform_roas", period: PERIOD, groupBy: ["date"] });
    assert.equal(roas.truncated, true, "要截断才复现得了");
    const w = msgsOf(roas);
    assert.ok(w.length, "有截断提醒");
    assert.ok(!w.some((x) => /偏小/.test(x) && !/不一定偏小/.test(x)), "比率不说偏小：" + JSON.stringify(w));
    assert.ok(w.some((x) => /只按取到的部分算/.test(x) && /不一定偏小/.test(x)), JSON.stringify(w));
    // 给模型的整份结果里也没有「数字偏小」
    slow();
    const m = await metricResult(ctx, rt, { metric: "platform_roas", period: PERIOD, groupBy: ["date"] } as never, { userText: "最近 30 天 ROAS" });
    assert.ok(!JSON.stringify(m.warnings ?? []).includes("数字偏小"), JSON.stringify(m.warnings));
    slow();
    const spend = await computeMetric(ctx, rt, { metric: "spend", period: PERIOD, groupBy: ["date"] });
    if (spend.truncated) assert.ok(msgsOf(spend).some((x) => /数字偏小/.test(x)), "合计类照旧说偏小：" + JSON.stringify(msgsOf(spend)));
  } finally {
    delete process.env.ONTOLOGY_LIVE_SLOW_TIMEOUT_MS;
  }
});

test("truncationWarning：四种停下原因，比率都换成「只按取到的部分算」；合计不变", async () => {
  const { truncationWarning } = await import("../server/ontology/metrics.ts");
  const cs = [
    { rows: 10, ratio: 0.5, reason: "deadline" },
    { rows: 10, ratio: null, reason: "deadline" },
    { rows: 10, ratio: null, reason: "partial" },
    { rows: 10, ratio: null, reason: "budget" },
    { rows: 10, ratio: null, reason: "rows", through: "2026-10-01" },
    { rows: 10, ratio: null, reason: "rows" },
  ] as never[];
  for (const c of cs) {
    assert.match(truncationWarning(c).message, /偏小/);
    const r = truncationWarning(c, { summable: false }).message;
    assert.doesNotMatch(r.replace("不一定偏小", ""), /偏小/, r);
    assert.match(r, /只按取到的部分算/);
  }
});
