/**
 * K-14：应用的显示名与地址标识分开——显示名（可以是中文 / 日文）出现在侧边栏、卡片、商店；地址标识（英文）在发布时生成，
 * 决定访问地址与「同名再次发布 = 新版本」。改显示名不动地址；改地址要单独操作，旧地址失效，之后按旧标识发布仍更新同一个应用。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, updateRows } from "./helpers/db.ts";

await setupTestDb("app-address");
await import("../server/assets/hooks");
const { startAppsPlatform, addMember } = await import("./helpers/apps.ts");
const platform = await startAppsPlatform();
const { handleApi } = await import("../server/api.ts");
const server: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (server.address() as any).port;
const { resource, sha } = await import("../server/store");
const { publishFilesAsApp } = await import("../server/engine/cloudflare-publish");
const { platformPublishConfig } = await import("../server/engine/cloudflare-platform");
import type { Context } from "../server/store";

after(async () => {
  server.closeAllConnections();
  server.close();
  await platform.close();
  await teardownTestDb();
});

const ws = "ws_app_address";
await seedWorkspace({ workspaceId: ws, userId: "u_ad_owner", name: "AD" });
const owner: Context = { workspaceId: ws, userId: "u_ad_owner", role: "owner" };
const other = await addMember(ws, "u_ad_other", "editor");
await updateRows("workspaces", { id: ws }, { settings: JSON.stringify({ publish: { enabled: true } }) });
const cfg = platformPublishConfig()!;
const cookieOf = async (userId: string) => {
  const token = `tok_${userId}`;
  await insertRow("auth_sessions", { token: sha(token), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=${token}`;
};
const OWNER = await cookieOf("u_ad_owner");
const OTHER = await cookieOf("u_ad_other");
const call = async (cookie: string, path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, { method, headers: { cookie, "x-workspace-id": ws, "content-type": "application/json", origin: base }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const html = (s: string) => ({ "/index.html": Buffer.from(`<h1>${s}</h1>`) });

let appId = "";
test("发布时显示名（title）与地址标识（name）分开：资产名是显示名，地址与同名判断按标识", async () => {
  const app = await publishFilesAsApp(owner, cfg, "event-signup", html("v1"), { title: "活动报名登记" });
  appId = app.id;
  assert.equal(app.name, "活动报名登记");
  assert.equal(app.data.nameKey, "event-signup");
  assert.match(app.data.scriptName, /-event-signup$/);
  assert.match(app.data.url, /event-signup/);
  const again = await publishFilesAsApp(owner, cfg, "event-signup", html("v2"), {});
  assert.equal(again.id, appId, "同一个标识再次发布 = 新版本");
  assert.equal(again.data.version, 2);
  assert.equal(again.name, "活动报名登记", "没给 title 时沿用原来的显示名，不被标识盖掉");
});

test("改显示名不动地址；之后按原标识发布仍是同一个应用、显示名保留", async () => {
  const before = await resource(owner, appId, "artifact");
  const r = await call(OWNER, `/assets/${appId}`, "PATCH", { name: "报名表" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const renamed = await resource(owner, appId, "artifact");
  assert.equal(renamed.name, "报名表");
  assert.equal(renamed.data.scriptName, before.data.scriptName);
  assert.equal(renamed.data.url, before.data.url);
  const v3 = await publishFilesAsApp(owner, cfg, "event-signup", html("v3"), {});
  assert.equal(v3.id, appId);
  assert.equal(v3.name, "报名表");
});

test("应用详情给能编辑的人看地址标识；改地址：新地址上线、旧地址失效，旧标识发布仍更新同一个应用", async () => {
  const detail = await call(OWNER, `/apps/res:${appId}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.address, "event-signup");
  assert.equal(detail.body.name, "报名表", "显示名是资产名（改过的名字），不是 manifest 里的名字");
  const oldScript = (await resource(owner, appId, "artifact")).data.scriptName;
  const changed = await call(OWNER, `/apps/res:${appId}/address`, "POST", { address: "signup" });
  assert.equal(changed.status, 200, JSON.stringify(changed.body));
  assert.equal(changed.body.address, "signup");
  const app = await resource(owner, appId, "artifact");
  assert.equal(app.data.nameKey, "signup");
  assert.match(app.data.scriptName, /-signup$/);
  assert.notEqual(app.data.scriptName, oldScript);
  assert.match(app.data.url, /signup/);
  assert.equal(app.name, "报名表", "显示名不变");
  assert.equal(platform.fake.scripts.has(oldScript), false, "旧地址失效");
  assert.match(platform.fake.fetchApp(app.data.scriptName, "/")!.body, /v3/, "新地址是当前版本");
  const viaOld = await publishFilesAsApp(owner, cfg, "event-signup", html("v4"), {});
  assert.equal(viaOld.id, appId, "按旧标识发布仍是这个应用（同一会话里的 Agent 还记着旧名字）");
  const viaNew = await publishFilesAsApp(owner, cfg, "signup", html("v5"), {});
  assert.equal(viaNew.id, appId);
  assert.equal(viaNew.data.scriptName, app.data.scriptName);
});

test("改地址：标识要是小写英文、数字和 -；不能和自己别的应用重复；别人（只能查看）不能改", async () => {
  assert.equal((await call(OWNER, `/apps/res:${appId}/address`, "POST", { address: "活动" })).status, 400);
  assert.equal((await call(OWNER, `/apps/res:${appId}/address`, "POST", { address: "-x" })).status, 400);
  await publishFilesAsApp(owner, cfg, "taken", html("t"), { title: "另一个" });
  assert.equal((await call(OWNER, `/apps/res:${appId}/address`, "POST", { address: "taken" })).status, 409);
  await call(OWNER, `/assets/${appId}/sharing`, "PUT", { visibility: "view" });
  const r = await call(OTHER, `/apps/res:${appId}/address`, "POST", { address: "mine" });
  assert.equal(r.status, 403, JSON.stringify(r.body));
  const seen = (await call(OTHER, `/apps/res:${appId}`)).body;
  assert.equal(seen.address, undefined, "只能查看的人不给地址标识：" + JSON.stringify({ canEdit: seen.canEdit, address: seen.address }));
  assert.equal((await call(OWNER, `/apps/res:${appId}/address`, "POST", { address: "signup" })).status, 400, "和现在一样");
  void other;
});
