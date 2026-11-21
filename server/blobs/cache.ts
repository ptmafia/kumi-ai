// 对象存储的进程内读缓存（设计 §11、§13）：内容按 sha 寻址、写后不变，按「工作空间/sha」缓存永远不会读到旧内容，
// 所以不需要跨节点失效；只做加速——托管页、表单填写页读成品不用每次请求都打对象存储。
// 按最近使用淘汰，总字节有上限（BLOB_CACHE_MB，默认 64）；单份超过上限 1/8 的不进缓存（大文件下载不挤掉热页面）。
import { envNonNegativeInt } from "../env-number.ts";

let cap = -1;
let total = 0;
const entries = new Map<string, Buffer>();

const capacity = () => (cap >= 0 ? cap : (cap = envNonNegativeInt("BLOB_CACHE_MB", 64) * 1024 * 1024));

export function cacheGet(key: string): Buffer | undefined {
  const b = entries.get(key);
  if (!b) return undefined;
  // 刷新到最近使用
  entries.delete(key);
  entries.set(key, b);
  return b;
}

export function cachePut(key: string, b: Buffer): void {
  const max = capacity();
  if (!max || b.byteLength > max / 8 || entries.has(key)) return;
  entries.set(key, b);
  total += b.byteLength;
  for (const [k, v] of entries) {
    if (total <= max) break;
    entries.delete(k);
    total -= v.byteLength;
  }
}

export function cacheDrop(key: string): void {
  const b = entries.get(key);
  if (!b) return;
  entries.delete(key);
  total -= b.byteLength;
}

/** 删工作空间时清掉它的缓存（本机；别的节点上的残留不可达——库里已没有引用，按最近使用自然淘汰） */
export function cacheDropPrefix(prefix: string): void {
  for (const k of [...entries.keys()]) if (k.startsWith(prefix)) cacheDrop(k);
}

/** 测试用：清空并按当前环境变量重读上限 */
export function _resetBlobCacheForTests(): void {
  entries.clear();
  total = 0;
  cap = -1;
}

export const _blobCacheStatsForTests = () => ({ count: entries.size, bytes: total });
