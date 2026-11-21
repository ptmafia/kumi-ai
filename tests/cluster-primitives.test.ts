/**
 * 多节点就绪的基础件（设计 §13，Task 3C；进程内，sqlite 与 pg 都跑）：
 * - 共享限流（server/cluster/ratelimit.ts）：窗口内计数、超限给 retryAfter、窗口过期重开、退回一次、按前缀清；
 * - 失效通道（server/cluster/invalidate.ts）：本进程同步清；别的节点的通知按通道分发、自己的不重复处理；断线重连后整个通道清；
 *   pg 上真走一次 LISTEN / NOTIFY；
 * - 角色解析与多节点启动校验（server/cluster/roles.ts、server/config.ts）；
 * - 重计算任务（server/cluster/heavy.ts）：worker 节点就地算；没有 worker 角色时排任务，由（同进程模拟的）worker 认领后结果回到调用方；
 * - 落地页每日数据写本体改成可恢复的定时任务：信标排一条 lp_daily，进程内状态丢了照样由认领执行；
 * - 表单补写进度记在库里（forms.ontoSweep）。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, testDialect, findRow } from "./helpers/db.ts";

await setupTestDb("cluster-primitives");
after(async () => {
  const { stopInvalidationListener } = await import("../server/cluster/invalidate.ts");
  await stopInvalidationListener();
  await teardownTestDb();
});

const { rateLimit, giveBack, _resetRateLimitsForTests, _setRateClockForTests } = await import("../server/cluster/ratelimit.ts");
const inv = await import("../server/cluster/invalidate.ts");
const { parseRoles, isMultiNode, _setRolesForTests } = await import("../server/cluster/roles.ts");
const { validateConfig } = await import("../server/config.ts");
const { ctx, workspaceId: ws } = await seedWorkspace({ workspaceId: "ws_cluster", userId: "u_cluster" });

test("shared rate limit: window, retryAfter, reset, giveBack", async () => {
  let t = 1_000_000;
  _setRateClockForTests(() => t);
  try {
    for (let i = 0; i < 3; i++) assert.equal((await rateLimit("t:a", 3, 60_000)).ok, true);
    const over = await rateLimit("t:a", 3, 60_000);
    assert.equal(over.ok, false);
    assert.equal(over.retryAfter, 60);
    // 别的键不受影响
    assert.equal((await rateLimit("t:b", 3, 60_000)).ok, true);
    // 退回一次：再计一次仍然超限（被拒绝的那次也计入），退回到上限以内才放行
    await giveBack("t:a");
    assert.equal((await rateLimit("t:a", 3, 60_000)).ok, false);
    t += 30_000;
    assert.equal((await rateLimit("t:a", 3, 60_000)).retryAfter, 30);
    // 窗口过期：重新开窗
    t += 30_001;
    assert.equal((await rateLimit("t:a", 3, 60_000)).ok, true);
    await _resetRateLimitsForTests("t:");
    for (let i = 0; i < 3; i++) assert.equal((await rateLimit("t:a", 3, 60_000)).ok, true);
    // 退回让下一次放行
    await giveBack("t:a");
    assert.equal((await rateLimit("t:a", 3, 60_000)).ok, true);
  } finally {
    _setRateClockForTests(undefined);
    await _resetRateLimitsForTests("t:");
  }
});

test("shared rate limit: blocked key skips the database; peek / clear for failure lockouts", async () => {
  const { peekRate, clearRate } = await import("../server/cluster/ratelimit.ts");
  const { repo } = await import("../server/db/data-source.ts");
  const { RateWindows } = await import("../server/db/entities.ts");
  for (let i = 0; i < 2; i++) assert.equal((await rateLimit("t:blk", 2, 60_000)).ok, true);
  assert.equal((await rateLimit("t:blk", 2, 60_000)).ok, false);
  const n = (await repo(RateWindows).findOneBy({ id: "t:blk" }))!.n;
  // 被拒过一次之后再来：直接拒，不再写库
  for (let i = 0; i < 5; i++) assert.equal((await rateLimit("t:blk", 2, 60_000)).ok, false);
  assert.equal((await repo(RateWindows).findOneBy({ id: "t:blk" }))!.n, n);
  // 失败锁定：peek 不计数，clear 后清零
  assert.equal((await peekRate("t:fail")).n, 0);
  await rateLimit("t:fail", 3, 60_000);
  await rateLimit("t:fail", 3, 60_000);
  assert.equal((await peekRate("t:fail")).n, 2);
  assert.equal((await peekRate("t:fail")).n, 2, "peek 不计数");
  await clearRate("t:fail");
  assert.equal((await peekRate("t:fail")).n, 0);
  await _resetRateLimitsForTests("t:");
});

test("scheduler: a one-shot job asked again while running is not deleted (reruns later)", async () => {
  const { registerJobKind, ensureJob, getJob, _tickSchedulerOnce } = await import("../server/engine/scheduler.ts");
  let runs = 0;
  registerJobKind("t_rerun", {
    timeoutMs: 10_000,
    rerunDelayMs: 5_000,
    async handler(c, job) {
      runs++;
      // 跑的过程中又有人要求做一次（例如新的信标）：payload 换了
      if (runs === 1) await ensureJob(c.workspaceId, "t_rerun", job.key, Date.now(), { seq: "second" });
      return { nextRunAt: null };
    },
  });
  const t0 = Date.now();
  await ensureJob(ws, "t_rerun", "k", t0, { seq: "first" });
  assert.equal(await _tickSchedulerOnce(t0 + 1), 1);
  const after1 = await getJob(ws, "t_rerun", "k");
  assert.ok(after1, "跑的过程中被要求再做一次：不删");
  assert.equal(after1!.status, "idle");
  assert.ok(after1!.nextRunAt >= t0 + 5_000);
  assert.equal(await _tickSchedulerOnce(after1!.nextRunAt + 1), 1);
  assert.equal(runs, 2);
  assert.equal(await getJob(ws, "t_rerun", "k"), null, "第二次跑的过程中没人再要求：删掉");
});

test("shared rate limit: concurrent takes never exceed the limit", async () => {
  const results = await Promise.all(Array.from({ length: 20 }, () => rateLimit("t:c", 7, 60_000)));
  assert.equal(results.filter((r) => r.ok).length, 7);
  await _resetRateLimitsForTests("t:");
});

test("invalidation: local is synchronous, remote dispatches by channel, own echo ignored, reconnect clears all", async () => {
  const seen: (string | null)[] = [];
  const off = inv.onInvalidate("t-chan", (k) => seen.push(k));
  try {
    const p = inv.invalidate("t-chan", "k1");
    assert.deepEqual(seen, ["k1"], "本进程同步清（与原来只清本机时序一样）");
    await p;
    inv._receiveForTests(JSON.stringify({ n: "another-node", c: "t-chan", k: "k2" }));
    inv._receiveForTests(JSON.stringify({ n: "another-node", c: "other-chan", k: "x" }));
    inv._receiveForTests(JSON.stringify({ n: inv._nodeTokenForTests(), c: "t-chan", k: "mine" }));
    inv._receiveForTests("not json");
    assert.deepEqual(seen, ["k1", "k2"]);
    inv._reconnectedForTests();
    assert.deepEqual(seen, ["k1", "k2", null], "重连后整个通道清一遍");
  } finally {
    off();
  }
});

test("invalidation over pg LISTEN/NOTIFY", { skip: testDialect() !== "pg" ? "需要 TEST_DB=pg" : false }, async () => {
  await inv.startInvalidationListener();
  const got: (string | null)[] = [];
  const off = inv.onInvalidate("t-pg", (k) => got.push(k));
  try {
    const { getDataSource } = await import("../server/db/data-source.ts");
    // 模拟别的节点发的通知
    await getDataSource().query("SELECT pg_notify($1, $2)", ["kumi_invalidate", JSON.stringify({ n: "node-b", c: "t-pg", k: "page_1" })]);
    for (let i = 0; i < 50 && !got.length; i++) await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(got, ["page_1"]);
    // 本进程发的：本地同步处理一次，回声不再处理
    await inv.invalidate("t-pg", "page_2");
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual(got, ["page_1", "page_2"]);
    // 事务里调用：本地立即清，不等广播（广播排在提交之后），不会卡住事务；提交后本地再清一次
    const { tx } = await import("../server/db/data-source.ts");
    await tx(async () => {
      await inv.invalidate("t-pg", "in_tx");
      assert.deepEqual(got, ["page_1", "page_2", "in_tx"]);
    });
    assert.deepEqual(got, ["page_1", "page_2", "in_tx", "in_tx"]);
    // 回滚：本地清过一次，提交后的那次与广播都没有
    await assert.rejects(
      tx(async () => {
        await inv.invalidate("t-pg", "rolled_back");
        throw new Error("回滚");
      }),
    );
    await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(got.filter((k) => k === "rolled_back"), ["rolled_back"]);
  } finally {
    off();
  }
});

test("roles parse and multi-node startup requires env key and blob store", () => {
  assert.equal(parseRoles(undefined).all, true);
  assert.equal(parseRoles("all").all, true);
  assert.deepEqual([...parseRoles("web, worker").roles].sort(), ["web", "worker"]);
  assert.equal(parseRoles("web,worker,public").all, true);
  assert.deepEqual(parseRoles("web,cron").unknown, ["cron"]);
  assert.equal(isMultiNode({}), false);
  assert.equal(isMultiNode({ KUMI_ROLES: "all" }), false);
  assert.equal(isMultiNode({ KUMI_ROLES: "web" }), true);
  assert.equal(isMultiNode({ KUMI_MULTI_NODE: "1" }), true);
  // 单节点（缺省）：不要求这些
  const single = validateConfig({});
  assert.ok(!single.errors.some((e) => /多节点/.test(e)), single.errors.join("\n"));
  // 多节点：缺什么报什么
  const bad = validateConfig({ KUMI_ROLES: "web" });
  for (const re of [/PostgreSQL/, /BLOB_STORE=s3/, /KUMI_ENCRYPTION_KEY/, /INSTANCE_ID/]) assert.ok(bad.errors.some((e) => re.test(e)), `${re} 应该报错：\n${bad.errors.join("\n")}`);
  assert.ok(validateConfig({ KUMI_ROLES: "web,cron" }).errors.some((e) => /认不出：cron/.test(e)));
  const ok = validateConfig({
    KUMI_MULTI_NODE: "1",
    DATABASE_URL: "postgres://u:p@db:5432/kumi",
    INSTANCE_ID: "node-1",
    KUMI_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64"),
    BLOB_STORE: "s3",
    BLOB_S3_ENDPOINT: "https://s3.example.com",
    BLOB_S3_BUCKET: "kumi",
    BLOB_S3_REGION: "auto",
    BLOB_S3_ACCESS_KEY_ID: "id",
    BLOB_S3_SECRET_ACCESS_KEY: "test-only",
  });
  assert.deepEqual(ok.errors, []);
});

test("heavy job: worker runs inline; web-only node queues and gets the worker's result", async () => {
  const { runHeavy, registerHeavyJob, heavyHere } = await import("../server/cluster/heavy.ts");
  const { _tickSchedulerOnce } = await import("../server/engine/scheduler.ts");
  const { compileFor } = await import("../server/landing-pages/compile.ts");
  const { blankV4Html } = await import("../shared/landing-pages/source.ts");
  await registerHeavyJob();
  const source = blankV4Html("测试");
  _setRolesForTests(null);
  assert.equal(heavyHere(), true, "缺省 all：就地算");
  const inline = await compileFor(ctx, source);
  _setRolesForTests(["web", "public"]);
  try {
    assert.equal(heavyHere(), false);
    // 同进程模拟 worker：一直跑定时任务的认领，直到调用方拿到结果
    let stop = false;
    const worker = (async () => {
      while (!stop) {
        await _tickSchedulerOnce();
        await new Promise((r) => setTimeout(r, 30));
      }
    })();
    const remote = await compileFor(ctx, source);
    stop = true;
    await worker;
    assert.deepEqual(remote, inline, "交给 worker 编译的结果与就地编译相同");
    assert.equal(await findRow("scheduled_jobs", { kind: "heavy" }), null, "取到结果后任务行删掉");
    // 不认识的种类 / 出错：错误交回调用方
    await assert.rejects(
      (async () => {
        let stop2 = false;
        const w = (async () => {
          while (!stop2) {
            await _tickSchedulerOnce();
            await new Promise((r) => setTimeout(r, 30));
          }
        })();
        try {
          await runHeavy("image_webp", ws, { sha: "0".repeat(64), mime: "image/png" });
        } finally {
          stop2 = true;
          await w;
        }
      })(),
      /对象存储里没有这份内容/,
    );
  } finally {
    _setRolesForTests(null);
  }
});

test("landing page daily sync is a recoverable job (process state lost, job still runs)", async () => {
  const { scheduleDailySync, registerDailySyncJob, flushDailySyncs } = await import("../server/landing-pages/ontology.ts");
  const { getJob, _tickSchedulerOnce } = await import("../server/engine/scheduler.ts");
  await registerDailySyncJob();
  await scheduleDailySync(ws, "lp_missing_page", "2026-11-20");
  const job = await getJob(ws, "lp_daily", "lp_missing_page:2026-11-20");
  assert.ok(job, "排了一条可恢复的任务（节点重启不丢）");
  assert.ok(job!.nextRunAt > Date.now() + 20_000, "第一次信标排在 30 秒后");
  // 第二次信标不推后
  await scheduleDailySync(ws, "lp_missing_page", "2026-11-20");
  assert.equal((await getJob(ws, "lp_daily", "lp_missing_page:2026-11-20"))!.nextRunAt, job!.nextRunAt);
  // 到点由任意节点认领执行（页面不在：什么都不写，任务删掉）
  assert.equal(await _tickSchedulerOnce(job!.nextRunAt + 1), 1);
  assert.equal(await getJob(ws, "lp_daily", "lp_missing_page:2026-11-20"), null);
  await flushDailySyncs();
});
