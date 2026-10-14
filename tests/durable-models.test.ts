/**
 * pi-durable 基础批 B3：工作空间 Models + provider 层生成参数（docs/superpowers/plans/2026-10-13-pi-durable-migration.md §5.1）。
 *   - 每个工作空间一份长期 Models：连接增删改后同一份对象就地生效；
 *   - 生成参数按 provider sessionId 登记，三类 provider（自建 / 内置目录 / Kumi 模型）请求体都带上；没登记的会话不受影响；
 *   - 能力表（新 Claude 不接受温度、不能关 thinking、不能强制 tool_choice）在新路径上照样生效；
 *   - 积分闸（Kumi 模型）：余额不足 deny，不发请求，pi-durable 运行以 model_error 干净结束；透支用光后下一次请求被拒、收尾轮放行；
 *   - 计量：每次请求一行 usage_events、token 数正确；采样守卫吃掉的那次 400 不计费。
 * 上游是本地假服务，不调真实模型、不读 .env。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
for (const k of Object.keys(process.env)) if (k.startsWith("KUMI_MODEL_KEY_")) delete process.env[k];
delete process.env.KUMI_REGION;
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { findRows, seedWorkspace, setupTestDb, teardownTestDb, updateRows } from "./helpers/db.ts";

await setupTestDb("durable-models");

// ---- 假上游：记录请求体；OpenAI 兼容流式回复（用量可调）；/v1/messages 回一个不相关的 400 ----
type Seen = { url: string; body: any };
const seen: Seen[] = [];
let usage = { prompt_tokens: 11, completion_tokens: 7 };
let reject: ((body: any) => string | undefined) | undefined;
const sse = (body: any) => {
  const chunk = (o: object) => `data: ${JSON.stringify(o)}\n\n`;
  const base = { id: "c1", object: "chat.completion.chunk", created: 1, model: body.model };
  return (
    chunk({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: "好的" }, finish_reason: null }] }) +
    chunk({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }) +
    chunk({ ...base, choices: [], usage: { ...usage, total_tokens: usage.prompt_tokens + usage.completion_tokens } }) +
    "data: [DONE]\n\n"
  );
};
const upstream: Server = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
  seen.push({ url: req.url ?? "", body });
  const bad = reject?.(body);
  if (bad || !req.url?.endsWith("/chat/completions")) {
    res.writeHead(400, { "content-type": "application/json" });
    return void res.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: bad ?? "fake upstream" } }));
  }
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.end(sse(body));
});
await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${(upstream.address() as { port: number }).port}`;

process.env.KUMI_MODEL_KEY_DEEPSEEK = "sk-test-platform-deepseek-b3d";
const { _setUpstreamBaseUrlForTests } = await import("../server/billing/kumi-catalog.ts");
_setUpstreamBaseUrlForTests("deepseek", `${origin}/v1`);
const { _setOutboundFetchForTests } = await import("../server/engine/catalog.ts");
// 内置目录 provider 的出站换成记录用的假 fetch（同一个假上游的回复）
_setOutboundFetchForTests((async (input: unknown, init?: { body?: unknown }) => {
  const body = JSON.parse(String(init?.body ?? "{}"));
  seen.push({ url: String(input), body });
  return new Response(sse(body), { status: 200, headers: { "content-type": "text/event-stream" } });
}) as never);

after(async () => {
  _setOutboundFetchForTests(undefined);
  _setUpstreamBaseUrlForTests("deepseek", undefined);
  delete process.env.KUMI_MODEL_KEY_DEEPSEEK;
  await new Promise<void>((r) => {
    upstream.closeAllConnections();
    upstream.close(() => r());
  });
  await teardownTestDb();
});

const { addResource, updateResource, resource } = await import("../server/store.ts");
const { trashAsset } = await import("../server/assets/repo.ts");
const { workspaceModels, invalidateWorkspaceModels, createKumiModels } = await import("../server/engine/models.ts");
const { ensureKumiConnection } = await import("../server/billing/kumi-provider.ts");
const C = await import("../server/billing/credits.ts");
const meter = await import("../server/billing/meter.ts");
const { _resetLearnedSamplingForTests } = await import("../server/engine/sampling.ts");
const { MANAGED_MODELS } = await import("../shared/billing/models.ts");
const durable = await import("@earendil-works/pi-durable");
const { BACKGROUND_CONTEXT } = await import("@earendil-works/chord/context");
const { Harness, MemoryStorage, createRegistry, ProviderDoc } = durable;
const cc = BACKGROUND_CONTEXT;
import type { Context } from "../server/store.ts";
import type { GenerationParams } from "../server/engine/durable/generation-params.ts";

await meter.syncModelPrices();
const { ctx, workspaceId } = await seedWorkspace({ workspaceId: "ws_durable_models", userId: "u_dm" });
const owner: Context = { ...ctx, trusted: true };
// 免费版（不是测试环境默认的「内部」套餐——内部套餐不拦积分）
const S = await import("../server/billing/subscriptions.ts");
await S.insertInitialRows({ id: workspaceId, createdAt: Date.now() }, "zh", "free");

const custom = await addResource(owner, "provider", "自建连接", { protocol: "openai", baseUrl: `${origin}/v1`, model: "gpt-test", contextWindow: 32000, maxRetries: 0 }, "sk-tenant");
const builtin = await addResource(owner, "provider", "内置目录", { protocol: "builtin", builtinProvider: "groq", model: "llama-3.1-8b-instant" }, "gsk-tenant");
const kumi = (await ensureKumiConnection(owner))!;
assert.ok(kumi, "平台配着 DeepSeek：工作空间有 Kumi 模型连接");
const FLASH = MANAGED_MODELS.find((m) => m.id === "deepseek-flash")!;

const wm = await workspaceModels(workspaceId);
const userMsg = (text: string) => ({ systemPrompt: "你是助手", messages: [{ role: "user" as const, content: text, timestamp: Date.now() }] });
// 每次调用的上下文多一条上一次的回答：真实运行里同一轮的下一次请求总是带着上一次的回答；记录里已定的上下文完全相同的两次请求
// 按计费幂等键（门槛 L03，generation-params.ts meterKeyFor：只算到最后一条助手消息 / 工具结果为止）只记一次
let calls = 0;
const answer = (i: number) => ({ role: "assistant" as const, content: [{ type: "text" as const, text: `回答 ${i}` }], api: "openai-completions", provider: "p", model: "m", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop" as const, timestamp: 1 });
async function call(providerId: string, modelId: string, sessionId: string | undefined, extra: Record<string, unknown> = {}, ctxExtra: Record<string, unknown> = {}) {
  const model = wm.models.getModel(providerId, modelId);
  assert.ok(model, `${providerId}/${modelId} 已注册`);
  const base = userMsg("你好");
  const n = ++calls;
  const ctx = { ...base, messages: [...Array.from({ length: n - 1 }, (_, i) => [base.messages[0], answer(i)]).flat(), base.messages[0]] };
  return wm.models.streamSimple(model!, { ...ctx, ...ctxExtra } as never, { sessionId, maxRetries: 0, ...extra } as never).result();
}
const maxTokensOf = (b: any) => b.max_tokens ?? b.max_completion_tokens;
async function setBalance(included: number, overdraftLimit = 0) {
  await C.ensurePeriod(workspaceId);
  const now = Date.now();
  await updateRows("credit_balances", { workspaceId }, { periodStart: now - 86_400_000, periodEnd: now + 20 * 86_400_000, included, purchased: 0, overdraftLimit, usedThisPeriod: 0, notified: "{}", pausedAt: null, pausedReason: null });
}
const register = (sid: string, p: GenerationParams) => wm.params.set(sid, p);
const meterOf = (runId: string, extra: Partial<NonNullable<GenerationParams["meter"]>> = {}) => ({ workspaceId, userId: "u_dm", source: "conversation" as const, runId, agentId: "agt_x", ...extra });

await setBalance(1_000_000_000, 0);

test("三类 provider（自建 / 内置目录 / Kumi 模型）请求体都带上登记的温度与 maxTokens；没登记的会话不受影响", async () => {
  register("sid-inject", { temperature: 0.3, maxTokens: 777 });
  for (const [p, m] of [
    [custom.id, "gpt-test"],
    [builtin.id, "llama-3.1-8b-instant"],
    [kumi.id, FLASH.id],
  ] as const) {
    seen.length = 0;
    const a = await call(p, m, "sid-inject");
    assert.equal(a.stopReason, "stop", `${p}: ${a.errorMessage}`);
    const b = await call(p, m, "sid-unregistered");
    assert.equal(b.stopReason, "stop", `${p}: ${b.errorMessage}`);
    assert.equal(seen.length, 2, p);
    assert.equal(seen[0].body.temperature, 0.3, `${p} 登记过的会话带温度`);
    assert.equal(maxTokensOf(seen[0].body), 777, `${p} 登记过的会话带 maxTokens`);
    assert.equal("temperature" in seen[1].body, false, `${p} 没登记的会话不带温度`);
    assert.notEqual(maxTokensOf(seen[1].body), 777, `${p} 没登记的会话用目录值`);
  }
  // Kumi 模型发到上游的是上游模型名
  assert.equal(seen[0].body.model, FLASH.upstreamModel);
  // 调用方显式给的参数优先（压缩请求自己算好的 maxTokens）
  seen.length = 0;
  await call(custom.id, "gpt-test", "sid-inject", { maxTokens: 55 });
  assert.equal(maxTokensOf(seen[0].body), 55);
  // 收尾轮：toolChoice 默认 none
  wm.params.patch("sid-inject", { wrapUp: true });
  seen.length = 0;
  const tools = [{ name: "calc", description: "计算", parameters: { type: "object", properties: {} } }];
  await call(custom.id, "gpt-test", "sid-inject", {}, { tools });
  assert.equal(seen[0].body.tool_choice, "none");
  assert.equal(wm.params.get("sid-inject")?.temperature, 0.3, "patch 只改给的几项");
});

test("旧 harness 的 createKumiModels 不包 provider 层：登记了也不注入（过渡期行为不变）", async () => {
  register("sid-legacy", { temperature: 0.9, maxTokens: 321 });
  const legacy = await createKumiModels(owner);
  seen.length = 0;
  const r = await legacy.streamSimple(legacy.getModel(custom.id, "gpt-test")!, userMsg("你好") as never, { sessionId: "sid-legacy", maxRetries: 0 } as never).result();
  assert.equal(r.stopReason, "stop", r.errorMessage);
  assert.equal("temperature" in seen[0].body, false);
  assert.notEqual(maxTokensOf(seen[0].body), 321);
});

test("能力表在新路径上照样生效：新 Claude 不带温度、不发 thinking disabled、不强制 tool_choice；旧 Claude 照带", async () => {
  const anth = await addResource(owner, "provider", "自建 Anthropic", { protocol: "anthropic", baseUrl: origin, model: "claude-sonnet-5-5", contextWindow: 200000, maxRetries: 0, supportsReasoning: true }, "sk-ant-tenant");
  const anthOld = await addResource(owner, "provider", "自建 Anthropic 旧", { protocol: "anthropic", baseUrl: origin, model: "claude-sonnet-4-6", contextWindow: 200000, maxRetries: 0, supportsReasoning: true }, "sk-ant-tenant");
  await workspaceModels(workspaceId);
  register("sid-claude", { temperature: 0.3, toolChoice: { type: "any" } });
  const tools = [{ name: "calc", description: "计算", parameters: { type: "object", properties: {} } }];
  seen.length = 0;
  await call(anth.id, "claude-sonnet-5-5", "sid-claude", {}, { tools });
  await call(anthOld.id, "claude-sonnet-4-6", "sid-claude", {}, { tools });
  assert.equal(seen.length, 2, JSON.stringify(seen.map((s) => s.url)));
  const [neo, old] = seen.map((s) => s.body);
  assert.equal("temperature" in neo, false, "Sonnet 5.5 不接受温度");
  assert.equal(neo.tool_choice, undefined, "Sonnet 5.5 不接受强制 tool_choice");
  assert.notEqual(neo.thinking?.type, "disabled", "Sonnet 5.5 不能关 thinking");
  assert.equal(old.temperature, 0.3, "Sonnet 4.6 接受温度");
  assert.deepEqual(old.tool_choice, { type: "any" }, "Sonnet 4.6 接受强制 tool_choice");
  assert.equal(old.thinking?.type, "disabled");
});

test("计量：每次请求一行 usage_events（provider / 模型 / token / 积分）；采样守卫重试吃掉的那次 400 不计费；没登记 meter 的不计", async () => {
  usage = { prompt_tokens: 1234, completion_tokens: 56 };
  const metered: unknown[] = [];
  register("sid-meter", { meter: meterOf("run_meter_1", { onMetered: (r) => metered.push(r) }) });
  await call(kumi.id, FLASH.id, "sid-meter");
  await call(custom.id, "gpt-test", "sid-meter");
  await call(custom.id, "gpt-test", "sid-unregistered");
  await wm.params.idle();
  const rows = await findRows<any>("usage_events", { runId: "run_meter_1" });
  assert.equal(rows.length, 2, JSON.stringify(rows));
  const k = rows.find((r) => r.providerId === kumi.id)!;
  assert.equal(k.model, FLASH.id);
  assert.equal(Number(k.managed), 1);
  assert.equal(Number(k.inputTokens), 1234);
  assert.equal(Number(k.outputTokens), 56);
  assert.ok(Number(k.credits) > 0, "Kumi 模型记积分");
  assert.equal(k.userId, "u_dm");
  assert.equal(k.source, "conversation");
  assert.equal(k.agentId, "agt_x");
  const own = rows.find((r) => r.providerId === custom.id)!;
  assert.equal(own.model, "gpt-test");
  assert.equal(Number(own.managed), 0);
  assert.equal(Number(own.credits), 0, "自带 Key 不记积分");
  assert.equal(Number(own.inputTokens), 1234);
  assert.equal(metered.length, 2);

  // 能力表没覆盖的模型回「不支持温度」的 400：采样守卫去掉温度重试一次，只计成功的那一次
  _resetLearnedSamplingForTests();
  const odd = await addResource(owner, "provider", "中转站", { protocol: "openai", baseUrl: `${origin}/v1`, model: "relay-odd-1", contextWindow: 32000, maxRetries: 0 }, "sk-tenant");
  await workspaceModels(workspaceId);
  register("sid-retry", { temperature: 0.4, meter: meterOf("run_meter_2") });
  reject = (b) => (b.model === "relay-odd-1" && "temperature" in b ? "temperature is not supported for this model" : undefined);
  seen.length = 0;
  try {
    const r = await call(odd.id, "relay-odd-1", "sid-retry");
    assert.equal(r.stopReason, "stop", r.errorMessage);
  } finally {
    reject = undefined;
  }
  await wm.params.idle();
  assert.equal(seen.length, 2, "发了两次（第一次 400）");
  const retried = await findRows<any>("usage_events", { runId: "run_meter_2" });
  assert.equal(retried.length, 1, "400 那次不计费");
  assert.equal(Number(retried[0].inputTokens), 1234);
  usage = { prompt_tokens: 11, completion_tokens: 7 };
});

test("积分闸：余额为 0 时 Kumi 模型 deny（不发请求），pi-durable 运行以 model_error 干净结束；补足后同一会话接着能用；自带 Key 不受影响", async () => {
  const harness = await Harness.open(new MemoryStorage(), { models: wm.models, registry: createRegistry() }, cc);
  const root = await harness.root(cc, { agent: { model: { provider: kumi.id, modelId: FLASH.id } } });
  const sid = await root.commit(async (tx) => (await tx.doc(ProviderDoc, root.id)).sessionId, cc);
  register(sid, { maxTokens: 600, meter: meterOf("run_gate_1"), locale: "en" });

  // 正常一轮：带上登记的参数、记一行
  seen.length = 0;
  const ok = await (await root.submit({ type: "input", content: "你好" }, cc)).wait(cc);
  assert.equal(ok.status, "done", JSON.stringify(ok));
  assert.equal(seen.length, 1);
  assert.equal(maxTokensOf(seen[0].body), 600, "pi-durable 传下来的 sessionId 命中登记");
  await wm.params.idle();
  assert.equal((await findRows<any>("usage_events", { runId: "run_gate_1" })).length, 1);

  // 余额为 0、新的一次运行：不发请求，运行干净结束
  await setBalance(0, 0);
  register(sid, { maxTokens: 600, meter: meterOf("run_gate_2"), locale: "en" });
  seen.length = 0;
  const denied = await (await root.submit({ type: "input", content: "再来" }, cc)).wait(cc);
  assert.equal(denied.status, "unanswered", JSON.stringify(denied));
  assert.equal((denied as { reason?: string }).reason, "model_error");
  assert.equal(seen.length, 0, "没有发出模型请求");
  const page = await root.entries({}, 100, undefined, cc);
  const last = page.items[0];
  const err = String((last.model?.[0] as { errorMessage?: string }).errorMessage ?? "");
  assert.ok(err.length > 0 && !/[一-鿿]/.test(err), `拒绝文案按登记的语言（en）：${err}`);
  // 没有自带翻译函数的计费错误（积分用完）也要按语言翻译：原来把 ApiError.localized 摘下来单独调，this 丢了，文案成了
  // 「Cannot read properties of undefined (reading 'source')」（同样没有中文，上一条断言看不出来）
  assert.doesNotMatch(err, /Cannot read|undefined/, err);
  assert.match(err, /credit/i, `是积分用完的拒绝文案：${err}`);
  assert.equal((await findRows<any>("usage_events", { runId: "run_gate_2" })).length, 0, "拒绝不计量");

  // 自带 Key 的模型不过闸
  seen.length = 0;
  const own = await call(custom.id, "gpt-test", sid);
  assert.equal(own.stopReason, "stop", own.errorMessage);
  assert.equal(seen.length, 1);

  // 补足积分：同一会话、新的运行接着能用
  await setBalance(1_000_000_000, 0);
  register(sid, { meter: meterOf("run_gate_3") });
  const again = await (await root.submit({ type: "input", content: "补足了" }, cc)).wait(cc);
  assert.equal(again.status, "done", JSON.stringify(again));
  await harness.close(cc);
});

test("积分闸：同一运行中途透支用光 → onOut、下一次请求被拒；收尾轮（wrapUp）放行并记账", async () => {
  // 上一个用例的计量是异步写的：等它落库再设余额，不然那一笔记到这里设的 1 积分上，第一次请求就被拒（偶发红）
  await wm.params.idle();
  usage = { prompt_tokens: 2_000_000, completion_tokens: 10 };
  await setBalance(1, 0);
  let outs = 0;
  register("sid-out", { meter: meterOf("run_out_1", { onOut: () => void outs++ }) });
  seen.length = 0;
  const first = await call(kumi.id, FLASH.id, "sid-out");
  assert.equal(first.stopReason, "stop", first.errorMessage);
  const second = await call(kumi.id, FLASH.id, "sid-out");
  assert.equal(second.stopReason, "error");
  assert.ok(second.errorMessage, "带拒绝文案");
  assert.equal(seen.length, 1, "第二次没有发出请求");
  assert.equal(outs, 1, "透支用光时回调 onOut");
  wm.params.patch("sid-out", { wrapUp: true });
  const wrap = await call(kumi.id, FLASH.id, "sid-out", {}, { tools: [{ name: "calc", description: "计算", parameters: { type: "object", properties: {} } }] });
  assert.equal(wrap.stopReason, "stop", wrap.errorMessage);
  assert.equal(seen.length, 2);
  assert.equal(seen[1].body.tool_choice, "none");
  await wm.params.idle();
  assert.equal((await findRows<any>("usage_events", { runId: "run_out_1" })).length, 2, "收尾轮也记账");
  // 手动 deny：不发请求
  wm.params.patch("sid-out", { wrapUp: false, deny: "已暂停" });
  seen.length = 0;
  const manual = await call(custom.id, "gpt-test", "sid-out");
  assert.equal(manual.errorMessage, "已暂停");
  assert.equal(seen.length, 0);
  usage = { prompt_tokens: 11, completion_tokens: 7 };
  await setBalance(1_000_000_000, 0);
});

test("连接配置变化：同一份 Models 就地更新（改 / 增 / 删），invalidate 后整体重建", async () => {
  const before = await workspaceModels(workspaceId);
  assert.equal(before.models, wm.models, "同一个工作空间始终是同一份 Models");
  assert.equal(before.params, wm.params);
  const r = await addResource(owner, "provider", "会改的连接", { protocol: "openai", baseUrl: `${origin}/v1`, model: "m-one", contextWindow: 32000, maxRetries: 0 }, "sk-tenant");
  await workspaceModels(workspaceId);
  assert.ok(wm.models.getModel(r.id, "m-one"), "新增的连接注册进来");
  const untouched = wm.models.getProvider(custom.id);

  const cur = await resource(owner, r.id, "provider");
  await updateResource(owner, r.id, cur.name, { ...cur.data, model: "m-two", baseUrl: `${origin}/v2` });
  await workspaceModels(workspaceId);
  assert.equal(wm.models.getModel(r.id, "m-one"), undefined);
  assert.equal(wm.models.getModel(r.id, "m-two")?.baseUrl, `${origin}/v2`, "改了模型与地址立即生效");
  assert.equal(wm.models.getProvider(custom.id), untouched, "没变的连接不重建");

  // 改过的连接照样带登记的参数
  register("sid-rebuilt", { temperature: 0.2 });
  seen.length = 0;
  await wm.models.streamSimple(wm.models.getModel(r.id, "m-two")!, userMsg("hi") as never, { sessionId: "sid-rebuilt", maxRetries: 0 } as never).result();
  assert.equal(seen[0]?.url, "/v2/chat/completions");
  assert.equal(seen[0]?.body.temperature, 0.2);

  await trashAsset(owner, r.id);
  await workspaceModels(workspaceId);
  assert.equal(wm.models.getProvider(r.id), undefined, "删掉的连接移除");

  invalidateWorkspaceModels(workspaceId);
  await workspaceModels(workspaceId);
  assert.notEqual(wm.models.getProvider(custom.id), untouched, "invalidate 后全部重建");
  assert.ok(wm.models.getModel(custom.id, "gpt-test"));
});
