/**
 * C 成熟连接 Task 6（设计 §2.3、§4「抽屉 · 平台步骤 / 店铺地址」）：按内置模板建的集成，「认证与连接」里有「在 X 上要做的事」——
 * 没连上时展开、连上后收起；长尾集成不显示。Shopify 占位店铺时第 1 步是店铺地址，后面的表单先不出现。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { standardIntegration } from "../shared/connect-first.ts";
import { platformGuide, templatePlatformOf } from "../shared/platform-guides.ts";
import { PlatformGuidePanel } from "../src/features/connections/integrations/PlatformGuide.tsx";
import { OAuthSetupSteps } from "../src/features/connections/integrations/IntegrationOAuthSetup.tsx";

const res = (data: unknown) => ({ id: "integration_1", kind: "integration", name: "X", hasSecret: false, permission: "manage", data }) as never;

test("templatePlatformOf：四个内置模板认得出；补了写动作的也认；长尾不认", () => {
  for (const p of ["meta", "google_ads", "ga4", "shopify"] as const) assert.equal(templatePlatformOf(standardIntegration(p)!), p);
  const g = standardIntegration("google_ads")!;
  assert.equal(templatePlatformOf({ actions: [...g.actions, { name: "mutate_campaign_status", method: "POST", path: "/customers/{customer_id}/campaigns:mutate", effect: "write" }] }), "google_ads");
  assert.equal(templatePlatformOf({ actions: [{ name: "send", method: "POST", path: "/send", effect: "write" }] }), null);
  assert.equal(platformGuide("ptengine"), null);
});

test("平台步骤：没连上时展开（Google Ads 写到 developer token 与回调地址），连上后收起；键盘可以展开收起（details / summary）", () => {
  const open = renderToStaticMarkup(h(PlatformGuidePanel, { resource: res(standardIntegration("google_ads")), connected: false }));
  assert.match(open, /data-platform-guide="google_ads"/);
  assert.match(open, /<details[^>]*open/);
  assert.match(open, /<summary/);
  assert.match(open, /在 Google 上要做的事/);
  assert.match(open, /developer token/);
  assert.match(open, /回调地址/);
  assert.match(open, /console\.cloud\.google\.com/);
  const done = renderToStaticMarkup(h(PlatformGuidePanel, { resource: res(standardIntegration("google_ads")), connected: true }));
  assert.doesNotMatch(done, /<details[^>]*open/);
  assert.equal(renderToStaticMarkup(h(PlatformGuidePanel, { resource: res({ actions: [{ name: "send", method: "POST", path: "/send", effect: "write" }] }), connected: false })), "");
});

test("Shopify 占位店铺：第 1 步店铺地址（当前步骤、有输入框），客户端凭据表单先不出现；填过店铺的显示 xxx.myshopify.com", () => {
  const props = (data: unknown) => ({ resource: res(data), connection: { connected: false, scope: "workspace", setupRequired: true }, redirectUri: undefined, owner: true, busy: null, onSaveApp: async () => true, onAuthorize() {}, onDisconnect() {}, onRequestSetup() {}, canEdit: true });
  const empty = renderToStaticMarkup(h(OAuthSetupSteps, props(standardIntegration("shopify")) as never));
  assert.match(empty, /店铺地址/);
  assert.match(empty, /your-store\.myshopify\.com/, "占位提示");
  assert.match(empty, /先在第 1 步填店铺地址/);
  assert.doesNotMatch(empty, /int-oauth-cid/, "Client ID 表单先不出现");
  const filled = renderToStaticMarkup(h(OAuthSetupSteps, props(standardIntegration("shopify", { shop: "acme" })) as never));
  assert.match(filled, /data-shopify-shop/);
  assert.match(filled, /acme\.myshopify\.com/);
  assert.match(filled, /int-oauth-cid/);
  // 平台那边的步骤写在「在 Shopify 上要做的事」里，通用说明不再重复；编号跟着店铺地址往后挪
  assert.match(filled, /填到第 3 步/);
  assert.doesNotMatch(filled, /开发者后台完成（通常要平台管理员）/);
});

test("回答下面：点过「连接 X」、已经有集成的平台不再写「X 的数据还没接入」（下面的集成卡片会写已连接）", async () => {
  const { ConnectOfferBar } = await import("../src/features/conversation/ConnectOfferBar.tsx");
  const html = renderToStaticMarkup(h(ConnectOfferBar, { offers: [{ key: "google_ads", label: "Google Ads", prompt: "帮我接入 Google Ads 的数据", canConnect: true, integration: { id: "integration_g", name: "Google Ads" } }], onAsk: () => {} }));
  assert.doesNotMatch(html, /还没接入/);
  const two = renderToStaticMarkup(h(ConnectOfferBar, { offers: [{ key: "google_ads", label: "Google Ads", prompt: "x", canConnect: true, integration: { id: "integration_g", name: "Google Ads" } }, { key: "meta", label: "Meta", prompt: "y", canConnect: true }], onAsk: () => {} }));
  assert.match(two, /Meta 的数据还没接入/);
  assert.doesNotMatch(two, /Google Ads.{0,3}的数据还没接入|Google Ads、Meta/);
});

test("对话里点「连接 X / 去连接 / 打开集成」：集成详情就地盖在对话上打开，不切到集成页（设计复核 C1）", async () => {
  const g = globalThis as { location?: { hash: string } };
  const prev = g.location;
  g.location = { hash: "#/c/session_1" };
  try {
    const m = await import("../src/features/conversation/inlineIntegration.ts");
    const opened: string[] = [];
    m.registerIntegrationHost((id) => opened.push(id));
    m.openIntegration("integration_x");
    assert.deepEqual(opened, ["integration_x"]);
    const seen: string[] = [];
    const off = m.onIntegrationChanged((id) => seen.push(id));
    m.integrationChanged("integration_x");
    off();
    m.integrationChanged("integration_y");
    assert.deepEqual(seen, ["integration_x"]);
    m.registerIntegrationHost(null);
  } finally {
    g.location = prev;
  }
});

test("Google 的步骤写明发布状态要改成「正式版」（还在「测试」时授权 7 天后失效），不让人照着做完一周后断掉（代码复核 Important 4）", () => {
  for (const p of ["google_ads", "ga4"] as const) {
    const text = platformGuide(p)!.steps.join("\n");
    assert.match(text, /正式版/, p);
    assert.match(text, /7 天/, p);
    assert.doesNotMatch(text, /把要授权的 Google 账号加进测试用户/, p);
  }
});

test("平台步骤：开头写需要什么、大约多久（设计复核 I5）；Google 两个平台标题写「在 Google 上要做的事」（I4）；developer token 排在授权之后，和下面表单顺序一致（C5）", () => {
  for (const p of ["meta", "google_ads", "ga4", "shopify"] as const) assert.ok(platformGuide(p)!.needs, p);
  assert.equal(platformGuide("google_ads")!.label, "Google");
  assert.equal(platformGuide("ga4")!.label, "Google");
  const g = platformGuide("google_ads")!.steps;
  assert.ok(g.findIndex((s) => /「授权」/.test(s)) < g.findIndex((s) => /developer token/.test(s)));
  assert.match(platformGuide("google_ads")!.needs!, /经理账号/);
});

test("Google 内置模板的 OAuth 步骤：同一时间只高亮一个当前步骤（设计复核 I2）；Client Secret 必填，不说「可以留空」（I6）", () => {
  const props = { resource: res(standardIntegration("google_ads")), connection: { connected: false, scope: "workspace", setupRequired: true }, redirectUri: "https://k/cb", owner: true, busy: null, onSaveApp: async () => true, onAuthorize() {}, onDisconnect() {}, onRequestSetup() {}, canEdit: true };
  const html = renderToStaticMarkup(h(OAuthSetupSteps, props as never));
  assert.equal((html.match(/border-accent-ink bg-surface/g) ?? []).length, 1, "只有一个当前步骤");
  assert.doesNotMatch(html, /可以留空/);
  assert.match(html, /与 Client ID 在同一个页面/);
});

test("就地抽屉接好后：通知卡片、重读会话、刷新侧栏（会话不再写「搭建中」，已知小问题 1），提示收拢成一条", async () => {
  const m = await import("../src/features/conversation/inlineIntegration.ts");
  const calls: string[] = [];
  const offA = m.onIntegrationChanged((id) => calls.push(`changed:${id}`));
  const offB = m.onConversationReload(() => calls.push("reload"));
  m.afterConnected("integration_g", { dismiss: () => calls.push("dismiss"), toast: () => calls.push("toast"), refreshApp: () => calls.push("refreshApp"), schedule: (fn) => fn() });
  offA();
  offB();
  assert.deepEqual(calls, ["changed:integration_g", "dismiss", "toast", "reload", "refreshApp"]);
});

test("「今天」没取到的原因：setup_required（连接是好的，缺权限或没开通）单独一类，不归到「出错」，也不说「授权过期」（已知小问题 2）", async () => {
  const { todayGapOf, todayGapsView } = await import("../shared/today.ts");
  const g = todayGapOf("anomaly", { source: "Shopify", code: "setup_required", status: 403 });
  assert.equal(g.reason, "setup");
  assert.equal(todayGapOf("anomaly", { source: "Meta", code: "setup_required", status: 400 }).reason, "setup");
  assert.equal(todayGapOf("anomaly", { source: "Meta", code: "auth_failed", status: 401 }).reason, "auth", "真的授权失效照旧");
  const view = todayGapsView([g], (s: string, p?: Record<string, unknown>) => s.replace(/^today::/, "").replace(/\{(\w+)\}/g, (_, k) => String(p?.[k] ?? "")));
  assert.match(view.full[0], /缺权限或没开通/);
  assert.doesNotMatch(view.full[0], /授权过期/);
});
