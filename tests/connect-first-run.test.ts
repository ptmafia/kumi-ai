/**
 * 真实复测 r11 B（kumi-research/real-tests/r11/b，会话 session_9b6a6de18d8d4a41bdd90884474b8b71）：空间只接了模型，用户问「昨天 Meta 花了多少」，
 * 真实模型回「要补的话有两条路……你想走哪条？」——指令里那句话没起作用。现在改成确定性的（server/engine/connect-first.ts）：
 *   - 问到的数要的平台还没有集成：这次运行不问模型，系统代答——start_build（接入数据）→ save_integration（Meta 标准只读集成，出确认卡）→ 一段固定说明（去连接填令牌；上传表格只是次要的一句）；
 *     这里的假模型照真实模型那样回「两条路」，验证它根本没被问到；
 *   - 确认卡上拒绝：同样确定地收尾（先不接），不反问；
 *   - 接好（填令牌、发布）且令牌列不出账户：卡点填编号 → 试调用验证 → 生成默认本体 → 卡片替用户说「接好了」→ 原问题答完；
 *   - 不该走的：不是问数（「Meta 是什么」）、成员（没有接入权限）、已经有集成。
 * 夹具：真实空间 B 的状态（tests/fixtures/answer-first-real/r11-workspaces.json：只有模型、公共本体 v0 且为空）。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { startFakePlatforms, FAKE_IDS } from "./helpers/fake-ad-platforms.ts";

await setupTestDb("connect-first-run");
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
const FIX = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures/answer-first-real/r11-workspaces.json"), "utf8"));
const { recognizePlatformNeed, standardIntegration } = await import("../shared/connect-first.ts");
const ws = app.workspace;
await app.request("/settings/timezone", "PUT", { timezone: FIX.wsB.core.settings.timezone });
const p = await app.request("/resources", "POST", { kind: "provider", name: "openrouter-claude", data: { protocol: "openai", baseUrl: model.base, model: "kumi-cf", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(p.status, 201, p.text);
const ymd = (offsetDays: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + offsetDays * 86_400_000));
fake.meta.campaigns.splice(0, Infinity, { id: "238500000401", name: "秋季拉新", status: "ACTIVE" });
fake.meta.insights.push({ campaign_id: "238500000401", campaign_name: "秋季拉新", date_start: ymd(-1), date_stop: ymd(-1), spend: "640.00", account_currency: "USD", action_values: [{ action_type: "omni_purchase", value: "1500" }] });

const kumiCalls: ScriptInput[] = [];
// 真实模型在 r11 里的回法：反问「两条路」；接好后（有 compute_metric）照常算昨天花费
model.setScript("kumi-cf", (i) => {
  if (!/你是 Kumi/.test(i.system)) return { text: "Meta 昨日花费" };
  kumiCalls.push(i);
  if (i.tools.includes("compute_metric")) {
    const r = i.toolResults.find((x) => x.content.includes('"total"'));
    if (!r) return { calls: [{ id: `cm_${kumiCalls.length}`, name: "compute_metric", args: { metric: "spend", period: "yesterday" } }] };
    const v = JSON.parse(r.content.slice(r.content.indexOf("{"))).total.value;
    return { text: `昨天 Meta 花了 ${v} USD（花费 · 平台口径 v1，默认口径）。` };
  }
  return { text: "要补的话有两条路：接入 Meta 广告数据，或者先把 Meta 的花费表上传上来。你想走哪条？" };
});

const run = async (sid: string, input: string) => {
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  return r.body.runId as string;
};
const pending = async (runId: string) => {
  const r = await app.waitRun(runId, (x) => x.status === "awaiting_approval" || !["running"].includes(x.status));
  return { run: r, action: (r.actions ?? []).find((a: { status: string }) => a.status === "awaiting_approval") };
};
const lastAssistant = async (sid: string) => {
  const d = (await app.request(`/sessions/${sid}`)).body;
  return [...d.messages].reverse().find((m: { role: string; content: string }) => m.role === "assistant" && m.content?.trim())?.content as string;
};

test("夹具：真实空间 B 只接了模型，公共本体 v0、为空", () => {
  assert.equal(FIX.wsB.core.v, 0);
  assert.equal(FIX.wsB.core.draft.types.length, 0);
  assert.ok(!FIX.wsB.assets.some((a: [string, string]) => a[0] === "integration"));
  assert.equal(FIX.wsB.question, "昨天 Meta 花了多少");
});

test("认平台的规则：问数且点名一个平台才算；标准 Meta 集成是只读标准动作 + 系统用户令牌", () => {
  assert.equal(recognizePlatformNeed("昨天 Meta 花了多少"), "meta");
  assert.equal(recognizePlatformNeed("How much did we spend on Facebook yesterday?"), "meta");
  assert.equal(recognizePlatformNeed("昨日の Meta 広告費はいくら？"), "meta");
  assert.equal(recognizePlatformNeed("上周 Shopify 卖了多少"), "shopify");
  assert.equal(recognizePlatformNeed("Meta 是什么"), null, "不是问数");
  assert.equal(recognizePlatformNeed("Meta 和 Shopify 上周各花了多少"), null, "两个平台交给模型");
  assert.equal(recognizePlatformNeed("metadata 是什么意思，花了多少"), null, "整词才算");
  assert.equal(recognizePlatformNeed("分别处理 Meta 和 Google 上 ROAS 低于 1 的广告"), null, "还提到别的平台");
  assert.equal(recognizePlatformNeed("Meta 和抖音各花了多少"), null);
  assert.equal(recognizePlatformNeed("上周 Google Ads 花了多少"), "google_ads");
  const def = standardIntegration("meta")!;
  assert.equal(def.slug, "meta-ads");
  assert.deepEqual(def.auth, { type: "bearer" });
  assert.deepEqual(def.actions.map((a) => a.name), ["list_ad_accounts", "list_campaigns", "get_insights"]);
  assert.ok(def.actions.every((a) => a.effect === "read"));
});

test("缺 Meta：不问模型，直接发起接入——接入模式 → 集成确认卡 → 允许后一段固定说明（去连接填令牌、上传表格是次要的一句），不反问；接好、填账户编号后原问题答完", async () => {
  kumiCalls.length = 0;
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  const runId = await run(sid, FIX.wsB.question);
  const { run: r, action } = await pending(runId);
  assert.equal(r.status, "awaiting_approval", JSON.stringify(r).slice(0, 600));
  assert.equal(action.tool ?? action.name, action.tool ? "save_integration" : "保存系统集成");
  assert.equal(kumiCalls.length, 0, "模型一次都没被问到（不会出现「你想走哪条」）");
  const dec = await app.request(`/actions/${action.id}/decision`, "POST", { approved: true, reason: "" });
  assert.equal(dec.status, 200, dec.text);
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", JSON.stringify(done).slice(0, 600));
  assert.equal(kumiCalls.length, 0);
  const text = await lastAssistant(sid);
  assert.match(text, /「Meta 广告」建好了/);
  assert.match(text, /去连接/);
  assert.match(text, /昨天 Meta 花了多少/);
  assert.match(text, /上传表格/);
  assert.doesNotMatch(text, /哪条|二选一|要不要/);
  // 集成按标准建好（草稿，等人填令牌、发布），会话在接入模式里
  const integ = (await app.request("/resources?kind=integration")).body.find((x: { name: string }) => x.name === "Meta 广告");
  assert.ok(integ, "建好了集成");
  assert.equal(integ.data.slug, "meta-ads");
  const sess = (await app.request(`/sessions/${sid}`)).body.session;
  assert.equal(sess.build?.kind, "integration");
  assert.equal(sess.build?.active, true);

  // 人做卡点：填令牌、发布（测试里把标准地址换到假平台，等同真实网络）；令牌列不出账户
  const { repo } = await import("../server/db/data-source.ts");
  const { Memberships } = await import("../server/db/entities.ts");
  const ownerRow = await repo(Memberships).findOneByOrFail({ workspaceId: ws, role: "owner" });
  const owner = { workspaceId: ws, userId: ownerRow.userId, role: "owner" as const };
  const { updateResource } = await import("../server/store.ts");
  const full = (await app.request(`/resources/${integ.id}`)).body;
  await updateResource(owner, integ.id, integ.name, { ...full.data, baseUrl: fake.integrations().meta.data.baseUrl });
  fake.meta.accounts = [];
  try {
    assert.equal((await app.request(`/integrations/${integ.id}/credentials`, "PUT", { scope: "workspace", credentials: JSON.parse(fake.integrations().meta.secret) })).status, 200);
    assert.equal((await app.request(`/integrations/${integ.id}/publish`, "POST", {})).status, 200);
    // 接入收尾：集成发布、连上了，会话退出接入模式（后台做，等一下）
    for (let n = 0; n < 100 && (await app.request(`/sessions/${sid}`)).body.session.build?.active; n++) await new Promise((res) => setTimeout(res, 20));
    assert.equal((await app.request(`/sessions/${sid}`)).body.session.build?.active, false);
    // 集成卡片看到接好了：请服务端生成默认本体——列不出账户，卡点填编号
    const s1 = (await app.request("/ontology/answer-first", "POST", {})).body;
    assert.equal(s1.state, "choose", JSON.stringify(s1).slice(0, 400));
    assert.equal(s1.choices[0].manual.reason, "empty");
    const s2 = (await app.request("/ontology/answer-first", "POST", { picks: { meta_account_id: FAKE_IDS.metaAccount } })).body;
    assert.equal(s2.state, "default", JSON.stringify(s2).slice(0, 400));
    assert.equal(s2.answer.value, 640);
  } finally {
    fake.meta.accounts = undefined;
  }
  // 卡片替用户说「接好了」：原问题答完（这一轮不再走先接后答，模型有 compute_metric）
  const run2 = await run(sid, "「Meta 广告」接好了，请接着把刚才的问题答完。");
  const d2 = await app.waitRun(run2);
  assert.equal(d2.status, "completed");
  assert.match(await lastAssistant(sid), /昨天 Meta 花了 640 USD/);
});

test("确认卡上拒绝建集成：同样确定地收尾（先不接、可以上传表格），不反问", async () => {
  // 上一个用例已经建了 Meta 集成：换一个没接过的平台的说法不好造，这里删掉它重来
  const integ = (await app.request("/resources?kind=integration")).body.find((x: { name: string }) => x.name === "Meta 广告");
  if (integ) await app.request(`/resources/${integ.id}`, "DELETE");
  await app.request("/resources/trash/purge", "POST", {}).catch(() => {});
  kumiCalls.length = 0;
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  const runId = await run(sid, "上周 Facebook 广告的 ROAS 是多少？");
  const { action } = await pending(runId);
  assert.ok(action, "删掉集成后又走先接后答、出集成确认卡");
  await app.request(`/actions/${action.id}/decision`, "POST", { approved: false, reason: "" });
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed");
  assert.equal(kumiCalls.length, 0);
  const text = await lastAssistant(sid);
  assert.match(text, /先不接 Meta/);
  assert.doesNotMatch(text, /哪条/);
});

test("收尾的话按语言写；拒绝时的说法", async () => {
  const { connectFinalText } = await import("../server/engine/connect-first.ts");
  const en = connectFinalText({ label: "Meta", input: "How much did we spend on Meta yesterday?", locale: "en" }, true, "Meta Ads");
  assert.ok(!/[一-鿿]/.test(en), en);
  assert.match(connectFinalText({ label: "Meta", input: "昨天 Meta 花了多少", locale: "zh" }, false, "Meta 广告"), /先不接 Meta/);
});

test("不该走的：不是问数 / 成员没有接入权限 → 照常交给模型", async () => {
  kumiCalls.length = 0;
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  const r1 = await run(sid, "Meta 是什么");
  await app.waitRun(r1);
  assert.ok(kumiCalls.length > 0, "模型照常回答");
  const member = await app.addMember("member");
  kumiCalls.length = 0;
  const sid2 = (await app.request("/sessions", "POST", {}, member)).body.id as string;
  const r2 = await app.request(`/sessions/${sid2}/runs`, "POST", { input: "昨天 Google Ads 花了多少" }, member);
  assert.equal(r2.status, 201, r2.text);
  for (let n = 0; n < 300; n++) {
    const x = await app.request(`/runs/${r2.body.runId}`, "GET", undefined, member);
    if (!["running", "awaiting_approval"].includes(x.body?.status)) break;
    await new Promise((res) => setTimeout(res, 20));
  }
  assert.ok(kumiCalls.length > 0, "成员不能接入：交给模型照实说要找谁");
});
