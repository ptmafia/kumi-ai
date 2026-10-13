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

test("paceStream：第一个带内容的事件立即放行，之后成批放行；结束事件立即放行；事件不丢、顺序不变、结果相同", async () => {
  const inner = new AssistantMessageEventStream();
  const out = paceStream(inner, 100);
  const got: { type: string; at: number; text?: string }[] = [];
  const t0 = performance.now();
  const reading = (async () => {
    for await (const e of out as AsyncIterable<any>) got.push({ type: e.type, at: performance.now() - t0, text: e.partial?.content?.[0]?.text });
  })();
  inner.push({ type: "start", partial: partial("") } as never);
  await sleep(5);
  inner.push({ type: "text_delta", delta: "a", partial: partial("a") } as never);
  await sleep(10);
  assert.deepEqual(got.map((g) => g.type), ["start", "text_delta"], "开头的空事件与第一段立即放行");
  for (const t of ["ab", "abc", "abcd"]) {
    inner.push({ type: "text_delta", delta: t.at(-1), partial: partial(t) } as never);
    await sleep(10);
  }
  assert.equal(got.length, 2, "之后的事件攒着，没到间隔不放行");
  await sleep(90);
  assert.equal(got.length, 5, "到间隔成批放行");
  const batch = got.slice(2).map((g) => g.at);
  assert.ok(Math.max(...batch) - Math.min(...batch) < 5, "同一批一起放行");
  inner.push({ type: "text_delta", delta: "e", partial: partial("abcde") } as never);
  const final = { role: "assistant", content: [{ type: "text", text: "abcde" }], stopReason: "stop", timestamp: Date.now() };
  const tDone = performance.now() - t0;
  inner.push({ type: "done", reason: "stop", message: final } as never);
  inner.end();
  await reading;
  assert.deepEqual(got.map((g) => g.text ?? g.type), ["start", "a", "ab", "abc", "abcd", "abcde", "done"]);
  assert.ok(got.at(-1)!.at - tDone < 10, "结束事件（连同攒着的）不等间隔");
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

test("Harness 上：流式文字第一段在模型吐字后立即提交，之后约每 250ms 一次（不是每块一次）", async () => {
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
        streamSimple: ((m: any, c: any, o: any) => openaiStreamSimple(m, c, { ...o, fetch: slowFetch(50, 20, 30, firstChunkAt) as never })) as never,
      },
    },
  } as never);
  const models = piAi.createModels();
  models.setProvider(provider);
  const storage = new RecordingStorage();
  const harness = await Harness.open(storage, { models: pacedModels(models, 250), registry: createRegistry(), settings: kumiHarnessSettings() }, cc);
  const root = await harness.root(cc, { agent: { model: { provider: "p", modelId: "m" } } });
  const rec = await (await root.submit({ type: "input", content: "你好" }, cc)).wait(cc);
  assert.equal(rec.status, "done");
  const partials = storage.commits.filter((c) => c.partial);
  assert.ok(partials.length >= 2, `有部分输出提交（${partials.length}）`);
  const lag = partials[0].at - firstChunkAt[0];
  assert.ok(lag < 60, `第一段在吐字后 ${lag.toFixed(1)}ms 提交（合批间隔 250ms）`);
  // 约 600ms 的输出：第一段 + 每 250ms 一批 ≈ 3～4 次，远少于 20 块
  assert.ok(partials.length <= 5, `部分输出提交 ${partials.length} 次`);
  for (let i = 2; i < partials.length; i++) assert.ok(partials[i].at - partials[i - 1].at > 200, "第一段之后按间隔合批");
  await harness.close(cc);
});

test("run-signal：写事件后唤醒跟随者；查询期间已唤醒就不等；关闭后不再登记", async () => {
  const sub = subscribeRun("run_x");
  const t0 = performance.now();
  setTimeout(() => signalRun("run_x"), 20);
  await sub.wait(5000);
  assert.ok(performance.now() - t0 < 200, "被唤醒而不是等到超时");
  sub.reset();
  signalRun("run_x");
  assert.equal(sub.fired, true);
  const t1 = performance.now();
  await sub.wait(5000);
  assert.ok(performance.now() - t1 < 5, "已唤醒过：立即返回");
  sub.close();
  const ac = new AbortController();
  const sub2 = subscribeRun("run_y");
  setTimeout(() => ac.abort(), 10);
  await sub2.wait(5000, ac.signal);
  sub2.close();
});
