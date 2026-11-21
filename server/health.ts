// 健康检查（负载均衡 / Kubernetes 探针，docs/DEPLOY.md）。不鉴权、不过 CSRF、不碰业务数据，响应里没有密钥。
//   GET /api/livez   存活：进程与事件循环在响应就 200。不查数据库——数据库抖动不该让所有实例被重启。
//   GET /api/readyz  就绪：初始化完成、没在排空、数据库 1.5 秒内能 SELECT 1、（生产）前端产物在。否则 503 + 原因。
// 另外提供版本号（前端构建写下的 dist/client/version.json），API 响应头 x-app-version 用它，前端据此提示刷新。
import { existsSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { getDataSource } from "./db/data-source.ts";
import { phase } from "./lifecycle";
import { INSTANCE_ID, workerAlive } from "./engine/instance";
import { MAX_CONCURRENT_RUNS, totalRunCount } from "./engine/concurrency";

let clientDir: string | undefined;
let version: string | undefined;
let dbPing: (() => Promise<unknown>) | undefined;
let lastDbOkAt = 0;
const DB_DOWN_AFTER_MS = 30_000;
export const _resetDbHealthForTests = () => (lastDbOkAt = 0);

/** 生产模式传 dist/client 的绝对路径（就绪检查确认前端产物在、读版本号）；开发模式不传。 */
export function configureHealth(o: { clientDir?: string }): void {
  clientDir = o.clientDir;
  version = undefined;
}
export const _setClientDirForTests = (dir: string) => configureHealth({ clientDir: dir });
export const _setDbPingForTests = (fn: (() => Promise<unknown>) | undefined) => (dbPing = fn);

/** 当前版本：前端构建写下的 version.json；读不到（开发模式）为 "dev"。 */
export function appVersion(): string {
  if (version) return version;
  let v = "dev";
  try {
    if (clientDir) v = String(JSON.parse(readFileSync(join(clientDir, "version.json"), "utf8")).version || "dev");
  } catch {
    /* 没有就是 dev */
  }
  version = v;
  return v;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p, new Promise<T>((_, reject) => (timer = setTimeout(() => reject(new Error("timeout")), ms)))]).finally(() => clearTimeout(timer));
}

async function readiness(): Promise<{ ok: boolean; status: string }> {
  const p = phase();
  if (p !== "ready") return { ok: false, status: p };
  if (clientDir && !existsSync(join(clientDir, "index.html"))) return { ok: false, status: "client_missing" };
  // 数据库要**持续**不可用（DB_DOWN_AFTER_MS 内一次成功都没有）才判不就绪：一次慢查询 / 短暂抖动就让所有实例
  // 同时被负载均衡摘掉，静态页面、事件流续传、审批也会跟着全部失败（终审 I2）
  try {
    await withTimeout(dbPing ? dbPing() : getDataSource().query("SELECT 1"), 1000);
    lastDbOkAt = Date.now();
  } catch {
    if (Date.now() - lastDbOkAt > DB_DOWN_AFTER_MS) return { ok: false, status: "db_down" };
  }
  return { ok: true, status: "ready" };
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

/** 是健康检查路径就处理并返回 true。 */
export function handleHealth(req: IncomingMessage, res: ServerResponse): boolean {
  const path = (req.url || "").split("?")[0];
  if (req.method !== "GET" && req.method !== "HEAD") return false;
  if (path === "/api/livez") {
    json(res, 200, { status: "alive" });
    return true;
  }
  if (path === "/api/readyz") {
    void readiness().then(
      // noWorker：按角色部署时这个节点没有 worker 角色、最近一分钟没有任何 worker 心跳（排进队列的运行、重计算任务没人做）。只是提示，不改就绪状态
      (r) => json(res, r.ok ? 200 : 503, { status: r.status, instanceId: INSTANCE_ID, version: appVersion(), runsInFlight: totalRunCount(), maxRuns: MAX_CONCURRENT_RUNS, ...(workerAlive() ? {} : { noWorker: true }) }),
      () => json(res, 503, { status: "error" }),
    );
    return true;
  }
  return false;
}
