// 看板放到首页（docs/superpowers/specs/2026-10-25-h-design.md 2.5）：界面资产多一区 home.pins（应用引用，最多 2 个，可选键）；
// ⋯ 菜单「放到首页」只改我的界面（个人补丁）；打不开的应用不出现在首页。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, updateRows } from "./helpers/db.ts";
import { TODAY_KINDS } from "../shared/today.ts";
import { applyUiChanges, applyUiPatch, areaIds, diffUiPatch, noteOf, parseUiConfig, UiConfigError, UI_HOME_PINS_MAX, type UiConfig } from "../shared/ui-config.ts";

const base0: UiConfig = { sidebar: { promoted: [] }, today: { sections: [...TODAY_KINDS] } };

test("旧的配置没有 home 也合法；首页最多放 2 个看板；首页只能放应用", () => {
  assert.equal(UI_HOME_PINS_MAX, 2);
  const c = parseUiConfig(base0);
  assert.deepEqual(areaIds(c, "home"), []);
  const two = applyUiChanges(c, [
    { op: "add", area: "home", item: "app:res:a1" },
    { op: "add", area: "home", item: "app:res:b2" },
  ]);
  assert.deepEqual(areaIds(two, "home"), ["app:res:a1", "app:res:b2"]);
  assert.throws(() => applyUiChanges(two, [{ op: "add", area: "home", item: "app:res:c3" }]), (e: unknown) => e instanceof UiConfigError && /首页最多放 2 个看板/.test(e.message));
  assert.throws(() => applyUiChanges(c, [{ op: "add", area: "home", item: "nav:assets" }]), UiConfigError);
  assert.throws(() => parseUiConfig({ ...base0, home: { pins: ["app:res:a", "app:res:b", "app:res:c"] } }), UiConfigError);
});

test("个人补丁往返含首页；改动说明记 home 区", () => {
  const target = applyUiChanges(base0, [{ op: "add", area: "home", item: "app:res:a1" }]);
  const { config } = applyUiPatch(base0, diffUiPatch(base0, target));
  assert.deepEqual(areaIds(config, "home"), ["app:res:a1"]);
  const note = noteOf(base0, target, "change");
  assert.deepEqual(note.changes, [{ area: "home", id: "app:res:a1", mark: "added" }]);
});

await setupTestDb("ui-config-home");
await import("../server/assets/hooks");
const { startAppsPlatform, publishTestApp } = await import("./helpers/apps.ts");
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
const ws = "ws_home_pins";
await seedWorkspace({ workspaceId: ws, userId: "u_hp_owner", name: "HP" });
const owner = { workspaceId: ws, userId: "u_hp_owner", role: "owner" as const };
await updateRows("workspaces", { id: ws }, { settings: JSON.stringify({ publish: { enabled: true } }) });
await insertRow("auth_sessions", { token: sha("tok_hp"), userId: "u_hp_owner", expiresAt: Date.now() + 3600_000 });
const call = async (path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, { method, headers: { cookie: "kumi_session=tok_hp", "x-workspace-id": ws, "content-type": "application/json", origin: base }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: await r.json().catch(() => null) };
};

test("放到首页 / 从首页拿掉：只改我的界面，bootstrap 的 ui.home 带名字；满 2 个再放说明原因；删掉的应用不出现", async () => {
  const a = await publishTestApp(owner, "投放看板");
  const b = await publishTestApp(owner, "库存看板");
  const c = await publishTestApp(owner, "第三个");
  const r1 = await call("/ui-config/home-pin", "POST", { ref: `res:${a.id}`, pinned: true });
  assert.equal(r1.status, 200, JSON.stringify(r1.body));
  assert.deepEqual(r1.body.home.map((x: any) => x.name), ["投放看板"]);
  assert.equal(r1.body.team.version, 0, "团队默认不动");
  assert.equal(r1.body.personal.customized, true);
  await call("/ui-config/home-pin", "POST", { ref: `res:${b.id}`, pinned: true });
  const full = await call("/ui-config/home-pin", "POST", { ref: `res:${c.id}`, pinned: true });
  assert.equal(full.status, 400);
  assert.match(full.body.error, /首页最多放 2 个看板/);
  // 已经在首页的再放一次：不报错、不重复
  const again = await call("/ui-config/home-pin", "POST", { ref: `res:${a.id}`, pinned: true });
  assert.equal(again.status, 200);
  assert.equal(again.body.home.length, 2);
  const boot = await call("/bootstrap");
  assert.deepEqual(boot.body.ui.home.map((x: any) => x.ref), [`res:${a.id}`, `res:${b.id}`]);
  const off = await call("/ui-config/home-pin", "POST", { ref: `res:${b.id}`, pinned: false });
  assert.deepEqual(off.body.home.map((x: any) => x.name), ["投放看板"]);
  const del = await call(`/assets/${a.id}`, "DELETE");
  assert.ok(del.status < 300, JSON.stringify(del.body));
  const after1 = await call("/ui-config");
  assert.deepEqual(after1.body.home, []);
  const bad = await call("/ui-config/home-pin", "POST", { ref: "res:nope", pinned: true });
  assert.equal(bad.status, 404);
});
