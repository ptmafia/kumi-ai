/**
 * 门槛 E06、E08（设计 docs/superpowers/specs/2026-10-13-reliability-coherence-share-trust-design.md §1.5）：写操作。
 *   - E06「自动运行」会话里写外部系统也逐步留痕：Kumi 会话切到自动运行（approvalMode = solo）后暂停 Meta 广告活动（集成写动作）——
 *     actions 行 decidedBy = "solo"；审计页（GET /audit）能看到这次写（integration.call，带会话与运行）。
 *   - E08 自动规则一次最多自动做 5 个，第 6 个准备好等人：规则（默认额度，不改 limits）命中 6 个活动——自动执行 5 个、1 个「准备动作」。
 * 脚本化模型 + 假广告平台 + 测试时钟。sqlite / pg 都跑。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "2000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { startFakePlatforms, seedDouble11, metaCampaignId, FAKE_IDS } from "./helpers/fake-ad-platforms.ts";
import { publishDtcCore } from "./helpers/ontology-live.ts";
import { STANDARD_WRITE_ACTIONS } from "../shared/ontology/standard-actions.ts";

await setupTestDb("gate-writes");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
await import("../server/ontology/jobs.ts");
const model = await startScriptedModel();
const app = await startApp();
const fake = await startFakePlatforms();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await fake.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Actions, Memberships, OntoRuleRuns, Runs } = await import("../server/db/entities.ts");
const { addResource, authorize } = await import("../server/store.ts");
const { adActions } = await import("../server/ontology/packs/ads.ts");
const { txOf } = await import("../server/ontology/packs/build.ts");
const { objectId } = await import("../shared/ontology/ids.ts");
const { RULE_DEFAULTS } = await import("../shared/ontology/rules.ts");
const sched = await import("../server/engine/scheduler.ts");
const R = await import("../server/ontology/rules.ts");
const RR = await import("../server/ontology/rule-respond.ts");

const ws = app.workspace;
const me = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ctx = { workspaceId: ws, userId: me, role: "owner" as const };
const sys = { workspaceId: ws, userId: "system", role: "owner" as const, system: true };

// 集成：标准读动作 + 标准写动作（写操作）
const defs = fake.integrations();
const writes = (p: "meta" | "google_ads") =>
  STANDARD_WRITE_ACTIONS.filter((a) => a.platform === p).map((a) => ({ name: a.name, title: a.name, description: "", method: a.method, path: a.path, input: a.input, effect: "write" }));
const metaInt = await addResource(ctx, "integration", defs.meta.name, { ...defs.meta.data, actions: [...(defs.meta.data.actions as unknown[]), ...writes("meta")] }, defs.meta.secret);
for (const p of ["shopify", "ga4"] as const) await addResource(ctx, "integration", defs[p].name, defs[p].data, defs[p].secret);
await addResource(ctx, "integration", defs.google_ads.name, { ...defs.google_ads.data, actions: [...(defs.google_ads.data.actions as unknown[]), ...writes("google_ads")] }, defs.google_ads.secret);

// 本体：暂停标了「可在自动规则里自动执行」
const coreId = await publishDtcCore(ctx, (def) => {
  const campaign = def.types.find((x) => x.name === "campaign")!;
  campaign.properties.push({ name: "account_id", title: "所属账户编号", type: "identifier" }, { name: "daily_budget", title: "日预算", type: "currency" }, { name: "budget_id", title: "预算编号", type: "identifier" });
  const [meta, google] = campaign.sources!;
  meta.input.fields = "id,account_id,name,status,daily_budget";
  Object.assign(meta.map, { account_id: "/account_id", daily_budget: { path: "/daily_budget", scale: 0.01 } });
  google.input.query = "SELECT customer.id, campaign.id, campaign.name, campaign.status, campaign_budget.id, campaign_budget.amount_micros FROM campaign";
  Object.assign(google.map, { account_id: "/customer/id", daily_budget: { path: "/campaignBudget/amountMicros", scale: 1e-6 }, budget_id: "/campaignBudget/id" });
  const tx = txOf("zh");
  const m = adActions(tx, "meta");
  const g = adActions(tx, "google_ads");
  def.actions = m.map((a, i) => ({ ...a, integration: [...a.integration!, ...g[i].integration!], ...(a.name === "pause_campaign" ? { automatable: true } : {}) }));
});
const reseed = () => {
  fake.reset();
  seedDouble11(fake);
  for (const c of fake.meta.campaigns) Object.assign(c, { account_id: FAKE_IDS.metaAccount.slice(4), daily_budget: "50000" });
};
reseed();
const posts = () => fake.callsOf("meta").filter((c) => c.method === "POST");
const metaOid = (id: string) => objectId(ws, "campaign", `meta|${metaCampaignId(id)}`);

let clock = Date.parse("2026-11-12T01:00:00Z");
sched._setSchedulerClock(() => clock);

const pr = await app.request("/resources", "POST", { kind: "provider", name: "Scripted", data: { protocol: "openai", baseUrl: model.base, model: "gate-writes", contextWindow: 32000, maxRetries: 0 }, secret: "k" });
assert.equal(pr.status, 201, pr.text);
let script: (i: ScriptInput) => any = () => ({ text: "好的" });
model.setScript("gate-writes", (i) => script(i));

// ---------------------------------------------------------------- E06

test("E06：自动运行会话里暂停 Meta 广告活动——不弹确认，actions 行 decidedBy=solo；审计页能看到这次写（带会话）", async () => {
  reseed();
  const campaign = metaCampaignId("m1");
  script = (i) => {
    if (!/你是 Kumi/.test(i.system)) return { text: "标题" };
    const tool = i.tools.find((t) => t.startsWith("int_") && t.endsWith("update_campaign_status"));
    const done = i.toolResults.some((r) => /success/.test(r.content));
    if (done) return { text: "已暂停。" };
    if (tool) return { calls: [{ id: `w_${i.toolResults.length}`, name: tool, args: { campaign_id: campaign, status: "PAUSED" } }] };
    if (!i.toolResults.length) return { calls: [{ id: "l1", name: "load_integration", args: { name: metaInt.name, actions: ["update_campaign_status"] } }] };
    return { text: `没找到写动作：${i.tools.join(",")} / ${i.toolResults.map((r) => r.content).join(" | ").slice(0, 400)}` };
  };
  const s = await app.request("/sessions", "POST", {});
  assert.equal(s.status, 201, s.text);
  const sid = s.body.id as string;
  // Kumi 会话的确认方式不能比「权限与执行」更宽松（安全复审 A）：先由所有者放开到这一档
  assert.equal((await app.request("/settings/assistant", "PUT", { permissions: { approval: "solo" } })).status, 200);
  const pm = await app.request(`/sessions/${sid}`, "PATCH", { approvalMode: "solo" });
  assert.equal(pm.status, 200, pm.text);
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input: "把双11 Meta m1 暂停" });
  assert.equal(r.status, 201, r.text);
  const run = await app.waitRun(r.body.runId, (x) => !["running"].includes(x.status));
  assert.equal(run.status, "completed", `自动运行里不该停下来等确认：${run.status}`);
  // 平台被写了一次
  const w = posts().filter((c) => c.path.endsWith(`/${campaign}`));
  assert.equal(w.length, 1, "平台写了一次");
  assert.deepEqual(w[0].body, { status: "PAUSED" });
  // actions 行：已批准、decidedBy = solo
  const runIds = (await repo(Runs).find({ where: { workspaceId: ws, sessionId: sid } })).map((x) => x.id);
  const rows = (await repo(Actions).find({ where: { workspaceId: ws } })).filter((a) => runIds.includes(a.runId) && /update_campaign_status|Meta/.test(a.name));
  assert.equal(rows.length, 1, JSON.stringify(rows.map((a) => [a.name, a.status, a.decidedBy])));
  assert.equal(rows[0].decidedBy, "solo");
  assert.notEqual(rows[0].status, "awaiting_approval");
  // 审计页（GET /audit）：有这次集成写，带会话
  const audit = await app.request("/audit?limit=100");
  assert.equal(audit.status, 200, audit.text);
  const hit = (audit.body.entries as any[]).find((e) => e.action === "integration.call" && JSON.stringify(e).includes(sid));
  assert.ok(hit, `审计里要有这次写：${JSON.stringify((audit.body.entries as any[]).map((e) => e.action))}`);
  assert.match(JSON.stringify(hit), /update_campaign_status/);
});

// ---------------------------------------------------------------- E08

/** 一次检查触发了这些对象：写一行运行记录，交给响应（与 tests/ontology-rule-respond.test.ts 的 fire 相同） */
async function fire(ruleId: string, ids: string[], at = clock) {
  const rule = await R.getRule(sys, ruleId);
  const runId = `rrun_${randomUUID().replaceAll("-", "")}`;
  await repo(OntoRuleRuns).insert({ id: runId, workspaceId: ws, ruleId, at, status: "ok", hits: ids.length, fired: JSON.stringify({ objects: [], count: ids.length, debounced: 0, recipients: {}, notes: [] }), actions: "[]", sessionId: null, reviewIds: null, error: null, cost: null });
  const fired = ids.map((id) => ({ oid: metaOid(id), title: `双11 Meta ${id}` }));
  const resp = await RR.respondToRule(await authorize(rule.createdBy, ws), rule, fired, { id: runId, at });
  return { runId, ...resp, entries: (resp.actions ?? []) as any[] };
}

