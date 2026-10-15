/**
 * 稳定性审查 M25：进程内的限流 / 失败计数表不能只增不删——过期项定期清掉，条数有上限。
 */
import test, { after, mock } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";

await setupTestDb("rate-window");
after(async () => {
  await teardownTestDb();
});
const { ExpiringMap, sweepRateTables } = await import("../server/rate-window.ts");
const auth = await import("../server/auth.ts");
const draft = await import("../server/engine/agent-draft.ts");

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

test("auth / 起草的限流表：时间过去后清扫一遍就清空，不随来访的 IP / 邮箱 / Key 无限增长", async () => {
  auth._resetLoginLimitsForTests();
  auth.resetRateLimits();
  draft.resetDraftLimits();
  mock.timers.enable({ apis: ["Date"], now: Date.now() });
  try {
    for (let i = 0; i < 500; i++) {
      auth.checkRateLimit("key_" + i);
      auth.limitLogin({ socket: { remoteAddress: "10.1." + Math.floor(i / 250) + "." + (i % 250) }, headers: {} } as any);
    }
    const before = auth._rateLimitTableSizesForTests();
    assert.ok(before.apiKeys >= 500 && before.loginIps >= 500, JSON.stringify(before));
    // 一天后（起草的每日窗口也过期了）
    mock.timers.tick(25 * 3600_000);
    sweepRateTables();
    const later = auth._rateLimitTableSizesForTests();
    assert.deepEqual(later, { apiKeys: 0, loginIps: 0, emails: 0, passwords: 0 });
  } finally {
    mock.timers.reset();
  }
});
