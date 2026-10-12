/**
 * 计费 B6「沙箱分钟」（计划 B6，设计 1.3 / 4.2 第 3 条）：平台托管沙箱（Cloudflare）按醒着的分钟扣积分。
 *   - 从打开起算，期间每 SANDBOX_METER_INTERVAL_MS 记一笔、关闭 / 删除会话时记最后一段；每段不足 1 分钟按 1 分钟；
 *   - 空闲上限：最后一次操作后 SANDBOX_METER_IDLE_MS（与执行服务的休眠时间一致）就不再计，再有操作时续算；命令在跑时算醒着；
 *   - 多实例 / 同一沙箱多个句柄：同一沙箱同一段时间只记一次（数据库水位线，条件更新）；
 *   - 自带 E2B / 自建执行服务不记；
 *   - 积分用完时拦沙箱不拦对话：打开平台托管沙箱前 canStart，402 时执行类工具返回「本月积分已用完，执行服务暂停」，运行照常结束。
 * 后端是进程内的本地执行器（sandbox/local-executor），当作平台托管的 Cloudflare 桥接 Worker 用（CF_SANDBOX_URL 指向它）；时钟可注入。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import { setupTestDb, teardownTestDb, stopInflightRuns, seedWorkspace, seedUser, insertRow, updateRows, findRows } from "./helpers/db.ts";
import { startApp, startScriptedModel } from "./helpers/scripted-model.ts";

await setupTestDb("billing-sandbox-meter");

const { createLocalExecutor } = await import("../sandbox/local-executor/server.mjs");
const rootDir = mkdtempSync(join(tmpdir(), "kumi-sbx-meter-"));
const executor: Server = createLocalExecutor({ rootDir, authToken: "tok" });
await new Promise<void>((r) => executor.listen(0, "127.0.0.1", r));
const executorUrl = `http://127.0.0.1:${(executor.address() as { port: number }).port}/`;
// 平台托管执行服务：没设置过执行服务的工作空间直接用它（K-22）
process.env.CF_SANDBOX_URL = executorUrl;
process.env.CF_SANDBOX_TOKEN = "tok";

const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await new Promise<void>((r) => executor.close(() => r()));
  await teardownTestDb();
});

const { encrypt, fail } = await import("../server/store.ts");
const sandbox = await import("../server/engine/sandbox.ts");
const sm = await import("../server/billing/sandbox-meter.ts");
const { SANDBOX_COST_MICROS_PER_MINUTE, SANDBOX_MILLI_PER_MINUTE, SANDBOX_METER_INTERVAL_MS } = await import("../shared/billing/types.ts");
const { fakeE2bBackend } = await import("./helpers/fake-e2b.ts");
const { BACKGROUND_CONTEXT } = await import("@earendil-works/pi-agent-core");
import type { Context } from "../server/store.ts";

const MIN = 60_000;
const T0 = Date.UTC(2026, 9, 11, 1, 0, 0);
let T = T0;
sm._setSandboxMeterClockForTests(() => T);
after(() => sm._setSandboxMeterClockForTests(undefined));

const workspaceId = "ws_sbx_meter";
await seedWorkspace({ workspaceId, name: "Sandbox Meter", member: false });
await seedUser("u_sbx_meter");
await insertRow("memberships", { workspaceId, userId: "u_sbx_meter", role: "owner" });
const ctx: Context = { workspaceId, userId: "u_sbx_meter", role: "owner" };

const eventsOf = (sourceRef: string, ws = workspaceId) => findRows<any>("usage_events", { workspaceId: ws, sourceRef, kind: "sandbox" });
const minutesOf = async (sourceRef: string, ws = workspaceId) => (await eventsOf(sourceRef, ws)).map((r) => Number(r.minutes)).sort((a, b) => a - b);
const total = async (sourceRef: string, ws = workspaceId) => (await minutesOf(sourceRef, ws)).reduce((a, b) => a + b, 0);
/** 一次操作（让沙箱「醒着」）：本地执行器上真实的一次文件查询 */
const touch = async (env: { exists(p: string, c: unknown): Promise<unknown> }) => void (await env.exists(".", BACKGROUND_CONTEXT));

