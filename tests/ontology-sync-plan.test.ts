/**
 * S 按需同步的节奏（shared/ontology/sync.ts；设计 §2）：回填从今天往前一段一段取到窗口起点；回填完每小时重取最近 3 天、
 * 每天重取最近 35 天（事件）/ 整个窗口（有时间属性的实体）/ 整体一次（没有时间属性的实体）；截断时缩小段长；预计完成时间按速度推算。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { type SyncCursor, advance, backfilled, etaSeconds, monthsAgo, newCursor, nextDueAt, planSlice, progressOf, windowFromOf, SYNC_FULL_MS, SYNC_RECENT_MS } from "../shared/ontology/sync.ts";

const today = "2026-10-25";
const H = 3_600_000;

test("回填窗口：默认 13 个月，since 不早于 25 个月前、不晚于今天；月末对齐", () => {
  assert.equal(windowFromOf(today), "2025-09-25");
  assert.equal(windowFromOf(today, "2020-01-01"), "2024-09-25");
  assert.equal(windowFromOf(today, "2026-01-01"), "2026-01-01");
  assert.equal(windowFromOf(today, "2027-01-01"), today);
  assert.equal(monthsAgo("2026-03-31", 1), "2026-02-28");
});

test("回填：第一段是最近 7 天，往前一段段取；快的段加倍；截断时减半重取；到窗口起点进入已同步", () => {
  let c = newCursor({ kind: "event", timezone: "UTC", today, since: "2026-09-01", requestedBy: "u" });
  let s = planSlice(c, today, 0)!;
  assert.deepEqual(s, { phase: "backfill", range: { from: "2026-10-19", to: "2026-10-25" } });
  c = advance(c, s, { now: 1000, ms: 2000, today });
  assert.equal(c.coveredFrom, "2026-10-19");
  assert.equal(c.coveredTo, "2026-10-25");
  assert.equal(c.chunkDays, 14, "快的段加倍");
  s = planSlice(c, today, 1000)!;
  assert.deepEqual(s.range, { from: "2026-10-05", to: "2026-10-18" });
  const cut = advance(c, s, { now: 2000, ms: 30_000, today, truncated: true });
  assert.equal(cut.chunkDays, 7, "截断：段长减半，不推进");
  assert.equal(cut.coveredFrom, "2026-10-19");
  assert.deepEqual(planSlice(cut, today, 2000)!.range, { from: "2026-10-12", to: "2026-10-18" });
  c = advance(cut, planSlice(cut, today, 2000)!, { now: 3000, ms: 30_000, today });
  assert.equal(c.chunkDays, 7, "慢的段不加倍");
  assert.equal(progressOf(c, today).done, 14);
  assert.equal(progressOf(c, today).total, 55);
  assert.equal(etaSeconds(c, today), Math.round((41 * 62_000) / 14 / 1000));
  for (let i = 0; i < 10 && !backfilled(c); i++) c = advance(c, planSlice(c, today, 4000)!, { now: 5000, ms: 1000, today });
  assert.equal(c.coveredFrom, "2026-09-01", "最后一段不早于窗口起点");
  assert.equal(backfilled(c), true);
  assert.equal(etaSeconds(c, today), null);
  assert.equal(planSlice(c, today, 5000), null, "刚回填完：什么都不用做");
  assert.equal(nextDueAt(c, 5000), 5000 + SYNC_RECENT_MS);
});

test("单日也被截断：照样推进并记下这一天不全", () => {
  let c = { ...newCursor({ kind: "event", timezone: "UTC", today, requestedBy: "u" }), chunkDays: 1 };
  const s = planSlice(c, today, 0)!;
  c = advance(c, s, { now: 1, ms: 1, today, truncated: true });
  assert.equal(c.coveredFrom, today);
  assert.deepEqual(c.partialDays, [today]);
});

test("已同步的事件：每小时重取最近 3 天，每天重取最近 35 天", () => {
  const c = { ...newCursor({ kind: "event", timezone: "UTC", today, requestedBy: "u" }), coveredFrom: "2025-09-25", coveredTo: "2026-10-24", recentAt: 0, fullAt: 0 };
  assert.deepEqual(planSlice(c, today, H), { phase: "recent", range: { from: "2026-10-23", to: today } });
  const r = advance(c, planSlice(c, today, H)!, { now: H, ms: 1, today });
  assert.equal(r.coveredTo, today);
  assert.equal(planSlice(r, today, H + 1), null);
  // 每天重对最近 35 天：按段长分段往前走（段长 7 天起，快的段加倍），走完才算重对完
  let f = r;
  const ranges: string[] = [];
  for (let i = 0; i < 10; i++) {
    const s = planSlice(f, today, SYNC_FULL_MS);
    if (!s || s.phase !== "full") break;
    ranges.push(`${s.range!.from}~${s.range!.to}`);
    f = advance(f, s, { now: SYNC_FULL_MS, ms: 1, today });
  }
  assert.deepEqual(ranges, ["2026-10-19~2026-10-25", "2026-10-05~2026-10-18", "2026-09-21~2026-10-04"]);
  assert.equal(f.fullAt, SYNC_FULL_MS);
  assert.equal(planSlice(f, today, SYNC_FULL_MS + 1), null, "重对完：这一天不再重对");
});

test("重对被截断：缩小段长重取同一段，不原地打转；单日也被截断就记下这一天接着走", () => {
  let c: SyncCursor = { ...newCursor({ kind: "event", timezone: "UTC", today, requestedBy: "u" }), coveredFrom: "2025-09-25", coveredTo: today, recentAt: 0, fullAt: 0, chunkDays: 4 };
  const seen = new Set<string>();
  for (let i = 0; i < 60; i++) {
    const s = planSlice(c, today, SYNC_FULL_MS);
    if (!s || s.phase !== "full") break;
    const key = `${s.range!.from}~${s.range!.to}|${c.chunkDays}`;
    assert.ok(!seen.has(key), `同一段同样的段长不会重复：${key}`);
    seen.add(key);
    c = advance(c, s, { now: SYNC_FULL_MS, ms: 1, today, truncated: true });
  }
  assert.equal(c.fullAt, SYNC_FULL_MS, "最后走完");
  assert.equal(nextDueAt(c, SYNC_FULL_MS) > SYNC_FULL_MS, true, "走完不立刻再来");
  // 每小时的最近 3 天被截断：照样记下这一小时做过，不立刻重来
  const r = advance(c, { phase: "recent", range: { from: "2026-10-23", to: today } }, { now: SYNC_FULL_MS + 2 * H, ms: 1, today, truncated: true });
  assert.equal(r.recentAt, SYNC_FULL_MS + 2 * H);
});

test("有时间属性的实体：每天把整个窗口按段往前重走，走完才算重取完", () => {
  let c: SyncCursor = { ...newCursor({ kind: "entity", timezone: "UTC", today, since: "2026-10-01", requestedBy: "u" }), coveredFrom: "2026-10-01", coveredTo: "2026-10-24", recentAt: 0, fullAt: 0, chunkDays: 10 };
  let s = planSlice(c, today, SYNC_FULL_MS)!;
  assert.deepEqual(s, { phase: "full", range: { from: "2026-10-16", to: today } });
  c = advance(c, s, { now: SYNC_FULL_MS, ms: 30_000, today });
  assert.equal(c.refreshFrom, "2026-10-16");
  assert.equal(c.fullAt, 0, "还没走完");
  assert.equal(nextDueAt(c, SYNC_FULL_MS), SYNC_FULL_MS, "接着走");
  s = planSlice(c, today, SYNC_FULL_MS)!;
  assert.deepEqual(s.range, { from: "2026-10-06", to: "2026-10-15" });
  c = advance(c, s, { now: SYNC_FULL_MS, ms: 30_000, today });
  s = planSlice(c, today, SYNC_FULL_MS)!;
  assert.deepEqual(s.range, { from: "2026-10-01", to: "2026-10-05" });
  c = advance(c, s, { now: SYNC_FULL_MS + 5, ms: 30_000, today });
  assert.equal(c.refreshFrom, null);
  assert.equal(c.fullAt, SYNC_FULL_MS + 5);
});

test("没有时间属性的实体：每天整体取一次", () => {
  let c = newCursor({ kind: "snapshot", timezone: "UTC", today, requestedBy: "u" });
  assert.deepEqual(planSlice(c, today, 0), { phase: "full", range: null });
  assert.deepEqual(progressOf(c, today), { done: 0, total: 1 });
  c = advance(c, { phase: "full", range: null }, { now: 10, ms: 1, today });
  assert.equal(backfilled(c), true);
  assert.equal(planSlice(c, today, 11), null);
  assert.equal(nextDueAt(c, 11), 10 + SYNC_FULL_MS);
});
