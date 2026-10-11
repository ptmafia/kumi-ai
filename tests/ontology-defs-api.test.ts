/**
 * 本体定义接口（计划 M1-4，设计 §1.1 / §6.1 / §6.4）：公共本体自动建且唯一、场景建 / 改名 / 转移 / 删除进回收站、
 * 成员只读、草稿乐观锁 409、导入导出往返、通用 /resources 接口拒绝本体。三库都跑（TEST_DB=pg|mysql）。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, countRows, findRows } from "./helpers/db.ts";
import { coreDef } from "./helpers/ontology-defs.ts";

await setupTestDb("ontology-defs-api");
const { handleApi } = await import("../server/api.ts");
const app: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (app.address() as any).port;
after(async () => {
  app.closeAllConnections();
  app.close();
  await teardownTestDb();
});
const { sha } = await import("../server/store");
const { addMember } = await import("./helpers/apps.ts");
const ws = "ws_onto_api";
await seedWorkspace({ workspaceId: ws, userId: "u_oa_owner", name: "OA" });
await addMember(ws, "u_oa_alice", "editor");
await addMember(ws, "u_oa_bob", "editor");
await addMember(ws, "u_oa_mia", "member");
let cookieSeq = 0;
const cookieOf = async (userId: string) => {
  const token = `tok_${userId}_${++cookieSeq}`;
  await insertRow("auth_sessions", { token: sha(token), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=${token}`;
};
const OWNER = await cookieOf("u_oa_owner");
const ALICE = await cookieOf("u_oa_alice");
const BOB = await cookieOf("u_oa_bob");
const MIA = await cookieOf("u_oa_mia");
const call = async (cookie: string, path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, { method, headers: { cookie, "x-workspace-id": ws, "content-type": "application/json", origin: base }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  let parsed: any = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    /* 非 JSON（导出） */
  }
  return { status: r.status, body: parsed };
};
/** 只用团队维护的类型（不需要集成）：营销活动 */
const nativeDef = () => {
  const d = coreDef();
  return { ...d, types: d.types.filter((t) => t.origin === "native"), links: [], measures: [], metrics: [], groupingRules: [], actions: d.actions };
};

test("公共本体：第一次打开自动建，两个请求并发也只有一个", async () => {
  const [a, b] = await Promise.all([call(OWNER, "/ontology"), call(ALICE, "/ontology")]);
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.equal(b.status, 200, JSON.stringify(b.body));
  assert.equal(a.body.core.id, b.body.core.id);
  assert.equal(a.body.core.layer, "core");
  assert.equal(a.body.core.v, 0);
  assert.deepEqual(a.body.scenarios, []);
  assert.equal(await countRows("asset_ontologies", { workspaceId: ws }), 1);
  assert.equal(await countRows("assets", { workspaceId: ws, kind: "ontology" }), 1);
  // 公共本体归工作空间所有者
  const detail = await call(ALICE, "/ontology/core");
  assert.equal(detail.status, 200, JSON.stringify(detail.body));
  assert.equal(detail.body.id, a.body.core.id);
  assert.equal(detail.body.ownerId, "u_oa_owner");
  assert.equal(detail.body.data.layer, "core");
  assert.equal(detail.body.data.v, 0);
  assert.deepEqual(detail.body.data.draft.types, []);
  // 编辑者能改草稿、不能发布公共本体；所有者都能
  assert.equal(detail.body.canEdit, true);
  assert.equal(detail.body.canPublish, false);
  const mine = await call(OWNER, `/ontology/${a.body.core.id}`);
  assert.equal(mine.body.canPublish, true);
});

test("成员只读：能看，不能改草稿、不能建场景、不能发布", async () => {
  const seen = await call(MIA, "/ontology/core");
  assert.equal(seen.status, 200);
  assert.equal(seen.body.canEdit, false);
  assert.equal(seen.body.canPublish, false);
  assert.equal((await call(MIA, "/ontology/core/draft", "PUT", { definition: nativeDef(), expectedDraftHash: seen.body.data.draftHash })).status, 403);
  assert.equal((await call(MIA, "/ontology/scenarios", "POST", { name: "偷偷建", slug: "sneaky" })).status, 403);
  assert.equal((await call(MIA, "/ontology/core/publish", "POST", { expectedDraftHash: seen.body.data.draftHash })).status, 403);
  assert.equal((await call(MIA, "/ontology/core/import", "POST", { definition: nativeDef() })).status, 403);
});

