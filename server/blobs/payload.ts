// 超阈值载荷转存（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §11、§12）：
// 对话引擎的事件 / 会话提交 / 动作结果、评测结果这类「通常很小、偶尔一条很大」的 JSON 列，单条超过 64 KB 才把正文存进对象存储，
// 库里那一格换成一个引用：{"$blob":"<sha256>","$size":<字节数>, …摘要}。摘要 = 原 JSON 顶层的短标量字段（id、role、type 之类），
// 按字段查库（例如 pg 的 data::json->>'id'）照常能用。不超阈值的完全不变。
// 读的地方经 inflatePayload / inflateRows 透明还原成原文；回收（server/engine/retention.ts）按引用里的 sha 算在用。
import { getBlobText, isSha, putBlob } from "./store.ts";

/** 单条载荷超过这个字节数才转存 */
export const PAYLOAD_LIMIT = 64 * 1024;
/** 引用一定以它开头（$blob 放第一个键）：回收时按前缀在库里筛 */
export const PAYLOAD_PREFIX = '{"$blob":"';
const REF_MAX = 4096;
const SUMMARY_KEYS = 24;
const SUMMARY_STR = 128;
/** 摘要累计的 JSON 长度上限：引用总长远低于 REF_MAX，isPayloadRef 一定认得出（否则读路径会把引用壳当原文） */
const SUMMARY_MAX = 1024;
/** 转存的对象存储写入超过这个时长就不等了，这一条照旧存库（不让引擎写入队列被慢存储拖住） */
const OFFLOAD_TIMEOUT_MS = Number(process.env.BLOB_OFFLOAD_TIMEOUT_MS) || 5000;

/** 这一格是不是转存引用（形状严格：前缀 + 64 位 sha + 很短） */
export function isPayloadRef(text: unknown): text is string {
  return typeof text === "string" && text.length < REF_MAX && text.startsWith(PAYLOAD_PREFIX) && isSha(text.slice(PAYLOAD_PREFIX.length, PAYLOAD_PREFIX.length + 64)) && text[PAYLOAD_PREFIX.length + 64] === '"';
}

/** 引用里的 sha；不是引用 null */
export const payloadSha = (text: unknown): string | null => (isPayloadRef(text) ? text.slice(PAYLOAD_PREFIX.length, PAYLOAD_PREFIX.length + 64) : null);

/** 原 JSON 顶层的短标量字段（不含 $ 开头的键） */
function summaryOf(text: string): Record<string, string | number | boolean | null> {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return {};
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const out: Record<string, string | number | boolean | null> = {};
  let used = 0;
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (Object.keys(out).length >= SUMMARY_KEYS) break;
    if (k.startsWith("$") || k.length > 64) continue;
    if (!(x === null || typeof x === "number" || typeof x === "boolean" || (typeof x === "string" && x.length <= SUMMARY_STR))) continue;
    const cost = JSON.stringify(k).length + JSON.stringify(x).length + 2;
    if (used + cost > SUMMARY_MAX) break;
    used += cost;
    out[k] = x as string | number | boolean | null;
  }
  return out;
}

/**
 * 写入前：超过阈值就存进对象存储、返回引用；否则原样返回。
 * 对象存储暂时写不进去或超过 OFFLOAD_TIMEOUT_MS 时原样返回（照旧整条存库）：转存只是给库减负，不能因为它让事件 / 提交 / 结果写不进去。
 */
export async function offloadPayload(workspaceId: string, text: string): Promise<string> {
  if (text.length * 3 <= PAYLOAD_LIMIT || Buffer.byteLength(text) <= PAYLOAD_LIMIT) return text;
  try {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ref = await Promise.race([
      putBlob(workspaceId, text),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`对象存储写入超过 ${OFFLOAD_TIMEOUT_MS}ms`)), OFFLOAD_TIMEOUT_MS);
      }),
    ]).finally(() => clearTimeout(timer));
    const out = JSON.stringify({ $blob: ref.sha, $size: ref.size, ...summaryOf(text) });
    // 兜底：引用必须认得出（摘要已限长，这里只防万一）
    return isPayloadRef(out) ? out : JSON.stringify({ $blob: ref.sha, $size: ref.size });
  } catch (e) {
    console.warn("[blobs] 大载荷转存失败，这一条照旧存库：" + (e instanceof Error ? e.message : String(e)));
    return text;
  }
}

/** 读出后：是引用就取回原文，否则原样返回（null / undefined 原样） */
export async function inflatePayload<T extends string | null | undefined>(workspaceId: string, text: T): Promise<T | string> {
  const sha = payloadSha(text);
  return sha ? getBlobText(workspaceId, sha) : text;
}

/** 一批行的某几列就地还原（行里没有 workspaceId 时用 ws） */
export async function inflateRows<R extends Record<string, any>>(ws: string, rows: R[], ...cols: (keyof R & string)[]): Promise<R[]> {
  for (const r of rows) for (const c of cols) if (isPayloadRef(r[c])) (r as Record<string, unknown>)[c] = await getBlobText(String(r.workspaceId ?? ws), payloadSha(r[c])!);
  return rows;
}
