/**
 * 评判调用的时限、截断与重试（2026-10-10 用户数据：评估运行 evrun_6624…里 3 / 4 条的「回答相关性」只留下一句「aborted」）。
 * 根因：评判走 safeFetch 的非流式模式，整次请求 60 秒总时限；思考型评判模型流式输出超过 60 秒，连接被拦腰掐断，
 * Node 只报 aborted，SDK 不重试流到一半的错误。现在：
 *   - 出站走 llmFetch（只限连接与流式空闲，没有总时限）：流得久但一直有输出的回复不会被截断；
 *   - 每次调用的总时限 EVAL_JUDGE_TIMEOUT_MS，到时报「评判超时（N 秒）」；
 *   - 回复达到最大输出长度报「评判模型的回复被截断（超过 N tokens 上限）」；
 *   - 连接中断等临时错误重试 2 次，仍失败报「评判模型调用重试 2 次仍失败：连接中断」；4xx 不重试、原样报错。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
// 连接时限设得比回复流出的总时长短：只管到响应头，不是整次请求的总时限。
// 时限本身给得比满载时本机拿到响应头的耗时宽得多（以前 1 秒 / 4 秒：满载时本机连接就可能拿不到响应头、整次调用也可能超过 4 秒而误报），
// 被测的是相对关系——流出总时长 > 连接时限、评判时限 < 流出总时长——不是绝对时长
const CONNECT_MS = 5_000;
const JUDGE_MS = 10_000;
process.env.LLM_CONNECT_TIMEOUT_MS = String(CONNECT_MS);
process.env.EVAL_JUDGE_TIMEOUT_MS = String(JUDGE_MS);
process.env.EVAL_JUDGE_RETRY_BACKOFF_MS = "50";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { startScriptedModel } from "./helpers/scripted-model.ts";

await setupTestDb("eval-judge-timeout");
const { addResource } = await import("../server/store");
const { providerCompleter, makeJudge } = await import("../server/evals/deepeval");
const { scoreCase } = await import("../server/evals/metrics");
const { translate } = await import("../shared/i18n/index.ts");

const scripted = await startScriptedModel();
/** 自己的假模型：按模型名决定回 length 截断 / 流到一半断开 / 401 */
let hits: Record<string, number> = {};
const sse = (res: ServerResponse, model: string, delta: unknown, finish: string | null = null) =>
  res.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 1, model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
const raw: Server = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const model = JSON.parse(Buffer.concat(chunks).toString()).model as string;
  hits[model] = (hits[model] ?? 0) + 1;
  if (model === "denied") {
    res.writeHead(401, { "content-type": "application/json" });
    return void res.end(JSON.stringify({ error: { message: "invalid api key" } }));
  }
  res.writeHead(200, { "content-type": "text/event-stream" });
  sse(res, model, { role: "assistant" });
  if (model === "long") {
    sse(res, model, { content: '{"statements": ["' });
    sse(res, model, {}, "length");
    return void res.end("data: [DONE]\n\n");
  }
  // drop：前两次流到一半掐断连接；drop-always：每次都掐断
  if (model === "drop-always" || (model === "drop" && hits[model] <= 2)) {
    sse(res, model, { content: '{"verdict' });
    // 先让响应头和第一块到达客户端，再掐断（流到一半断开，与用户数据里的情形一致）
    return void setTimeout(() => res.socket?.destroy(), 100);
  }
  sse(res, model, { content: "ok" });
  sse(res, model, {}, "stop");
  res.end("data: [DONE]\n\n");
});
await new Promise<void>((r) => raw.listen(0, "127.0.0.1", r));
const rawBase = `http://127.0.0.1:${(raw.address() as any).port}/v1`;

after(async () => {
  raw.closeAllConnections();
  raw.close();
  await scripted.close();
  await teardownTestDb();
});

