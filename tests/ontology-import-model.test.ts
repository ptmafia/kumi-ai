// 上传文件导入的纯函数（计划 §F.2，M2-10）：脏数据整理（识别用 M2-3 的 build/values.ts）、个人信息列（画像用 M2-3 的 profileTable）、
// 哪些映射问题挡住整次导入、同意书。列的画像与映射建议本身由 M2-3 的测试覆盖（tests/ontology-build-column-map.test.ts）。
import test from "node:test";
import assert from "node:assert/strict";
import { activeMapping, coerceCell, convertRow, consentText, isBlockingProblem, parseDatetime, piiColumnsOf, sensitiveColumns } from "../shared/ontology/import.ts";
import { profileTable } from "../shared/ontology/build/profile.ts";
import { checkMapping } from "../shared/ontology/build/column-map.ts";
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

test("脏数据整理：千分位、货币符号、百分号、多种日期、Excel 序号、是 / 否、选项按标题、多选拆分、标识保留前导零", () => {
  const P = (name: string) => kol.properties.find((p) => p.name === name)!;
  assert.equal(coerceCell(P("followers"), "12,300"), 12300);
  assert.equal(coerceCell(P("fee"), "¥5,000"), 5000);
  assert.equal(coerceCell(P("fee"), "3000元"), 3000);
  assert.equal(coerceCell(P("fee"), "(200)"), -200);
  assert.equal(coerceCell(P("ctr"), "3.5%"), 0.035);
  assert.equal(coerceCell(P("ctr"), 0.02), 0.02);
  assert.equal(coerceCell(P("followers"), "很多"), "很多", "整理不了的原样交给服务端报错");
  assert.equal(coerceCell(P("signed_on"), "2026/11/1"), "2026-11-01");
  assert.equal(coerceCell(P("signed_on"), "2026年11月11日"), "2026-11-11");
  assert.equal(coerceCell(P("signed_on"), "2026-11-11 10:00"), "2026-11-11");
  assert.equal(coerceCell(P("signed_on"), 46327), "2026-11-01");
  assert.equal(coerceCell(P("signed_on"), "2026/13/40"), "2026/13/40");
  assert.equal(coerceCell(P("active"), "是"), true);
  assert.equal(coerceCell(P("active"), "No"), false);
  assert.equal(coerceCell(P("active"), 1), true);
  assert.equal(coerceCell(P("platform"), "抖音"), "douyin");
  assert.equal(coerceCell(P("platform"), "XHS"), "xhs");
  assert.deepEqual(coerceCell(P("tags"), "美妆、food"), ["beauty", "food"]);
  assert.equal(coerceCell(P("handle"), "00123"), "00123");
  assert.equal(coerceCell(P("handle"), 456), "456");
  assert.equal(coerceCell(P("email"), "Mei@Example.com"), "mei@example.com");
  assert.equal(coerceCell(P("note"), "N/A"), null);
  assert.equal(coerceCell(P("note"), "  "), null);
});

test("日期时间：没带时区的按本体时区；带时区的原样；不合法的日期不认", () => {
  assert.equal(parseDatetime("2026-11-11 10:00", "Asia/Shanghai"), "2026-11-11T10:00:00+08:00");
  assert.equal(parseDatetime("2026-11-11T10:00:00Z", "Asia/Shanghai"), "2026-11-11T10:00:00Z");
  assert.equal(parseDatetime("2026/11/11 09:05:07", "UTC"), "2026-11-11T09:05:07Z");
  assert.equal(parseDatetime("2026-02-30 10:00", "UTC"), null);
  assert.equal(coerceCell({ type: "datetime" }, "2026-11-11", "Asia/Tokyo"), "2026-11-11T00:00:00+09:00");
});

test("一行 → 属性值：只取映射了的列，空值不写", () => {
  const props = new Map(kol.properties.map((p) => [p.name, p]));
  const v = convertRow(rows[0], { 账号: "handle", 昵称: "nickname", 粉丝数: "followers", 备注: "note", 联系电话: null }, props);
  assert.deepEqual(v, { handle: "00123", nickname: "小美", followers: 12300 });
  assert.deepEqual(activeMapping({ a: "x", b: null, c: "" }), { a: "x" });
});

