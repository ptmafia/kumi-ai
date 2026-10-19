/**
 * 真实复测 r11 B（kumi-research/real-tests/r11/b，会话 session_9b6a6de18d8d4a41bdd90884474b8b71）：空间只接了模型，用户问「昨天 Meta 花了多少」，
 * 真实模型回「要补的话有两条路……你想走哪条？」——指令里那句话没起作用。现在改成确定性的（server/engine/connect-first.ts）：
 *   - 问到没接的标准平台的数（意图判断 ask_data 有把握，平台按专名点名，WP13：西语「la meta de ROAS」不算点名），或要接它（connect_platform ≥ 0.85）、
 *     平台还没有可用的集成：这次运行不问模型，系统代答——start_build（接入数据）→ save_integration（Meta 标准只读集成；内置模板原样、只读，不出确认卡，乔布斯评审 P1-4）→ 一段固定说明（去连接填令牌；上传表格只是次要的一句）；
 *     这里的假模型照真实模型那样回「两条路」，验证它根本没被问到；
 *   - 代答里的 save_integration 万一被拒（例如改过的定义要确认）：同样确定地收尾（先不接），不反问，并退出接入模式（P0-6）；
 *   - 接好（填令牌、发布）且令牌列不出账户：卡点填编号 → 试调用验证 → 生成默认本体 → 卡片替用户说「接好了」→ 原问题答完；
 *   - 意图判断拿不准 / 超时 / 关着：不代答，交给模型，常驻信息写着 Meta 没接，回答下面服务端照样给「连接 Meta」；
 *   - 不该走的：不是问数 / 要接（「Meta 是什么」）、成员（没有接入权限）、已经有集成。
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
import { useFakeIntent } from "./helpers/fake-intent.ts";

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
const { connectFirstPlatform, standardIntegration } = await import("../shared/connect-first.ts");
const { namedPlatforms } = await import("../shared/platform-names.ts");
const intent = await useFakeIntent();
// 点「连接 Meta」替用户说的那句（connect_offer 的 prompt）
const CONNECT = "帮我接入 Meta 的数据";
intent.set(CONNECT, { "connect_platform:meta": 0.96, "build:integration": 0.04 });
intent.set(FIX_QUESTION(), { ask_data: 0.99 });
function FIX_QUESTION() {
  return "昨天 Meta 花了多少";
}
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
    if (!r) return { calls: [{ id: `cm_${kumiCalls.length}`, name: "compute_metric", args: { metric: "spend", periodKind: "calendar", period: "yesterday" } }] };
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

test("要不要代答看意图判断：问数 + 按专名点名了一个标准平台，或 connect_platform:<标准平台> ≥ 0.85；标准 Meta 集成是只读标准动作 + 系统用户令牌", () => {
  const p = (i: { value: string; p: number } | null, t: string) => connectFirstPlatform(i, t);
  assert.deepEqual(p({ value: "ask_data", p: 0.99 }, "昨天 Meta 花了多少"), { platform: "meta", asked: "data" });
  assert.deepEqual(p({ value: "ask_data", p: 0.99 }, "How much did we spend on Facebook yesterday?"), { platform: "meta", asked: "data" });
  assert.deepEqual(p({ value: "ask_data", p: 0.99 }, "上周 Shopify 卖了多少"), { platform: "shopify", asked: "data" });
  assert.equal(p({ value: "ask_data", p: 0.99 }, "¿Vamos bien con la meta de ROAS?"), null, "西语的 meta 是目标，不算点名");
  assert.equal(p({ value: "ask_data", p: 0.99 }, "Meta 和 Shopify 上周各花了多少"), null, "几个平台交给模型");
  assert.equal(p({ value: "ask_data", p: 0.99 }, "Meta 和抖音各花了多少"), null);
  assert.equal(p({ value: "ask_definition", p: 0.99 }, "Meta 是什么"), null, "不是问数");
  assert.deepEqual(p({ value: "connect_platform:meta", p: 0.96 }, "帮我接入 Meta 的数据"), { platform: "meta", asked: "connect" });
  assert.equal(p({ value: "connect_platform:meta", p: 0.8 }, "x"), null, "要接时不到 0.85");
  assert.equal(p({ value: "connect_platform:tiktok_ads", p: 0.99 }, "x"), null, "没有数据包的平台交给模型");
  assert.equal(p(null, "昨天 Meta 花了多少"), null, "拿不准 / 关着：交给模型");
  assert.deepEqual(namedPlatforms("昨天 Meta 花了多少").map((p) => p.key), ["meta"]);
  assert.deepEqual(namedPlatforms("¿Vamos bien con la meta de ROAS?"), [], "西语的 meta 是目标");
  assert.deepEqual(namedPlatforms("metadata 是什么意思").map((p) => p.key), [], "整词才算");
  const def = standardIntegration("meta")!;
  assert.equal(def.slug, "meta-ads");
  assert.deepEqual(def.auth, { type: "bearer" });
  assert.deepEqual(def.actions.map((a) => a.name), ["list_ad_accounts", "list_campaigns", "get_insights"]);
  assert.ok(def.actions.every((a) => a.effect === "read"));
});

test("缺 Meta：不问模型，直接发起接入——接入模式 → 按内置模板建好（不出确认卡）→ 一段固定说明（去连接填令牌、上传表格是次要的一句），不反问；接好、填账户编号后原问题答完", async () => {
  kumiCalls.length = 0;
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  // 意图判断拿不准（这句没答）：不代答，交给模型；常驻信息写着 Meta 没接，回答下面给「连接 Meta」
  const s0 = (await app.request("/sessions", "POST", {})).body.id as string;
  const ask0 = await run(s0, "Meta 昨天的花费是多少钱");
  await app.waitRun(ask0);
  assert.ok(kumiCalls.length > 0, "拿不准时交给模型");
  const offer = (await app.request(`/sessions/${s0}`)).body.runs.find((x: { id: string }) => x.id === ask0).connectOffer;
  assert.equal(offer?.offers?.[0]?.prompt, CONNECT, JSON.stringify(offer));
  assert.match(JSON.stringify(kumiCalls[0].messages), /还没接：[^。]*Meta/, "常驻信息里写着 Meta 没接");
  // 问数、意图判断有把握：系统代答接入
  kumiCalls.length = 0;
  const runId = await run(sid, FIX.wsB.question);
  const { run: r, action } = await pending(runId);
  assert.equal(action, undefined, "内置只读模板不出「保存集成」确认卡：人只做填令牌这一个卡点");
  assert.equal(r.status, "completed", JSON.stringify(r).slice(0, 600));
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

test("代答的 save_integration 被拒：确定地收尾（先不接、可以上传表格），不反问，记下「拒绝了」好在运行结束时退出接入模式（P0-6）", async () => {
  const { connectPrefill } = await import("../server/engine/connect-first.ts");
  const plan: any = { runId: "r", input: "上周 Facebook 广告的 ROAS 是多少？", platform: "meta", label: "Meta", kind: "integration", locale: "zh", ids: { start: "s1", save: "s2" }, integration: { ...standardIntegration("meta")!, name: "Meta 广告" } };
  const call = (id: string, name: string) => ({ role: "assistant", content: [{ type: "toolCall", id, name, arguments: {} }] });
  const messages = [
    { role: "user", content: plan.input },
    call("s1", "start_build"),
    { role: "toolResult", toolCallId: "s1", isError: false, content: [{ type: "text", text: "ok" }] },
    call("s2", "save_integration"),
    { role: "toolResult", toolCallId: "s2", isError: true, content: [{ type: "text", text: "用户拒绝了本次工具调用" }] },
  ];
  const reply = connectPrefill(plan)({ messages }) as { text: string };
  assert.match(reply.text, /先不接 Meta/);
  assert.doesNotMatch(reply.text, /哪条/);
  assert.equal(plan.declined, true);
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
