// 缺什么自己提（流 g，设计 §2）：点「补上」之后——脚本化模型 + 假平台端到端。
//   - 连接：新开 Kumi 会话，先接后答确定地走（复用草稿、停在「去连接」，不问模型）；填好凭据自动发布 → 核对后补上、回执写结果；
//   - 定时报告：直接建自动化并先跑一次，跑完补上；撤回 = 删掉这条自动化，建议回到清单；
//   - 正在补时撤回 = 停下（退出搭建），回到清单；
//   - 搭建会话里免确认只认那一张；
//   - 所有者自己在别处接上了平台：连接建议直接记成补上，不再列出。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { startFakePlatforms } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations } from "./helpers/ontology-live.ts";
import { useFakeIntent } from "./helpers/fake-intent.ts";

await setupTestDb("suggestions-fill");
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
const { standardIntegration } = await import("../shared/connect-first.ts");
const { repo } = await import("../server/db/data-source.ts");
const { Automations, Memberships, Runs, Sessions, Suggestions } = await import("../server/db/entities.ts");
const { runHooksSettled } = await import("../server/engine/run-hooks.ts");
const S = await import("../server/suggestions/service.ts");
const F = await import("../server/suggestions/fill.ts");
const D = await import("../server/decisions/service.ts");
type Ctx = import("../server/store.ts").Context;

