// 工具结果的可读性（门槛 E07 / I07 的根因：模型把结果里有的行读漏、把分类数数错，产品数据是对的）：
//   1. 结果里的行（rows 等对象数组）一行一个，标题和值在同一行——不再每个字段占一行、一行数据拆成 7～10 行；
//   2. 表格类文件（read_reference / read_attachment）附上全表的分类计数（valueCounts）：取值种类少的列各值有几行，个人信息列不算。
// 都是通用改法，不针对某道题。
import { test } from "node:test";
import assert from "node:assert/strict";
import { toolJson } from "../shared/tool-json.ts";
import { readTable } from "../server/engine/tabular.ts";

const csv = (rows: string[][]) => ({ name: "会员名单.csv", mimeType: "text/csv", bytes: new TextEncoder().encode(rows.map((r) => r.join(",")).join("\n")) });
const LEVELS = ["银卡", "银卡", "普通", "普通", "金卡", "银卡", "银卡", "银卡", "金卡", "普通", "银卡", "普通", "金卡", "普通", "普通", "银卡", "金卡", "普通", "普通", "金卡"];
const members = [["会员号", "姓名", "手机", "等级"], ...LEVELS.map((l, i) => [`M${1001 + i}`, `会员${i + 1}`, `1380000${String(1000 + i)}`, l])];

test("表格文件：附上全表的分类计数（取值种类少的列），个人信息列和每行都不同的列不算", () => {
  const r = readTable(csv(members)) as any;
  assert.equal(r.totalRows, 20);
  assert.deepEqual(r.valueCounts, { 等级: { 银卡: 7, 普通: 8, 金卡: 5 } });
  assert.ok(!("手机" in r.valueCounts) && !("姓名" in r.valueCounts) && !("会员号" in r.valueCounts));
  // 分类计数排在行的前面（模型先看到汇总）
  const keys = Object.keys(r);
  assert.ok(keys.indexOf("valueCounts") < keys.indexOf("rows"));
});

test("表格文件：只读了一页时，分类计数仍按全表算（并注明是全表）", () => {
  const r = readTable(csv(members), { limit: 5 }) as any;
  assert.equal(r.rows.length, 5);
  assert.equal(r.valueCounts.等级.金卡, 5);
  assert.match(r.note, /共 20 行/);
});

test("个人信息列取值重复也不算（例如几个人共用一个电话）", () => {
  const rows = [["姓名", "电话", "城市"], ...Array.from({ length: 10 }, (_, i) => [`人${i}`, i < 5 ? "13800001111" : "13900002222", i % 2 ? "上海" : "北京"])];
  const r = readTable(csv(rows)) as any;
  assert.deepEqual(r.valueCounts, { 城市: { 北京: 5, 上海: 5 } });
});

test("toolJson：对象数组一行一个，标题和值在同一行；解析回来与原值相同", () => {
  const v = {
    metric: { name: "platform_roas", title: "ROAS（平台口径）" },
    rows: [
      { group: { campaign: { id: "o1", title: "春季拉新 A" } }, value: 2.4, numerator: 122304, denominator: 50960 },
      { group: { campaign: { id: "o2", title: "老客召回 I" } }, value: 0.95, numerator: 9077.25, denominator: 9555 },
    ],
    sources: ["Meta", "Google Ads"],
  };
  const text = toolJson(v);
  assert.deepEqual(JSON.parse(text), v);
  const line = text.split("\n").find((l) => l.includes("老客召回 I"))!;
  assert.match(line, /"value":0\.95/);
  assert.match(line, /"denominator":9555/);
  assert.ok(text.split("\n").length < 15, `行数：${text.split("\n").length}`);
  // 外层仍是缩进的（字段名好找）
  assert.match(text, /^\{\n {2}"metric": /);
});

test("toolJson：字符串原样；很长的对象元素不硬塞成一行", () => {
  assert.equal(toolJson("好"), "好");
  const long = { rows: [{ text: "x".repeat(2000) }] };
  assert.deepEqual(JSON.parse(toolJson(long)), long);
  assert.equal(toolJson(undefined), undefined as never);
});
