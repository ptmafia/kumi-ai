// 周报读取与列映射校验（计划 M2-3）：夹具 tests/fixtures/ontology/weekly*.csv（UTF-8 / GBK / Shift_JIS）、UTF-16、Excel；
// 千分位、货币符号、日期区间、合计行；受限词表；8 列中 7 列对上；数值一致性 ±1%；空文件与读不了的文件。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { readWeeklyReport, checkColumnMapping, type PreviewValue } from "../server/ontology/build/weekly-report.ts";
import { detectEncoding, readFullTable } from "../server/ontology/build/read-table.ts";
import { reportVocabulary } from "../shared/ontology/build/column-map.ts";
import { dtcCore } from "./helpers/ontology-live.ts";

const FIX = join(import.meta.dirname, "fixtures/ontology");
const file = (name: string, mimeType = "text/csv") => ({ name, mimeType, bytes: new Uint8Array(readFileSync(join(FIX, name))) });
const core = dtcCore();

test("weekly.csv：8 列、2 行数据 + 合计行；金额、日期区间、周报期间；按词表提出建议", () => {
  const r = readWeeklyReport(file("weekly.csv"), { def: core });
  assert.deepEqual(r.table.columns, ["周", "渠道", "花费", "订单", "收入", "ROAS", "新客", "自然流量收入"]);
  assert.equal(r.table.encoding, "utf-8");
  assert.equal(r.profile.rows, 2);
  assert.deepEqual(r.profile.totalRows, [3]);
  assert.deepEqual(r.profile.totals, { 花费: 5115, 订单: 155, 收入: 14190, ROAS: 2.77, 新客: 52, 自然流量收入: 8000 });
  const c = Object.fromEntries(r.profile.columns.map((x) => [x.column, x]));
  assert.equal(c["周"].kind, "date_range");
  assert.equal(c["花费"].kind, "currency");
  assert.equal(c["花费"].numeric?.sum, 5115);
  assert.equal(c["自然流量收入"].kind, "empty", "只有合计行里有数");
  assert.deepEqual(r.period, { from: "2026-11-01", to: "2026-11-11", column: "周" });
  assert.deepEqual(r.suggestion?.mapping, { 周: "date", 渠道: "platform", 花费: "spend", 订单: "orders", 收入: "net_sales", 新客: "new_customers" });
  assert.ok(r.notes.some((n) => n.message === "周报覆盖 {from} 到 {to}（按「{column}」列）"));
});

test("编码：GBK、Shift_JIS、UTF-16 都能读出同样的数字", () => {
  const gbk = readWeeklyReport(file("weekly-gbk.csv"));
  assert.equal(gbk.table.encoding, "gb18030");
  assert.deepEqual(gbk.table.columns, ["周", "渠道", "花费", "订单", "收入", "ROAS", "新客", "自然流量收入"]);
  assert.equal(gbk.profile.totals?.["花费"], 5115);
  assert.ok(gbk.notes.some((n) => n.message === "文件是 {encoding} 编码，已经按它读出来了" && n.params?.encoding === "GBK"));
  const sj = readWeeklyReport(file("weekly-sjis.csv"), { def: core });
  assert.equal(sj.table.encoding, "shift_jis");
  assert.deepEqual(sj.table.columns, ["週", "チャネル", "広告費", "注文数", "売上", "ROAS", "新規顧客", "自然検索売上"]);
  assert.equal(sj.profile.totals?.["広告費"], 5115);
  assert.equal(sj.profile.columns.find((x) => x.column === "広告費")!.numeric?.currencies.join(), "JPY");
  assert.deepEqual(sj.period, { from: "2026-11-01", to: "2026-11-01", column: "週" });
  assert.equal(sj.suggestion?.mapping["広告費"], "spend");
  assert.equal(sj.suggestion?.mapping["チャネル"], "platform");
  assert.equal(sj.suggestion?.mapping["新規顧客"], "new_customers");
  const text = "周\t渠道\t花费\n2026-11-01\tMeta\t¥3,960\n";
  const u16 = new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]));
  assert.equal(detectEncoding(u16), "utf-16le");
  const t = readFullTable({ name: "weekly.tsv", mimeType: "text/tab-separated-values", bytes: u16 });
  assert.equal(t.columns[2], "花费");
  assert.equal(t.rows[0]["花费"], "¥3,960");
});

