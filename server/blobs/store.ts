// 统一对象存储层（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §11、§13）：
//   - 内容寻址：键 = <工作空间>/<sha256>，同内容只存一份；写入幂等；数据库只存 sha（与大小）。
//   - 驱动由 BLOB_STORE 选：fs（开发默认，DATA_DIR/artifacts 下）或 s3（S3 兼容：R2 / S3 / MinIO，BLOB_S3_* 配置）。
//   - 读走进程内 LRU（cache.ts）：内容不可变，按 sha 缓存安全，不需要跨节点失效。
//   - 删除只给保留期回收（server/engine/retention.ts）与删工作空间用：以数据库里的引用为准，最后写入超过宽限期（7 天）才删。
//     重复写入同样内容时，若最后写入已超过 1 天就刷新一次（fs 改修改时间，s3 再写一次），回收按它判断「刚写入、可能还没登记引用」。
import { createHash } from "node:crypto";
import { join } from "node:path";
import { cacheDrop, cacheDropPrefix, cacheGet, cachePut } from "./cache.ts";

export type BlobListItem = { key: string; mtimeMs: number; temp?: boolean };

export interface BlobDriver {
  readonly name: "fs" | "s3";
  put(key: string, bytes: Uint8Array): Promise<void>;
  /** 不存在时 null */
  get(key: string): Promise<Buffer | null>;
  /** 不存在时 null；mtimeMs 是最后写入时间 */
  stat(key: string): Promise<{ mtimeMs: number } | null>;
  /** 刷新最后写入时间（bytes 是这份内容本身） */
  touch(key: string, bytes: Uint8Array): Promise<void>;
  delete(key: string): Promise<void>;
  /** prefix 是 "" 或 "<工作空间>/" */
  list(prefix: string): AsyncIterable<BlobListItem>;
  deletePrefix(prefix: string): Promise<void>;
}

export type BlobRef = { sha: string; size: number };

const SHA = /^[a-f0-9]{64}$/;
/** 工作空间 id 作为键的第一段：只收安全字符（含应用商店的 __store__） */
const WS = /^[A-Za-z0-9_-]{1,128}$/;
const REFRESH_AFTER_MS = 86_400_000;

export const isSha = (s: unknown): s is string => typeof s === "string" && SHA.test(s);

let driver: BlobDriver | null = null;

/** 当前驱动（第一次用时按环境变量建） */
export async function blobDriver(): Promise<BlobDriver> {
  if (driver) return driver;
  if ((process.env.BLOB_STORE ?? "").trim() === "s3") {
    const { s3Driver, s3ConfigFromEnv } = await import("./s3.ts");
    driver = s3Driver(s3ConfigFromEnv());
  } else {
    const { fsDriver } = await import("./fs.ts");
    const { dataDir } = await import("../store.ts");
    driver = fsDriver(join(dataDir, "artifacts"));
  }
  return driver;
}

/** 测试用：换驱动（传 null = 下次按环境变量重建） */
export function _setBlobDriverForTests(d: BlobDriver | null): void {
  driver = d;
  recent.clear();
}

/**
 * 本进程最近确认写进存储的键（键 → 时间）：同样的内容几分钟内再存一次（例如事务外先存好、锁内又按同样内容存）直接返回，
 * 不再碰存储，锁里就不会有对象存储的往返。安全：回收只删最后写入超过 7 天的，而 putBlob 保证最后写入不超过 1 天；
 * 本进程删除时一并忘掉（别的节点删除也只会删超过宽限期的）。
 */
const recent = new Map<string, number>();
const RECENT_MS = 10 * 60_000;
const RECENT_MAX = 5000;
/** 测试用：忘掉「刚写过」（模拟过了很久：测试直接把存储里的时间改旧时用） */
export function _forgetRecentPutsForTests(): void {
  recent.clear();
}
const noteRecent = (key: string) => {
  recent.delete(key);
  recent.set(key, Date.now());
  if (recent.size > RECENT_MAX) recent.delete(recent.keys().next().value!);
};

