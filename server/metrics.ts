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
const loop = monitorEventLoopDelay({ resolution: 20 });
loop.enable();
const startedAt = Date.now();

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
    `nodejs_eventloop_lag_p99_seconds ${(loop.percentile(99) / 1e9).toFixed(4)}`,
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
