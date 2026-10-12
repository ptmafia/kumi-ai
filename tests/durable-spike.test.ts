/**
 * pi-durable 迁移原型批（docs/superpowers/plans/2026-10-13-pi-durable-migration.md）。
 *
 * 不接入任何现有运行路径，只验证四件事 + before_payload 的替代：
 *   A 正常调用：模拟审批的 beforeTool 放行 → Kumi 工具（defineTool 包装、replay unsafe）执行一次 → 作答。
 *   B beforeTool 等审批时关掉 Harness → 重开 resume：钩子重跑（审批动作号由 memo 保持不变）、工具只执行一次。
 *   C execute 执行中关掉 → 重开：模型得到 interrupted 结果，工具不重复执行。
 *   D session_commits 上的 DurableDbStorage 跑上游 registerStorageConformance（TEST_DB 选 sqlite / pg），
 *     外加重开回放一致、落后实例写入失败（seq 主键冲突）。
 *   E provider 层注入 temperature / maxTokens（真实 openai-completions 实现 + 假 fetch，断言请求体）。
 * A–C 各在 MemoryStorage（关闭不丢内存，模拟持久存储）与 DurableDbStorage 上各跑一遍。
 */
import { describe, it, after, test } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, countRows } from "./helpers/db.ts";

await setupTestDb("durable-spike");
after(async () => {
  await teardownTestDb();
});

const { id } = await import("../server/store");
const { DurableDbStorage } = await import("../server/engine/durable/storage");
const { toDurableTool } = await import("../server/engine/durable/tools");
const { GenerationParamsRegistry, withGenerationParams } = await import("../server/engine/durable/generation-params");
const { modelFor } = await import("../server/runtime");
const { withSamplingGuard } = await import("../server/engine/sampling");
const { withMandatoryReasoningRetry } = await import("../server/engine/model-retry");
const piAi = await import("@earendil-works/pi-ai");
const { streamSimple: openaiStreamSimple } = await import("@earendil-works/pi-ai/api/openai-completions");
const durable = await import("@earendil-works/pi-durable");
const { registerStorageConformance } = await import("@earendil-works/pi-durable/testing");
const { BACKGROUND_CONTEXT } = await import("@earendil-works/chord/context");
import type { Storage, Harness as HarnessT, Conversation, EntryRecord, ToolRegistration } from "@earendil-works/pi-durable";
import type { KumiToolLike } from "../server/engine/durable/tools";

const { fauxProvider, fauxAssistantMessage, fauxToolCall, fauxText, createModels, createProvider, Type } = piAi;
const { Harness, MemoryStorage, createRegistry, defineExtension, hook, ToolTask, ToolResultEntry, ProviderDoc } = durable;

const cc = BACKGROUND_CONTEXT;
const workspaceId = "ws_durable_spike";
await seedWorkspace({ workspaceId, userId: "u_durable", name: "Durable Spike" });

