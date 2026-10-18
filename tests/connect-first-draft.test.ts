/**
 * 真实复测 r13（main 5645b865，会话 session_2c0da004064c4483b07de8923e1a812d）：空间 B 里已经有上一轮先接后答留下的草稿集成「Meta 广告」（未连接），
 * 新会话问「昨天 Meta 花了多少」——先接后答只认「没有任何集成」，没命中；交给模型后又反问「两个办法选一个…」，没复用草稿、没出「去连接」。
 * 现在：用户要接这个平台（意图判断 connect_platform:meta ≥ 0.85，WP13；只问数「昨天 Meta 花了多少」不代答，交给主模型）、
 * 而它在空间里没有**可用**的集成（没有集成，或只有草稿 / 没连上 / 授权失效）都命中——
 *   - 有可复用的草稿：不再建（不出集成确认卡），进入接入模式（target 是它），试调用一次出「去连接」卡，停在填令牌那一步；
 *   - 填好令牌：试调用通过就自动发布、退出接入模式；接好后原问题答完；
 *   - 同平台有几个草稿：取最近改过的那个；
 *   - 已经可用（发布了、连上了）：不走。
 * 夹具：真实空间 B 的草稿集成定义（tests/fixtures/answer-first-real/r13-workspace-b.json，不含凭据；地址换成假平台）。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { startFakePlatforms } from "./helpers/fake-ad-platforms.ts";
import { useFakeIntent } from "./helpers/fake-intent.ts";

await setupTestDb("connect-first-draft");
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
const intent = await useFakeIntent();
const CONNECT = "帮我把 Meta 广告接上";
intent.set(CONNECT, { "connect_platform:meta": 0.95, "build:integration": 0.05 });
intent.set("昨天 Meta 花了多少", { ask_data: 0.98, "connect_platform:meta": 0.02 });
const FIX = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures/answer-first-real/r13-workspace-b.json"), "utf8"));
const ymd = (offsetDays: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + offsetDays * 86_400_000));
fake.meta.campaigns.splice(0, Infinity, { id: "238500000501", name: "秋季拉新", status: "ACTIVE" });
fake.meta.insights.push({ campaign_id: "238500000501", campaign_name: "秋季拉新", date_start: ymd(-1), date_stop: ymd(-1), spend: "512.00", account_currency: "USD", action_values: [{ action_type: "omni_purchase", value: "1000" }] });

await app.request("/settings/timezone", "PUT", { timezone: "Asia/Shanghai" });
const pv = await app.request("/resources", "POST", { kind: "provider", name: "openrouter-claude", data: { protocol: "openai", baseUrl: model.base, model: "kumi-r13", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(pv.status, 201, pv.text);
const kumiCalls: ScriptInput[] = [];
// 真实模型在 r13 里的回法：反问「两个办法选一个」；接好后（有 compute_metric）照常算
model.setScript("kumi-r13", (i) => {
  if (!/你是 Kumi/.test(i.system)) return { text: "昨天 Meta 花了多少" };
  kumiCalls.push(i);
  if (i.tools.includes("compute_metric")) {
    const r = i.toolResults.find((x) => x.content.includes('"total"'));
    if (!r) return { calls: [{ id: `cm_${kumiCalls.length}`, name: "compute_metric", args: { metric: "spend", periodKind: "calendar", period: "yesterday" } }] };
    return { text: `昨天 Meta 花了 ${JSON.parse(r.content.slice(r.content.indexOf("{"))).total.value} USD。` };
  }
  return { text: "要查这个数，需要先把数据接进来，两个办法选一个：接入 Meta 广告账户，或上传花费表。要现在开始接 Meta 吗？" };
});

const fakeBase = fake.integrations().meta.data.baseUrl;
/** 按真实空间建上一轮留下的草稿（定义照真实的来，只把地址换到假平台；没有凭据） */
const draft = async (name = FIX.integration.name, slug = FIX.integration.data.slug) => {
  const r = await app.request("/resources", "POST", { kind: "integration", name, data: { ...FIX.integration.data, slug, baseUrl: fakeBase } });
  assert.equal(r.status, 201, r.text);
  return r.body.id as string;
};
const ask = async (input: string) => {
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  const done = await app.waitRun(r.body.runId, (x) => x.status === "awaiting_approval" || !["running"].includes(x.status));
  return { sid, runId: r.body.runId as string, done };
};
const lastAssistant = async (sid: string) => {
  const d = (await app.request(`/sessions/${sid}`)).body;
  return [...d.messages].reverse().find((m: { role: string; content: string }) => m.role === "assistant" && m.content?.trim())?.content as string;
};
const integrations = async () => ((await app.request("/resources?kind=integration")).body as { id: string; name: string; kind: string }[]).filter((x) => x.kind === "integration");

test("夹具是真实空间 B 的草稿：Meta 广告、草稿、标准三个读动作；原来的自动标题是「Meta昨日股价表现」", () => {
  assert.equal(FIX.integration.data.status, "draft");
  assert.deepEqual(FIX.integration.data.actions.map((a: { name: string }) => a.name), ["list_ad_accounts", "list_campaigns", "get_insights"]);
  assert.equal(FIX.session.autoTitle, "Meta昨日股价表现");
});