test("常量：平台托管沙箱 1 积分 / 分钟，成本按设计约 $0.0012 / 分钟（1,200 微美元）；空闲上限与执行服务休眠时间一致（10 分钟）", () => {
  assert.equal(SANDBOX_MILLI_PER_MINUTE, 1000);
  assert.equal(SANDBOX_COST_MICROS_PER_MINUTE, 1200);
  assert.equal(SANDBOX_METER_INTERVAL_MS, 5 * MIN);
  assert.equal(sm.SANDBOX_METER_IDLE_MS, 10 * MIN);
});

test("起止时间：开 12 分钟后关 → 共记 12 分钟（中途两笔 + 最后一笔）；记在发起者名下、带运行、积分与成本按分钟", async () => {
  T = T0;
  const env = await sandbox.openSandboxFor(ctx, "sess_a", undefined, undefined, { runId: "run_a", userId: () => "u_owner_of_run" });
  T = T0 + 4 * MIN;
  await touch(env);
  T = T0 + 5 * MIN;
  await sm._flushSandboxMeterForTests();
  T = T0 + 9 * MIN;
  await touch(env);
  T = T0 + 10 * MIN;
  await sm._flushSandboxMeterForTests();
  T = T0 + 12 * MIN;
  await env.close();
  await sm._flushSandboxMeterForTests();
  assert.deepEqual(await minutesOf("sess_a"), [2, 5, 5]);
  for (const r of await eventsOf("sess_a")) {
    assert.equal(r.kind, "sandbox");
    assert.equal(r.source, "sandbox");
    assert.equal(r.userId, "u_owner_of_run", "记在运行的发起者名下");
    assert.equal(r.runId, "run_a");
    assert.equal(Number(r.managed), 1);
    assert.equal(Number(r.credits), Number(r.minutes) * SANDBOX_MILLI_PER_MINUTE);
    assert.equal(Number(r.costMicros), Number(r.minutes) * SANDBOX_COST_MICROS_PER_MINUTE);
  }
  // 关闭之后再冲一次不再记
  T = T0 + 30 * MIN;
  await sm._flushSandboxMeterForTests();
  assert.equal(await total("sess_a"), 12);
});

test("不足 1 分钟按 1 分钟；同一沙箱已按整分钟记过的部分，紧接着再打开不重复记", async () => {
  T = T0 + 100 * MIN;
  const a = await sandbox.openSandboxFor(ctx, "sess_short");
  T += 10_000;
  await a.close();
  assert.equal(await total("sess_short"), 1, "10 秒按 1 分钟");
  // 下一次运行在同一分钟里又打开：已付到这一分钟末，不再记
  T += 20_000;
  const b = await sandbox.openSandboxFor(ctx, "sess_short");
  T += 20_000;
  await b.close();
  assert.equal(await total("sess_short"), 1);
  // 跨过已付的那一分钟才继续记
  const c = await sandbox.openSandboxFor(ctx, "sess_short");
  T += 90_000;
  await c.close();
  assert.equal(await total("sess_short"), 3);
});

test("空闲上限与暂停续算：没有操作满 10 分钟后不再计；再有操作从那一刻续算", async () => {
  T = T0 + 200 * MIN;
  const env = await sandbox.openSandboxFor(ctx, "sess_idle");
  T += 30 * MIN; // 30 分钟没动：只算到最后一次操作后 10 分钟
  await sm._flushSandboxMeterForTests();
  assert.equal(await total("sess_idle"), 10);
  T += 10 * MIN; // 又睡了 10 分钟，仍不记
  await sm._flushSandboxMeterForTests();
  assert.equal(await total("sess_idle"), 10);
  await touch(env); // 唤醒
  T += 5 * MIN;
  await env.close();
  assert.equal(await total("sess_idle"), 15);
});

test("命令在跑时算醒着：一条 20 分钟的命令不因为空闲上限少记", async () => {
  const meter = sm.createSandboxMeter({ clock: () => T });
  let release!: () => void;
  const fake = {
    close: async () => undefined,
    exec: () => new Promise<void>((r) => (release = r)),
  };
  T = T0 + 300 * MIN;
  const env = meter.track(fake, { workspaceId, key: "sess_long", sessionId: "sess_long", userId: () => "u_sbx_meter" });
  const running = env.exec();
  T += 20 * MIN;
  await meter.flush();
  assert.equal(await total("sess_long"), 20);
  T += 5 * MIN;
  release();
  await running;
  T += 1 * MIN;
  await env.close();
  assert.equal(await total("sess_long"), 26);
});