// ---------- 小工具 ----------
function deferred<T = void>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}
function aborted(signal: AbortSignal | undefined): Promise<never> {
  return new Promise((_, reject) => {
    if (!signal) return;
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}
async function allEntries(conversation: Conversation): Promise<EntryRecord[]> {
  const page = await conversation.entries({}, 1000, undefined, cc);
  return [...page.items].reverse();
}
function toolResults(entries: EntryRecord[]) {
  return entries.filter((e) => ToolResultEntry.is(e)).map((e) => e.model![0] as { isError: boolean; content: { type: string; text?: string }[]; details?: unknown });
}
const textOf = (r: { content: { type: string; text?: string }[] } | undefined) => (r?.content ?? []).map((c) => (c.type === "text" ? c.text : "")).join("|");

// ---------- 两种存储：都能"关掉再开"（模拟进程重启） ----------
type StoreKind = "memory" | "db";
async function storeFactory(kind: StoreKind): Promise<() => Promise<Storage>> {
  if (kind === "memory") {
    const memory = new MemoryStorage();
    // Harness.close() 会关掉 Storage；内存存储关掉就没了，这里让 close 只断开视图，模拟一个持久存储
    const view = new Proxy(memory, {
      get(target, prop) {
        if (prop === "close") return async () => undefined;
        const v = Reflect.get(target, prop, target);
        return typeof v === "function" ? v.bind(target) : v;
      },
    }) as unknown as Storage;
    return async () => view;
  }
  const address = { workspaceId, sessionId: id("dur") };
  await DurableDbStorage.create(address);
  return () => DurableDbStorage.open(address);
}

// ---------- 一个 Kumi 形状的工具 + 模拟审批 ----------
function makeSetup() {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const state = {
    runs: 0,
    asked: 0,
    blockExecute: false,
    operationIds: [] as string[],
    actionIds: [] as string[],
    started: deferred(),
    reached: deferred<string>(),
  };
  // 模拟 Kumi 的 actions 表：审批决定存在进程外（库里），重启后仍在
  const decisions = new Map<string, "approve" | "reject">();
  const decided = new EventTarget();
  const decide = (actionId: string, d: "approve" | "reject") => {
    decisions.set(actionId, d);
    decided.dispatchEvent(new Event(actionId));
  };

  const recordOrder: KumiToolLike<{ workspaceId: string }> = {
    name: "record_order",
    label: "记录订单",
    description: "记录一笔订单（写操作，非幂等）",
    parameters: Type.Object({ item: Type.String(), qty: Type.Number() }),
    executionMode: "sequential",
    async execute(_toolCallId, params, onUpdate, toolContext, invocation, context) {
      state.runs++;
      state.operationIds.push(invocation.operationId);
      onUpdate({ content: [], details: { stage: "writing", workspaceId: toolContext.workspaceId } });
      if (state.blockExecute) {
        state.started.resolve();
        await aborted(context.abortSignal);
      }
      return { content: [{ type: "text", text: `已记录 ${params.item} × ${params.qty}` }], details: { orderNo: `o${state.runs}` } };
    },
  };
  const tool: ToolRegistration = toDurableTool(recordOrder, { workspaceId }, { replay: "unsafe" });

  const registry = createRegistry();
  registry.install(
    defineExtension({
      name: "kumi",
      tools: [tool],
      hooks: [
        hook(ToolTask, {
          // 模拟 approval.ts：动作号按调用内容寻址，memo 首写者胜，重跑拿到同一个；决定已在就直接放行
          beforeTool: async (call, api, context) => {
            state.asked++;
            const actionId = await api.memo<string>("kumi:approval-action", `act_${call.id}_${state.asked}`, context);
            state.actionIds.push(actionId);
            for (;;) {
              const d = decisions.get(actionId);
              if (d === "approve") return undefined;
              if (d === "reject") return { block: "用户拒绝了这次操作" };
              state.reached.resolve(actionId);
              await Promise.race([
                new Promise((r) => decided.addEventListener(actionId, r, { once: true })),
                aborted(context.abortSignal),
              ]);
            }
          },
        }),
      ],
    }),
  );
  const reports: unknown[] = [];
  async function open(storage: Storage) {
    const harness = await Harness.open(storage, { models, registry, settings: {}, onReport: (e: unknown) => reports.push(e) }, cc);
    const root = await harness.root(cc, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
    harness.resume();
    return { harness, root };
  }
  return { faux, state, decide, decisions, open, reports };
}

const CALL = () =>
  fauxAssistantMessage([fauxToolCall("record_order", { item: "咖啡豆", qty: 2 }, { id: "c1" })], { stopReason: "toolUse" });
const DONE = () => fauxAssistantMessage([fauxText("订单已记录")]);

for (const kind of ["memory", "db"] as StoreKind[]) {
  test(`A 正常调用到完成（${kind}）`, async () => {
    const s = makeSetup();
    const storage = await storeFactory(kind);
    s.faux.setResponses([CALL(), DONE()]);
    const { harness, root } = await s.open(await storage());
    const submission = await root.submit({ type: "input", content: "帮我记一单" }, cc);
    const actionId = await s.state.reached.promise;
    s.decide(actionId, "approve");
    const settled = await submission.wait(cc);
    assert.equal(settled.status, "done");
    assert.equal(s.state.runs, 1);
    assert.equal(s.state.asked, 1);
    const entries = await allEntries(root);
    const [result] = toolResults(entries);
    assert.equal(result.isError, false);
    assert.equal(textOf(result), "已记录 咖啡豆 × 2");
    assert.deepEqual(result.details, { orderNo: "o1" });
    assert.deepEqual(
      entries.map((e) => e.kind).filter((k) => k !== "pi.system"),
      ["pi.user", "pi.assistant", "pi.tool-result", "pi.assistant"],
    );
    await harness.close(cc);
    assert.deepEqual(s.reports, []);
  });

  test(`B beforeTool 等审批时关闭 → 重开 resume：钩子重跑、工具只执行一次（${kind}）`, async () => {
    const s = makeSetup();
    const storage = await storeFactory(kind);
    s.faux.setResponses([CALL(), DONE()]);
    let opened = await s.open(await storage());
    const submissionId = (await opened.root.submit({ type: "input", content: "帮我记一单" }, cc)).id;
    const actionId = await s.state.reached.promise;
    await opened.harness.close(cc);
    assert.equal(s.state.runs, 0, "审批前关闭，工具没执行");

    // 服务停着的时候用户在审批卡上点了「批准」（决定落在 actions 表）
    s.decide(actionId, "approve");
    opened = await s.open(await storage());
    const settled = await (await opened.harness.submission(submissionId, cc))!.wait(cc);
    assert.equal(settled.status, "done");
    assert.equal(s.state.asked, 2, "beforeTool 重跑了一次");
    assert.equal(s.state.runs, 1, "工具只执行一次");
    assert.deepEqual(s.state.actionIds, [actionId, actionId], "重跑拿到同一个审批动作号（memo 首写者胜）");
    const [result] = toolResults(await allEntries(opened.root));
    assert.equal(textOf(result), "已记录 咖啡豆 × 2");
    await opened.harness.close(cc);
  });

  test(`C execute 执行中关闭 → 重开得到 interrupted、不重复执行（${kind}）`, async () => {
    const s = makeSetup();
    const storage = await storeFactory(kind);
    s.state.blockExecute = true;
    s.faux.setResponses([CALL(), DONE()]);
    let opened = await s.open(await storage());
    const submissionId = (await opened.root.submit({ type: "input", content: "帮我记一单" }, cc)).id;
    s.decide(await s.state.reached.promise, "approve");
    await s.state.started.promise;
    await opened.harness.close(cc);
    assert.equal(s.state.runs, 1);

    opened = await s.open(await storage());
    const settled = await (await opened.harness.submission(submissionId, cc))!.wait(cc);
    assert.equal(settled.status, "done");
    assert.equal(s.state.runs, 1, "unsafe 工具不重跑");
    const [result] = toolResults(await allEntries(opened.root));
    assert.equal(result.isError, true);
    assert.match(textOf(result), /interrupted and may have partially run/);
    await opened.harness.close(cc);
  });
}

// ---------- D：session_commits 上的 Storage ----------
/** 上游一致性套件用 Vitest/Jest 风格的 expect；这里用 node:assert 实现它用到的那几个匹配器 */
function stripUndefined(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stripUndefined);
  if (v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype)
    return Object.fromEntries(Object.entries(v as object).filter(([, x]) => x !== undefined).map(([k, x]) => [k, stripUndefined(x)]));
  return v;
}
function matchObject(actual: unknown, expected: unknown): void {
  if (expected && typeof expected === "object" && !Array.isArray(expected)) {
    assert.ok(actual && typeof actual === "object", `期望对象，实际 ${JSON.stringify(actual)}`);
    for (const [k, v] of Object.entries(expected)) matchObject((actual as Record<string, unknown>)[k], v);
  } else if (Array.isArray(expected)) {
    assert.ok(Array.isArray(actual) && actual.length === expected.length, `数组长度不同：${JSON.stringify(actual)}`);
    expected.forEach((v, i) => matchObject((actual as unknown[])[i], v));
  } else assert.deepStrictEqual(actual, expected);
}
const expect = (actual: unknown, message?: string) => ({
  toBe: (expected: unknown) => assert.strictEqual(actual, expected, message),
  toBeGreaterThan: (expected: number) => assert.ok((actual as number) > expected, message ?? `${actual} > ${expected}`),
  toEqual: (expected: unknown) => assert.deepStrictEqual(stripUndefined(actual), stripUndefined(expected), message),
  toMatchObject: (expected: unknown) => matchObject(actual, expected),
  toBeTruthy: () => assert.ok(actual, message),
  rejects: {
    toThrow: async (expected?: string | RegExp) => {
      await assert.rejects(actual as Promise<unknown>, (e: unknown) => {
        const msg = e instanceof Error ? e.message : String(e);
        if (expected === undefined) return true;
        return typeof expected === "string" ? msg.includes(expected) : expected.test(msg);
      });
    },
  },
});

registerStorageConformance({ describe, it, expect }, `D DurableDbStorage 一致性（${process.env.TEST_DB || "sqlite"}）`, async (use) => {
  const storage = await DurableDbStorage.create({ workspaceId, sessionId: id("dur") });
  try {
    await use(storage);
  } finally {
    await storage.close(cc);
  }
});

test("D DurableDbStorage：一轮完整运行后重开，回放出逐项相同的会话 / 条目 / 任务 / 提交 / 文档", async () => {
  const s = makeSetup();
  const address = { workspaceId, sessionId: id("dur") };
  await DurableDbStorage.create(address);
  s.faux.setResponses([CALL(), DONE()]);
  const { harness, root } = await s.open(await DurableDbStorage.open(address));
  const sub = await root.submit({ type: "input", content: "帮我记一单" }, cc);
  s.decide(await s.state.reached.promise, "approve");
  assert.equal((await sub.wait(cc)).status, "done");

  const dump = async (st: Storage) => ({
    conversations: (await st.scanConversations({}, 1000, undefined, cc)).items,
    entries: (await st.scanEntries({ conversationId: root.id } as never, 1000, undefined, cc)).items,
    tasks: (await st.scanTasks({}, 1000, undefined, cc)).items,
    submissions: (await st.scanSubmissions({}, 1000, undefined, cc)).items,
    documents: (await st.scanDocuments({ scope: { kind: "conversation", conversationId: root.id } } as never, 1000, undefined, cc)).items,
  });
  const live = await DurableDbStorage.open(address);
  const before = await dump(live);
  await live.close(cc);
  await harness.close(cc);
  const reopened = await DurableDbStorage.open(address);
  const afterDump = await dump(reopened);
  assert.deepStrictEqual(stripUndefined(afterDump), stripUndefined(before));
  assert.ok(before.entries.length >= 5 && before.tasks.length >= 3, "确实回放了一轮运行");
  assert.ok((await countRows("session_commits", { sessionId: address.sessionId })) > 5);
  await reopened.close(cc);
});

test("D DurableDbStorage：落后的实例提交失败、内存不变（(sessionId, seq) 主键做乐观并发闸）", async () => {
  const address = { workspaceId, sessionId: id("dur") };
  await DurableDbStorage.create(address);
  const a = await DurableDbStorage.open(address);
  const b = await DurableDbStorage.open(address);
  await a.commit([{ type: "conversation", value: { id: 1 } } as never], cc);
  await assert.rejects(b.commit([{ type: "conversation", value: { id: 1 } } as never], cc));
  assert.equal(b.lastSeq, 0, "失败的提交不进内存");
  assert.equal(await b.conversation(1 as never, cc), undefined);
  await a.close(cc);
  await b.close(cc);
});

// ---------- E：before_payload 的替代 ----------
test("E provider 层按会话注入 temperature / maxTokens：经 Kumi 的 modelFor + 采样 / 推理重试包装 + 真实 openai-completions 落到请求体", async () => {
  const bodies: Record<string, unknown>[] = [];
  const fakeFetch = async (_url: unknown, init?: { body?: unknown }) => {
    bodies.push(JSON.parse(String(init?.body)));
    const chunk = (o: object) => `data: ${JSON.stringify(o)}\n\n`;
    const base = { id: "chatcmpl-1", object: "chat.completion.chunk", created: 1, model: "gpt-test" };
    const sse =
      chunk({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: "好的" }, finish_reason: null }] }) +
      chunk({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } }) +
      "data: [DONE]\n\n";
    return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  const params = new GenerationParamsRegistry();
  // 与 server/engine/models.ts buildProvider 同一套叠法，只是换成 pi-ai 1.x 的 createProvider / API 实现
  const resource = { id: "prov_test", name: "测试连接", data: { protocol: "openai", model: "gpt-test", baseUrl: "https://llm.example.test/v1" } };
  const model = { ...modelFor(resource as never, "gpt-test", 4096), provider: "prov_test" };
  const provider = createProvider({
    id: "prov_test",
    name: "测试连接",
    auth: { apiKey: { name: "测试连接", resolve: async () => ({ auth: { apiKey: "sk-test" }, source: "resource-secret" }) } },
    models: [model as never],
    api: {
      "openai-completions": {
        stream: (() => {
          throw new Error("harness 只走 streamSimple");
        }) as never,
        streamSimple: withGenerationParams(
          withSamplingGuard(withMandatoryReasoningRetry(((m: any, c: any, o: any) => openaiStreamSimple(m, c, { ...o, fetch: fakeFetch as never })) as never)) as any,
          params.lookup,
        ) as never,
      },
    },
  } as never);
  const models = createModels();
  models.setProvider(provider);
  const harness = await Harness.open(new MemoryStorage(), { models, registry: createRegistry() }, cc);
  const ref = { model: { provider: "prov_test", modelId: "gpt-test" } };
  const configured = await harness.root(cc, { agent: ref });
  const plain = await harness.createConversation({ ownership: { kind: "ownerless" }, agent: ref }, cc);

  // 运行开始时读出（必要时建出）会话的 provider sessionId，登记这个 Agent 的生成参数
  const sid = await configured.commit(async (tx) => (await tx.doc(ProviderDoc, configured.id)).sessionId, cc);
  params.set(sid, { temperature: 0.3, maxTokens: 777 });

  const a = await (await configured.submit({ type: "input", content: "你好" }, cc)).wait(cc);
  assert.equal(a.status, "done");
  const b = await (await plain.submit({ type: "input", content: "你好" }, cc)).wait(cc);
  assert.equal(b.status, "done");

  assert.equal(bodies.length, 2);
  assert.equal(bodies[0].temperature, 0.3, "登记过的会话带上 Agent 的温度");
  assert.equal(bodies[0].max_tokens, 777, "登记过的会话带上 Agent 的 maxTokens（compat.maxTokensField = max_tokens）");
  assert.equal("temperature" in bodies[1], false, "没登记的会话不带温度");
  assert.equal(bodies[1].max_tokens, 4096, "没登记的会话用目录的 maxTokens");
  assert.equal(bodies[0].model, "gpt-test");
  await harness.close(cc);
});

