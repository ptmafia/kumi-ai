/**
 * 模型流的空闲看门狗（server/engine/durable/stream-pace.ts idleTimeoutStream / idleWatchedModels；真实模型走查里一次运行停住 15 分钟、
 * 会话锁着、下一句话 409 的根因：模型请求发出后上游一个事件都不回，原来只等 SDK 默认 10 分钟超时 × 内层重试与 6 小时的运行上限）：
 *   - 请求发出后一直没有事件：到 KUMI_STREAM_IDLE_MS 中止并按可重试错误收尾，整轮重来一次；还是挂住就以错误收尾，错误是人话，会话马上能接着发；
 *   - 第一次挂住、重来一次就回了：运行照常完成；
 *   - 慢但一直在流（分片间隔小于空闲上限）：不打断。
 * 脚本化模型（OpenAI 兼容流；waitFor 在发出响应头后不再给分片）。sqlite 与 pg 都跑。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.KUMI_STREAM_IDLE_MS = "1500";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptedReply } from "./helpers/scripted-model.ts";

await setupTestDb("stream-idle-timeout");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});
const p = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "idle", contextWindow: 64000, maxRetries: 1 }, secret: "k" });
assert.equal(p.status, 201, p.text);
const { humanRunError } = await import("../shared/run-error.ts");
let script: (n: number) => ScriptedReply = () => ({ text: "好" });
let calls = 0;
model.setScript("idle", (i) => (/你是 Kumi/.test(i.system) ? script(++calls) : { text: "会话" }));
const never = () => new Promise<void>(() => {});
async function waitEnd(runId: string, capMs = 30_000) {
  const t0 = Date.now();
  for (;;) {
    const run = (await app.request(`/runs/${runId}`)).body;
    if (!["running", "awaiting_approval"].includes(run.status)) return { run, ms: Date.now() - t0 };
    if (Date.now() - t0 > capMs) return { run, ms: Date.now() - t0 };
    await new Promise((r) => setTimeout(r, 100));
  }
}

test("一直挂住：到空闲上限中止、整轮重来一次，还挂住就以错误收尾（人话），会话马上能接着发", async () => {
  calls = 0;
  script = () => ({ text: "好", waitFor: never() });
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input: "你好" });
  assert.equal(r.status, 201, r.text);
  const { run, ms } = await waitEnd(r.body.runId);
  assert.equal(run.status, "failed", JSON.stringify(run));
  assert.ok(ms < 20_000, `收尾用了 ${ms}ms`);
  assert.equal(calls, 2, "整轮重来了一次");
  assert.match(String(run.error), /stream idle timeout/);
  assert.equal(humanRunError(run.error, "zh"), "模型服务太久没有回应，这一轮停下了：可以重新发送");
  // 会话锁已经放开：下一句话不再 409
  script = () => ({ text: "在" });
  const next = await app.request(`/sessions/${sid}/runs`, "POST", { input: "在吗" });
  assert.equal(next.status, 201, next.text);
  assert.equal((await waitEnd(next.body.runId)).run.status, "completed");
});

test("第一次挂住、重来一次就回了：运行照常完成", async () => {
  calls = 0;
  script = (n) => (n === 1 ? { text: "好", waitFor: never() } : { text: "重来后回了" });
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input: "你好" });
  const { run } = await waitEnd(r.body.runId);
  assert.equal(run.status, "completed", JSON.stringify(run));
  assert.equal(calls, 2);
});

test("慢但一直在流（分片间隔小于空闲上限）：不打断", async () => {
  calls = 0;
  script = () => ({ text: "第一段", chunks: [1, 2, 3, 4].map((n) => ({ text: `第${n + 1}段`, delayMs: 800 })) });
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input: "慢慢说" });
  const { run, ms } = await waitEnd(r.body.runId);
  assert.equal(run.status, "completed", JSON.stringify(run));
  assert.ok(ms >= 3000, "确实流了 3 秒以上");
  assert.equal(calls, 1, "没有重来");
});
