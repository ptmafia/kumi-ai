// 数据画像（计划 M2-3）：列类型、空值率、基数、唯一性、格式标签、值域、时间跨度、个人信息判定；合计行、重复列名、空文件；
// 存进草稿的画像里不出现原值；平台样本按映射 / 按原始字段路径画像。
import test from "node:test";
import assert from "node:assert/strict";
import { profileTable, profileSample, storedProfile, piiByName, normalizeHeader } from "../shared/ontology/build/profile.ts";
import { readTable } from "../server/engine/tabular.ts";

const csv = (text: string, name = "t.csv") => {
  const r = readTable({ name, mimeType: "text/csv", bytes: new TextEncoder().encode(text) }, { limit: 500 });
  assert.equal(r.type, "table");
  return r as Extract<typeof r, { type: "table" }>;
};

const CUSTOMERS = [
  "客户编号,姓名,邮箱,手机,注册日期,累计消费,会员等级,是否订阅",
  'C001,张三,zhang@example.com,13812345678,2026/01/05,"¥1,200",金卡,是',
  "C002,李四,li@example.com,13912345678,2026/02/10,¥300,银卡,否",
  'C003,王五,wang@example.com,,2026/03/15,"¥12,000.50",金卡,是',
  "C004,赵六,,13712345678,2026/03/20,¥0,普卡,否",
  "C005,孙七,sun@example.com,13612345678,2026/04/01,¥88,银卡,是",
].join("\n");

test("客户表：类型、空值率、基数、唯一、值域、日期跨度、个人信息", () => {
  const p = profileTable(csv(CUSTOMERS));
  assert.equal(p.rows, 5);
  assert.equal(p.empty, false);
  const c = Object.fromEntries(p.columns.map((x) => [x.column, x]));
  assert.equal(c["客户编号"].kind, "text");
  assert.equal(c["客户编号"].propertyType, "identifier");
  assert.equal(c["客户编号"].unique, true);
  assert.equal(c["客户编号"].pii, undefined);
  assert.deepEqual(c["姓名"].pii, { level: "personal", by: "name", what: "build::姓名" });
  assert.equal(c["邮箱"].kind, "email");
  assert.equal(c["邮箱"].nulls, 1);
  assert.equal(c["邮箱"].nullRate, 0.2);
  assert.deepEqual(c["邮箱"].formats, { email: 4 });
  assert.deepEqual(c["邮箱"].pii, { level: "contact", by: "both", what: "build::邮箱" });
  assert.equal(c["手机"].kind, "phone");
  assert.equal(c["手机"].propertyType, "phone");
  assert.equal(c["手机"].pii?.level, "contact");
  assert.equal(c["注册日期"].kind, "date");
  assert.deepEqual(c["注册日期"].dates, { from: "2026-01-05", to: "2026-04-01", formats: ["slash_ymd"], ambiguous: false, time: false, monthFirst: true });
  assert.equal(c["累计消费"].kind, "currency");
  assert.deepEqual(c["累计消费"].numeric, { min: 0, max: 12000.5, sum: 13588.5, integer: false, thousands: true, currencies: [] });
  assert.equal(c["会员等级"].propertyType, "single_select");
  assert.equal(c["会员等级"].distinct, 3);
  assert.equal(c["是否订阅"].kind, "boolean");
  // 说明是源文案 + 参数
  assert.ok(c["邮箱"].notes.some((n) => n.message === "{n} 行是空的（占 {pct}）" && n.params?.pct === "20%"));
  assert.ok(c["姓名"].notes.some((n) => n.message.startsWith("看起来是个人信息")));
  assert.ok(c["客户编号"].notes.some((n) => n.message === "每行的值都不一样，可以当编号"));
});

test("样例只在要求时给，个人信息打码；存进草稿的画像里不出现原值", () => {
  const t = csv(CUSTOMERS);
  const p = profileTable(t, { samples: 2 });
  const c = Object.fromEntries(p.columns.map((x) => [x.column, x]));
  assert.deepEqual(c["邮箱"].samples, ["z***@example.com", "l***@example.com"]);
  assert.deepEqual(c["手机"].samples, ["***5678", "***5678"]);
  assert.deepEqual(c["姓名"].samples, ["***", "***"]);
  assert.deepEqual(c["会员等级"].samples, ["金卡", "银卡"]);
  const stored = JSON.stringify(storedProfile(p, "upload:customers.csv", 1));
  for (const raw of ["张三", "zhang@example.com", "13812345678", "金卡", "C001", "z***"]) assert.ok(!stored.includes(raw), `画像里出现了「${raw}」`);
  assert.ok(stored.includes('"rows":5'));
});

