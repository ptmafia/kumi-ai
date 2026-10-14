// 自动化的计划（shared/automations.ts）：每天 / 每周几 / 每月几号 + 时刻，按工作空间时区；月末；夏令时；错过补偿规则。
import test from "node:test";
import assert from "node:assert/strict";
import { nextSlot, normalizeSchedule, prevSlot, scheduleMatchesDay, slotDecision, AUTOMATION_CATCHUP_MS, type AutomationSchedule } from "../shared/automations.ts";

const SH = "Asia/Shanghai";
const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

test("normalizeSchedule：补零、去重排序、不合法返回 null", () => {
  assert.deepEqual(normalizeSchedule({ freq: "daily", time: "9:05" }), { freq: "daily", time: "09:05" });
  assert.deepEqual(normalizeSchedule({ freq: "weekly", days: [3, 1], time: "10:00" }), { freq: "weekly", days: [1, 3], time: "10:00" });
  assert.deepEqual(normalizeSchedule({ freq: "weekly", days: [1, 1], time: "10:00" }), { freq: "weekly", days: [1], time: "10:00" });
  assert.equal(normalizeSchedule({ freq: "weekly", days: [8], time: "10:00" }), null);
  assert.equal(normalizeSchedule({ freq: "weekly", days: [], time: "10:00" }), null);
  assert.equal(normalizeSchedule({ freq: "monthly", days: [0], time: "10:00" }), null);
  assert.deepEqual(normalizeSchedule({ freq: "monthly", days: [31, 1], time: "23:59" }), { freq: "monthly", days: [1, 31], time: "23:59" });
  assert.equal(normalizeSchedule({ freq: "daily", time: "24:00" }), null);
  assert.equal(normalizeSchedule({ freq: "daily", time: "9" }), null);
  assert.equal(normalizeSchedule({ freq: "hourly", time: "09:00" }), null);
  assert.equal(normalizeSchedule(null), null);
});

test("每天：按时区的下一个 HH:mm，严格晚于 now", () => {
  const s: AutomationSchedule = { freq: "daily", time: "09:00" };
  // 上海 2026-10-14 08:00 = UTC 00:00
  const now = Date.parse("2026-10-14T00:00:00Z");
  assert.equal(iso(nextSlot(s, SH, now)), "2026-10-14T01:00:00.000Z");
  assert.equal(iso(nextSlot(s, SH, Date.parse("2026-10-14T01:00:00Z"))), "2026-10-15T01:00:00.000Z");
  assert.equal(iso(prevSlot(s, SH, Date.parse("2026-10-14T01:00:00Z"))), "2026-10-14T01:00:00.000Z");
  assert.equal(iso(prevSlot(s, SH, now)), "2026-10-13T01:00:00.000Z");
  // UTC 时区
  assert.equal(iso(nextSlot(s, "UTC", now)), "2026-10-14T09:00:00.000Z");
});

test("每周几：周一 10:00（2026-10-14 是周三）；多个周几", () => {
  const mon: AutomationSchedule = { freq: "weekly", days: [1], time: "10:00" };
  const wed = Date.parse("2026-10-14T04:00:00Z"); // 上海周三 12:00
  assert.equal(iso(nextSlot(mon, SH, wed)), "2026-10-19T02:00:00.000Z");
  assert.equal(iso(prevSlot(mon, SH, wed)), "2026-10-12T02:00:00.000Z");
  const monFri: AutomationSchedule = { freq: "weekly", days: [1, 5], time: "10:00" };
  assert.equal(iso(nextSlot(monFri, SH, wed)), "2026-10-16T02:00:00.000Z");
  const sun: AutomationSchedule = { freq: "weekly", days: [7], time: "00:30" };
  assert.ok(scheduleMatchesDay(sun, "2026-10-18"));
  assert.equal(iso(nextSlot(sun, SH, wed)), "2026-10-17T16:30:00.000Z");
});

