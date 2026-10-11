/**
 * 应用能力 integrations.call（docs/superpowers/plans/2026-10-07-integrations.md Task 6）：
 * manifest 权限 integrations.call:<slug> 的解析与授权页文案；未声明权限 403、声明但未授权（撤销）403、
 * 授权后以使用者自己的凭据调用（每个人凭据隔离，没连接 409 + code integration_not_connected，经 HTTP 也带 code）、
 * slug 不存在 / 看不到 404、草稿 409、写操作被只读令牌拒绝（读操作照常）、动作不存在 404。
 * 写操作必经使用者确认（与 Agent 调写动作同一规则 approval ?? write；读操作不变）：没确认时只返回确认请求、不执行；
 * 确认后才执行（可改参数）；工具后端（可写令牌）的调用已在 Agent / 界面确认过，不再要确认。
 * 写操作记审计 integration.call（动作、状态、成败、脱敏后的参数、来源应用）；读操作不记。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRows } from "./helpers/db.ts";

await setupTestDb("integrations-app");
await import("../server/assets/hooks");
const { startAppsPlatform, addMember, publishTestApp } = await import("./helpers/apps.ts");
const cf = await startAppsPlatform();
const { handleApi } = await import("../server/api.ts");
const { sha } = await import("../server/store");
const { setCredential } = await import("../server/integrations/credentials.ts");
const apps = await import("../server/engine/apps/installs");
const { invokeCapability, capabilityNames } = await import("../server/engine/apps/capabilities");
const { parseManifest, scopeLabel, integrationSlugOf } = await import("../server/engine/apps/manifest");
import type { Context } from "../server/store";

// ---- 假平台 ----------------------------------------------------------------
type Seen = { method: string; path: string; auth: string; body: string };
const seen: Seen[] = [];
const readBody = (req: IncomingMessage) =>
  new Promise<string>((r) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => r(Buffer.concat(chunks).toString("utf8")));
  });
const platform: Server = createServer(async (req, res) => {
  const u = new URL(req.url!, "http://x");
  const body = await readBody(req);
  seen.push({ method: req.method!, path: u.pathname, auth: String(req.headers.authorization ?? ""), body });
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ ok: true, method: req.method, path: u.pathname }));
});
await new Promise<void>((r) => platform.listen(0, "127.0.0.1", r));
const PLATFORM = "http://127.0.0.1:" + (platform.address() as any).port;
const last = () => seen[seen.length - 1];

// ---- 应用接口 --------------------------------------------------------------
const server: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (server.address() as any).port;
after(async () => {
  for (const s of [server, platform]) {
    s.closeAllConnections();
    s.close();
  }
  await cf.close();
  await teardownTestDb();
});

const ws = "ws_intapp";
await seedWorkspace({ workspaceId: ws, userId: "u_iapp_owner", name: "IApp" });
const owner: Context = { workspaceId: ws, userId: "u_iapp_owner", role: "owner" };
const alice = await addMember(ws, "u_iapp_alice", "editor");
const bob = await addMember(ws, "u_iapp_bob", "editor");
const cookieOf = async (userId: string) => {
  await insertRow("auth_sessions", { token: sha("tok_" + userId), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=tok_${userId}`;
};
const OWNER = await cookieOf("u_iapp_owner");
const ALICE = await cookieOf("u_iapp_alice");
const BOB = await cookieOf("u_iapp_bob");
const http = async (cookie: string, path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, {
    method,
    headers: { cookie, "x-workspace-id": ws, "content-type": "application/json", origin: base },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await r.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* 非 JSON */
  }
  return { status: r.status, body: json };
};

