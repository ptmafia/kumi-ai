import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 产品改名 Kumi（2026-10-08）：主密钥指纹的 HMAC 标签从旧产品名换成 "kumi-encryption-key-check"（server/store.ts），
 * 库里按旧标签记下的指纹因此对不上。迁移本身拿不到主密钥（独立的迁移任务可能没挂密钥），所以只删掉旧指纹：
 * 下次启动时 server/key-check.ts 先用当前密钥试解一条已存的加密数据（解不开照样拒绝启动），通过后按新标签重新记下。
 * 幂等：没有旧指纹（全新库、已迁移过）时什么也不做。
 */
export class KumiRename1758000027000 implements MigrationInterface {
  name = "KumiRename1758000027000";

  public async up(q: QueryRunner): Promise<void> {
    const QUOTE = q.connection.options.type === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    await q.query(`DELETE FROM ${Q("system_meta")} WHERE ${Q("key")} = 'encryption_key_fingerprint'`);
  }

  public async down(): Promise<void> {
    // 指纹会在启动时按当前代码的标签重新记下，回退不需要恢复
  }
}