test("挡住整次导入的映射问题：error 才挡，选项 / 唯一只影响个别行（逐行校验拦下）", () => {
  const table = { columns: Object.keys(rows[0]), rows: [...rows, { ...rows[0], 渠道: "微博" }] };
  const c = checkMapping(table, kol, { 账号: "handle", 昵称: "nickname", 渠道: "platform", 粉丝数: "email" });
  const by = (code: string) => c.problems.filter((p) => p.code === code);
  assert.ok(by("unique").length && by("unique").every((p) => !isBlockingProblem(p)), "账号重复：逐行拦");
  assert.ok(by("options").length && by("options").every((p) => !isBlockingProblem(p)), "选项外的值：逐行拦");
  assert.ok(by("type").some((p) => isBlockingProblem(p)), "整列类型不对：挡住");
});

test("个人信息列：映射到 contact / personal 属性的；映射了、画像判断像个人信息但属性没标的（looks）；没映射的不算；敏感列不导入", () => {
  const prof = profileTable({ columns: Object.keys(rows[0]), rows });
  const list = piiColumnsOf({ 账号: "handle", 昵称: "nickname", 邮箱: "email", 联系电话: "note" }, kol, prof);
  assert.deepEqual(
    list.map((c) => [c.column, c.level]),
    [
      ["邮箱", "contact"],
      ["联系电话", "looks"],
    ],
  );
  assert.deepEqual(piiColumnsOf({ 账号: "handle", 昵称: "nickname" }, kol, prof), []);
  assert.deepEqual(sensitiveColumns(profileTable({ columns: ["账号", "健康状况"], rows: [{ 账号: "a", 健康状况: "良好" }] })), ["健康状况"]);
  const text = consentText({ kind: "upload_import", ontologyId: "o", type: "influencer", typeTitle: "达人", properties: ["email", "note"], file: "达人.csv", rows: 2 }, list, "公共本体");
  assert.equal(text[0].params?.rows, 2);
  assert.ok(text.some((x) => /Agent 只能看到打码后的值/.test(x.key)));
  assert.ok(text.some((x) => /Agent 能看到原值/.test(x.key)), "looks 列如实写明");
});

test("同意书：只有「看起来像个人信息、但属性没标」的列时，不写「Agent 只能看到打码后的值」（走查 11 S5：导入卡前后矛盾）", () => {
  const looksOnly = [{ column: "店长", property: "store_manager", propertyTitle: "店长", level: "looks" as const }];
  const text = consentText({ kind: "upload_import", ontologyId: "o", type: "store", typeTitle: "门店", properties: ["store_manager"], file: "门店.csv", rows: 8 }, looksOnly, "公共本体");
  assert.ok(text.some((x) => /Agent 能看到原值/.test(x.key)), "如实写明会按原样保存");
  assert.ok(!text.some((x) => /打码后的值/.test(x.key)), "没有标成个人信息的列：不能再说 Agent 只看打码值");
  assert.ok(text.some((x) => /^谁能看/.test(x.key)), "仍写谁能看");
});

test("走查 12：同意书里列名和属性名一样时不画箭头（「姓名」→「姓名」）；不一样照写", () => {
  const cols = [
    { column: "姓名", property: "name", propertyTitle: "姓名", level: "personal" as const },
    { column: "手机", property: "phone", propertyTitle: "联系电话", level: "contact" as const },
  ];
  const text = consentText({ kind: "upload_import", ontologyId: "o", type: "member", typeTitle: "会员", properties: ["name", "phone"], file: "会员.csv", rows: 20 }, cols, "场景");
  const line = text.find((x) => x.key === "含个人信息的列：{list}")!;
  assert.equal(line.params?.list, "「姓名」、「手机」→「联系电话」");
});
