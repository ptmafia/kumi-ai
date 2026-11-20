/**
 * 稳定性审查 M25：进程内的限流 / 失败计数表不能只增不删——过期项定期清掉，条数有上限；auth 的计数在数据库里（server/cluster/ratelimit.ts），过期行顺手删。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";

await setupTestDb("rate-window");
after(async () => {
  await teardownTestDb();
});
const { ExpiringMap } = await import("../server/rate-window.ts");
const auth = await import("../server/auth.ts");

test("ExpiringMap：过期的取不到并被删；清扫删掉全部过期项；超过上限丢最老的", () => {
  let t = 1000;
  const m = new ExpiringMap<{ resetAt: number }>((v) => v.resetAt, { max: 3, clock: () => t });
  m.set("a", { resetAt: 2000 });
  m.set("b", { resetAt: 5000 });
  assert.equal(m.get("a")?.resetAt, 2000);
  t = 2000;
  assert.equal(m.get("a"), undefined, "到期就当不存在");
  assert.equal(m.size, 1, "取的时候顺手删掉");
  m.set("c", { resetAt: 2500 });
  t = 3000;
  assert.equal(m.sweep(), 1);
  assert.equal(m.size, 1);
  for (const k of ["d", "e", "f", "g"]) m.set(k, { resetAt: 9000 });
  assert.equal(m.size, 3, "不超过上限");
  assert.equal(m.get("b"), undefined, "最老的被丢掉");
  assert.ok(m.get("g"));
});

test("auth 的限流计数在数据库里（跨节点共享）：窗口过期后顺手清掉，不随来访的 IP / Key 无限增长", async () => {
  const { _setRateClockForTests } = await import("../server/cluster/ratelimit.ts");
  const { repo } = await import("../server/db/data-source.ts");
  const { RateWindows } = await import("../server/db/entities.ts");
  const countRows = () => repo(RateWindows).count();
  await auth._resetLoginLimitsForTests();
  await auth.resetRateLimits();
  let t = Date.now();
  _setRateClockForTests(() => t);
  try {
    for (let i = 0; i < 200; i++) {
      await auth.checkRateLimit("key_" + i);
      await auth.limitLogin({ socket: { remoteAddress: "10.1." + Math.floor(i / 250) + "." + (i % 250) }, headers: {} } as any);
    }
    assert.ok((await countRows()) >= 400);
    // 一天后：下一次计数顺手删掉所有过期的
    t += 25 * 3600_000;
    await auth.checkRateLimit("key_new");
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(await countRows(), 1);
  } finally {
    _setRateClockForTests(undefined);
  }
});
