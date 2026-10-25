/**
 * C 成熟连接 Task 5（设计 §2.4、§3 第 3–5 步）：接好就发布、能填编号、第一个数按刚接的平台。
 *   - GA4 这类没有「不带参数就能试调」的读动作的内置模板：授权连上就自动发布（以前要人再找「发布」）；
 *   - 填额外请求头（Google Ads 的 developer-token）、登记客户端凭据（Shopify）之后也会自动发布（以前只有填令牌、OAuth 回调会）；
 *   - GA4 媒体资源编号可以在卡片上直接填（格式 + 只读试调用验证）；Google Ads 客户编号带「-」也认；
 *   - 第一个数按刚接的平台挑指标（GA4 → 访问次数），只在本体里真有这个平台的来源时给。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "0";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";
import { startFakePlatforms, FAKE_IDS } from "./helpers/fake-ad-platforms.ts";
import { standardIntegration } from "../shared/connect-first.ts";

await setupTestDb("c-first-number");
await import("../server/assets/hooks");
const app = await startApp();
const fake = await startFakePlatforms();
after(async () => {
  await app.close();
  await fake.close();
  await teardownTestDb();
});
await app.request("/settings/timezone", "PUT", { timezone: "Asia/Shanghai" });
const { repo } = await import("../server/db/data-source.ts");
const { Memberships } = await import("../server/db/entities.ts");
const me = (await repo(Memberships).findOneBy({ workspaceId: app.workspace, role: "owner" }))!.userId;
const ctx = { workspaceId: app.workspace, userId: me, role: "owner" } as never;
const ymd = (offset: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + offset * 86_400_000)).replace(/-/g, "");
fake.ga4.rows.push(
  { dimensionValues: [{ value: ymd(-1) }, { value: "google / cpc" }, { value: "autumn" }], metricValues: [{ value: "120" }, { value: "80" }, { value: "5" }] },
  { dimensionValues: [{ value: ymd(-1) }, { value: "facebook / paid_social" }, { value: "autumn" }], metricValues: [{ value: "30" }, { value: "10" }, { value: "1" }] },
  { dimensionValues: [{ value: ymd(-2) }, { value: "google / cpc" }, { value: "autumn" }], metricValues: [{ value: "100" }, { value: "70" }, { value: "4" }] },
);

test("normalizeManual：Google Ads 客户编号去掉「-」和空格", async () => {
  const { normalizeManual } = await import("../server/ontology/default-core.ts");
  assert.equal(normalizeManual("123-456-7890", "digits"), "1234567890");
  assert.equal(normalizeManual(" 1234567890 ", "digits"), "1234567890");
  assert.equal(normalizeManual("act_1", "digits"), "act_1", "不是数字和 - 的不动");
});

let ga4Id = "";
test("GA4 内置模板：授权连上就自动发布（没有不带参数的读动作也发）", async () => {
  const t = standardIntegration("ga4")!;
  // 所有者已经登记了 Client ID（授权前的一步）
  const def = { ...t, auth: { ...t.auth, oauth: { ...t.auth.oauth, clientId: "cid.apps.googleusercontent.com" } }, status: "draft" };
  const r = await app.request("/resources", "POST", { kind: "integration", name: def.name, data: def });
  assert.equal(r.status, 201, r.text);
  ga4Id = r.body.id;
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  const { startBuild } = await import("../server/engine/build-modes.ts");
  await startBuild(ctx, sid, "integration", { id: ga4Id, name: def.name });
  const { autoPublishConnected } = await import("../server/integrations/auto-publish.ts");
  const { resource } = await import("../server/store.ts");
  assert.equal(await autoPublishConnected(ctx, ga4Id, "zh"), null, "还没连上：不发布");
  const { saveOAuthTokens } = await import("../server/integrations/credentials.ts");
  await saveOAuthTokens(ctx, (await resource(ctx, ga4Id, "integration")) as never, "workspace", { accessToken: "ga4-token-x1", refreshToken: "r1", expiresAt: Date.now() + 3600_000 } as never);
  assert.deepEqual(await autoPublishConnected(ctx, ga4Id, "zh"), { published: true });
  assert.equal(((await app.request(`/resources/${ga4Id}`)).body as { data: { status: string } }).data.status, "ready");
  // 之后的取数打到假 GA4（换地址会清掉凭据，再存一次令牌）
  const { updateResource } = await import("../server/store.ts");
  const cur = (await resource(ctx, ga4Id, "integration")) as { name: string; data: Record<string, unknown> };
  await updateResource(ctx, ga4Id, cur.name, { ...cur.data, baseUrl: fake.url + "/ga4/v1beta" });
  await saveOAuthTokens(ctx, (await resource(ctx, ga4Id, "integration")) as never, "workspace", { accessToken: "ga4-token-x1", refreshToken: "r1", expiresAt: Date.now() + 3600_000 } as never);
});

test("没有可试调的读动作时，换过地址的不自动发布（代码复核 Minor：没试调用，至少不发布换过地址的）", async () => {
  const t = standardIntegration("ga4")!;
  const def = { ...t, slug: "ga4-moved", baseUrl: fake.url + "/ga4/v1beta", auth: { ...t.auth, oauth: { ...t.auth.oauth, clientId: "cid" } }, status: "draft" };
  const r = await app.request("/resources", "POST", { kind: "integration", name: "GA4 换了地址", data: def });
  assert.equal(r.status, 201, r.text);
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  const { startBuild } = await import("../server/engine/build-modes.ts");
  await startBuild(ctx, sid, "integration", { id: r.body.id, name: def.slug });
  const { saveOAuthTokens } = await import("../server/integrations/credentials.ts");
  const { resource } = await import("../server/store.ts");
  await saveOAuthTokens(ctx, (await resource(ctx, r.body.id, "integration")) as never, "workspace", { accessToken: "x", refreshToken: "r", expiresAt: Date.now() + 3600_000 } as never);
  const { autoPublishConnected } = await import("../server/integrations/auto-publish.ts");
  assert.equal(await autoPublishConnected(ctx, r.body.id, "zh"), null);
  await app.request(`/resources/${r.body.id}`, "DELETE");
  await app.request("/trash/purge", "POST", {}).catch(() => {});
});

test("只接了 GA4：卡片上直接填媒体资源编号——填错的试调用不通过、写原因；填对了生成本体，第一个数是昨天的访问次数", async () => {
  const s0 = (await app.request("/ontology/answer-first", "POST", { integrationId: ga4Id })).body;
  assert.equal(s0.state, "choose", JSON.stringify(s0).slice(0, 500));
  const c = s0.choices[0];
  assert.equal(c.key, "ga4_property_id");
  assert.ok(c.manual, "能直接填");
  assert.equal(c.manual.pattern, "^[0-9]{4,15}$");
  assert.equal(c.manual.reason, "enter", "本来就只能填：不说「列表是空的」");
  const bad = (await app.request("/ontology/answer-first", "POST", { integrationId: ga4Id, picks: { ga4_property_id: "999999" } })).body;
  assert.equal(bad.state, "choose");
  assert.ok(bad.choices[0].manual.error, JSON.stringify(bad.choices[0]));
  const fmt = (await app.request("/ontology/answer-first", "POST", { integrationId: ga4Id, picks: { ga4_property_id: "G-ABC123" } })).body;
  assert.match(fmt.choices[0].manual.error, /格式不对/);
  const ok = (await app.request("/ontology/answer-first", "POST", { integrationId: ga4Id, picks: { ga4_property_id: FAKE_IDS.ga4Property } })).body;
  assert.equal(ok.state, "default", JSON.stringify(ok).slice(0, 600));
  assert.equal(ok.answer?.metric, "sessions", JSON.stringify(ok.answer));
  assert.equal(ok.answer?.value, 150);
  assert.equal(ok.answer?.previous, 100);
});

test("卡片上的第一个数：给了就显示（指标 · 昨天 · 平台，数值，和前一天比）", async () => {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { createElement: h } = await import("react");
  const { FirstNumber } = await import("../src/features/conversation/IntegrationCard.tsx");
  const html = renderToStaticMarkup(
    h(FirstNumber, {
      answer: { metric: "sessions", title: "访问次数", format: "number", value: 150, previous: 100, change: 0.5, period: { from: "2026-10-24", to: "2026-10-24" }, periodLabel: "昨天", provenance: { platforms: ["GA4"] } as never, ontologyId: "o" },
    }),
  );
  assert.match(html, /data-integration-first-answer/);
  assert.match(html, /访问次数/);
  assert.match(html, /150/);
  assert.match(html, /GA4/);
});

test("Google Ads 内置模板：授权之后最后填 developer-token——填齐、试调用通过就自动发布", async () => {
  const t = standardIntegration("google_ads")!;
  const def = { ...t, baseUrl: fake.url + "/google/v25", auth: { ...t.auth, oauth: { ...t.auth.oauth, clientId: "cid.apps.googleusercontent.com" } }, status: "draft" };
  const r = await app.request("/resources", "POST", { kind: "integration", name: def.name, data: def });
  assert.equal(r.status, 201, r.text);
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  const { startBuild } = await import("../server/engine/build-modes.ts");
  await startBuild(ctx, sid, "integration", { id: r.body.id, name: def.name });
  const { saveOAuthTokens } = await import("../server/integrations/credentials.ts");
  const { resource } = await import("../server/store.ts");
  await saveOAuthTokens(ctx, (await resource(ctx, r.body.id, "integration")) as never, "workspace", { accessToken: "google-token-x1", refreshToken: "r1", expiresAt: Date.now() + 3600_000 } as never);
  const h = await app.request(`/integrations/${r.body.id}/credentials/headers`, "PUT", { scope: "workspace", headers: { "developer-token": "dev-x" } });
  assert.equal(h.status, 200, h.text);
  assert.equal(h.body.autoPublished, true, JSON.stringify(h.body));
  assert.equal(h.body.connected, true);
  // 接好就退出接入模式，而且在接口返回之前做完：界面接着刷新侧栏时，这条会话不再写「搭建中」（已知小问题 1）
  const { readSessionBuild } = await import("../server/engine/build-modes.ts");
  assert.equal((await readSessionBuild(app.workspace, sid))?.active, false, "接口返回时接入模式已经退出");
});

test("Shopify 内置模板：登记 Client ID 与 Client Secret、换到令牌就自动发布（以前要再点发布）", async () => {
  const t = standardIntegration("shopify")!;
  const def = { ...t, baseUrl: fake.url + "/shopify/admin/api/2026-10", auth: { ...t.auth, oauth: { ...t.auth.oauth, tokenUrl: fake.url + "/shopify/admin/oauth/access_token" } }, status: "draft" };
  const r = await app.request("/resources", "POST", { kind: "integration", name: def.name, data: def });
  assert.equal(r.status, 201, r.text);
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  const { startBuild } = await import("../server/engine/build-modes.ts");
  await startBuild(ctx, sid, "integration", { id: r.body.id, name: def.name });
  const o = await app.request(`/integrations/${r.body.id}/oauth-app`, "PUT", { clientId: "shop-client-id", clientSecret: "shpss_fake-secret-1" });
  assert.equal(o.status, 200, o.text);
  assert.equal(o.body.connected, true);
  assert.equal(o.body.autoPublished, true, JSON.stringify(o.body));
});

test("卡片上填编号：GA4 只能填时标题写「接好了，再填一下」、不解释列表为什么空；Google Ads 编号带「-」界面先认（与服务端同一套规范）", async () => {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { createElement: h } = await import("react");
  const { ChoicePicker } = await import("../src/features/home/AnswerFirst.tsx");
  const { manualValueOk } = await import("../src/features/home/answerFirstModel.ts");
  const ga4 = { key: "ga4_property_id", platform: "ga4", label: "GA4", title: "GA4 媒体资源编号", options: [], manual: { reason: "enter", example: "123456789", pattern: "^[0-9]{4,15}$", help: "在 GA4「管理 → 媒体资源设置」里" } } as never;
  const html = renderToStaticMarkup(h(ChoicePicker, { choices: [ga4], busy: null, onPick: () => {} }));
  assert.match(html, /接好了，再填一下 GA4 媒体资源编号/);
  assert.doesNotMatch(html, /列表是空的|系统用户令牌/);
  const g = { key: "google_customer_id", platform: "google_ads", label: "Google Ads", title: "Google Ads 客户账号", options: [], manual: { reason: "empty", example: "1234567890", pattern: "^[0-9]{10}$", help: "", normalize: "digits" } } as never;
  assert.equal(manualValueOk(g, "123-456-7890"), true);
  assert.equal(manualValueOk(g, "123-456-789"), false);
  const gh = renderToStaticMarkup(h(ChoicePicker, { choices: [g], busy: null, onPick: () => {} }));
  assert.doesNotMatch(gh, /令牌/, "Google Ads 用的是授权，不说「令牌」");
});

test("填编号没通过、但问题在平台那边（developer token、权限）：不标红输入框、不说「编号没通过」，卡片上写修法并给「打开集成」（设计复核 C4）", async () => {
  const { accountCheckError } = await import("../shared/ontology/platform-errors.ts");
  const notApproved = { error: { code: 403, status: "PERMISSION_DENIED", details: [{ errors: [{ errorCode: { authorizationError: "DEVELOPER_TOKEN_NOT_APPROVED" } }] }] } };
  assert.equal(accountCheckError("google_ads", 403, notApproved).kind, "setup");
  assert.equal(accountCheckError("google_ads", 400, { error: { code: 400, details: [{ errors: [{ errorCode: { queryError: "REQUESTED_METRICS_FOR_MANAGER" } }] }] } }).kind, "value");
  assert.equal(accountCheckError("meta", 400, { error: { code: 100 } }).kind, "value");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { createElement: h } = await import("react");
  const { ChoicePicker } = await import("../src/features/home/AnswerFirst.tsx");
  const c = { key: "google_customer_id", platform: "google_ads", label: "Google Ads", title: "Google Ads 客户账号", options: [], manual: { reason: "empty", example: "1234567890", pattern: "^[0-9]{10}$", help: "", normalize: "digits", value: "1234567890", error: "Google Ads 的 developer token 只有测试权限", errorKind: "setup", integrationId: "integration_g" } } as never;
  const html = renderToStaticMarkup(h(ChoicePicker, { choices: [c], busy: null, onPick: () => {} }));
  assert.match(html, /data-answer-first-setup-error/);
  assert.match(html, /编号先不用改/);
  assert.match(html, /打开集成/);
  assert.doesNotMatch(html, /aria-invalid="true"/);
});

test("不自动发布（代码复核 Minor）：没有在对话里接它的会话（人在集成页自己建的）、或者带写动作的", async () => {
  const t = standardIntegration("google_ads")!;
  const mk = async (slug: string, extra: Record<string, unknown> = {}) => {
    const def = { ...t, slug, baseUrl: fake.url + "/google/v25", auth: { type: "bearer" }, secretHeaders: [], status: "draft", ...extra };
    const r = await app.request("/resources", "POST", { kind: "integration", name: slug, data: def, secret: JSON.stringify({ token: "google-token-x1" }) });
    assert.equal(r.status, 201, r.text);
    return r.body.id as string;
  };
  const { autoPublishConnected } = await import("../server/integrations/auto-publish.ts");
  const noSession = await mk("gads-manual");
  assert.equal(await autoPublishConnected(ctx, noSession, "zh"), null, "没有在对话里接它的会话");
  const withWrite = await mk("gads-write", { actions: [...t.actions, { name: "mutate_campaign_status", title: "改状态", description: "", method: "POST", path: "/customers/{customer_id}/campaigns:mutate", input: { type: "object", properties: { customer_id: { type: "string" }, operations: { type: "array" } } }, effect: "write" }] });
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  const { startBuild } = await import("../server/engine/build-modes.ts");
  await startBuild(ctx, sid, "integration", { id: withWrite, name: "gads-write" });
  assert.equal(await autoPublishConnected(ctx, withWrite, "zh"), null, "带写动作的不自动发布");
});