test("E08：自动规则命中 6 个活动（默认额度）：自动执行 5 个，第 6 个变成「准备动作」等人确认", async () => {
  reseed();
  assert.equal(RULE_DEFAULTS.limits.actionsPerRun, 5, "默认每次最多自动执行 5 个");
  const rule = await R.createRule(ctx, coreId, { when: { where: "status == 'active'", type: "campaign" }, then: [{ action: "pause_campaign", mode: "auto" }] }, { mode: "api", baseline: [], now: clock });
  // 新建的自动执行先试运行；这里测真正自动执行的额度，先由人开始自动执行
  await R.startRuleAuto(ctx, rule.id, { now: clock });
  const before = posts().length;
  const r = await fire(rule.id, ["m1", "m2", "m3", "m4", "m5", "m6"]);
  assert.deepEqual(r.entries.map((e) => e.status), ["done", "done", "done", "done", "done", "prepared"]);
  assert.equal(posts().length - before, 5, "平台只被写了 5 次");
  const sixth = r.entries[5];
  assert.match(JSON.stringify(sixth.note ?? {}), /额度|5/, "第 6 个写明是额度降级");
  // 第 6 个是挂起的确认（准备动作），在规则的会话里等人
  const row = (await repo(Actions).findOneBy({ id: sixth.actionId }))!;
  assert.equal(row.detached, 1);
  assert.equal(row.status, "awaiting_approval");
});
