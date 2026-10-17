// 附件 / @ 表格的数值列合计（稳定性审查 I2：CSV 13 行金额合计应为 25467，模型答 24646；@ CSV 10 行合计应 17535，答 19357）：
//   - read_attachment / read_reference 的表格结果附全表数值列统计（columnStats：sum / avg / min / max），只读了一页也按全表；
//   - 数值识别：千分位、币种符号、空值、混合文本列（大部分是数字才算）、负数、小数精度（0.1 + 0.2 = 0.3）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readTable, columnStatsOf, numericCell } from "../server/engine/tabular.ts";

const csv = (rows: (string | number)[][], name = "流水.csv") => ({ name, mimeType: "text/csv", bytes: new TextEncoder().encode(rows.map((r) => r.map((c) => (/[,"\n]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : c)).join(",")).join("\n")) });

const AMOUNTS = [1803, 2150, 1977, 2321, 1500, 2087, 1666, 2404, 1880, 2012, 1777, 2240, 1650];
const flow = [["日期", "渠道", "金额"], ...AMOUNTS.map((v, i) => [`2026-09-${String(i + 1).padStart(2, "0")}`, ["小红书", "抖音", "微信"][i % 3], v])];
const SUM = AMOUNTS.reduce((a, b) => a + b, 0);

test("表格结果附全表数值列统计：合计、平均、最大、最小；日期与文字列不算", () => {
  const r = readTable(csv(flow)) as any;
  assert.equal(SUM, 25467);
  assert.deepEqual(Object.keys(r.columnStats), ["金额"]);
  const s = r.columnStats.金额;
  assert.equal(s.count, 13);
  assert.equal(s.sum, 25467);
  assert.equal(s.min, 1500);
  assert.equal(s.max, 2404);
  assert.equal(s.avg, 1959);
  // 统计排在行的前面，说明里写明是全表、合计直接用这里的数
  const keys = Object.keys(r);
  assert.ok(keys.indexOf("columnStats") < keys.indexOf("rows"));
  assert.match(r.statsNote, /全表 13 行/);
  assert.match(r.statsNote, /不要自己把行加起来/);
});

test("只读了一页：统计仍是全表，说明写明这一页的行加起来不是全表合计", () => {
  const r = readTable(csv(flow), { limit: 5 }) as any;
  assert.equal(r.rows.length, 5);
  assert.equal(r.columnStats.金额.sum, 25467);
  assert.match(r.statsNote, /不是全表合计/);
  const r2 = readTable(csv(flow), { offset: 10 }) as any;
  assert.equal(r2.columnStats.金额.sum, 25467);
  assert.match(r2.statsNote, /不是全表合计/);
  const all = readTable(csv(flow)) as any;
  assert.doesNotMatch(all.statsNote, /不是全表合计/);
});

test("千分位、币种符号、负数、括号负数、空值都认；百分比、日期、编号以外的文字不是数字", () => {
  const n = (v: string | number) => {
    const d = numericCell(v);
    return d ? Number(d.digits) / 10 ** d.scale : null;
  };
  assert.equal(n("1,234"), 1234);
  assert.equal(n("¥1,234.50"), 1234.5);
  assert.equal(n("￥ 88"), 88);
  assert.equal(n("$-12.5"), -12.5);
  assert.equal(n("-¥300"), -300);
  assert.equal(n("(1,000)"), -1000);
  assert.equal(n("−7"), -7);
  assert.equal(n("１２３"), 123, "全角数字");
  assert.equal(n("500元"), 500);
  assert.equal(n("12%"), null);
  assert.equal(n("2026-09-01"), null);
  // 「1,23」不是千分位：只能是「,」作小数的 1.23（审计 2026-10-17 第 2 项）；这一列按「.」作小数时就不是数
  assert.equal(n("1,23"), 1.23, "「,」作小数");
  assert.equal(numericCell("1,23", ".") , null, "按「.」作小数的列里不是数");
  assert.equal(n("待定"), null);
  assert.equal(n(0.30000000000000004), 0.3);
});

test("混合文本列：大部分是数字才算数值列，不是数字的格子不算进去并写明个数；空格子不算", () => {
  const rows = [["项目", "金额", "备注"], ["a", "1,200", "x"], ["b", "¥800", "1"], ["c", "", "y"], ["d", "—", "z"], ["e", "-200", "w"], ["f", "1000", "v"], ["g", "300", "u"]];
  const r = readTable(csv(rows)) as any;
  assert.deepEqual(r.columnStats.金额, { count: 5, sum: 3100, avg: 620, min: -200, max: 1200, blank: 1, skipped: 1 });
  assert.ok(!("备注" in r.columnStats), "只有 1/7 是数字");
});

test("小数精度：十进制精确相加（0.1 + 0.2 = 0.3），平均按位数四舍五入", () => {
  const rows = [["名称", "金额"], ["a", "0.1"], ["b", "0.2"], ["c", "0.7"]];
  const s = (readTable(csv(rows)) as any).columnStats.金额;
  assert.equal(s.sum, 1);
  assert.equal(s.avg, 0.333);
  const r2 = columnStatsOf({ columns: ["x"], rows: [{ x: 0.1 }, { x: 0.2 }] })!;
  assert.equal(r2.x.sum, 0.3);
  assert.equal(r2.x.avg, 0.15);
  const neg = columnStatsOf({ columns: ["x"], rows: [{ x: -1 }, { x: -1 }, { x: 0 }] })!;
  assert.equal(neg.x.avg, -0.67);
});

test("个人信息列（手机）不统计；没有数值列时不带 columnStats", () => {
  const r = readTable(csv([["姓名", "手机", "城市"], ["张三", "13800001111", "北京"], ["李四", "13900002222", "上海"]])) as any;
  assert.equal(r.columnStats, undefined);
  assert.equal(r.statsNote, undefined);
});

test("XLSX / JSON 表格同样有统计", () => {
  const json = { name: "a.json", mimeType: "application/json", bytes: new TextEncoder().encode(JSON.stringify([{ 商品: "A", 销量: 120 }, { 商品: "B", 销量: 80.5 }, { 商品: "C", 销量: null }])) };
  const r = readTable(json) as any;
  assert.deepEqual(r.columnStats.销量, { count: 2, sum: 200.5, avg: 100.25, min: 80.5, max: 120, blank: 1 });
});
