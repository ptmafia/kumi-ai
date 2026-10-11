// 本体对象的值规范化与槽位值（计划 M1-5 normalize.ts）：复用数据表的 normalizeValue，加 phone（E.164）与 identifier；
// 字段级验证规则（必填、范围、正则、长度、选项）；按已分配的槽位产出 t / n / d / u 列的值。
import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeObject, objectSlots, valueHash } from "../server/ontology/normalize.ts";
import { assignSlots } from "../shared/ontology/slots.ts";
import type { ObjectTypeDef } from "../shared/ontology/types.ts";

const INIT: ObjectTypeDef = assignSlots(undefined, {
  name: "marketing_initiative",
  title: "营销活动",
  kind: "entity",
  origin: "native",
  storage: "stored",
  primaryKey: ["code"],
  titleProperty: "name",
  properties: [
    { name: "code", title: "编号", type: "identifier" },
    { name: "name", title: "名称", type: "text", required: true, maxLength: 20 },
    { name: "status", title: "状态", type: "single_select", options: [{ value: "draft" }, { value: "active" }] },
    { name: "budget", title: "预算", type: "currency", min: 0, max: 1000, index: true },
    { name: "start", title: "开始", type: "date", index: true },
    { name: "at", title: "时间", type: "datetime" },
    { name: "phone", title: "电话", type: "phone" },
    { name: "sku", title: "SKU", type: "text", pattern: "^[A-Z]{2}-\\d+$", unique: true },
    { name: "old", title: "旧属性", type: "text", retired: true },
    { name: "hot", title: "热门", type: "boolean", index: true },
  ],
  uniques: [["name", "start"]],
});

test("规范化：类型转换、identifier 保留前导零、phone 转 E.164、日期补全", () => {
  const v = normalizeObject(INIT, { code: "007", name: " 双11 ", budget: "100", start: "2026-11-01", at: "2026-11-01 08:00+08:00", phone: "+86 138-0013-8000", hot: true }, { mode: "insert" });
  assert.deepEqual(v, { code: "007", name: "双11", budget: 100, start: "2026-11-01", at: "2026-11-01T00:00:00.000Z", phone: "+8613800138000", hot: true });
  assert.equal(normalizeObject(INIT, { code: 7, name: "x" }, { mode: "insert" }).code, "7");
});

test("字段级验证规则：必填、长度、范围、正则、选项、未知属性、停用属性、系统字段忽略", () => {
  const bad = (input: Record<string, unknown>, code: string, prop?: string) =>
    assert.throws(() => normalizeObject(INIT, input, { mode: "insert" }), (e: any) => e.status === 400 && e.code === code && (!prop || e.details?.property === prop));
  bad({ code: "1" }, "invalid_value", "name");
  bad({ code: "1", name: "x".repeat(21) }, "invalid_value", "name");
  bad({ code: "1", name: "x", budget: -1 }, "invalid_value", "budget");
  bad({ code: "1", name: "x", budget: 1001 }, "invalid_value", "budget");
  bad({ code: "1", name: "x", sku: "ab-1" }, "invalid_value", "sku");
  bad({ code: "1", name: "x", status: "nope" }, "invalid_value", "status");
  // 中国大陆手机号没写国家码会自动补 +86（R10-1）；其他没写国家码的号码照样拒绝
  assert.equal(normalizeObject(INIT, { code: "1", name: "x", phone: "13800138000" }, { mode: "insert" }).phone, "+8613800138000");
  bad({ code: "1", name: "x", phone: "0571-88888888" }, "invalid_value", "phone");
  bad({ code: "1", name: "x", nope: 1 }, "unknown_property", "nope");
  bad({ code: "1", name: "x", old: "y" }, "unknown_property", "old");
  assert.deepEqual(normalizeObject(INIT, { code: "1", name: "x", _oid: "zzz", _version: 9 }, { mode: "insert" }), { code: "1", name: "x" });
});

test("patch：在已有值上改；设成 null 就是清空；清空必填拒绝", () => {
  const existing = { code: "1", name: "x", budget: 5 };
  assert.deepEqual(normalizeObject(INIT, { budget: null, hot: false }, { mode: "patch", existing }), { code: "1", name: "x", hot: false });
  assert.throws(() => normalizeObject(INIT, { name: "" }, { mode: "patch", existing }), (e: any) => e.details?.property === "name");
});

test("槽位值：文本 / 数值（布尔 1/0）/ 时间毫秒（日期按 UTC 零点）/ 唯一 / 组合唯一", () => {
  const value = normalizeObject(INIT, { code: "007", name: "双11", budget: 100, start: "2026-11-01", sku: "AB-1", hot: true }, { mode: "insert" });
  const slots = objectSlots(INIT, value);
  const slotOf = (n: string) => INIT.properties.find((p) => p.name === n)!.slot!;
  assert.equal(slots[slotOf("budget")], 100);
  assert.equal(slots[slotOf("hot")], 1);
  assert.equal(slots[slotOf("start")], Date.UTC(2026, 10, 1));
  assert.equal(slots[slotOf("sku")], "AB-1");
  assert.equal(slots[slotOf("code")], "007");
  const composite = INIT.uniqueSlots![0]!;
  assert.match(String(slots[composite]), /^[0-9a-f]{64}$/);
  // 组合唯一有一项为空 → 不参与唯一
  assert.equal(objectSlots(INIT, { code: "1", name: "x" })[composite], null);
  // 所有槽位列都有值（没值是 null），方便整行更新
  assert.deepEqual(Object.keys(slots).sort(), ["d1", "d2", "n1", "n2", "n3", "n4", "t1", "t2", "t3", "t4", "t5", "t6", "u1", "u2"]);
});

test("valueHash：键顺序无关", () => {
  assert.equal(valueHash({ a: 1, b: [1, 2] }), valueHash({ b: [1, 2], a: 1 }));
  assert.notEqual(valueHash({ a: 1 }), valueHash({ a: 2 }));
});
