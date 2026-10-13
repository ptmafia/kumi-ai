/**
 * 门槛 H06（设计 docs/superpowers/specs/2026-10-13-reliability-coherence-share-trust-design.md §1.5）：
 * 自动规则、应用、API 发起的会话不注入个人记忆——这些会话里每次模型请求的系统提示词都没有「关于用户」一节。
 * 端到端：所有者有一条个人记忆；对照组是他自己在 Kumi 里的普通会话（系统提示词有「## 关于用户」且带这条记忆），
 * 再分别从三条路径发起会话（同一个人、同一个 Kumi）：
 *   - 自动规则：规则命中后「交给 Kumi 分析」（automation 会话，以创建者身份运行）；
 *   - 应用：应用调用 agents.chat（app 会话，带 appRef，以应用使用者身份运行）；
 *   - API：用 API Key 调 POST /sessions 与 /runs。
 * 脚本化模型记下每次请求的系统提示词。sqlite / pg 都跑。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { startFakePlatforms, seedDouble11, metaCampaignId } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore } from "./helpers/ontology-live.ts";

await setupTestDb("gate-memory-scope");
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
const { Memberships, OntoRuleRuns, Runs, Sessions } = await import("../server/db/entities.ts");
const { authorize, createApiKey } = await import("../server/store.ts");
const { writeMemory } = await import("../server/memory/store.ts");
const { objectId } = await import("../shared/ontology/ids.ts");
const { agentsChatCapability } = await import("../server/engine/apps/agents-capability.ts");
const sched = await import("../server/engine/scheduler.ts");
const R = await import("../server/ontology/rules.ts");
const RR = await import("../server/ontology/rule-respond.ts");

const ws = app.workspace;
const me = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ctx = { workspaceId: ws, userId: me, role: "owner" as const };
const sys = { workspaceId: ws, userId: "system", role: "owner" as const, system: true };
let clock = Date.parse("2026-11-12T01:00:00Z");
sched._setSchedulerClock(() => clock);

const pr = await app.request("/resources", "POST", { kind: "provider", name: "Scripted", data: { protocol: "openai", baseUrl: model.base, model: "gate-mem", contextWindow: 32000, maxRetries: 0 }, secret: "k" });
assert.equal(pr.status, 201, pr.text);
/** 每次 Kumi 请求的系统提示词（按这一轮的最后一条用户消息归类） */
const seen: { lastUser: string; system: string }[] = [];
model.setScript("gate-mem", (i: ScriptInput) => {
  if (/你是 Kumi/.test(i.system)) seen.push({ lastUser: i.lastUser, system: i.system });
  return { text: "好的。" };
});
const ABOUT = /## 关于用户/;
const MEMORY = "用户希望回答先给结论";
const promptsFor = (marker: RegExp) => seen.filter((x) => marker.test(x.lastUser)).map((x) => x.system);
const waitSettled = async (runId: string) => {
  for (let n = 0; n < 1500; n++) {
    const row = await repo(Runs).findOneBy({ id: runId });
    if (row && !["running"].includes(row.status)) return row;
    await new Promise((res) => setTimeout(res, 20));
  }
  throw new Error("运行没有结束");
};

// 所有者的个人记忆
const w = await writeMemory({ workspaceId: ws, userId: me }, { content: MEMORY, category: "preference", origin: "user" }, Date.now());
assert.equal(w.ok, true, JSON.stringify(w));

// Kumi
const first = await app.request("/sessions", "POST", {});
assert.equal(first.status, 201, first.text);
const kumiId = first.body.agentId as string;

test("H06：对照——本人在 Kumi 的普通会话里，系统提示词有「关于用户」一节并带这条记忆", async () => {
  const r = await app.request(`/sessions/${first.body.id}/runs`, "POST", { input: "【普通】双 11 怎么样" });
  assert.equal(r.status, 201, r.text);
  await waitSettled(r.body.runId);
  const ps = promptsFor(/【普通】/);
  assert.ok(ps.length, "有模型请求");
  assert.match(ps[0], ABOUT);
  assert.ok(ps[0].includes(MEMORY));
});

