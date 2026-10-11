// 发布时对已存对象的检查（计划 M1-5，设计 §1.9）：新加 error 验证规则有违反时不拒绝、返回违反数；加必填且已有空值、加唯一且已有重复、
// 收紧选项时拒绝；去掉有对象的类型给警告。验证规则全量检查（SQL）与写入时（JS）对 live 对端的计数一致。三库同一套断言。
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, seedWorkspace, teardownTestDb } from "./helpers/db.ts";
import { CORE, INITIATIVE, instanceRuntime } from "./helpers/ontology-instances.ts";
import type { Context } from "../server/store.ts";
import type { OntologyDef } from "../shared/ontology/types.ts";

let O: typeof import("../server/ontology/objects.ts");
let L: typeof import("../server/ontology/links.ts");
let C: typeof import("../server/ontology/constraints.ts");
let ctx: Context;
const rt = instanceRuntime();
const ws = "ws_onto_pubdata";

before(async () => {
  await setupTestDb("ontology-publish-data");
  O = await import("../server/ontology/objects.ts");
  L = await import("../server/ontology/links.ts");
  C = await import("../server/ontology/constraints.ts");
  ctx = (await seedWorkspace({ workspaceId: ws, userId: "u_pd" })).ctx;
  const { objectId } = await import("../shared/ontology/ids.ts");
  const a = await O.insertObject(ctx, rt, "marketing_initiative", { code: "a", name: "A", budget: 50, status: "draft" });
  await O.insertObject(ctx, rt, "marketing_initiative", { code: "b", name: "B", budget: 500, status: "draft" });
  await O.insertObject(ctx, rt, "marketing_initiative", { code: "c", name: "C", status: "paused" });
  await O.insertObject(ctx, rt, "budget_line", { amount: 1 });
  await L.link(ctx, rt, "initiative_campaigns", a.object._oid, objectId(ws, "campaign", "meta|1"));
  await L.link(ctx, rt, "initiative_campaigns", a.object._oid, objectId(ws, "campaign", "meta|2"));
});
after(teardownTestDb);

const withInitiative = (patch: (t: typeof INITIATIVE) => typeof INITIATIVE, extra: Partial<OntologyDef> = {}): OntologyDef => ({
  ...CORE,
  ...extra,
  types: CORE.types.map((t) => (t.name === "marketing_initiative" ? patch(structuredClone(t)) : t)),
});
const check = (next: OntologyDef) => C.ontologyDataCheck({ workspaceId: ws, ontologyId: "onto_core", layer: "core", slug: "core", prev: CORE, next });

test("没有数据问题的变更：通过，无警告", async () => {
  const r = await check(CORE);
  assert.deepEqual(r, { problems: [], warnings: [] });
});

test("新加的 error 验证规则有违反：不拒绝，警告里写违反数（含沿关系的一跳聚合，live 对端也计数）", async () => {
  const next: OntologyDef = {
    ...CORE,
    constraints: [
      ...CORE.constraints,
      { name: "small_budget", on: "marketing_initiative", check: "budget == null || budget <= 100", severity: "error", message: "预算不超过 100" },
      { name: "one_campaign", on: "marketing_initiative", check: "count(link.initiative_campaigns) <= 1", severity: "error", message: "最多 1 个" },
    ],
  };
  const r = await check(next);
  assert.deepEqual(r.problems, []);
  const byName = Object.fromEntries(r.warnings.map((w) => [w.params?.name, w.params?.n]));
  assert.deepEqual(byName, { small_budget: 1, one_campaign: 1 });
  assert.ok(r.warnings.every((w) => w.code === "constraint_violations" && w.severity === "warn"));
});

test("加必填且已有空值、收紧选项：拒绝发布，写明属性与数量", async () => {
  const r = await check(withInitiative((t) => ({ ...t, properties: t.properties.map((p) => (p.name === "budget" ? { ...p, required: true } : p)) })));
  assert.equal(r.problems.length, 1);
  assert.equal(r.problems[0].code, "data_invalid");
  assert.equal(r.problems[0].params?.n, 1);
  assert.equal(r.problems[0].params?.property, "预算");
  const r2 = await check(withInitiative((t) => ({ ...t, properties: t.properties.map((p) => (p.name === "status" ? { ...p, options: [{ value: "draft" }] } : p)) })));
  assert.equal(r2.problems[0]?.params?.n, 1);
});

test("加唯一且已有重复：拒绝；组合唯一同理", async () => {
  const r = await check(withInitiative((t) => ({ ...t, properties: t.properties.map((p) => (p.name === "status" ? { ...p, unique: true } : p)) })));
  assert.equal(r.problems.length, 1);
  assert.equal(r.problems[0].code, "data_duplicate");
  assert.equal(r.problems[0].params?.n, 1);
  const r2 = await check(withInitiative((t) => ({ ...t, uniques: [...(t.uniques ?? []), ["status", "end_date"]] })));
  assert.deepEqual(r2.problems, []);
  const r3 = await check(withInitiative((t) => ({ ...t, uniques: [...(t.uniques ?? []), ["status"]] })));
  assert.equal(r3.problems[0]?.code, "data_duplicate");
});

test("去掉有对象的类型：警告写明对象数", async () => {
  const r = await check({ ...CORE, types: CORE.types.filter((t) => t.name !== "budget_line"), links: CORE.links.filter((l) => l.name !== "budget_owner") });
  assert.deepEqual(r.problems, []);
  assert.equal(r.warnings.length, 1);
  assert.equal(r.warnings[0].code, "type_removed_data");
  assert.equal(r.warnings[0].params?.n, 1);
});

test("全量检查与写入检查一致：同一条验证规则，SQL 找到的违反者就是 JS 判为违反的", async () => {
  const { catalogOf } = await import("../server/ontology/catalog.ts");
  const cat = catalogOf(rt);
  const rule = cat.rules.find((r) => r.name === "max_campaigns")!;
  const strict = { ...rule, expr: (await import("../shared/ontology/expr.ts")).parseExpr("count(link.initiative_campaigns) < 2") };
  const v = await C.violators(ws, cat, strict);
  const { objectId } = await import("../shared/ontology/ids.ts");
  assert.deepEqual(v, { count: 1, ids: [objectId(ws, "marketing_initiative", "a")] });
});
