/**
 * 合并 H 流后对齐（C 成熟连接）：一句话孵化声明的数据来源——有代码内置模板的核心平台（Meta、Shopify、Google Ads、GA4）一律「就用这个，接上 X」，
 * 当场按模板建好、打开填凭据的抽屉；没有内置模板的（小红书、TikTok 这类长尾，以及走 MCP 授权的 Ptengine 方块之外的）才「在对话里接上 X」。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test from "node:test";
import assert from "node:assert/strict";
import { planSource } from "../shared/hatch.ts";

test("Google Ads、GA4 有内置模板：接上 X（一键），不走「在对话里接上」", () => {
  for (const p of ["google_ads", "ga4"] as const) {
    const s = planSource({ platform: p });
    assert.equal(s.oneClick, p, p);
    assert.equal(s.chat, false, p);
  }
  assert.equal(planSource({ platform: "meta" }).oneClick, "meta");
  assert.equal(planSource({ platform: "shopify" }).oneClick, "shopify");
  assert.equal(planSource({ platform: "ptengine" }).oneClick, "ptengine", "Ptengine 仍是上手的方块（走 MCP 授权）");
});

test("长尾平台（没有内置模板）：在对话里接上 X", () => {
  const s = planSource({ platform: null, source: "小红书" });
  assert.equal(s.chat, true);
  assert.equal(s.oneClick, null);
  assert.equal(s.label, "小红书");
});

// ---------------------------------------------------------------- 端到端：一句话里说了 Google Ads → 确认卡主按钮「就用这个，接上 Google Ads」→ 按内置模板建好、打开填凭据的抽屉（不替用户发话）
import { after } from "node:test";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel } from "./helpers/scripted-model.ts";

await setupTestDb("c-hatch-source");
await import("../server/assets/hooks");
const { _setDnsLookupForTests } = await import("../server/network.ts");
// 不连外网：平台地址解析成一个公网地址（只用于保存时的地址校验）；本机照旧
_setDnsLookupForTests(async (h: string) => (h === "localhost" ? [{ address: "127.0.0.1", family: 4 }] : [{ address: "93.184.216.34", family: 4 }]));
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  _setDnsLookupForTests(undefined);
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});
const GADS = { describes_work: true, role: "ads", summary: "跑鞋品牌的 Google 搜索广告", sidebar: ["automations"], today: ["anomaly", "pending", "rule", "connection"], source: "google_ads", source_name: "" };
model.setScript("kumi-hs", (i) => (/describes_work/.test(i.system) ? { text: JSON.stringify(GADS) } : /你是 Kumi/.test(i.system) ? { text: "这是回答。" } : { text: "标题" }));
const pv = await app.request("/resources", "POST", { kind: "provider", name: "m", data: { protocol: "openai", baseUrl: model.base, model: "kumi-hs", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(pv.status, 201, pv.text);

test("一句话里说了 Google Ads：主按钮「就用这个，接上 Google Ads」，当场按内置模板建好，不替用户说「帮我接入」", async () => {
  const w = await app.request("/workspaces", "POST", { name: "跑鞋" });
  const as = { headers: { "x-workspace-id": (w.body.id ?? w.body.workspace?.id) as string } };
  const st = await app.request("/onboarding/start", "POST", {}, as);
  assert.equal(st.body.created, true, st.text);
  const r = await app.request("/onboarding/act", "POST", { step: "role", choice: "describe", text: "我负责跑鞋品牌的 Google 搜索广告" }, as);
  assert.equal(r.status, 200, r.text);
  const ok = await app.request("/onboarding/act", "POST", { step: "hatch", choice: "accept", name: "跑鞋", then: "platform" }, as);
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.body.send, undefined, "不替用户发话");
  assert.ok(ok.body.connect?.integrationId, JSON.stringify(ok.body).slice(0, 300));
  const integ = (await app.request(`/resources/${ok.body.connect.integrationId}`, "GET", undefined, as)).body;
  assert.equal(integ.name, "Google Ads");
});