test("周报写法：千分位、货币符号、百分比、合计行不进统计、重复列名", () => {
  const t = csv(
    [
      "周,渠道,花费,花费,ROAS,点击率",
      '2026-11-02,Meta,"¥3,960","1,000",3.00,1.5%',
      '2026-11-02,Google,"¥1,155",500,2.00,2.5%',
      '合计,,"¥5,115","1,500",2.77,2.0%',
    ].join("\n"),
  );
  assert.deepEqual(t.columns, ["周", "渠道", "花费", "花费_2", "ROAS", "点击率"]);
  const p = profileTable(t);
  assert.equal(p.rows, 2);
  assert.deepEqual(p.totalRows, [3]);
  assert.deepEqual(p.totals, { 花费: 5115, 花费_2: 1500, ROAS: 2.77, 点击率: 0.02 });
  const c = Object.fromEntries(p.columns.map((x) => [x.column, x]));
  assert.equal(c["周"].kind, "date");
  assert.equal(c["花费"].kind, "currency");
  assert.equal(c["花费"].numeric?.sum, 5115);
  assert.equal(c["花费_2"].duplicateOf, "花费");
  assert.equal(c["花费_2"].kind, "currency", "列名像金额");
  assert.equal(c["点击率"].kind, "percent");
  assert.equal(c["点击率"].numeric?.max, 0.025);
  assert.ok(p.notes.some((n) => n.message === "第 {rows} 行是合计行，没算进统计"));
  assert.ok(p.notes.some((n) => n.message === "有重名的列：{columns}" && n.params?.columns === "花费 → 花费_2"));
  assert.ok(c["花费_2"].notes.some((n) => n.message.startsWith("表头里有两列都叫")));
});

test("类型冲突：大多数是日期、少数读不了，记下行号；日 / 月顺序按能确定的值判断", () => {
  const t = { columns: ["日期", "数量"], rows: [["25/11/2026", 1], ["03/11/2026", 2], ["待定", 3], ["01/12/2026", "很多"], ["02/12/2026", 5], ["05/12/2026", 6]].map(([a, b]) => ({ 日期: a, 数量: b })) };
  const p = profileTable(t as never);
  const d = p.columns[0];
  assert.equal(d.kind, "date");
  assert.equal(d.mismatched, 1);
  assert.deepEqual(d.mismatchedRows, [3]);
  assert.deepEqual(d.dates?.from, "2026-11-03", "有一个 25/11 → 全列按日/月读");
  assert.equal(d.dates?.monthFirst, false);
  const n = p.columns[1];
  assert.equal(n.kind, "number");
  assert.deepEqual(n.mismatchedRows, [4]);
  assert.ok(n.notes.some((x) => x.message.includes("没法按{kind}读") && x.params?.kind === "build::数字" && x.params?.rows === "4"));
});

test("Excel 日期序号：不看列名——没有日期格式、也没声明成时间的序号是数；声明 role:event_time 的按日期读（WP11，审计 #85）", () => {
  const rows = [{ 日期: 46327, 日均花费: 46000 }, { 日期: 46328, 日均花费: 47000 }];
  const p = profileTable({ columns: ["日期", "日均花费"], rows });
  assert.equal(p.columns[0].kind, "number", "xlsx 里设了日期格式的格子读表时已经是日期文字；裸序号不按列名猜");
  assert.equal(p.columns[1].kind, "currency");
  const d = profileTable({ columns: ["日期", "日均花费"], rows }, { declared: { 日期: { role: "event_time" } } });
  assert.equal(d.columns[0].kind, "date");
  assert.deepEqual([d.columns[0].dates?.from, d.columns[0].dates?.to], ["2026-11-01", "2026-11-02"]);
  assert.equal(d.columns[0].roleBy, "declared");
});

test("空文件、只有表头、整列为空", () => {
  const empty = profileTable(csv(""));
  assert.equal(empty.empty, true);
  assert.deepEqual(empty.columns, []);
  assert.deepEqual(empty.notes, [{ message: "文件是空的：没有表头，也没有数据" }]);
  const head = profileTable(csv("日期,花费\n"));
  assert.equal(head.empty, true);
  assert.equal(head.rows, 0);
  assert.equal(head.columns[0].kind, "empty");
  assert.ok(head.notes.some((n) => n.message === "只有表头，没有数据行"));
  const blank = profileTable({ columns: ["备注"], rows: [{ 备注: null }, { 备注: "  " }] });
  assert.equal(blank.columns[0].kind, "empty");
  assert.equal(blank.columns[0].nullRate, 1);
});