test("多实例：两个实例（以及同一实例的两个句柄）同时开着同一个沙箱，同一段时间只记一次；并发冲账也不重复", async () => {
  const m1 = sm.createSandboxMeter({ clock: () => T });
  const m2 = sm.createSandboxMeter({ clock: () => T });
  const fake = () => ({ close: async () => undefined, ping: async () => undefined });
  const target = { workspaceId, key: "sess_multi", sessionId: "sess_multi", userId: () => "u_sbx_meter" };
  T = T0 + 400 * MIN;
  const a = m1.track(fake(), target);
  T += 2 * MIN;
  const b = m2.track(fake(), target);
  const b2 = m2.track(fake(), target);
  T += 3 * MIN;
  await Promise.all([m1.flush(), m2.flush(), m1.flush(), m2.flush()]);
  T += 2 * MIN;
  await a.close();
  await b.ping();
  T += 2 * MIN;
  await Promise.all([m1.flush(), m2.flush()]);
  T += 3 * MIN;
  await Promise.all([b.close(), b2.close()]);
  assert.equal(await total("sess_multi"), 12, JSON.stringify(await minutesOf("sess_multi")));

  // 同一进程里同一会话开两个句柄（运行的沙箱 + 另一个句柄）也只记一次
  T = T0 + 500 * MIN;
  const x = await sandbox.openSandboxFor(ctx, "sess_two_handles");
  const y = await sandbox.openSandboxFor(ctx, "sess_two_handles");
  T += 4 * MIN;
  await Promise.all([x.close(), y.close()]);
  assert.equal(await total("sess_two_handles"), 4);
});

test("删除会话时记最后一段：destroySessionSandbox 结束这个会话沙箱的计时", async () => {
  T = T0 + 600 * MIN;
  const env = await sandbox.openSandboxFor(ctx, "sess_del");
  T += 3 * MIN;
  await sandbox.destroySessionSandbox(ctx, "sess_del");
  assert.equal(await total("sess_del"), 3);
  T += 10 * MIN;
  await touch(env).catch(() => undefined); // 删除后的残留句柄不再计
  await sm._flushSandboxMeterForTests();
  assert.equal(await total("sess_del"), 3);
});

test("资产预览沙箱同样计：从打开起算，记在打开预览的人名下（sourceRef = preview-<资产 id>）", async () => {
  T = T0 + 700 * MIN;
  await sandbox.openPreviewSandbox(ctx, "preview/asset_x");
  T += 30 * MIN; // 预览没人用：空闲上限 10 分钟
  await sm._flushSandboxMeterForTests();
  assert.equal(await total("preview-asset_x"), 10);
  assert.equal((await eventsOf("preview-asset_x"))[0].userId, "u_sbx_meter");
});

test("自带 E2B Key、自建执行服务：不记沙箱分钟", async () => {
  try {
    sandbox._setE2bBackendForTests(() => fakeE2bBackend());
    await updateRows("workspaces", { id: workspaceId }, { settings: JSON.stringify({ sandboxMode: "e2b", e2bTemplate: "base" }), secret: encrypt("e2b-key") });
    T = T0 + 800 * MIN;
    const e = await sandbox.openSandboxFor(ctx, "sess_e2b");
    T += 7 * MIN;
    await e.close();
    await sandbox._resetE2bPoolsForTests();
    await updateRows("workspaces", { id: workspaceId }, { settings: JSON.stringify({ sandboxUrl: executorUrl }), secret: encrypt("tok") });
    const own = await sandbox.openSandboxFor(ctx, "sess_own");
    T += 7 * MIN;
    await own.close();
    await sm._flushSandboxMeterForTests();
    assert.equal((await eventsOf("sess_e2b")).length, 0);
    assert.equal((await eventsOf("sess_own")).length, 0);
  } finally {
    sandbox._setE2bBackendForTests(undefined);
    await updateRows("workspaces", { id: workspaceId }, { settings: "{}", secret: null });
  }
});

