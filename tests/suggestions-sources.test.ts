// 缺什么自己提（流 g，设计 §2、§6）：缺口从哪来——脚本化模型端到端。
//   - report_ontology_gap 的新种类（模型声明）记进 suggestions，不进本体改进建议；明说想要记 wishedBy；结果说明不让模型承诺；
//   - 认不出标准平台的连接、已经接好的平台不记；
//   - 回答下面「X 的数据还没接入」那一刻服务端记一笔连接建议；同一轮模型再记同一个平台只算一次；
//   - 搭建模式里不记。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { startFakePlatforms } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore } from "./helpers/ontology-live.ts";
import { useFakeIntent } from "./helpers/fake-intent.ts";

await setupTestDb("suggestions-sources");
await import("../server/assets/hooks");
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
await useFakeIntent();

const { repo } = await import("../server/db/data-source.ts");
const { Memberships, OntoGaps, Suggestions, SuggestionHits } = await import("../server/db/entities.ts");
const { runHooksSettled } = await import("../server/engine/run-hooks.ts");

const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" });
const ctx = { workspaceId: ws, userId: ownerRow!.userId, role: "owner" as const };
await addFakeIntegrations(ctx, fake);
await publishDtcCore(ctx);

const pv = await app.request("/resources", "POST", { kind: "provider", name: "m", data: { protocol: "openai", baseUrl: model.base, model: "kumi-g", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(pv.status, 201, pv.text);
let script: (i: ScriptInput) => unknown = () => ({ text: "好的" });
let results: string[] = [];
let toolNames: string[] = [];
model.setScript("kumi-g", (i) => {
  if (!/你是 Kumi/.test(i.system)) return { text: "标题" };
  if (i.toolResults.length) results = i.toolResults.map((r: any) => String(r.content));
  else toolNames = i.toolDefs.map((t: any) => t.function?.name ?? t.name);
  return script(i) as never;
});
const ask = async (input: string, calls: { id: string; name: string; args: Record<string, unknown> }[] = []) => {
  script = (i) => (!i.toolResults.length && calls.length ? { calls } : { text: "好的" });
  const s = await app.request("/sessions", "POST", {});
  assert.equal(s.status, 201, s.text);
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  const done = await app.waitRun(r.body.runId);
  assert.equal(done.status, "completed", JSON.stringify(done));
  await runHooksSettled();
  return { sessionId: s.body.id as string, runId: r.body.runId as string };
};
const rows = () => repo(Suggestions).find({ where: { workspaceId: ws } });

test("report_ontology_gap 的新种类记进建议补上、不进本体改进建议；明说想要记下是谁；结果说明不让模型承诺", async () => {
  const gapsBefore = await repo(OntoGaps).countBy({ workspaceId: ws });
  await ask("上周各渠道花费对比一下，要是每周一都能自动发我就好了", [{ id: "g1", name: "report_ontology_gap", args: { kind: "report", term: "各渠道周对比", expected: "每周一看各渠道花费与上周比", wish: true } }]);
  assert.ok(toolNames.includes("report_ontology_gap"));
  const r = (await rows()).find((x) => x.kind === "report");
  assert.ok(r, "记了 report");
  assert.equal(r!.wishedBy, ctx.userId);
  assert.equal(JSON.parse(r!.detail).need, "每周一看各渠道花费与上周比");
  assert.equal(await repo(OntoGaps).countBy({ workspaceId: ws }), gapsBefore, "不进本体改进建议");
  assert.match(results.join("\n"), /不要说会补上或已经提给谁/);
});

test("连接：认不出标准平台、已经接好的平台不记", async () => {
  await ask("TikTok 上周花了多少", [{ id: "g2", name: "report_ontology_gap", args: { kind: "connection", term: "TikTok" } }]);
  await ask("Meta 上周花了多少", [{ id: "g3", name: "report_ontology_gap", args: { kind: "connection", term: "Meta" } }]);
  const conn = (await rows()).filter((x) => x.kind === "connection");
  assert.deepEqual(
    conn.map((x) => x.key),
    [],
  );
});

test("回答下面「X 的数据还没接入」那一刻服务端记一笔；同一轮模型再记同一个平台只算一次", async () => {
  const { runId } = await ask("Ptengine 上周的访问量是多少", [{ id: "g4", name: "report_ontology_gap", args: { kind: "connection", term: "Ptengine" } }]);
  const c = (await rows()).find((x) => x.kind === "connection" && x.key === "ptengine");
  assert.ok(c, "记了 Ptengine 连接");
  assert.equal(await repo(SuggestionHits).countBy({ suggestionId: c!.id, runId }), 1);
  assert.equal(await repo(SuggestionHits).countBy({ suggestionId: c!.id }), 1);
});

test("搭建模式里不记", async () => {
  const s = await app.request("/sessions", "POST", {});
  const b = await app.request(`/sessions/${s.body.id}/build/start`, "POST", { kind: "ontology" });
  assert.equal(b.status, 200, b.text);
  script = (i) => (!i.toolResults.length && i.toolDefs.some((t: any) => (t.function?.name ?? t.name) === "report_ontology_gap") ? { calls: [{ id: "g5", name: "report_ontology_gap", args: { kind: "skill", term: "周报整理", wish: true } }] } : { text: "好的" });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "以后都按这个步骤整理周报" });
  await app.waitRun(r.body.runId);
  await runHooksSettled();
  assert.equal((await rows()).filter((x) => x.kind === "skill").length, 0);
});

test("I2 模型声明的「能看不能改」：补到空间里已有的那个集成上（没有集成的不记），这样「补上」点了不会报错", async () => {
  await ask("把 Meta 上花费最高的活动预算调低一点", [{ id: "g6", name: "report_ontology_gap", args: { kind: "action", term: "Meta 改预算", wish: true } }]);
  const a = (await rows()).find((x) => x.kind === "action");
  assert.ok(a, "记了动作");
  assert.ok(JSON.parse(a!.detail).integrationId, "带上了要补的集成");
  await ask("Google Ads 暂停一个活动", [{ id: "g7", name: "report_ontology_gap", args: { kind: "action", term: "TikTok 改预算" } }]);
  assert.equal((await rows()).filter((x) => x.kind === "action").length, 1, "没有标准写动作的平台不记");
});
