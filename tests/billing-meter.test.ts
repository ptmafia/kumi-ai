/**
 * 计费 B2「计量」（计划 B2，设计第 4 节）：每一次模型请求留一行 usage_events。
 *   - harness 运行：events.ts 的 usage 事件（按 lane 去重）→ meterModelUsage；runs 写缓存读 / 写 tokens 与积分，三列等于事件之和；
 *     runs.cost 在连接没填单价时按价目表 model_prices 估（以前一直是 0）；
 *   - 不经 harness 的三处（会话标题、Agent 起草、评估评判）经 meteredStream 记一行；连接测试不记；
 *   - 自带 Key：credits = 0，costMicros 按同名模型估；演示模型不产生事件；
 *   - 价目表启动时同步、带生效时间，变价前后的用量各按当时的价算；
 *   - 记在谁名下：会话发起人、API Key 创建者、应用使用者、@ 点名记发起人；构建助手 / 调试 / 评估的 source。
 * 用 tests/helpers/scripted-model.ts 的假模型，回复里带缓存命中（cacheRead / cacheWrite）。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns, findRow, findRows, updateRows, countRows } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";

await setupTestDb("billing-meter");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

const meter = await import("../server/billing/meter.ts");
const { MANAGED_MODELS } = await import("../shared/billing/models.ts");
const { creditsMilliFromCost } = await import("../shared/billing/credits.ts");
const { authorize } = await import("../server/store.ts");
const { repo } = await import("../server/db/data-source.ts");
const { UsageEvents, ModelPrices } = await import("../server/db/entities.ts");

// 自带 Key 的连接，模型名与 Kumi 模型目录里的上游模型同名（deepseek-v4-flash）：参考成本按同名单价估
const FLASH = MANAGED_MODELS.find((m) => m.id === "deepseek-flash")!;
const MODEL = FLASH.upstreamModel;
await meter.syncModelPrices();

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const owner = (await app.request("/bootstrap")).body.user as { id: string };
const ctx = await authorize(owner.id, app.workspace);
const provider = await created("provider", "自带 Key", { protocol: "openai", baseUrl: model.base, model: MODEL, contextWindow: 32000, maxRetries: 0 }, "k");
const calc = await created("tool", "计算器", {
  description: "计算器：两数运算",
  type: "builtin",
  builtin: "calculator",
  url: "",
  method: "POST",
  schema: { type: "object", properties: { a: { type: "number" }, b: { type: "number" }, operation: { type: "string" } }, required: ["a", "b", "operation"] },
  headers: {},
  approval: false,
  enabled: true,
});
const agentOf = (name: string, extra: Record<string, unknown> = {}) =>
  created("agent", name, { prompt: "你是助手", providerId: provider.id, model: MODEL, toolIds: [calc.id], memoryEnabled: false, status: "draft", ...extra });
const toolNamed = (i: ScriptInput, word: string) => i.toolDefs.find((d: any) => String(d.function?.description ?? "").includes(word))?.function?.name as string;
// 两轮：先调计算器（缓存写 40），再回答（缓存命中 60）
let seq = 0;
model.setScript(MODEL, (i) =>
  i.lastUser.includes("标题") || i.system.includes("标题") || i.system.includes("titles")
    ? { text: "季度复盘", usage: 30, outputTokens: 4, cacheRead: 10 }
    : i.toolResults.length
      ? { text: "算好了：3", usage: 200, outputTokens: 20, cacheRead: 60 }
      : { calls: [{ id: `c${++seq}`, name: toolNamed(i, "计算器"), args: { a: 1, b: 2, operation: "add" } }], usage: 100, outputTokens: 10, cacheWrite: 40 },
);
const start = async (agentId: string, input: string, o: { kind?: string; as?: { cookie: string }; agentId?: string; session?: string } = {}) => {
  let sessionId = o.session;
  if (!sessionId) {
    const s = await app.request("/sessions", "POST", { agentId }, o.as);
    assert.equal(s.status, 201, s.text);
    sessionId = s.body.id as string;
  }
  if (o.kind) await updateRows("sessions", { id: sessionId }, { kind: o.kind });
  const r = await app.request(`/sessions/${sessionId}/runs`, "POST", { input, ...(o.agentId ? { agentId: o.agentId } : {}) }, o.as);
  assert.equal(r.status, 201, r.text);
  return { sessionId: sessionId!, runId: r.body.runId as string };
};
/** 等运行结束（读库，不受会话可见性影响：成员的会话所有者看不到） */
const waitDone = async (runId: string) => {
  for (let n = 0; n < 600; n++) {
    const r = await findRow<any>("runs", { id: runId });
    if (r && !["running", "awaiting_approval"].includes(r.status)) return r;
    await new Promise((res) => setTimeout(res, 20));
  }
  throw new Error("运行没有结束：" + runId);
};
const eventsOf = (where: Record<string, unknown>) => findRows<any>("usage_events", where);
/** 这次运行至少有一行，且每行都满足 */
const allRows = async (runId: string, ok: (r: any) => boolean) => {
  const rows = await eventsOf({ runId });
  assert.ok(rows.length > 0 && rows.every(ok), JSON.stringify(rows));
};
const sum = (rows: any[], k: string) => rows.reduce((a, r) => a + Number(r[k]), 0);
const expectedCost = (u: { input: number; output: number; cacheRead: number; cacheWrite: number }) =>
  Math.ceil((u.input * FLASH.prices.input + u.output * FLASH.prices.output + u.cacheRead * FLASH.prices.cacheRead + u.cacheWrite * FLASH.prices.cacheWrite) / 1_000_000);

