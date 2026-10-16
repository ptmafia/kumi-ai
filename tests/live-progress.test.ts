// 分步进度的节流、旁路与校验（server/ontology/live-progress.ts、shared/live-progress.ts）：纯函数，不起服务。
import test from "node:test";
import assert from "node:assert/strict";
import { createProgressReporter, progressSink, withLiveProgress, PROGRESS_INTERVAL_MS } from "../server/ontology/live-progress.ts";
import { parseToolProgress, type LiveProgressItem } from "../shared/live-progress.ts";

const fetchAt = (done: number, total = 8): LiveProgressItem => ({ platform: "Meta", kind: "fetch", done, total });

test("节流：最多每 300 毫秒推一次，间隔内的变化合到下一次，只推最新的", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const sent: LiveProgressItem[][] = [];
  const r = createProgressReporter((items) => sent.push(items));
  r.push(fetchAt(0));
  assert.equal(sent.length, 1, "第一次立刻推");
  t.mock.timers.tick(100);
  r.push(fetchAt(1));
  t.mock.timers.tick(50);
  r.push(fetchAt(2));
  assert.equal(sent.length, 1, "300 毫秒内不再推");
  t.mock.timers.tick(PROGRESS_INTERVAL_MS - 150);
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[1], [fetchAt(2)], "合到下一次、只推最新");
  // 不同平台各记最新的状态
  t.mock.timers.tick(PROGRESS_INTERVAL_MS);
  r.push({ platform: "Shopify", kind: "read", count: 1 });
  assert.deepEqual(sent.at(-1), [fetchAt(2), { platform: "Shopify", kind: "read", count: 1 }]);
});

test("最后一次必推：close 时把间隔内还没推的推出去，之后再来的不推", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 2_000_000 });
  const sent: LiveProgressItem[][] = [];
  const r = createProgressReporter((items) => sent.push(items));
  r.push(fetchAt(7));
  t.mock.timers.tick(10);
  r.push(fetchAt(8));
  assert.equal(sent.length, 1);
  r.close();
  assert.deepEqual(sent.at(-1), [fetchAt(8)]);
  r.push(fetchAt(9));
  t.mock.timers.tick(1000);
  assert.equal(sent.length, 2, "关掉之后不再推");
  // 没有新变化时 close 不重复推
  const sent2: unknown[] = [];
  const r2 = createProgressReporter((items) => sent2.push(items));
  r2.push(fetchAt(1));
  r2.close();
  assert.equal(sent2.length, 1);
});

test("推送出错、回调出错一律吞掉，不影响调用方", async () => {
  const r = createProgressReporter(() => {
    throw new Error("写事件失败");
  });
  assert.doesNotThrow(() => r.push(fetchAt(1)));
  assert.doesNotThrow(() => r.close());
  const sink = progressSink(() => {
    throw new Error("界面那边坏了");
  });
  assert.ok(sink);
  assert.doesNotThrow(() => sink!(fetchAt(1)));
  // 没有回调、也不在工具调用里：undefined（调用处什么也不做）
  assert.equal(progressSink(), undefined);
});

test("工具调用期间挂上 reporter：取数里拿得到；结束（含抛错）后推最后一次并关掉", async () => {
  const sent: LiveProgressItem[][] = [];
  const out = await withLiveProgress((items) => sent.push(items), async () => {
    const sink = progressSink();
    assert.ok(sink, "工具调用里拿得到");
    sink!(fetchAt(1));
    sink!(fetchAt(2));
    await new Promise((r) => setTimeout(r, 5));
    return 42;
  });
  assert.equal(out, 42);
  assert.deepEqual(sent.at(-1), [fetchAt(2)], "结束时推最后一次");
  assert.equal(progressSink(), undefined, "调用结束后不再挂着");
  const sent2: unknown[] = [];
  await assert.rejects(
    withLiveProgress((items) => sent2.push(items), async () => {
      progressSink()!(fetchAt(3));
      progressSink()!(fetchAt(4));
      throw new Error("取数失败");
    }),
    /取数失败/,
  );
  assert.equal(sent2.length, 2, "失败也推最后一次");
  // 没有推送目标（没有运行号）时原样执行
  assert.equal(await withLiveProgress(null, async () => progressSink()), undefined);
});

test("parseToolProgress：只留认得的字段，数字取整、夹在范围内，乱的丢掉", () => {
  assert.equal(parseToolProgress(null), null);
  assert.equal(parseToolProgress({ callId: "c0", items: [] }), null);
  assert.equal(parseToolProgress({ items: [fetchAt(1)] }), null);
  assert.deepEqual(
    parseToolProgress({
      callId: "c0",
      items: [
        { platform: "Meta", kind: "fetch", done: 9, total: 8, extra: "x" },
        { platform: "Meta", kind: "wait", seconds: 0.2 },
        { platform: "", kind: "fetch", done: 1, total: 2 },
        { platform: "Meta", kind: "split", attempt: 0 },
        { platform: "Shopify", kind: "read", count: 1.7 },
        { platform: "Meta", kind: "boom" },
      ],
    }),
    {
      callId: "c0",
      items: [
        { platform: "Meta", kind: "fetch", done: 8, total: 8 },
        { platform: "Meta", kind: "wait", seconds: 1 },
        { platform: "Shopify", kind: "read", count: 1 },
      ],
    },
  );
});

test("限流等待不被同一平台别的几路的段数盖掉：等待结束前一起带上（还要等几秒），结束后只剩取数", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 3_000_000 });
  const sent: LiveProgressItem[][] = [];
  const r = createProgressReporter((items) => sent.push(items));
  r.push({ platform: "Meta", kind: "wait", seconds: 4 });
  t.mock.timers.tick(PROGRESS_INTERVAL_MS + 1000);
  r.push(fetchAt(3));
  assert.deepEqual(sent.at(-1), [{ platform: "Meta", kind: "wait", seconds: 3 }, fetchAt(3)]);
  t.mock.timers.tick(5000);
  r.push(fetchAt(4));
  assert.deepEqual(sent.at(-1), [fetchAt(4)]);
});
