/**
 * 主密钥（审查 A10 / 数据层 #3）：密钥可以由 KUMI_ENCRYPTION_KEY 提供；库里记密钥指纹，
 * 换了密钥（数据卷没挂上、新建了卷、只恢复了数据库）启动时就失败并说清楚，而不是悄悄生成新密钥、让所有已存的密钥解不开。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, findRow, seedWorkspace } from "./helpers/db.ts";

await setupTestDb("encryption-key");
after(async () => {
  await teardownTestDb();
});
const { verifyEncryptionKey, keyFingerprint } = await import("../server/key-check.ts");
const { repo } = await import("../server/db/data-source.ts");
const { SystemMeta, AssetProviders } = await import("../server/db/entities.ts");
const store = await import("../server/store");
const { encrypt } = store;
/** 库里一条已加密的数据（模型连接的密钥）；setSample 直接改它的密文 */
let sampleId = "";
const setSample = async (secret: string) => {
  if (!sampleId) {
    const { ctx } = await seedWorkspace({ workspaceId: "ws_key_a", userId: "u_key_a" });
    await store.addResource(ctx, "provider" as any, "P", { protocol: "openai", baseUrl: "https://api.example.com", model: "m" }, "hello");
    sampleId = (await repo(AssetProviders).find({ select: { id: true, secret: true } })).find((r: any) => r.secret)!.id;
  }
  await repo(AssetProviders).update({ id: sampleId }, { secret });
};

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
  await setSample(encrypt("hello"));
  await verifyEncryptionKey();
  await repo(SystemMeta).delete({ key: "encryption_key_fingerprint" });
  await setSample(Buffer.alloc(40, 7).toString("base64"));
  await assert.rejects(verifyEncryptionKey(), /主密钥/);
});

test("KUMI_ENCRYPTION_KEY：必须是 32 字节的 base64", async () => {
  const { parseKeyFromEnv } = await import("../server/key-check.ts");
  assert.equal(parseKeyFromEnv(Buffer.alloc(32, 1).toString("base64"))!.length, 32);
  assert.throws(() => parseKeyFromEnv("short"), /32/);
  assert.equal(parseKeyFromEnv(""), undefined);
});

test("改名迁移 KumiRename：删掉按旧标签记下的指纹，启动时试解已存数据通过后按新标签重新记下；密钥不对照样拒绝", async () => {
  const { createHmac } = await import("node:crypto");
  const { getDataSource } = await import("../server/db/data-source.ts");
  const { KumiRename1758000027000 } = await import("../server/db/migrations/1758000027000-KumiRename.ts");
  const runUp = async () => {
    const q = getDataSource().createQueryRunner();
    try {
      await new KumiRename1758000027000().up(q);
    } finally {
      await q.release();
    }
  };
  // 旧版本记下的指纹（旧标签）：新代码直接比对会判成换了密钥
  await setSample(encrypt("hello"));
  await repo(SystemMeta).delete({ key: "encryption_key_fingerprint" });
  await repo(SystemMeta).insert({ key: "encryption_key_fingerprint", value: createHmac("sha256", "x").update("old").digest("hex"), updatedAt: 1 });
  await assert.rejects(verifyEncryptionKey(), /主密钥.*不一致/);
  await runUp();
  assert.equal(await findRow("system_meta", { key: "encryption_key_fingerprint" }), null);
  await verifyEncryptionKey();
  assert.equal((await findRow("system_meta", { key: "encryption_key_fingerprint" })).value, keyFingerprint());
  await runUp(); // 再执行一次不报错
  await verifyEncryptionKey();
  // 迁移时密钥已经不对（已存数据用当前密钥解不开）：删掉旧指纹后照样拒绝启动
  await setSample(Buffer.alloc(40, 7).toString("base64"));
  await runUp();
  await assert.rejects(verifyEncryptionKey(), /主密钥/);
});