let providerId = "";
test("积分用完：打开平台托管沙箱被拦（预览 402；运行里执行类工具返回「本月积分已用完，执行服务暂停」），对话照常结束；自建执行服务不受影响", async () => {
  const out = () => fail(402, "本月积分已用完", undefined, { code: "credits_exhausted" });
  sandbox._setSandboxGateForTests(async (c) => {
    if (c.workspaceId) out();
  });
  try {
    // 预览：402 交给前端的升级提示
    await assert.rejects(sandbox.openPreviewSandbox(ctx, "preview/asset_y"), (e: any) => e.status === 402 && e.code === "credits_exhausted");
    // 运行的沙箱准备：不抛，给出可读的原因
    const setup = await sandbox.prepareSandbox(ctx, "sess_out", []);
    assert.ok("error" in setup);
    assert.equal(setup.error, sandbox.SANDBOX_CREDITS_OUT);
    assert.equal(sandbox.SANDBOX_CREDITS_OUT, "本月积分已用完，执行服务暂停");
    // 自建执行服务不走积分检查
    await updateRows("workspaces", { id: workspaceId }, { settings: JSON.stringify({ sandboxUrl: executorUrl }), secret: encrypt("tok") });
    const own = await sandbox.prepareSandbox(ctx, "sess_out_own", []);
    assert.ok("env" in own, JSON.stringify(own));
    await own.env.close();
    await updateRows("workspaces", { id: workspaceId }, { settings: "{}", secret: null });

    // 整条运行：模型调 bash，拿到工具错误后照常回答，运行 completed
    const p = await app.request("/resources", "POST", { kind: "provider", name: "自带 Key", data: { protocol: "openai", baseUrl: model.base, model: "sbx-model", contextWindow: 32000, maxRetries: 0 }, secret: "k" });
    assert.equal(p.status, 201, p.text);
    providerId = p.body.id;
    const ag = await app.request("/resources", "POST", { kind: "agent", name: "沙箱", data: { prompt: "你是助手", providerId: p.body.id, model: "sbx-model", toolIds: [], memoryEnabled: false, status: "draft", sandboxTools: true } });
    assert.equal(ag.status, 201, ag.text);
    let toolResult = "";
    model.setScript("sbx-model", (i) => {
      if (i.toolResults.length) {
        toolResult = i.toolResults[0].content;
        return { text: "执行服务暂停了，先到这里。" };
      }
      return { calls: [{ id: "b1", name: "bash", args: { command: "echo hi" } }] };
    });
    const s = await app.request("/sessions", "POST", { agentId: ag.body.id });
    const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "跑一下 echo" });
    assert.equal(r.status, 201, r.text);
    const done = await app.waitRun(r.body.runId);
    assert.equal(done.status, "completed", done.error);
    assert.match(toolResult, /本月积分已用完，执行服务暂停/);
    assert.equal((await findRows<any>("usage_events", { workspaceId: app.workspace, kind: "sandbox" })).length, 0);
  } finally {
    sandbox._setSandboxGateForTests(undefined);
  }
});

test("运行里的平台托管沙箱：运行结束关闭时记上，记在会话发起人名下、带运行 id", async () => {
  T = T0 + 900 * MIN;
  const ag = await app.request("/resources", "POST", { kind: "agent", name: "沙箱 2", data: { prompt: "你是助手", providerId, model: "sbx-model-2", toolIds: [], memoryEnabled: false, status: "draft", sandboxTools: true } });
  assert.equal(ag.status, 201, ag.text);
  model.setScript("sbx-model-2", (i) => {
    if (i.toolResults.length) {
      T += 3 * MIN; // 命令跑完后过了 3 分钟才结束运行
      return { text: "好了" };
    }
    return { calls: [{ id: "b2", name: "bash", args: { command: "echo hi" } }] };
  });
  const s = await app.request("/sessions", "POST", { agentId: ag.body.id });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "跑一下" });
  assert.equal(r.status, 201, r.text);
  const done = await app.waitRun(r.body.runId);
  assert.equal(done.status, "completed", done.error);
  await sm.sandboxMeter.idle();
  const rows = await eventsOf(s.body.id, app.workspace);
  assert.equal(rows.reduce((a, x) => a + Number(x.minutes), 0), 3, JSON.stringify(rows));
  const owner = (await app.request("/bootstrap")).body.user.id;
  for (const x of rows) {
    assert.equal(x.userId, owner);
    assert.equal(x.runId, r.body.runId);
  }
});

