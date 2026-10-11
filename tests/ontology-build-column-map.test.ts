// 「列 → 属性」映射建议（计划 M2-3；§F.2 上传导入复用）：每列的候选属性带得分和理由；类型冲突、选项对不上、重复值、
// 个人信息列、必填没对上；检查一份给定的映射；周报的受限词表（指标 + 分组方式）。
import test from "node:test";
import assert from "node:assert/strict";
import { readTable } from "../server/engine/tabular.ts";
import { suggestColumnMapping, checkMapping, reportVocabulary, typeFit, optionMatcher, ROW_LEVEL_PROBLEMS } from "../shared/ontology/build/column-map.ts";
import { dtcCore } from "./helpers/ontology-live.ts";

const csv = (text: string) => {
  const r = readTable({ name: "t.csv", mimeType: "text/csv", bytes: new TextEncoder().encode(text) }, { limit: 500 });
  return r as Extract<typeof r, { type: "table" }>;
};
const core = dtcCore();
const typeOf = (name: string) => core.types.find((t) => t.name === name)!;

const INITIATIVES = [
  "活动编号,活动名称,开始日期,结束日期,预算（元）,负责人邮箱",
  'd11,双 11 大促,2026-11-01,2026-11-11,"¥5,000",a@example.com',
  "x12,双 12,2026-12-01,2026-12-12,3000,b@example.com",
  "cny,年货节,2027-01-10,,8000,c@example.com",
].join("\n");

test("营销活动清单 → 营销活动：5 列对上、得分和理由、邮箱列是个人信息", () => {
  const s = suggestColumnMapping(csv(INITIATIVES), typeOf("marketing_initiative"), { samples: 2 });
  assert.equal(s.target, "marketing_initiative");
  assert.equal(s.rows, 3);
  assert.deepEqual(s.mapping, { 活动编号: "code", 活动名称: "name", 开始日期: "start_date", 结束日期: "end_date", "预算（元）": "budget" });
  const col = Object.fromEntries(s.columns.map((c) => [c.column, c]));
  assert.equal(col["开始日期"].suggested, "start_date");
  assert.equal(col["开始日期"].score, 1);
  assert.deepEqual(col["开始日期"].candidates[0].reasons.map((r) => r.message), ["列名和「{title}」一样", "值是{kind}，和「{title}」要的类型一致"]);
  assert.equal(col["预算（元）"].candidates[0].id, "budget");
  assert.ok(col["活动编号"].candidates[0].reasons.some((r) => r.message === "「{column}」和「{title}」意思相近" || r.message === "列名里有「{title}」"));
  assert.equal(col["负责人邮箱"].suggested, null);
  assert.deepEqual(col["负责人邮箱"].samples, ["a***@example.com", "b***@example.com"]);
  assert.deepEqual(s.piiColumns.map((p) => [p.column, p.level]), [["负责人邮箱", "contact"]]);
  assert.match(s.piiColumns[0].note.message, /导入前要由工作空间所有者确认/);
  assert.deepEqual(s.missingRequired, []);
  assert.deepEqual(s.typeConflicts, []);
  assert.ok(s.notes.some((n) => n.message === "{mapped} / {total} 列找到了对应的属性" && n.params?.mapped === 5 && n.params?.total === 6));
  // 结果里没有原值（除了要求的打码样例）
  const text = JSON.stringify({ ...s, columns: s.columns.map(({ samples: _x, ...c }) => c) });
  for (const raw of ["双 11 大促", "a@example.com", "d11"]) assert.ok(!text.includes(raw), raw);
});

test("类型冲突、部分值读不了、选项对不上、重复的编号、必填没对上", () => {
  const t = csv(["编号,开始日期,预算,渠道", "d11,下周一,100,Facebook", "d11,2026-11-01,两百,Google", "x12,2026-12-01,300,TikTok", "y1,2026-12-02,400,FB", "z1,2026-12-03,500,Meta"].join("\n"));
  const s = suggestColumnMapping(t, typeOf("marketing_initiative"));
  assert.equal(s.mapping["编号"], "code");
  const col = Object.fromEntries(s.columns.map((c) => [c.column, c]));
  assert.ok(col["编号"].conflicts.some((n) => n.message === "「{column}」有重复的值，不能当「{title}」（每行要不同）"));
  assert.ok(col["开始日期"].conflicts.some((n) => n.message.startsWith("「{column}」有 {n} 个值读不成{want}") && n.params?.rows === "1"));
  assert.ok(col["预算"].conflicts.some((n) => n.params?.rows === "2"));
  assert.deepEqual(s.missingRequired.map((m) => m.property), ["name"], "营销活动的名称是必填的");
  assert.equal(s.typeConflicts.length, 2);

  const spend = suggestColumnMapping(t, typeOf("ad_spend_daily"));
  assert.equal(spend.mapping["渠道"], "platform");
  const ch = spend.columns.find((c) => c.column === "渠道")!;
  assert.ok(ch.conflicts.some((n) => n.message.includes("不在「{title}」的选项里") && n.params?.values === "TikTok" && n.params?.n === 1), "Facebook / FB / Google 认得，TikTok 不认得");
  assert.ok(spend.typeConflicts.some((p) => p.column === "渠道"));
});

