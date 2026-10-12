// 本体对象（native）的存储（计划 M1-5，设计 §1.4、§1.7）：增删改与版本、乐观锁、唯一（并发）、状态流转与 guard、一跳验证规则、
// 软删、关系撤销软删、基数、场景扩展隔离、warn 记违反、来源类型只读、保留期。三库同一套断言。
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { countRows, findRows, setupTestDb, seedWorkspace, teardownTestDb, updateRows } from "./helpers/db.ts";
import { instanceRuntime } from "./helpers/ontology-instances.ts";
import type { Context } from "../server/store.ts";

let O: typeof import("../server/ontology/objects.ts");
let L: typeof import("../server/ontology/links.ts");
let R: typeof import("../server/ontology/retention.ts");
let ctx: Context;
const rt = instanceRuntime();
const ws = "ws_onto_inst";

before(async () => {
  await setupTestDb("ontology-instances");
  O = await import("../server/ontology/objects.ts");
  L = await import("../server/ontology/links.ts");
  R = await import("../server/ontology/retention.ts");
  ctx = (await seedWorkspace({ workspaceId: ws, userId: "u_inst" })).ctx;
});
after(teardownTestDb);

const code = (c: string, extra?: (e: any) => boolean) => (e: any) => {
  assert.equal(e.code, c, `${e.code}: ${e.message}`);
  return extra ? extra(e) : true;
};
const { objectId } = await import("../shared/ontology/ids.ts");
const campaign = (id: string) => objectId(ws, "campaign", `meta|${id}`);

test("增删改与版本：没变不加版本；每次真实变更 version + 1 并记一条历史；删除后查不到", async () => {
  const { object: a } = await O.insertObject(ctx, rt, "marketing_initiative", { code: "001", name: "双11", status: "draft", start_date: "2026-11-01" });
  assert.equal(a._oid, objectId(ws, "marketing_initiative", "001"));
  assert.equal(a._version, 1);
  assert.equal(a.name, "双11");
  assert.equal(a.end_date, null);
  const same = await O.updateObject(ctx, rt, a._oid, { name: "双11" }, { expectedVersion: 1 });
  assert.equal(same.object._version, 1);
  assert.equal(same.object._updatedAt, a._updatedAt);
  const b = await O.updateObject(ctx, rt, a._oid, { end_date: "2026-11-12", budget: 500 }, { expectedVersion: 1 });
  assert.equal(b.object._version, 2);
  assert.equal(b.object.budget, 500);
  const versions = await findRows("onto_object_versions", { workspaceId: ws, objectId: a._oid });
  assert.deepEqual(versions.map((v: any) => Number(v.version)).sort(), [1, 2]);
  const diff = JSON.parse(versions.find((v: any) => Number(v.version) === 2).diff);
  assert.deepEqual(diff.changes.budget, [null, 500]);
  assert.equal((await O.getObject(ctx, rt, a._oid))?.budget, 500);
  assert.deepEqual((await O.queryObjects(ctx, rt, "marketing_initiative", { where: { code: "001" } })).rows.map((r) => r._oid), [a._oid]);
  // 主键不能改
  await assert.rejects(O.updateObject(ctx, rt, a._oid, { code: "002" }), code("primary_key_immutable"));
  // 删除：查不到，历史多一条
  assert.equal(await O.deleteObject(ctx, rt, a._oid), true);
  assert.equal(await O.getObject(ctx, rt, a._oid), null);
  assert.deepEqual((await O.queryObjects(ctx, rt, "marketing_initiative", { where: { code: "001" } })).rows, []);
  assert.equal(await countRows("onto_object_versions", { workspaceId: ws, objectId: a._oid }), 3);
  await assert.rejects(O.updateObject(ctx, rt, a._oid, { name: "x" }), code("object_not_found"));
  // 同一主键再建：复用这一行（撤销软删），版本接着加
  const { object: again } = await O.insertObject(ctx, rt, "marketing_initiative", { code: "001", name: "双11 重建" });
  assert.equal(again._oid, a._oid);
  assert.equal(again._version, 4);
  assert.equal(again.budget, null);
});

