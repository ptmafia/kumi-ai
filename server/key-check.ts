// 启动时核对主密钥（审查 A10）：库里记着主密钥指纹，当前密钥对不上就拒绝启动。
// 以前密钥文件丢了（数据卷没挂、新建了卷、只恢复了数据库）会悄悄生成一把新密钥，服务照常启动，
// 直到用到某个已存的 API Key / 模型密钥时才报解密错误，而且新存的密钥用新密钥加密，库里两代密钥混在一起，谁也解不全。
import { IsNull, Not } from "typeorm";
import { repo } from "./db/data-source.ts";
import { Resources, SystemMeta, Workspaces } from "./db/entities.ts";
import { decrypt, encryptionKeyFingerprint, now } from "./store";
export { parseKeyFromEnv } from "./store";

const KEY = "encryption_key_fingerprint";
export const keyFingerprint = encryptionKeyFingerprint;

const MISMATCH =
  "主密钥与数据库里记录的不一致：数据库里的密钥（模型 API Key、执行服务密钥等）用当前密钥解不开。" +
  "常见原因：DATA_DIR 数据卷没有挂上或换成了新卷（.encryption-key 被重新生成）、只恢复了数据库没恢复密钥、STUDIO_ENCRYPTION_KEY 配错。" +
  "请恢复原来的密钥后再启动（不要删掉数据库里的指纹来绕过）。";

export async function verifyEncryptionKey(): Promise<void> {
  const mine = encryptionKeyFingerprint();
  const row = await repo(SystemMeta).findOneBy({ key: KEY });
  if (row) {
    if (row.value !== mine) throw new Error(MISMATCH);
    return;
  }
  // 还没有指纹：拿一条已有的加密数据试解密（全新库没有就直接记下）
  const sample =
    (await repo(Workspaces).findOne({ where: { secret: Not(IsNull()) }, select: { id: true, secret: true } }))?.secret ??
    (await repo(Resources).findOne({ where: { secret: Not(IsNull()) }, select: { id: true, secret: true } }))?.secret;
  if (sample) {
    try {
      decrypt(sample);
    } catch {
      throw new Error(MISMATCH);
    }
  }
  try {
    await repo(SystemMeta).insert({ key: KEY, value: mine, updatedAt: now() });
  } catch {
    // 别的实例同时记下了：再核对一次
    const again = await repo(SystemMeta).findOneBy({ key: KEY });
    if (again?.value !== mine) throw new Error(MISMATCH);
  }
}