const keyOf = (ws: string, sha: string) => {
  if (!WS.test(ws)) throw new Error(`对象存储：工作空间标识不合法（${ws.slice(0, 40)}）`);
  return `${ws}/${sha}`;
};

/** 存一份内容（字节或 UTF-8 文本），返回 sha 与字节数；同内容只存一份 */
export async function putBlob(ws: string, data: Uint8Array | string): Promise<BlobRef> {
  const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  const sha = createHash("sha256").update(bytes).digest("hex");
  const key = keyOf(ws, sha);
  const seen = recent.get(key);
  if (seen && Date.now() - seen < RECENT_MS) return { sha, size: bytes.byteLength };
  const d = await blobDriver();
  const st = await d.stat(key);
  if (!st) await d.put(key, bytes);
  else if (Date.now() - st.mtimeMs > REFRESH_AFTER_MS) await d.touch(key, bytes);
  noteRecent(key);
  // 缓存存一份副本：不留调用方内存的视图（调用方之后改了它的缓冲区也不影响缓存）
  cachePut(key, Buffer.from(bytes));
  return { sha, size: bytes.byteLength };
}

export class BlobMissingError extends Error {
  code = "blob_missing";
  constructor(ws: string, sha: string) {
    super(`对象存储里没有这份内容（${ws}/${sha.slice(0, 12)}…）`);
  }
}

/** 按 sha 读内容；不存在抛 BlobMissingError */
export async function getBlob(ws: string, sha: string): Promise<Buffer> {
  if (!isSha(sha)) throw new BlobMissingError(ws, String(sha));
  const key = keyOf(ws, sha);
  const hit = cacheGet(key);
  if (hit) return hit;
  const b = await (await blobDriver()).get(key);
  if (!b) throw new BlobMissingError(ws, sha);
  cachePut(key, Buffer.from(b));
  return b;
}

/** 读 UTF-8 文本内容 */
export async function getBlobText(ws: string, sha: string): Promise<string> {
  return (await getBlob(ws, sha)).toString("utf8");
}

export async function hasBlob(ws: string, sha: string): Promise<boolean> {
  if (!isSha(sha)) return false;
  // 不看缓存：别的节点可能已经回收了它，以存储为准
  return !!(await (await blobDriver()).stat(keyOf(ws, sha)));
}

// ── 下面只给保留期回收与删工作空间用 ────────────────────────────────────

/** 列出存储里的内容（ws 缺省 = 全部工作空间） */
export async function* listBlobs(ws?: string): AsyncIterable<{ workspaceId: string; sha: string; mtimeMs: number; key: string; temp: boolean }> {
  for await (const it of (await blobDriver()).list(ws ? `${ws}/` : "")) {
    const [workspaceId, name] = it.key.split("/");
    if (!workspaceId || !name) continue;
    if (it.temp) yield { workspaceId, sha: "", mtimeMs: it.mtimeMs, key: it.key, temp: true };
    else if (isSha(name)) yield { workspaceId, sha: name, mtimeMs: it.mtimeMs, key: it.key, temp: false };
  }
}

/** 最后写入时间；不存在 null */
export async function blobMtime(ws: string, sha: string): Promise<number | null> {
  return (await (await blobDriver()).stat(keyOf(ws, sha)))?.mtimeMs ?? null;
}

export async function deleteBlobKey(key: string): Promise<void> {
  cacheDrop(key);
  recent.delete(key);
  await (await blobDriver()).delete(key);
}

export async function deleteBlob(ws: string, sha: string): Promise<void> {
  await deleteBlobKey(keyOf(ws, sha));
}

export async function deleteWorkspaceBlobs(ws: string): Promise<void> {
  const prefix = keyOf(ws, "x").slice(0, -1);
  cacheDropPrefix(prefix);
  for (const k of [...recent.keys()]) if (k.startsWith(prefix)) recent.delete(k);
  await (await blobDriver()).deletePrefix(prefix);
}
