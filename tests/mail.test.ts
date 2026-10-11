/**
 * 邀请发信的占位：可替换的发送接口（server/mail.ts）。默认不发信（界面照旧给邀请链接）；
 * KUMI_MAIL_PROVIDER=ses 预留 Amazon SES 的位置（区域、发件人），这次不接真实服务、不加依赖。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";

await setupTestDb("mail");
const mail = await import("../server/mail.ts");
const { validateConfig } = await import("../server/config.ts");
const { handleApi } = await import("../server/api.ts");
const { sha } = await import("../server/store");
const server: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (server.address() as any).port;
after(async () => {
  mail._setMailSenderForTests(undefined);
  server.closeAllConnections();
  server.close();
  await teardownTestDb();
});
const ws = "ws_mail";
await seedWorkspace({ workspaceId: ws, userId: "u_mail_owner", name: "营销部" });
await insertRow("auth_sessions", { token: sha("tok_mail"), userId: "u_mail_owner", expiresAt: Date.now() + 3600_000 });
const invite = (email: string) =>
  fetch(base + "/api/members", { method: "POST", headers: { "content-type": "application/json", origin: base, "x-workspace-id": ws, cookie: "kumi_session=tok_mail" }, body: JSON.stringify({ email, role: "editor" }) }).then(async (r) => ({ status: r.status, body: await r.json() }));

test("按环境变量选发送方式：默认不发信；ses 读区域与发件人；不认识的写法报配置错误", () => {
  assert.equal(mail.mailSenderFromEnv({}).name, "none");
  assert.equal(mail.mailSenderFromEnv({ KUMI_MAIL_PROVIDER: "none" }).name, "none");
  const ses = mail.mailSenderFromEnv({ KUMI_MAIL_PROVIDER: "ses", KUMI_MAIL_SES_REGION: "ap-northeast-1", KUMI_MAIL_FROM: "Kumi <no-reply@example.com>" });
  assert.equal(ses.name, "ses");
  assert.deepEqual(validateConfig({ KUMI_MAIL_PROVIDER: "smtp" }).errors.filter((e) => e.includes("KUMI_MAIL")).length, 1);
  assert.ok(validateConfig({ KUMI_MAIL_PROVIDER: "ses" }).errors.some((e) => e.includes("KUMI_MAIL_SES_REGION")));
  assert.ok(validateConfig({ KUMI_MAIL_PROVIDER: "ses", KUMI_MAIL_SES_REGION: "ap-northeast-1" }).errors.some((e) => e.includes("KUMI_MAIL_FROM")));
  assert.deepEqual(validateConfig({ KUMI_MAIL_PROVIDER: "ses", KUMI_MAIL_SES_REGION: "ap-northeast-1", KUMI_MAIL_FROM: "no-reply@example.com" }).errors, []);
});

test("默认不发信：邀请照旧返回链接，emailed=false；SES 占位同样不发、不报错", async () => {
  const r = await invite("a@example.com");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.inviteUrl);
  assert.equal(r.body.emailed, false);
  const ses = mail.mailSenderFromEnv({ KUMI_MAIL_PROVIDER: "ses", KUMI_MAIL_SES_REGION: "ap-northeast-1", KUMI_MAIL_FROM: "no-reply@example.com" });
  assert.deepEqual(await ses.sendInvite({ to: "x@example.com", workspaceName: "W", inviterName: "I", inviteUrl: "https://k/#/invite/t", role: "editor", expiresAt: 0, locale: "zh" }), { sent: false });
});

test("换成别的发送方式：邀请时带上收件人、工作空间、邀请人、链接；发信失败不影响生成链接", async () => {
  const got: any[] = [];
  mail._setMailSenderForTests({ name: "fake", sendInvite: async (m) => (got.push(m), { sent: true }), sendNotice: async () => ({ sent: false }) });
  const r = await invite("b@example.com");
  assert.equal(r.body.emailed, true);
  assert.equal(got.length, 1);
  assert.equal(got[0].to, "b@example.com");
  assert.equal(got[0].workspaceName, "营销部");
  assert.equal(got[0].inviteUrl, r.body.inviteUrl);
  assert.equal(got[0].role, "editor");
  mail._setMailSenderForTests({ name: "broken", sendInvite: async () => { throw new Error("boom"); }, sendNotice: async () => { throw new Error("boom"); } });
  const r2 = await invite("c@example.com");
  assert.equal(r2.status, 200);
  assert.equal(r2.body.emailed, false);
  assert.ok(r2.body.inviteUrl);
});
