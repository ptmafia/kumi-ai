/**
 * 本体迁移（1758000039000-Ontology）：13 张表三方言建好；可重复执行；关键唯一索引生效；
 * 槽位与 key 是二进制排序（区分大小写、按码点）；大 JSON 列能存超过 64 KB。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";

await setupTestDb("ontology-migration");
after(async () => {
  await teardownTestDb();
});
const { getDataSource, repo, isUniqueViolation } = await import("../server/db/data-source.ts");
const E = await import("../server/db/entities.ts");
const { Ontology1758000039000 } = await import("../server/db/migrations/1758000039000-Ontology.ts");
const ws = "ws_onto_mig";
await seedWorkspace({ workspaceId: ws, userId: "u_om", name: "Onto Mig" });
const t0 = 1_760_000_000_000;

const TABLES = [
  "asset_ontologies", "onto_versions", "onto_objects", "onto_links", "onto_extensions", "onto_object_versions", "onto_violations",
  "onto_identities", "onto_sync_states", "onto_sync_runs", "onto_quarantine", "onto_consents", "onto_suppressions",
];

const rejectsUnique = async (p: Promise<unknown>, label: string) => {
  let err: unknown = null;
  try {
    await p;
  } catch (e) {
    err = e;
  }
  assert.ok(err, `${label}：应当撞唯一索引`);
  assert.ok(isUniqueViolation(err), `${label}：应当被识别为唯一冲突，实际 ${String((err as any)?.message)}`);
};

const obj = (o: Record<string, unknown>) => ({
  workspaceId: ws, ontologyId: "ontology_core", type: "campaign", value: "{}", valueHash: "h", origin: "native", sources: "[]", version: 1,
  createdAt: t0, updatedAt: t0, createdBy: "u_om", updatedBy: "u_om", ...o,
});

test("13 张表都建好了", async () => {
  const q = getDataSource().createQueryRunner();
  try {
    for (const t of TABLES) assert.ok(await q.hasTable(t), `缺表 ${t}`);
  } finally {
    await q.release();
  }
});

test("asset_ontologies：slug 在工作空间内唯一；公共本体每个工作空间只能一行（coreMarker），场景 coreMarker 为空可多行", async () => {
  const r = repo(E.AssetOntologies);
  // 定义正文在对象存储里（迁移 1758000080900），表里是 sha
  const base = { workspaceId: ws, draftSha: "", draftSize: 0, publishedSha: null, publishedSize: null, v: 0, draftHash: "d", publishedHash: null, settings: "{}", publishedAt: null };
  await r.insert({ ...base, id: "ontology_core", layer: "core", slug: "core", coreMarker: 1 });
  await r.insert({ ...base, id: "ontology_s1", layer: "scenario", slug: "marketing", coreMarker: null });
  await r.insert({ ...base, id: "ontology_s2", layer: "scenario", slug: "sales", coreMarker: null });
  await rejectsUnique(r.insert({ ...base, id: "ontology_core2", layer: "core", slug: "core2", coreMarker: 1 }), "第二个公共本体");
  await rejectsUnique(r.insert({ ...base, id: "ontology_s3", layer: "scenario", slug: "marketing", coreMarker: null }), "重复 slug");
  // 另一个工作空间可以有自己的公共本体与同名 slug
  await r.insert({ ...base, workspaceId: "ws_other", id: "ontology_core_o", layer: "core", slug: "core", coreMarker: 1 });
  const { putBlob, getBlobText } = await import("../server/blobs/store.ts");
  const big = await putBlob(ws, JSON.stringify({ pad: "x".repeat(70_000) }));
  await r.update({ id: "ontology_core" }, { draftSha: big.sha, draftSize: big.size, publishedSha: big.sha, publishedSize: big.size });
  const row = await r.findOneByOrFail({ id: "ontology_core" });
  assert.equal(JSON.parse(await getBlobText(ws, row.draftSha)).pad.length, 70_000, "超过 64 KB 的草稿在对象存储里");
  assert.equal(typeof row.v, "number");
});

test("onto_versions：同一本体的 v 唯一", async () => {
  const r = repo(E.OntoVersions);
  const v = { workspaceId: ws, ontologyId: "ontology_core", definitionSha: "", definitionSize: 0, definitionHash: "h", changes: "[]", metricVersions: "{}", kind: "publish", publishedBy: "u_om", publishedAt: t0 };
  await r.insert({ ...v, id: "ov_1", v: 1 });
  await r.insert({ ...v, id: "ov_2", v: 2 });
  await rejectsUnique(r.insert({ ...v, id: "ov_3", v: 2 }), "重复版本号");
  assert.equal(Number((await r.findOneByOrFail({ id: "ov_2" })).publishedAt), t0);
});

test("onto_objects：同一 (ws, type, key) 插两次撞唯一；key 区分大小写；u1 / u2 唯一、可多个空", async () => {
  const r = repo(E.OntoObjects);
  await r.insert(obj({ id: "o_a", key: "A@x.com" }));
  await r.insert(obj({ id: "o_b", key: "a@x.com" })); // 二进制排序：大小写不同是两个键
  await rejectsUnique(r.insert(obj({ id: "o_c", key: "A@x.com" })), "重复 (ws, type, key)");
  await r.insert(obj({ id: "o_d", key: "A@x.com", type: "order" })); // 别的类型不冲突
  await r.insert(obj({ id: "o_e", key: "A@x.com", workspaceId: "ws_other" })); // 别的工作空间不冲突

  await r.update({ id: "o_a" }, { u1: "U-1" });
  await r.update({ id: "o_b" }, { u1: "u-1" }); // 大小写不同不冲突
  await rejectsUnique(r.update({ id: "o_d" }, { type: "campaign", key: "k_d", u1: "U-1" }), "重复 u1");
  await rejectsUnique(r.insert(obj({ id: "o_f", key: "k_f", u2: "x" })).then(() => r.insert(obj({ id: "o_g", key: "k_g", u2: "x" }))), "重复 u2");
  assert.equal(await r.count({ where: { workspaceId: ws, type: "campaign" } }), 3, "o_a、o_b、o_f；u1 / u2 为空的行不互相冲突");
});

test("onto_objects：文本槽二进制排序（大写字母排在小写前、按码点），数值槽 DOUBLE、时间槽读回 number", async () => {
  const r = repo(E.OntoObjects);
  const vals = ["b", "B", "a", "A", "é", "Z"];
  for (const [i, t1] of vals.entries()) await r.insert(obj({ id: `o_s${i}`, type: "sorted", key: `k${i}`, t1, n1: i + 0.25, d1: t0 + i }));
  const rows = await r.find({ where: { workspaceId: ws, type: "sorted" }, order: { t1: "ASC" } });
  assert.deepEqual(rows.map((x: any) => x.t1), ["A", "B", "Z", "a", "b", "é"]);
  assert.equal(rows[0].n1, 3.25);
  assert.equal(typeof rows[0].d1, "number");
  assert.equal(rows[0].d1, t0 + 3);
  const hit = await r.findOneBy({ workspaceId: ws, type: "sorted", t1: "a" });
  assert.equal(hit?.id, "o_s2", "等值比较区分大小写");
  const value = JSON.stringify({ pad: "y".repeat(70_000) });
  await r.update({ id: "o_s0" }, { value, sealed: "z".repeat(70_000), deletedAt: t0, deletedReason: "user", expiresAt: t0 + 1 });
  const got = await r.findOneByOrFail({ id: "o_s0" });
  assert.equal(got.value.length, value.length);
  assert.equal(got.sealed?.length, 70_000);
  assert.equal(got.deletedAt, t0);
});

test("onto_links：同一 (ws, link, fromId, toId) 唯一；反向两条不冲突", async () => {
  const r = repo(E.OntoLinks);
  const l = { workspaceId: ws, ontologyId: "ontology_core", link: "campaign_group", basis: "manual", evidence: "{}", createdAt: t0, createdBy: "u_om", deletedAt: null };
  await r.insert({ ...l, id: "l_1", fromId: "o_a", toId: "o_b" });
  await r.insert({ ...l, id: "l_2", fromId: "o_b", toId: "o_a" });
  await rejectsUnique(r.insert({ ...l, id: "l_3", fromId: "o_a", toId: "o_b" }), "重复关系");
});

test("onto_extensions：同一场景对同一对象只有一行", async () => {
  const r = repo(E.OntoExtensions);
  const x = { workspaceId: ws, ontologyId: "ontology_s1", objectId: "o_a", value: "{}", version: 1, updatedAt: t0, updatedBy: "u_om" };
  await r.insert({ ...x, id: "x_1", t1: "k" });
  await r.insert({ ...x, id: "x_2", ontologyId: "ontology_s2" });
  await rejectsUnique(r.insert({ ...x, id: "x_3" }), "重复扩展");
});

test("onto_object_versions 自增主键；onto_violations 列名 constraintName", async () => {
  const r = repo(E.OntoObjectVersions);
  await r.insert({ workspaceId: ws, objectId: "o_a", version: 1, diff: "{}", origin: "native", by: "u_om", at: t0 });
  await r.insert({ workspaceId: ws, objectId: "o_a", version: 2, diff: "{}", origin: "native", by: "u_om", at: t0 + 1 });
  const rows = await r.find({ where: { workspaceId: ws, objectId: "o_a" }, order: { version: "ASC" } });
  assert.equal(rows.length, 2);
  assert.equal(typeof rows[0].id, "number");
  assert.ok(rows[1].id > rows[0].id);
  assert.equal(rows[1].by, "u_om");

  const v = repo(E.OntoViolations);
  await v.insert({ id: "vi_1", workspaceId: ws, ontologyId: "ontology_core", constraintName: "campaign_name_required", objectId: "o_a", detail: "{}", firstSeenAt: t0, resolvedAt: null });
  assert.equal((await v.findOneByOrFail({ id: "vi_1" })).constraintName, "campaign_name_required");
});

test("P1 预留表的唯一索引：onto_identities、onto_suppressions、onto_consents、onto_sync_states", async () => {
  const idn = repo(E.OntoIdentities);
  const i = { workspaceId: ws, type: "person", namespace: "email_sha256", value: "abc", objectId: "o_a", rule: "person_by_email", createdAt: t0 };
  await idn.insert({ ...i, id: "id_1" });
  await rejectsUnique(idn.insert({ ...i, id: "id_2", objectId: "o_b" }), "重复身份");

  const sup = repo(E.OntoSuppressions);
  const s = { workspaceId: ws, namespace: "email_sha256", value: "abc", createdAt: t0, createdBy: "u_om" };
  await sup.insert({ ...s, id: "su_1" });
  await rejectsUnique(sup.insert({ ...s, id: "su_2" }), "重复屏蔽");

  const con = repo(E.OntoConsents);
  const c = { workspaceId: ws, scope: "{}", text: "全文", signedBy: "u_om", signedAt: t0, revokedAt: null };
  await con.insert({ ...c, id: "co_1", version: 1 });
  await rejectsUnique(con.insert({ ...c, id: "co_2", version: 1 }), "重复同意版本");

  const st = repo(E.OntoSyncStates);
  const ss = { workspaceId: ws, ontologyId: "ontology_core", source: "meta_insights", cursor: null, status: "idle", syncUserId: null, failures: 0, lastRunAt: null, nextRunAt: null, pausedAt: null, lastError: null, updatedAt: t0 };
  await st.insert({ ...ss, id: "ss_1" });
  await rejectsUnique(st.insert({ ...ss, id: "ss_2" }), "同一来源两行同步状态");

  await repo(E.OntoSyncRuns).insert({ id: "sr_1", workspaceId: ws, ontologyId: "ontology_core", source: "meta_insights", status: "ok", counts: "{}", calls: 3, cursorBefore: null, cursorAfter: "c", error: null, startedAt: t0, finishedAt: t0 + 5 });
  await repo(E.OntoQuarantine).insert({ id: "q_1", workspaceId: ws, ontologyId: "ontology_core", source: "meta_insights", externalId: "123", fragment: "{}", reason: "类型转换失败", createdAt: t0 });
  assert.equal(Number((await repo(E.OntoSyncRuns).findOneByOrFail({ id: "sr_1" })).finishedAt), t0 + 5);
});

test("迁移幂等：对已迁移的库再执行一次 up 不报错，数据不动", async () => {
  const q = getDataSource().createQueryRunner();
  try {
    await new Ontology1758000039000().up(q);
  } finally {
    await q.release();
  }
  assert.equal(await repo(E.OntoObjects).count({ where: { workspaceId: ws, type: "sorted" } }), 6);
  assert.equal(await repo(E.AssetOntologies).count({ where: { workspaceId: ws } }), 3);
});

test("down 删掉 13 张表，再 up 能重建", async () => {
  const q = getDataSource().createQueryRunner();
  try {
    await new Ontology1758000039000().down(q);
    for (const t of TABLES) assert.ok(!(await q.hasTable(t)), `down 后还在：${t}`);
    await new Ontology1758000039000().up(q);
    for (const t of TABLES) assert.ok(await q.hasTable(t), `重建后缺：${t}`);
  } finally {
    await q.release();
  }
  await repo(E.OntoObjects).insert(obj({ id: "o_after", key: "k" }));
  await rejectsUnique(repo(E.OntoObjects).insert(obj({ id: "o_after2", key: "k" })), "重建后的唯一索引");
});
