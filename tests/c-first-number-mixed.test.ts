/**
 * 代码复核 Important 2：Meta 已经接好、默认本体已生效，再接 GA4（或多个客户账号的 Google Ads）——answer-first 返回 state = default 带 choices，
 * 以前卡片只认 state = choose，选择不出现、第一个数也没有；填的编号没通过时也当成功。现在不论 state，卡片都显示这个集成平台的选择。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "0";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";
import { startFakePlatforms, FAKE_IDS } from "./helpers/fake-ad-platforms.ts";
import { continueStep } from "../src/features/conversation/answerFirstContinue.ts";

await setupTestDb("c-first-number-mixed");
await import("../server/assets/hooks");
const app = await startApp();
const fake = await startFakePlatforms();
after(async () => {
  await app.close();
  await fake.close();
  await teardownTestDb();
});
await app.request("/settings/timezone", "PUT", { timezone: "Asia/Shanghai" });
const ymd = (offset: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + offset * 86_400_000));
fake.meta.campaigns.splice(0, Infinity, { id: "238500000901", name: "秋季拉新", status: "ACTIVE" });
fake.meta.insights.push({ campaign_id: "238500000901", campaign_name: "秋季拉新", date_start: ymd(-1), date_stop: ymd(-1), spend: "100.00", account_currency: "CNY" });
fake.ga4.rows.push({ dimensionValues: [{ value: ymd(-1).replace(/-/g, "") }, { value: "google / cpc" }, { value: "autumn" }], metricValues: [{ value: "42" }, { value: "20" }, { value: "1" }] });

test("continueStep：不论 state，只要有这个平台的选择就先选；没有就给数并接着答", () => {
  const ch = { key: "ga4_property_id", platform: "ga4", label: "GA4", title: "GA4 媒体资源编号", options: [] } as never;
  assert.equal(continueStep({ state: "default", choices: [ch], canConfirm: true, platforms: [], forPlatform: "ga4" } as never).kind, "choose");
  assert.equal(continueStep({ state: "choose", choices: [ch], canConfirm: true, platforms: [], forPlatform: "meta" } as never).kind, "say", "别的平台的选择不挡这张卡");
  assert.equal(continueStep({ state: "default", canConfirm: true, platforms: [] } as never).kind, "say");
  assert.equal(continueStep({ state: "blocked", blocked: [{ platform: "ga4", label: "GA4", message: "x" }], canConfirm: true, platforms: [] } as never).kind, "blocked");
});

test("Meta 默认本体已生效，再接 GA4：answer-first 给出 GA4 的选择；填对了生成进本体、第一个数是 GA4 的访问次数", async () => {
  const d = fake.integrations();
  const m = await app.request("/resources", "POST", { kind: "integration", name: d.meta.name, data: d.meta.data, secret: d.meta.secret });
  assert.equal(m.status, 201, m.text);
  const s0 = (await app.request("/ontology/answer-first", "POST", { integrationId: m.body.id })).body;
  assert.equal(s0.state, "default", JSON.stringify(s0).slice(0, 300));
  const g = await app.request("/resources", "POST", { kind: "integration", name: d.ga4.name, data: d.ga4.data, secret: d.ga4.secret });
  assert.equal(g.status, 201, g.text);
  const s1 = (await app.request("/ontology/answer-first", "POST", { integrationId: g.body.id })).body;
  assert.equal(s1.forPlatform, "ga4");
  assert.equal(continueStep(s1).kind, "choose", JSON.stringify(s1).slice(0, 500));
  const bad = (await app.request("/ontology/answer-first", "POST", { integrationId: g.body.id, picks: { ga4_property_id: "999999" } })).body;
  assert.equal(continueStep(bad).kind, "choose", "填的编号没通过：卡片留着写原因，不当成功");
  const ok = (await app.request("/ontology/answer-first", "POST", { integrationId: g.body.id, picks: { ga4_property_id: FAKE_IDS.ga4Property } })).body;
  const step = continueStep(ok);
  assert.equal(step.kind, "say", JSON.stringify(ok).slice(0, 500));
  assert.equal(ok.answer?.metric, "sessions", JSON.stringify(ok.answer));
  assert.equal(ok.answer?.value, 42);
});
