/**
 * 成员邀请（安全审查 C1：账号预先劫持）：所有者只能发邀请链接；受邀人自己设密码（新账号）或用该邮箱登录后接受（已有账号）。
 * 攻击者预先注册了别人的邮箱，也不会因为所有者「添加」这个邮箱而进入空间。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, findRow } from "./helpers/db.ts";

await setupTestDb("invites");
after(async () => {
  await teardownTestDb();
});
const inv = await import("../server/invites");
const { signUp } = await import("../server/auth");
const { workspaces } = await import("../server/store");
const { ctx: owner } = await seedWorkspace({ workspaceId: "ws_inv", userId: "u_inv_owner", name: "Team" });

test("新邮箱：邀请 → 公开查看邀请信息 → 受邀人自己设密码创建账号并加入，角色正确；链接用过即作废", async () => {
  const { token, invite } = await inv.createInvite(owner, { email: "New@Example.com", role: "editor" });
  assert.equal(invite.email, "new@example.com");
  const info = await inv.inviteInfo(token);
  assert.equal(info.workspaceName, "Team");
  assert.equal(info.email, "new@example.com");
  assert.equal(info.accountExists, false);
  const r = await inv.acceptInvite(token, { name: "新人", password: "password-123456" });
  assert.equal(r.created, true);
  assert.equal((await findRow("memberships", { workspaceId: "ws_inv", userId: r.userId })).role, "editor");
  await assert.rejects(inv.acceptInvite(token, { name: "x", password: "password-123456" }), (e: any) => e.status === 410);
});

test("预先劫持：攻击者先用受害者邮箱注册，所有者邀请这个邮箱后，攻击者账号不会自动成为成员；没有链接也接受不了", async () => {
  process.env.ALLOW_SIGNUP = "true";
  const attacker = await signUp({ email: "ceo@victim.com", name: "冒名", password: "attacker-pass-1" });
  delete process.env.ALLOW_SIGNUP;
  await inv.createInvite(owner, { email: "ceo@victim.com", role: "editor" });
  assert.equal((await workspaces(attacker.id)).some((w: any) => w.id === "ws_inv"), false);
});

test("已有账号：不登录接受 → 409 要求先登录；用别的邮箱登录 → 403；用该邮箱登录 → 加入", async () => {
  process.env.ALLOW_SIGNUP = "true";
  const existing = await signUp({ email: "old@example.com", name: "老用户", password: "old-password-1" });
  const other = await signUp({ email: "other@example.com", name: "别人", password: "other-password-1" });
  delete process.env.ALLOW_SIGNUP;
  const { token } = await inv.createInvite(owner, { email: "old@example.com", role: "viewer" });
  assert.equal((await inv.inviteInfo(token)).accountExists, true);
  await assert.rejects(inv.acceptInvite(token, { name: "x", password: "whatever-pass-1" }), (e: any) => e.status === 409);
  await assert.rejects(inv.acceptInvite(token, { userId: other.id }), (e: any) => e.status === 403);
  const r = await inv.acceptInvite(token, { userId: existing.id });
  assert.equal(r.created, false);
  assert.equal((await findRow("memberships", { workspaceId: "ws_inv", userId: existing.id })).role, "viewer");
});

test("过期 / 撤销 / 不存在的链接：410 / 410 / 404；已是成员的邮箱不能再邀请", async () => {
  const a = await inv.createInvite(owner, { email: "late@example.com", role: "editor" }, { ttlMs: -1 });
  await assert.rejects(inv.inviteInfo(a.token), (e: any) => e.status === 410);
  const b = await inv.createInvite(owner, { email: "revoked@example.com", role: "editor" });
  await inv.revokeInvite(owner, b.invite.id);
  await assert.rejects(inv.acceptInvite(b.token, { name: "x", password: "password-123456" }), (e: any) => e.status === 410);
  await assert.rejects(inv.inviteInfo("nope-token"), (e: any) => e.status === 404);
  await assert.rejects(inv.createInvite(owner, { email: "u_inv_owner@example.com", role: "editor" }), (e: any) => e.status === 409);
});

test("同一邮箱重新邀请：旧链接作废，只有最新的有效；列表只列待接受的", async () => {
  const first = await inv.createInvite(owner, { email: "again@example.com", role: "editor" });
  const second = await inv.createInvite(owner, { email: "again@example.com", role: "viewer" });
  await assert.rejects(inv.inviteInfo(first.token), (e: any) => e.status === 410);
  assert.equal((await inv.inviteInfo(second.token)).role, "viewer");
  const pending = await inv.listInvites(owner);
  assert.equal(pending.filter((p) => p.email === "again@example.com").length, 1);
  assert.ok(pending.every((p: any) => !("tokenHash" in p)), "列表不带 token 哈希");
});

test("只有所有者能邀请", async () => {
  await assert.rejects(inv.createInvite({ ...owner, role: "editor" }, { email: "x@example.com", role: "editor" }), (e: any) => e.status === 403);
});

test("参数不对回 400 人话（稳定性反馈 M7：以前 ZodError 冒成 500）：邮箱格式、邀请为所有者、缺角色、乱写角色、邮箱不是字符串", async () => {
  const bad = async (input: any) => {
    try {
      await inv.createInvite(owner, input);
    } catch (e: any) {
      return e;
    }
    assert.fail("应该拒绝：" + JSON.stringify(input));
  };
  const cases: [any, RegExp][] = [
    [{ email: "not-an-email", role: "viewer" }, /邮箱/],
    [{ email: "a@b.com", role: "owner" }, /所有者/],
    [{ email: "a@b.com" }, /角色/],
    [{ email: "a@b.com", role: "admin" }, /角色/],
    [{ email: 42, role: "viewer" }, /邮箱/],
    [{ role: "viewer" }, /邮箱/],
  ];
  for (const [input, re] of cases) {
    const e = await bad(input);
    assert.equal(e.status, 400, `${JSON.stringify(input)} → ${e.status} ${e.message}`);
    assert.match(e.message, re);
    assert.doesNotMatch(e.message, /String|enum|Expected|Invalid/);
  }
});
