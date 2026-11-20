/** 登录防护（安全审查 C4 / C8）：负载均衡后面按真实客户端 IP 限流（TRUST_PROXY），按邮箱限制失败次数，账号不存在时也做同样的哈希计算。 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";
import { PERF, median } from "./helpers/load.ts";

await setupTestDb("login-limit");
after(async () => {
  await teardownTestDb();
});
const auth = await import("../server/auth");
const fakeReq = (remote: string, xff?: string) => ({ socket: { remoteAddress: remote }, headers: xff ? { "x-forwarded-for": xff } : {} }) as any;

test("clientIp：默认不信任 X-Forwarded-For；TRUST_PROXY=1 时取负载均衡看到的客户端地址（防伪造：只认最后一跳代理追加的那个）", () => {
  delete process.env.TRUST_PROXY;
  assert.equal(auth.clientIp(fakeReq("10.0.0.1", "1.2.3.4")), "10.0.0.1");
  process.env.TRUST_PROXY = "1";
  assert.equal(auth.clientIp(fakeReq("10.0.0.1", "1.2.3.4")), "1.2.3.4");
  assert.equal(auth.clientIp(fakeReq("10.0.0.1", "6.6.6.6, 1.2.3.4")), "1.2.3.4", "客户端自己塞的 6.6.6.6 不算");
  process.env.TRUST_PROXY = "2";
  assert.equal(auth.clientIp(fakeReq("10.0.0.1", "6.6.6.6, 1.2.3.4")), "6.6.6.6");
  delete process.env.TRUST_PROXY;
});

test("按 IP 限流：同一负载均衡后的不同客户端互不影响", async () => {
  await auth._resetLoginLimitsForTests();
  process.env.TRUST_PROXY = "1";
  for (let i = 0; i < 30; i++) await auth.limitLogin(fakeReq("10.0.0.1", "1.1.1.1"));
  await assert.rejects(auth.limitLogin(fakeReq("10.0.0.1", "1.1.1.1")), (e: any) => e.status === 429);
  await assert.doesNotReject(auth.limitLogin(fakeReq("10.0.0.1", "2.2.2.2")), "另一个客户端不受影响");
  delete process.env.TRUST_PROXY;
});

test("按邮箱限制失败次数：连续 10 次密码错误后，这个邮箱暂时锁定（换 IP 也一样），别的邮箱不受影响", async () => {
  await auth._resetLoginLimitsForTests();
  process.env.ALLOW_SIGNUP = "true";
  await auth.signUp({ email: "victim@example.com", name: "V", password: "correct-password-1" });
  delete process.env.ALLOW_SIGNUP;
  for (let i = 0; i < 10; i++) await assert.rejects(auth.signIn({ email: "victim@example.com", password: "wrong-" + i }), (e: any) => e.status === 401);
  await assert.rejects(auth.signIn({ email: "victim@example.com", password: "correct-password-1" }), (e: any) => e.status === 429);
  await assert.rejects(auth.signIn({ email: "someone@example.com", password: "x" }), (e: any) => e.status === 401);
  await auth._resetLoginLimitsForTests();
  assert.ok(await auth.signIn({ email: "victim@example.com", password: "correct-password-1" }));
});

// 防邮箱枚举：账号不存在时也要做一次同样代价的哈希比对。
// 以前只比一次「不存在」与一次「密码错」的耗时（missing > wrong × 0.4）：负载下单个样本会被调度 / GC 拖慢（实测 25.8ms vs 130.8ms），
// 而产品两条路径的工作量是一样的（多次交替采样中位数相等，fix/run-status-flaky 里量过）。现在分两层守：
// 1. 确定性：两条路径都恰好调一次 scryptSync，参数形状一样（盐长、输出长度、代价参数）——跳过假哈希、或给假哈希用更低的代价都会当场失败；
// 2. 统计：交替顺序成对采样，每对「不存在 / 密码错」紧挨着跑（同一时刻的负载），取每对比值的中位数——
//    比「两组各取中位数再相除」更扛负载漂移：负载在采样中途变了，只影响那几对，不会把一整组拉偏。
//    PERF=1 时要求 0.5–2 倍（原门槛）；平时要求 0.25–4 倍：跳过哈希时比值约 0.05、给假哈希降代价时同样掉到 0.1 量级，宽门槛照样抓得到，
//    而满载下单对样本的抖动不再能把中位数推出门槛。
test("账号不存在时也计算一次同样代价的密码哈希（响应时间不泄露邮箱是否注册）", async () => {
  const crypto = await import("node:crypto");
  const { syncBuiltinESMExports } = await import("node:module");
  const { mock } = await import("node:test");
  const calls: string[] = [];
  const real = crypto.default.scryptSync;
  const spy = mock.method(crypto.default, "scryptSync", (...args: Parameters<typeof real>) => {
    const [, salt, keylen, opts] = args;
    calls.push(JSON.stringify({ salt: String(salt).length, keylen, opts: opts ?? null }));
    return real(...args);
  });
  syncBuiltinESMExports();
  try {
    await auth._resetLoginLimitsForTests();
    await assert.rejects(auth.signIn({ email: "nobody@example.com", password: "whatever-pass" }), (e: any) => e.status === 401);
    const missing = calls.splice(0);
    await assert.rejects(auth.signIn({ email: "victim@example.com", password: "wrong-pass-x" }), (e: any) => e.status === 401);
    const wrong = calls.splice(0);
    assert.equal(missing.length, 1, "账号不存在时也要算一次哈希");
    assert.deepEqual(missing, wrong, "两条路径的哈希参数一样");
  } finally {
    spy.mock.restore();
    syncBuiltinESMExports();
  }

  const time = async (email: string) => {
    await auth._resetLoginLimitsForTests();
    const t = performance.now();
    await assert.rejects(auth.signIn({ email, password: "wrong-pass-x" }), (e: any) => e.status === 401);
    return performance.now() - t;
  };
  const m: number[] = [];
  const w: number[] = [];
  for (let i = 0; i < 15; i++) {
    // 交替先后，免得一种总在前面（缓存、调度）
    if (i % 2) {
      m.push(await time("nobody@example.com"));
      w.push(await time("victim@example.com"));
    } else {
      w.push(await time("victim@example.com"));
      m.push(await time("nobody@example.com"));
    }
  }
  const ratio = median(m.map((x, i) => x / w[i]));
  const [lo, hi] = PERF ? [0.5, 2] : [0.25, 4];
  assert.ok(ratio > lo && ratio < hi, `每对比值的中位数 ${ratio.toFixed(2)}，应在 ${lo}–${hi} 之间（不存在 / 密码错，各 15 次：${m.map((x) => x.toFixed(0))} / ${w.map((x) => x.toFixed(0))}）`);
});
