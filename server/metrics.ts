// Prometheus 指标（审查 E2，docs/DEPLOY.md）：GET /api/metrics，文本格式。
// 只有设置了 METRICS_TOKEN 才开放，并要求 Authorization: Bearer <METRICS_TOKEN>（指标里有容量与错误信息，不对公网开放）。
// 计数器按实例累计（进程重启归零，Prometheus 的 rate() 能处理）；多实例由 Prometheus 按实例分别抓取。
import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { phase } from "./lifecycle";
import { requestLocale } from "./locale";
import { translate } from "../shared/i18n/index.ts";
import { MAX_CONCURRENT_RUNS, totalRunCount } from "./engine/concurrency";

type Labels = Record<string, string>;
const counters = new Map<string, Map<string, number>>();
const gauges = new Map<string, () => number>();
const BUCKETS = [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30];
const histogram = { buckets: BUCKETS.map(() => 0), sum: 0, count: 0 };
// 事件循环延迟（稳定性审查 M24）：monitorEventLoopDelay 的直方图从进程启动一直累计，P99 只升不降——启动时卡过一次就永远高。
// 改成最近 1 分钟的滑动窗口：每 LOOP_WINDOW_MS 记下这一段的 P99 并清零直方图，保留最近 LOOP_WINDOWS 段；
// 指标取这几段与正在累计的当前段 P99 的最大值（偏保守的上界：一分钟里任何一段卡过都看得到，过了一分钟就回落）。
const loop = monitorEventLoopDelay({ resolution: 20 });
loop.enable();
const startedAt = Date.now();
export const LOOP_WINDOW_MS = 10_000;
export const LOOP_WINDOWS = 6;
/** 最近几段的 P99（纳秒），新的在后 */
const loopWindows: number[] = [];
function rotateLoopWindow(): void {
  loopWindows.push(loop.count > 0 ? loop.percentile(99) : 0);
  while (loopWindows.length > LOOP_WINDOWS) loopWindows.shift();
  loop.reset();
}
setInterval(rotateLoopWindow, LOOP_WINDOW_MS).unref();
/** 最近 1 分钟（LOOP_WINDOWS × LOOP_WINDOW_MS）事件循环延迟的 P99，秒（各段 P99 的最大值）；还没有采样时为 0 */
export function eventLoopLagP99Seconds(): number {
  return Math.max(0, ...loopWindows, loop.count > 0 ? loop.percentile(99) : 0) / 1e9;
}
/** 测试用：模拟时间过去 n 段（当前段进窗口、最老的滑出） */
export function _rotateLoopWindowForTests(n = 1): void {
  for (let i = 0; i < n; i++) rotateLoopWindow();
}

const labelText = (l: Labels) => {
  const keys = Object.keys(l).sort();
  return keys.length ? `{${keys.map((k) => `${k}="${String(l[k]).replace(/["\\\n]/g, "_")}"`).join(",")}}` : "";
};

/** 计数器 +1（name 不带 kumi_ 前缀时自动加上） */
export function inc(name: string, labels: Labels = {}, by = 1): void {
  const full = name.startsWith("kumi_") ? name : `kumi_${name}`;
  const series = counters.get(full) ?? new Map<string, number>();
  counters.set(full, series);
  const key = labelText(labels);
  series.set(key, (series.get(key) ?? 0) + by);
}

/** 读计数器当前值（所有标签合计；测试与诊断用） */
export function counterValue(name: string): number {
  const series = counters.get(name.startsWith("kumi_") ? name : `kumi_${name}`);
  let total = 0;
  for (const v of series?.values() ?? []) total += v;
  return total;
}

/** 仪表：取值时现算（例如打开着的事件流数）。 */
export function registerGauge(name: string, read: () => number): void {
  gauges.set(name.startsWith("kumi_") ? name : `kumi_${name}`, read);
}
registerGauge("sse_streams_open", () => 0);

/** 每个 API 请求结束时记一次：按方法与状态码类别计数，耗时进直方图 */
export function countHttp(method: string | undefined, status: number, ms: number): void {
  inc("http_requests_total", { method: String(method || "GET"), status: `${Math.floor(status / 100)}xx` });
  const s = ms / 1000;
  histogram.sum += s;
  histogram.count++;
  BUCKETS.forEach((b, i) => {
    if (s <= b) histogram.buckets[i]++;
  });
}

function render(): string {
  const mem = process.memoryUsage();
  const lines: string[] = [
    `process_uptime_seconds ${((Date.now() - startedAt) / 1000).toFixed(0)}`,
    `process_resident_memory_bytes ${mem.rss}`,
    `nodejs_heap_used_bytes ${mem.heapUsed}`,
    "# HELP nodejs_eventloop_lag_p99_1m_seconds 最近 1 分钟事件循环延迟的 P99（滑动窗口：10 秒一段，取各段 P99 的最大值）",
    "# TYPE nodejs_eventloop_lag_p99_1m_seconds gauge",
    `nodejs_eventloop_lag_p99_1m_seconds ${eventLoopLagP99Seconds().toFixed(4)}`,
    `kumi_runs_in_flight ${totalRunCount()}`,
    `kumi_runs_max ${MAX_CONCURRENT_RUNS}`,
    `kumi_ready ${phase() === "ready" ? 1 : 0}`,
    `kumi_draining ${phase() === "draining" ? 1 : 0}`,
  ];
  for (const [name, read] of gauges) {
    let v = 0;
    try {
      v = read();
    } catch {
      /* 取不到就是 0 */
    }
    lines.push(`${name} ${v}`);
  }
  for (const [name, series] of counters) for (const [l, v] of series) lines.push(`${name}${l} ${v}`);
  BUCKETS.forEach((b, i) => lines.push(`kumi_http_request_duration_seconds_bucket{le="${b}"} ${histogram.buckets[i]}`));
  lines.push(`kumi_http_request_duration_seconds_bucket{le="+Inf"} ${histogram.count}`);
  lines.push(`kumi_http_request_duration_seconds_sum ${histogram.sum.toFixed(3)}`);
  lines.push(`kumi_http_request_duration_seconds_count ${histogram.count}`);
  return lines.join("\n") + "\n";
}

/** 是 /api/metrics 就处理并返回 true。 */
export function handleMetrics(req: IncomingMessage, res: ServerResponse): boolean {
  if ((req.url || "").split("?")[0] !== "/api/metrics" || req.method !== "GET") return false;
  const token = String(process.env.METRICS_TOKEN || "");
  if (!token) {
    res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify({ error: translate(requestLocale(req), "接口不存在") }));
    return true;
  }
  const given = Buffer.from(String(req.headers.authorization || "").replace(/^Bearer\s+/i, ""));
  const want = Buffer.from(token);
  if (given.length !== want.length || !timingSafeEqual(given, want)) {
    res.writeHead(401, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify({ error: translate(requestLocale(req), "需要指标令牌") }));
    return true;
  }
  res.writeHead(200, { "Content-Type": "text/plain; version=0.0.4; charset=utf-8", "Cache-Control": "no-store" });
  res.end(render());
  return true;
}
