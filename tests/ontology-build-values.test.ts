// 构建用的确定性能力（计划 M2-3）：单元格取值识别——千分位、货币符号、百分比、括号负数、全角；日期写法；格式标签；真假。
import test from "node:test";
import assert from "node:assert/strict";
import { parseNumberLike, parseDateLike, formatOf, parseBooleanLike, excelSerialDate, TOTAL_LABEL } from "../shared/ontology/build/values.ts";

test("数字：千分位、货币符号与单位、百分比、括号负数、全角", () => {
  assert.deepEqual(parseNumberLike(1234), { value: 1234, kind: "plain" });
  assert.deepEqual(parseNumberLike("1234.5"), { value: 1234.5, kind: "plain" });
  assert.deepEqual(parseNumberLike("1,234,567.89"), { value: 1234567.89, kind: "thousands" });
  assert.deepEqual(parseNumberLike("¥1,234"), { value: 1234, kind: "currency" });
  assert.deepEqual(parseNumberLike("￥1,284,000"), { value: 1284000, kind: "currency" });
  assert.deepEqual(parseNumberLike("$1,234.50"), { value: 1234.5, kind: "currency", currency: "USD" });
  assert.deepEqual(parseNumberLike("US$ 12"), { value: 12, kind: "currency", currency: "USD" });
  assert.deepEqual(parseNumberLike("-$12"), { value: -12, kind: "currency", currency: "USD" });
  assert.deepEqual(parseNumberLike("$-12"), { value: -12, kind: "currency", currency: "USD" });
  assert.deepEqual(parseNumberLike("1,234円"), { value: 1234, kind: "currency", currency: "JPY" });
  assert.deepEqual(parseNumberLike("3,960 元"), { value: 3960, kind: "currency", currency: "CNY" });
  assert.deepEqual(parseNumberLike("€9.99"), { value: 9.99, kind: "currency", currency: "EUR" });
  assert.deepEqual(parseNumberLike("(1,234)"), { value: -1234, kind: "thousands" });
  assert.deepEqual(parseNumberLike("12.5%"), { value: 0.125, kind: "percent" });
  assert.deepEqual(parseNumberLike("１２３．５"), { value: 123.5, kind: "plain" });
  assert.deepEqual(parseNumberLike("１，２３４"), { value: 1234, kind: "thousands" });
  // 只有一种读法的欧式写法照读（审计 2026-10-17 第 2 项）：「1.234,56」「1,23」
  assert.deepEqual(parseNumberLike("1.234,56"), { value: 1234.56, kind: "thousands" });
  assert.deepEqual(parseNumberLike("1,23"), { value: 1.23, kind: "plain" });
  for (const bad of ["", "  ", "abc", "12,34,567", "2026-11-01", "#45", null, true, "1e5x"]) assert.equal(parseNumberLike(bad as never), null, String(bad));
});

test("日期：ISO、斜杠、中文、紧凑、带时刻、月日 / 日月、Excel 序号、区间", () => {
  assert.deepEqual(parseDateLike("2026-11-01"), { ymd: "2026-11-01", format: "iso" });
  assert.deepEqual(parseDateLike("2026-1-5"), { ymd: "2026-01-05", format: "iso" });
  assert.deepEqual(parseDateLike("2026/11/01"), { ymd: "2026-11-01", format: "slash_ymd" });
  assert.deepEqual(parseDateLike("2026.11.01"), { ymd: "2026-11-01", format: "slash_ymd" });
  assert.deepEqual(parseDateLike("2026年11月1日"), { ymd: "2026-11-01", format: "cjk" });
  assert.deepEqual(parseDateLike("20261101"), { ymd: "2026-11-01", format: "compact" });
  assert.deepEqual(parseDateLike(20261101), { ymd: "2026-11-01", format: "compact" });
  assert.deepEqual(parseDateLike("2026-11-01T10:00:00Z"), { ymd: "2026-11-01", format: "iso_datetime", time: true });
  assert.deepEqual(parseDateLike("2026-11-01 10:00"), { ymd: "2026-11-01", format: "iso_datetime", time: true });
  assert.deepEqual(parseDateLike("11/25/2026"), { ymd: "2026-11-25", format: "month_first" });
  assert.deepEqual(parseDateLike("25/11/2026"), { ymd: "2026-11-25", format: "day_first" });
  assert.deepEqual(parseDateLike("11/01/2026"), { ymd: "2026-11-01", format: "month_first", ambiguous: true });
  assert.deepEqual(parseDateLike("11/01/2026", { monthFirst: false }), { ymd: "2026-01-11", format: "day_first", ambiguous: true });
  assert.deepEqual(parseDateLike("2026-11-01 ~ 2026-11-07"), { ymd: "2026-11-01", format: "iso", to: "2026-11-07" });
  assert.deepEqual(parseDateLike("2026/11/01-2026/11/07"), null, "斜杠写法用连字符连起来的区间不认（和日期本身的连字符分不开）");
  assert.deepEqual(parseDateLike("2026/11/01 - 2026/11/07"), { ymd: "2026-11-01", format: "slash_ymd", to: "2026-11-07" });
  assert.deepEqual(parseDateLike("2026-11-01 至 2026-11-07"), { ymd: "2026-11-01", format: "iso", to: "2026-11-07" });
  assert.equal(parseDateLike(45962), null, "Excel 序号要列名像日期才认");
  assert.deepEqual(parseDateLike(46327, { allowSerial: true }), { ymd: "2026-11-01", format: "excel_serial" });
  assert.equal(excelSerialDate(46327), "2026-11-01");
  for (const bad of ["2026-02-30", "2026-13-01", "13/13/2026", "hello", "", null, 12, "1101"]) assert.equal(parseDateLike(bad as never), null, String(bad));
});

test("格式标签与真假", () => {
  assert.equal(formatOf("a@example.com"), "email");
  assert.equal(formatOf("https://shop.example.com/p?utm_source=meta&utm_campaign=d11"), "utm");
  assert.equal(formatOf("utm_source=google&utm_medium=cpc"), "utm");
  assert.equal(formatOf("https://example.com/landing"), "url");
  assert.equal(formatOf("fb.1.1700000000000.AbCdEf123"), "click_id");
  assert.equal(formatOf("Cj0KCQiA" + "x".repeat(30)), "click_id");
  assert.equal(formatOf("CNY"), "currency_code");
  assert.equal(formatOf("ABC"), null);
  assert.equal(formatOf("Asia/Shanghai"), "timezone");
  assert.equal(formatOf("13812345678"), "phone");
  assert.equal(formatOf("+81 90-1234-5678"), "phone");
  assert.equal(formatOf("03-1234-5678"), "phone");
  assert.equal(formatOf("双 11 大促"), null);
  assert.equal(formatOf(12), null);
  assert.equal(parseBooleanLike("是"), true);
  assert.equal(parseBooleanLike("いいえ"), false);
  assert.equal(parseBooleanLike("TRUE"), true);
  assert.equal(parseBooleanLike("maybe"), null);
  assert.ok(TOTAL_LABEL.test("合计"));
  assert.ok(TOTAL_LABEL.test("Total:"));
  assert.ok(TOTAL_LABEL.test("合計"));
  assert.ok(!TOTAL_LABEL.test("合计花费"));
});