const ws = "ws_judge_timeout";
await seedWorkspace({ workspaceId: ws, userId: "u_jt", name: "J" });
const ctx = { workspaceId: ws, userId: "u_jt", role: "owner" as const };
const scriptedProvider = await addResource(ctx, "provider", "Scripted", { protocol: "openai", baseUrl: scripted.base, model: "judge", contextWindow: 16000, maxRetries: 2 }, "k");
const rawProvider = await addResource(ctx, "provider", "Raw", { protocol: "openai", baseUrl: rawBase, model: "ok", contextWindow: 16000, maxRetries: 2 }, "k");

test("流得比连接时限久、但一直有输出的评判回复不会被拦腰截断（旧实现的整次请求总时限是写死的 60 秒，到点报 aborted；现在连接时限只管到响应头）", async () => {
  // 4 段 × 1.6 秒：流出总时长 > 连接时限（5 秒）
  scripted.setScript("streaming", () => ({ text: "第一段", chunks: [1, 2, 3, 4].map((i) => ({ text: `·${i}`, delayMs: 1_600 })) }));
  const complete = await providerCompleter(ctx, scriptedProvider.id, "streaming");
  const t0 = Date.now();
  assert.equal(await complete("p", undefined), "第一段·1·2·3·4");
  assert.ok(Date.now() - t0 > CONNECT_MS, `回复确实流得比连接时限（${CONNECT_MS / 1000} 秒）久`);
});

test("超过评判时限（EVAL_JUDGE_TIMEOUT_MS）：回答相关性记为「评判超时（10 秒）」，不重试", async () => {
  // 回复一直有输出（不触发空闲时限），流完要 0.9 + 30 × 0.6 ≈ 19 秒，远长于评判时限 10 秒
  const STREAM_MS = 900 + 30 * 600;
  scripted.setScript("slow", () => ({ text: "{}", delayMs: 900, chunks: Array.from({ length: 30 }, () => ({ text: " ", delayMs: 600 })) }));
  const before = scripted.bodies.length;
  const judge = await makeJudge(await providerCompleter(ctx, scriptedProvider.id, "slow"), "slow");
  const t0 = Date.now();
  const [r] = await scoreCase({ input: "上周的周报", actualOutput: "这是周报。" }, [{ id: "answer_relevancy", key: "answer_relevancy", threshold: 0.5 }], judge);
  assert.equal(r.error, "评判超时（10 秒）");
  assert.equal(scripted.bodies.length - before, 1, "超时不重试");
  // 到时就停：比整段回复流完早（以前写死 < 8 秒，满载时调度慢一点就误报；现在比的是「流完要多久」）
  assert.ok(Date.now() - t0 < STREAM_MS, `用了 ${Date.now() - t0}ms，回复流完要 ${STREAM_MS}ms`);
  assert.equal(translate("en", "评判超时（{seconds} 秒）", { seconds: 4 }), "Judging timed out (4 s)");
});

test("评判模型的回复达到最大输出长度：报「被截断」，不重试", async () => {
  hits = {};
  const complete = await providerCompleter(ctx, rawProvider.id, "long");
  await assert.rejects(complete("p", { type: "object" }), { message: "评判模型的回复被截断（超过 4096 tokens 上限）" });
  assert.equal(hits.long, 1);
});

test("流到一半连接被掐断：自己重试，第三次成功就用第三次的结果", async () => {
  hits = {};
  const complete = await providerCompleter(ctx, rawProvider.id, "drop");
  assert.equal(await complete("p", undefined), "ok");
  assert.equal(hits.drop, 3);
});

test("一直被掐断：报「评判模型调用重试 2 次仍失败：连接中断」", async () => {
  hits = {};
  const complete = await providerCompleter(ctx, rawProvider.id, "drop-always");
  await assert.rejects(complete("p", undefined), { message: "评判模型调用重试 2 次仍失败：连接中断" });
  assert.equal(hits["drop-always"], 3);
});

test("4xx（Key 无效等）不重试，上游原文照报", async () => {
  hits = {};
  const complete = await providerCompleter(ctx, rawProvider.id, "denied");
  await assert.rejects(complete("p", undefined), (e: Error) => /401/.test(e.message) && !/重试/.test(e.message));
  assert.equal(hits.denied, 1);
});