test("每月几号：31 号在小月跑在月末；2 月 29 / 30 / 31 合成一次（月末只跑一次）", () => {
  const d31: AutomationSchedule = { freq: "monthly", days: [31], time: "09:00" };
  assert.equal(iso(nextSlot(d31, "UTC", Date.parse("2026-11-01T00:00:00Z"))), "2026-11-30T09:00:00.000Z");
  assert.equal(iso(nextSlot(d31, "UTC", Date.parse("2027-02-01T00:00:00Z"))), "2027-02-28T09:00:00.000Z");
  assert.equal(iso(nextSlot(d31, "UTC", Date.parse("2028-02-01T00:00:00Z"))), "2028-02-29T09:00:00.000Z");
  const many: AutomationSchedule = { freq: "monthly", days: [29, 30, 31], time: "09:00" };
  const first = nextSlot(many, "UTC", Date.parse("2027-02-01T00:00:00Z"))!;
  assert.equal(iso(first), "2027-02-28T09:00:00.000Z");
  assert.equal(iso(nextSlot(many, "UTC", first)), "2027-03-29T09:00:00.000Z");
  const d1: AutomationSchedule = { freq: "monthly", days: [1, 15], time: "08:00" };
  assert.equal(iso(nextSlot(d1, SH, Date.parse("2026-10-14T00:00:00Z"))), "2026-10-15T00:00:00.000Z");
  assert.equal(iso(nextSlot(d1, SH, Date.parse("2026-10-15T00:00:00Z"))), "2026-11-01T00:00:00.000Z");
});

test("夏令时：纽约每天 09:00 在切换前后都是当地 09:00（UTC 时刻随之变化）；跳过的一小时按跳过后的时刻", () => {
  const ny = "America/New_York";
  const s: AutomationSchedule = { freq: "daily", time: "09:00" };
  // 2026-03-08 开始夏令时（02:00 → 03:00）
  assert.equal(iso(nextSlot(s, ny, Date.parse("2026-03-07T15:00:00Z"))), "2026-03-08T13:00:00.000Z");
  assert.equal(iso(nextSlot(s, ny, Date.parse("2026-03-06T15:00:00Z"))), "2026-03-07T14:00:00.000Z");
  // 2026-11-01 结束夏令时
  assert.equal(iso(nextSlot(s, ny, Date.parse("2026-10-31T14:00:00Z"))), "2026-11-01T14:00:00.000Z");
  // 02:30 在 03-08 不存在：落在跳过之后（03:30 EDT = 07:30Z），只跑一次
  const gap: AutomationSchedule = { freq: "daily", time: "02:30" };
  const t = nextSlot(gap, ny, Date.parse("2026-03-08T05:00:00Z"))!;
  assert.equal(iso(t), "2026-03-08T07:30:00.000Z");
  assert.equal(iso(nextSlot(gap, ny, t)), "2026-03-09T06:30:00.000Z");
  // 01:30 在 11-01 出现两次：取第一次（EDT，05:30Z），当天只跑一次
  const dup: AutomationSchedule = { freq: "daily", time: "01:30" };
  const d1 = nextSlot(dup, ny, Date.parse("2026-11-01T00:00:00Z"))!;
  assert.equal(iso(d1), "2026-11-01T05:30:00.000Z");
  assert.equal(iso(nextSlot(dup, ny, d1)), "2026-11-02T06:30:00.000Z");
});

test("错过补偿：准点跑这一次；6 小时内补最近一次（更早的记错过次数）；更久不补", () => {
  const s: AutomationSchedule = { freq: "daily", time: "09:00" };
  const due = Date.parse("2026-10-14T01:00:00Z");
  assert.deepEqual(slotDecision(s, SH, due, due), { run: due, skipped: null, missed: 0 });
  assert.deepEqual(slotDecision(s, SH, due, due + 3_600_000), { run: due, skipped: null, missed: 0 });
  // 停了三天，第三天 10:00 回来：只补当天 09:00 这一次，前两次记错过
  const back = due + 2 * 86_400_000 + 3_600_000;
  assert.deepEqual(slotDecision(s, SH, due, back), { run: due + 2 * 86_400_000, skipped: null, missed: 2 });
  // 当天 09:00 过了 7 小时才回来：不补
  const late = due + AUTOMATION_CATCHUP_MS + 3_600_000;
  assert.deepEqual(slotDecision(s, SH, due, late), { run: null, skipped: due, missed: 0 });
  // 边界：正好 6 小时内
  assert.equal(slotDecision(s, SH, due, due + AUTOMATION_CATCHUP_MS).run, due);
});