test("列名的个人信息判定：中日英", () => {
  for (const h of ["邮箱", "E-mail", "メールアドレス", "手机号", "電話番号", "Phone"]) assert.equal(piiByName(h)?.level, "contact", h);
  for (const h of ["姓名", "氏名", "收货地址", "生日", "first_name", "顧客名"]) assert.equal(piiByName(h)?.level, "personal", h);
  assert.equal(piiByName("健康状况")?.level, "sensitive");
  for (const h of ["广告活动名称", "渠道", "花费", "campaign_name", "店铺名"]) assert.equal(piiByName(h), null, h);
  assert.equal(piiByName("name", "customer")?.level, "personal", "人类类型上裸的 name 算");
  assert.equal(piiByName("name", "campaign"), null);
  assert.equal(normalizeHeader("花费（元）"), "花费");
  assert.equal(normalizeHeader(" Campaign_Name "), "campaignname");
});

test("平台样本：按映射画像（属性名）与按原始字段路径画像；都只有聚合统计", () => {
  const recs = [
    { campaign_id: "2385", spend: "10.50", date_start: "2026-11-01", action_values: [{ action_type: "omni_purchase", value: "30" }], buyer: { email: "a@x.com" } },
    { campaign_id: "2386", spend: "1,200", date_start: "2026-11-02", action_values: [{ action_type: "omni_purchase", value: "60" }], buyer: { email: "b@x.com" } },
  ];
  const mapped = profileSample(recs, { campaign_id: "/campaign_id", spend: "/spend", spend_date: "/date_start" }, { source: "meta:get_insights", at: 5 });
  assert.equal(mapped.source, "meta:get_insights");
  assert.equal(mapped.rows, 2);
  assert.deepEqual(Object.keys(mapped.fields), ["campaign_id", "spend", "spend_date"]);
  assert.equal(mapped.fields.spend.kind, "currency", "名字像金额");
  assert.equal(mapped.fields.spend.numeric?.sum, 1210.5);
  assert.equal(mapped.fields.spend_date.kind, "date");
  const raw = profileSample(recs);
  assert.ok("/action_values/0/value" in raw.fields);
  assert.equal(raw.fields["/buyer/email"].kind, "email");
  assert.equal(raw.fields["/buyer/email"].pii?.level, "contact");
  const text = JSON.stringify(raw);
  for (const v of ["a@x.com", "2385", "omni_purchase"]) assert.ok(!text.includes(v), v);
});

test("noteText：参数里的词一起翻，英文列表用逗号", async () => {
  const { noteText } = await import("../shared/ontology/build/profile.ts");
  const n = { message: "{n} 个值和这一列的其他值不一样，没法按{kind}读（第 {rows} 行）", params: { n: 2, kind: "build::数字", rows: "3、4" } };
  assert.equal(noteText(n, "zh"), "2 个值和这一列的其他值不一样，没法按数字读（第 3、4 行）");
  assert.equal(noteText(n, "en"), "2 values differ from the rest of the column and can't be read as number (rows 3, 4)");
  assert.equal(noteText(n, "ja"), "2 個の値がこの列のほかの値と異なり、数値として読めません（3、4 行目）");
});

test("占位的空值（- / — / N/A / 无）算空，不把整列拉成文字", async () => {
  const p = profileTable({ columns: ["预算"], rows: [{ 预算: "¥50,000" }, { 预算: "30000元" }, { 预算: "—" }, { 预算: "N/A" }, { 预算: "100" }, { 预算: "很多" }, { 预算: 1 }] });
  const c = p.columns[0];
  assert.equal(c.nulls, 2);
  assert.equal(c.kind, "currency");
  assert.equal(c.mismatched, 1);
  const { isBlankCell } = await import("../shared/ontology/build/values.ts");
  assert.ok(["", " ", "-", "—", "n/a", "无", null].every((v) => isBlankCell(v)));
  assert.ok(![0, "0", "很多"].some((v) => isBlankCell(v)));
});

test("noteText：只翻带 build:: 语境的参数；列名、属性标题、样例值等用户内容原样保留", async () => {
  const { noteText } = await import("../shared/ontology/build/profile.ts");
  // 「开始日期」「日期」在字典里有译文，但这里是用户的列名 / 属性标题，不能被翻
  const n = { message: "「{column}」里是{kind}，「{title}」要的是{want}", params: { column: "开始日期", kind: "build::文字", title: "日期", want: "build::日期" } };
  assert.equal(noteText(n, "zh"), "「开始日期」里是文字，「日期」要的是日期");
  assert.equal(noteText(n, "en"), "\"开始日期\" contains text, but \"日期\" needs date");
  assert.equal(noteText(n, "ja"), "「开始日期」の値はテキストですが、「日期」には日付が必要です");
  // 用户内容里的「、」也不动；只有纯行号列表在英文里换成逗号
  const v = { message: "对不上的值里最多的是：{values}", params: { values: "双 11、双 12" } };
  assert.equal(noteText(v, "en"), "Most common unmatched values: 双 11、双 12");
});
