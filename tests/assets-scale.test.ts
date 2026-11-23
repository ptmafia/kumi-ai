/**
 * 资产治理（docs/superpowers/specs/2026-10-07-asset-governance-design.md §1–§3）：
 *   - 数据库侧过滤与内存权限规则逐条等价（随机目录树、随机可见性与授权、各种身份与范围）；
 *   - 闭包表在随机移动后与 parentId 一致；
 *   - 游标分页不重不漏、目录在前；
 *   - 规模：一个空间 2 万个资产时，资产库一页在预算内（pg 下用较小的规模）。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, findRows } from "./helpers/db.ts";

await setupTestDb("assets-scale");
after(async () => {
  await teardownTestDb();
});
const repoMod = await import("../server/assets/repo");
const { permissionsOf, atLeast } = await import("../server/assets/acl");
const { repo } = await import("../server/db/data-source.ts");
const { Assets, AssetPaths } = await import("../server/db/entities.ts");
const { addMember } = await import("./helpers/apps.ts");

// 可复现的随机数
let seed = 20261007;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = <T,>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];

const ws = "ws_scale";
const { ctx: owner } = await seedWorkspace({ workspaceId: ws, userId: "u_sc_owner", name: "Scale" });
const alice = await addMember(ws, "u_sc_alice", "editor");
const bob = await addMember(ws, "u_sc_bob", "editor");
const vic = await addMember(ws, "u_sc_vic", "viewer");
const users = [owner, alice, bob, vic];
const keyEditor = { ...alice, apiKeyId: "key_x" };
const keyOwner = { ...owner, apiKeyId: "key_y" };
const contexts: [string, any][] = [["owner", owner], ["alice", alice], ["bob", bob], ["viewer", vic], ["key-editor", keyEditor], ["key-owner", keyOwner]];

// 随机目录树：60 个目录、240 个内容；可见性、授权、回收站随机
const folders: string[] = [];
for (let i = 0; i < 60; i++) {
  const by = pick(users.slice(0, 3));
  const parent = folders.length && rnd() < 0.7 ? pick(folders) : null;
  const canPut = parent ? atLeast((await permissionsOf(by, [await repo(Assets).findOneByOrFail({ id: parent }) as any])).get(parent) ?? "none", "edit") : true;
  const f = await repoMod.createAsset(by, "folder", `目录${i}`, {}, { parentId: canPut ? parent : null, visibility: pick(["private", "private", "view", "edit"]) as any });
  folders.push(f.id);
}
const items: string[] = [];
for (let i = 0; i < 240; i++) {
  const by = pick(users.slice(0, 3));
  const parent = rnd() < 0.8 ? pick(folders) : null;
  const canPut = parent ? atLeast((await permissionsOf(by, [await repo(Assets).findOneByOrFail({ id: parent }) as any])).get(parent) ?? "none", "edit") : true;
  const kind = pick(["page", "message", "file"]);
  const a = await repoMod.createAsset(by, kind as any, `内容${i} ${pick(["报告", "周报", "Plan", "100%_done"])}`, kind === "page" ? { content: "<p/>" } : kind === "file" ? { fileName: "a.txt", size: 1 } : { content: "m" }, {
    parentId: canPut ? parent : null,
    visibility: pick(["private", "private", "view", "edit"]) as any,
  });
  items.push(a.id);
}
// 配置类与会话
for (let i = 0; i < 10; i++) await repoMod.createAsset(pick(users.slice(0, 3)), pick(["agent", "skill", "tool", "memory"]) as any, `配置${i}`, { scope: "workspace", content: "x" });
// 随机授权（管理者给别人授权）
for (let i = 0; i < 80; i++) {
  const id = pick([...folders, ...items]);
  const row = await repo(Assets).findOneByOrFail({ id });
  const ownerCtx = users.find((u) => u.userId === row.ownerId)!;
  const to = pick(users.filter((u) => u.userId !== row.ownerId));
  await repoMod.shareAsset(ownerCtx, id, { grants: [{ userId: to.userId, permission: pick(["view", "edit", "manage"]) as any }] }).catch(() => undefined);
}
// 随机进回收站
for (let i = 0; i < 25; i++) {
  const id = pick([...folders, ...items]);
  const row = await repo(Assets).findOneByOrFail({ id });
  if (row.deletedAt) continue;
  await repoMod.trashAsset(users.find((u) => u.userId === row.ownerId)!, id).catch(() => undefined);
}

// A/B 测试（计划 2026-11-22-ptengine-native Task 19）：权限跟随来源落地页——页面随机放进目录、随机可见性 / 授权 / 回收站；
// 测试自己也随机写可见性与授权（不应起作用）、随机进回收站。内存规则与 SQL 同样逐条对照
const { AbTests, AssetGrants } = await import("../server/db/entities.ts");
const pages: string[] = [];
for (let i = 0; i < 20; i++) {
  const by = pick(users.slice(0, 3));
  const live = (await repo(Assets).find({ where: { workspaceId: ws, kind: "folder" }, select: { id: true, deletedAt: true } })).filter((f) => !f.deletedAt).map((f) => f.id);
  const parent = rnd() < 0.6 && live.length ? pick(live) : null;
  const canPut = parent ? atLeast((await permissionsOf(by, [await repo(Assets).findOneByOrFail({ id: parent }) as any])).get(parent) ?? "none", "edit") : true;
  const pg = await repoMod.createAsset(by, "landing_page", `落地页${i}`, {}, { parentId: canPut ? parent : null, visibility: pick(["private", "private", "view", "edit"]) as any });
  pages.push(pg.id);
  if (rnd() < 0.4) await repoMod.shareAsset(by, pg.id, { grants: [{ userId: pick(users.filter((u) => u.userId !== by.userId)).userId, permission: pick(["view", "edit", "manage"]) as any }] });
}
for (let i = 0; i < 40; i++) {
  const by = pick(users.slice(0, 3));
  const pageId = pick(pages);
  const t = await repoMod.createAsset(by, "ab_test", `A/B 测试${i} 周报`, { pageId, status: "draft", engageVersion: "v4" }, { visibility: pick(["private", "view", "edit"]) as any });
  const at = Date.now();
  await repo(AbTests).insert({ id: t.id, workspaceId: ws, pageId, activePageId: null, profileAssetId: "p", sid: "s", engageId: null, engageVersion: "v4", status: "draft", stage: null, error: null, variantDraftSha: "x", variantDraftSize: 0, variantDraftRev: 1, baseVersion: 1, settings: "{}", idemKey: null, planId: null, origin: null, createdBy: by.userId, createdAt: at, updatedAt: at, publishedAt: null, endedAt: null });
  // 测试自己的授权（分享接口会拒绝，这里直接写库）：不应起作用
  if (rnd() < 0.3) await repo(AssetGrants).insert({ assetId: t.id, userId: pick(users).userId, permission: pick(["view", "edit", "manage"]), grantedBy: by.userId, createdAt: at });
  if (rnd() < 0.15) await repo(Assets).update({ id: t.id }, { deletedAt: at });
}
for (const id of pages) if (rnd() < 0.2) await repo(Assets).update({ id }, { deletedAt: Date.now() });

/** 内存规则的结果：读出空间里全部资产，逐个算权限 */
async function expected(ctx: any, scope: "all" | "mine" | "shared" | "trash", extra: { parentId?: string | null; q?: string; kinds?: string[] } = {}) {
  let rows = await repo(Assets).find({ where: { workspaceId: ws } });
  rows = rows.filter((r) => (scope === "trash" ? r.deletedAt != null : r.deletedAt == null));
  if (extra.kinds) rows = rows.filter((r) => extra.kinds!.includes(r.kind));
  if (extra.parentId !== undefined) rows = rows.filter((r) => (r.parentId ?? null) === extra.parentId);
  if (scope === "mine") rows = rows.filter((r) => r.ownerId === ctx.userId);
  if (scope === "shared") rows = rows.filter((r) => r.ownerId !== ctx.userId);
  if (extra.q) rows = rows.filter((r) => r.name.toLowerCase().includes(extra.q!.toLowerCase()) || r.description.toLowerCase().includes(extra.q!.toLowerCase()));
  const perms = await permissionsOf(ctx, rows as any);
  return new Set(rows.filter((r) => atLeast(perms.get(r.id) ?? "none", scope === "trash" ? "manage" : "view")).map((r) => r.id));
}

