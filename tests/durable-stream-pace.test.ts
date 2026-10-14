/**
 * 性能修复（报告 2026-10-13 §3.3）：流式文字第一段立即提交、之后按间隔合批（server/engine/durable/stream-pace.ts + settings.ts），
 * 以及运行事件的进程内唤醒（server/engine/run-signal.ts）。不用数据库。
 */
import { test } from "node:test";
import assert from "node:assert/strict";

const { paceStream, pacedModels } = await import("../server/engine/durable/stream-pace");
const { kumiHarnessSettings } = await import("../server/engine/durable/settings");
const { signalRun, subscribeRun } = await import("../server/engine/run-signal");
const piAi = await import("@earendil-works/pi-ai");
const { AssistantMessageEventStream } = await import("@earendil-works/pi-ai/utils/event-stream");
const { streamSimple: openaiStreamSimple } = await import("@earendil-works/pi-ai/api/openai-completions");
const { Harness, MemoryStorage, createRegistry } = await import("@earendil-works/pi-durable");
const { BACKGROUND_CONTEXT: cc } = await import("@earendil-works/chord/context");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const partial = (text: string) => ({ role: "assistant", content: text ? [{ type: "text", text }] : [] });

/** 让出事件循环一次：所有已就绪的微任务（异步迭代的各跳）都跑完。setImmediate 不在假时钟里 */
const flush = () => new Promise((r) => setImmediate(r));

test("paceStream：第一个带内容的事件立即放行，之后成批放行；结束事件立即放行；事件不丢、顺序不变、结果相同", async (t) => {
  // 假时钟：合批定时器与 paceStream 的 now 都由测试推进，不依赖墙钟余量
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let clock = 0;
  const advance = (ms: number) => {
    clock += ms;
    t.mock.timers.tick(ms);
  };
  const inner = new AssistantMessageEventStream();
  const out = paceStream(inner, 100, () => clock);
  const got: { type: string; at: number; text?: string }[] = [];
  const reading = (async () => {
    for await (const e of out as AsyncIterable<any>) got.push({ type: e.type, at: clock, text: e.partial?.content?.[0]?.text });
  })();
  inner.push({ type: "start", partial: partial("") } as never);
  await flush();
  inner.push({ type: "text_delta", delta: "a", partial: partial("a") } as never);
  await flush();
  assert.deepEqual(got.map((g) => g.type), ["start", "text_delta"], "开头的空事件与第一段立即放行（时钟没动）");
  for (const t of ["ab", "abc", "abcd"]) {
    inner.push({ type: "text_delta", delta: t.at(-1), partial: partial(t) } as never);
    await flush();
    advance(10);
    await flush();
  }
  assert.equal(got.length, 2, "之后的事件攒着，没到间隔不放行");
  advance(69);
  await flush();
  assert.equal(got.length, 2, "差 1ms 到间隔仍不放行");
  advance(1);
  await flush();
  assert.equal(got.length, 5, "到间隔成批放行");
  assert.deepEqual(got.slice(2).map((g) => g.at), [100, 100, 100], "同一批在同一时刻一起放行");
  inner.push({ type: "text_delta", delta: "e", partial: partial("abcde") } as never);
  const final = { role: "assistant", content: [{ type: "text", text: "abcde" }], stopReason: "stop", timestamp: Date.now() };
  inner.push({ type: "done", reason: "stop", message: final } as never);
  inner.end();
  await flush();
  assert.equal(got.at(-1)?.type, "done", "结束事件（连同攒着的）不等间隔：时钟没推进就已放行");
  await reading;
  assert.deepEqual(got.map((g) => g.text ?? g.type), ["start", "a", "ab", "abc", "abcd", "abcde", "done"]);
  assert.ok(got.slice(5).every((g) => g.at === 100));
  assert.equal(await (out as any).result(), final);
});

/** 假的 OpenAI 兼容流：首字前 first ms，之后 parts 块、每块间隔 gap ms */
function slowFetch(first: number, parts: number, gap: number, firstChunkAt: number[]) {
  return async () => {
    const enc = new TextEncoder();
    const chunk = (o: object) => enc.encode(`data: ${JSON.stringify(o)}\n\n`);
    const base = { id: "c", object: "chat.completion.chunk", created: 1, model: "m" };
    const body = new ReadableStream({
      async start(ctl) {
        ctl.enqueue(chunk({ ...base, choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }] }));
        await sleep(first);
        for (let i = 0; i < parts; i++) {
          if (i === 0) firstChunkAt.push(performance.now());
          ctl.enqueue(chunk({ ...base, choices: [{ index: 0, delta: { content: `第${i}块。` }, finish_reason: null }] }));
          await sleep(gap);
        }
        ctl.enqueue(chunk({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 20, total_tokens: 25 } }));
        ctl.enqueue(enc.encode("data: [DONE]\n\n"));
        ctl.close();
      },
    });
    return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
  };
}

