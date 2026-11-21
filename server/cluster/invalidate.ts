// 跨节点的缓存失效通道（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §13 原则 ④）：进程内缓存只做加速，写入方经这里通知所有节点「某键失效」。
//   - invalidate(channel, key)：先同步跑本进程登记的处理函数（与原来「只清本机」时序完全一样），再广播给别的节点；
//   - onInvalidate(channel, fn)：登记处理函数（模块加载时）。fn(null) = 这个通道的全部都要清（通道断过线、可能漏了通知）。
//   - pg：广播用 NOTIFY（kumi_invalidate 一个频道，载荷 JSON { n: 发送节点, c: 通道, k: 键 }），
//     每个节点一条单独的长连接 LISTEN（startInvalidationListener，server/index.ts 启动时开）；断线自动重连，重连后按 null 清一遍。
//     自己发的通知不再处理（本进程已经同步清过）。在事务里调用时，广播推迟到事务提交之后（回滚就不广播），
//     提交时本进程再清一次（事务进行中别的请求可能又把旧值读进了缓存）。
//   - sqlite：只能单机，只跑本进程的。
// 各缓存另有短 TTL 兜底，通道短暂不通也只是晚一点看到新值。
import { randomUUID } from "node:crypto";
import { log } from "../log";

type Handler = (key: string | null) => void;

const PG_CHANNEL = "kumi_invalidate";
/** NOTIFY 载荷上限 8000 字节；键都很短，超长的退化成「整个通道清掉」 */
const MAX_KEY = 1000;
const NODE = randomUUID();
const handlers = new Map<string, Set<Handler>>();

/** 登记某个通道的失效处理（模块加载时调用）；返回取消函数 */
export function onInvalidate(channel: string, fn: Handler): () => void {
  (handlers.get(channel) ?? handlers.set(channel, new Set()).get(channel)!).add(fn);
  return () => void handlers.get(channel)?.delete(fn);
}

function runLocal(channel: string, key: string | null): void {
  for (const fn of handlers.get(channel) ?? [])
    try {
      fn(key);
    } catch (e) {
      log.warn("缓存失效处理出错", { channel, err: e });
    }
}

async function isPg(): Promise<boolean> {
  try {
    const { getDataSource } = await import("../db/data-source.ts");
    return getDataSource().options.type === "postgres";
  } catch {
    return false; // 数据库还没初始化（测试里单独用缓存模块）：只有本进程
  }
}

async function broadcast(channel: string, key: string | null): Promise<void> {
  const { getDataSource } = await import("../db/data-source.ts");
  const k = key !== null && key.length <= MAX_KEY ? key : null;
  await getDataSource().query("SELECT pg_notify($1, $2)", [PG_CHANNEL, JSON.stringify({ n: NODE, c: channel, k })]);
}

/**
 * 某键失效：本进程立即清（同步），别的节点经广播清。返回的 Promise 在广播发出后落定（不抛错，发不出去只记日志——各缓存有 TTL 兜底）。
 * 在事务里调用时立即落定、广播排到事务落定之后（不要在事务里等它）。key = null 表示整个通道。
 */
export async function invalidate(channel: string, key: string | null): Promise<void> {
  runLocal(channel, key);
  if (!(await isPg())) return;
  const { afterCommit } = await import("../db/data-source.ts");
  let sent: Promise<void> | undefined;
  let inline = true;
  afterCommit(() => {
    // 在事务里：提交后本进程再清一次（事务进行中可能又把旧值读进了缓存）
    if (!inline) runLocal(channel, key);
    sent = broadcast(channel, key).catch((e) => log.warn("缓存失效广播失败（别的节点按缓存时限过期）", { channel, err: e }));
  });
  inline = false;
  // 不在事务里时 afterTx 同步执行，这里等广播发出；在事务里则不等（广播排在事务落定之后）
  if (sent) await sent;
}

// ---------------------------------------------------------------- 监听（pg）

type PgClient = import("pg").Client;
let client: PgClient | null = null;
let stopped = false;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let connectedOnce = false;

function onMessage(payload: string | undefined): void {
  let m: { n?: string; c?: string; k?: string | null };
  try {
    m = JSON.parse(payload ?? "") as typeof m;
  } catch {
    return;
  }
  if (!m || m.n === NODE || typeof m.c !== "string") return;
  runLocal(m.c, typeof m.k === "string" ? m.k : null);
}

/** 断过线：可能漏了通知，所有通道清一遍 */
function clearAll(): void {
  for (const channel of handlers.keys()) runLocal(channel, null);
}

async function connect(url: string, attempt: number): Promise<void> {
  const { default: pg } = await import("pg");
  const c = new pg.Client({ connectionString: url, keepAlive: true });
  let retried = false;
  const retry = () => {
    // error 与 end 可能先后都来：每个连接只重连一次
    if (retried) return;
    retried = true;
    // 连不上 / 断过：之后连上时要把缓存清一遍（这段时间的通知可能漏了）
    connectedOnce = true;
    if (client === c) client = null;
    c.removeAllListeners();
    c.on("error", () => undefined); // 已经放弃的连接上再来的错误不能变成未捕获异常
    void c.end().catch(() => undefined);
    if (stopped) return;
    const wait = Math.min(30_000, 500 * 2 ** Math.min(attempt, 6));
    retryTimer = setTimeout(() => void connect(url, attempt + 1).catch(() => undefined), wait);
    retryTimer.unref?.();
  };
  try {
    await c.connect();
    c.on("notification", (n) => n.channel === PG_CHANNEL && onMessage(n.payload));
    c.on("error", (e) => {
      log.warn("缓存失效通道断开，正在重连", { err: e });
      retry();
    });
    c.on("end", () => {
      if (!stopped && client === c) retry();
    });
    await c.query(`LISTEN ${PG_CHANNEL}`);
    if (stopped) {
      await c.end().catch(() => undefined);
      return;
    }
    client = c;
    attempt = 0;
    if (connectedOnce) {
      log.info("缓存失效通道已重连，清掉本节点的缓存");
      clearAll();
    }
    connectedOnce = true;
  } catch (e) {
    log.warn("缓存失效通道连不上，稍后重试（缓存按时限过期）", { err: e });
    retry();
    throw e;
  }
}

/** 开始监听（pg 才有；sqlite 什么都不做）。第一次连接失败不挡启动：后台重试，期间各缓存按 TTL 过期 */
export async function startInvalidationListener(): Promise<void> {
  if (!(await isPg()) || client) return;
  stopped = false;
  const { resolveDbConfig } = await import("../db/config.ts");
  const cfg = resolveDbConfig();
  if (cfg.type !== "postgres") return;
  await connect(cfg.url, 0).catch(() => undefined);
}

/** 停止监听（停机时关库之前） */
export async function stopInvalidationListener(): Promise<void> {
  stopped = true;
  if (retryTimer) clearTimeout(retryTimer);
  const c = client;
  client = null;
  if (c) {
    c.removeAllListeners();
    c.on("error", () => undefined);
    await c.end().catch(() => undefined);
  }
}

/** 测试用：模拟收到别的节点的通知 / 断线重连 */
export const _receiveForTests = (payload: string): void => onMessage(payload);
export const _reconnectedForTests = (): void => clearAll();
export const _nodeTokenForTests = (): string => NODE;