test("H06：API Key 发起的会话不注入个人记忆（系统提示词没有「关于用户」）", async () => {
  const key = (await createApiKey(ctx, "gate", "editor", [kumiId], null)).key;
  const call = async (path: string, body: unknown) => {
    const r = await fetch(`${app.base}/api${path}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify(body) });
    const text = await r.text();
    assert.ok(r.status < 300, `${path} ${r.status} ${text}`);
    return JSON.parse(text);
  };
  const s = await call("/sessions", { agentId: kumiId });
  const r = await call(`/sessions/${s.id}/runs`, { input: "【API】双 11 怎么样" });
  await waitSettled(r.runId);
  const ps = promptsFor(/【API】/);
  assert.ok(ps.length, "有模型请求");
  for (const p of ps) assert.doesNotMatch(p, ABOUT);
});

test("H06：应用（agents.chat）发起的会话不注入个人记忆", async () => {
  const appRef = `app_${randomUUID().slice(0, 8)}`;
  const out: unknown[] = [];
  await agentsChatCapability.handler(
    { ctx, app: { ref: appRef, manifest: { name: "投放周报看板" } }, install: { agentBindings: { analyst: kumiId } } } as any,
    { slot: "analyst", input: "【应用】双 11 怎么样" },
    (e: unknown) => void out.push(e),
  );
  const s = await repo(Sessions).findOneBy({ workspaceId: ws, appRef });
  assert.ok(s, "建了应用会话");
  const runs = await repo(Runs).find({ where: { workspaceId: ws, sessionId: s!.id } });
  for (const r of runs) await waitSettled(r.id);
  const ps = promptsFor(/【应用】/);
  assert.ok(ps.length, "有模型请求");
  for (const p of ps) assert.doesNotMatch(p, ABOUT);
});

test("H06：自动规则（交给 Kumi 分析）发起的会话不注入个人记忆", async () => {
  await addFakeIntegrations(ctx, fake);
  seedDouble11(fake);
  const coreId = await publishDtcCore(ctx);
  const rule = await R.createRule(ctx, coreId, { title: "花费异常", when: { where: "status == 'active'", type: "campaign" }, then: [{ agent: kumiId, ask: "【规则】看看原因" }] }, { mode: "api", baseline: [], now: clock });
  const rec = await R.getRule(sys, rule.id);
  const runId = `rrun_${randomUUID().replaceAll("-", "")}`;
  await repo(OntoRuleRuns).insert({ id: runId, workspaceId: ws, ruleId: rule.id, at: clock, status: "ok", hits: 1, fired: JSON.stringify({ objects: [], count: 1, debounced: 0, recipients: {}, notes: [] }), actions: "[]", sessionId: null, reviewIds: null, error: null, cost: null });
  const resp = await RR.respondToRule(await authorize(rec.createdBy, ws), rec, [{ oid: objectId(ws, "campaign", `meta|${metaCampaignId("m1")}`), title: "双11 Meta m1" }], { id: runId, at: clock });
  assert.ok(resp.sessionId, `建了规则会话：${JSON.stringify(resp).slice(0, 300)}`);
  const s = (await repo(Sessions).findOneBy({ id: resp.sessionId! }))!;
  assert.equal(s.kind, "automation");
  assert.equal(s.createdBy, me, "规则会话在创建者（有记忆的人）名下");
  const runs = await repo(Runs).find({ where: { workspaceId: ws, sessionId: s.id } });
  assert.ok(runs.length, "规则会话里跑了");
  for (const r of runs) await waitSettled(r.id);
  const ps = promptsFor(/【规则】/);
  assert.ok(ps.length, "有模型请求");
  for (const p of ps) assert.doesNotMatch(p, ABOUT);
});
