// Task 10：全局并发上限（MAX_CONCURRENT_RUNS）的槽位预留。
//
// 上限是纯内存聚合判断（harnessRuns.size），数据库约束表达不了；它原本安全靠的是
// 检查到登记之间没有 await。store/transaction 异步化后，runWithHarness 的检查与
// harnessRuns.set 之间隔着 await transaction(...)，并发请求会同时通过检查、静默
// 超限。这里验证：检查通过后同一 tick 内写入 deferred Promise 占位，失败路径释放。
// call_agent 子运行一侧的同类用例在 tests/studio-tools.test.ts（依赖那里的
// fixture 模型服务器）。
import test, { after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, testDialect } from "./helpers/db.ts";

// 这个文件验证的是实例总上限（全部在一个工作空间里打满）：按工作空间的上限放大，另见 workspace-concurrency.test.ts
process.env.MAX_RUNS_PER_WORKSPACE = "1000";

await setupTestDb("concurrency");
const { harnessRuns, totalRunCount, MAX_CONCURRENT_RUNS, drainHarnessRuns } =
  await import("../server/studio/concurrency.ts");
const { runWithHarness, whenRunSettles } = await import("../server/studio/wiring.ts");
const { addResource, id, now } = await import("../server/store.ts");
const { repo } = await import("../server/db/data-source.ts");
const { Sessions, Runs } = await import("../server/db/entities.ts");
const { defaultAgent } = await import("../shared/types.ts");

const { ctx } = await seedWorkspace({ workspaceId: "ws_concurrency" });
// demo provider：不需要 API Key，runWithHarness 会一路走到并发检查
const agentId = (await addResource(ctx, "agent", "A", { ...defaultAgent, providerId: "demo" })).id;

async function seedSession(): Promise<string> {
  const sid = id("session");
  const { insertRow } = await import("./helpers/db.ts");
  await insertRow("sessions", {
    id: sid, workspaceId: ctx.workspaceId, agentId, name: sid, archived: false,
    activeRun: null, createdAt: now(), updatedAt: now(), storagePath: null,
    activeBranch: null, lastPreview: null, needsResume: false,
  });
  return sid;
}

const fillers: string[] = [];
function fillTo(n: number) {
  for (let i = totalRunCount(); i < n; i++) {
    const f = `filler_${i}_${id("run")}`;
    fillers.push(f);
    harnessRuns.set(f, new Promise<void>(() => {}));
  }
}
const realRuns = () => [...harnessRuns.keys()].filter((k) => !k.startsWith("filler_"));
/**
 * 等所有真实运行落定，但有上限：泄漏的占位（永不 resolve 的 deferred）若让这里
 * 无限等下去，回归会表现为整个测试文件挂死，而不是一条看得懂的失败。超时就带上
 * 仍未落定的 runId 直接失败。
 */
async function settleAll(timeoutMs = 10_000) {
  const pending = realRuns();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((r) => { timer = setTimeout(() => r("timeout"), timeoutMs); });
  try {
    const outcome = await Promise.race([
      Promise.all(pending.map((rid) => whenRunSettles(rid))).then(() => "settled" as const),
      timeout,
    ]);
    if (outcome === "timeout")
      assert.fail(`${timeoutMs}ms 内仍有运行未落定（疑似占位泄漏）：${realRuns().join(",")}`);
  } finally {
    clearTimeout(timer);
  }
}

/** 在 harnessRuns.set 上挂一个同步观察点，返回还原函数。 */
function onSet(cb: (key: string, value: Promise<void>) => void): () => void {
  const orig = harnessRuns.set;
  harnessRuns.set = function (k: string, v: Promise<void>) {
    cb(k, v);
    return orig.call(this, k, v);
  };
  return () => { harnessRuns.set = orig; };
}

afterEach(async () => {
  for (const f of fillers.splice(0)) harnessRuns.delete(f);
  await settleAll();
  assert.equal(totalRunCount(), 0, "每条用例结束时不应遗留占用的槽位");
});
after(async () => {
  await drainHarnessRuns(2000);
  harnessRuns.clear();
  await teardownTestDb();
});

const is429 = (r: PromiseSettledResult<unknown>) =>
  r.status === "rejected" &&
  (r.reason as any)?.status === 429 &&
  (r.reason as any)?.message === "当前运行数量已达上限，请稍后重试";

test("20 个会话同时发起：恰好 MAX_CONCURRENT_RUNS 个成功，其余 429（原中文文案）", async () => {
  const sids: string[] = [];
  for (let i = 0; i < 20; i++) sids.push(await seedSession());
  const results = await Promise.allSettled(sids.map((s) => runWithHarness(ctx, agentId, s, "hi")));
  const ok = results.filter((r) => r.status === "fulfilled");
  assert.equal(ok.length, MAX_CONCURRENT_RUNS,
    `成功 ${ok.length} 个，harnessRuns.size=${harnessRuns.size}，上限 ${MAX_CONCURRENT_RUNS}`);
  assert.equal(results.filter(is429).length, 20 - MAX_CONCURRENT_RUNS,
    JSON.stringify(results.filter((r) => r.status === "rejected").map((r: any) => String(r.reason))));
  assert.ok(totalRunCount() <= MAX_CONCURRENT_RUNS);
});