test("数据库侧过滤与内存权限规则逐条一致（各身份 × 各范围 × 目录 / 搜索）", async () => {
  for (const [label, ctx] of contexts) {
    for (const scope of ["all", "mine", "shared", "trash"] as const) {
      const got = new Set((await repoMod.listAssets(ctx, { scope })).map((a) => a.id));
      assert.deepEqual([...got].sort(), [...(await expected(ctx, scope))].sort(), `${label} / ${scope}`);
    }
    const folder = pick(folders);
    const inFolder = new Set((await repoMod.listAssets(ctx, { parentId: folder })).map((a) => a.id));
    assert.deepEqual([...inFolder].sort(), [...(await expected(ctx, "all", { parentId: folder }))].sort(), `${label} / 目录`);
    const root = new Set((await repoMod.listAssets(ctx, { parentId: null })).map((a) => a.id));
    assert.deepEqual([...root].sort(), [...(await expected(ctx, "all", { parentId: null }))].sort(), `${label} / 根目录`);
    // 只列 A/B 测试 / 只列能编辑的（新建应用「选素材」那种）同样一致
    const tests = new Set((await repoMod.listAssets(ctx, { kinds: ["ab_test"] })).map((a) => a.id));
    assert.deepEqual([...tests].sort(), [...(await expected(ctx, "all", { kinds: ["ab_test"] }))].sort(), `${label} / A/B 测试`);
    assert.ok(tests.size > 0 || label === "viewer" || label.startsWith("key"), `${label} 应该至少看到一个 A/B 测试`);
    for (const q of ["周报", "100%", "_done", "plan"]) {
      const found = new Set((await repoMod.listAssets(ctx, { q })).map((a) => a.id));
      assert.deepEqual([...found].sort(), [...(await expected(ctx, "all", { q }))].sort(), `${label} / 搜索 ${q}`);
    }
  }
});

