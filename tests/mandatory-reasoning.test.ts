// OpenRouter 上 qwen3.8-max 这类"强制推理"端点的回归测试。
//
// 背景：pi-ai 的 openai-completions 对 provider="openrouter" 走 thinkingFormat
// "openrouter" 分支，在 Agent 把推理档位设成 "off"（streamOptionsFor 因此不传
// reasoning）时，会主动往请求体里塞 `reasoning: {effort:"none"}`
// （node_modules/@earendil-works/pi-ai/dist/api/openai-completions.js:687-696）。
// 强制推理的端点收到它就直接 400：
//   "Reasoning is mandatory for this endpoint and cannot be disabled."
// 这个约束在请求发出前无从判别（OpenRouter /models 不暴露），所以只能在流外面
// 包一层，用首个请求的失败来自愈。
//
// —— withMandatoryReasoningRetry 的责任清单（搬运/重构后的验收标准）——
// 这层包装从底层 stream 手里接管了若干责任。每接管一项就要兜到底，漏一项就是一
// 个静默缺陷（本文件第 6 条用例守的那个 bug 就是漏了第 1 项）。改动或搬家之后请
// 逐条重验，标注了用例的由测试守，标注"仅审读"的没有自动化守护：
//   1. 终止事件 / result() 能否 resolve —— 用例「在重试交不出终止事件时补回原始失败」
//   2. 事件转发完整性 —— 用例「不吞掉其它错误」「不重放已经吐出去的内容」
//   3. result() 的取值 —— 用例「换掉 model 重跑」末尾断言 stopReason
//   4. 误触发边界 —— 用例「isMandatoryReasoningError 只认…」
//   5. 底层同步抛出的传播 —— 用例「保持底层的同步抛出行为」
//   6. 无谓重试的抑制（档位已要求推理） —— 用例「本来就要求推理时不做无谓重跑」
//   7. signal / 取消的传递 —— 仅审读：重试沿用同一份 options，signal 原样带过去
//   8. end() 语义与 pi-ai 内层对齐 —— 仅审读：内层同样是 push 终止事件后 end() 不带 result
//   9. 返回对象形状 —— 仅审读：pi-ai 的 stream() 返回裸 AssistantMessageEventStream，无额外属性
//  10. 消费方提前停止迭代 —— 仅审读：生产者继续入队，上界为一次响应，与包装前同形
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "pi-studio-reasoning-"));
const { AssistantMessageEventStream } = await import(
  "@earendil-works/pi-ai/utils/event-stream"
);
const { isMandatoryReasoningError, withMandatoryReasoningRetry } =
  await import("../server/studio/model-retry");
const { streamFor, modelFor, streamOptionsFor } = await import(
  "../server/runtime"
);

const MANDATORY_MESSAGE =
  '400: {"message":"Reasoning is mandatory for this endpoint and cannot be disabled.","code":400,"metadata":{"provider_name":null}}';

const errorEvent = (errorMessage: string) => ({
  type: "error" as const,
  reason: "error",
  error: { role: "assistant", content: [], stopReason: "error", errorMessage },
});

const doneEvent = (text: string) => ({
  type: "done" as const,
  message: {
    role: "assistant",
    content: [{ type: "text", text }],
    stopReason: "stop",
  },
});

/** 把一串事件包装成一个 AssistantMessageEventStream，模拟一次 provider 调用。 */
function scripted(events: any[]) {
  const s = new AssistantMessageEventStream();
  void (async () => {
    for (const e of events) s.push(e);
    s.end();
  })();
  return s;
}

const model = (): any => ({
  id: "qwen/qwen3.8-max-0902",
  provider: "openrouter",
  reasoning: true,
  api: "openai-completions",
  baseUrl: "https://openrouter.ai/api/v1",
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 128000,
  maxTokens: 4096,
});

const drain = async (stream: any) => {
  const seen: any[] = [];
  for await (const e of stream) seen.push(e);
  return seen;
};

test("isMandatoryReasoningError 只认 OpenRouter 的强制推理 400", () => {
  assert.equal(isMandatoryReasoningError(errorEvent(MANDATORY_MESSAGE)), true);
  assert.equal(
    isMandatoryReasoningError(errorEvent("401: invalid api key")),
    false,
  );
  assert.equal(isMandatoryReasoningError(doneEvent("hi")), false);
});

test("withMandatoryReasoningRetry 在首个请求被强制推理拒绝时换掉 model 重跑", async () => {
  const calls: any[] = [];
  const wrapped = withMandatoryReasoningRetry((m: any, _c: any, _o: any) => {
    calls.push(m);
    return calls.length === 1
      ? scripted([errorEvent(MANDATORY_MESSAGE)])
      : scripted([doneEvent("最近网站表现不错")]);
  });

  const stream = wrapped(model(), { messages: [] } as any, {} as any);
  const seen = await drain(stream);

  assert.equal(calls.length, 2, "应当重跑一次");
  assert.equal(
    calls[0].thinkingLevelMap?.off,
    undefined,
    "第一次仍按原样请求，不提前假设端点强制推理",
  );
  assert.equal(
    calls[1].thinkingLevelMap?.off,
    null,
    "重跑时把 off 标成不支持，pi-ai 就不会再发 reasoning 字段",
  );
  assert.deepEqual(
    seen.map((e) => e.type),
    ["done"],
    "调用方不应看到被自愈掉的那条 error",
  );
  assert.equal((await stream.result()).stopReason, "stop");
});

