import test from "node:test";
import assert from "node:assert/strict";
import { canRemoveMember, validateMember, EMPTY_MEMBER } from "../src/features/settings/members/members.ts";
import { keyDescription, keyPills, keyStatus, toApiKeyPayload, validateApiKey, EMPTY_KEY } from "../src/features/settings/apiKeys/apiKeys.ts";

const NOW = new Date(2026, 8, 29, 12, 0).getTime();
const key = (over: any = {}) => ({ id: "key_1", name: "CI", role: "editor", agentIds: [], createdAt: new Date(2026, 8, 28, 19, 26).getTime(), lastUsedAt: null, expiresAt: null, revokedAt: null, ...over });

test("validateMember：与 accountSchema 一致（姓名 1–60、邮箱、密码 ≥10）", () => {
  assert.deepEqual(Object.keys(validateMember(EMPTY_MEMBER)).sort(), ["email", "name", "password"]);
  assert.deepEqual(validateMember({ name: "小王", email: "w@example.com", password: "0123456789", role: "viewer" }), {});
  assert.equal(validateMember({ name: "小王", email: "w@example", password: "0123456789", role: "viewer" }).email, "请输入有效的邮箱");
  assert.equal(validateMember({ name: "小王", email: "w@example.com", password: "012345678", role: "viewer" }).password, "初始密码至少 10 个字符");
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

test("keyDescription：访问范围、最近使用、创建时间、过期时间（spec §12.3 新增后两项）", () => {
  assert.equal(keyDescription(key() as any), "可访问全部 Agent · 尚未使用 · 创建于 9/28 19:26 · 长期有效");
  assert.equal(
    keyDescription(key({ agentIds: ["a1"], lastUsedAt: new Date(2026, 8, 29, 9, 5).getTime(), expiresAt: new Date(2026, 9, 28, 19, 26).getTime() }) as any),
    "限定 1 个 Agent · 最近使用 9/29 09:05 · 创建于 9/28 19:26 · 10/28 19:26 过期",
  );
});

test("validateApiKey / toApiKeyPayload：有效天数 0 表示长期有效，这时不发送 expiresInDays（spec §17 第 12 条）", () => {
  assert.equal(validateApiKey(EMPTY_KEY).name, "请写清用途，方便日后吊销");
  assert.equal(validateApiKey({ ...EMPTY_KEY, name: "CI", days: "3651" }).days, "请输入 0 到 3650 之间的整数，0 表示长期有效");
  assert.equal(validateApiKey({ ...EMPTY_KEY, name: "CI", days: "1.5" }).days, "请输入 0 到 3650 之间的整数，0 表示长期有效");
  assert.deepEqual(toApiKeyPayload({ name: " CI ", role: "viewer", agentIds: ["a1"], days: "0" }), { name: "CI", role: "viewer", agentIds: ["a1"] });
  assert.deepEqual(toApiKeyPayload({ name: "CI", role: "editor", agentIds: [], days: "30" }), { name: "CI", role: "editor", agentIds: [], expiresInDays: 30 });
});
