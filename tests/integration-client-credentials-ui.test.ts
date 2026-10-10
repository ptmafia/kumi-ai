/**
 * OAuth2 客户端凭据（client_credentials，M2-1b）的界面：认证方式标签、设置步骤（① 在平台创建应用 ② 填 Client ID 与 Client Secret，
 * 没有回调地址和「授权」按钮）、令牌地址拒绝时的提示、成员看到「通知所有者」，以及保存集成确认卡上的认证说明。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { clientCredentialsSteps, connectionPill, isClientCredentials } from "../src/features/connections/integrations/model.ts";
import { OAuthSetupSteps } from "../src/features/connections/integrations/IntegrationOAuthSetup.tsx";
import { integrationTags } from "../src/features/agents/capabilities.ts";
import { summarizeApproval } from "../src/features/conversation/approvalSummary.ts";

const integ = (clientId: string, extra: any = {}) =>
  ({
    id: "integration_1",
    kind: "integration",
    name: "Shopify",
    hasSecret: false,
    data: {
      slug: "shopify",
      docsUrl: "https://shopify.dev/docs/apps/build/authentication-authorization/access-tokens/client-credentials-grant",
      auth: {
        type: "oauth2",
        oauth: { grantType: "client_credentials", authorizeUrl: "", tokenUrl: "https://example-store.myshopify.com/admin/oauth/access_token", scopes: [], clientId, tokenHeader: "X-Shopify-Access-Token", tokenPrefix: "" },
      },
      credentialScope: "workspace",
      actions: [],
    },
    ...extra,
  }) as any;

const props = (o: any = {}) => ({ resource: integ(""), connection: { connected: false, scope: "workspace", setupRequired: true }, redirectUri: undefined, owner: true, busy: null, onSaveApp: async () => true, onAuthorize() {}, onDisconnect() {}, onRequestSetup() {}, ...o });

test("认证方式标签：客户端凭据写明「OAuth 2.0（客户端凭据）」，授权码模式仍是 OAuth 2.0", () => {
  assert.equal(integrationTags(integ("cid")).authLabel, "OAuth 2.0（客户端凭据）");
  assert.equal(integrationTags({ data: { auth: { type: "oauth2", oauth: { authorizeUrl: "https://a", tokenUrl: "https://t", scopes: [], clientId: "" } } } } as any).authLabel, "OAuth 2.0");
  assert.equal(isClientCredentials(integ("cid")), true);
  // 令牌地址拒绝：客户端凭据没有授权这一步，标签写「凭据无效」而不是「需要重新授权」
  assert.equal(connectionPill({ connected: false, needsReauth: true, scope: "workspace" }, integ("cid"))!.label, "凭据无效");
  assert.equal(connectionPill({ connected: false, needsReauth: true, scope: "workspace" })!.label, "需要重新授权");
});

test("clientCredentialsSteps：登记 Client ID 完成第一步；Secret 换到令牌（已连接）才完成第二步；令牌地址拒绝时停在第二步", () => {
  assert.deepEqual(clientCredentialsSteps(integ(""), { connected: false, scope: "workspace" }), { app: false, credentials: false, current: "app" });
  assert.deepEqual(clientCredentialsSteps(integ("cid"), { connected: false, scope: "workspace" }), { app: true, credentials: false, current: "credentials" });
  assert.deepEqual(clientCredentialsSteps(integ("cid"), { connected: true, scope: "workspace" }), { app: true, credentials: true, current: null });
  assert.deepEqual(clientCredentialsSteps(integ("cid"), { connected: false, needsReauth: true, scope: "workspace" }), { app: true, credentials: false, current: "credentials" });
});

test("所有者：两步——在平台创建应用（平台文档，没有回调地址）、填 Client ID 与 Client Secret；没有「授权」按钮，说明令牌自动获取与续期", () => {
  const html = renderToStaticMarkup(h(OAuthSetupSteps, props()));
  assert.match(html, /在平台创建应用/);
  assert.match(html, /平台文档/);
  assert.doesNotMatch(html, />回调地址</);
  assert.match(html, /不需要回调地址/);
  assert.match(html, /Client ID/);
  assert.match(html, /Client Secret/);
  assert.match(html, /自动获取访问令牌/);
  assert.doesNotMatch(html, />授权</);
  assert.doesNotMatch(html, /连接我的账号/);
  // Secret 必填：没有「公开客户端可以留空」的说法
  assert.doesNotMatch(html, /公开客户端/);
  assert.equal((html.match(/<li/g) ?? []).length, 2);
});

test("已连接：第二步完成，有「断开」；令牌地址拒绝：提示检查后重新填写", () => {
  const ok = renderToStaticMarkup(h(OAuthSetupSteps, props({ resource: integ("cid", { hasSecret: true }), connection: { connected: true, scope: "workspace" } })));
  assert.match(ok, /已连接/);
  assert.match(ok, /断开/);
  assert.match(ok, /已保存，留空则不变/);
  assert.match(ok, /换 Client ID 后，已保存的 Client Secret 会清空/);
  const bad = renderToStaticMarkup(h(OAuthSetupSteps, props({ resource: integ("cid", { hasSecret: true }), connection: { connected: false, needsReauth: true, scope: "workspace" } })));
  assert.match(bad, /令牌地址拒绝了这组 Client ID 与 Client Secret/);
});

test("成员：看不到输入框，第二步写「请工作空间所有者完成设置」并能通知所有者；所有者完成后写已完成", () => {
  const html = renderToStaticMarkup(h(OAuthSetupSteps, props({ owner: false })));
  assert.doesNotMatch(html, /type="password"/);
  assert.match(html, /请工作空间所有者完成设置/);
  assert.match(html, /通知所有者/);
  const done = renderToStaticMarkup(h(OAuthSetupSteps, props({ owner: false, resource: integ("cid", { hasSecret: true }), connection: { connected: true, scope: "workspace" } })));
  assert.match(done, /工作空间所有者已经完成这一步/);
});

test("保存集成的确认卡：客户端凭据写明「所有者填 Client ID 与 Client Secret，令牌自动获取」", () => {
  const s = summarizeApproval("save_integration", {
    name: "Shopify",
    slug: "shopify",
    baseUrl: "https://example-store.myshopify.com/admin/api/2026-10",
    auth: integ("").data.auth,
    credentialScope: "workspace",
    actions: [],
  })!;
  assert.ok(s.facts.includes("工作空间共用一组 Client ID 与 Client Secret（所有者填写），访问令牌自动获取"), JSON.stringify(s.facts));
});
