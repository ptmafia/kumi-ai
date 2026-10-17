// 走查 12 N4：场景构建时把公共本体已有的指标原样再存一遍，被当成「修改公共本体」，还把模型没写的 unit 删成空。
// - 和公共本体一模一样的条目不算变更，丢掉；
// - 按字段合并：没写的字段 = 不改；
// - op: add 撞上公共本体已有、内容又不同：退回，告诉模型场景直接能用、要改公共本体用 op: update。
// 三库都跑（DB 部分）。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { baseDef } from "./helpers/ontology-changes.ts";
import { mergeCoreEntries, mergeFields } from "../shared/ontology/core-merge.ts";
import { normalizeChange } from "../shared/ontology/diff.ts";
import type { ChangeOp, OntologyDef } from "../shared/ontology/types.ts";

const ch = (c: Record<string, unknown>) => normalizeChange(c as never) as ChangeOp;
/** 公共本体：预算合计带一个模型重存时容易漏写的字段（走查 12 漏的是 unit: currency:CNY；这里用定义里有的 variantLabel） */
const coreDef = (): OntologyDef => {
  const d = baseDef();
  (d.metrics[0] as unknown as Record<string, unknown>).variantLabel = "人民币口径";
  return d;
};
const budget = () => {
  const { variantLabel: _u, ...m } = coreDef().metrics[0] as unknown as Record<string, unknown>;
  return m;
};

test("mergeFields：没写的沿用，写了的覆盖，null 清空，服务端字段不算", () => {
  assert.deepEqual(mergeFields({ a: 1, b: 2, version: 3 }, { b: 5, c: 6, version: 9 }), { a: 1, b: 5, c: 6, version: 3 });
  assert.deepEqual(mergeFields({ a: 1, b: 2 }, { b: null }), { a: 1 });
});

test("mergeCoreEntries：一样的丢掉；update 按字段合并；add 撞上不同的退回", () => {
  const core = coreDef();
  const same = ch({ op: "add", kind: "metric", name: "budget_total", value: budget() });
  const upd = ch({ op: "update", kind: "metric", name: "budget_total", value: { ...budget(), description: "改过的说明" } });
  const add = ch({ op: "add", kind: "metric", name: "budget_total", value: { ...budget(), description: "改过的说明" } });
  const r = mergeCoreEntries([same, upd, add], core, () => true);
  assert.deepEqual(r.dropped, [0]);
  assert.equal((r.changes[1].value as Record<string, unknown>).variantLabel, "人民币口径", "没写的字段不会被清空");
  assert.equal((r.changes[1].value as Record<string, unknown>).description, "改过的说明");
  assert.deepEqual(r.conflicts.map((c) => [c.index, c.fields]), [[2, ["description"]]]);
  // 不拆进公共本体的不动
  assert.deepEqual(mergeCoreEntries([same], core, () => false).dropped, []);
});

// ── DB：场景里的 save_ontology ──

await setupTestDb("ontology-r12-core-merge");
after(teardownTestDb);
const { saveDraft, getOntology, createScenario } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const { planChangeSet } = await import("../server/ontology/change-set.ts");
const { ctx: owner } = await seedWorkspace({ workspaceId: "ws_r12_core_merge", userId: "u_r12_cm", name: "S" });
const core0 = await getOntology(owner, "core");
await saveDraft(owner, "core", { definition: coreDef(), expectedDraftHash: core0.data.draftHash });
await publish(owner, "core");
const sc = await createScenario(owner, { name: "活动复盘", slug: "promo", uses: ["initiative"] });

const ownMetric = () => ({
  op: "add",
  kind: "metric",
  name: "budget_avg",
  value: { name: "budget_avg", title: "平均预算", description: "每个营销活动平均批了多少预算", type: "derived", expr: "budget_total / 2", dimensions: [], grains: ["day"], timezone: "Asia/Shanghai", perspective: "ours", format: "currency", currency: "CNY" },
});

test("场景里原样再存公共本体已有的指标（漏写一个字段）：不拆成公共本体变更", async () => {
  const p = await planChangeSet(owner, { target: sc.id, changes: [{ op: "add", kind: "metric", name: "budget_total", value: budget() }, ownMetric()] });
  assert.ok(p.ok, p.ok ? "" : p.refusal);
  if (!p.ok) return;
  assert.equal(p.data.split, undefined, "没有拆出公共本体变更");
  assert.equal(p.core, null);
  assert.deepEqual(p.data.groups.flatMap((g) => g.items).map((i) => i.name), ["budget_avg"]);
});

test("只有公共本体已有的指标：退回说明场景直接能用，不出卡", async () => {
  const p = await planChangeSet(owner, { target: sc.id, changes: [{ op: "add", kind: "metric", name: "budget_total", value: budget() }] });
  assert.equal(p.ok, false);
  if (!p.ok) assert.match(p.refusal, /公共本体里已经有.*预算合计/);
});

test("op: add 撞上公共本体已有、只是说明不同（fix/build-from-pack）：不退回，场景按公共本体的用，这一条不随场景保存、也不改公共本体", async () => {
  const p = await planChangeSet(owner, { target: sc.id, changes: [{ op: "add", kind: "metric", name: "budget_total", value: { ...budget(), description: "所有营销活动的预算加起来（¥）" } }, ownMetric()] });
  assert.ok(p.ok, p.ok ? "" : p.refusal);
  if (!p.ok) return;
  assert.equal(p.data.split, undefined);
  assert.deepEqual(p.data.groups.flatMap((g) => g.items).map((i) => i.name), ["budget_avg"]);
  assert.ok(p.notes.some((n) => /预算合计/.test(n)), p.notes.join("\n"));
});

test("op: add 撞上公共本体已有的度量、算法不同：退回，写明不同之处和改法", async () => {
  const m = coreDef().measures[0] as unknown as Record<string, unknown>;
  const p = await planChangeSet(owner, { target: sc.id, changes: [{ op: "add", kind: "measure", name: "budget_sum", value: { ...m, agg: "max" } }, ownMetric()] });
  assert.equal(p.ok, false);
  if (!p.ok) {
    assert.match(p.refusal, /预算合计/);
    assert.match(p.refusal, /"op": "update"/);
  }
});

test("op: update 公共本体已有的指标、漏写一个字段（稳定性 S3：场景里不保存）：给模型照抄的写法已按字段合并，那个字段不丢；按它单独提交公共本体只改说明", async () => {
  const p = await planChangeSet(owner, { target: sc.id, changes: [{ op: "update", kind: "metric", name: "budget_total", value: { ...budget(), description: "所有营销活动的预算加起来，按人民币" } }] });
  assert.equal(p.ok, false);
  if (p.ok) return;
  assert.match(p.refusal, /改的是公共本体/);
  const copied = JSON.parse(/changes 照抄：(\[.*?\])——/.exec(p.refusal)![1]);
  assert.equal(copied[0].value.variantLabel, "人民币口径", "照抄的写法里没写的字段已按公共本体补上");
  const q = await planChangeSet(owner, { changes: copied });
  assert.ok(q.ok, q.ok ? "" : q.refusal);
  if (!q.ok) return;
  const items = q.data.groups.flatMap((g) => g.items);
  assert.equal(items.length, 1);
  assert.ok(!items[0].rows?.some((r) => r.field.includes("variantLabel") || r.before === "人民币口径"), JSON.stringify(items[0].rows));
});
