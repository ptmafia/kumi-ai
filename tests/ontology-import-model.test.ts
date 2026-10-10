// 上传文件导入的纯函数（计划 §F.2，M2-10）：列概况不带原值（像个人信息的打码）、映射建议、脏数据整理、映射校验、个人信息列。
import test from "node:test";
import assert from "node:assert/strict";
import { coerceCell, convertRow, consentText, excelSerialDate, mappingIssues, mappingOf, parseDate, parseDatetime, piiColumnsOf, profileColumns, suggestMapping } from "../shared/ontology/import.ts";
import type { ObjectTypeDef } from "../shared/ontology/types.ts";

const kol: ObjectTypeDef = {
  name: "influencer",
  title: "达人",
  kind: "entity",
  origin: "native",
  storage: "stored",
  primaryKey: ["handle"],
  titleProperty: "nickname",
  properties: [
    { name: "handle", title: "账号", type: "identifier" },
    { name: "nickname", title: "昵称", type: "text", required: true },
    { name: "platform", title: "平台", type: "single_select", options: [{ value: "douyin", label: "抖音" }, { value: "xhs", label: "小红书" }], synonyms: ["渠道"] },
    { name: "followers", title: "粉丝数", type: "number" },
    { name: "fee", title: "报价", type: "currency", currency: "CNY" },
    { name: "ctr", title: "点击率", type: "percentage" },
    { name: "signed_on", title: "签约日期", type: "date" },
    { name: "active", title: "合作中", type: "boolean" },
    { name: "tags", title: "标签", type: "multi_select", options: [{ value: "beauty", label: "美妆" }, { value: "food", label: "美食" }] },
    { name: "email", title: "邮箱", type: "email", pii: "contact" },
    { name: "real_name", title: "真实姓名", type: "text", pii: "personal" },
    { name: "note", title: "备注", type: "long_text" },
  ],
};

const rows = [
  { 账号: "00123", 昵称: "小美", 渠道: "抖音", 粉丝数: "12,300", 报价: "¥5,000", 点击率: "3.5%", 签约: "2026/11/1", 合作中: "是", 邮箱: "Mei@Example.com", 联系电话: "138 0013 8000", 备注: "—" },
  { 账号: 456, 昵称: "阿强", 渠道: "XHS", 粉丝数: 800, 报价: "3000元", 点击率: 0.02, 签约: 46327, 合作中: "否", 邮箱: "qiang@example.com", 联系电话: "+86 139 0000 1111", 备注: "N/A" },
];

test("列概况：只有聚合统计；像个人信息的列打码、不带原值", () => {
  const p = profileColumns(Object.keys(rows[0]), rows);
  const email = p.find((x) => x.column === "邮箱")!;
  assert.equal(email.format, "email");
  assert.equal(email.looksPersonal, true);
  assert.ok(email.samples.every((s) => s.includes("***")), email.samples.join(","));
  assert.ok(!JSON.stringify(p).includes("Mei@Example.com"));
  assert.ok(!JSON.stringify(p).includes("138 0013 8000"));
  const phone = p.find((x) => x.column === "联系电话")!;
  assert.equal(phone.looksPersonal, true);
  const note = p.find((x) => x.column === "备注")!;
  assert.equal(note.filled, 0, "「—」「N/A」当空");
  assert.equal(note.format, "empty");
  assert.equal(p.find((x) => x.column === "粉丝数")!.looksPersonal, false);
});

test("映射建议：标题 / 同义词相同是 high；包含是 medium；对不上的列不导入；一个属性只配一列", () => {
  const s = suggestMapping(profileColumns(Object.keys(rows[0]), rows), kol);
  const by = Object.fromEntries(s.map((x) => [x.column, x]));
  assert.equal(by["账号"].property, "handle");
  assert.equal(by["账号"].confidence, "high");
  assert.equal(by["渠道"].property, "platform", "同义词");
  assert.equal(by["签约"].property, "signed_on");
  assert.equal(by["签约"].confidence, "medium");
  assert.equal(by["联系电话"].property, null);
  assert.equal(by["邮箱"].property, "email");
  const m = mappingOf(s);
  assert.equal(Object.values(m).filter((v) => v === "handle").length, 1);
});