test("草稿：变更与整份定义都能保存；草稿哈希对不上 409，details 带当前哈希", async () => {
  const cur = await call(ALICE, "/ontology/core");
  const h0 = cur.body.data.draftHash;
  const saved = await call(ALICE, "/ontology/core/draft", "PUT", {
    changes: [{ op: "add", kind: "type", name: "marketing_initiative", value: nativeDef().types[0] }],
    expectedDraftHash: h0,
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.notEqual(saved.body.data.draftHash, h0);
  assert.equal(saved.body.data.draft.types[0].name, "marketing_initiative");
  // 旧哈希再存：冲突
  const stale = await call(BOB, "/ontology/core/draft", "PUT", { definition: nativeDef(), expectedDraftHash: h0 });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.code, "conflict");
  assert.equal(stale.body.details.draftHash, saved.body.data.draftHash);
  // 形状不对：400，带问题清单
  const bad = await call(ALICE, "/ontology/core/draft", "PUT", { definition: { types: [{ name: "x", kind: "thing" }] }, expectedDraftHash: saved.body.data.draftHash });
  assert.equal(bad.status, 400);
  assert.ok(Array.isArray(bad.body.details.issues) && bad.body.details.issues.length > 0);
  // 变更应用不了（改一个不存在的类型）：400
  const missing = await call(ALICE, "/ontology/core/draft", "PUT", { changes: [{ op: "update", kind: "type", name: "ghost", value: { name: "ghost" } }], expectedDraftHash: saved.body.data.draftHash });
  assert.equal(missing.status, 400);
  // 列表摘要：有未发布的改动
  const list = await call(ALICE, "/ontology");
  assert.equal(list.body.core.dirty, true);
  assert.equal(list.body.core.types, 1);
});

test("导入导出：导入整份定义成为草稿；导出草稿与已发布版本，往返一致", async () => {
  const cur = await call(ALICE, "/ontology/core");
  const imported = await call(ALICE, "/ontology/core/import", "POST", { definition: nativeDef(), expectedDraftHash: cur.body.data.draftHash });
  assert.equal(imported.status, 200, JSON.stringify(imported.body));
  assert.ok(Array.isArray(imported.body.changes), "导入返回相对原草稿的差异");
  const exported = await call(ALICE, "/ontology/core/export");
  assert.equal(exported.status, 200);
  assert.equal(exported.body.layer, "core");
  assert.deepEqual(exported.body.definition.types, nativeDef().types);
  // 导出的再导入：草稿哈希不变
  const again = await call(ALICE, "/ontology/core/import", "POST", { definition: exported.body.definition, expectedDraftHash: imported.body.data.draftHash });
  assert.equal(again.body.data.draftHash, imported.body.data.draftHash);
  assert.deepEqual(again.body.changes, []);
  // 发布后导出 v1：带服务端分配的槽位，再导入也不变
  const pub = await call(OWNER, "/ontology/core/publish", "POST", { expectedDraftHash: again.body.data.draftHash });
  assert.equal(pub.status, 200, JSON.stringify(pub.body));
  assert.equal(pub.body.v, 1);
  const v1 = await call(ALICE, "/ontology/core/export?v=1");
  assert.equal(v1.body.v, 1);
  const back = await call(ALICE, "/ontology/core/import", "POST", { definition: v1.body.definition, expectedDraftHash: pub.body.data.draftHash });
  assert.deepEqual(back.body.changes, []);
  assert.equal(back.body.data.draftHash, pub.body.data.publishedHash);
  assert.equal((await call(ALICE, "/ontology/core/export?v=9")).status, 404);
  const versions = await call(MIA, "/ontology/core/versions");
  assert.equal(versions.status, 200);
  assert.deepEqual(versions.body.map((x: any) => x.v), [1]);
});

test("场景：建、改名、转移负责人、删除进回收站；公共本体有场景时不能删", async () => {
  const created = await call(ALICE, "/ontology/scenarios", "POST", { name: "大促复盘", slug: "big_promo", description: "双 11", uses: ["marketing_initiative"] });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.id;
  assert.equal(created.body.ownerId, "u_oa_alice");
  assert.equal(created.body.data.layer, "scenario");
  assert.equal(created.body.data.slug, "big_promo");
  assert.deepEqual(created.body.data.draft.uses, ["marketing_initiative"]);
  assert.equal(created.body.canPublish, true, "场景所有者能发布");
  // 标识重复、不合法、用了 core
  assert.equal((await call(BOB, "/ontology/scenarios", "POST", { name: "另一个", slug: "big_promo" })).status, 409);
  assert.equal((await call(BOB, "/ontology/scenarios", "POST", { name: "坏标识", slug: "Bad-Slug" })).status, 400);
  assert.equal((await call(BOB, "/ontology/scenarios", "POST", { name: "公共", slug: "core" })).status, 400);
  assert.equal((await call(BOB, "/ontology/scenarios", "POST", { name: "引用不存在的", slug: "ghosts", uses: ["ghost"] })).status, 400);
  // 编辑者能改场景（场景对成员可查看、编辑者可编辑）
  const renamed = await call(BOB, `/ontology/${id}`, "PATCH", { name: "双 11 复盘", description: "2026" });
  assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
  assert.equal(renamed.body.name, "双 11 复盘");
  // 转移负责人：要能管理（负责人自己）
  assert.equal((await call(BOB, `/ontology/${id}`, "PATCH", { ownerId: "u_oa_bob" })).status, 403);
  const moved = await call(ALICE, `/ontology/${id}`, "PATCH", { ownerId: "u_oa_bob" });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  assert.equal(moved.body.ownerId, "u_oa_bob");
  // 公共本体不能转移
  assert.equal((await call(OWNER, "/ontology/core", "PATCH", { ownerId: "u_oa_alice" })).status, 400);
  const list = await call(MIA, "/ontology");
  assert.deepEqual(list.body.scenarios.map((s: any) => s.slug), ["big_promo"]);
  // 公共本体有场景：不能删
  const coreDel = await call(OWNER, "/ontology/core", "DELETE");
  assert.equal(coreDel.status, 409);
  // 删场景：进回收站，总览里不再出现，标识释放之前不能再用
  const del = await call(BOB, `/ontology/${id}`, "DELETE");
  assert.equal(del.status, 200, JSON.stringify(del.body));
  assert.ok((await call(BOB, "/assets?scope=trash")).body.items.some((x: any) => x.id === id));
  assert.deepEqual((await call(MIA, "/ontology")).body.scenarios, []);
  assert.equal((await call(MIA, `/ontology/${id}`)).status, 404);
  // 恢复后又能看到
  assert.equal((await call(BOB, `/assets/${id}/restore`, "POST")).status, 200);
  assert.equal((await call(MIA, "/ontology")).body.scenarios.length, 1);
  // 审计
  const actions = (await findRows("audit", { workspaceId: ws })).map((r: any) => r.action);
  for (const a of ["ontology.scenario.create", "ontology.scenario.update", "ontology.scenario.transfer", "ontology.scenario.delete", "ontology.publish"]) assert.ok(actions.includes(a), `缺审计 ${a}`);
  // 审计页：本体条目补上名称与类型（server/audit-view.ts 的 assetIdOf）
  const audit = await call(OWNER, "/audit");
  const entry = audit.body.entries.find((e: any) => e.action === "ontology.scenario.create");
  assert.equal(entry.targetName, "双 11 复盘");
  assert.equal(entry.targetKind, "ontology");
});

test("设置：编辑者能改时区等；个人信息名单只有所有者能改", async () => {
  const s = await call(ALICE, "/ontology/core", "PATCH", { settings: { timezone: "Asia/Tokyo", values: { meta_account_id: "act_1" } } });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.equal(s.body.data.settings.timezone, "Asia/Tokyo");
  assert.equal(s.body.data.settings.autoApply, true);
  assert.equal(s.body.data.settings.values.meta_account_id, "act_1");
  assert.equal((await call(ALICE, "/ontology/core", "PATCH", { settings: { piiAccess: ["u_oa_alice"] } })).status, 403);
  assert.equal((await call(ALICE, "/ontology/core", "PATCH", { settings: { timezone: "Mars/Base" } })).status, 400);
  const pii = await call(OWNER, "/ontology/core", "PATCH", { settings: { piiAccess: ["u_oa_alice"] } });
  assert.equal(pii.status, 200, JSON.stringify(pii.body));
  assert.deepEqual(pii.body.data.settings.piiAccess, ["u_oa_alice"]);
  const actions = (await findRows("audit", { workspaceId: ws })).map((r: any) => r.action);
  assert.ok(actions.includes("ontology.pii_access"));
});

test("设置（界面的本体设置表单走这里）：保存后立即生效，不进草稿、不改发布状态和版本；来源参数整组替换（清空的项去掉）；成员不能改", async () => {
  const before = (await call(ALICE, "/ontology/core")).body;
  const s = await call(ALICE, "/ontology/core", "PATCH", { settings: { values: { meta_account_id: "act_2", google_customer_id: "123" }, timezone: "Asia/Shanghai", currency: "CNY" } });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.deepEqual(s.body.data.settings.values, { meta_account_id: "act_2", google_customer_id: "123" });
  assert.equal(s.body.data.draftHash, before.data.draftHash, "草稿不变");
  assert.equal(s.body.data.v, before.data.v, "不发布新版本");
  assert.equal(s.body.data.publishedHash, before.data.publishedHash);
  const cleared = await call(ALICE, "/ontology/core", "PATCH", { settings: { values: { meta_account_id: "act_2" } } });
  assert.deepEqual(cleared.body.data.settings.values, { meta_account_id: "act_2" }, "没给的项清掉");
  assert.equal(cleared.body.data.settings.timezone, "Asia/Shanghai", "没给的设置保持原样");
  assert.equal((await call(MIA, "/ontology/core", "PATCH", { settings: { values: { meta_account_id: "x" } } })).status, 403);
  assert.equal((await call(MIA, "/ontology/core")).body.data.settings.values.meta_account_id, "act_2", "成员能看到设置");
});

test("通用 /resources 接口拒绝本体：400 use_ontology_api", async () => {
  const coreId = (await call(OWNER, "/ontology")).body.core.id;
  const created = await call(OWNER, "/resources", "POST", { kind: "ontology", name: "x", data: {} });
  assert.equal(created.status, 400);
  assert.equal(created.body.code, "use_ontology_api");
  const put = await call(OWNER, `/resources/${coreId}`, "PUT", { kind: "agent", name: "x", data: {} });
  assert.equal(put.status, 400);
  assert.equal(put.body.code, "use_ontology_api");
  const rolled = await call(OWNER, `/resources/${coreId}/rollback`, "POST", { version: 1 });
  assert.equal(rolled.status, 400);
  assert.equal(rolled.body.code, "use_ontology_api");
  const del = await call(OWNER, `/resources/${coreId}`, "DELETE");
  assert.equal(del.status, 400);
  assert.equal(del.body.code, "use_ontology_api");
  // 列表与 bootstrap 里有本体的摘要（不带定义全文）
  const list = await call(OWNER, "/resources");
  const o = list.body.find((r: any) => r.id === coreId);
  assert.ok(o, "配置列表里有本体");
  assert.equal(o.data.draft, undefined);
  assert.equal(o.data._summary, true);
});

test("总览：每个本体带绑定它的 Agent 数（列表里显示，不用逐个打开）", async () => {
  const created = await call(ALICE, "/ontology/scenarios", "POST", { name: "投放优化", slug: "ads_opt" });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const { addResource } = await import("../server/store");
  const { defaultAgent } = await import("../shared/types");
  await addResource({ workspaceId: ws, userId: "u_oa_owner", role: "owner" }, "agent", "投放分析", { ...defaultAgent, providerId: "demo", ontology: { ids: [created.body.id] } } as any);
  const list = (await call(MIA, "/ontology")).body;
  assert.equal(list.scenarios.find((s: any) => s.id === created.body.id).agents, 1);
  assert.equal(list.core.agents, 0);
});

test("公共本体删除：先删场景；进回收站时对象立即进入删除，总览不再自动重建", async () => {
  const sc = (await call(OWNER, "/ontology")).body.scenarios;
  for (const s of sc) {
    assert.equal((await call(OWNER, `/ontology/${s.id}`, "DELETE")).status, 200);
    assert.equal((await call(OWNER, `/assets/${s.id}?purge=1`, "DELETE")).status, 200);
  }
  const coreId = (await call(OWNER, "/ontology")).body.core.id;
  // 编辑者不能删公共本体（要能管理）
  assert.equal((await call(ALICE, "/ontology/core", "DELETE")).status, 403);
  const del = await call(OWNER, "/ontology/core", "DELETE");
  assert.equal(del.status, 200, JSON.stringify(del.body));
  const after1 = await call(OWNER, "/ontology");
  assert.equal(after1.body.core, null);
  assert.equal(after1.body.coreTrashed.id, coreId);
  // 彻底删除后重新打开：建新的空公共本体
  assert.equal((await call(OWNER, `/assets/${coreId}?purge=1`, "DELETE")).status, 200);
  assert.equal(await countRows("onto_versions", { workspaceId: ws }), 0);
  const fresh = await call(OWNER, "/ontology");
  assert.notEqual(fresh.body.core.id, coreId);
  assert.equal(fresh.body.core.v, 0);
});
