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

test("同空间别人已经用了这个应用名：拒绝，不覆盖别人的应用", async () => {
  await publishTestApp(a, "taken-name");
  await assert.rejects(publishTestApp(b, "taken-name"), (e: any) => e.status === 409 && /其他成员/.test(e.message));
});

test("其他类型的资产不受影响，空间内都可见", async () => {
  const { addResource } = await import("../server/store");
  const html = await addResource(a, "artifact", "页面", { format: "html", content: "<p>x</p>", description: "", agentId: "", sessionId: "" });
  assert.ok((await resources(b, "artifact")).some((r) => r.id === html.id));
});
