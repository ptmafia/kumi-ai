/** 资产接口（docs/superpowers/specs/2026-10-07-asset-model-design.md §4）：资产库列表、目录、分享、回收站、存消息、数据表行、成员列表。 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";

await setupTestDb("assets-api");
const { handleApi } = await import("../server/api.ts");
const app: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (app.address() as any).port;
after(async () => {
  app.closeAllConnections();
  app.close();
  await teardownTestDb();
});
const { sha, addResource } = await import("../server/store");
const { addMember } = await import("./helpers/apps.ts");
const ws = "ws_assets_api";
const { ctx: owner } = await seedWorkspace({ workspaceId: ws, userId: "u_aa_owner", name: "AA" });
const alice = await addMember(ws, "u_aa_alice", "editor");
await addMember(ws, "u_aa_bob", "editor");
const cookieOf = async (userId: string) => {
  const token = "tok_" + userId;
  await insertRow("auth_sessions", { token: sha(token), userId, expiresAt: Date.now() + 3600_000 });
  return `pi_session=${token}`;
};
const ALICE = await cookieOf("u_aa_alice");
const BOB = await cookieOf("u_aa_bob");
const call = async (cookie: string, path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, { method, headers: { cookie, "x-workspace-id": ws, "content-type": "application/json", origin: base }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: await r.json().catch(() => null) };
};

test("目录与列表：建目录、根目录列表、进目录看到面包屑；改名、移动", async () => {
  const folder = await call(ALICE, "/assets/folders", "POST", { name: "季度报告" });
  assert.equal(folder.status, 201, JSON.stringify(folder.body));
  const sub = await call(ALICE, "/assets/folders", "POST", { name: "Q3", parentId: folder.body.id });
  const root = await call(ALICE, "/assets");
  assert.ok(root.body.items.some((x: any) => x.id === folder.body.id));
  assert.ok(!root.body.items.some((x: any) => x.id === sub.body.id), "子目录不在根目录列表里");
  const inside = await call(ALICE, `/assets?parentId=${sub.body.id}`);
  assert.deepEqual(inside.body.ancestors.map((a: any) => a.name), ["季度报告", "Q3"]);
  const renamed = await call(ALICE, `/assets/${sub.body.id}`, "PATCH", { name: "三季度" });
  assert.equal(renamed.body.name, "三季度");
  const moved = await call(ALICE, `/assets/${sub.body.id}`, "PATCH", { parentId: null });
  assert.equal(moved.body.parentId, null);
});

test("分享：私有资产别人看不到；PUT sharing 后可见；GET 详情带我的权限与（管理者）分享设置；成员列表所有人可读", async () => {
  const page = await addResource(alice, "artifact", "方案", { format: "html", content: "<h1>方案</h1>", description: "", agentId: "", sessionId: "" });
  assert.equal((await call(BOB, `/assets/${page.id}`)).status, 404);
  const people = await call(BOB, "/workspace/people");
  assert.ok(people.body.some((p: any) => p.id === "u_aa_alice"));
  const shared = await call(ALICE, `/assets/${page.id}/sharing`, "PUT", { grants: [{ userId: "u_aa_bob", permission: "view" }] });
  assert.equal(shared.status, 200, JSON.stringify(shared.body));
  const seen = await call(BOB, `/assets/${page.id}`);
  assert.equal(seen.status, 200);
  assert.equal(seen.body.asset.permission, "view");
  assert.equal(seen.body.data.content, "<h1>方案</h1>");
  assert.equal(seen.body.sharing, undefined, "非管理者看不到分享设置");
  assert.equal((await call(ALICE, `/assets/${page.id}`)).body.sharing.grants[0].userId, "u_aa_bob");
  assert.equal((await call(BOB, `/assets/${page.id}/sharing`, "PUT", { visibility: "edit" })).status, 403);
  const sharedWithMe = await call(BOB, "/assets?scope=shared");
  assert.ok(sharedWithMe.body.items.some((x: any) => x.id === page.id));
});

test("回收站：页面删除进回收站、可恢复、彻底删除；被 Agent 引用的技能不能删", async () => {
  const page = await addResource(alice, "artifact", "草稿", { format: "html", content: "<p/>", description: "", agentId: "", sessionId: "" });
  const del = await call(ALICE, `/assets/${page.id}`, "DELETE");
  assert.equal(del.body.purged, false);
  assert.ok((await call(ALICE, "/assets?scope=trash")).body.items.some((x: any) => x.id === page.id));
  assert.equal((await call(ALICE, `/assets/${page.id}/restore`, "POST")).status, 200);
  assert.equal((await call(ALICE, `/assets/${page.id}`)).status, 200);
  assert.equal((await call(ALICE, `/assets/${page.id}?purge=1`, "DELETE")).body.purged, true);
  assert.equal((await call(ALICE, `/assets/${page.id}?trash=1`)).status, 404);
  const { saveSkillFiles } = await import("../server/skills");
  const { resource: skill } = await saveSkillFiles(owner, { "SKILL.md": Buffer.from("---\nname: report-skill\ndescription: 写周报用的技能，帮助整理本周进展\n---\n正文\n") });
  await addResource(owner, "agent", "用技能的 Agent", { description: "", prompt: "p", providerId: "demo", skillIds: [skill.id], toolIds: [], mcpIds: [], subAgentIds: [] });
  const ownerCookie = await cookieOf("u_aa_owner");
  assert.equal((await call(ownerCookie, `/assets/${skill.id}`, "DELETE")).status, 409);
});

test("会话消息存成资产；数据表的行可以查看", async () => {
  const { createSession, openSessionStore } = await import("../server/studio/sessions");
  const agent = await addResource(alice, "agent", "写手", { description: "", prompt: "p", providerId: "demo", skillIds: [], toolIds: [], mcpIds: [], subAgentIds: [] } as any);
  const s = await createSession(alice, agent.id, "存消息");
  const { runWithHarness, whenRunSettles } = await import("../server/studio/wiring");
  const r = await runWithHarness(alice, agent.id, s.id, "帮我看看最近转化率");
  await whenRunSettles(r.runId);
  void openSessionStore;
  const detail = await call(ALICE, `/sessions/${s.id}`);
  const reply = detail.body.messages?.find((m: any) => m.role === "assistant" && m.content);
  assert.ok(reply, "要有一条带文字的回复：" + JSON.stringify(detail.body.runs));
  const saved = await call(ALICE, "/assets/messages", "POST", { sessionId: s.id, entryId: reply.id });
  assert.equal(saved.status, 201, JSON.stringify(saved.body));
  assert.equal(saved.body.kind, "message");
  assert.doesNotMatch(saved.body.name, /[*`#_]|\]\(/, "自动取的名字不带 Markdown 记号：" + saved.body.name);
  assert.equal((await call(ALICE, `/assets/${saved.body.id}`)).body.data.content, reply.content);
  assert.equal((await call(BOB, "/assets/messages", "POST", { sessionId: s.id, entryId: reply.id })).status, 404, "看不到的会话不能存");

  const { dataSet } = await import("../server/studio/apps/app-data");
  await dataSet({ appRef: "res:app_x", workspaceId: ws, userId: "u_aa_alice", ctx: alice, appName: "周报" }, "week-1", { done: 3 });
  const tables = await call(ALICE, "/assets?kind=table");
  const t = tables.body.items.find((x: any) => x.name.startsWith("周报"));
  assert.ok(t);
  assert.equal(t.summary.rows, 1);
  const rows = await call(ALICE, `/assets/${t.id}/rows`);
  assert.deepEqual(rows.body.map((x: any) => [x.key, x.value]), [["week-1", { done: 3 }]]);
  assert.equal((await call(BOB, `/assets/${t.id}/rows`)).status, 404, "个人数据表别人看不到");
});

test("plainTitle：去掉标题、强调、代码、链接、列表记号；跳过代码块围栏；标识符里的下划线保留", async () => {
  const { plainTitle } = await import("../server/assets/api.ts");
  assert.equal(plainTitle("当前为**演示模式**，说明"), "当前为演示模式，说明");
  assert.equal(plainTitle("## 标题 `code` 和 [链接](http://x)"), "标题 code 和 链接");
  assert.equal(plainTitle("- 列表 *强调* 与 landing_page"), "列表 强调 与 landing_page");
  assert.equal(plainTitle("```\nconst a\n```"), "const a");
  assert.equal(Array.from(plainTitle("字".repeat(100))).length, 60);
});
