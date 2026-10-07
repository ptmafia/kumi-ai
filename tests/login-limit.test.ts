/** 登录防护（安全审查 C4 / C8）：负载均衡后面按真实客户端 IP 限流（TRUST_PROXY），按邮箱限制失败次数，账号不存在时也做同样的哈希计算。 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";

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

test("按 IP 限流：同一负载均衡后的不同客户端互不影响", () => {
  auth._resetLoginLimitsForTests();
  process.env.TRUST_PROXY = "1";
  for (let i = 0; i < 30; i++) auth.limitLogin(fakeReq("10.0.0.1", "1.1.1.1"));
  assert.throws(() => auth.limitLogin(fakeReq("10.0.0.1", "1.1.1.1")), (e: any) => e.status === 429);
  assert.doesNotThrow(() => auth.limitLogin(fakeReq("10.0.0.1", "2.2.2.2")), "另一个客户端不受影响");
  delete process.env.TRUST_PROXY;
});

test("按邮箱限制失败次数：连续 10 次密码错误后，这个邮箱暂时锁定（换 IP 也一样），别的邮箱不受影响", async () => {
  auth._resetLoginLimitsForTests();
  process.env.ALLOW_SIGNUP = "true";
  await auth.signUp({ email: "victim@example.com", name: "V", password: "correct-password-1" });
  delete process.env.ALLOW_SIGNUP;
  for (let i = 0; i < 10; i++) await assert.rejects(auth.signIn({ email: "victim@example.com", password: "wrong-" + i }), (e: any) => e.status === 401);
  await assert.rejects(auth.signIn({ email: "victim@example.com", password: "correct-password-1" }), (e: any) => e.status === 429);
  await assert.rejects(auth.signIn({ email: "someone@example.com", password: "x" }), (e: any) => e.status === 401);
  auth._resetLoginLimitsForTests();
  assert.ok(await auth.signIn({ email: "victim@example.com", password: "correct-password-1" }));
});

test("账号不存在时也计算一次密码哈希（响应时间不泄露邮箱是否注册）", async () => {
  auth._resetLoginLimitsForTests();
  const t0 = performance.now();
  await assert.rejects(auth.signIn({ email: "nobody@example.com", password: "whatever-pass" }));
  const missing = performance.now() - t0;
  const t1 = performance.now();
  await assert.rejects(auth.signIn({ email: "victim@example.com", password: "wrong-pass-x" }));
  const wrong = performance.now() - t1;
  assert.ok(missing > wrong * 0.4, `不存在 ${missing.toFixed(1)}ms vs 密码错 ${wrong.toFixed(1)}ms`);
});
