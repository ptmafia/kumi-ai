/**
 * 平台管理员（超级管理员）由环境变量指定（2026-10-11 用户追加；计费计划 §0.2 第 15 条）：
 * PLATFORM_ADMIN_USER_IDS（用户 ID）与 PLATFORM_ADMIN_EMAILS（邮箱，不区分大小写）取并集；
 * 邮箱只对已验证邮箱（users.emailVerifiedAt 有值）的账号生效——审查 I1：Kumi 允许用任意邮箱注册 / 被所有者建成员，按未验证邮箱识别可被冒充。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedUser } from "./helpers/db.ts";

await setupTestDb("platform-admin");
after(async () => {
  await teardownTestDb();
});
const { repo } = await import("../server/db/data-source.ts");
const { Users } = await import("../server/db/entities.ts");
const { isPlatformAdmin, requirePlatformAdmin } = await import("../server/engine/apps/store.ts");

await seedUser("u_pa_id", "id-admin@example.com");
await seedUser("u_pa_mail", "Boss@Example.com");
await seedUser("u_pa_unverified", "ops@example.com");
await seedUser("u_pa_nobody", "nobody@example.com");
await repo(Users).update({ id: "u_pa_mail" }, { emailVerifiedAt: Date.now() });

const withEnv = async (env: Record<string, string | undefined>, fn: () => Promise<void>) => {
  const prev = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(env)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  try {
    await fn();
  } finally {
    for (const [k, v] of Object.entries(prev)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  }
};

test("什么都没配：没有平台管理员", async () => {
  await withEnv({ PLATFORM_ADMIN_USER_IDS: undefined, PLATFORM_ADMIN_EMAILS: undefined }, async () => {
    for (const u of ["u_pa_id", "u_pa_mail", "u_pa_nobody"]) assert.equal(await isPlatformAdmin(u), false, u);
  });
});

test("两个变量取并集；邮箱不区分大小写、两边空格忽略；只认已验证邮箱的账号", async () => {
  await withEnv({ PLATFORM_ADMIN_USER_IDS: " u_pa_id ", PLATFORM_ADMIN_EMAILS: " boss@example.COM , ops@example.com" }, async () => {
    assert.equal(await isPlatformAdmin("u_pa_id"), true, "按用户 ID");
    assert.equal(await isPlatformAdmin("u_pa_mail"), true, "按已验证的邮箱");
    assert.equal(await isPlatformAdmin("u_pa_unverified"), false, "邮箱没验证不算");
    assert.equal(await isPlatformAdmin("u_pa_nobody"), false);
    assert.equal(await isPlatformAdmin("u_missing"), false, "不存在的用户");
  });
});

test("只配邮箱也生效；requirePlatformAdmin 对 API Key 一律拒绝", async () => {
  await withEnv({ PLATFORM_ADMIN_USER_IDS: undefined, PLATFORM_ADMIN_EMAILS: "boss@example.com" }, async () => {
    assert.equal(await isPlatformAdmin("u_pa_mail"), true);
    await requirePlatformAdmin({ workspaceId: "w", userId: "u_pa_mail", role: "member" });
    await assert.rejects(requirePlatformAdmin({ workspaceId: "w", userId: "u_pa_mail", role: "owner", apiKeyId: "k" }), (e: any) => e.status === 403);
    await assert.rejects(requirePlatformAdmin({ workspaceId: "w", userId: "u_pa_unverified", role: "owner" }), (e: any) => e.status === 403);
  });
});