test("整列类型合不上：文字列不建议当日期", () => {
  const t = csv(["开始日期,名称", "下周,a", "月底,b", "年初,c"].join("\n"));
  const s = suggestColumnMapping(t, typeOf("marketing_initiative"));
  const c = s.columns.find((x) => x.column === "开始日期")!;
  assert.equal(c.suggested, null, "1.0 × 0.4 = 0.4 < 0.5");
  assert.equal(c.candidates[0].id, "start_date");
  assert.equal(c.candidates[0].score, 0.4);
  assert.equal(typeFit("text", "date"), "bad");
  assert.equal(typeFit("number", "identifier"), "good");
});

test("重名的列：第二列也能被认出来，但同一个属性只给一列", () => {
  const t = csv(["日期,花费,花费,渠道", '2026-11-01,"1,000",900,meta'].join("\n"));
  const s = suggestColumnMapping(t, typeOf("ad_spend_daily"));
  assert.equal(s.mapping["花费"], "spend");
  assert.equal(s.mapping["花费_2"], undefined);
  assert.equal(s.columns.find((c) => c.column === "花费_2")!.candidates[0].id, "spend");
  assert.ok(s.notes.some((n) => n.message === "有重名的列：{columns}"));
});

test("空文件与只有表头", () => {
  const empty = suggestColumnMapping(csv(""), typeOf("marketing_initiative"));
  assert.deepEqual(empty.columns, []);
  assert.deepEqual(empty.mapping, {});
  assert.deepEqual(empty.missingRequired.map((m) => m.property).sort(), ["code", "name"]);
  const head = suggestColumnMapping(csv("编号,名称\n"), typeOf("marketing_initiative"));
  assert.deepEqual(head.mapping, { 编号: "code", 名称: "name" });
  assert.ok(head.columns[0].conflicts.some((n) => n.message === "「{column}」是空的，导入后「{title}」也是空的"));
});

test("检查给定的映射：不存在的列 / 属性、两列对一个属性、类型、必填", () => {
  const t = csv(INITIATIVES);
  const ok = checkMapping(t, typeOf("marketing_initiative"), { 活动编号: "code", 活动名称: "name", 开始日期: "start_date" });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.piiColumns, []);
  const bad = checkMapping(t, typeOf("marketing_initiative"), { 活动编号: "code", 活动名称: "start_date", 开始日期: "start_date", 不存在: "name", 负责人邮箱: "owner" });
  assert.equal(bad.ok, false);
  const msgs = bad.problems.map((p) => p.note.message);
  assert.ok(msgs.includes("「{column}」里是{kind}，「{title}」要的是{want}"));
  assert.ok(msgs.includes("「{a}」和「{b}」都对到了「{title}」，只能留一列"));
  assert.ok(msgs.includes("表里没有「{column}」这一列"));
  assert.ok(msgs.includes("「{name}」不在可选的属性里"));
  assert.ok(msgs.includes("「{title}」是必填的，表里没找到对应的列"));
  const pii = checkMapping(t, { name: "x", properties: [{ name: "owner_email", title: "负责人邮箱", type: "email" }], primaryKey: ["_auto"] }, { 负责人邮箱: "owner_email" });
  assert.equal(pii.ok, true, "个人信息不挡映射，挡的是导入前的所有者确认");
  assert.equal(pii.piiColumns.length, 1);
  assert.ok(pii.problems.some((p) => p.severity === "warn" && p.note.message.includes("没标成个人信息")));
  // 每个问题带 code：上传导入（§F.2）按它区分挡住整次导入的、和只影响个别行的（ROW_LEVEL_PROBLEMS）
  assert.deepEqual([...new Set(bad.problems.map((p) => p.code))].sort(), ["duplicate", "required", "type", "unknown_column", "unknown_property"]);
  assert.ok(pii.problems.some((p) => p.code === "pii"));
});

