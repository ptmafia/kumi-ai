import test from "node:test";
import assert from "node:assert/strict";
import { canRemoveMember, validateMember, EMPTY_MEMBER } from "../src/features/settings/members/members.ts";
import { keyDescription, keyPills, keyStatus, toApiKeyPayload, validateApiKey, EMPTY_KEY, KEY_EXPIRY_OPTIONS } from "../src/features/settings/apiKeys/apiKeys.ts";

const NOW = new Date(2026, 8, 29, 12, 0).getTime();
const key = (over: any = {}) => ({ id: "key_1", name: "CI", role: "editor", agentIds: [], createdAt: new Date(2026, 8, 28, 19, 26).getTime(), lastUsedAt: null, expiresAt: null, revokedAt: null, ...over });

test("validateMember：邀请只要邮箱与角色（密码由受邀人自己设，安全审查 C1）", () => {
  assert.deepEqual(Object.keys(validateMember(EMPTY_MEMBER)), ["email"]);
  assert.deepEqual(validateMember({ email: "w@example.com", role: "viewer" }), {});
  assert.equal(validateMember({ email: "w@example", role: "viewer" }).email, "请输入有效的邮箱");
});

test("inviteStep：邀请页按账号情况决定下一步——新邮箱建号、已登录本人直接加入、未登录要登录、登录的是别人要切换", async () => {
  const { inviteStep } = await import("../src/features/auth/invite.ts");
  const info = { email: "a@example.com", accountExists: false } as any;
  assert.equal(inviteStep(info, null), "create");
  assert.equal(inviteStep({ ...info, accountExists: true }, null), "login");
  assert.equal(inviteStep({ ...info, accountExists: true }, { email: "A@example.com" }), "accept");
  assert.equal(inviteStep({ ...info, accountExists: true }, { email: "b@example.com" }), "switch");
  assert.equal(inviteStep(info, { email: "b@example.com" }), "switch", "登录着别人的账号时，先退出再为受邀邮箱建号");
});

test("路由：#/invite/<token> 是邀请页", async () => {
  const { parseHash } = await import("../src/app/routes.ts");
  assert.deepEqual(parseHash("#/invite/abc_DEF-123"), { name: "invite", token: "abc_DEF-123" });
});

test("canRemoveMember：所有者和自己都不能移除", () => {
  assert.equal(canRemoveMember({ id: "u1", name: "a", email: "", role: "owner" }, "u2"), false);
  assert.equal(canRemoveMember({ id: "u2", name: "a", email: "", role: "editor" }, "u2"), false);
  assert.equal(canRemoveMember({ id: "u3", name: "a", email: "", role: "viewer" }, "u2"), true);
});

test("keyStatus / keyPills：过期的 Key 标「已过期」（中性），不再显示「启用中」；吊销也用中性色（裁定 M3-15）", () => {
  assert.equal(keyStatus(key(), NOW), "active");
  assert.equal(keyStatus(key({ expiresAt: NOW - 1 }), NOW), "expired");
  assert.equal(keyStatus(key({ expiresAt: NOW - 1, revokedAt: NOW - 5 }), NOW), "revoked");
  assert.deepEqual(keyPills(key({ role: "viewer", expiresAt: NOW - 1 }) as any, NOW).map((p) => [p.tone, p.label]), [
    ["neutral", "只读"],
    ["neutral", "已过期"],
  ]);
  assert.deepEqual(keyPills(key() as any, NOW)[1], { tone: "ok", icon: "check", label: "启用中" });
  assert.deepEqual(keyPills(key({ revokedAt: NOW }) as any, NOW)[1], { tone: "neutral", icon: "slash", label: "已吊销" });
});

test("keyDescription：过期时间（放最前，截断时也看得到）、访问范围、最近使用、创建时间（spec §12.3 新增创建、过期）", () => {
  assert.equal(keyDescription(key() as any), "长期有效 · 可访问全部 Agent · 尚未使用 · 创建于 9/28 19:26");
  assert.equal(
    keyDescription(key({ agentIds: ["a1"], lastUsedAt: new Date(2026, 8, 29, 9, 5).getTime(), expiresAt: new Date(2026, 9, 28, 19, 26).getTime() }) as any),
    "10/28 19:26 过期 · 限定 1 个 Agent · 最近使用 9/29 09:05 · 创建于 9/28 19:26",
  );
});

test("validateApiKey / toApiKeyPayload：有效天数 0 表示长期有效，这时显式发送 expiresInDays: null（服务端不传时默认 90 天）", () => {
  assert.equal(validateApiKey(EMPTY_KEY).name, "请写清用途，方便日后吊销");
  assert.equal(validateApiKey({ ...EMPTY_KEY, name: "CI", days: "3651" }).days, "请输入 0 到 3650 之间的整数，0 表示长期有效");
  assert.equal(validateApiKey({ ...EMPTY_KEY, name: "CI", days: "1.5" }).days, "请输入 0 到 3650 之间的整数，0 表示长期有效");
  assert.deepEqual(toApiKeyPayload({ name: " CI ", role: "viewer", agentIds: ["a1"], days: "0" }), { name: "CI", role: "viewer", agentIds: ["a1"], expiresInDays: null });
  assert.deepEqual(toApiKeyPayload({ name: "CI", role: "editor", agentIds: [], days: "30" }), { name: "CI", role: "editor", agentIds: [], expiresInDays: 30 });
  // 有效期是选择项，默认 90 天（日文评审第 21 条）；每个选项都能通过校验
  assert.equal(EMPTY_KEY.days, "90");
  assert.deepEqual(KEY_EXPIRY_OPTIONS.map((o) => o.value), ["30", "90", "365", "0"]);
  for (const o of KEY_EXPIRY_OPTIONS) assert.equal(validateApiKey({ ...EMPTY_KEY, name: "CI", days: o.value }).days, undefined);
  // 默认「可使用」：能发起运行、不能改配置（最小权限，设置清晰度走查 W-09）
  assert.deepEqual(toApiKeyPayload({ ...EMPTY_KEY, name: "CI" }), { name: "CI", role: "member", agentIds: [], expiresInDays: 90 });
});