test("脏数据整理：千分位、货币符号、百分号、多种日期、Excel 序号、是 / 否、选项按标题、多选拆分、标识保留前导零", () => {
  const P = (name: string) => kol.properties.find((p) => p.name === name)!;
  assert.equal(coerceCell(P("followers"), "12,300"), 12300);
  assert.equal(coerceCell(P("fee"), "¥5,000"), 5000);
  assert.equal(coerceCell(P("fee"), "3000元"), 3000);
  assert.equal(coerceCell(P("fee"), "(200)"), -200);
  assert.equal(coerceCell(P("ctr"), "3.5%"), 0.035);
  assert.equal(coerceCell(P("ctr"), 0.02), 0.02);
  assert.equal(coerceCell(P("signed_on"), "2026/11/1"), "2026-11-01");
  assert.equal(coerceCell(P("signed_on"), "2026年11月11日"), "2026-11-11");
  assert.equal(coerceCell(P("signed_on"), "2026-11-11 10:00"), "2026-11-11");
  assert.equal(coerceCell(P("signed_on"), 46327), "2026-11-01");
  assert.equal(coerceCell(P("signed_on"), "2026/13/40"), "2026/13/40", "整理不了的原样交给服务端报错");
  assert.equal(coerceCell(P("active"), "是"), true);
  assert.equal(coerceCell(P("active"), "No"), false);
  assert.equal(coerceCell(P("platform"), "抖音"), "douyin");
  assert.equal(coerceCell(P("platform"), "XHS"), "xhs");
  assert.deepEqual(coerceCell(P("tags"), "美妆、food"), ["beauty", "food"]);
  assert.equal(coerceCell(P("handle"), "00123"), "00123");
  assert.equal(coerceCell(P("handle"), 456), "456");
  assert.equal(coerceCell(P("email"), "Mei@Example.com"), "mei@example.com");
  assert.equal(coerceCell(P("note"), "N/A"), null);
  assert.equal(coerceCell(P("note"), "  "), null);
});

test("日期时间：没带时区的按本体时区；带时区的原样", () => {
  assert.equal(parseDatetime("2026-11-11 10:00", "Asia/Shanghai"), "2026-11-11T10:00:00+08:00");
  assert.equal(parseDatetime("2026-11-11T10:00:00Z", "Asia/Shanghai"), "2026-11-11T10:00:00Z");
  assert.equal(parseDatetime("2026/11/11 09:05:07", "UTC"), "2026-11-11T09:05:07Z");
  assert.equal(parseDate("20261111"), "2026-11-11");
  assert.equal(parseDate("2026-02-30"), null);
  assert.equal(excelSerialDate(100), null);
});

test("一行 → 属性值：只取映射了的列，空值不写", () => {
  const props = new Map(kol.properties.map((p) => [p.name, p]));
  const v = convertRow(rows[0], { 账号: "handle", 昵称: "nickname", 粉丝数: "followers", 备注: "note", 联系电话: null }, props);
  assert.deepEqual(v, { handle: "00123", nickname: "小美", followers: 12300 });
});

test("映射校验：列不存在、属性不存在、两列对一个属性、缺主键、缺必填", () => {
  const cols = Object.keys(rows[0]);
  const codes = (m: Record<string, string | null>) => mappingIssues(cols, m, kol).map((i) => i.code).sort();
  assert.deepEqual(codes({ 账号: "handle", 昵称: "nickname" }), []);
  assert.deepEqual(codes({ 账号: "handle" }), ["missing_required"]);
  assert.deepEqual(codes({ 昵称: "nickname" }), ["missing_key"]);
  assert.deepEqual(codes({ 账号: "handle", 昵称: "nickname", 渠道: "nickname" }), ["duplicate_property"]);
  assert.deepEqual(codes({ 账号: "handle", 昵称: "nickname", 不存在: "followers" }), ["unknown_column"]);
  assert.deepEqual(codes({ 账号: "handle", 昵称: "nickname", 渠道: "nope" }), ["unknown_property"]);
  assert.deepEqual(codes({}), ["missing_key", "missing_required", "nothing_mapped"]);
  assert.deepEqual(mappingIssues(cols, { 昵称: "nickname" }, { ...kol, primaryKey: ["_auto"] }), []);
});

test("个人信息列：映射到 contact / personal 属性的；映射了、值像个人信息但属性没标的（looks）；没映射的不算", () => {
  const prof = profileColumns(Object.keys(rows[0]), rows);
  const list = piiColumnsOf({ 账号: "handle", 昵称: "nickname", 邮箱: "email", 联系电话: "note" }, kol, prof);
  assert.deepEqual(
    list.map((c) => [c.column, c.level]),
    [
      ["邮箱", "contact"],
      ["联系电话", "looks"],
    ],
  );
  assert.deepEqual(piiColumnsOf({ 账号: "handle", 昵称: "nickname" }, kol, prof), []);
  const text = consentText({ kind: "upload_import", ontologyId: "o", type: "influencer", typeTitle: "达人", properties: ["email", "note"], file: "达人.csv", rows: 2 }, list, "共享核心");
  assert.equal(text[0].params?.rows, 2);
  assert.ok(text.some((x) => /Agent 只能看到打码后的值/.test(x.key)));
  assert.ok(text.some((x) => /Agent 能看到原值/.test(x.key)), "looks 列如实写明");
});
