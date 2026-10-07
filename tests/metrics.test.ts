/** 指标（审查 E2）：/api/metrics 输出 Prometheus 文本；没配 METRICS_TOKEN 时不开放，配了要带 Bearer。 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

const m = await import("../server/metrics");
const server = http.createServer((req, res) => {
  if (!m.handleMetrics(req, res)) res.writeHead(404).end();
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(server.address() as any).port}`;
after(() => server.close());

test("没配 METRICS_TOKEN：404（不暴露）", async () => {
  delete process.env.METRICS_TOKEN;
  assert.equal((await fetch(`${base}/api/metrics`)).status, 404);
});

test("配了令牌：不带或带错 401；带对返回计数器、仪表与直方图", async () => {
  process.env.METRICS_TOKEN = "metrics-secret";
  assert.equal((await fetch(`${base}/api/metrics`)).status, 401);
  assert.equal((await fetch(`${base}/api/metrics`, { headers: { authorization: "Bearer nope" } })).status, 401);
  m.countHttp("GET", 200, 12);
  m.countHttp("POST", 503, 3000);
  m.inc("runs_finished_total", { status: "completed" });
  m.inc("runs_rejected_total", { reason: "workspace_limit" });
  const r = await fetch(`${base}/api/metrics`, { headers: { authorization: "Bearer metrics-secret" } });
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type")!, /text\/plain/);
  const text = await r.text();
  for (const name of ["process_uptime_seconds", "process_resident_memory_bytes", "nodejs_eventloop_lag_p99_seconds", "studio_runs_in_flight", "studio_runs_max", "studio_sse_streams_open", "studio_ready"])
    assert.match(text, new RegExp(`^${name} `, "m"), name);
  assert.match(text, /^studio_http_requests_total\{method="POST",status="5xx"\} 1$/m);
  assert.match(text, /^studio_http_request_duration_seconds_bucket\{le="0\.05"\} \d+$/m);
  assert.match(text, /^studio_runs_finished_total\{status="completed"\} 1$/m);
  assert.match(text, /^studio_runs_rejected_total\{reason="workspace_limit"\} 1$/m);
  delete process.env.METRICS_TOKEN;
});
