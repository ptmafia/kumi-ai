import test from "node:test";
import assert from "node:assert/strict";
import { formatDay, formatDuration, formatFullTime, formatKB, formatListTime, formatTime, formatTokens } from "../src/lib/format.ts";
import { isImeComposing, guardImeEscape } from "../src/lib/ime.ts";
import { translate } from "../shared/i18n/index.ts";

test("formatDuration：10 秒内保留一位小数，60 秒内取整秒，更长的显示分秒", () => {
  assert.equal(formatDuration(800), "0.8 秒");
  assert.equal(formatDuration(1049), "1.0 秒");
  assert.equal(formatDuration(12400), "12 秒");
  assert.equal(formatDuration(125000), "2 分 05 秒");
});

test("F4 formatDuration：先四舍五入到对应精度再判断，避免进位溢出（如 10.0 秒）", () => {
  assert.equal(formatDuration(9960), "10 秒");
  assert.equal(formatDuration(59600), "1 分 00 秒");
  assert.equal(formatDuration(119600), "2 分 00 秒");
});

test("时长的英文、日文写法（日文设计评审 #23）", () => {
  assert.equal(translate("en", "{n} 秒", { n: "0.4" }), "0.4s");
  assert.equal(translate("en", "{m} 分 {s} 秒", { m: 1, s: "05" }), "1m 05s");
  assert.equal(translate("ja", "{m} 分 {s} 秒", { m: 1, s: "05" }), "1 分 05 秒");
});

test("formatTime / formatDay：今年的不带年份，往年的带年份", () => {
  const now = new Date(2026, 9, 7, 18, 0).getTime();
  assert.equal(formatTime(new Date(2026, 9, 7, 16, 24).getTime(), now), "10/7 16:24");
  assert.equal(formatTime(new Date(2025, 9, 7, 16, 24).getTime(), now), "2025/10/7 16:24");
  assert.equal(formatDay(new Date(2026, 8, 28).getTime(), now), "9/28");
  assert.equal(formatDay(new Date(2025, 8, 28).getTime(), now), "2025/9/28");
});

test("formatListTime：24 小时内用相对时间，更早与未来的时间用绝对时间", () => {
  const now = new Date(2026, 9, 7, 18, 0).getTime();
  assert.equal(formatListTime(now - 20_000, now), "刚刚");
  assert.equal(formatListTime(now - 3 * 60_000, now), "3分钟前");
  assert.equal(formatListTime(now - 2 * 3600_000, now), "2小时前");
  assert.equal(formatListTime(now - 25 * 3600_000, now), formatTime(now - 25 * 3600_000, now));
  assert.equal(formatListTime(now + 3600_000, now), formatTime(now + 3600_000, now));
});

test("formatFullTime：带年份与星期，给 title 提示用", () => {
  const s = formatFullTime(new Date(2026, 9, 7, 16, 24).getTime());
  assert.match(s, /2026年10月7日/);
  assert.match(s, /周三/);
  assert.match(s, /16:24/);
});

test("isImeComposing：isComposing（合成事件或原生事件）或 keyCode 229 都算变换中", () => {
  assert.equal(isImeComposing({ nativeEvent: { isComposing: true } }), true);
  assert.equal(isImeComposing({ isComposing: true }), true);
  assert.equal(isImeComposing({ keyCode: 229 }), true);
  assert.equal(isImeComposing({ nativeEvent: { isComposing: false }, keyCode: 27 }), false);
  let prevented = 0;
  let called = 0;
  const guard = guardImeEscape(() => called++);
  guard({ isComposing: true, preventDefault: () => prevented++ } as any);
  assert.deepEqual([prevented, called], [1, 0], "变换中按 Esc：拦下，不关闭弹层");
  guard({ isComposing: false, keyCode: 27, preventDefault: () => prevented++ } as any);
  assert.deepEqual([prevented, called], [1, 1]);
});

test("formatTokens：千以上用 k", () => {
  assert.equal(formatTokens(999), "999");
  assert.equal(formatTokens(3400), "3.4k");
});

test("formatKB：至少 1 KB，向上取整", () => {
  assert.equal(formatKB(10), "1 KB");
  assert.equal(formatKB(12 * 1024 + 1), "13 KB");
});
