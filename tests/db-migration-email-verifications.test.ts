/**
 * 邮箱验证链接迁移（1758000051000-EmailVerifications）：三方言建表与索引；可重复执行；up → down → up；
 * 删除用户时级联删掉他的验证链接；时间列读回 number。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedUser } from "./helpers/db.ts";

await setupTestDb("email-verify-migration");
after(async () => {
  await teardownTestDb();
});
const { getDataSource, repo } = await import("../server/db/data-source.ts");
const E = await import("../server/db/entities.ts");
const { EmailVerifications1758000051000 } = await import("../server/db/migrations/1758000051000-EmailVerifications.ts");

const withRunner = async <T>(fn: (q: import("typeorm").QueryRunner) => Promise<T>): Promise<T> => {
  const q = getDataSource().createQueryRunner();
  try {
    return await fn(q);
  } finally {
    await q.release();
  }
};
const has = () => withRunner((q) => q.hasTable("email_verifications"));

test("建好表；up 可重复执行；down 后再 up 能读写，时间列读回 number；删用户级联删链接", async () => {
  assert.ok(await has());
  await withRunner((q) => new EmailVerifications1758000051000().up(q));
  await withRunner((q) => new EmailVerifications1758000051000().down(q));
  assert.equal(await has(), false);
  await withRunner((q) => new EmailVerifications1758000051000().up(q));
  await withRunner((q) => new EmailVerifications1758000051000().up(q));
  assert.ok(await has());
  await seedUser("u_evm", "evm@example.com");
  const t0 = 1_760_000_000_000;
  await repo(E.EmailVerifications).insert({ id: "ev_1", userId: "u_evm", email: "evm@example.com", tokenHash: "a".repeat(64), createdAt: t0, expiresAt: t0 + 86_400_000, usedAt: null });
  const row = await repo(E.EmailVerifications).findOneByOrFail({ id: "ev_1" });
  assert.equal(row.expiresAt, t0 + 86_400_000);
  assert.equal(typeof row.createdAt, "number");
  assert.equal(row.usedAt ?? null, null);
  await repo(E.Users).delete({ id: "u_evm" });
  assert.equal(await repo(E.EmailVerifications).count(), 0, "级联删除");
});