test("withMandatoryReasoningRetry 不吞掉其它错误", async () => {
  let calls = 0;
  const wrapped = withMandatoryReasoningRetry((_m: any, _c: any, _o: any) => {
    calls++;
    return scripted([errorEvent("401: invalid api key")]);
  });
  const seen = await drain(
    wrapped(model(), { messages: [] } as any, {} as any),
  );
  assert.equal(calls, 1, "与推理无关的错误不该触发重跑");
  assert.deepEqual(
    seen.map((e) => e.type),
    ["error"],
  );
});

test("withMandatoryReasoningRetry 不重放已经吐出去的内容", async () => {
  let calls = 0;
  const wrapped = withMandatoryReasoningRetry((_m: any, _c: any, _o: any) => {
    calls++;
    return scripted([
      { type: "text", delta: "已经发出去的一段" },
      errorEvent(MANDATORY_MESSAGE),
    ]);
  });
  const seen = await drain(
    wrapped(model(), { messages: [] } as any, {} as any),
  );
  assert.equal(calls, 1, "已有内容落地后再重跑会造成重复输出");
  assert.deepEqual(
    seen.map((e) => e.type),
    ["text", "error"],
  );
});

test("withMandatoryReasoningRetry 在本来就要求推理时不做无谓重跑", async () => {
  let calls = 0;
  const wrapped = withMandatoryReasoningRetry((_m: any, _c: any, _o: any) => {
    calls++;
    return scripted([errorEvent(MANDATORY_MESSAGE)]);
  });
  await drain(
    wrapped(model(), { messages: [] } as any, { reasoning: "high" } as any),
  );
  assert.equal(calls, 1, "档位已经是 high，重跑只会以同样的理由再失败一次");
});

test("withMandatoryReasoningRetry 在重试交不出终止事件时补回原始失败", async () => {
  // 吞掉第一条 error 是这层包装独有的行为，终止事件的责任因此落在它身上：重试若
  // 空着结束（或同步抛出），out.end() 不带 result，result() 的 promise 永远不
  // resolve——调用方挂死，而且没有任何报错。包装之前原始 error 是会直达调用方的，
  // 所以这是包装自己引入的退化，必须由它自己兜住。
  for (const [label, retryStream] of [
    ["重试流空着结束", () => scripted([])],
    [
      "重试同步抛出",
      () => {
        throw new Error("重试自身起不来");
      },
    ],
  ] as [string, () => any][]) {
    let calls = 0;
    const wrapped = withMandatoryReasoningRetry((_m: any, _c: any, _o: any) => {
      calls++;
      return calls === 1
        ? scripted([errorEvent(MANDATORY_MESSAGE)])
        : retryStream();
    });
    const stream = wrapped(model(), { messages: [] } as any, {} as any);
    const seen = await drain(stream);
    assert.deepEqual(
      seen.map((e) => e.type),
      ["error"],
      `${label}：调用方必须收到原始失败，而不是一段空流`,
    );
    const settled = await Promise.race([
      stream.result(),
      new Promise((r) => setTimeout(() => r("TIMEOUT"), 200)),
    ]);
    assert.notEqual(settled, "TIMEOUT", `${label}：result() 不能永远挂着`);
  }
});

test("withMandatoryReasoningRetry 保持底层的同步抛出行为", () => {
  const wrapped = withMandatoryReasoningRetry(
    (_m: any, _c: any, _o: any): any => {
      throw new Error("缺少 API Key");
    },
  );
  assert.throws(
    () => wrapped(model(), { messages: [] } as any, {} as any),
    /缺少 API Key/,
    "同步抛出必须照旧抛给调用方，不能变成挂住的流",
  );
});

test("端到端：OpenRouter 强制推理端点最终拿到不含 reasoning 的请求", async () => {
  const bodies: any[] = [];
  const sse = [
    'data: {"id":"1","choices":[{"index":0,"delta":{"content":"表现不错"}}]}',
    'data: {"id":"1","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}',
    "data: [DONE]",
    "",
  ].join("\n\n");
  const fetchImpl = async (_url: any, init: any) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    if (body.reasoning)
      return new Response(
        JSON.stringify({
          error: {
            message:
              "Reasoning is mandatory for this endpoint and cannot be disabled.",
            code: 400,
            metadata: { provider_name: null },
          },
        }),
        { status: 400, headers: { "content-type": "application/json" } },
      );
    return new Response(sse, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
  };

  const provider: any = {
    id: "prov_1",
    name: "OpenRouter",
    type: "provider",
    data: {
      protocol: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1",
      model: "qwen/qwen3.8-max-0902",
      supportsReasoning: true,
      maxRetries: 0,
    },
  };

  const stream = streamFor(provider)(
    modelFor(provider, "qwen/qwen3.8-max-0902", 4096) as any,
    { messages: [{ role: "user", content: "最近网站表现如何" }] } as any,
    {
      ...streamOptionsFor(provider, { reasoningLevel: "off" } as any),
      apiKey: "sk-test",
      fetch: fetchImpl as any,
      maxTokens: 4096,
    } as any,
  );
  const seen = await drain(stream);

  assert.equal(bodies.length, 2, "第一次被拒后应当自动重发一次");
  assert.deepEqual(
    bodies[0].reasoning,
    { effort: "none" },
    "第一次仍是 pi-ai 的原生行为",
  );
  assert.equal(
    "reasoning" in bodies[1],
    false,
    "重发的请求里不能再带 reasoning 字段",
  );
  assert.equal(
    seen.some((e) => e.type === "error"),
    false,
    "整轮对调用方来说应当是成功的",
  );
});
