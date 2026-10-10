/** 应用资产的所有者、可见性、版本（spec 2026-10-06 §2.1）。 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";

await setupTestDb("apps-visibility");
const { startAppsPlatform, addMember, publishTestApp } = await import("./helpers/apps.ts");
const platform = await startAppsPlatform();
after(async () => {
  await platform.close();
  await teardownTestDb();
});
const { resources, resource, updateResource } = await import("../server/store");

const workspaceId = "ws_apps_vis";
const { ctx: a } = await seedWorkspace({ workspaceId, userId: "u_vis_a", name: "Vis" });
const b = await addMember(workspaceId, "u_vis_b");

test("新发布的应用默认私有：作者可见，同空间其他成员看不到也读不到", async () => {
  const app = await publishTestApp(a, "secret-tool");
  assert.equal(app.data.ownerId, "u_vis_a");
  assert.equal(app.data.visibility, "private");
  assert.equal(app.data.version, 1);
  assert.deepEqual(app.data.manifest.permissions, []);
  assert.ok((await resources(a, "artifact")).some((r) => r.id === app.id));
  assert.ok(!(await resources(b, "artifact")).some((r) => r.id === app.id));
  await assert.rejects(resource(b, app.id), (e: any) => e.status === 404);
});

test("分享到空间后其他成员可见；重新发布版本 +1、保持分享状态", async () => {
  const app = await publishTestApp(a, "shared-tool");
  await updateResource(a, app.id, app.name, { ...app.data, visibility: "workspace" });
  assert.ok((await resources(b)).some((r) => r.id === app.id));
  const again = await publishTestApp(a, "shared-tool", undefined, "<h1>v2</h1>");
  assert.equal(again.id, app.id);
  assert.equal(again.data.version, 2);
  assert.equal(again.data.visibility, "workspace");
});

test("同空间里别人已经用了这个地址标识：拒绝发布并说明（不另建同标识的应用，也不覆盖别人的）；并发时也不会互相覆盖", async () => {
  const mine = await publishTestApp(a, "same-name");
  // 第七轮真实模型走查 Issue 6：之前会各自另建一个同标识的应用，确认卡也看不出来
  await assert.rejects(publishTestApp(b, "same-name"), (e: any) => e.status === 409 && /地址标识「same-name」已经被工作空间里其他成员的应用用了/.test(e.message));
  assert.equal(platform.fake.fetchApp(mine.data.scriptName, "/")!.status, 200);
  assert.equal((await resource(a, mine.id, "artifact")).data.version, 1, "别人的应用没被动");
  // 两人同时发布：至少一个成功；成功的脚本名带作者，互不覆盖
  const done = (await Promise.allSettled([publishTestApp(a, "race"), publishTestApp(b, "race")])).flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
  assert.ok(done.length >= 1);
  assert.equal(new Set(done.map((x) => x.data.scriptName)).size, done.length);
});

test("资产模型：新建的页面默认私有，分享给全体成员后其他成员可见", async () => {
  const { addResource } = await import("../server/store");
  const { shareAsset } = await import("../server/assets/repo");
  const html = await addResource(a, "artifact", "页面", { format: "html", content: "<p>x</p>", description: "", agentId: "", sessionId: "" });
  assert.ok(!(await resources(b, "artifact")).some((r) => r.id === html.id));
  await shareAsset(a, html.id, { visibility: "view" });
  assert.ok((await resources(b, "artifact")).some((r) => r.id === html.id));
});

test("应用资产的不变量在 store 层统一守住：非作者不能改；格式不能在 app 与其他之间互换；脚本名与作者不能变（审查 C2 / I1）", async () => {
  const { addResource } = await import("../server/store");
  const app = await publishTestApp(a, "guarded");
  await updateResource(a, app.id, app.name, { ...app.data, visibility: "workspace" });
  await assert.rejects(updateResource(b, app.id, app.name, { ...app.data, description: "改" }), (e: any) => e.status === 403);
  await assert.rejects(updateResource(a, app.id, app.name, { format: "html", content: "<p/>", description: "", agentId: "", sessionId: "" }), (e: any) => e.status === 400);
  await assert.rejects(updateResource(a, app.id, app.name, { ...app.data, scriptName: "a-00000000-other" }), (e: any) => e.status === 400);
  await assert.rejects(updateResource(a, app.id, app.name, { ...app.data, ownerId: "u_vis_b" }), (e: any) => e.status === 400);
  const page = await addResource(b, "artifact", "页", { format: "html", content: "<p/>", description: "", agentId: "", sessionId: "" });
  await assert.rejects(updateResource(b, page.id, "页", { ...app.data, ownerId: "u_vis_b" }), (e: any) => e.status === 400, "普通资产不能改成应用");
});

test("回滚对应用资产禁用；下线只认本空间的脚本名（审查 I2 / C2）", async () => {
  const { rollbackResource } = await import("../server/store");
  const { unpublishApp } = await import("../server/engine/cloudflare-publish");
  const app = await publishTestApp(a, "no-rollback");
  await publishTestApp(a, "no-rollback", undefined, "<h1>v2</h1>");
  await assert.rejects(rollbackResource(a, app.id, 1), (e: any) => e.status === 400 && /应用/.test(e.message));
  const { repo } = await import("../server/db/data-source.ts");
  const { Assets, AssetApps } = await import("../server/db/entities.ts");
  const row = await repo(Assets).findOneBy({ id: app.id });
  await repo(AssetApps).update({ id: row!.locatorId! }, { scriptName: "a-ffffffff-someone-else" });
  await assert.rejects(unpublishApp(a, app.id), (e: any) => e.status === 400 && /不属于/.test(e.message));
});

test("重新发布时没有给 manifest 就沿用已有的（资产库「发布为应用」不会把 publish_app 的权限清空）", async () => {
  const app = await publishTestApp(a, "keep-manifest", { permissions: ["data.user"] });
  const again = await publishTestApp(a, "keep-manifest", undefined, "<h1>v2</h1>");
  assert.equal(again.id, app.id);
  assert.deepEqual(again.data.manifest.permissions, ["data.user"]);
});

test("审查 C1：按「作者 + 应用名」找已有应用——旧格式脚本名的应用同名重新发布会更新原应用、沿用原脚本名，不会裂成两个", async () => {
  const { updateResource } = await import("../server/store");
  const app = await publishTestApp(a, "legacy-named");
  // 模拟早期版本发布的应用：脚本名是旧格式（不带作者哈希）
  const legacyScript = "a-" + app.data.scriptName.split("-")[1] + "-legacy-named";
  const { repo } = await import("../server/db/data-source.ts");
  const { Assets, AssetApps } = await import("../server/db/entities.ts");
  const row = await repo(Assets).findOneBy({ id: app.id });
  await repo(AssetApps).update({ id: row!.locatorId! }, { scriptName: legacyScript });
  const again = await publishTestApp(a, "legacy-named", undefined, "<h1>v2</h1>");
  assert.equal(again.id, app.id);
  assert.equal(again.data.scriptName, legacyScript);
  assert.equal(again.data.version, 2);
  void updateResource;
});

test("审查 M4：同一作者并发发布同名应用只得到一条应用记录", async () => {
  const [x, y] = await Promise.all([publishTestApp(a, "double-click"), publishTestApp(a, "double-click")]);
  assert.equal(x.id, y.id);
  const { resources } = await import("../server/store");
  assert.equal((await resources(a, "artifact")).filter((r) => r.data.format === "app" && r.data.scriptName === x.data.scriptName).length, 1);
});
