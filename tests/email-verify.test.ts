/**
 * 邮箱验证（server/email-verify.ts）：注册后发验证邮件（没配发信时链接写进服务端日志），链接带一次性令牌（24 小时、只存哈希、常量时间比对），
 * 点开后标记已验证；改邮箱后变回未验证并重新发；账号设置里「重新发送」限频；PLATFORM_ADMIN_EMAILS 的人验证后立即成为平台管理员；
 * 第三方身份提供方明确说已验证的邮箱直接视为已验证。三方言（TEST_DB=sqlite|pg）。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";

await setupTestDb("email-verify");
const { handleApi } = await import("../server/api.ts");
const { _resetLoginLimitsForTests } = await import("../server/auth.ts");
const { repo } = await import("../server/db/data-source.ts");
const { Users, EmailVerifications, Audit, Memberships } = await import("../server/db/entities.ts");
const { log } = await import("../server/log.ts");
const mail = await import("../server/mail.ts");
const ev = await import("../server/email-verify.ts");
const { isPlatformAdmin } = await import("../server/platform-admin.ts");
const app: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (app.address() as any).port;
after(async () => {
  mail._setMailSenderForTests(undefined);
  app.closeAllConnections();
  app.close();
  await teardownTestDb();
});

// 日志模式：截下 log.info 的内容（链接写在 fields.url 里）
const logged: { msg: string; fields: Record<string, unknown> }[] = [];
const origInfo = log.info;
log.info = (m: string, f?: Record<string, unknown>) => {
  logged.push({ msg: m, fields: f ?? {} });
};
after(() => {
  log.info = origInfo;
});

const call = async (cookie: string | null, path: string, method = "GET", body?: unknown, headers: Record<string, string> = {}) => {
  const h: Record<string, string> = { "content-type": "application/json", origin: base, ...headers };
  if (cookie) h.cookie = cookie;
  const r = await fetch(base + "/api" + path, { method, headers: h, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: r.status, body: json, text, headers: r.headers };
};
const cookieOf = (h: Headers) => /^([^;]+)/.exec(h.get("set-cookie") ?? "")?.[1] ?? "";
const signup = async (email: string, lang = "zh") => {
  process.env.ALLOW_SIGNUP = "true";
  await _resetLoginLimitsForTests();
  const r = await call(null, "/auth/signup", "POST", { email, name: "测试", password: "first-password-1" }, { "accept-language": lang });
  delete process.env.ALLOW_SIGNUP;
  assert.equal(r.status, 200, r.text);
  return { userId: r.body.user.id as string, cookie: cookieOf(r.headers) };
};
const linkFor = (email: string): string => {
  const hit = [...logged].reverse().find((l) => l.fields.to === email && typeof l.fields.url === "string");
  assert.ok(hit, `日志里没有 ${email} 的验证链接`);
  return String(hit!.fields.url);
};
const tokenOf = (url: string) => decodeURIComponent(url.split("#/verify-email/")[1] ?? "");
const verified = async (userId: string) => (await repo(Users).findOneByOrFail({ id: userId })).emailVerifiedAt ?? null;

test("注册后发验证邮件：没配发信时链接写进服务端日志；只存令牌的哈希；没验证照常使用", async () => {
  const { userId, cookie } = await signup("Alice@Example.com");
  assert.equal(await verified(userId), null);
  const url = linkFor("alice@example.com");
  assert.ok(url.startsWith(base + "/#/verify-email/"), url);
  const token = tokenOf(url);
  const rows = await repo(EmailVerifications).find({ where: { userId } });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].email, "alice@example.com");
  assert.ok(rows[0].expiresAt - rows[0].createdAt === 24 * 3600_000, "24 小时有效");
  assert.ok(!rows[0].tokenHash.includes(token.split(".")[1]!) && rows[0].tokenHash.length === 64, "只存哈希");
  // 未验证不阻止使用；bootstrap / 登录状态带上 emailVerified=false
  const boot = await call(cookie, "/bootstrap");
  assert.equal(boot.status, 200);
  assert.equal(boot.body.user.emailVerified, false);
  assert.equal((await call(cookie, "/auth/status")).body.user.emailVerified, false);
});

test("配了发信：按用户语言发验证邮件，链接不写日志", async () => {
  const got: any[] = [];
  mail._setMailSenderForTests({ name: "fake", sendInvite: async () => ({ sent: false }), sendNotice: async (m) => (got.push(m), { sent: true }) });
  try {
    const before = logged.length;
    await signup("yamada@example.com", "ja");
    assert.equal(got.length, 1);
    assert.equal(got[0].to, "yamada@example.com");
    assert.equal(got[0].locale, "ja");
    assert.match(got[0].subject, /メールアドレス/);
    assert.match(got[0].text, /#\/verify-email\//);
    assert.ok(!logged.slice(before).some((l) => typeof l.fields.url === "string"), "发出去了就不在日志里写链接");
  } finally {
    mail._setMailSenderForTests(undefined);
  }
});

test("点链接验证成功（不需要登录）；同一令牌再用、篡改、过期都失败；审计记一条 user.email.verified", async () => {
  const { userId, cookie } = await signup("bob@example.com");
  const token = tokenOf(linkFor("bob@example.com"));
  const ok = await call(null, "/auth/verify-email", "POST", { token });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.body.email, "bob@example.com");
  assert.ok((await verified(userId))! > 0);
  assert.equal((await call(cookie, "/bootstrap")).body.user.emailVerified, true);
  const ws = (await repo(Memberships).findOneByOrFail({ userId })).workspaceId;
  const audits = await repo(Audit).find({ where: { workspaceId: ws, action: "user.email.verified" } });
  assert.equal(audits.length, 1);
  assert.equal(audits[0].target, userId);

  const again = await call(null, "/auth/verify-email", "POST", { token }, { "accept-language": "en" });
  assert.equal(again.status, 410, "一次性");
  assert.match(again.body.error, /already been used/);
  const [idPart, secret] = token.split(".");
  const tampered = await call(null, "/auth/verify-email", "POST", { token: `${idPart}.${secret!.slice(0, -2)}xx` });
  assert.equal(tampered.status, 404);
  assert.equal((await call(null, "/auth/verify-email", "POST", { token: "garbage" })).status, 404);

  // 过期
  const c = await signup("carol@example.com");
  const t2 = tokenOf(linkFor("carol@example.com"));
  await repo(EmailVerifications).update({ id: t2.split(".")[0] }, { expiresAt: Date.now() - 1 });
  const expired = await call(null, "/auth/verify-email", "POST", { token: t2 });
  assert.equal(expired.status, 410);
  assert.equal(await verified(c.userId), null);
});

test("改邮箱：要当前密码；改后变回未验证并给新邮箱发验证；旧链接作废；已被占用的邮箱（含已验证的）不能用", async () => {
  const { userId, cookie } = await signup("dave@example.com");
  const oldToken = tokenOf(linkFor("dave@example.com"));
  assert.equal((await call(null, "/auth/verify-email", "POST", { token: oldToken })).status, 200);
  assert.ok(await verified(userId));
  const resendOld = await signup("erin@example.com");
  const staleToken = tokenOf(linkFor("erin@example.com"));

  assert.equal((await call(cookie, "/auth/email", "POST", { email: "dave2@example.com", password: "wrong-password-0" })).status, 400);
  assert.equal((await call(cookie, "/auth/email", "POST", { email: "bob@example.com", password: "first-password-1" })).status, 409, "bob 已验证，不能被占用");
  assert.equal((await call(cookie, "/auth/email", "POST", { email: "dave@example.com", password: "first-password-1" })).status, 400, "和当前一样");
  const r = await call(cookie, "/auth/email", "POST", { email: "Dave2@Example.com", password: "first-password-1" });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.email, "dave2@example.com");
  const u = await repo(Users).findOneByOrFail({ id: userId });
  assert.equal(u.email, "dave2@example.com");
  assert.equal(u.emailVerifiedAt ?? null, null, "改邮箱后变回未验证");
  const newToken = tokenOf(linkFor("dave2@example.com"));
  assert.notEqual(newToken, oldToken);

  // erin 的旧链接：erin 改了邮箱后作废
  assert.equal((await call(resendOld.cookie, "/auth/email", "POST", { email: "erin2@example.com", password: "first-password-1" })).status, 200);
  assert.equal((await call(null, "/auth/verify-email", "POST", { token: staleToken })).status, 410);
  assert.equal(await verified(resendOld.userId), null);

  assert.equal((await call(null, "/auth/verify-email", "POST", { token: newToken })).status, 200);
  assert.ok(await verified(userId));

  // 已验证的邮箱不能被别人注册
  process.env.ALLOW_SIGNUP = "true";
  const dup = await call(null, "/auth/signup", "POST", { email: "DAVE2@example.com", name: "x", password: "first-password-1" });
  delete process.env.ALLOW_SIGNUP;
  assert.equal(dup.status, 409);
});

test("重新发送有频率限制：1 分钟内一次、24 小时内最多 5 次；已验证的不用再发", async () => {
  const { userId, cookie } = await signup("frank@example.com");
  const first = await call(cookie, "/auth/verify-email/resend", "POST", {});
  assert.equal(first.status, 429, "注册时刚发过");
  const back = async (ms: number) => {
    for (const row of await repo(EmailVerifications).find({ where: { userId } })) await repo(EmailVerifications).update({ id: row.id }, { createdAt: row.createdAt - ms });
  };
  await back(61_000);
  const ok = await call(cookie, "/auth/verify-email/resend", "POST", {});
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.body.emailed, false, "没配发信");
  assert.equal(ok.body.email, "frank@example.com");
  // 旧链接作废，只认最新的
  const rows = await repo(EmailVerifications).find({ where: { userId }, order: { createdAt: "ASC" } });
  assert.equal(rows.length, 2);
  assert.ok(rows[0].expiresAt <= Date.now(), "旧链接作废");
  for (let i = 0; i < 3; i++) {
    await back(61_000);
    assert.equal((await call(cookie, "/auth/verify-email/resend", "POST", {})).status, 200);
  }
  await back(61_000);
  const capped = await call(cookie, "/auth/verify-email/resend", "POST", {});
  assert.equal(capped.status, 429, "24 小时内第 6 次");
  await assert.rejects(ev.resendEmailVerification(userId, base), (e: any) => e.status === 429);
  // 已验证
  const token = tokenOf(linkFor("frank@example.com"));
  assert.equal((await call(null, "/auth/verify-email", "POST", { token })).status, 200);
  assert.equal((await call(cookie, "/auth/verify-email/resend", "POST", {})).status, 409);
  assert.equal((await call(null, "/auth/verify-email/resend", "POST", {})).status, 401);
});

test("PLATFORM_ADMIN_EMAILS 的人：验证前不是平台管理员（账号设置提示验证后成为），验证后立即是（不用重启）；USER_IDS 写明来源", async () => {
  const prev = { e: process.env.PLATFORM_ADMIN_EMAILS, i: process.env.PLATFORM_ADMIN_USER_IDS };
  process.env.PLATFORM_ADMIN_EMAILS = "ops@example.com, Boss@Example.com";
  try {
    const { userId, cookie } = await signup("boss@example.com");
    assert.equal(await isPlatformAdmin(userId), false);
    let boot = (await call(cookie, "/bootstrap")).body;
    assert.equal(boot.isPlatformAdmin, false);
    assert.deepEqual(boot.platformAdmin, { via: null, pendingEmail: true });
    assert.equal((await call(null, "/auth/verify-email", "POST", { token: tokenOf(linkFor("boss@example.com")) })).status, 200);
    assert.equal(await isPlatformAdmin(userId), true);
    boot = (await call(cookie, "/bootstrap")).body;
    assert.equal(boot.isPlatformAdmin, true);
    assert.deepEqual(boot.platformAdmin, { via: "email", pendingEmail: false });

    process.env.PLATFORM_ADMIN_USER_IDS = userId;
    assert.deepEqual((await call(cookie, "/bootstrap")).body.platformAdmin, { via: "userId", pendingEmail: false });
    // 不在名单里的人：没有 platformAdmin 字段
    const other = await signup("nobody@example.com");
    assert.equal((await call(other.cookie, "/bootstrap")).body.platformAdmin, undefined);
  } finally {
    for (const [k, v] of [["PLATFORM_ADMIN_EMAILS", prev.e], ["PLATFORM_ADMIN_USER_IDS", prev.i]] as const) v === undefined ? delete process.env[k] : (process.env[k] = v);
  }
});

test("第三方身份提供方：email_verified 明确为 true 且邮箱一致才直接视为已验证", async () => {
  const { userId } = await signup("grace@example.com");
  assert.equal(await ev.acceptProviderVerifiedEmail(userId, { email: "grace@example.com" }), false, "没有 email_verified");
  assert.equal(await ev.acceptProviderVerifiedEmail(userId, { email: "grace@example.com", email_verified: false }), false);
  assert.equal(await ev.acceptProviderVerifiedEmail(userId, { email: "other@example.com", email_verified: true }), false, "邮箱不一致");
  assert.equal(await verified(userId), null);
  assert.equal(await ev.acceptProviderVerifiedEmail(userId, { email: "Grace@Example.com", email_verified: "true" }), true, "部分提供方返回字符串 \"true\"");
  assert.ok(await verified(userId));
});

test("接受邀请时新建的账号同样发验证邮件（邀请链接是所有者转发的，不能证明邮箱归属）", async () => {
  const owner = await signup("owner-inv@example.com");
  const inv = await call(owner.cookie, "/members", "POST", { email: "newbie@example.com", role: "editor" });
  assert.equal(inv.status, 200, inv.text);
  const token = String(inv.body.inviteUrl).split("#/invite/")[1];
  await _resetLoginLimitsForTests();
  const r = await call(null, `/invites/${token}/accept`, "POST", { name: "新人", password: "password-123456" });
  assert.equal(r.status, 200, r.text);
  const u = await repo(Users).findOneByOrFail({ email: "newbie@example.com" });
  assert.equal(u.emailVerifiedAt ?? null, null);
  assert.ok(tokenOf(linkFor("newbie@example.com")));
  assert.equal(await repo(EmailVerifications).count({ where: { userId: u.id } }), 1);
});