// ---------- F：积分不足的请求前拦截（调研文档 1.2「需验证」） ----------
test("F 钩子抛错拦不住请求（pi-durable fail-open）：beforeRequest 抛错后模型请求照发", async () => {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const registry = createRegistry();
  registry.install(
    defineExtension({
      name: "kumi-credits",
      hooks: [hook(durable.GenerationTask, { beforeRequest: () => { throw new Error("积分不足"); } })],
    }),
  );
  const reports: unknown[] = [];
  const harness = await Harness.open(new MemoryStorage(), { models, registry, onReport: (e: unknown) => reports.push(e) }, cc);
  const root = await harness.root(cc, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
  faux.setResponses([DONE()]);
  const settled = await (await root.submit({ type: "input", content: "你好" }, cc)).wait(cc);
  assert.equal(settled.status, "done");
  assert.equal(faux.state.callCount, 1, "请求照样发出——不能用钩子抛错做积分拦截");
  assert.ok(reports.some((e) => e instanceof Error && e.message === "积分不足"), "错误只被报告");
  await harness.close(cc);
});

test("F provider 层拦截（generation-params deny）：不发请求、运行以 model_error 干净结束、补足后能接着提交", async () => {
  let calls = 0;
  const params = new GenerationParamsRegistry();
  const inner = (_m: unknown, _c: unknown, _o: unknown) => {
    calls++;
    const s = piAi.createAssistantMessageEventStream();
    const msg = DONE();
    queueMicrotask(() => s.push({ type: "done", reason: "stop", message: msg }));
    return s;
  };
  const resource = { id: "prov_gate", name: "测试连接", data: { protocol: "openai", model: "gpt-test", baseUrl: "https://llm.example.test/v1" } };
  const model = { ...modelFor(resource as never, "gpt-test", 4096), provider: "prov_gate" };
  const provider = createProvider({
    id: "prov_gate",
    auth: { apiKey: { name: "测试连接", resolve: async () => ({ auth: { apiKey: "sk-test" } }) } },
    models: [model as never],
    api: { "openai-completions": { stream: inner as never, streamSimple: withGenerationParams(inner as any, params.lookup) as never } },
  } as never);
  const models = createModels();
  models.setProvider(provider);
  const harness = await Harness.open(new MemoryStorage(), { models, registry: createRegistry() }, cc);
  const root = await harness.root(cc, { agent: { model: { provider: "prov_gate", modelId: "gpt-test" } } });
  const sid = await root.commit(async (tx) => (await tx.doc(ProviderDoc, root.id)).sessionId, cc);

  params.set(sid, { deny: "积分不足，请购买积分后继续" });
  const first = await (await root.submit({ type: "input", content: "你好" }, cc)).wait(cc);
  assert.equal(first.status, "unanswered", JSON.stringify(first));
  assert.equal((first as { reason?: string }).reason, "model_error");
  assert.equal(calls, 0, "没有发出模型请求");
  const last = (await allEntries(root)).at(-1)!;
  assert.equal((last.model?.[0] as { errorMessage?: string }).errorMessage, "积分不足，请购买积分后继续", "错误作为本轮回答记进会话，界面能显示");

  params.set(sid, {});
  const second = await (await root.submit({ type: "input", content: "再试一次" }, cc)).wait(cc);
  assert.equal(second.status, "done", JSON.stringify(second));
  assert.equal(calls, 1);
  await harness.close(cc);
});
