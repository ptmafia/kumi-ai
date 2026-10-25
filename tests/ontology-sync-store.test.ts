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

test("邮箱、电话类型的属性没标个人信息也不存", async () => {
  const t = assignSlots(undefined, { ...order, name: "lead", title: "线索", properties: [prop("order_id", "identifier", { unique: true }), prop("created_at", "datetime"), prop("mail", "email"), prop("tel", "phone")] }) as ObjectTypeDef;
  await upsertSynced(ws, "onto_core", t, [{ order_id: "x1", created_at: "2026-10-01T00:00:00Z", mail: "a@x.com", tel: "+81 90" }], { at: 1 });
  const v = JSON.parse(((await findRows("onto_objects", { workspaceId: ws, type: "lead" })) as any[])[0].value);
  assert.equal(v.mail, undefined);
  assert.equal(v.tel, undefined);
  assert.equal(await deleteSynced(ws, "lead"), 1);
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

test("读到上限：范围外的行不占名额；取满了标截断（代码复核：放宽进来的行占了名额时漏标）", async () => {
  // 1（10-01 15:30）、4、5（10-04 00:00）在范围外但离得近；范围内只有 2、3
  const r = await readSynced(ws, order, { range: { from: "2026-10-02", to: "2026-10-03" }, tz: "UTC", max: 1 });
  assert.equal(r.rows.length, 1);
  assert.equal(r.truncated, true);
  const all = await readSynced(ws, order, { range: { from: "2026-10-02", to: "2026-10-03" }, tz: "UTC", max: 2 });
  assert.deepEqual(all.rows.map((x) => x.order_id).sort(), ["2", "3"]);
  assert.equal(all.truncated, false, "范围内正好 2 行：不算截断");
  // 东京：10-02 从 UTC 10-01 15:00 开始，1 号在里面
  const tokyo = await readSynced(ws, order, { range: { from: "2026-10-02", to: "2026-10-02" }, tz: "Asia/Tokyo", max: 2 });
  assert.deepEqual(tokyo.rows.map((x) => x.order_id).sort(), ["1", "2"]);
  assert.equal(tokyo.truncated, false);
  const roomy = await readSynced(ws, order, { range: { from: "2026-10-02", to: "2026-10-03" }, tz: "UTC", max: 10 });
  assert.equal(roomy.truncated, false);
  // 条件（where）照 stored 查询的写法，在读出来的行上筛
  const w = await readSynced(ws, order, { range: { from: "2026-10-01", to: "2026-10-04" }, tz: "UTC", where: { subtotal: { gte: 60 } } });
  assert.deepEqual(w.rows.map((x) => x.order_id).sort(), ["1", "2", "3"]);
});

test("同值再写：只批量刷新同步时刻", async () => {
  const before = (await findRows("onto_objects", { workspaceId: ws, type: "order" })) as any[];
  const r = await upsertSynced(ws, "onto_core", order, before.map((x) => ({ ...JSON.parse(x.value), _oid: x.id })), { at: 9000 });
  assert.equal(r.unchanged, before.length);
  const after2 = (await findRows("onto_objects", { workspaceId: ws, type: "order" })) as any[];
  assert.ok(after2.every((x) => x.syncedAt === 9000 && x.version === before.find((b) => b.id === x.id).version));
});

test("删除一个类型的全部同步数据", async () => {
  assert.equal(await deleteSynced(ws, "order"), 5);
  assert.equal(await countSynced(ws, "order"), 0);
});