test("两轮的运行记两行（缓存读写分开记）；runs 的缓存两列与积分等于事件之和；自带 Key 不扣积分但有参考成本；runs.cost 按价目表估", async () => {
  const agent = await agentOf("算账");
  const { runId } = await start(agent.id, "算 1+2");
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  const rows = (await eventsOf({ runId })).sort((a, b) => Number(a.at) - Number(b.at));
  assert.equal(rows.length, 2, JSON.stringify(rows));
  assert.deepEqual(
    rows.map((r) => [r.inputTokens, r.cacheReadTokens, r.cacheWriteTokens, r.outputTokens]),
    [
      [100, 0, 40, 10],
      [200, 60, 0, 20],
    ],
  );
  for (const r of rows) {
    assert.equal(r.workspaceId, app.workspace);
    assert.equal(r.userId, owner.id);
    assert.equal(r.source, "conversation");
    assert.equal(r.kind, "model");
    assert.equal(r.agentId, agent.id);
    assert.equal(r.providerId, provider.id);
    assert.equal(r.model, MODEL);
    assert.equal(Number(r.managed), 0);
    assert.equal(Number(r.credits), 0, "自带 Key 不扣积分");
  }
  assert.equal(Number(rows[0].costMicros), expectedCost({ input: 100, output: 10, cacheRead: 0, cacheWrite: 40 }));
  assert.equal(Number(rows[1].costMicros), expectedCost({ input: 200, output: 20, cacheRead: 60, cacheWrite: 0 }));
  assert.ok(Number(rows[0].costMicros) > 0);
  const run = await findRow<any>("runs", { id: runId });
  assert.equal(Number(run.cacheReadTokens), sum(rows, "cacheReadTokens"));
  assert.equal(Number(run.cacheWriteTokens), sum(rows, "cacheWriteTokens"));
  assert.equal(Number(run.credits), sum(rows, "credits"));
  assert.equal(Number(run.inputTokens), 300, "inputTokens 是未命中缓存的输入");
  // 连接没填单价：runs.cost（美元）按价目表估，不再是 0
  assert.ok(Math.abs(Number(run.cost) - sum(rows, "costMicros") / 1_000_000) < 1e-9, `cost=${run.cost}`);
  // 运行详情带出三列
  const detail = await app.request("/runs/" + runId);
  assert.equal(detail.body.cacheReadTokens, 60);
  assert.equal(detail.body.cacheWriteTokens, 40);
  assert.equal(detail.body.credits, 0);
  const session = await app.request("/sessions/" + done.sessionId);
  const summary = session.body.runs.find((r: any) => r.id === runId);
  assert.equal(summary.cacheReadTokens, 60);
  assert.equal(summary.cacheWriteTokens, 40);
});