test("选项匹配：值、标题不分大小写，平台认常见别名；只影响个别行的问题是 options / unique", () => {
  const m = optionMatcher([{ value: "online", label: "线上" }, { value: "meta", label: "Meta" }]);
  assert.equal(m("线上"), "online");
  assert.equal(m("ONLINE"), "online");
  assert.equal(m("Facebook"), "meta");
  assert.equal(m("线下"), null);
  assert.deepEqual([...ROW_LEVEL_PROBLEMS].sort(), ["options", "unique"]);
});

test("周报的受限词表：指标 + 分组方式；按词表给周报列提建议", () => {
  const vocab = reportVocabulary(core);
  const ids = vocab.map((v) => v.id);
  for (const id of ["spend", "platform_roas", "roas", "orders", "net_sales", "new_customers", "date", "platform", "campaign", "marketing_initiative"]) assert.ok(ids.includes(id), id);
  assert.equal(vocab.find((v) => v.id === "platform")!.kind, "dimension");
  assert.deepEqual(vocab.find((v) => v.id === "platform")!.synonyms, ["渠道", "平台", "channel"]);
  assert.equal(vocab.find((v) => v.id === "spend")!.type, "currency");
  const t = csv(["周,渠道,花费,订单,收入,ROAS,新客,自然流量收入", '2026-11-01 ~ 2026-11-07,Meta,"¥3,960",120,"¥11,880",3.00,40,"¥2,000"'].join("\n"));
  const s = suggestColumnMapping(t, { name: "report", candidates: vocab });
  assert.deepEqual(s.mapping, { 周: "date", 渠道: "platform", 花费: "spend", 订单: "orders", 收入: "net_sales", 新客: "new_customers" });
  const roas = s.columns.find((c) => c.column === "ROAS")!;
  assert.equal(roas.suggested, null);
  assert.ok(roas.conflicts.some((n) => n.message === "「{column}」可能是 {options}，拿不准，需要你选" && String(n.params?.options).includes("ROAS（平台口径）")));
  assert.equal(s.columns.find((c) => c.column === "自然流量收入")!.suggested, null, "收入已经给了「收入」列");
});

test("像个人信息的列对到没标个人信息的属性：说明如实写「按原样保存、Agent 能看到原值」，不再说只看打码值（走查 11 S5）", () => {
  const table = { columns: ["门店名", "店长"], rows: [{ 门店名: "静安旗舰店", 店长: "王丽" }, { 门店名: "徐汇店", 店长: "李强" }] };
  const store = { name: "store", primaryKey: ["store_name"], properties: [{ name: "store_name", title: "门店名", type: "text" as const }, { name: "store_manager", title: "店长", type: "text" as const }] };
  const s = suggestColumnMapping(table, store);
  assert.equal(s.mapping["店长"], "store_manager");
  const note = s.piiColumns.find((p) => p.column === "店长")!.note;
  assert.match(note.message, /Agent 都能看到原值/);
  assert.doesNotMatch(note.message, /打码后的值/);
  // 属性标了个人信息：照旧写只看打码值
  const marked = suggestColumnMapping(table, { ...store, properties: [store.properties[0], { ...store.properties[1], pii: "personal" as const }] });
  assert.match(marked.piiColumns.find((p) => p.column === "店长")!.note.message, /Agent 只能看到打码后的值/);
  // 画像本身的说明不预设属性怎么标
  assert.ok(!s.notes.some((n) => /看起来是个人信息.*Agent 只能看到打码后的值/.test(n.message) && !/标成个人信息后/.test(n.message)));
});

test("unmarkedPiiColumns：像个人信息、对到的属性没标个人信息的列（场景引用核心类型时提醒，走查 11 S5）", async () => {
  const { unmarkedPiiColumns } = await import("../shared/ontology/build/column-map.ts");
  const table = { columns: ["门店名", "店长"], rows: [{ 门店名: "静安旗舰店", 店长: "王丽" }, { 门店名: "徐汇店", 店长: "李强" }] };
  const store = { name: "store", primaryKey: ["store_name"], properties: [{ name: "store_name", title: "门店名", type: "text" as const }, { name: "store_manager", title: "店长", type: "text" as const }] };
  assert.deepEqual(unmarkedPiiColumns(table, store), [{ column: "店长", property: "store_manager", title: "店长" }]);
  assert.deepEqual(unmarkedPiiColumns(table, { ...store, properties: [store.properties[0], { ...store.properties[1], pii: "personal" as const }] }), []);
});
