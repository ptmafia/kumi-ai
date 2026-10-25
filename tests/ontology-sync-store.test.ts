/**
 * S 按需同步的存储层（server/ontology/sync-store.ts；设计 §2）：
 * - 同步的记录存成本体对象（origin = sync），_oid 与实时取数同一算法；个人信息属性不存；唯一槽不写；
 * - 同值再写跳过（不加版本），改了才写；
 * - 按时间范围读：SQL 先按时间槽放宽一天筛，再按时区精确筛；
 * - 容量到上限：写到上限为止，返回 quota；
 * - 删除一个类型的全部同步数据。sqlite / pg 都跑。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, findRows } from "./helpers/db.ts";
import { prop } from "./helpers/ontology-defs.ts";
import type { ObjectTypeDef } from "../shared/ontology/types.ts";

await setupTestDb("ontology-sync-store");
after(teardownTestDb);
const { assignSlots } = await import("../shared/ontology/slots.ts");
const { objectId, keyOf } = await import("../shared/ontology/ids.ts");
const { upsertSynced, readSynced, countSynced, deleteSynced } = await import("../server/ontology/sync-store.ts");

const ws = "ws_sync_store";
await seedWorkspace({ workspaceId: ws, userId: "u_ss", name: "SS" });

const order: ObjectTypeDef = assignSlots(undefined, {
  name: "order",
  title: "订单",
  kind: "event",
  origin: "source",
  storage: "live",
  primaryKey: ["order_id"],
  titleProperty: "order_id",
  timeProperty: "created_at",
  properties: [prop("order_id", "identifier", { unique: true }), prop("created_at", "datetime"), prop("subtotal", "currency"), prop("email", "email", { pii: "contact" }), prop("utm_campaign", "text", { index: true })],
  sources: [{ id: "o", integration: "shopify", action: "list_orders", input: {}, items: "/x", map: {} }],
});
const row = (id: string, at: string, subtotal: number) => ({ order_id: id, created_at: at, subtotal, email: "a***@x.com", utm_campaign: "spring", _oid: objectId(ws, "order", id), _key: id });

test("写入：origin = sync、_oid 同实时取数、个人信息不存、唯一槽不写；同值跳过，改了才写", async () => {
  const r = await upsertSynced(ws, "onto_core", order, [row("1", "2026-10-01T15:30:00Z", 100), row("2", "2026-10-02T01:00:00Z", 50), row("3", "2026-10-03T12:00:00Z", 80)], { at: 1000 });
  assert.deepEqual(r, { written: 3, unchanged: 0, skipped: 0 });
  const rows = await findRows("onto_objects", { workspaceId: ws, type: "order" });
  assert.equal(rows.length, 3);
  const one = rows.find((x: any) => x.key === "1") as any;
  assert.equal(one.id, objectId(ws, "order", keyOf(order, { order_id: "1" })!));
  assert.equal(one.origin, "sync");
  assert.equal(one.syncedAt, 1000);
  assert.equal(JSON.parse(one.value).email, undefined, "个人信息不存");
  assert.equal(one.u1, null, "唯一槽不写");
  const again = await upsertSynced(ws, "onto_core", order, [row("1", "2026-10-01T15:30:00Z", 100), row("2", "2026-10-02T01:00:00Z", 60)], { at: 2000 });
  assert.deepEqual(again, { written: 1, unchanged: 1, skipped: 0 });
  const two = (await findRows("onto_objects", { workspaceId: ws, type: "order", key: "2" }))[0] as any;
  assert.equal(two.version, 2);
  assert.equal(JSON.parse(two.value).subtotal, 60);
  assert.equal(await countSynced(ws, "order"), 3);
});

test("没有主键的记录跳过", async () => {
  const r = await upsertSynced(ws, "onto_core", order, [{ created_at: "2026-10-01T00:00:00Z", subtotal: 1 }], { at: 3000 });
  assert.deepEqual(r, { written: 0, unchanged: 0, skipped: 1 });
});

test("按时间范围读：按时区划日子（东京 10-02 = UTC 10-01 15:30 起）", async () => {
  const tokyo = await readSynced(ws, order, { range: { from: "2026-10-02", to: "2026-10-02" }, tz: "Asia/Tokyo" });
  assert.deepEqual(tokyo.rows.map((r) => r.order_id).sort(), ["1", "2"]);
  const utc = await readSynced(ws, order, { range: { from: "2026-10-02", to: "2026-10-03" }, tz: "UTC" });
  assert.deepEqual(utc.rows.map((r) => r.order_id).sort(), ["2", "3"]);
  const filtered = await readSynced(ws, order, { range: { from: "2026-10-01", to: "2026-10-03" }, tz: "UTC", where: { order_id: "3" } });
  assert.deepEqual(filtered.rows.map((r) => r.order_id), ["3"]);
  assert.equal(filtered.truncated, false);
});

test("容量到上限：写到上限为止，返回 quota", async () => {
  const prev = process.env.ONTOLOGY_MAX_OBJECTS;
  process.env.ONTOLOGY_MAX_OBJECTS = "5";
  try {
    const r = await upsertSynced(ws, "onto_core", order, ["4", "5", "6", "7"].map((id) => row(id, "2026-10-04T00:00:00Z", 1)), { at: 4000 });
    assert.equal(r.written, 2);
    assert.equal(r.quota, true);
    assert.equal(await countSynced(ws, "order"), 5);
  } finally {
    if (prev === undefined) delete process.env.ONTOLOGY_MAX_OBJECTS;
    else process.env.ONTOLOGY_MAX_OBJECTS = prev;
  }
});

test("删除一个类型的全部同步数据", async () => {
  assert.equal(await deleteSynced(ws, "order"), 5);
  assert.equal(await countSynced(ws, "order"), 0);
});