test("已有同平台草稿（没连上）：命中先接后答、复用它——不再建、不出确认卡，出「去连接」，停在填令牌；填好自动发布、原问题答完", async () => {
  const id = await draft();
  kumiCalls.length = 0;
  // 只问数：不代答（交给主模型；常驻信息写着 Meta 没接）
  kumiCalls.length = 0;
  await ask(FIX.session.question);
  assert.ok(kumiCalls.length > 0, "只问数时交给主模型");
  kumiCalls.length = 0;
  const { sid, done } = await ask(CONNECT);
  assert.equal(done.status, "completed", JSON.stringify(done).slice(0, 500));
  assert.equal(kumiCalls.length, 0, "模型没被问到，不会反问");
  assert.equal((await integrations()).length, 1, "没有再建一个");
  const text = await lastAssistant(sid);
  assert.match(text, /工作空间里已经有「Meta 广告」，只是还没连上，我接着用它/);
  assert.match(text, /去连接/);
  assert.match(text, /自动发布/);
  assert.doesNotMatch(text, /两个办法|哪条|要现在开始/);
  const detail = (await app.request(`/sessions/${sid}`)).body;
  assert.equal(detail.session.build?.kind, "integration");
  assert.equal(detail.session.build?.target?.id, id, "接入模式的目标就是这个草稿");
  // 界面上出「去连接」卡：试调用的结果带 needsConnection 和这个集成
  const tr = detail.messages.find((m: { role: string; content: string }) => m.role === "toolResult" && m.content.includes("needsConnection"));
  assert.ok(tr && tr.content.includes(id), "试调用结果里有 needsConnection 与这个集成");

  // 填令牌：试调用通过就自动发布（不用再点发布），接入模式退出
  const cred = await app.request(`/integrations/${id}/credentials`, "PUT", { scope: "workspace", credentials: JSON.parse(fake.integrations().meta.secret) });
  assert.equal(cred.body.autoPublished, true, JSON.stringify(cred.body));
  for (let n = 0; n < 100 && (await app.request(`/sessions/${sid}`)).body.session.build?.active; n++) await new Promise((res) => setTimeout(res, 20));
  assert.equal((await app.request(`/sessions/${sid}`)).body.session.build?.active, false);
  // 卡片接着：生成默认本体（账户只有一个直接用）→ 替用户说「接好了」→ 原问题答完
  const s = (await app.request("/ontology/answer-first", "POST", {})).body;
  assert.equal(s.state, "default", JSON.stringify(s).slice(0, 300));
  const r2 = await app.request(`/sessions/${sid}/runs`, "POST", { input: "「Meta 广告」接好了，请接着把刚才的问题答完。" });
  await app.waitRun(r2.body.runId);
  assert.match(await lastAssistant(sid), /昨天 Meta 花了 512 USD/);
  // 已经可用（发布了、连上了）：不再走先接后答
  kumiCalls.length = 0;
  await ask("昨天 Meta 花了多少");
  assert.ok(kumiCalls.length > 0, "可用了就照常问数");
});

test("同平台有几个草稿：复用最近改过的那个", async () => {
  // 上一个用例的已经发布可用：删掉，换成两个草稿
  for (const x of await integrations()) await app.request(`/resources/${x.id}`, "DELETE");
  await app.request("/trash/purge", "POST", {}).catch(() => {});
  const older = await draft("Meta 广告");
  const newer = await draft("Meta 广告 (2)", "meta-ads-2");
  await new Promise((res) => setTimeout(res, 15));
  // 改一下 newer，让它最近
  const full = (await app.request(`/resources/${newer}`)).body;
  await app.request(`/resources/${newer}`, "PUT", { kind: "integration", name: full.name, data: { ...full.data, description: "改过" } });
  kumiCalls.length = 0;
  const { sid } = await ask(CONNECT);
  assert.equal(kumiCalls.length, 0);
  assert.equal((await app.request(`/sessions/${sid}`)).body.session.build?.target?.id, newer);
  assert.match(await lastAssistant(sid), /「Meta 广告 \(2\)」/);
  void older;
});

test("复用时的说法：授权失效走重新授权；英文不夹中文", async () => {
  const { connectReuseText } = await import("../server/engine/connect-first.ts");
  const plan = { label: "Meta", input: "昨天 Meta 花了多少", locale: "zh" as const };
  assert.match(connectReuseText(plan, { id: "i", name: "Meta 广告", reauth: true, probe: "list_ad_accounts" }), /授权失效了.*重新填一份 Meta 的访问令牌（或重新授权）/);
  const en = connectReuseText({ ...plan, locale: "en", input: "How much did we spend on Meta yesterday?" }, { id: "i", name: "Meta Ads", reauth: false, probe: "list_ad_accounts" });
  assert.ok(!/[一-鿿]/.test(en), en);
});