test("真实余额用完（B10 收尾，不打桩积分检查）：免费版扣到透支用光 → 打开平台托管沙箱被 B3 canStart 拦下，执行类工具拿到「本月积分已用完，执行服务暂停」，运行照常 completed", async () => {
  const C = await import("../server/billing/credits.ts");
  const S = await import("../server/billing/subscriptions.ts");
  const ws = app.workspace;
  const subBefore = (await findRows<any>("billing_subscriptions", { workspaceId: ws }))[0];
  const balBefore = (await findRows<any>("credit_balances", { workspaceId: ws }))[0];
  try {
    // 内部套餐 → 免费版（真实的换套餐积分：本周期按剩余比例给免费版的 500 积分、透支额度 200 积分）
    const at = Date.now();
    await updateRows("billing_subscriptions", { workspaceId: ws }, { plan: "free", interval: "none", periodStart: at, updatedAt: at });
    S.invalidateEntitlements(ws);
    await C.applyPlanChangeCredits(ws, "internal", "free", at);
    const b = (await findRows<any>("credit_balances", { workspaceId: ws }))[0];
    assert.equal(Number(b.overdraftLimit), 200_000);
    // 真实扣减：把剩下的和透支额度都用光
    const r = await C.deduct(ws, Number(b.included) + Number(b.purchased) + Number(b.overdraftLimit), { usageEventId: "ue_sbx_real_zero" });
    assert.equal(r.out, true);
    assert.ok((await C.balanceView(ws)).available <= 0);
    const owner: Context = { workspaceId: ws, userId: (await app.request("/bootstrap")).body.user.id, role: "owner" };
    await assert.rejects(C.canStart(owner, { managed: false, sandbox: true }), (e: any) => e.status === 402 && e.code === "credits_exhausted" && /执行服务暂停/.test(e.message));
    // 预览：真实的 402
    await assert.rejects(sandbox.openPreviewSandbox(owner, "preview/asset_real_zero"), (e: any) => e.status === 402 && e.code === "credits_exhausted");

    // 整条运行（自带 Key 的模型 + 平台托管沙箱）：bash 拿到「执行服务暂停」，模型照常回答，运行 completed，不记沙箱分钟
    const ag = await app.request("/resources", "POST", { kind: "agent", name: "沙箱 余额 0", data: { prompt: "你是助手", providerId, model: "sbx-model-zero", toolIds: [], memoryEnabled: false, status: "draft", sandboxTools: true } });
    assert.equal(ag.status, 201, ag.text);
    let toolResult = "";
    model.setScript("sbx-model-zero", (i) => {
      if (i.toolResults.length) {
        toolResult = i.toolResults[0].content;
        return { text: "执行服务暂停了，先到这里。" };
      }
      return { calls: [{ id: "bz", name: "bash", args: { command: "echo hi" } }] };
    });
    const sandboxRowsBefore = (await findRows<any>("usage_events", { workspaceId: ws, kind: "sandbox" })).length;
    const s = await app.request("/sessions", "POST", { agentId: ag.body.id });
    const run = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "跑一下 echo" });
    assert.equal(run.status, 201, run.text);
    const done = await app.waitRun(run.body.runId);
    assert.equal(done.status, "completed", done.error);
    assert.match(toolResult, /本月积分已用完，执行服务暂停/);
    await sm.sandboxMeter.idle();
    assert.equal((await findRows<any>("usage_events", { workspaceId: ws, kind: "sandbox" })).length, sandboxRowsBefore);
  } finally {
    // 还原：内部套餐与原来的余额
    await updateRows("billing_subscriptions", { workspaceId: ws }, { plan: subBefore.plan, interval: subBefore.interval, periodStart: subBefore.periodStart, updatedAt: Date.now() });
    await updateRows("credit_balances", { workspaceId: ws }, { included: balBefore.included, purchased: balBefore.purchased, monthly: balBefore.monthly, overdraftLimit: balBefore.overdraftLimit, usedThisPeriod: balBefore.usedThisPeriod, notified: balBefore.notified });
    S.invalidateEntitlements(ws);
  }
});