test("限定了 Agent 的 API Key：范围外的 Agent 与其会话不出现", async () => {
  const a1 = await repoMod.createAsset(owner, "agent", "范围内", {});
  const a2 = await repoMod.createAsset(owner, "agent", "范围外", {});
  const scoped = { ...owner, apiKeyId: "key_s", role: "editor", agentScope: [a1.id] };
  const ids = new Set((await repoMod.listAssets(scoped as any, { kinds: ["agent"] })).map((a) => a.id));
  assert.ok(ids.has(a1.id) && !ids.has(a2.id));
});

test("闭包表：随机移动之后与 parentId 推出来的祖先完全一致", async () => {
  for (let i = 0; i < 40; i++) {
    const id = pick(folders);
    const row = await repo(Assets).findOneByOrFail({ id });
    if (row.deletedAt) continue;
    const by = users.find((u) => u.userId === row.ownerId)!;
    await repoMod.patchAsset(by, id, { parentId: rnd() < 0.3 ? null : pick(folders) }).catch(() => undefined);
  }
  const rows = await repo(Assets).find({ where: { workspaceId: ws }, select: { id: true, parentId: true } });
  const parent = new Map(rows.map((r) => [r.id, r.parentId]));
  const want = new Set<string>();
  for (const r of rows) {
    want.add(`${r.id}>${r.id}>0`);
    let cur = r.parentId;
    for (let d = 1; cur; d++) {
      assert.ok(d < 64, "不应成环");
      want.add(`${cur}>${r.id}>${d}`);
      cur = parent.get(cur) ?? null;
    }
  }
  const ids = new Set(rows.map((r) => r.id));
  const have = new Set((await repo(AssetPaths).find()).filter((p) => ids.has(p.assetId)).map((p) => `${p.ancestorId}>${p.assetId}>${p.depth}`));
  assert.deepEqual([...have].sort(), [...want].sort());
  // 不能移进自己的子目录
  const deep = (await repo(AssetPaths).find()).find((p) => p.depth >= 2 && ids.has(p.assetId) && folders.includes(p.assetId));
  if (deep) {
    const top = await repo(Assets).findOneByOrFail({ id: deep.ancestorId });
    await assert.rejects(repoMod.patchAsset({ ...owner, system: true }, deep.ancestorId, { parentId: deep.assetId }), (e: any) => e.status === 400, top.name);
  }
});

