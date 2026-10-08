/**
 * K-02 前端：OAuth 集成详情的分步设置（①创建 OAuth 应用 ②填 Client ID / Secret ③授权或连接，每步显示完成状态），
 * 所有者没完成时成员看到「请工作空间所有者完成设置」与「通知所有者」；会话里的「需要连接」卡片同样；通知文案与去处。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { oauthSteps } from "../src/features/connections/integrations/model.ts";
import { OAuthSetupSteps } from "../src/features/connections/integrations/IntegrationOAuthSetup.tsx";
import { NeedsConnectionCard } from "../src/features/conversation/IntegrationCard.tsx";
import { notificationText, notificationTarget } from "../src/app/notifications.ts";

const integ = (clientId: string, scope = "user", extra: any = {}) =>
  ({
    id: "integration_1",
    kind: "integration",
    name: "Google Sheets",
    hasSecret: false,
    data: { slug: "gsheets", docsUrl: "https://developers.google.com/sheets", auth: { type: "oauth2", oauth: { authorizeUrl: "https://a", tokenUrl: "https://t", scopes: ["https://www.googleapis.com/auth/spreadsheets"], clientId } }, credentialScope: scope, actions: [] },
    ...extra,
  }) as any;

test("oauthSteps：Client ID 登记了前两步才算完成；连接上了第三步完成；current 指向第一个没完成的", () => {
  assert.deepEqual(oauthSteps(integ(""), { connected: false, scope: "user" }), { app: false, credentials: false, connect: false, current: "app" });
  assert.deepEqual(oauthSteps(integ("cid"), { connected: false, scope: "user" }), { app: true, credentials: true, connect: false, current: "connect" });
  assert.deepEqual(oauthSteps(integ("cid"), { connected: true, scope: "user" }), { app: true, credentials: true, connect: true, current: null });
});

const props = (o: any = {}) => ({ resource: integ(""), connection: { connected: false, scope: "user", setupRequired: true }, redirectUri: "https://kumi.example.com/api/integrations/oauth/callback", owner: true, busy: null, onSaveApp: async () => true, onAuthorize() {}, onDisconnect() {}, onRequestSetup() {}, ...o });

test("所有者：三步都在，第一步给回调地址与 scope（可复制）和平台文档，第二步有 Client ID 与 Client Secret 输入", () => {
  const html = renderToStaticMarkup(h(OAuthSetupSteps, props()));
  assert.match(html, /在平台创建 OAuth 应用/);
  assert.match(html, /kumi\.example\.com\/api\/integrations\/oauth\/callback/);
  assert.match(html, /auth\/spreadsheets/);
  assert.match(html, /平台文档/);
  assert.match(html, /Client ID/);
  assert.match(html, /Client Secret/);
  assert.match(html, /连接我的账号/);
  assert.doesNotMatch(html, /通知所有者/);
});

test("成员：所有者没登记时第二步写「请工作空间所有者完成设置」并能通知所有者，没有 Client ID 输入；连接按钮不可用", () => {
  const html = renderToStaticMarkup(h(OAuthSetupSteps, props({ owner: false })));
  assert.match(html, /请工作空间所有者完成设置/);
  assert.match(html, /通知所有者/);
  assert.doesNotMatch(html, /<input/);
  assert.match(html, /<button[^>]*disabled=""[^>]*>[^<]*连接我的账号|<button[^>]*disabled[^>]*>连接我的账号/);
});

test("所有者登记好之后：前两步标「已完成」，成员可以连接自己的账号", () => {
  const html = renderToStaticMarkup(h(OAuthSetupSteps, props({ owner: false, resource: integ("cid-1"), connection: { connected: false, scope: "user" } })));
  assert.equal((html.match(/已完成/g) ?? []).length, 2);
  assert.doesNotMatch(html, /通知所有者/);
  assert.match(html, /连接我的账号/);
});

test("会话的「需要连接」卡片：集成还没设置好时，成员看到「请工作空间所有者完成设置」与「通知所有者」", () => {
  const html = renderToStaticMarkup(h(NeedsConnectionCard, { integration: { id: "integration_1", name: "Google Sheets" }, kind: "connect", initialSetupRequired: true }));
  assert.match(html, /请工作空间所有者完成设置/);
  assert.match(html, /通知所有者/);
});

test("通知：成员请所有者完成设置，点开去这个集成", () => {
  const n = { kind: "setup_request" as any, actorName: "佐藤 健", data: { name: "Google Sheets", assetKind: "integration" }, assetId: "integration_1", assetAvailable: true };
  assert.equal(notificationText(n), "佐藤 健 请你完成系统集成「Google Sheets」的设置");
  assert.deepEqual(notificationTarget(n), { name: "connections", tab: "integrations", id: "integration_1" });
});
