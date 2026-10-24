/**
 * K-39：应用分享到工作空间时可以通知成员（notifyMembers）；安装时可以选择不固定（pinned: false）。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, updateRows, findRows } from "./helpers/db.ts";

await setupTestDb("app-share-install");
await import("../server/assets/hooks");
const { startAppsPlatform, addMember, publishTestApp } = await import("./helpers/apps.ts");
const platform = await startAppsPlatform();
const { handleApi } = await import("../server/api.ts");
const server: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (server.address() as any).port;
const { sha } = await import("../server/store");
after(async () => {
  server.closeAllConnections();
  server.close();
  await platform.close();
  await teardownTestDb();
});
const ws = "ws_app_share";
await seedWorkspace({ workspaceId: ws, userId: "u_as_owner", name: "AS" });
const owner = { workspaceId: ws, userId: "u_as_owner", role: "owner" as const };
await addMember(ws, "u_as_bob", "editor");
await addMember(ws, "u_as_carol", "viewer");
await updateRows("workspaces", { id: ws }, { settings: JSON.stringify({ publish: { enabled: true } }) });
const cookieOf = async (userId: string) => {
  await insertRow("auth_sessions", { token: sha("tok_" + userId), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=tok_${userId}`;
};
const OWNER = await cookieOf("u_as_owner");
const BOB = await cookieOf("u_as_bob");
const call = async (cookie: string, path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, { method, headers: { cookie, "x-workspace-id": ws, "content-type": "application/json", origin: base }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: await r.json().catch(() => null) };
};

test("分享到工作空间并勾选通知：每位成员（除了自己）收到「把应用分享到了工作空间」；不勾就不发", async () => {
  const app = await publishTestApp(owner, "signup");
  const r = await call(OWNER, `/assets/${app.id}/sharing`, "PUT", { visibility: "view", notifyMembers: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const got = await findRows("notifications", { kind: "share", assetId: app.id });
  assert.deepEqual(got.map((n: any) => n.userId).sort(), ["u_as_bob", "u_as_carol"]);
  assert.equal(JSON.parse(got[0].data).workspace, true);
  const app2 = await publishTestApp(owner, "quiet");
  await call(OWNER, `/assets/${app2.id}/sharing`, "PUT", { visibility: "view" });
  assert.equal((await findRows("notifications", { kind: "share", assetId: app2.id })).length, 0);
});

test("安装时选择不固定：pinned false 就不出现在侧边栏", async () => {
  const app = await publishTestApp(owner, "nopin");
  await call(OWNER, `/assets/${app.id}/sharing`, "PUT", { visibility: "view" });
  const r = await call(BOB, `/apps/res:${app.id}/install`, "POST", { pinned: false });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.pinned, false);
  const app3 = await publishTestApp(owner, "pinme");
  await call(OWNER, `/assets/${app3.id}/sharing`, "PUT", { visibility: "view" });
  assert.equal((await call(BOB, `/apps/res:${app3.id}/install`, "POST", {})).body.pinned, true, "默认仍固定");
});

test("前端：无权限的应用安装确认标题不矛盾；首次安装可以选不固定；探索卡片有「详情」；分享到工作空间的通知文案", async () => {
  const { createElement: h } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { AppConsentView } = await import("../src/features/apps/AppConsentView.tsx");
  const { AppCard } = await import("../src/features/apps/AppCard.tsx");
  const { notificationText } = await import("../src/app/notifications.ts");
  const detail: any = { ref: "res:a", name: "报名页", ownerName: "林", version: 1, description: "", permissions: [], agents: [], manifest: { agents: {}, tools: [], network: [], permissions: [] }, install: { installed: false, pendingScopes: [], agentBindings: {}, toolsChanged: false } };
  const html = renderToStaticMarkup(h(AppConsentView, { detail, bindings: {}, onBind() {}, busy: false, onConfirm() {}, onCancel() {}, pin: true, onPin() {} } as any));
  assert.match(html, /这个应用只是一个页面，不会代你做任何操作/);
  assert.doesNotMatch(html, /这个应用会以你的身份/);
  assert.match(html, /固定后出现在「工作空间」菜单/);
  const card = renderToStaticMarkup(h(AppCard, { app: { ref: "res:a", name: "报名页", installs: 0, version: 1, available: true, installed: false, mine: false, visibility: "workspace", listed: false, source: "workspace" } as any, onOpen() {}, onPreview() {} }));
  assert.match(card, />详情</);
  assert.equal(notificationText({ kind: "share", actorName: "林 美咲", data: { name: "报名页", assetKind: "app", permission: "view", workspace: true } } as any), "林 美咲 把「报名页」分享到了工作空间");
});