/** 最小的 XLSX：日期是 Excel 序号（数值格，第一列设了日期格式 numFmtId 14，和 Excel 存日期一样），表头是共享字符串 */
function xlsx(rows: (string | number)[][]): Uint8Array {
  const strings: string[] = [];
  const si = (s: string) => (strings.includes(s) ? strings.indexOf(s) : strings.push(s) - 1);
  const col = (i: number) => String.fromCharCode(65 + i);
  const sheet = rows.map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => (typeof v === "number" ? `<c r="${col(ci)}${ri + 1}"${ci === 0 ? ' s="1"' : ""}><v>${v}</v></c>` : `<c r="${col(ci)}${ri + 1}" t="s"><v>${si(v)}</v></c>`)).join("")}</row>`).join("");
  return zipSync({
    "[Content_Types].xml": strToU8("<Types/>"),
    "xl/workbook.xml": strToU8(`<workbook xmlns:r="r"><sheets><sheet name="周报" sheetId="1" r:id="rId1"/></sheets></workbook>`),
    "xl/_rels/workbook.xml.rels": strToU8(`<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`),
    "xl/styles.xml": strToU8(`<styleSheet><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/></cellXfs></styleSheet>`),
    "xl/sharedStrings.xml": strToU8(`<sst>${strings.map((s) => `<si><t>${s}</t></si>`).join("")}</sst>`),
    "xl/worksheets/sheet1.xml": strToU8(`<worksheet><sheetData>${sheet}</sheetData></worksheet>`),
  });
}

test("Excel：日期是序号、数字是数值格；600 行也整张读完", () => {
  const rows: (string | number)[][] = [["日期", "渠道", "花费"]];
  for (let i = 0; i < 600; i++) rows.push([46327 + (i % 11), i % 2 ? "Google" : "Meta", 10]);
  const r = readWeeklyReport({ name: "周报.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", bytes: xlsx(rows) }, { def: core });
  assert.equal(r.table.rows.length, 600);
  assert.equal(r.table.truncated, false);
  assert.equal(r.table.sheet, "周报");
  assert.equal(r.profile.columns[0].kind, "date");
  assert.deepEqual(r.period, { from: "2026-11-01", to: "2026-11-11", column: "日期" });
  assert.equal(r.profile.columns[2].numeric?.sum, 6000);
  assert.deepEqual(r.suggestion?.mapping, { 日期: "date", 渠道: "platform", 花费: "spend" });
  const capped = readFullTable({ name: "a.xlsx", mimeType: "", bytes: xlsx(rows) }, { maxRows: 100 });
  assert.equal(capped.rows.length, 100);
  assert.equal(capped.truncated, true);
});

test("空文件、读不了、不是表格", () => {
  const empty = readWeeklyReport({ name: "空.csv", mimeType: "text/csv", bytes: new Uint8Array() });
  assert.equal(empty.profile.empty, true);
  assert.deepEqual(empty.table.columns, []);
  assert.equal(empty.period, undefined);
  assert.throws(() => readWeeklyReport({ name: "周报.pdf", mimeType: "application/pdf", bytes: new Uint8Array([1]) }), (e: any) => e.status === 400 && e.code === "not_a_table" && e.source.includes("不是表格文件"));
  assert.throws(() => readWeeklyReport({ name: "坏.xlsx", mimeType: "", bytes: new Uint8Array([1, 2, 3]) }), (e: any) => e.code === "unreadable");
  assert.throws(() => readWeeklyReport({ name: "a.json", mimeType: "application/json", bytes: strToU8('{"a":1}') }), (e: any) => e.code === "not_a_table");
});

test("列映射校验：受限词表、类型、数值一致性 ±1%——周报 8 列中 7 列对上", () => {
  const r = readWeeklyReport(file("weekly.csv"));
  const vocabulary = reportVocabulary(core);
  const proposals = [
    { column: "周", candidate: "date" },
    { column: "渠道", candidate: "platform" },
    { column: "花费", candidate: "spend", reason: "列名就是花费", confidence: 0.95 },
    { column: "订单", candidate: "orders" },
    { column: "收入", candidate: "net_sales" },
    { column: "ROAS", candidate: "platform_roas" },
    { column: "新客", candidate: "new_customers" },
    { column: "自然流量收入", candidate: "organic_revenue" },
  ];
  const previews: PreviewValue[] = [
    { candidate: "spend", value: 5115 },
    { candidate: "spend", value: 3960, where: { 渠道: "meta" } },
    { candidate: "spend", value: 1150, where: { 渠道: "Google" } },
    { candidate: "platform_roas", value: 3, where: { 渠道: "Meta", 周: "2026-11-01 ~ 2026-11-11" } },
  ];
  const suggested = readWeeklyReport(file("weekly.csv"), { def: core }).suggestion?.mapping;
  const c = checkColumnMapping(r, proposals, { vocabulary, previews, suggested });
  assert.equal(c.columns, 8);
  assert.equal(c.matched, 7);
  const by = Object.fromEntries(c.checks.map((x) => [x.column, x]));
  assert.equal(by["自然流量收入"].status, "not_in_vocabulary");
  assert.equal(by["周"].status, "ok");
  assert.equal(by["订单"].status, "unchecked");
  assert.equal(by["ROAS"].status, "ok");
  assert.deepEqual(by["ROAS"].consistency, [{ report: 3, preview: 3, diffPct: 0, within: true, basis: "row", where: { 渠道: "Meta", 周: "2026-11-01 ~ 2026-11-11" } }]);
  // 花费：合计 5115 一致、Meta 3960 一致、Google 1155 vs 1150 差 0.43% 也在 ±1% 内
  assert.equal(by["花费"].status, "ok");
  assert.deepEqual(by["花费"].consistency?.map((x) => [x.basis, x.report, x.within]), [["total_row", 5115, true], ["row", 3960, true], ["row", 1155, true]]);
  assert.equal(c.verified, 2);
  assert.deepEqual(c.notes[0], { message: "周报 {total} 列中 {matched} 列对上，其中 {verified} 列的数字核对一致", params: { total: 8, matched: 7, verified: 2 } });
  assert.deepEqual(c.notes[1], { message: "还没对上的列：{columns}", params: { columns: "自然流量收入" } });

  // 口径不同：周报 Google 1155，试算 1100 → 差 5%，超过 ±1%
  const off = checkColumnMapping(r, [{ column: "花费", candidate: "spend" }], { vocabulary, previews: [{ candidate: "spend", value: 1100, where: { 渠道: "Google" } }] });
  assert.equal(off.checks[0].status, "mismatch");
  assert.equal(off.checks[0].consistency?.[0].diffPct, 0.05);
  assert.ok(off.checks[0].notes[0].message.includes("口径可能不一样"));
  // 比率不能加总；类型对不上；不存在的列
  const bad = checkColumnMapping(r, [{ column: "ROAS", candidate: "platform_roas" }, { column: "渠道", candidate: "spend" }, { column: "不存在", candidate: "spend" }], { vocabulary, previews: [{ candidate: "platform_roas", value: 2.77 }] });
  assert.equal(bad.checks[0].status, "ok", "没给 where 时用合计行");
  assert.equal(bad.checks[1].status, "type_conflict");
  assert.equal(bad.checks[2].status, "unknown_column");
  const noTotal = { table: { columns: ["渠道", "ROAS"], rows: [{ 渠道: "Meta", ROAS: 3 }, { 渠道: "Google", ROAS: 2 }] }, profile: readWeeklyReport({ name: "x.csv", mimeType: "text/csv", bytes: strToU8("渠道,ROAS\nMeta,3\nGoogle,2\n") }).profile };
  const ratio = checkColumnMapping(noTotal, [{ column: "ROAS", candidate: "platform_roas", confidence: 0.85 }], { vocabulary, previews: [{ candidate: "platform_roas", value: 2.5 }] });
  assert.equal(ratio.checks[0].status, "unchecked");
  assert.equal(ratio.checks[0].notes[0].message, "「{column}」是比率，不能把各行加起来比：指明要核对哪一行（例如某个渠道）");
});

test("列映射的把握（Semantica 建议 3）：没给置信度或是缺省值（0 / 0.5 / 1）、又没有数字核对、不是按列名词表对上的列 → needs_review，不算对上", () => {
  const r = readWeeklyReport(file("weekly.csv"));
  const vocabulary = reportVocabulary(core);
  const suggested = readWeeklyReport(file("weekly.csv"), { def: core }).suggestion?.mapping;
  // 订单 → net_sales（词表建议的是 orders）：只能靠模型自己的把握
  const one = (confidence?: number, previews: PreviewValue[] = []) =>
    checkColumnMapping(r, [{ column: "订单", candidate: "net_sales", ...(confidence !== undefined ? { confidence } : {}) }], { vocabulary, previews, suggested });
  for (const c of [undefined, 0, 0.5, 1, 0.6]) {
    const x = one(c);
    assert.equal(x.checks[0].status, "needs_review", `confidence=${c}`);
    assert.equal(x.matched, 0);
    assert.equal(x.checks[0].notes[0].message, "「{column}」对到「{title}」没有把握（没给置信度或是缺省值，也没有数字核对）：出题请用户确认，不要当作已对上");
  }
  assert.equal(one(0.9).checks[0].status, "unchecked", "给了明确的高置信度");
  assert.equal(one(0.9).matched, 1);
  // 有数字核对过：不看置信度
  assert.equal(one(undefined, [{ candidate: "net_sales", value: 155 }]).checks[0].status, "ok");
  // 按列名词表对上的：不看置信度
  const named = checkColumnMapping(r, [{ column: "订单", candidate: "orders" }], { vocabulary, suggested });
  assert.equal(named.checks[0].status, "unchecked");
  // 没对上的列里写明要人确认的
  assert.deepEqual(one().notes.at(-1), { message: "要你确认的列：{columns}", params: { columns: "订单" } });
});