test("子运行（另一条 lane）的用量记在子运行上，不重复记在父运行上；子运行行也写三列", async () => {
  const child = await agentOf("算账员");
  const parent = await agentOf("总管", { subAgentIds: [child.id], toolIds: [], model: "meter-parent" });
  const PARENT = "meter-parent";
  model.setScript(PARENT, (i) => (i.toolResults.length ? { text: "父完成", usage: 50, outputTokens: 5, cacheRead: 7 } : { calls: [{ id: `p${++seq}`, name: "call_agent", args: { name: "算账员", input: "算 1+2" } }], usage: 50, outputTokens: 5 }));
  const { runId } = await start(parent.id, "让算账员算");
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  const childRun = (await findRows<any>("runs", { parentRunId: runId }))[0];
  assert.ok(childRun, "有子运行");
  const parentRows = await eventsOf({ runId });
  const childRows = await eventsOf({ runId: childRun.id });
  assert.equal(parentRows.length, 2, "父运行只记自己的两次请求");
  assert.equal(childRows.length, 2, "子运行记自己的两次请求");
  assert.ok(parentRows.every((x) => x.model === PARENT && x.agentId === parent.id));
  assert.ok(childRows.every((x) => x.model === MODEL && x.agentId === child.id && x.userId === owner.id && x.source === "conversation"));
  const parentRun = await findRow<any>("runs", { id: runId });
  assert.equal(Number(parentRun.cacheReadTokens), 7);
  const childRow = await findRow<any>("runs", { id: childRun.id });
  assert.equal(Number(childRow.cacheReadTokens), 60);
  assert.equal(Number(childRow.cacheWriteTokens), 40);
});

test("演示模型不产生用量事件", async () => {
  const demo = await created("agent", "演示", { prompt: "你是助手", providerId: "demo", model: "demo", memoryEnabled: false, status: "draft" });
  const { runId } = await start(demo.id, "你好");
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  assert.equal(await countRows("usage_events", { runId }), 0);
});

test("记在谁名下：成员发起的会话记成员；@ 点名记发起人；API Key 记 Key 的创建者（source api）；应用会话记使用者（source app）；调试会话算 conversation；构建助手算 builder；评估会话算 eval", async () => {
  const agent = await agentOf("助理");
  const other = await agentOf("被点名的");
  for (const a of [agent, other]) {
    const p = await app.request(`/agents/${a.id}/publish`, "POST", {});
    assert.equal(p.status, 200, p.text);
  }
  const member = await app.addMember("member");
  const memberId = (await app.request("/bootstrap", "GET", undefined, member)).body.user.id as string;
  // 让成员看得到 Agent
  for (const a of [agent, other]) assert.equal((await app.request(`/assets/${a.id}/sharing`, "PUT", { visibility: "view" })).status, 200);
  const m = await start(agent.id, "成员发起", { as: member });
  assert.equal((await waitDone(m.runId)).status, "completed");
  await allRows(m.runId, (r) => r.userId === memberId && r.source === "conversation");

  // @ 点名：成员在自己的会话里点名另一个 Agent
  const at = await start(agent.id, "请被点名的回答", { as: member, session: m.sessionId, agentId: other.id });
  const atDone = await waitDone(at.runId);
  assert.equal(atDone.status, "completed", atDone.error);
  const atRows = await eventsOf({ runId: at.runId });
  assert.ok(atRows.length > 0 && atRows.every((r) => r.userId === memberId && r.agentId === other.id));

  // 调试会话
  const dbg = await start(agent.id, "调试", { kind: "debug" });
  await waitDone(dbg.runId);
  await allRows(dbg.runId, (r) => r.source === "conversation");

  // 评估会话
  const ev = await start(agent.id, "评估", { kind: "eval" });
  await waitDone(ev.runId);
  await allRows(ev.runId, (r) => r.source === "eval");

  // 应用会话：记使用的人，sourceRef = 应用引用
  const ap = await start(agent.id, "应用里问", { as: member });
  await updateRows("sessions", { id: ap.sessionId }, { kind: "app", appRef: "app:demo-app", appUserId: memberId });
  await waitDone(ap.runId);
  const ap2 = await start(agent.id, "应用里再问", { as: member, session: ap.sessionId });
  await waitDone(ap2.runId);
  const apRows = await eventsOf({ runId: ap2.runId });
  assert.ok(apRows.length > 0 && apRows.every((r) => r.source === "app" && r.sourceRef === "app:demo-app" && r.userId === memberId), JSON.stringify(apRows));

  // 构建助手：工作空间设置里记着的构建助手 id
  const builder = await agentOf("应用构建助手");
  const ws = await findRow<any>("workspaces", { id: app.workspace });
  const settings = JSON.parse(ws.settings || "{}");
  await updateRows("workspaces", { id: app.workspace }, { settings: JSON.stringify({ ...settings, appBuilder: { agentId: builder.id } }) });
  const b = await start(builder.id, "做个应用");
  await waitDone(b.runId);
  await allRows(b.runId, (r) => r.source === "builder");
  await updateRows("workspaces", { id: app.workspace }, { settings: ws.settings });

  // API Key：记 Key 的创建者（所有者），sourceRef = Key id
  const key = await app.request("/api-keys", "POST", { name: "自动化", agentIds: [] });
  assert.equal(key.status, 201, key.text);
  const token = key.body.key as string;
  const res = await fetch(`${app.base}/api/agents/${agent.id}/runs`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ input: "外部调用" }) });
  const body = await res.json();
  assert.ok(res.status === 200 || res.status === 201, JSON.stringify(body));
  await waitDone(body.runId);
  const apiRows = await eventsOf({ runId: body.runId });
  assert.ok(apiRows.length > 0 && apiRows.every((r) => r.source === "api" && r.userId === owner.id && r.sourceRef === key.body.record.id), JSON.stringify(apiRows));
});

