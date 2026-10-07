/** 资产权限（docs/superpowers/specs/2026-10-07-asset-model-design.md §2.3）与目录、回收站。 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, countRows } from "./helpers/db.ts";

await setupTestDb("assets-acl");
after(async () => {
  await teardownTestDb();
});
const repo = await import("../server/assets/repo");
await import("../server/assets/hooks");
const { addMember } = await import("./helpers/apps.ts");
const { ctx: owner } = await seedWorkspace({ workspaceId: "ws_acl", userId: "u_acl_owner", name: "ACL" });
const alice = await addMember("ws_acl", "u_alice", "editor");
const bob = await addMember("ws_acl", "u_bob", "editor");
const vic = await addMember("ws_acl", "u_vic", "viewer");
const page = (ctx: any, name: string, parentId?: string) =>
  repo.createAsset(ctx, "page", name, { format: "html", content: `<p>${name}</p>`, description: "", agentId: "", sessionId: "" }, parentId ? { parentId } : {});
const canSee = async (ctx: any, id: string) => (await repo.listAssets(ctx)).some((a) => a.id === id);

test("内容默认私有：只有所有者看得到；工作空间所有者也看不到别人的私有内容", async () => {
  const p = await page(alice, "私人笔记");
  assert.equal(p.ownerId, "u_alice");
  assert.equal(p.visibility, "private");
  assert.ok(await canSee(alice, p.id));
  assert.ok(!(await canSee(bob, p.id)));
  assert.ok(!(await canSee(owner, p.id)), "隐私优先");
  await assert.rejects(repo.getAsset(bob, p.id), (e: any) => e.status === 404);
});

test("配置类默认团队可编辑；连接 / 模型默认只读，所有者角色可管理", async () => {
  const agent = await repo.createAsset(alice, "agent", "写手", { description: "" });
  assert.equal((await repo.getAsset(bob, agent.id)).permission, "edit");
  assert.equal((await repo.getAsset(vic, agent.id)).permission, "view", "查看者封顶 view");
  const prov = await repo.createAsset(alice, "provider", "模型", { protocol: "openai" }, { secret: "sk-test-123456789" });
  assert.equal((await repo.getAsset(bob, prov.id)).permission, "view");
  assert.equal((await repo.getAsset(owner, prov.id)).permission, "manage");
  await assert.rejects(repo.updateAsset(bob, prov.id, { data: { protocol: "x" } }), (e: any) => e.status === 403);
});

test("分享：全体成员可见性与指定成员授权；查看者即使被授予编辑也只能看", async () => {
  const p = await page(alice, "分享的页面");
  await repo.shareAsset(alice, p.id, { grants: [{ userId: "u_bob", permission: "edit" }, { userId: "u_vic", permission: "edit" }] });
  assert.equal((await repo.getAsset(bob, p.id)).permission, "edit");
  assert.equal((await repo.getAsset(vic, p.id)).permission, "view");
  await assert.rejects(repo.shareAsset(bob, p.id, { visibility: "edit" }), (e: any) => e.status === 403, "编辑者不能再分享");
  await repo.shareAsset(alice, p.id, { visibility: "view", grants: [] });
  assert.equal((await repo.getAsset(bob, p.id)).permission, "view");
  await assert.rejects(repo.shareAsset(alice, p.id, { grants: [{ userId: "u_stranger", permission: "view" }] }), (e: any) => e.status === 400);
});

test("目录：授权与可见性向下继承；嵌套目录；不能移进自己的子目录", async () => {
  const root = await repo.createAsset(alice, "folder", "项目", {});
  const sub = await repo.createAsset(alice, "folder", "子目录", {}, { parentId: root.id });
  const doc = await page(alice, "文档", sub.id);
  assert.ok(!(await canSee(bob, doc.id)));
  await repo.shareAsset(alice, root.id, { grants: [{ userId: "u_bob", permission: "view" }] });
  assert.equal((await repo.getAsset(bob, doc.id)).permission, "view", "上级目录的授权对其中内容生效");
  await assert.rejects(page(bob, "往里放", sub.id), (e: any) => e.status === 403, "只有查看权限不能往目录里放东西");
  await assert.rejects(repo.patchAsset(alice, root.id, { parentId: sub.id }), (e: any) => e.status === 400);
  const list = await repo.listAssets(alice, { parentId: sub.id });
  assert.deepEqual(list.map((a) => a.id), [doc.id]);
});

test("移动：需要本资产 manage 与目标目录 edit", async () => {
  const mine = await page(bob, "Bob 的页面");
  const folderA = await repo.createAsset(alice, "folder", "Alice 的目录", {});
  await assert.rejects(repo.patchAsset(bob, mine.id, { parentId: folderA.id }), (e: any) => e.status === 404 || e.status === 403);
  await repo.shareAsset(alice, folderA.id, { grants: [{ userId: "u_bob", permission: "edit" }] });
  const moved = await repo.patchAsset(bob, mine.id, { parentId: folderA.id });
  assert.equal(moved.parentId, folderA.id);
});

test("回收站：目录连同内容一起删除与恢复；彻底删除清掉明细；只有 manage 能删", async () => {
  const folder = await repo.createAsset(alice, "folder", "要删的目录", {});
  const inside = await page(alice, "里面的页面", folder.id);
  await assert.rejects(repo.trashAsset(bob, folder.id), (e: any) => e.status === 404 || e.status === 403);
  await repo.trashAsset(alice, folder.id);
  assert.ok(!(await canSee(alice, inside.id)));
  assert.ok((await repo.listAssets(alice, { scope: "trash" })).some((a) => a.id === folder.id));
  await repo.restoreAsset(alice, folder.id);
  assert.ok(await canSee(alice, inside.id));
  const loc = (await repo.getAsset(alice, inside.id)).locatorId;
  await repo.trashAsset(alice, folder.id);
  await repo.purgeAsset(alice, folder.id);
  assert.equal(await countRows("assets", { id: inside.id }), 0);
  assert.equal(await countRows("asset_pages", { id: loc }), 0, "明细一并删除");
});

test("限定了 Agent 的 API Key：范围外的 Agent 与它的会话不可见", async () => {
  const a1 = await repo.createAsset(owner, "agent", "范围内", {});
  const a2 = await repo.createAsset(owner, "agent", "范围外", {});
  const key = { ...owner, role: "editor" as const, apiKeyId: "k", agentScope: [a1.id] };
  assert.ok(await canSee(key, a1.id));
  assert.ok(!(await canSee(key, a2.id)));
});

test("版本：修改内容留版本，可以读回历史快照", async () => {
  const p = await page(alice, "有版本的页面");
  await repo.updateAsset(alice, p.id, { data: { format: "html", content: "<p>v2</p>", description: "", agentId: "", sessionId: "" } });
  const versions = await repo.assetVersions(alice, p.id);
  assert.equal(versions.length, 1);
  assert.equal(versions[0].data.content, "<p>有版本的页面</p>");
  assert.equal((await repo.getAsset(alice, p.id)).data.content, "<p>v2</p>");
});

test("删除 Agent 时连同成员的私有会话一起清理（清理钩子以系统身份执行，不受会话私有性影响）；返回的 permission 是调用者的真实权限", async () => {
  const { addResource, updateResource } = await import("../server/store");
  const { createSession } = await import("../server/studio/sessions");
  const { defaultAgent } = await import("../shared/types");
  const agent = await addResource(owner, "agent", "助手", { ...defaultAgent, providerId: "demo" });
  const s = await createSession(alice, agent.id, "alice 的私聊");
  assert.equal((await repo.getAsset(alice, s.id, { withData: false })).visibility, "private");
  await repo.purgeAsset(owner, agent.id);
  assert.equal(await countRows("sessions", { id: s.id }), 0);
  assert.equal(await countRows("assets", { id: s.id }), 0);
  // 可编辑但不是所有者：更新后返回 edit，而不是系统身份的 manage
  const shared = await repo.createAsset(alice, "page", "共编", { content: "<p>a</p>" }, { visibility: "edit" });
  const updated = await updateResource(bob, shared.id, "共编 2", { format: "html", content: "<p>b</p>", description: "", agentId: "", sessionId: "" });
  assert.equal(updated.permission, "edit");
});
