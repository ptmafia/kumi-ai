import test from "node:test";
import assert from "node:assert/strict";
import { formatDuration, formatTokens, formatKB } from "../src/lib/format.ts";

test("formatDuration：10 秒内保留一位小数，60 秒内取整秒，更长的显示分秒", () => {
  assert.equal(formatDuration(800), "0.8s");
  assert.equal(formatDuration(1049), "1.0s");
  assert.equal(formatDuration(12400), "12s");
  assert.equal(formatDuration(125000), "2m05s");
});

test("F4 formatDuration：先四舍五入到对应精度再判断，避免进位溢出（如 10.0s）", () => {
  assert.equal(formatDuration(9960), "10s");
  assert.equal(formatDuration(59600), "1m00s");
  assert.equal(formatDuration(119600), "2m00s");
});

test("formatTokens：千以上用 k", () => {
  assert.equal(formatTokens(999), "999");
  assert.equal(formatTokens(3400), "3.4k");
});

test("formatKB：至少 1 KB，向上取整", () => {
  assert.equal(formatKB(10), "1 KB");
  assert.equal(formatKB(12 * 1024 + 1), "13 KB");
});