test("会话标题、起草、评判各记一行（source 正确）；连接测试不记", async () => {
  const before = await countRows("usage_events", {});
  // 会话标题
  const agent = await agentOf("起名");
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const { maybeGenerateTitle } = await import("../server/engine/session-title.ts");
  await maybeGenerateTitle(ctx, s.body.id, agent.id, "帮我做季度复盘", "帮我做季度复盘");
  await meter.meterIdle();
  // 每个会话第一次运行时也会自动起标题（前面的测试已经各记了一行）：这里只看这个会话的
  assert.ok((await countRows("usage_events", { source: "title" })) > 1, "真实的会话发送路径也记了标题");
  const title = await eventsOf({ source: "title", sourceRef: s.body.id });
  assert.equal(title.length, 1, JSON.stringify(title));
  assert.equal(title[0].sourceRef, s.body.id);
  assert.equal(title[0].userId, owner.id);
  assert.equal(title[0].agentId, agent.id);
  assert.equal(title[0].cacheReadTokens, 10);
  assert.equal(title[0].runId, null);

  // 起草：每次模型请求一行
  const { draftAgent } = await import("../server/engine/agent-draft.ts");
  const { getResource } = { getResource: async () => (await import("../server/store.ts")).resource(ctx, provider.id, "provider") };
  const calls = model.bodies.length;
  await draftAgent(ctx, { description: "帮我写周报" } as any, "zh", { provider: getResource }).catch(() => undefined);
  await meter.meterIdle();
  const drafts = await eventsOf({ source: "draft" });
  assert.equal(drafts.length, model.bodies.length - calls, "起草发了几次请求就记几行");
  assert.ok(drafts.length >= 1 && drafts.every((r) => r.userId === owner.id && r.runId === null));
  assert.equal(new Set(drafts.map((r) => r.sourceRef)).size, 1, "同一次起草的几行共用一个 sourceRef（按次数限额时按它去重）");
  assert.match(String(drafts[0].sourceRef), /^draft_/);

  // 评判：sourceRef = 评估任务 id
  const { providerCompleter } = await import("../server/evals/deepeval.ts");
  const complete = await providerCompleter(ctx, provider.id, MODEL, { workspaceId: ctx.workspaceId, userId: owner.id, source: "eval", sourceRef: "evalrun_1", agentId: agent.id });
  await complete("给这次回答打分", undefined);
  await meter.meterIdle();
  const judge = (await eventsOf({ sourceRef: "evalrun_1" }));
  assert.equal(judge.length, 1);
  assert.equal(judge[0].source, "eval");

  // 连接测试不计量
  const n = await countRows("usage_events", {});
  const t = await app.request(`/providers/${provider.id}/test`, "POST", {});
  assert.equal(t.status, 200, t.text);
  await meter.meterIdle();
  assert.equal(await countRows("usage_events", {}), n);
  assert.ok(n > before);
});

