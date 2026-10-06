/** 应用商店（spec 2026-10-06 §7）：平台管理员上架快照、跨空间安装与隔离、下架。 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";

process.env.PLATFORM_ADMIN_USER_IDS = "u_store_admin, u_someone_else";
await setupTestDb("apps-store");
const { startAppsPlatform, addMember, addAgent, publishTestApp } = await import("./helpers/apps.ts");
const platform = await startAppsPlatform();
after(async () => {
  await platform.close();
  await teardownTestDb();
});
const { repo } = await import("../server/db/data-source.ts");
const { Users } = await import("../server/db/entities.ts");
const store = await import("../server/studio/apps/store");
const apps = await import("../server/studio/apps/installs");
const { invokeCapability } = await import("../server/studio/apps/capabilities");

// 空间 A：作者 + 平台管理员（成员）；空间 B：另一个团队
const { ctx: author } = await seedWorkspace({ workspaceId: "ws_store_a", userId: "u_store_author", name: "A" });
const admin = await addMember("ws_store_a", "u_store_admin", "editor");
await repo(Users).update({ id: "u_store_admin" }, { email: "admin@example.com" });
const { ctx: other } = await seedWorkspace({ workspaceId: "ws_store_b", userId: "u_store_b", name: "B" });
const agentB = await addAgent(other, "B 的助手");

const manifest = { agents: { writer: { description: "写手" } }, permissions: ["data.user", "data.shared", "agents.chat:writer"] };
async function sharedApp(name: string, html = `<h1>${name} v1</h1>`) {
  const app = await publishTestApp(author, name, manifest, html);
  await apps.setVisibility(author, apps.refOf(app.id), "workspace");
  return app;
}

test("平台管理员按用户 ID 识别（审查 I1：Studio 不验证邮箱，按邮箱识别可被抢注冒充）；非管理员不能上架", async () => {
  assert.equal(await store.isPlatformAdmin("u_store_admin"), true);
  assert.equal(await store.isPlatformAdmin("u_store_author"), false);
  process.env.PLATFORM_ADMIN_EMAILS = "u_store_author@example.com";
  assert.equal(await store.isPlatformAdmin("u_store_author"), false, "邮箱配置不再生效");
  delete process.env.PLATFORM_ADMIN_EMAILS;
  const app = await sharedApp("not-admin");
  await assert.rejects(store.createListing(author, apps.refOf(app.id)), (e: any) => e.status === 403);
});

test("上架 = 快照：生成独立的 s- 脚本；源应用之后更新不影响商店，更新上架版本后才变；删除源应用后商店照常", async () => {
  const app = await sharedApp("snap", "<h1>snap v1</h1>");
  const listing = await store.createListing(admin, apps.refOf(app.id));
  assert.match(listing.scriptName, /^s-[a-z0-9]+$/);
  assert.equal(listing.status, "listed");
  assert.equal(listing.sourceVersion, 1);
  assert.equal(platform.fake.fetchApp(listing.scriptName, "/")!.body, "<h1>snap v1</h1>");
  await assert.rejects(store.createListing(admin, apps.refOf(app.id)), (e: any) => e.status === 409, "同一个应用不重复上架");

  await publishTestApp(author, "snap", manifest, "<h1>snap v2</h1>");
  assert.equal(platform.fake.fetchApp(listing.scriptName, "/")!.body, "<h1>snap v1</h1>", "创建者更新不影响商店版本");
  const updated = await store.updateListing(admin, listing.id);
  assert.equal(updated.sourceVersion, 2);
  assert.equal(platform.fake.fetchApp(listing.scriptName, "/")!.body, "<h1>snap v2</h1>");

  const { repo: r } = await import("../server/db/data-source.ts");
  const { Resources } = await import("../server/db/entities.ts");
  await r(Resources).delete({ id: app.id });
  assert.equal((await store.getListing(listing.id)).status, "listed");
  assert.equal(platform.fake.fetchApp(listing.scriptName, "/")!.status, 200);
  await assert.rejects(store.updateListing(admin, listing.id), (e: any) => e.status === 404 && /源应用/.test(e.message));
});

test("下架：商店脚本变墓碑；重新上架从快照恢复；普通用户只看得到上架中的", async () => {
  const app = await sharedApp("delist-me");
  const listing = await store.createListing(admin, apps.refOf(app.id));
  await assert.rejects(store.delistListing(author, listing.id), (e: any) => e.status === 403);
  await store.delistListing(admin, listing.id);
  assert.equal(platform.fake.fetchApp(listing.scriptName, "/")!.status, 410);
  assert.ok(!(await store.listStore({})).some((l) => l.id === listing.id));
  assert.ok((await store.listStore({ includeDelisted: true })).some((l) => l.id === listing.id));
  await store.relistListing(admin, listing.id);
  assert.equal(platform.fake.fetchApp(listing.scriptName, "/")!.status, 200);
});

test("跨空间安装：B 从商店安装到自己的空间；数据与 A 的安装隔离；agents.chat 用 B 自己绑定的 Agent", async () => {
  const app = await sharedApp("cross");
  const listing = await store.createListing(admin, apps.refOf(app.id));
  const ref = apps.parseAppRef(`store:${listing.id}`);
  const inB = (await apps.catalog(other)).find((x) => x.ref === ref);
  assert.ok(inB, "商店应用对其他空间可见");
  assert.equal(inB!.source, "store");
  await apps.install(other, ref, { agentBindings: { writer: agentB } });
  await apps.install(author, ref, {});
  await invokeCapability(other, ref, "data.set", { scope: "shared", key: "k", value: "B 的" }, () => {});
  await invokeCapability(author, ref, "data.set", { scope: "shared", key: "k", value: "A 的" }, () => {});
  assert.equal(await invokeCapability(other, ref, "data.get", { scope: "shared", key: "k" }, () => {}), "B 的");
  assert.equal(await invokeCapability(author, ref, "data.get", { scope: "shared", key: "k" }, () => {}), "A 的");
  const chat: any = await invokeCapability(other, ref, "agents.chat", { slot: "writer", input: "你好" }, () => {});
  const { findRow } = await import("./helpers/db.ts");
  const s = await findRow("sessions", { id: chat.sessionId });
  assert.equal(s.workspaceId, "ws_store_b");
  assert.equal(s.agentId, agentB);
  assert.equal((await apps.catalog(other)).find((x) => x.ref === ref)!.installs, 2, "安装数跨空间计数");
});

test("下架后安装者调用被拒「已下架」，安装与数据保留；重新上架恢复", async () => {
  const app = await sharedApp("delisted-use");
  const listing = await store.createListing(admin, apps.refOf(app.id));
  const ref = apps.parseAppRef(`store:${listing.id}`);
  await apps.install(other, ref, { agentBindings: { writer: agentB } });
  await store.delistListing(admin, listing.id);
  await assert.rejects(invokeCapability(other, ref, "data.get", { scope: "user", key: "x" }, () => {}), (e: any) => e.status === 403 && /下架/.test(e.message));
  assert.equal((await apps.getInstall(other, ref)).installed, true);
  await store.relistListing(admin, listing.id);
  assert.equal(await invokeCapability(other, ref, "data.get", { scope: "user", key: "x" }, () => {}), null);
});

test("带工具的应用上架：商店快照同样带上 tools.js 与包装器（阶段 3 Review Focus 5）", async () => {
  const { publishFilesAsApp } = await import("../server/studio/cloudflare-publish");
  const { platformPublishConfig } = await import("../server/studio/cloudflare-platform");
  const { parseManifest } = await import("../server/studio/apps/manifest");
  const tools = "export default { async hi() { return 'hi'; } };";
  const m = parseManifest({ manifestVersion: 1, name: "带工具上架", tools: [{ name: "hi", description: "打招呼", parameters: { type: "object" }, effect: "read" }] });
  const app = await publishFilesAsApp(author, platformPublishConfig()!, "store-tools", { "/index.html": Buffer.from("<h1/>"), "/.studio/tools.js": Buffer.from(tools) }, { manifest: m });
  await apps.setVisibility(author, apps.refOf(app.id), "workspace");
  const listing = await store.createListing(admin, apps.refOf(app.id));
  const s = platform.fake.scripts.get(listing.scriptName)!;
  assert.equal(s.modules["tools.js"], tools);
  assert.match(s.modules["worker.js"], /import tools from "\.\/tools\.js"/);
  await store.delistListing(admin, listing.id);
  await store.relistListing(admin, listing.id);
  assert.equal(platform.fake.scripts.get(listing.scriptName)!.modules["tools.js"], tools, "重新上架从快照恢复，同样带工具");
});

test("审查 M5：源应用下线或取消分享后，不能再更新上架版本", async () => {
  const app = await sharedApp("source-gone");
  const listing = await store.createListing(admin, apps.refOf(app.id));
  await apps.setVisibility(author, apps.refOf(app.id), "private");
  await assert.rejects(store.updateListing(admin, listing.id), (e: any) => e.status === 400 && /不再分享/.test(e.message));
});

test("同一个应用并发上架：只成功一个，另一个 409；上架失败时不留下上架项", async () => {
  const app = await sharedApp("race-listing");
  const results = await Promise.allSettled([store.createListing(admin, apps.refOf(app.id)), store.createListing(admin, apps.refOf(app.id))]);
  assert.deepEqual(results.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
  assert.equal((results.find((r) => r.status === "rejected") as any).reason.status, 409);
  const other = await sharedApp("listing-fails");
  const before = (await store.listStore({ includeDelisted: true })).length;
  platform.fake.dropNext(50);
  try {
    await assert.rejects(store.createListing(admin, apps.refOf(other.id)));
  } finally {
    platform.fake.dropNext(0);
  }
  assert.equal((await store.listStore({ includeDelisted: true })).length, before, "发布失败就回滚上架项");
  assert.ok(await store.createListing(admin, apps.refOf(other.id)), "之后可以重新上架");
});

test("审查 I5：待上架（pending）的上架项对外不可见；放弃上架时连同期间产生的安装一起清掉", async () => {
  const { insertRow, findRows } = await import("./helpers/db.ts");
  await insertRow("store_listings", {
    id: "listing_pending", sourceAppId: "artifact_pending_src", sourceWorkspaceId: "ws_store_a", sourceVersion: 1, name: "待上架", description: "", manifest: JSON.stringify({ manifestVersion: 1, name: "待上架", description: "", entry: "/", agents: {}, permissions: [], tools: [], network: [], backend: null }),
    iconData: null, bundleSha: "b".repeat(64), scriptName: "s-pending00000", url: "https://x/", ownerId: "u", ownerName: "u", status: "pending", listedBy: "u", listedAt: 1, updatedAt: 1,
  });
  assert.ok(!(await store.listStore({})).some((l) => l.id === "listing_pending"));
  assert.ok(!(await apps.catalog(other)).some((x) => x.ref === "store:listing_pending"));
  await assert.rejects(apps.loadApp(other, apps.parseAppRef("store:listing_pending")), (e: any) => e.status === 404);
  await insertRow("app_installs", { id: "inst_pending", workspaceId: "ws_store_b", userId: "u_store_b", appRef: "store:listing_pending", pinned: true, position: 9, grantedScopes: "[]", revokedScopes: "[]", grantedVersion: 1, agentBindings: "{}", toolAgents: "[]", toolsDigest: null, createdAt: 1, updatedAt: 1 });
  await store._abandonListingForTests("listing_pending");
  assert.equal((await findRows("store_listings", { id: "listing_pending" })).length, 0);
  assert.equal((await findRows("app_installs", { appRef: "store:listing_pending" })).length, 0);
});
