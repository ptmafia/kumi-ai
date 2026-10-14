/**
 * 应用设置（#/apps/<ref>/settings，docs/APPS.md「应用设置」）的后端：基本信息（图标三种方式、名称、一句话介绍）、谁能用、
 * 它能做什么（每人允许 / 撤回）、版本（回到某一版）、停用与重新启用、删除。每项：成功、权限不足、无效输入、重复 / 并发提交、审计。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { deflateSync, crc32 } from "node:zlib";
import { unlinkSync } from "node:fs";
import { join } from "node:path";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, updateRows } from "./helpers/db.ts";

await setupTestDb("app-settings");
await import("../server/assets/hooks");
const { startAppsPlatform, addMember, publishTestApp } = await import("./helpers/apps.ts");
const platform = await startAppsPlatform();
const { handleApi } = await import("../server/api.ts");
const server: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (server.address() as any).port;
const { resource, sha } = await import("../server/store");
const { repo } = await import("../server/db/data-source.ts");
const { Audit, AppInstalls, AssetTables, Notifications } = await import("../server/db/entities.ts");
const { pinnedApps } = await import("../server/engine/apps/installs");
const { appIconDataUrl } = await import("../shared/app-icon-custom.ts");
import type { Context } from "../server/store";

after(async () => {
  server.closeAllConnections();
  server.close();
  await platform.close();
  await teardownTestDb();
});

const ws = "ws_app_settings";
await seedWorkspace({ workspaceId: ws, userId: "u_set_owner", name: "Settings" });
const owner: Context = { workspaceId: ws, userId: "u_set_owner", role: "owner" };
const member = await addMember(ws, "u_set_member", "editor");
await addMember(ws, "u_set_other", "editor");
await addMember(ws, "u_set_viewer", "viewer");
await updateRows("workspaces", { id: ws }, { settings: JSON.stringify({ publish: { enabled: true } }) });
const cookieOf = async (userId: string) => {
  const token = `tok_${userId}`;
  await insertRow("auth_sessions", { token: sha(token), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=${token}`;
};
const OWNER = await cookieOf("u_set_owner");
const MEMBER = await cookieOf("u_set_member");
const OTHER = await cookieOf("u_set_other");
const VIEWER = await cookieOf("u_set_viewer");
const call = async (cookie: string, path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, { method, headers: { cookie, "x-workspace-id": ws, "content-type": "application/json", origin: base }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const audits = async (action: string) => (await repo(Audit).find({ where: { workspaceId: ws, action } })).map((r) => ({ target: r.target, detail: JSON.parse(r.detail) }));

// ---- 图片样本 ----
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td) >>> 0);
  return Buffer.concat([len, td, crc]);
}
function png(w: number, h: number, extra: Buffer[] = []): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h, 0x7f);
  for (let y = 0; y < h; y++) raw[y * (w * 3 + 1)] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), ...extra, chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const dataUrl = (mime: string, b: Buffer) => `data:${mime};base64,${b.toString("base64")}`;
function jpeg(w: number, h: number): Buffer {
  const seg = (m: number, body: Buffer) => {
    const head = Buffer.from([0xff, m, 0, 0]);
    head.writeUInt16BE(body.length + 2, 2);
    return Buffer.concat([head, body]);
  };
  const sof = Buffer.alloc(15);
  sof[0] = 8;
  sof.writeUInt16BE(h, 1);
  sof.writeUInt16BE(w, 3);
  sof[5] = 3;
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    seg(0xe0, Buffer.from("JFIF\0\x01\x01\0\0\x01\0\x01\0\0", "latin1")),
    seg(0xe1, Buffer.from("Exif\0\0GPS-SECRET-LOCATION", "latin1")),
    seg(0xfe, Buffer.from("comment <script>", "latin1")),
    seg(0xc0, sof),
    seg(0xda, Buffer.from([1, 1, 0, 0, 0x3f, 0])),
    Buffer.from([0x12, 0x34, 0x56]),
    Buffer.from([0xff, 0xd9]),
    Buffer.from("TRAILING-PAYLOAD", "latin1"),
  ]);
}

let appId = "";
let ref = "";
let ownerAppUrl = "";

test("准备：作者发布应用（带 data.user 权限与一张表），成员安装并固定", async () => {
  const app = await publishTestApp(owner, "event-signup", { permissions: ["data.user"], description: "报名登记", tables: [{ name: "rows", scope: "user", columns: [{ name: "text", type: "text" }] }] } as any, "<h1>v1</h1>");
  appId = app.id;
  ref = `res:${appId}`;
  ownerAppUrl = app.data.url;
  await publishTestApp(owner, "event-signup", undefined, "<h1>v2</h1>");
  const s = await call(OWNER, `/apps/${ref}/settings`);
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.equal(s.body.canManage, true);
  assert.equal(s.body.access.mode, "private");
  assert.equal(s.body.disabled, false);
  assert.equal(s.body.detail.version, 2);
});

test("基本信息 · 改名：名称、侧边栏、探索应用同步；地址、脚本、版本、数据、别人的安装与固定都不变；审计记下改了什么", async () => {
  // 先分享给工作空间，成员装上并固定
  assert.equal((await call(OWNER, `/apps/${ref}/settings`, "PATCH", { access: { mode: "workspace" } })).status, 200);
  assert.equal((await call(MEMBER, `/apps/${ref}/install`, "POST", { pinned: true })).status, 200);
  const before = await resource(owner, appId, "artifact");
  const instBefore = await repo(AppInstalls).findOneBy({ workspaceId: ws, userId: member.userId, appRef: ref });
  const tablesBefore = await repo(AssetTables).count({ where: { workspaceId: ws, appRef: ref } });
  const r = await call(OWNER, `/apps/${ref}/settings`, "PATCH", { name: "活动报名登记" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.detail.name, "活动报名登记");
  const after = await resource(owner, appId, "artifact");
  assert.equal(after.name, "活动报名登记");
  assert.equal(after.data.url, before.data.url, "访问地址不变");
  assert.equal(after.data.scriptName, before.data.scriptName);
  assert.equal(after.data.nameKey, before.data.nameKey, "地址标识不变");
  assert.equal(after.data.version, before.data.version, "改名不产生新版本");
  assert.equal(after.data.manifest.name, "活动报名登记");
  const instAfter = await repo(AppInstalls).findOneBy({ workspaceId: ws, userId: member.userId, appRef: ref });
  assert.deepEqual({ pinned: instAfter!.pinned, position: instAfter!.position, granted: instAfter!.grantedScopes }, { pinned: instBefore!.pinned, position: instBefore!.position, granted: instBefore!.grantedScopes });
  assert.equal(await repo(AssetTables).count({ where: { workspaceId: ws, appRef: ref } }), tablesBefore, "数据表还在");
  assert.equal(platform.fake.fetchApp(after.data.scriptName, "/")!.status, 200, "线上照常可用");
  assert.equal((await pinnedApps(member)).find((p) => p.ref === ref)?.name, "活动报名登记", "成员侧边栏同步");
  assert.equal((await call(MEMBER, "/apps")).body.find((a: any) => a.ref === ref)?.name, "活动报名登记", "探索应用同步");
  const log = (await audits("app.settings")).at(-1)!;
  assert.equal(log.target, ref);
  assert.deepEqual(log.detail.name, { from: "event-signup", to: "活动报名登记" });
});

test("基本信息 · 名称校验：空、只有空白、过长、带换行都拒绝；和别的应用重名允许（与发布时同一规则：只提醒不拦）", async () => {
  for (const name of ["", "   ", "x".repeat(81), "两行\n名字"]) assert.equal((await call(OWNER, `/apps/${ref}/settings`, "PATCH", { name })).status, 400, JSON.stringify(name));
  await publishTestApp(owner, "other-app");
  const dup = await call(OWNER, `/apps/${ref}/settings`, "PATCH", { name: "other-app" });
  assert.equal(dup.status, 200);
  assert.equal((await call(OWNER, `/apps/${ref}/settings`, "PATCH", { name: "活动报名登记" })).status, 200);
});

test("基本信息 · 一句话介绍：改了在探索应用显示；之后发布新版本不被 kumi-app.json 的 description 覆盖；过长拒绝", async () => {
  const r = await call(OWNER, `/apps/${ref}/settings`, "PATCH", { description: "报名、签到\n一张表搞定" });
  assert.equal(r.status, 200);
  assert.equal(r.body.detail.description, "报名、签到 一张表搞定", "换行并成空格");
  assert.equal((await call(MEMBER, "/apps")).body.find((a: any) => a.ref === ref)?.description, "报名、签到 一张表搞定");
  await publishTestApp(owner, "event-signup", { permissions: ["data.user"], description: "项目里写的旧介绍", tables: [{ name: "rows", scope: "user", columns: [{ name: "text", type: "text" }] }] } as any, "<h1>v3</h1>");
  const d = (await call(MEMBER, `/apps/${ref}`)).body;
  assert.equal(d.version, 3);
  assert.equal(d.description, "报名、签到 一张表搞定", "新版本保留设置里改的介绍");
  assert.equal(d.name, "活动报名登记", "新版本保留改过的名字");
  assert.equal((await call(OWNER, `/apps/${ref}/settings`, "PATCH", { description: "长".repeat(201) })).status, 400);
});

test("基本信息 · 图标（内置图标 + 颜色）：写成 SVG data URL，侧边栏、探索应用、详情都用它；发布新版本、回滚都保留", async () => {
  const icon = { kind: "glyph", glyph: "megaphone", color: "#0f766e" };
  const r = await call(OWNER, `/apps/${ref}/settings`, "PATCH", { icon });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.icon, icon);
  const expected = appIconDataUrl(icon as any);
  assert.equal(r.body.detail.iconUrl, expected);
  assert.match(Buffer.from(expected.split(",")[1], "base64").toString(), /<svg[^>]*><rect[^>]*fill="#0f766e"/);
  assert.equal((await pinnedApps(member)).find((p) => p.ref === ref)?.iconUrl, expected, "侧边栏");
  assert.equal((await call(MEMBER, "/apps")).body.find((a: any) => a.ref === ref)?.iconUrl, expected, "探索应用");
  await publishTestApp(owner, "event-signup", undefined, "<h1>v4</h1>");
  assert.equal((await call(MEMBER, `/apps/${ref}`)).body.iconUrl, expected, "新版本保留");
  const rb = await call(OWNER, `/apps/${ref}/rollback`, "POST", { version: 1, from: 4 });
  assert.equal(rb.status, 200, JSON.stringify(rb.body));
  assert.equal(rb.body.iconUrl, expected, "回滚保留");
  const log = (await audits("app.settings")).at(-1)!;
  assert.equal(log.detail.icon, "glyph");
});

test("基本信息 · 图标（表情 + 颜色）：只收名单里的表情与颜色；不认识的图标名、颜色、表情一律 400", async () => {
  const ok = await call(OWNER, `/apps/${ref}/settings`, "PATCH", { icon: { kind: "emoji", emoji: "🎯", color: "#be185d" } });
  assert.equal(ok.status, 200);
  assert.match(Buffer.from(ok.body.detail.iconUrl.split(",")[1], "base64").toString(), /🎯/);
  for (const icon of [
    { kind: "glyph", glyph: "not-a-glyph", color: "#0f766e" },
    { kind: "glyph", glyph: "megaphone", color: "#ff0000" },
    { kind: "glyph", glyph: "megaphone", color: "red\"/><script>" },
    { kind: "emoji", emoji: "<b>", color: "#0f766e" },
    { kind: "emoji", emoji: "A", color: "#0f766e" },
  ])
    assert.equal((await call(OWNER, `/apps/${ref}/settings`, "PATCH", { icon })).status, 400, JSON.stringify(icon));
});

test("基本信息 · 图标（上传图片）：PNG 去掉文本块后存；JPEG 去掉 EXIF、注释与尾部附加数据；SVG、伪装类型、GIF、太大、太小、损坏都拒绝", async () => {
  const withText = png(64, 64, [chunk("tEXt", Buffer.from("Comment\0<script>alert(1)</script>", "latin1"))]);
  const r = await call(OWNER, `/apps/${ref}/settings`, "PATCH", { icon: { kind: "image", data: dataUrl("image/png", withText) } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.icon, { kind: "image" });
  const stored = Buffer.from(r.body.detail.iconUrl.split(",")[1], "base64");
  assert.match(r.body.detail.iconUrl, /^data:image\/png;base64,/);
  assert.ok(!stored.includes(Buffer.from("<script>")), "文本块被去掉");
  assert.ok(stored.includes(Buffer.from("IDAT")));
  const j = await call(OWNER, `/apps/${ref}/settings`, "PATCH", { icon: { kind: "image", data: dataUrl("image/jpeg", jpeg(128, 96)) } });
  assert.equal(j.status, 200, JSON.stringify(j.body));
  const jb = Buffer.from(j.body.detail.iconUrl.split(",")[1], "base64");
  assert.ok(!jb.includes(Buffer.from("GPS-SECRET")) && !jb.includes(Buffer.from("<script>")) && !jb.includes(Buffer.from("TRAILING")), "EXIF、注释、尾部数据被去掉");
  assert.ok(jb.includes(Buffer.from("JFIF")));
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  const rejects: [string, string][] = [
    [dataUrl("image/svg+xml", svg), "SVG"],
    [dataUrl("image/png", svg), "SVG"],
    [dataUrl("image/png", jpeg(64, 64)), "不一致"],
    [dataUrl("image/gif", Buffer.from("GIF89a\x01\0\x01\0\0\0\0;", "latin1")), "PNG、JPEG、WebP"],
    [dataUrl("image/png", png(8, 8)), "太小"],
    [dataUrl("image/png", png(2000, 20)), "太大"],
    [dataUrl("image/png", Buffer.concat([png(64, 64).subarray(0, 40)])), "损坏"],
    [dataUrl("image/png", Buffer.alloc(50_000, 1)), "太大"],
    ["https://evil.example/x.png", "data URL"],
  ];
  for (const [data, why] of rejects) {
    const x = await call(OWNER, `/apps/${ref}/settings`, "PATCH", { icon: { kind: "image", data } });
    assert.equal(x.status, 400, why);
    assert.match(x.body.error, new RegExp(why), x.body.error);
  }
  // 恢复成应用自带的（这个应用没有自带图标 → 首字）
  const reset = await call(OWNER, `/apps/${ref}/settings`, "PATCH", { icon: null });
  assert.equal(reset.status, 200);
  assert.equal(reset.body.icon, null);
  assert.equal(reset.body.detail.iconUrl, undefined);
  assert.equal((await audits("app.settings")).at(-1)!.detail.icon, "default");
});

test("谁能用：仅自己 → 成员看不到、打不开；指定的人 → 只有选中的人能打开；工作空间所有人 → 出现在探索应用，可以通知成员", async () => {
  const priv = await call(OWNER, `/apps/${ref}/settings`, "PATCH", { access: { mode: "private" } });
  assert.equal(priv.status, 200);
  assert.equal(priv.body.access.mode, "private");
  assert.equal((await call(OTHER, `/apps/${ref}`)).status, 404, "没装过的成员打不开");
  const m = (await call(MEMBER, `/apps/${ref}`)).body;
  assert.equal(m.available, false, "装过的成员看到「已不再分享」");
  assert.ok(!(await call(OTHER, "/apps")).body.some((a: any) => a.ref === ref), "探索应用里不再出现");

  const people = await call(OWNER, `/apps/${ref}/settings`, "PATCH", { access: { mode: "people", userIds: ["u_set_member"] } });
  assert.equal(people.status, 200, JSON.stringify(people.body));
  assert.equal(people.body.access.mode, "people");
  assert.deepEqual(people.body.access.people.map((p: any) => [p.userId, p.permission]), [["u_set_member", "view"]]);
  assert.equal((await call(MEMBER, `/apps/${ref}`)).body.available, true, "选中的人能打开");
  assert.equal((await call(OTHER, `/apps/${ref}`)).status, 404, "没选中的人打不开");
  const seen = (await call(MEMBER, `/apps/${ref}/settings`)).body;
  assert.equal(seen.canManage, false);
  assert.equal(seen.access.mode, "people");
  assert.deepEqual(seen.access.people, [], "不是作者看不到授权给了谁");

  const before = await repo(Notifications).count({ where: { workspaceId: ws, kind: "share" } });
  const all = await call(OWNER, `/apps/${ref}/settings`, "PATCH", { access: { mode: "workspace", notifyMembers: true } });
  assert.equal(all.status, 200);
  assert.equal(all.body.access.mode, "workspace");
  assert.equal(all.body.access.people.length, 1, "改成所有人时已有的单独授权保留");
  assert.ok((await repo(Notifications).count({ where: { workspaceId: ws, kind: "share" } })) >= before + 3, "通知了其他成员");
  assert.equal((await call(OTHER, `/apps/${ref}`)).status, 200);
  assert.ok((await call(OTHER, "/apps")).body.some((a: any) => a.ref === ref), "探索应用里出现");
  const log = (await audits("app.settings")).at(-1)!;
  assert.deepEqual(log.detail.access, { from: "people", to: "workspace" });
});

test("谁能用 · 无效输入：指定的人为空、不是本空间成员 → 400", async () => {
  assert.equal((await call(OWNER, `/apps/${ref}/settings`, "PATCH", { access: { mode: "people", userIds: [] } })).status, 400);
  assert.equal((await call(OWNER, `/apps/${ref}/settings`, "PATCH", { access: { mode: "people", userIds: ["u_set_owner"] } })).status, 400, "只选了作者自己等于没选");
  assert.equal((await call(OWNER, `/apps/${ref}/settings`, "PATCH", { access: { mode: "people", userIds: ["u_nobody"] } })).status, 400);
  assert.equal((await call(OWNER, `/apps/${ref}/settings`, "PATCH", { access: { mode: "everyone" } })).status, 400);
});

test("越权：成员（哪怕被授予「可以修改」）、查看者都不能改名、换图标、改谁能用、停用；商店标识 400；没登录 401", async () => {
  await call(OWNER, `/assets/${appId}/sharing`, "PUT", { visibility: "view", grants: [{ userId: "u_set_member", permission: "edit" }] });
  const before = await resource(owner, appId, "artifact");
  for (const [cookie, who] of [
    [MEMBER, "有编辑权限的成员"],
    [OTHER, "普通成员"],
    [VIEWER, "查看者"],
  ] as const) {
    for (const body of [{ name: "被改了" }, { icon: { kind: "glyph", glyph: "star", color: "#3b5bdb" } }, { access: { mode: "private" } }, { description: "x" }]) {
      const r = await call(cookie, `/apps/${ref}/settings`, "PATCH", body);
      assert.equal(r.status, 403, `${who} ${JSON.stringify(body)} → ${r.status}`);
    }
    assert.equal((await call(cookie, `/apps/${ref}/disable`, "POST", {})).status, 403, who);
    assert.equal((await call(cookie, `/assets/${appId}`, "DELETE")).status, 403, who);
  }
  const after = await resource(owner, appId, "artifact");
  assert.equal(after.name, before.name);
  assert.equal(after.visibility, before.visibility);
  assert.equal((await call(OWNER, `/apps/store:abc/settings`, "PATCH", { name: "x" })).status, 400);
  const anon = await fetch(base + `/api/apps/${ref}/settings`, { headers: { "x-workspace-id": ws } });
  assert.equal(anon.status, 401);
});

test("并发与重复提交：同样的内容再交一次是空操作（不写、不记审计）；带着过期的 baseUpdatedAt 改别的 → 409，不覆盖", async () => {
  const s = (await call(OWNER, `/apps/${ref}/settings`)).body;
  const n = (await audits("app.settings")).length;
  const first = await call(OWNER, `/apps/${ref}/settings`, "PATCH", { baseUpdatedAt: s.updatedAt, name: "报名表 A" });
  assert.equal(first.status, 200);
  const dup = await call(OWNER, `/apps/${ref}/settings`, "PATCH", { baseUpdatedAt: s.updatedAt, name: "报名表 A" });
  assert.equal(dup.status, 200, "双击保存：第二次内容相同，直接成功");
  assert.equal((await audits("app.settings")).length, n + 1, "只记了一次");
  const stale = await call(OWNER, `/apps/${ref}/settings`, "PATCH", { baseUpdatedAt: s.updatedAt, name: "报名表 B" });
  assert.equal(stale.status, 409, "另一个窗口用旧数据保存 → 409");
  assert.equal((await resource(owner, appId, "artifact")).name, "报名表 A");
  // 两个窗口同时用同一个 baseUpdatedAt 保存不同的名字：只有一个成功
  const cur = (await call(OWNER, `/apps/${ref}/settings`)).body.updatedAt;
  const both = await Promise.all([
    call(OWNER, `/apps/${ref}/settings`, "PATCH", { baseUpdatedAt: cur, name: "窗口一" }),
    call(OWNER, `/apps/${ref}/settings`, "PATCH", { baseUpdatedAt: cur, name: "窗口二" }),
  ]);
  assert.deepEqual(both.map((b) => b.status).sort(), [200, 409]);
});

test("它能做什么：使用者撤回 data.user 后应用调用被拒（permission_denied），重新允许后恢复；允许 / 撤回都记审计", async () => {
  const inv = () => call(MEMBER, `/apps/${ref}/invoke`, "POST", { capability: "data.get", args: { scope: "user", key: "draft" } });
  const first = await inv();
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const rv = await call(MEMBER, `/apps/${ref}/install`, "PATCH", { revoke: ["data.user"] });
  assert.equal(rv.status, 200);
  assert.ok(rv.body.revokedScopes.includes("data.user"));
  const denied = await inv();
  assert.equal(denied.status, 403);
  assert.equal(denied.body.code, "permission_denied");
  assert.deepEqual((await audits("app.permission.revoke")).at(-1), { target: ref, detail: { scopes: ["data.user"] } });
  const gr = await call(MEMBER, `/apps/${ref}/install`, "PATCH", { grant: ["data.user"] });
  assert.equal(gr.status, 200);
  assert.equal((await inv()).status, 200);
  assert.deepEqual((await audits("app.permission.grant")).at(-1), { target: ref, detail: { scopes: ["data.user"] } });
  // 撤回只影响自己：作者照常能用
  assert.equal((await call(OWNER, `/apps/${ref}/install`, "POST", {})).status, 200);
  await call(MEMBER, `/apps/${ref}/install`, "PATCH", { revoke: ["data.user"] });
  assert.equal((await call(OWNER, `/apps/${ref}/invoke`, "POST", { capability: "data.get", args: { scope: "user", key: "draft" } })).status, 200);
  await call(MEMBER, `/apps/${ref}/install`, "PATCH", { grant: ["data.user"] });
});

test("版本：列表带改动说明与能否回到；回到某一版 = 用那一版的构建产物发布成新版本，打开的是旧内容；重复提交 409；构建产物被清掉的版本不能回到", async () => {
  const list = (await call(OWNER, `/apps/${ref}/versions`)).body;
  assert.ok(list.every((v: any) => v.restorable === true));
  const cur = list.find((v: any) => v.current).version;
  const r = await call(OWNER, `/apps/${ref}/rollback`, "POST", { version: 2, from: cur });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.version, cur + 1);
  const a = await resource(owner, appId, "artifact");
  assert.match(platform.fake.fetchApp(a.data.scriptName, "/")!.body, /v2/, "线上是 v2 的内容");
  assert.equal(a.data.url, ownerAppUrl, "地址不变");
  const again = await call(OWNER, `/apps/${ref}/rollback`, "POST", { version: 2, from: cur });
  assert.equal(again.status, 409, "双击：第二次带的还是旧的当前版本");
  assert.equal((await resource(owner, appId, "artifact")).data.version, cur + 1, "没有多出一版");
  assert.equal((await call(OTHER, `/apps/${ref}/rollback`, "POST", { version: 1 })).status, 403, "只能使用的人不能回到旧版本");
  // 构建产物被清掉
  const v1 = a.data.history!.find((h: any) => h.version === 1)!;
  const { dataDir } = await import("../server/store");
  unlinkSync(join(dataDir, "artifacts", ws, v1.bundleSha));
  const after = (await call(OWNER, `/apps/${ref}/versions`)).body;
  assert.equal(after.find((v: any) => v.version === 1).restorable, false);
  const gone = await call(OWNER, `/apps/${ref}/rollback`, "POST", { version: 1, from: cur + 1 });
  assert.equal(gone.status, 404);
  assert.equal((await audits("app.rollback")).filter((x) => x.target === ref).length >= 2, true);
});

test("停用与重新启用：停用后地址打不开、成员看到已停用，数据与安装都在；重新启用回到原地址的当前版本，不产生新版本；重复提交是空操作；记审计", async () => {
  const before = await resource(owner, appId, "artifact");
  const d = await call(OWNER, `/apps/${ref}/disable`, "POST", {});
  assert.equal(d.status, 200, JSON.stringify(d.body));
  assert.equal(d.body.disabled, true);
  assert.equal(platform.fake.fetchApp(before.data.scriptName, "/")!.status, 410);
  assert.equal((await call(MEMBER, `/apps/${ref}`)).body.available, false);
  assert.ok(await repo(AppInstalls).findOneBy({ workspaceId: ws, userId: member.userId, appRef: ref }), "安装还在");
  assert.equal((await call(OWNER, `/apps/${ref}/disable`, "POST", {})).status, 200, "已停用时再停用：空操作");
  assert.equal((await audits("app.disable")).filter((x) => x.target === ref).length, 1);
  // 停用期间设置页照样能打开、能改名
  assert.equal((await call(OWNER, `/apps/${ref}/settings`)).body.disabled, true);
  const e = await call(OWNER, `/apps/${ref}/enable`, "POST", {});
  assert.equal(e.status, 200, JSON.stringify(e.body));
  assert.equal(e.body.disabled, false);
  const now = await resource(owner, appId, "artifact");
  assert.equal(now.data.version, before.data.version, "不产生新版本");
  assert.equal(now.data.url, before.data.url);
  const live = platform.fake.fetchApp(now.data.scriptName, "/")!;
  assert.equal(live.status, 200);
  assert.match(live.body, /v2/, "回到当前版本的内容");
  assert.equal((await call(MEMBER, `/apps/${ref}`)).body.available, true);
  assert.equal((await call(OWNER, `/apps/${ref}/enable`, "POST", {})).status, 200);
  assert.equal((await audits("app.enable")).filter((x) => x.target === ref).length, 1);
  assert.equal((await call(MEMBER, `/apps/${ref}/enable`, "POST", {})).status, 403);
});

test("删除：只有作者；删掉所有人的安装、应用数据与线上地址；之后 404", async () => {
  const a = await resource(owner, appId, "artifact");
  assert.ok((await repo(AssetTables).count({ where: { workspaceId: ws, appRef: ref } })) > 0);
  const r = await call(OWNER, `/assets/${appId}`, "DELETE");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(await repo(AppInstalls).count({ where: { workspaceId: ws, appRef: ref } }), 0);
  assert.equal(await repo(AssetTables).count({ where: { workspaceId: ws, appRef: ref } }), 0);
  assert.equal(platform.fake.fetchApp(a.data.scriptName, "/")!.status, 410);
  assert.equal((await call(OWNER, `/apps/${ref}/settings`)).status, 404);
  assert.equal((await call(OWNER, `/assets/${appId}`, "DELETE")).status, 404, "重复删除 404");
  assert.equal((await audits("asset.purge")).filter((x) => x.target === appId).length, 1);
});