test("Kumi 模型（managed）按成本 × 1.3 ÷ 5000 微美元记毫积分，扣减钩子在同一事务里被调用；自带 Key 不调扣减", async () => {
  const seen: { ws: string; milli: number; eventId: string; inEvent: boolean }[] = [];
  meter.setDeductor(async (ws, milli, o) => {
    // 同一事务：钩子里读得到刚插入的事件行
    const row = await repo(UsageEvents).findOne({ where: { id: o.usageEventId } });
    seen.push({ ws, milli, eventId: o.usageEventId, inEvent: !!row });
    return { balanceAfter: 0, out: milli > 1_000_000 };
  });
  try {
    const usage = { input: 1000, output: 500, cacheRead: 2000, cacheWrite: 0 };
    const r = await meter.meterModelUsage({ workspaceId: app.workspace, userId: owner.id, source: "conversation", providerId: "kumi", model: FLASH.id, managed: true, usage });
    const cost = expectedCost(usage);
    assert.equal(meter.costMicros(FLASH.id, usage, Date.now()), cost, "按目录 id 找得到单价");
    assert.equal(r.credits, creditsMilliFromCost(cost));
    assert.equal(r.out, false);
    const row = await findRow<any>("usage_events", { id: r.eventId });
    assert.equal(Number(row.managed), 1);
    assert.equal(Number(row.credits), r.credits);
    assert.equal(Number(row.costMicros), cost);
    assert.deepEqual(seen, [{ ws: app.workspace, milli: r.credits, eventId: r.eventId, inEvent: true }]);
    const byok = await meter.meterModelUsage({ workspaceId: app.workspace, userId: owner.id, source: "conversation", providerId: provider.id, model: MODEL, managed: false, usage });
    assert.equal(byok.credits, 0);
    assert.equal(seen.length, 1, "自带 Key 不扣");
    // 不认识的模型：成本 0
    assert.equal(meter.costMicros("no-such-model", usage, Date.now()), 0);
    // 沙箱分钟：1 积分 / 分钟
    const sb = await meter.meterSandboxMinutes({ workspaceId: app.workspace, userId: owner.id, sessionId: "s1", minutes: 3 });
    const sbRow = await findRow<any>("usage_events", { id: sb.eventId });
    assert.equal(sbRow.kind, "sandbox");
    assert.equal(sbRow.source, "sandbox");
    assert.equal(Number(sbRow.minutes), 3);
    assert.equal(Number(sbRow.credits), 3000);
    assert.equal(seen.at(-1)!.milli, 3000);
  } finally {
    meter.setDeductor(null);
  }
});

test("价目表：启动同步不重复插行；单价变了插新行（带生效时间），变价前后的用量各按当时的价算", async () => {
  const count = await repo(ModelPrices).count();
  await meter.syncModelPrices();
  assert.equal(await repo(ModelPrices).count(), count, "价格没变不插行");
  const t1 = Date.now() + 1000;
  const changed = MANAGED_MODELS.map((m) => (m.id === FLASH.id ? { ...m, prices: { ...m.prices, input: m.prices.input * 2 } } : m));
  await meter.syncModelPrices({ models: changed, now: t1 });
  const rows = await repo(ModelPrices).find({ where: { model: FLASH.id } });
  assert.equal(rows.length, 2);
  const usage = { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 };
  assert.equal(meter.costMicros(FLASH.id, usage, t1 - 1), FLASH.prices.input, "变价前按旧价");
  assert.equal(meter.costMicros(FLASH.id, usage, t1), FLASH.prices.input * 2, "变价后按新价");
  // 同名的上游模型名（自带 Key 估参考成本用）同样有新行
  assert.equal(meter.costMicros(MODEL, usage, t1 + 5), FLASH.prices.input * 2);
  // 再同步一次同样的价格：不插行
  await meter.syncModelPrices({ models: changed, now: t1 + 10 });
  assert.equal((await repo(ModelPrices).find({ where: { model: FLASH.id } })).length, 2);
});

test("sourceOfRun：会话类型与构建助手", () => {
  assert.equal(meter.sourceOfRun("conversation", "a", []), "conversation");
  assert.equal(meter.sourceOfRun("debug", "a", []), "conversation");
  assert.equal(meter.sourceOfRun("app", "a", []), "app");
  assert.equal(meter.sourceOfRun("api", "a", []), "api");
  assert.equal(meter.sourceOfRun("eval", "a", []), "eval");
  assert.equal(meter.sourceOfRun("conversation", "b", ["b"]), "builder");
  assert.equal(meter.sourceOfRun(null, "a", []), "conversation");
});
