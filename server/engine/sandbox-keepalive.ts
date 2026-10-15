// 执行服务的续期（/env/keepalive，docs/SANDBOX.md）：预览开着时页面每分钟心跳一次，服务端用它让会话沙箱的容器保持活动。
//
// 为什么不用「打开沙箱 + 读一个文件」当心跳（2026-10-15 稳定性 P1-2）：/env/open 会在容器里 mkdir，执行器收到任何
// 命令 / 文件请求都会先 start 容器——容器被回收后，每次心跳都拉起一个空容器；而且续不续得住取决于执行器有没有把空闲回收
// 时长设上（旧执行器设置失败被吞掉，实测约 2 分钟就回收）。/env/keepalive 只续期：容器在跑回 alive，不在回 gone，不新建。
//
// 旧执行器（还没重新部署）没有这条路径：回 404（未知路径 / envId 不存在）、405 或 501。按执行服务地址记住「不支持」
// KEEPALIVE_RECHECK_MS（重新部署后最多这么久就会用上新接口），调用方退回旧的只读探测。网络错误、5xx 抛出（调用方按「暂时连不上」处理）。
import { log } from "../log";
import { readLimited, safeFetch } from "../network";

export type KeepaliveResult = "alive" | "gone" | "unsupported";

/** 「不支持」记多久：之后再试一次新接口（执行器可能已经重新部署） */
export const KEEPALIVE_RECHECK_MS = 10 * 60_000;
const unsupportedUntil = new Map<string, number>();
const warned = new Set<string>();

/** 测试用：清掉「不支持」的记忆 */
export function resetKeepaliveCache(): void {
  unsupportedUntil.clear();
  warned.clear();
}

const hostOf = (baseUrl: string) => {
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
};

export async function keepaliveSandbox(o: { baseUrl: string; token?: string; key: string; signal?: AbortSignal }): Promise<KeepaliveResult> {
  const until = unsupportedUntil.get(o.baseUrl);
  if (until && until > Date.now()) return "unsupported";
  const r = await safeFetch(new URL("/env/keepalive", o.baseUrl), {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(o.token ? { Authorization: `Bearer ${o.token}` } : {}) },
    body: JSON.stringify({ key: o.key }),
    signal: o.signal,
    timeoutMs: 15_000,
  });
  const text = await readLimited(r, 64 * 1024).catch(() => "");
  if (r.status === 404 || r.status === 405 || r.status === 501) {
    unsupportedUntil.set(o.baseUrl, Date.now() + KEEPALIVE_RECHECK_MS);
    if (unsupportedUntil.size > 100) unsupportedUntil.delete(unsupportedUntil.keys().next().value!);
    if (!warned.has(o.baseUrl)) {
      warned.add(o.baseUrl);
      log.warn("执行服务不支持续期（/env/keepalive），预览心跳退回旧探测；重新部署 sandbox/cloudflare-executor 后恢复", { host: hostOf(o.baseUrl), status: r.status });
    }
    return "unsupported";
  }
  if (!r.ok) throw Object.assign(new Error(`执行服务续期失败（HTTP ${r.status}）`), { status: r.status === 401 ? 401 : 502 });
  let body: { status?: string } = {};
  try {
    body = JSON.parse(text || "{}");
  } catch {
    throw Object.assign(new Error("执行服务续期返回了无法识别的结果"), { status: 502 });
  }
  if (body.status === "alive" || body.status === "gone") return body.status;
  throw Object.assign(new Error("执行服务续期返回了无法识别的结果"), { status: 502 });
}
