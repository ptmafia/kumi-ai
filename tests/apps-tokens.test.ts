/** 应用令牌（spec 2026-10-06 §4.3 / §8.3）：工具后端回调 Studio 用的短期令牌。 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";

await setupTestDb("apps-tokens");
const { startAppsPlatform, publishTestApp } = await import("./helpers/apps.ts");
const platform = await startAppsPlatform();
const { handleApi } = await import("../server/api");
const server = http.createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(server.address() as any).port}`;
after(async () => {
  server.close();
  await platform.close();
  await teardownTestDb();
});
const apps = await import("../server/engine/apps/installs");
const { issueAppToken, resolveAppToken } = await import("../server/engine/apps/tokens");
const { workspaceRedactor } = await import("../server/redact");

const { ctx } = await seedWorkspace({ workspaceId: "ws_tok", userId: "u_tok", name: "Tok" });
const app = await publishTestApp(ctx, "tok-app", { permissions: ["data.user", "user.read"] });
const ref = apps.refOf(app.id);
await apps.autoInstallForCreator(ctx, ref, {});
const other = await publishTestApp(ctx, "tok-other", { permissions: ["data.user"] });
await apps.autoInstallForCreator(ctx, apps.refOf(other.id), {});

const invoke = (r: string, token: string, capability: string, args: unknown) =>
  fetch(`${base}/api/apps/${encodeURIComponent(r)}/invoke`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ capability, args }) });

test("签发与解析：库里只存哈希；过期后解析不到", async () => {
  const token = await issueAppToken(ctx, ref, ["data.user"], 60_000);
  assert.match(token, /^app_[A-Za-z0-9_-]{43}$/);
  const r = await resolveAppToken(token);
  assert.equal(r?.ref, ref);
  assert.deepEqual(r?.scopes, ["data.user"]);
  assert.equal(r?.ctx.userId, "u_tok");
  const { findRows } = await import("./helpers/db.ts");
  assert.ok(!JSON.stringify(await findRows("app_tokens", {})).includes(token), "不存明文");
  const expired = await issueAppToken(ctx, ref, ["data.user"], -1);
  assert.equal(await resolveAppToken(expired), null);
  assert.equal(await resolveAppToken("app_" + "x".repeat(43)), null);
});

test("用令牌调 invoke：只能调它所属的应用、签发时的权限；不带 Cookie 也行", async () => {
  const token = await issueAppToken(ctx, ref, ["data.user"], 60_000);
  assert.equal((await invoke(ref, token, "data.set", { scope: "user", key: "k", value: 1 })).status, 200);
  assert.deepEqual(await (await invoke(ref, token, "data.get", { scope: "user", key: "k" })).json(), { value: 1 });
  const denied = await invoke(ref, token, "user.get", {});
  assert.equal(denied.status, 403, "应用有 user.read，但令牌没签这个权限");
  assert.equal((await invoke(apps.refOf(other.id), token, "data.get", { scope: "user", key: "k" })).status, 403, "别的应用");
  assert.equal((await invoke(ref, "app_" + "y".repeat(43), "data.get", { scope: "user", key: "k" })).status, 401);
});

test("令牌只用于 invoke：拿它调别的接口不行", async () => {
  const token = await issueAppToken(ctx, ref, ["data.user"], 60_000);
  const r = await fetch(`${base}/api/bootstrap`, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(r.status, 401);
});

test("令牌出现在展示内容里会被遮住；过期令牌会被清理", async () => {
  const token = await issueAppToken(ctx, ref, ["data.user"], 60_000);
  const hide = await workspaceRedactor("ws_tok");
  assert.ok(!hide(`token=${token} 以及 ${token}`).includes(token));
  await issueAppToken(ctx, ref, ["data.user"], -1);
  await issueAppToken(ctx, ref, ["data.user"], 60_000);
  const { findRows } = await import("./helpers/db.ts");
  const rows = await findRows("app_tokens", {});
  assert.ok(rows.length > 0);
  assert.ok(rows.every((r: any) => Number(r.expiresAt) > Date.now()), "签发新令牌时清掉已过期的");
});

test("工具后端的令牌不能调 agents.chat：防止「Agent → 应用工具 → agents.chat → 同一个 Agent → 工具……」无限递归", async () => {
  const chatApp = await publishTestApp(ctx, "tok-chat", { agents: { w: { description: "写手" } }, permissions: ["agents.chat:w"] });
  const cref = apps.refOf(chatApp.id);
  const { addAgent } = await import("./helpers/apps.ts");
  await apps.autoInstallForCreator(ctx, cref, { w: await addAgent(ctx) });
  const token = await issueAppToken(ctx, cref, ["agents.chat:w"], 60_000);
  const r = await invoke(cref, token, "agents.chat", { slot: "w", input: "hi" });
  assert.equal(r.status, 403);
  assert.match((await r.json()).error, /工具里不能调用 Agent/);
});

test("API Key 不能调应用与商店接口（应用是给登录用户用的界面；API Key 绕开了应用栏里的人工审批）", async () => {
  const { createApiKey } = await import("../server/store");
  const issued: any = await createApiKey(ctx, "脚本", "editor", [], null);
  const key = issued.secret ?? issued.key ?? issued.token;
  assert.match(String(key), /^kumi_/);
  for (const [path, method, body] of [["/api/apps", "GET", undefined], [`/api/apps/${encodeURIComponent(ref)}/invoke`, "POST", { capability: "data.get", args: { scope: "user", key: "k" } }], ["/api/store/listings", "GET", undefined]] as const) {
    const r = await fetch(base + path, { method, headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    assert.equal(r.status, 403, path);
  }
});