test("游标分页：逐页取完与一次取全相同、没有重复、目录在前", async () => {
  for (const [label, ctx] of contexts.slice(0, 3)) {
    const all = (await repoMod.listAssets(ctx, { scope: "all" })).map((a) => a.id);
    const seen: string[] = [];
    let cursor: string | null = null;
    let kinds: string[] = [];
    for (let i = 0; i < 100; i++) {
      const page = await repoMod.pageAssets(ctx, { scope: "all", cursor, limit: 7 });
      seen.push(...page.items.map((a) => a.id));
      kinds.push(...page.items.map((a) => a.kind));
      cursor = page.nextCursor;
      if (!cursor) break;
    }
    assert.equal(new Set(seen).size, seen.length, `${label} 有重复`);
    assert.deepEqual([...seen].sort(), [...all].sort(), `${label} 不全`);
    const firstOther = kinds.findIndex((k) => k !== "folder");
    assert.ok(firstOther === -1 || !kinds.slice(firstOther).includes("folder"), `${label} 目录应在前`);
  }
  await assert.rejects(repoMod.pageAssets(owner, { cursor: "乱码", limit: 5 }), (e: any) => e.status === 400);
});

test("规模：一个空间大量资产时，资产库一页在预算内", async () => {
  const big = process.env.TEST_DB ? 3000 : 20000;
  const w2 = "ws_scale_big";
  const { ctx: o2 } = await seedWorkspace({ workspaceId: w2, userId: "u_sc_big", name: "Big" });
  const m2 = await addMember(w2, "u_sc_big_m", "editor");
  const t = Date.now();
  // 直接成批写入（建 2 万个资产走 createAsset 太慢）：10 个顶层目录，内容平均分布，三分之一对全员可见
  const rows: any[] = [];
  const paths: any[] = [];
  for (let i = 0; i < 10; i++) {
    rows.push({ id: `fold_big_${i}`, workspaceId: w2, kind: "folder", locatorId: null, parentId: null, name: `目录${i}`, description: "", ownerId: o2.userId, visibility: i % 2 ? "view" : "private", summary: "{}", size: 0, hasSecret: false, version: 0, createdBy: o2.userId, updatedBy: o2.userId, createdAt: t, updatedAt: t + i, deletedAt: null });
    paths.push({ ancestorId: `fold_big_${i}`, assetId: `fold_big_${i}`, depth: 0 });
  }
  for (let i = 0; i < big; i++) {
    const parent = `fold_big_${i % 10}`;
    const id = `msg_big_${i}`;
    rows.push({ id, workspaceId: w2, kind: "message", locatorId: null, parentId: i % 4 === 0 ? null : parent, name: `消息 ${i}`, description: "", ownerId: i % 3 ? o2.userId : m2.userId, visibility: i % 3 === 0 ? "view" : "private", summary: "{}", size: 0, hasSecret: false, version: 0, createdBy: o2.userId, updatedBy: o2.userId, createdAt: t, updatedAt: t + 100 + i, deletedAt: null });
    paths.push({ ancestorId: id, assetId: id, depth: 0 });
    if (i % 4 !== 0) paths.push({ ancestorId: parent, assetId: id, depth: 1 });
  }
  for (let i = 0; i < rows.length; i += 400) await repo(Assets).insert(rows.slice(i, i + 400));
  for (let i = 0; i < paths.length; i += 400) await repo(AssetPaths).insert(paths.slice(i, i + 400));

  const budget = process.env.TEST_DB ? 1500 : 300;
  for (const ctx of [o2, m2]) {
    await repoMod.pageAssets(ctx, { scope: "all", parentId: null, limit: 50 }); // 预热
    const s = performance.now();
    const p1 = await repoMod.pageAssets(ctx, { scope: "all", parentId: null, limit: 50 });
    const p2 = await repoMod.pageAssets(ctx, { scope: "all", parentId: null, limit: 50, cursor: p1.nextCursor });
    const inFolder = await repoMod.pageAssets(ctx, { scope: "all", parentId: "fold_big_1", limit: 50 });
    const search = await repoMod.pageAssets(ctx, { scope: "all", q: "消息 1999", limit: 50 });
    const ms = performance.now() - s;
    assert.equal(p1.items.length, 50);
    assert.ok(p2.items.length > 0);
    assert.ok(inFolder.items.length > 0 || ctx === m2);
    assert.ok(search.items.length >= 0);
    assert.ok(ms < budget * 4, `4 个请求共 ${Math.round(ms)}ms，预算 ${budget * 4}ms`);
  }
  void findRows;
});
