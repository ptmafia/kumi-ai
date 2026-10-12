/**
 * B7：重试只留一层主力。pi-ai 的内层 provider 重试（尊重 Retry-After + 抖动）负责建连失败；
 * 会话层（durable 的 settings.retry，server/engine/durable/kumi-run.ts 每次运行按这次的 Agent 写入）最多再整轮重来 1 次
 * （覆盖流中途断开），且 baseDelayMs 带抖动，避免多实例同步重试。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { runRetryPolicy, runStreamConfig } from "../server/engine/run-config";
import { withMandatoryReasoningRetry } from "../server/engine/model-retry";

test("runRetryPolicy：整轮重试最多 1 次，0 保持 0", () => {
  assert.equal(runRetryPolicy(undefined).maxRetries, 1);
  assert.equal(runRetryPolicy(5).maxRetries, 1);
  assert.equal(runRetryPolicy(0).maxRetries, 0);
});

test("runRetryPolicy：baseDelayMs 带抖动且为整数", () => {
  const lo = runRetryPolicy(2, () => 0).baseDelayMs;
  const hi = runRetryPolicy(2, () => 0.999).baseDelayMs;
  assert.ok(Number.isSafeInteger(lo) && Number.isSafeInteger(hi));
  assert.ok(lo >= 1000 && hi > lo && hi <= 2000, `${lo} ${hi}`);
});

test("runStreamConfig：内层重试次数跟连接走（streamOptions.maxRetries），整轮重试封顶 1 次；演示模型不重试", () => {
  const provider = { id: "p1", data: { protocol: "openai", baseUrl: "http://127.0.0.1:1/v1", model: "m", maxRetries: 3 } } as any;
  const cfg = { providerId: "p1", model: "", reasoningLevel: "off" } as any;
  const c = runStreamConfig(provider, cfg);
  assert.equal(c.streamOptions.maxRetries, 3, "建连失败由 pi-ai 内层按连接的次数重试");
  assert.equal(c.retry.maxRetries, 1, "整轮只再来 1 次，避免两层相乘");
  const demo = runStreamConfig(null, { ...cfg, providerId: "demo" });
  assert.equal(demo.retry.maxRetries, 0);
  assert.deepEqual(demo.streamOptions, {});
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
