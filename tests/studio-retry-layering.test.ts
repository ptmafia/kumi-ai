/**
 * B7：重试只留一层主力。pi-ai 的内层 provider 重试（尊重 Retry-After + 抖动）负责建连失败；
 * Harness 层最多再整轮重来 1 次（覆盖流中途断开），且 baseDelayMs 带抖动，避免多实例同步重试。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { harnessRetryPolicy } from "../server/studio/harness";
import { withMandatoryReasoningRetry } from "../server/studio/model-retry";

test("harnessRetryPolicy：Harness 层最多重试 1 次，0 保持 0", () => {
  assert.equal(harnessRetryPolicy(undefined).maxRetries, 1);
  assert.equal(harnessRetryPolicy(5).maxRetries, 1);
  assert.equal(harnessRetryPolicy(0).maxRetries, 0);
});

test("harnessRetryPolicy：baseDelayMs 带抖动且为整数", () => {
  const lo = harnessRetryPolicy(2, () => 0).baseDelayMs;
  const hi = harnessRetryPolicy(2, () => 0.999).baseDelayMs;
  assert.ok(Number.isSafeInteger(lo) && Number.isSafeInteger(hi));
  assert.ok(lo >= 1000 && hi > lo && hi <= 2000, `${lo} ${hi}`);
});

test("withMandatoryReasoningRetry：底层流迭代抛错不会变成未处理的 rejection，而是收成 error 事件", async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (e: unknown) => unhandled.push(e);
  process.on("unhandledRejection", onUnhandled);
  try {
    const broken = {
      async *[Symbol.asyncIterator]() {
        throw new Error("boom");
      },
    };
    const wrapped = withMandatoryReasoningRetry((_m: any, _c: any, _o?: any) => broken as any);
    const out: any = wrapped({ api: "x", provider: "p", id: "m" }, { messages: [] }, {});
    const events: any[] = [];
    for await (const e of out) events.push(e);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(unhandled.length, 0);
    assert.equal(events.at(-1)?.type, "error");
    assert.match(events.at(-1).error.errorMessage, /boom/);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});