/** 记下每次提交的时间与是否带部分输出（pi.live 的 generation） */
class RecordingStorage extends MemoryStorage {
  commits: { at: number; partial: boolean }[] = [];
  override async commit(writes: any, context: any) {
    const text = JSON.stringify(writes);
    this.commits.push({ at: performance.now(), partial: text.includes('"generation"') && text.includes("第") });
    return super.commit(writes, context);
  }
}

test("Harness 上：流式文字第一段在模型吐字后立即提交，之后按合批间隔提交（不是每块一次）", async () => {
  // 真实的 Harness + 模拟的慢速模型流，只能用墙钟：间隔放大到 400ms、余量按间隔的比例取，不设几毫秒级的上限
  const INTERVAL = 400;
  const firstChunkAt: number[] = [];
  const model = { id: "m", name: "m", api: "openai-completions", provider: "p", baseUrl: "https://llm.example.test/v1", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100000, maxTokens: 1000 };
  const provider = piAi.createProvider({
    id: "p",
    name: "p",
    auth: { apiKey: { name: "p", resolve: async () => ({ auth: { apiKey: "sk" }, source: "resource-secret" }) } },
    models: [model as never],
    api: {
      "openai-completions": {
        stream: (() => {
          throw new Error("只走 streamSimple");
        }) as never,
        streamSimple: ((m: any, c: any, o: any) => openaiStreamSimple(m, c, { ...o, fetch: slowFetch(50, 20, 50, firstChunkAt) as never })) as never,
      },
    },
  } as never);
  const models = piAi.createModels();
  models.setProvider(provider);
  const storage = new RecordingStorage();
  const harness = await Harness.open(storage, { models: pacedModels(models, INTERVAL), registry: createRegistry(), settings: kumiHarnessSettings() }, cc);
  const root = await harness.root(cc, { agent: { model: { provider: "p", modelId: "m" } } });
  const rec = await (await root.submit({ type: "input", content: "你好" }, cc)).wait(cc);
  assert.equal(rec.status, "done");
  const partials = storage.commits.filter((c) => c.partial);
  assert.ok(partials.length >= 2, `有部分输出提交（${partials.length}）`);
  const lag = partials[0].at - firstChunkAt[0];
  assert.ok(lag < INTERVAL / 2, `第一段在吐字后 ${lag.toFixed(1)}ms 提交，不等合批间隔（${INTERVAL}ms）`);
  // 约 1000ms 的输出：第一段 + 每 400ms 一批 ≈ 3～4 次，远少于 20 块
  assert.ok(partials.length <= 6, `部分输出提交 ${partials.length} 次`);
  for (let i = 2; i < partials.length; i++) assert.ok(partials[i].at - partials[i - 1].at > INTERVAL / 2, "第一段之后按间隔合批");
  await harness.close(cc);
});

test("run-signal：写事件后唤醒跟随者；查询期间已唤醒就不等；关闭后不再登记", async (t) => {
  // 假时钟：等待的超时定时器永远不推进，能返回只可能是被唤醒 / 已唤醒 / 中止
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const sub = subscribeRun("run_x");
  let woke = false;
  const waiting = sub.wait(5000).then(() => (woke = true));
  await flush();
  assert.equal(woke, false, "没有唤醒时在等");
  signalRun("run_x");
  await waiting;
  assert.equal(woke, true, "被唤醒而不是等到超时");
  sub.reset();
  signalRun("run_x");
  assert.equal(sub.fired, true);
  let again = false;
  void sub.wait(5000).then(() => (again = true));
  await flush();
  assert.equal(again, true, "已唤醒过：立即返回");
  sub.close();
  const ac = new AbortController();
  const sub2 = subscribeRun("run_y");
  let aborted = false;
  const w2 = sub2.wait(5000, ac.signal).then(() => (aborted = true));
  await flush();
  assert.equal(aborted, false);
  ac.abort();
  await w2;
  assert.equal(aborted, true, "中止时返回");
  sub2.close();
});