const actions = [
  { name: "get_item", title: "读取条目", description: "", method: "GET", path: "/items/{id}", input: { type: "object", properties: { id: { type: "string" } }, required: ["id"] }, effect: "read" },
  { name: "create_item", title: "新建条目", description: "", method: "POST", path: "/items", input: { type: "object", properties: { title: { type: "string" } } }, effect: "write" },
  // approval 不影响「是不是写操作」：只看 effect
  { name: "touch", title: "标记", description: "", method: "POST", path: "/touch", input: { type: "object", properties: {} }, effect: "write", approval: false },
];
/** 所有者经接口建一个集成 */
const makeIntegration = async (slug: string, extra: any = {}, cookie = OWNER) => {
  const r = await http(cookie, "/resources", "POST", {
    kind: "integration",
    name: "Fake " + slug,
    data: { slug, description: "", baseUrl: PLATFORM + "/v1", auth: { type: "bearer" }, credentialScope: "user", headers: {}, actions, status: "ready", ...extra },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body as { id: string; name: string };
};
/** 作者（所有者）发布一个分享到全空间的应用 */
const publish = async (name: string, permissions: string[]) => {
  const app = await publishTestApp(owner, name, { permissions });
  const ref = apps.refOf(app.id);
  await apps.setVisibility(owner, ref, "workspace");
  return ref;
};
const invoke = (ctx: Context, ref: string, args: unknown, token?: { scopes: string[]; readOnly: boolean }, confirmed?: boolean) =>
  invokeCapability(ctx, ref as any, "integrations.call", args, () => {}, undefined, token, confirmed ? { confirmed } : undefined);
const needsConfirm = (e: any) => e?.code === "confirmation_required" && !!e?.details?.confirm;
const status = (n: number, re?: RegExp) => (e: any) => e?.status === n && (!re || re.test(e.message));

const items = await makeIntegration("items");
await setCredential(alice, items.id, "user", { token: "alice-token-123" });

test("manifest：integrations.call:<slug> 能声明；标识不合法 400；授权页文案按语言", () => {
  assert.ok(capabilityNames().includes("integrations.call"));
  const m = parseManifest({ manifestVersion: 2, name: "x", permissions: ["integrations.call:items", "integrations.call:google-sheets"] });
  assert.deepEqual(m.permissions, ["integrations.call:items", "integrations.call:google-sheets"]);
  assert.equal(integrationSlugOf("integrations.call:items"), "items");
  assert.equal(integrationSlugOf("agents.chat:writer"), undefined);
  for (const bad of ["integrations.call:", "integrations.call:Items", "integrations.call:1abc", "integrations.call:a", "integrations.call:a_b", "integrations.call"])
    assert.throws(() => parseManifest({ manifestVersion: 2, name: "x", permissions: [bad] }), (e: any) => e.status === 400, bad);
  assert.equal(scopeLabel("integrations.call:items", m), "以你的身份调用系统集成（items）");
  assert.equal(scopeLabel("integrations.call:items", m, "en"), "Call an integration as you (items)");
  assert.match(scopeLabel("integrations.call:items", m, "ja"), /items/);
  assert.notEqual(scopeLabel("integrations.call:items", m, "ja"), scopeLabel("integrations.call:items", m));
});

test("未声明权限 403；声明了但使用者撤销了授权 403；参数不合法 400", async () => {
  const undeclared = await publish("int-undeclared", ["user.read"]);
  await apps.install(alice, undeclared as any, {});
  await assert.rejects(invoke(alice, undeclared, { integration: "items", action: "get_item", input: { id: "1" } }), status(403, /items/));

  const declared = await publish("int-declared", ["integrations.call:items"]);
  await apps.install(alice, declared as any, {});
  await apps.updateInstall(alice, declared as any, { revoke: ["integrations.call:items"] });
  const before = seen.length;
  await assert.rejects(invoke(alice, declared, { integration: "items", action: "get_item", input: { id: "1" } }), status(403, /以你的身份调用系统集成（items）/));
  assert.equal(seen.length, before, "没有发出请求");
  // 声明的是别的集成：照样 403
  await apps.updateInstall(alice, declared as any, { grant: ["integrations.call:items"] });
  await assert.rejects(invoke(alice, declared, { integration: "other", action: "get_item" }), status(403));
  for (const bad of [{ integration: "items" }, { integration: "Items!", action: "get_item" }, { integration: "items", action: "get_item", input: "x" }, { integration: "items", action: "get_item", extra: 1 }])
    await assert.rejects(invoke(alice, declared, bad), status(400), JSON.stringify(bad));
});

test("授权后以使用者自己的凭据调用；没连接的人 409（code integration_not_connected，经 HTTP 也带 code），不用别人的", async () => {
  const ref = await publish("int-user-creds", ["integrations.call:items"]);
  await apps.install(alice, ref as any, {});
  await apps.install(bob, ref as any, {});
  const r: any = await invoke(alice, ref, { integration: "items", action: "get_item", input: { id: "a b" } });
  assert.deepEqual(r, { status: 200, ok: true, data: { ok: true, method: "GET", path: "/v1/items/a%20b" }, truncated: false });
  assert.equal(last().auth, "Bearer alice-token-123");

  const before = seen.length;
  await assert.rejects(invoke(bob, ref, { integration: "items", action: "get_item", input: { id: "1" } }), (e: any) => e.status === 409 && e.code === "integration_not_connected");
  assert.equal(seen.length, before, "B 的调用没有发出请求");
  const viaHttp = await http(BOB, `/apps/${encodeURIComponent(ref)}/invoke`, "POST", { capability: "integrations.call", args: { integration: "items", action: "get_item", input: { id: "1" } } });
  assert.equal(viaHttp.status, 409);
  assert.equal(viaHttp.body.code, "integration_not_connected");

  // 写操作：没确认时不执行、不记审计；确认后才执行，请求体是 input；审计记了动作、状态、成败、来源应用与参数
  const before2 = seen.length;
  await assert.rejects(invoke(alice, ref, { integration: "items", action: "create_item", input: { title: "secret title" } }), needsConfirm);
  assert.equal(seen.length, before2, "没确认的写操作没有发出请求");
  const w: any = await invoke(alice, ref, { integration: "items", action: "create_item", input: { title: "secret title" } }, undefined, true);
  assert.equal(w.ok, true);
  assert.deepEqual(JSON.parse(last().body), { title: "secret title" });
  const audits = (await findRows("audit", { workspaceId: ws })).filter((a: any) => a.action === "integration.call");
  assert.equal(audits.length, 1);
  assert.equal(audits[0].userId, "u_iapp_alice");
  assert.equal(audits[0].target, items.id);
  assert.deepEqual(JSON.parse(audits[0].detail), { action: "create_item", status: 200, ok: true, input: { title: "secret title" }, via: "app", app: ref });
  assert.equal((await findRows("audit", { workspaceId: ws })).filter((a: any) => a.action === "app.invoke" && a.target === ref && JSON.parse(a.detail).ok === false && !/integration_not_connected|连接/.test(a.detail)).length, 0, "确认请求不算失败");
});

test("slug 不存在 404；看不到（别人私有目录里）404；草稿 409；动作不存在 404", async () => {
  const ref = await publish("int-missing", ["integrations.call:nope", "integrations.call:hidden-one", "integrations.call:drafty", "integrations.call:items"]);
  await apps.install(bob, ref as any, {});
  await assert.rejects(invoke(bob, ref, { integration: "nope", action: "get_item" }), status(404, /nope/));

  const hidden = await makeIntegration("hidden-one", { auth: { type: "none" } }, ALICE);
  const folder = await http(ALICE, "/assets/folders", "POST", { name: "私有集成" });
  assert.equal((await http(ALICE, `/assets/${hidden.id}`, "PATCH", { parentId: folder.body.id })).status, 200);
  await assert.rejects(invoke(bob, ref, { integration: "hidden-one", action: "get_item", input: { id: "1" } }), status(404));

  await makeIntegration("drafty", { auth: { type: "none" }, status: "draft" });
  await assert.rejects(invoke(bob, ref, { integration: "drafty", action: "get_item", input: { id: "1" } }), status(409, /可用/));

  await setCredential(bob, items.id, "user", { token: "bob-token-456" });
  await assert.rejects(invoke(bob, ref, { integration: "items", action: "nope" }), status(404, /nope/));
});

test("只读令牌（只读工具）：写操作 403、不发请求；读操作照常；令牌没有这个权限 403", async () => {
  const ref = await publish("int-readonly", ["integrations.call:items"]);
  await apps.install(alice, ref as any, {});
  const ro = { scopes: ["integrations.call:items"], readOnly: true };
  const before = seen.length;
  for (const action of ["create_item", "touch"])
    await assert.rejects(invoke(alice, ref, { integration: "items", action, input: {} }, ro), status(403, /只读/), action);
  assert.equal(seen.length, before, "写操作没有发出请求");
  const r: any = await invoke(alice, ref, { integration: "items", action: "get_item", input: { id: "7" } }, ro);
  assert.equal(r.ok, true);
  assert.equal(last().path, "/v1/items/7");
  // 可写令牌可以调写操作
  assert.equal(((await invoke(alice, ref, { integration: "items", action: "touch", input: {} }, { scopes: ro.scopes, readOnly: false })) as any).ok, true);
  await assert.rejects(invoke(alice, ref, { integration: "items", action: "get_item", input: { id: "7" } }, { scopes: [], readOnly: true }), status(403));
});

test("查看者经应用调写操作 403、不发请求；读操作照常", async () => {
  const viewer = await addMember(ws, "u_iapp_viewer", "viewer");
  await setCredential(viewer, items.id, "user", { token: "viewer-token-789" });
  const ref = await publish("int-viewer", ["integrations.call:items"]);
  await apps.install(viewer, ref as any, {});
  const before = seen.length;
  for (const action of ["create_item", "touch"]) await assert.rejects(invoke(viewer, ref, { integration: "items", action, input: {} }), status(403), action);
  assert.equal(seen.length, before, "写操作没有发出请求");
  const r: any = await invoke(viewer, ref, { integration: "items", action: "get_item", input: { id: "9" } });
  assert.equal(r.ok, true);
  assert.equal(last().auth, "Bearer viewer-token-789");
});

test("写操作必经确认：确认请求带标签、参数与 field；拒绝（不再发）就不执行；确认后执行改过的参数；读操作与 approval:false 的写操作不变", async () => {
  const ref = await publish("int-confirm", ["integrations.call:items"]);
  await apps.install(alice, ref as any, {});
  const before = seen.length;
  const ask: any = await invoke(alice, ref, { integration: "items", action: "create_item", input: { title: "原标题" } }).catch((e: any) => e);
  assert.ok(needsConfirm(ask), String(ask));
  const req = ask.details.confirm;
  assert.match(req.label, /Fake items/);
  assert.match(req.label, /新建条目/);
  assert.deepEqual(req.args, { title: "原标题" }, "确认卡展示的是动作参数");
  assert.equal(req.field, "input");
  // 使用者拒绝：宿主不再发请求，平台没有收到任何东西
  assert.equal(seen.length, before);
  // 使用者在确认卡上改了参数后允许：执行的是改过的
  const ok: any = await invoke(alice, ref, { integration: "items", action: "create_item", input: { title: "改过的标题" } }, undefined, true);
  assert.equal(ok.ok, true);
  assert.deepEqual(JSON.parse(last().body), { title: "改过的标题" });
  // 读操作：不要确认，直接执行
  const r: any = await invoke(alice, ref, { integration: "items", action: "get_item", input: { id: "5" } });
  assert.equal(r.ok, true);
  assert.equal(last().path, "/v1/items/5");
  // 集成作者显式 approval:false 的写操作：与 Agent 一样不要确认
  assert.equal(((await invoke(alice, ref, { integration: "items", action: "touch", input: {} })) as any).ok, true);
  // 经 HTTP：确认请求是 200 { confirm }（不是错误），带 confirmed: true 再发才执行
  const n = seen.length;
  const viaHttp = await http(ALICE, `/apps/${encodeURIComponent(ref)}/invoke`, "POST", { capability: "integrations.call", args: { integration: "items", action: "create_item", input: { title: "经接口" } } });
  assert.equal(viaHttp.status, 200, JSON.stringify(viaHttp.body));
  assert.equal(viaHttp.body.value, undefined);
  assert.deepEqual(viaHttp.body.confirm.args, { title: "经接口" });
  assert.equal(seen.length, n, "没确认不发请求");
  const done = await http(ALICE, `/apps/${encodeURIComponent(ref)}/invoke`, "POST", { capability: "integrations.call", args: { integration: "items", action: "create_item", input: { title: "经接口" } }, confirmed: true });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.value.ok, true);
  assert.deepEqual(JSON.parse(last().body), { title: "经接口" });
});

test("工具后端（可写令牌）：Agent / 界面已确认过这次工具调用，写操作不再要确认；查看者先被 403 拦下、不出确认", async () => {
  const ref = await publish("int-token-confirm", ["integrations.call:items"]);
  await apps.install(alice, ref as any, {});
  const rw = { scopes: ["integrations.call:items"], readOnly: false };
  assert.equal(((await invoke(alice, ref, { integration: "items", action: "create_item", input: { title: "工具里写" } }, rw)) as any).ok, true);
  assert.deepEqual(JSON.parse(last().body), { title: "工具里写" });
  const viewer = await addMember(ws, "u_iapp_viewer2", "viewer");
  await apps.install(viewer, ref as any, {});
  await assert.rejects(invoke(viewer, ref, { integration: "items", action: "create_item", input: {} }), (e: any) => e.status === 403 && e.code !== "confirmation_required");
});

test("审计：写操作的参数经工作空间脱敏器（已知凭据与密钥模式都隐藏）；失败也记；读操作不记", async () => {
  const shared = await makeIntegration("shared-audit", { credentialScope: "workspace" });
  await setCredential(owner, shared.id, "workspace", { token: "ws-shared-secret-token-123" });
  const ref = await publish("int-audit", ["integrations.call:shared-audit"]);
  await apps.install(alice, ref as any, {});
  const count = async () => (await findRows("audit", { workspaceId: ws, target: shared.id })).filter((a: any) => a.action === "integration.call").length;
  const n0 = await count();
  await invoke(alice, ref, { integration: "shared-audit", action: "get_item", input: { id: "1" } });
  assert.equal(await count(), n0, "读操作不记");
  await invoke(alice, ref, { integration: "shared-audit", action: "create_item", input: { title: "带上 ws-shared-secret-token-123 和 sk-abcdefghijklmnop0123" } }, undefined, true);
  const rows = (await findRows("audit", { workspaceId: ws, target: shared.id })).filter((a: any) => a.action === "integration.call");
  assert.equal(rows.length, n0 + 1);
  const row = rows.find((a: any) => JSON.parse(a.detail).action === "create_item")!;
  const d = JSON.parse(row.detail);
  assert.equal(d.action, "create_item");
  assert.equal(d.via, "app");
  assert.equal(d.app, ref);
  assert.equal(d.ok, true);
  assert.doesNotMatch(row.detail, /ws-shared-secret-token-123/);
  assert.doesNotMatch(row.detail, /sk-abcdefghijklmnop0123/);
  assert.match(d.input.title, /\[已隐藏\]/);

  // 调用失败（没连接）：同样记一条，ok:false 带原因
  const lonely = await makeIntegration("audit-fail");
  const ref2 = await publish("int-audit-fail", ["integrations.call:audit-fail"]);
  await apps.install(alice, ref2 as any, {});
  await assert.rejects(invoke(alice, ref2, { integration: "audit-fail", action: "create_item", input: { title: "x" } }, undefined, true), (e: any) => e.status === 409);
  const failed = (await findRows("audit", { workspaceId: ws, target: lonely.id })).filter((a: any) => a.action === "integration.call");
  assert.equal(failed.length, 1);
  const fd = JSON.parse(failed[0].detail);
  assert.equal(fd.ok, false);
  assert.equal(fd.status, null);
  assert.equal(fd.code, "integration_not_connected");
  assert.equal(fd.via, "app");
});

test("写动作声明了预览：确认请求带与 Agent 确认卡同一套预览（可编辑字段、影响面里读操作查到的数）", async () => {
  const withPreview = actions.map((a) =>
    a.name === "create_item"
      ? { ...a, preview: { component: "email", fields: { subject: "/title" }, lookups: [{ id: "cur", action: "get_item", input: { id: "/title" } }], impact: [{ label: "当前", value: "lookup:cur#/path", format: "text" }], editable: ["/title"] } }
      : a,
  );
  await makeIntegration("previewed", { auth: { type: "none" }, actions: withPreview });
  const ref = await publish("int-preview", ["integrations.call:previewed"]);
  await apps.install(alice, ref as any, {});
  const ask: any = await invoke(alice, ref, { integration: "previewed", action: "create_item", input: { title: "t1" } }).catch((e: any) => e);
  assert.ok(needsConfirm(ask), String(ask));
  const p = ask.details.confirm.preview;
  assert.equal(p.component, "email");
  assert.deepEqual(p.editable, ["/title"]);
  assert.equal(p.impact[0].value, "/v1/items/t1", "影响面用读操作查到的数");
});
