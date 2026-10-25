/**
 * 对话里的同步入口（server/ontology/sync-tools.ts；设计 §4）：脚本化的模型走一遍。
 * - 首轮工具不含 sync_data（首轮 40 个已满）；compute_metric 说要先同步后，下一轮起有 sync_data，说明里叫模型出确认卡；
 * - sync_data 一律出确认卡（组件 ontology_sync：同步什么、回填多久、条数与容量、用谁的连接）；确认后开始同步，交回状态与下一步；
 * - 成员发起：不出卡，原因交给模型；已经在同步：不出卡、叫模型直接算。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
process.env.ONTOLOGY_SYNC_WAIT_MS = "0";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { startFakePlatforms, metaCampaignId } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore, withStoreMetrics } from "./helpers/ontology-live.ts";

await setupTestDb("ontology-sync-tools");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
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
const { Memberships, OntoSyncStates } = await import("../server/db/entities.ts");
const { authorize } = await import("../server/store.ts");
const { addDays } = await import("../shared/ontology/time.ts");
const { dateInZone } = await import("../shared/ontology/expr.ts");
const sync = await import("../server/ontology/sync.ts");

const ws = app.workspace;
const me = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ctx = await authorize(me, ws);
await addFakeIntegrations(ctx, fake);
await publishDtcCore(ctx, withStoreMetrics);
sync._setSyncHooks({ continue: async () => {}, notify: async () => {} });
const today = dateInZone(Date.now(), "Asia/Shanghai");
fake.shopify.orders.splice(0, Infinity, ...Array.from({ length: 14 }, (_, k) => ({ id: `gid://shopify/Order/${k}`, legacyResourceId: String(k), name: `#${k}`, createdAt: `${addDays(today, -k)}T04:00:00Z`, test: false, currencyCode: "CNY", totalPriceSet: { shopMoney: { amount: "10", currencyCode: "CNY" } }, customer: null })));
fake.meta.insights.splice(0, Infinity, ...Array.from({ length: 7 }, (_, k) => ({ campaign_id: metaCampaignId("m1"), campaign_name: "x", date_start: addDays(today, -k), spend: "5", account_currency: "CNY" })));

const pr = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "sync-t", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(pr.status, 201, pr.text);
const kumiTurn = (i: ScriptInput) => /你是 Kumi/.test(i.system);
let script: (i: ScriptInput) => ReturnType<Parameters<typeof model.setScript>[1]> = () => ({ text: "好" });
model.setScript("sync-t", (i) => (kumiTurn(i) ? script(i) : { text: "会话" }));

async function start(input: string, as?: { cookie?: string }) {
  const sid = (await app.request("/sessions", "POST", {}, as)).body.id;
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input }, as);
  assert.equal(r.status, 201, r.text);
  return { sessionId: sid as string, runId: r.body.runId as string };
}
const QUESTION = "过去一年扣掉退款后的销售额和花费比，每月怎么样？";
const PERIOD = { from: addDays(today, -13), to: today };

test("算不了 → 下一轮有 sync_data，出确认卡（同步什么、回填多久、条数与容量）；确认后开始同步，交回下一步", async () => {
  const seen: string[][] = [];
  let unavailable = "";
  let result = "";
  script = (i) => {
    seen.push(i.tools);
    if (i.toolResults.length === 0) return { calls: [{ id: "c_m", name: "compute_metric", args: { metric: "mer", period: PERIOD } }] };
    if (i.toolResults.length === 1) {
      unavailable = i.toolResults[0].content;
      return { calls: [{ id: "c_s", name: "sync_data", args: { metric: "mer", since: addDays(today, -13), question: QUESTION } }] };
    }
    result = i.toolResults.at(-1)!.content;
    return { text: "开始同步了。" };
  };
  const { runId } = await start(QUESTION);
  const w = await app.waitRun(runId, (r) => r.status !== "running");
  assert.equal(w.status, "awaiting_approval", w.error);
  assert.ok(!seen[0].includes("sync_data"), "首轮没有 sync_data");
  assert.ok(seen[1].includes("sync_data"), "算不了之后有 sync_data");
  assert.match(unavailable, /要先把数据同步到 Kumi 才能算（要同步：「订单」「每日广告花费」）。不要用别的数字冒充它：调用 sync_data/);
  const act = w.actions[0];
  assert.equal(act.preview.component, "ontology_sync");
  const d = act.preview.data;
  assert.equal(d.metric, "MER（扣退款）");
  assert.deepEqual(d.items.map((x: any) => [x.type, x.kind, x.already]), [["order", "event", false], ["ad_spend_daily", "event", false]]);
  assert.deepEqual(d.items[0].platforms, ["Shopify"]);
  assert.equal(d.from, addDays(today, -13));
  assert.equal(typeof d.estimate.rows, "number");
  assert.ok(d.estimate.rows > 0);
  assert.equal(d.estimate.used >= 0, true);
  assert.equal(await repo(OntoSyncStates).countBy({ workspaceId: ws }), 0, "确认前不同步");
  const callsBefore = fake.calls.length;
  const r = await app.request(`/actions/${act.id}/decision`, "POST", { approved: true });
  assert.equal(r.status, 200, r.text);
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  assert.equal(fake.calls.length, callsBefore, "确认后执行不再估一遍（卡上估过了，不多调平台）");
  assert.equal(await repo(OntoSyncStates).countBy({ workspaceId: ws }), 2);
  const out = JSON.parse(result.replace(/^\[step:[^\]]+\]\s*/, ""));
  assert.ok(["backfilling", "ready"].includes(out.status), result);
  assert.deepEqual(out.types.map((x: any) => x.type).sort(), ["ad_spend_daily", "order"]);
  assert.match(out.next, /compute_metric/);
  const st = (await repo(OntoSyncStates).findOneBy({ workspaceId: ws, source: "order" }))!;
  assert.equal(JSON.parse(st.cursor!).questions[0].text, QUESTION, "记下原问题，回填完接着回答");
  assert.equal(JSON.parse(st.cursor!).questions[0].group, "c_s", "这一组用这一步的调用编号（对话里的状态条按它认还在不在等）");
});

test("新对话里：读过本体后有 sync_data；已经在同步时不出卡、叫模型直接算", async () => {
  let refusal = "";
  let tools: string[] = [];
  script = (i) => {
    if (i.toolResults.length === 0) return { calls: [{ id: "c_d", name: "describe_ontology", args: {} }] };
    if (i.toolResults.length === 1) {
      tools = i.tools;
      return { calls: [{ id: "c_s", name: "sync_data", args: { types: ["订单"], since: addDays(today, -13) } }] };
    }
    refusal = i.toolResults.at(-1)!.content;
    return { text: "好" };
  };
  await sync.runSyncUntilIdle(ws, "order");
  await sync.runSyncUntilIdle(ws, "ad_spend_daily");
  const { runId } = await start("把订单同步下来");
  const w = await app.waitRun(runId);
  assert.equal(w.status, "completed", w.error);
  assert.ok(tools.includes("sync_data"), "读过本体（有要同步的指标）后有 sync_data");
  assert.match(refusal, /已经在同步（订单），不用再确认：直接用 compute_metric 算/);
});

test("成员发起：不出卡，说请所有者或编辑者", async () => {
  const { addMember } = await import("./helpers/apps.ts");
  const member = await addMember(ws, "u_sync_member_t", "member");
  const { planSync } = await import("../server/ontology/sync-tools.ts");
  await assert.rejects(planSync({ ctx: member }, { types: ["order"] }), (e: any) => /所有者或编辑者/.test(e.message));
});
