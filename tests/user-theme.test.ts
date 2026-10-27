/**
 * 外观（暗色主题，docs/superpowers/specs/2026-10-26-dk-design.md §五）：账号上存「跟随系统 / 浅色 / 深色」，换设备一致。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRow, updateRows } from "./helpers/db.ts";
import { THEME_PREFS, normalizeThemePref } from "../shared/theme.ts";

await setupTestDb("user-theme");
const { handleApi } = await import("../server/api.ts");
const app: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (app.address() as any).port;
after(async () => {
  app.closeAllConnections();
  app.close();
  await teardownTestDb();
});
const { sha } = await import("../server/store");

const ws = "ws_theme";
await seedWorkspace({ workspaceId: ws, userId: "u_theme", name: "外观" });
await insertRow("auth_sessions", { token: sha("tok_theme"), userId: "u_theme", expiresAt: Date.now() + 3600_000 });
const COOKIE = "kumi_session=tok_theme";
const call = async (cookie: string | null, path: string, method = "GET", body?: unknown) => {
  const h: Record<string, string> = { "content-type": "application/json", origin: base, "x-workspace-id": ws };
  if (cookie) h.cookie = cookie;
  const r = await fetch(base + "/api" + path, { method, headers: h, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null, text };
};

test("normalizeThemePref：只认三种小写取值，其余一律 null", () => {
  assert.deepEqual([...THEME_PREFS], ["system", "light", "dark"]);
  assert.equal(normalizeThemePref("dark"), "dark");
  assert.equal(normalizeThemePref("system"), "system");
  assert.equal(normalizeThemePref("Dark"), null);
  assert.equal(normalizeThemePref("sepia"), null);
  assert.equal(normalizeThemePref(null), null);
  assert.equal(normalizeThemePref(undefined), null);
  assert.equal(normalizeThemePref(1), null);
});

test("PATCH /auth/theme：未登录 401、取值不对 400；存到账号上，/auth/status 与 /bootstrap 都带回来", async () => {
  // 没设过：null（前端按本机 / 系统）
  assert.equal((await call(COOKIE, "/auth/status")).body.user.theme, null);
  assert.equal((await call(null, "/auth/theme", "PATCH", { theme: "dark" })).status, 401);
  assert.equal((await call(COOKIE, "/auth/theme", "PATCH", { theme: "sepia" })).status, 400);
  assert.equal((await call(COOKIE, "/auth/theme", "PATCH", {})).status, 400);

  const r = await call(COOKIE, "/auth/theme", "PATCH", { theme: "dark" });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body, { ok: true, theme: "dark" });
  assert.equal((await findRow("users", { id: "u_theme" })).theme, "dark");
  assert.equal((await call(COOKIE, "/auth/status")).body.user.theme, "dark");
  const boot = await call(COOKIE, "/bootstrap");
  assert.equal(boot.status, 200, boot.text);
  assert.equal(boot.body.user.theme, "dark");

  await call(COOKIE, "/auth/theme", "PATCH", { theme: "system" });
  assert.equal((await call(COOKIE, "/auth/status")).body.user.theme, "system");
});

test("库里是不认识的值（手改过）：读出来当作 null", async () => {
  await updateRows("users", { id: "u_theme" }, { theme: "purple" });
  assert.equal((await call(COOKIE, "/auth/status")).body.user.theme, null);
});
