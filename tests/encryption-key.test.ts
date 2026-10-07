/**
 * 主密钥（审查 A10 / 数据层 #3）：密钥可以由 STUDIO_ENCRYPTION_KEY 提供；库里记密钥指纹，
 * 换了密钥（数据卷没挂上、新建了卷、只恢复了数据库）启动时就失败并说清楚，而不是悄悄生成新密钥、让所有已存的密钥解不开。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, findRow } from "./helpers/db.ts";

await setupTestDb("encryption-key");
after(async () => {
  await teardownTestDb();
});
const { verifyEncryptionKey, keyFingerprint } = await import("../server/key-check.ts");
const { repo } = await import("../server/db/data-source.ts");
const { SystemMeta, Workspaces } = await import("../server/db/entities.ts");
const { encrypt } = await import("../server/store");

test("首次启动记下指纹；同一把密钥再启动通过", async () => {
  await verifyEncryptionKey();
  const row = await findRow("system_meta", { key: "encryption_key_fingerprint" });
  assert.equal(row.value, keyFingerprint());
  await verifyEncryptionKey();
});

test("库里的指纹与当前密钥不符：拒绝启动，并说明可能的原因", async () => {
  await repo(SystemMeta).update({ key: "encryption_key_fingerprint" }, { value: "0".repeat(64) });
  await assert.rejects(verifyEncryptionKey(), /主密钥.*不一致/);
  await repo(SystemMeta).update({ key: "encryption_key_fingerprint" }, { value: keyFingerprint() });
});

test("还没有指纹的老库：用已有的加密数据试解密，解得开才记指纹，解不开拒绝启动", async () => {
  await repo(SystemMeta).delete({ key: "encryption_key_fingerprint" });
  await repo(Workspaces).insert({ id: "ws_key_a", name: "a", createdAt: 1, settings: "{}", secret: encrypt("hello") });
  await verifyEncryptionKey();
  await repo(SystemMeta).delete({ key: "encryption_key_fingerprint" });
  await repo(Workspaces).update({ id: "ws_key_a" }, { secret: Buffer.alloc(40, 7).toString("base64") });
  await assert.rejects(verifyEncryptionKey(), /主密钥/);
});

test("STUDIO_ENCRYPTION_KEY：必须是 32 字节的 base64", async () => {
  const { parseKeyFromEnv } = await import("../server/key-check.ts");
  assert.equal(parseKeyFromEnv(Buffer.alloc(32, 1).toString("base64"))!.length, 32);
  assert.throws(() => parseKeyFromEnv("short"), /32/);
  assert.equal(parseKeyFromEnv(""), undefined);
});
