/**
 * 验收前真实复测 r14 P1-1（多语言漏中文）里服务端拼的固定文字：
 * - 同名对象名称后面的「（同名 · 第 N 个）」是给人看的（模型照抄进卡片）：按界面语言写，不再一律中文；
 * - 排名结果给模型的说明（「这 3 个的合计在 topTotal」）是中性英文，不再给模型中文「合计」（西语卡片写成「合计 de las 3」）。
 * 演示空间 v9 公共本体 + 假 Meta。sqlite / pg 都跑。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { startFakePlatforms, FAKE_IDS, seedDouble11 } from "./helpers/fake-ad-platforms.ts";

await setupTestDb("r14-ui-text-db");
await import("../server/assets/hooks");
const fake = await startFakePlatforms();
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await fake.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships } = await import("../server/db/entities.ts");
const { addResource } = await import("../server/store.ts");
const { saveDraft, getOntology, patchOntology } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const { invalidateLiveCache } = await import("../server/ontology/live-cache.ts");
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { metricResult } = await import("../server/ontology/tools.ts");

const ws = app.workspace;
const owner = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ctx = { workspaceId: ws, userId: owner, role: "owner" as const };
seedDouble11(fake);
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
const NOV = { from: "2026-11-01", to: "2026-11-11" };
const HAN = /[一-鿿]/;

// 同名、状态与日预算也一样的 3 个活动：只能按「同名 · 第 N 个」区分
const dup = ["23850000000911", "23850000000912", "23850000000913"];
for (const id of dup) {
  fake.meta.campaigns.push({ id, name: "Brand · dup", status: "ACTIVE", daily_budget: "300000" } as never);
  fake.meta.insights.push({ campaign_id: id, campaign_name: "Brand · dup", date_start: "2026-11-03", spend: "100", account_currency: "USD", action_values: [{ action_type: "omni_purchase", value: "150" }] } as never);
}
invalidateLiveCache(ws);

const titlesOf = (r: { rows: { group: Record<string, unknown> }[] }) => r.rows.map((x) => (x.group.campaign as { title?: string } | undefined)?.title ?? "").filter((t) => t.startsWith("Brand · dup"));

test("r14 P1-1：同名活动的后缀按界面语言写——英文界面「 (same name · #N)」，中文界面照旧「（同名 · 第 N 个）」", async () => {
  const rt = await loadRuntime(ctx, { ids: [coreId] });
  const en = titlesOf((await metricResult(ctx, rt, { metric: "spend", period: NOV, groupBy: ["campaign"] } as never, { locale: "en" })) as never);
  assert.equal(en.length, 3, JSON.stringify(en));
  for (const t of en) {
    assert.match(t, /^Brand · dup \(same name · #\d\)$/, t);
    assert.doesNotMatch(t, HAN, t);
  }
  const ja = titlesOf((await metricResult(ctx, rt, { metric: "spend", period: NOV, groupBy: ["campaign"] } as never, { locale: "ja" })) as never);
  for (const t of ja) assert.doesNotMatch(t, /同名 · 第/, t);
  const zh = titlesOf((await metricResult(ctx, rt, { metric: "spend", period: NOV, groupBy: ["campaign"] } as never)) as never);
  for (const t of zh) assert.match(t, /^Brand · dup（同名 · 第 \d 个）$/, t);
});

test("r14 P1-1：排名结果给模型的说明（照 rows 的顺序、前 N 个的合计在 topTotal）是中性英文，不含中文「合计」", async () => {
  const rt = await loadRuntime(ctx, { ids: [coreId] });
  const r = (await metricResult(ctx, rt, { metric: "spend", period: NOV, groupBy: ["campaign"], order: "desc", limit: 3 } as never)) as { answerNotes: string[]; topTotal?: unknown; ranking?: unknown };
  assert.ok(r.ranking, "是排名结果");
  assert.ok(r.topTotal, "有前 3 个的合计");
  const notes = r.answerNotes.filter((n) => /topTotal|rank/.test(n));
  assert.ok(notes.length >= 2, JSON.stringify(r.answerNotes));
  for (const n of notes) assert.doesNotMatch(n, HAN, n);
});

test("r14 P1-1：英文界面下 show_card 的列名照抄了本体中文叫法「花费」——给人看的卡片换成界面语言的叫法，给模型的结果文字不变", async () => {
  const created = async (kind: string, name: string, data: unknown, secret?: string) => {
    const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
    assert.equal(r.status, 201, r.text);
    return r.body;
  };
  const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "r14-model", contextWindow: 64000, maxRetries: 0 }, "k");
  const agent = await created("agent", "投放助手", { prompt: "你是投放助手", providerId: provider.id, model: "r14-model", memoryEnabled: false, status: "draft", ontology: { ids: [coreId], actions: [] } });
  const card = (id: string) => ({
    type: "table",
    title: "Top 3 by spend",
    data: {
      columns: [
        { key: "name", label: "Campaign", type: "text" },
        { key: "spend", label: "花费", type: "currency" },
      ],
      rows: [0, 1, 2].map((i) => ({ name: { $ref: `${id}#/rows/${i}/group/campaign/title` }, spend: { $ref: `${id}#/rows/${i}/value` } })),
    },
  });
  const run = async (locale: "en" | "zh") => {
    model.setScript("r14-model", (i: ScriptInput) => {
      const n = i.toolResults.length;
      if (n === 0) return { calls: [{ id: "c0", name: "compute_metric", args: { metric: "spend", period: NOV, groupBy: ["campaign"], order: "desc", limit: 3 } }] };
      if (n === 1) return { calls: [{ id: "c1", name: "show_card", args: card(i.toolResults[0].id) }] };
      return { text: "ok" };
    });
    invalidateLiveCache(ws);
    const s = await app.request("/sessions", "POST", { agentId: agent.id });
    assert.equal(s.status, 201, s.text);
    const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "top 3 campaigns by spend in Nov 1-11" }, { headers: { "x-locale": locale } });
    assert.equal(r.status, 201, r.text);
    const done = await app.waitRun(r.body.runId);
    assert.equal(done.status, "completed", JSON.stringify(done).slice(0, 600));
    const messages = (await app.request(`/sessions/${s.body.id}`)).body.messages as any[];
    const res = messages.find((m) => m.role === "toolResult" && m.data?.toolName === "show_card");
    assert.ok(res?.data?.details?.card, JSON.stringify(messages.filter((m) => m.role === "toolResult").map((m) => m.data?.content)).slice(0, 800));
    return res.data.details.card as { data: { columns: { key: string; label: string }[] } };
  };
  const en = await run("en");
  assert.deepEqual(en.data.columns.map((c) => c.label), ["Campaign", "Spend"]);
  const zh = await run("zh");
  assert.deepEqual(zh.data.columns.map((c) => c.label), ["Campaign", "花费"], "中文界面不动");
});
