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
const bob = await addMember(ws, "u_aa_bob", "editor");
let cookieSeq = 0;
const cookieOf = async (userId: string) => {
  const token = `tok_${userId}_${++cookieSeq}`;
  await insertRow("auth_sessions", { token: sha(token), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=${token}`;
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
  const { createSession } = await import("../server/engine/sessions");
  const agent = await addResource(alice, "agent", "写手", { description: "", prompt: "p", providerId: "demo", skillIds: [], toolIds: [], mcpIds: [], subAgentIds: [] } as any);
  const s = await createSession(alice, agent.id, "存消息");
  const { runWithHarness, whenRunSettles } = await import("../server/engine/wiring");
  const r = await runWithHarness(alice, agent.id, s.id, "帮我看看最近转化率");
  await whenRunSettles(r.runId);
  const detail = await call(ALICE, `/sessions/${s.id}`);
  const reply = detail.body.messages?.find((m: any) => m.role === "assistant" && m.content);
  assert.ok(reply, "要有一条带文字的回复：" + JSON.stringify(detail.body.runs));
  const saved = await call(ALICE, "/assets/messages", "POST", { sessionId: s.id, entryId: reply.id });
  assert.equal(saved.status, 201, JSON.stringify(saved.body));
  assert.equal(saved.body.kind, "message");
  const { ymd } = await import("../server/assets/api.ts");
  assert.equal(saved.body.name, `存消息（${ymd(Date.now())}）`, "默认名字 = 会话标题（日期）");
  assert.doesNotMatch(saved.body.description, /[*`#]|\]\(/, "描述是去掉 Markdown 的纯文字摘要：" + saved.body.description);
  assert.ok(Array.from(saved.body.description).length <= 120);
  assert.equal(saved.body.summary.entryId, reply.id);
  assert.deepEqual((await call(ALICE, `/assets/messages?sessionId=${s.id}`)).body, [{ entryId: reply.id, assetId: saved.body.id }], "这个会话里存过的消息");
  assert.deepEqual((await call(BOB, `/assets/messages?sessionId=${s.id}`)).body, [], "看不到的存档不列出");
  assert.equal((await call(ALICE, `/assets/${saved.body.id}`)).body.data.content, reply.content);
  // 看不到的会话回 403（走查 K-27：说明没有权限，不再当成不存在）
  assert.equal((await call(BOB, "/assets/messages", "POST", { sessionId: s.id, entryId: reply.id })).status, 403, "看不到的会话不能存");

  const { dataSet } = await import("../server/engine/apps/app-data");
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

test("plainExcerpt / messageAssetName：去 Markdown 的摘要不超过上限、加「…」；新会话退回正文第一行；英文标题用半角括号", async () => {
  const { plainExcerpt } = await import("../server/assets/codecs.ts");
  const { messageAssetName } = await import("../server/assets/api.ts");
  assert.equal(plainExcerpt("## 结论\n\n- **转化率**下降了 [12%](http://x)\n\n```js\nconst a = 1\n```\n| 列 | 值 |\n|---|---|\n| a | 1 |"), "结论 转化率下降了 12% 列 值 a 1");
  const long = plainExcerpt("字".repeat(300), 120);
  assert.equal(Array.from(long).length, 120);
  assert.ok(long.endsWith("…"));
  const t = new Date(2026, 9, 7).getTime();
  assert.equal(messageAssetName("转化诊断", "x", t), "转化诊断（2026/10/07）");
  assert.equal(messageAssetName("Funnel review", "x", t), "Funnel review (2026/10/07)");
  assert.equal(messageAssetName("新会话", "## 标题\n正文", t), "标题");
});

test("K-09：列表与详情带单独分享的人数 grants（不含所有者），分享给两人后不再只显示「私有」", async () => {
  const page = await addResource(alice, "artifact", "单独分享", { format: "html", content: "<p/>", description: "", agentId: "", sessionId: "" });
  const grants = async (cookie: string) => {
    const list = (await call(cookie, "/assets?flat=1&kind=page")).body.items.find((x: any) => x.id === page.id);
    const detail = (await call(cookie, `/assets/${page.id}`)).body.asset;
    assert.equal(list.grants, detail.grants);
    return { grants: list.grants, exposure: list.exposure, permission: list.permission };
  };
  assert.deepEqual(await grants(ALICE), { grants: 0, exposure: "private", permission: "manage" });
  const OWNER_ID = "u_aa_owner";
  await call(ALICE, `/assets/${page.id}/sharing`, "PUT", { grants: [{ userId: "u_aa_bob", permission: "view" }, { userId: OWNER_ID, permission: "edit" }] });
  assert.deepEqual(await grants(ALICE), { grants: 2, exposure: "private", permission: "manage" });
  assert.deepEqual(await grants(BOB), { grants: 2, exposure: "private", permission: "view" });
});

test("链接暴露程度：列表与详情的 exposure = public > members > link > private", async () => {
  const OWNER = await cookieOf("u_aa_owner");
  const page = await addResource(alice, "artifact", "暴露测试", { format: "html", content: "<p/>", description: "", agentId: "", sessionId: "" });
  const exposure = async () => {
    const list = (await call(ALICE, "/assets?flat=1&kind=page")).body.items.find((x: any) => x.id === page.id).exposure;
    const detail = (await call(ALICE, `/assets/${page.id}`)).body.asset.exposure;
    assert.equal(list, detail);
    return detail;
  };
  assert.equal(await exposure(), "private");
  const wl = await call(ALICE, `/assets/${page.id}/links`, "POST", { audience: "workspace" });
  assert.equal(wl.status, 201, JSON.stringify(wl.body));
  assert.equal(await exposure(), "link");
  await call(ALICE, `/assets/${page.id}/sharing`, "PUT", { visibility: "view" });
  assert.equal(await exposure(), "members");
  assert.equal((await call(OWNER, "/settings/sharing", "PATCH", { publicLinks: true })).status, 200);
  const pl = await call(ALICE, `/assets/${page.id}/links`, "POST", { audience: "public" });
  assert.equal(pl.status, 201, JSON.stringify(pl.body));
  assert.equal(await exposure(), "public");
  await call(OWNER, "/settings/sharing", "PATCH", { publicLinks: false });
  assert.equal(await exposure(), "members", "工作空间关闭公开链接后不再算公开");
  await call(ALICE, `/assets/${page.id}/links/${pl.body.id}`, "DELETE");
  await call(ALICE, `/assets/${page.id}/sharing`, "PUT", { visibility: "private" });
  assert.equal(await exposure(), "link");
  await call(ALICE, `/assets/${page.id}/links/${wl.body.id}`, "DELETE");
  assert.equal(await exposure(), "private", "撤销后回到非公开");
});

test("回收站：条目带 purgeAt（删除后 30 天）；清空回收站逐个彻底删除（目录连同内容），只动自己能管理的", async () => {
  const mk = (name: string, ctx = alice) => addResource(ctx, "artifact", name, { format: "html", content: "<p/>", description: "", agentId: "", sessionId: "" });
  const folder = await call(ALICE, "/assets/folders", "POST", { name: "要清空的目录" });
  const inner = await mk("目录里的页面");
  await call(ALICE, `/assets/${inner.id}`, "PATCH", { parentId: folder.body.id });
  const loose = await mk("单独删的页面");
  await call(ALICE, `/assets/${folder.body.id}`, "DELETE");
  await call(ALICE, `/assets/${loose.id}`, "DELETE");
  const bobs = await mk("Bob 的页面", bob);
  await call(BOB, `/assets/${bobs.id}`, "DELETE");
  const trash = (await call(ALICE, "/assets?scope=trash")).body.items;
  const l = trash.find((x: any) => x.id === loose.id);
  assert.equal(l.purgeAt, l.deletedAt + 30 * 86_400_000);
  const r = await call(ALICE, "/assets/trash", "DELETE");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.purged >= 3, JSON.stringify(r.body));
  assert.equal(r.body.skipped, 0);
  assert.equal((await call(ALICE, "/assets?scope=trash")).body.items.length, 0);
  for (const id of [folder.body.id, inner.id, loose.id]) assert.equal((await call(ALICE, `/assets/${id}?trash=1`)).status, 404);
  assert.ok((await call(BOB, "/assets?scope=trash")).body.items.some((x: any) => x.id === bobs.id), "别人的回收站不受影响");
});

test("清空回收站：只删自己的、确认时刻之前进回收站的；同事的（哪怕所有者能管理）不动；API Key 不能清空", async () => {
  const OWNER_C = await cookieOf("u_aa_owner");
  const mk = (name: string, ctx: any) => addResource(ctx, "artifact", name, { format: "html", content: "<p/>", description: "", agentId: "", sessionId: "" });
  const colleague = await mk("同事共享的页面", alice);
  await call(ALICE, `/assets/${colleague.id}/sharing`, "PUT", { visibility: "edit" });
  await call(ALICE, `/assets/${colleague.id}`, "DELETE");
  const mine = await mk("所有者自己的页面", owner);
  await call(OWNER_C, `/assets/${mine.id}`, "DELETE");
  const before = Date.now();
  await new Promise((r) => setTimeout(r, 5));
  const late = await mk("之后才删的页面", owner);
  const delLate = await call(OWNER_C, `/assets/${late.id}`, "DELETE");
  assert.equal(delLate.body.purged, false, "删除之后的页面应进回收站：" + JSON.stringify(delLate.body));
  assert.equal((await call(OWNER_C, `/assets/trash/count?before=${before}`)).body.count, 1);
  const t0 = (await call(OWNER_C, "/assets?scope=trash")).body.items.map((x: any) => [x.name, x.deletedAt, x.ownerId]);
  const r = await call(OWNER_C, `/assets/trash?before=${before}`, "DELETE");
  assert.equal(r.body.purged, 1, JSON.stringify(r.body) + JSON.stringify(t0) + " before=" + before);
  const t1 = (await call(OWNER_C, "/assets?scope=trash")).body.items.map((x: any) => [x.name, x.deletedAt]);
  const lateNow = await call(OWNER_C, `/assets/${late.id}?trash=1`);
  assert.deepEqual(t1.map((x: any) => x[0]).sort(), ["之后才删的页面", "同事共享的页面"].sort());
  assert.equal(lateNow.status, 200, "确认之后才进回收站的保留：" + JSON.stringify(lateNow.body));
  assert.equal((await call(ALICE, `/assets/${colleague.id}?trash=1`)).status, 200, "同事的保留");
  const { emptyTrash } = await import("../server/assets/api.ts");
  await assert.rejects(emptyTrash({ ...owner, apiKeyId: "k" } as any, Date.now()), (e: any) => e.status === 403);
});

test("打开不存在的目录：404「找不到这个目录」，不是一个空列表；别人的私有目录、回收站里的目录同样 404（稳定性 M20）", async () => {
  const ghost = await call(ALICE, "/assets?parentId=folder_doesnotexist0000");
  assert.equal(ghost.status, 404, JSON.stringify(ghost.body));
  assert.match(ghost.body.error, /找不到这个目录/);
  const mine = await call(ALICE, "/assets/folders", "POST", { name: "Alice 私有目录" });
  const hidden = await call(BOB, `/assets?parentId=${mine.body.id}`);
  assert.equal(hidden.status, 404, "看不到的目录不暴露存在与否");
  assert.equal((await call(ALICE, `/assets?parentId=${mine.body.id}`)).status, 200);
  const page = await call(ALICE, "/assets/folders", "POST", { name: "要删的目录" });
  await call(ALICE, `/assets/${page.body.id}`, "DELETE");
  assert.equal((await call(ALICE, `/assets?parentId=${page.body.id}`)).status, 404, "回收站里的目录不能当成目录浏览");
  // 搜索 / 其他范围不按目录过滤：parentId 被忽略，不报错
  assert.equal((await call(ALICE, "/assets?parentId=folder_doesnotexist0000&q=x")).status, 200);
});
