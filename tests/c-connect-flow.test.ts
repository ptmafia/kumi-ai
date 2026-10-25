/**
 * C 成熟连接 Task 2（docs/superpowers/specs/2026-10-25-c-design.md §2.2）：对话里说「接上 Google Ads / GA4 / Shopify」、回答下面的「连接 X」、
 * 上手里点平台方块，都走代码内置模板——不问模型写定义、不出确认卡；收尾那段话按平台写人要做的那一步（不再是 Meta 的「系统用户令牌」）。
 * Shopify：话里写了 xxx.myshopify.com 就直接用这家店。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { useFakeIntent } from "./helpers/fake-intent.ts";

await setupTestDb("c-connect-flow");
await import("../server/assets/hooks");
// 不连外网：平台地址一律解析成一个公网地址（只用于保存时的地址校验）
const { _setDnsLookupForTests } = await import("../server/network.ts");
_setDnsLookupForTests(async () => [{ address: "93.184.216.34", family: 4 }]);
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  _setDnsLookupForTests(undefined);
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});
const { standardIntegration, shopFromText, connectFinalText } = await import("../shared/connect-first.ts").then(async (m) => ({ ...m, ...(await import("../server/engine/connect-first.ts")) }));
const intent = await useFakeIntent();
const GOOGLE = "接上 Google Ads";
const GA4 = "帮我接上 GA4";
const SHOP = "接上 Shopify，店铺是 acme-store.myshopify.com";
intent.set(GOOGLE, { "connect_platform:google_ads": 0.97 });
intent.set(GA4, { "connect_platform:ga4": 0.97 });
intent.set(SHOP, { "connect_platform:shopify": 0.97 });
intent.set("上周 Shopify 卖了多少", { ask_data: 0.99 });

const pv = await app.request("/resources", "POST", { kind: "provider", name: "m", data: { protocol: "openai", baseUrl: model.base, model: "kumi-c", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(pv.status, 201, pv.text);
const kumiCalls: ScriptInput[] = [];
model.setScript("kumi-c", (i) => {
  if (!/你是 Kumi/.test(i.system)) return { text: "标题" };
  kumiCalls.push(i);
  return { text: "我来按参考文件写一个集成定义。" };
});

type Integ = { id: string; name: string; kind: string; data: { slug: string; baseUrl: string; status: string; actions: unknown[]; auth: { oauth?: { tokenUrl?: string } } } };
const integrations = async () => ((await app.request("/resources?kind=integration")).body as Integ[]).filter((x) => x.kind === "integration");
const clear = async () => {
  for (const x of await integrations()) await app.request(`/resources/${x.id}`, "DELETE");
  await app.request("/trash/purge", "POST", {}).catch(() => {});
};
const send = async (sid: string, input: string) => {
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  const run = await app.waitRun(r.body.runId, (x) => x.status !== "running");
  return { runId: r.body.runId as string, run };
};
const lastAssistant = async (sid: string) => {
  const d = (await app.request(`/sessions/${sid}`)).body;
  return [...d.messages].reverse().find((m: { role: string; content: string }) => m.role === "assistant" && m.content?.trim())?.content as string;
};

test("shopFromText：只认 myshopify.com 地址与后台网址里的店铺名", () => {
  assert.equal(shopFromText("店铺是 Acme-Store.myshopify.com 谢谢"), "acme-store");
  assert.equal(shopFromText("https://admin.shopify.com/store/acme2/orders"), "acme2");
  assert.equal(shopFromText("接上 Shopify"), null);
  assert.equal(shopFromText("我们的网站是 www.acme.com"), null);
});

test("收尾那段话按平台写：Google Ads 说 developer token 与授权，GA4 说授权，Shopify 说店铺地址与 Client ID；Meta 不变", () => {
  const base = { input: "接上 X", locale: "zh" as const, asked: "connect" as const };
  const g = connectFinalText({ ...base, label: "Google Ads", platform: "google_ads" }, true, "Google Ads");
  assert.match(g, /developer token/);
  assert.match(g, /授权/);
  assert.doesNotMatch(g, /系统用户令牌/);
  const ga = connectFinalText({ ...base, label: "GA4", platform: "ga4" }, true, "Google Analytics 4");
  assert.match(ga, /授权/);
  assert.doesNotMatch(ga, /developer token|系统用户令牌/);
  const s = connectFinalText({ ...base, label: "Shopify", platform: "shopify" }, true, "Shopify");
  assert.match(s, /店铺地址/);
  assert.match(s, /Client ID/);
  const m = connectFinalText({ ...base, label: "Meta", platform: "meta" }, true, "Meta 广告");
  assert.match(m, /系统用户令牌/);
});

for (const [say, platform, name, expect] of [
  [GOOGLE, "google_ads", "Google Ads", /developer token/],
  [GA4, "ga4", "Google Analytics 4", /授权/],
  [SHOP, "shopify", "Shopify", /店铺地址|Client ID/],
] as const)
  test(`说「${say}」：不问模型、不出确认卡，按内置模板建好，收尾话按平台写`, async () => {
    await clear();
    kumiCalls.length = 0;
    const sid = (await app.request("/sessions", "POST", {})).body.id as string;
    const { run } = await send(sid, say);
    assert.equal(run.status, "completed", JSON.stringify(run).slice(0, 500));
    assert.equal((run.actions ?? []).length, 0, "没有确认卡");
    assert.equal(kumiCalls.length, 0, "没有问模型");
    const list = await integrations();
    assert.equal(list.length, 1);
    const full = (await app.request(`/resources/${list[0].id}`)).body as Integ;
    assert.equal(full.name, name);
    const shop = platform === "shopify" ? { shop: "acme-store" } : {};
    assert.deepEqual(full.data.actions, standardIntegration(platform, shop)!.actions);
    assert.equal(full.data.baseUrl, standardIntegration(platform, shop)!.baseUrl);
    if (platform === "shopify") assert.equal(full.data.auth.oauth?.tokenUrl, "https://acme-store.myshopify.com/admin/oauth/access_token");
    const text = await lastAssistant(sid);
    assert.match(text, /建好了/);
    assert.match(text, expect);
    assert.doesNotMatch(text, /系统用户令牌/);
    // 话里给了店铺：不再叫人先填店铺地址（代码复核 Minor）
    if (platform === "shopify") assert.doesNotMatch(text, /先填店铺地址/);
  });

test("回答下面的「连接 Shopify」：服务端直接按内置模板建（占位店铺），不再退回替用户说话", async () => {
  await clear();
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  // 意图判断拿不准（这句没设）：交给模型回答，回答下面给「连接 Shopify」
  const { runId } = await send(sid, "Shopify 上周订单怎么样了");
  const offer = (await app.request(`/sessions/${sid}`)).body.runs.find((x: { id: string }) => x.id === runId)?.connectOffer;
  assert.ok(offer?.offers?.some((o: { key: string }) => o.key === "shopify"), JSON.stringify(offer));
  const r = await app.request(`/sessions/${sid}/connect`, "POST", { platform: "shopify" });
  assert.equal(r.status, 200, r.text);
  assert.ok(r.body.integration?.id, JSON.stringify(r.body));
  assert.equal(r.body.fallback, undefined, "不再退回替用户说话");
  const list = await integrations();
  assert.equal(list.length, 1, JSON.stringify(list.map((x) => x.name)));
  assert.equal(list[0].data.baseUrl, standardIntegration("shopify")!.baseUrl, "没写店铺时用占位店铺，人在「去连接」里填");
});

test("上手里接平台（startStandardConnect）：Google Ads、GA4 都直接建，不退回模型", async () => {
  await clear();
  const { startStandardConnect } = await import("../server/engine/connect-first.ts");
  const { repo } = await import("../server/db/data-source.ts");
  const { Memberships } = await import("../server/db/entities.ts");
  const me = (await repo(Memberships).findOneBy({ workspaceId: app.workspace, role: "owner" }))!.userId;
  const ctx = { workspaceId: app.workspace, userId: me, role: "owner" } as never;
  for (const p of ["google_ads", "ga4"] as const) {
    const sid = (await app.request("/sessions", "POST", {})).body.id as string;
    const started = await startStandardConnect(ctx, sid, p);
    assert.ok(started, p);
    assert.equal(started!.integration.status, "draft");
  }
  assert.equal((await integrations()).length, 2);
});

test("回答下面点「连接 X」：会话名留着用户的问题，不改成平台名（设计复核 C1）", async () => {
  await clear();
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  await send(sid, "上周 TikTok 和 Shopify 各卖了多少");
  const { repo } = await import("../server/db/data-source.ts");
  const { Sessions, Memberships } = await import("../server/db/entities.ts");
  await repo(Sessions).update({ id: sid }, { name: "上周卖了多少" } as never);
  const me = (await repo(Memberships).findOneBy({ workspaceId: app.workspace, role: "owner" }))!.userId;
  const { startStandardConnect } = await import("../server/engine/connect-first.ts");
  const started = await startStandardConnect({ workspaceId: app.workspace, userId: me, role: "owner" } as never, sid, "shopify");
  assert.ok(started);
  const row = await repo(Sessions).findOneBy({ id: sid });
  assert.equal(row?.name, "上周卖了多少");
});