test("乐观锁：expectedVersion 不一致 → 409 conflict，带当前版本", async () => {
  const { object: a } = await O.insertObject(ctx, rt, "marketing_initiative", { code: "lock", name: "锁" });
  await O.updateObject(ctx, rt, a._oid, { budget: 1 }, { expectedVersion: 1 });
  await assert.rejects(O.updateObject(ctx, rt, a._oid, { budget: 2 }, { expectedVersion: 1 }), code("conflict", (e) => e.status === 409 && e.details.version === 2));
});

test("唯一与组合唯一：并发两个写只成功一个，失败的是 409 unique_violation 并带属性名", async () => {
  const one = (c: string, extra: Record<string, unknown>) => O.insertObject(ctx, rt, "marketing_initiative", { code: c, name: `n-${c}`, ...extra });
  let r = await Promise.allSettled([one("u1", { slug: "same" }), one("u2", { slug: "same" })]);
  assert.equal(r.filter((x) => x.status === "fulfilled").length, 1);
  const bad = r.find((x) => x.status === "rejected") as PromiseRejectedResult;
  assert.equal(bad.reason.code, "unique_violation");
  assert.equal(bad.reason.status, 409);
  assert.deepEqual(bad.reason.details.properties, ["slug"]);
  r = await Promise.allSettled([
    O.insertObject(ctx, rt, "marketing_initiative", { code: "c1", name: "同名", start_date: "2026-01-01" }),
    O.insertObject(ctx, rt, "marketing_initiative", { code: "c2", name: "同名", start_date: "2026-01-01" }),
  ]);
  assert.equal(r.filter((x) => x.status === "fulfilled").length, 1);
  assert.deepEqual((r.find((x) => x.status === "rejected") as PromiseRejectedResult).reason.details.properties, ["name", "start_date"]);
  // 同一主键并发
  r = await Promise.allSettled([one("pk", {}), one("pk", {})]);
  assert.equal(r.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal((r.find((x) => x.status === "rejected") as PromiseRejectedResult).reason.code, "unique_violation");
  // 删掉之后唯一值可以再用
  const kept = (await O.queryObjects(ctx, rt, "marketing_initiative", { where: { slug: "same" } })).rows[0];
  await O.deleteObject(ctx, rt, kept._oid);
  await one("u3", { slug: "same" });
});

test("对象级验证规则（error 拒绝、warn 记违反并在改正后关闭）、来源类型只读、配额", async () => {
  await assert.rejects(
    O.insertObject(ctx, rt, "marketing_initiative", { code: "d1", name: "x", start_date: "2026-11-02", end_date: "2026-11-01" }),
    code("constraint_violation", (e) => e.status === 400 && e.message === "结束日期不能早于开始日期" && e.details.constraint === "dates_ordered"),
  );
  const w = await O.insertObject(ctx, rt, "marketing_initiative", { code: "w1", name: "超预算", budget: 5000 });
  assert.deepEqual(w.warnings.map((x) => x.name), ["budget_cap"]);
  let v = await findRows("onto_violations", { workspaceId: ws, objectId: w.object._oid });
  assert.equal(v.length, 1);
  assert.equal(v[0].constraintName, "budget_cap");
  assert.equal(v[0].resolvedAt, null);
  await O.updateObject(ctx, rt, w.object._oid, { budget: 10 });
  v = await findRows("onto_violations", { workspaceId: ws, objectId: w.object._oid });
  assert.ok(v[0].resolvedAt > 0);
  await assert.rejects(O.insertObject(ctx, rt, "campaign", { platform: "meta", external_id: "1", name: "x" }), code("source_readonly", (e) => e.status === 400 && e.params.source === "meta-ads"));
  // 配额：工作空间对象数上限
  process.env.ONTOLOGY_MAX_OBJECTS = "1";
  await assert.rejects(O.insertObject(ctx, rt, "budget_line", { amount: 1 }), code("quota_exceeded", (e) => e.status === 413));
  delete process.env.ONTOLOGY_MAX_OBJECTS;
  await assert.rejects(O.insertObject(ctx, rt, "nope", {}), code("unknown_type"));
});

test("状态流转与 guard；一跳验证规则 count(link.x) 在写关系时也检查", async () => {
  const { object: a } = await O.insertObject(ctx, rt, "marketing_initiative", { code: "s1", name: "流转", status: "draft" });
  await assert.rejects(O.updateObject(ctx, rt, a._oid, { status: "paused" }), code("constraint_violation", (e) => e.details.kind === "transition"));
  await assert.rejects(O.updateObject(ctx, rt, a._oid, { status: "active" }), code("constraint_violation", (e) => e.message === "先关联至少一个广告活动"));
  await L.link(ctx, rt, "initiative_campaigns", a._oid, campaign("c1"));
  await assert.rejects(O.updateObject(ctx, rt, a._oid, { status: "active" }), code("constraint_violation"));
  await O.updateObject(ctx, rt, a._oid, { status: "active", start_date: "2026-11-01" });
  await O.updateObject(ctx, rt, a._oid, { status: "ended" });
  await assert.rejects(O.updateObject(ctx, rt, a._oid, { status: "active" }), code("constraint_violation", (e) => e.details.kind === "transition"));
  // 一跳：最多 2 个广告活动
  await L.link(ctx, rt, "initiative_campaigns", a._oid, campaign("c2"));
  await assert.rejects(L.link(ctx, rt, "initiative_campaigns", a._oid, campaign("c3")), code("constraint_violation", (e) => e.details.constraint === "max_campaigns"));
  assert.equal((await L.linksOf(ctx, a._oid)).length, 2);
});

test("关系：撤销软删复用同一行；many_to_one / one_to_many 违反拒绝；删除对象连带软删关系；linkedIds", async () => {
  const { object: a } = await O.insertObject(ctx, rt, "marketing_initiative", { code: "l1", name: "A" });
  const { object: b } = await O.insertObject(ctx, rt, "marketing_initiative", { code: "l2", name: "B" });
  const first = await L.link(ctx, rt, "initiative_campaigns", a._oid, campaign("x1"), { evidence: { rule: "utm", value: "x" } });
  assert.equal(await L.unlink(ctx, rt, first.id), true);
  assert.deepEqual(await L.linksOf(ctx, a._oid), []);
  const again = await L.link(ctx, rt, "initiative_campaigns", a._oid, campaign("x1"));
  assert.equal(again.id, first.id);
  assert.equal(await countRows("onto_links", { workspaceId: ws, fromId: a._oid }), 1);
  // 重复关联同一对：幂等
  assert.equal((await L.link(ctx, rt, "initiative_campaigns", a._oid, campaign("x1"))).id, first.id);
  // one_to_many：一个广告活动只能属于一个营销活动
  await assert.rejects(L.link(ctx, rt, "initiative_campaigns", b._oid, campaign("x1")), code("cardinality", (e) => e.status === 409));
  // many_to_one：预算行只能归属一个营销活动
  const { object: line } = await O.insertObject(ctx, rt, "budget_line", { amount: 10, note: "首批" });
  assert.match(line._key, /^[0-9a-f-]{36}$/);
  await L.link(ctx, rt, "budget_owner", line._oid, a._oid);
  await assert.rejects(L.link(ctx, rt, "budget_owner", line._oid, b._oid), code("cardinality"));
  // required：不能解除最后一条
  const owner = (await L.linksOf(ctx, line._oid))[0];
  await assert.rejects(L.unlink(ctx, rt, owner.id), code("link_required"));
  // 对端类型不对、对象不存在
  await assert.rejects(L.link(ctx, rt, "budget_owner", line._oid, line._oid), code("link_endpoint"));
  await assert.rejects(L.link(ctx, rt, "nope", a._oid, b._oid), code("unknown_link"));
  const ids = await L.linkedIds(ctx, "initiative_campaigns", [a._oid, b._oid]);
  assert.deepEqual(ids.get(a._oid), [campaign("x1")]);
  assert.deepEqual(await L.linkedIds(ctx, "initiative_campaigns", [campaign("x1")], "in").then((m) => m.get(campaign("x1"))), [a._oid]);
  // 删除对象：关系一并软删
  await O.deleteObject(ctx, rt, a._oid);
  assert.deepEqual(await L.linksOf(ctx, a._oid), []);
  assert.deepEqual((await L.linkedIds(ctx, "initiative_campaigns", [a._oid])).get(a._oid) ?? [], []);
});

test("场景扩展：值存在 onto_extensions，只在本场景里可见、可查；场景验证规则只在本场景生效", async () => {
  const { object: a } = await O.insertObject(ctx, rt, "marketing_initiative", { code: "e1", name: "扩展" });
  const r = await O.updateObject(ctx, rt, a._oid, { tier: "gold" }, { scenario: "promo" });
  assert.equal(r.object.tier, "gold");
  assert.equal(r.object._version, 2);
  await O.updateObject(ctx, rt, a._oid, { tier: "silver" }, { scenario: "onto_other" });
  assert.equal((await O.getObject(ctx, rt, a._oid, { scenario: "promo" }))?.tier, "gold");
  assert.equal((await O.getObject(ctx, rt, a._oid, { scenario: "other" }))?.tier, "silver");
  assert.equal((await O.getObject(ctx, rt, a._oid))?.tier, undefined);
  assert.deepEqual((await O.queryObjects(ctx, rt, "marketing_initiative", { where: { tier: "gold" }, scenario: "promo" })).rows.map((x) => x._oid), [a._oid]);
  assert.deepEqual((await O.queryObjects(ctx, rt, "marketing_initiative", { where: { tier: "gold" }, scenario: "other" })).rows, []);
  // 不带场景时没有扩展属性
  await assert.rejects(O.queryObjects(ctx, rt, "marketing_initiative", { where: { tier: "gold" } }), code("unknown_column"));
  await assert.rejects(O.updateObject(ctx, rt, a._oid, { tier: "gold" }), code("unknown_property"));
  await assert.rejects(O.updateObject(ctx, rt, a._oid, { tier: "iron" }, { scenario: "promo" }), code("constraint_violation"));
  // 场景自己的类型
  const { object: t } = await O.insertObject(ctx, rt, "promo.target", { name: "华东" });
  assert.equal(t._type, "promo.target");
  assert.equal((await findRows("onto_objects", { id: t._oid }))[0].ontologyId, "onto_promo");
});

test("保留期：软删 30 天的对象 / 关系 / 历史 / 违反、expiresAt 到期的对象彻底删除；未到期的不动", async () => {
  const { object: old } = await O.insertObject(ctx, rt, "marketing_initiative", { code: "r1", name: "旧", budget: 9999 });
  const { object: fresh } = await O.insertObject(ctx, rt, "marketing_initiative", { code: "r2", name: "新" });
  const { object: exp } = await O.insertObject(ctx, rt, "marketing_initiative", { code: "r3", name: "到期" });
  await L.link(ctx, rt, "initiative_campaigns", old._oid, campaign("r1"));
  await O.deleteObject(ctx, rt, old._oid);
  await O.deleteObject(ctx, rt, fresh._oid);
  const t = Date.now();
  await updateRows("onto_objects", { id: old._oid }, { deletedAt: t - 31 * 86_400_000 });
  await updateRows("onto_links", { fromId: old._oid }, { deletedAt: t - 31 * 86_400_000 });
  await updateRows("onto_objects", { id: exp._oid }, { expiresAt: t - 1000 });
  const n = await R.pruneOntology({ now: t, batch: 1 });
  assert.ok(n >= 2);
  assert.equal(await countRows("onto_objects", { id: old._oid }), 0);
  assert.equal(await countRows("onto_objects", { id: exp._oid }), 0);
  assert.equal(await countRows("onto_objects", { id: fresh._oid }), 1);
  assert.equal(await countRows("onto_links", { fromId: old._oid }), 0);
  assert.equal(await countRows("onto_object_versions", { objectId: old._oid }), 0);
  assert.equal(await countRows("onto_violations", { objectId: old._oid }), 0);
  assert.ok((await countRows("onto_object_versions", { objectId: fresh._oid })) > 0);
});