const ws = app.workspace;
const owner: Ctx = { workspaceId: ws, userId: (await repo(Memberships).findOneByOrFail({ workspaceId: ws, role: "owner" })).userId, role: "owner" };
const pv = await app.request("/resources", "POST", { kind: "provider", name: "m", data: { protocol: "openai", baseUrl: model.base, model: "kumi-fill", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(pv.status, 201, pv.text);
const kumiCalls: ScriptInput[] = [];
model.setScript("kumi-fill", (i) => {
  if (!/你是 Kumi/.test(i.system)) return { text: "标题" };
  kumiCalls.push(i);
  return { text: "好的，这是上周的对比。" };
});
let n = 0;
const hit = (userId: string) => ({ workspaceId: ws, userId, sessionId: "s_" + userId, runId: `r_${++n}` });
const settle = async (sessionId: string) => {
  for (let i = 0; i < 200; i++) {
    const s = await repo(Sessions).findOneBy({ id: sessionId });
    if (!s?.activeRun) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  await runHooksSettled();
};
const itemOf = async (id: string) => (await D.listDecisions(owner)).items.find((x) => x.id === `suggestion:${id}`);

test("连接：补上 → 新会话里先接后答确定地走、停在「去连接」（不问模型）；填好凭据自动发布 → 补上了，回执写结果", async () => {
  const def = { ...standardIntegration("meta")!, baseUrl: fake.integrations().meta.data.baseUrl };
  const dr = await app.request("/resources", "POST", { kind: "integration", name: "Meta 广告", data: { ...def, status: "draft" } });
  assert.equal(dr.status, 201, dr.text);
  const a = (await S.recordSuggestion(hit("u1"), { kind: "connection", term: "Meta", platform: "meta" }))!;
  await S.recordSuggestion(hit("u2"), { kind: "connection", term: "Meta", platform: "meta" });
  assert.ok(await itemOf(a.id));
  kumiCalls.length = 0;
  const r = await D.decide(owner, `suggestion:${a.id}`, "fill");
  // 有内置模板的平台：回执直接指到那个连接（界面当场打开它填凭据，d 流）
  assert.deepEqual(r.link, { name: "connections", integrationId: dr.body.id });
  const sid = (await repo(Suggestions).findOneByOrFail({ id: a.id })).fillSessionId!;
  await settle(sid);
  const row = await repo(Suggestions).findOneByOrFail({ id: a.id });
  assert.equal(row.status, "building");
  assert.equal(row.fillSessionId, sid);
  const d = (await app.request(`/sessions/${sid}`)).body;
  assert.equal(d.session.build?.kind, "integration");
  assert.equal(d.session.build?.target?.id, dr.body.id, "复用草稿，目标是它");
  assert.equal(kumiCalls.length, 0, "先接后答确定地走，不问模型");
  assert.match(JSON.stringify(d.messages), /去连接/);
  // p2：第一句不再由 Kumi 代发「（来自「等你处理」的建议补上）…」，会话页顶部一条系统横幅写来源（fillOrigin）
  const first = (d.messages as any[]).find((m) => m.role === "user");
  assert.match(JSON.stringify(first.content), /帮我接入 Meta/);
  assert.doesNotMatch(JSON.stringify(d.messages), /来自「等你处理」/);
  assert.equal(d.fillOrigin?.kind, "connection");
  assert.ok(d.fillOrigin?.by, "写谁同意的");
  assert.ok(d.fillOrigin?.at);
  assert.match(JSON.stringify(d.fillOrigin?.title), /\{platform\}/);
  // 模型照样知道来源：第一轮的隐藏提示里写着，之后的轮次从记录里看到（不再重复加）
  const turn2 = await app.request(`/sessions/${sid}/runs`, "POST", { input: "好了吗" });
  assert.equal(turn2.status, 201, turn2.text);
  await settle(sid);
  const seen = JSON.stringify(kumiCalls.at(-1)?.messages ?? []);
  assert.equal((seen.match(/在「等你处理」里同意了「建议补上：/g) ?? []).length, 1, seen.slice(0, 2000));
  assert.equal(await F.fillHintFor(ws, sid), null, "第二轮起不再加");
  kumiCalls.length = 0;
  assert.equal(await itemOf(a.id), undefined, "拍板后不在清单里");
  const cred = await app.request(`/integrations/${dr.body.id}/credentials`, "PUT", { scope: "workspace", credentials: JSON.parse(fake.integrations().meta.secret) });
  assert.equal(cred.status, 200, cred.text);
  assert.equal(cred.body.autoPublished, true, JSON.stringify(cred.body));
  await F.reconcileSuggestions(ws);
  const done = await repo(Suggestions).findOneByOrFail({ id: a.id });
  assert.equal(done.status, "done");
  const receipt = (await D.listDecisions(owner)).handled.find((x) => x.id === r.id)!;
  assert.equal(receipt.result?.state, "done");
  assert.match(receipt.result!.text.m, /已补上 \{platform\} 数据/);
  // 免确认只认那一张：把这个会话当成在补技能的会话
  const run = await repo(Runs).findOneByOrFail({ sessionId: sid });
  await repo(Suggestions).insert({ ...done, id: "sg_fake_skill", kind: "skill", key: "x", status: "building", fillSessionId: sid });
  assert.equal(await F.fillToolAllowedForRun(ws, run.id, "create_skill"), true);
  assert.equal(await F.fillToolAllowedForRun(ws, run.id, "publish_app"), false);
  assert.equal(await F.fillToolAllowedForRun(ws, run.id, "save_integration"), false);
  assert.equal(await F.fillToolAllowedForRun(ws, run.id, "onto_pause_campaign"), false);
  await repo(Suggestions).delete({ id: "sg_fake_skill" });
});

test("定时报告：补上 → 建好自动化并先跑一次，跑完补上；撤回 = 删掉自动化，回到清单", async () => {
  const a = (await S.recordSuggestion(hit(owner.userId), { kind: "report", term: "各渠道周对比", need: "看各渠道花费与 ROAS", wished: true }))!;
  const r = await D.decide(owner, `suggestion:${a.id}`, "fill");
  assert.equal(r.link?.name, "automation");
  const autoId = (r.link as { id: string }).id;
  const auto = await repo(Automations).findOneByOrFail({ id: autoId });
  assert.match(auto.schedule, /"weekly"/);
  assert.match(auto.schedule, /"09:00"/);
  for (let i = 0; i < 100 && (await repo(Suggestions).findOneByOrFail({ id: a.id })).status !== "done"; i++) {
    await new Promise((res) => setTimeout(res, 100));
    await runHooksSettled();
    await F.reconcileSuggestions(ws);
  }
  assert.equal((await repo(Suggestions).findOneByOrFail({ id: a.id })).status, "done", "第一次运行完成 = 补上了");
  const back = await D.revertDecision(owner, r.id);
  assert.match(back.result!.text.m, /已撤回：这条定时报告已删掉/);
  assert.equal(await repo(Automations).countBy({ id: autoId }), 0);
  assert.equal((await repo(Suggestions).findOneByOrFail({ id: a.id })).status, "open");
  assert.ok(await itemOf(a.id), "回到清单");
});

test("技能：正在补时撤回 = 停下、退出搭建，回到清单", async () => {
  const a = (await S.recordSuggestion(hit(owner.userId), { kind: "skill", term: "周报整理", need: "先拉数、再对比、最后写三条结论", wished: true }))!;
  const r = await D.decide(owner, `suggestion:${a.id}`, "fill");
  const sid = (r.link as { sessionId: string }).sessionId;
  await settle(sid);
  assert.equal((await app.request(`/sessions/${sid}`)).body.session.build?.kind, "skill");
  assert.equal((await repo(Suggestions).findOneByOrFail({ id: a.id })).status, "building", "没存技能：还在补");
  const back = await D.revertDecision(owner, r.id);
  assert.match(back.result!.text.m, /已停下/);
  assert.equal((await app.request(`/sessions/${sid}`)).body.session.build?.active, false);
  assert.equal((await repo(Suggestions).findOneByOrFail({ id: a.id })).status, "open");
});

test("所有者自己在别处接上了平台：连接建议直接记成补上，不再列出", async () => {
  const a = (await S.recordSuggestion(hit("u1"), { kind: "connection", term: "GA4", platform: "ga4" }))!;
  await S.recordSuggestion(hit("u2"), { kind: "connection", term: "GA4", platform: "ga4" });
  assert.ok(await itemOf(a.id));
  await addFakeIntegrations(owner, fake, ["ga4"]);
  assert.equal(await itemOf(a.id), undefined);
  assert.equal((await repo(Suggestions).findOneByOrFail({ id: a.id })).status, "done");
});