test("两个请求同时抢最后一个槽位：恰好一成一败，失败的一方是 429", async () => {
  fillTo(MAX_CONCURRENT_RUNS - 1);
  const [a, b] = [await seedSession(), await seedSession()];
  const results = await Promise.allSettled([
    runWithHarness(ctx, agentId, a, "hi"),
    runWithHarness(ctx, agentId, b, "hi"),
  ]);
  const ok = results.filter((r) => r.status === "fulfilled");
  assert.equal(ok.length, 1,
    JSON.stringify(results.map((r) => (r.status === "rejected" ? String(r.reason) : "ok"))));
  assert.equal(results.filter(is429).length, 1, "失败的一方必须是 429");
  assert.ok(totalRunCount() <= MAX_CONCURRENT_RUNS,
    `并发上限被突破：totalRunCount()=${totalRunCount()} > ${MAX_CONCURRENT_RUNS}`);
});

test("占位在建 run 行之前登记，且是可等待的 Promise：whenRunSettles / drainHarnessRuns 不会提前返回", async () => {
  const sid = await seedSession();
  let first: { key: string; value: Promise<void> } | undefined;
  let rowAtReserve: Promise<unknown> | undefined;
  let drained: Promise<{ total: number; settled: boolean }> | undefined;
  const restore = onSet((key, value) => {
    if (first || key.startsWith("filler_")) return;
    first = { key, value };
    // sqlite 下所有数据库访问按进程锁 FIFO 排队：这条查询在此刻同步排进队列，
    // 先于 runWithHarness 随后发起的建行事务执行——读到的就是"占位那一刻"的库状态。
    if (testDialect() === "sqlite")
      rowAtReserve = repo(Runs).findOneBy({ id: key });
    // 回调跑在 set 真正写入之前，推迟一个微任务再 drain：此时占位已在表里，
    // 建行事务还排在锁队列里没执行——正是"占位期间"。
    queueMicrotask(() => {
      assert.equal(harnessRuns.get(key), value, "drain 开始时表里应当正是占位");
      drained = drainHarnessRuns(10_000);
    });
  });
  let runId: string;
  try {
    ({ runId } = await runWithHarness(ctx, agentId, sid, "hi"));
  } finally {
    restore();
  }
  assert.ok(first, "应已在 harnessRuns 里登记占位");
  assert.equal(first!.key, runId);
  assert.ok(first!.value instanceof Promise, "占位必须是 Promise，不能是其它值");
  if (testDialect() === "sqlite")
    assert.equal(await rowAtReserve, null, "占位必须在建 run 行的事务之前登记（检查与预留之间不得有 await）");

  const d = await drained!;
  assert.equal(d.settled, true);
  // drain 在占位期间就开始等了：它返回时运行必须已真正收尾，而不是看到占位就当已落定
  assert.equal(harnessRuns.has(runId), false, "drainHarnessRuns 返回时运行应已落定");
  const row = await repo(Runs).findOneBy({ id: runId });
  assert.notEqual(row?.status, "running", "drainHarnessRuns 返回时 runs 行应已是终态");
  await first!.value; // 占位随运行落定一起 resolve
});

test("会话互斥失败（409）时释放预留的槽位，且不留 whenRunSettles 等待点", async () => {
  const sid = await seedSession();
  await repo(Sessions).update({ id: sid }, { activeRun: "run_someone_else" });
  let reserved: string | undefined;
  const restore = onSet((k) => { if (!k.startsWith("filler_")) reserved ??= k; });
  const before = totalRunCount();
  try {
    await assert.rejects(runWithHarness(ctx, agentId, sid, "hi"), (e: any) => e.status === 409);
  } finally {
    restore();
  }
  assert.equal(totalRunCount(), before, "失败路径必须释放预留，否则槽位泄漏");
  if (reserved) assert.equal(whenRunSettles(reserved), undefined);
});

test("反复在 409 上失败不会逐步耗尽槽位：之后仍能跑满 MAX_CONCURRENT_RUNS 个", async () => {
  const busy = await seedSession();
  await repo(Sessions).update({ id: busy }, { activeRun: "run_someone_else" });
  for (let i = 0; i < MAX_CONCURRENT_RUNS + 3; i++)
    await assert.rejects(runWithHarness(ctx, agentId, busy, "hi"), (e: any) => e.status === 409);
  assert.equal(totalRunCount(), 0);
  const sids: string[] = [];
  for (let i = 0; i < MAX_CONCURRENT_RUNS; i++) sids.push(await seedSession());
  const results = await Promise.allSettled(sids.map((s) => runWithHarness(ctx, agentId, s, "hi")));
  assert.equal(results.filter((r) => r.status === "fulfilled").length, MAX_CONCURRENT_RUNS);
});
