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
  for (const name of ["process_uptime_seconds", "process_resident_memory_bytes", "nodejs_eventloop_lag_p99_1m_seconds", "kumi_runs_in_flight", "kumi_runs_max", "kumi_sse_streams_open", "kumi_ready"])
    assert.match(text, new RegExp(`^${name} `, "m"), name);
  assert.match(text, /^kumi_http_requests_total\{method="POST",status="5xx"\} 1$/m);
  assert.match(text, /^kumi_http_request_duration_seconds_bucket\{le="0\.05"\} \d+$/m);
  assert.match(text, /^kumi_runs_finished_total\{status="completed"\} 1$/m);
  assert.match(text, /^kumi_runs_rejected_total\{reason="workspace_limit"\} 1$/m);
  delete process.env.METRICS_TOKEN;
});

test("稳定性审查 M24：事件循环延迟 P99 是最近 1 分钟的滑动窗口，卡顿过去后会降回来（不是从进程启动累计）", async () => {
  const busy = (ms: number) => {
    const end = Date.now() + ms;
    while (Date.now() < end);
  };
  m._rotateLoopWindowForTests(m.LOOP_WINDOWS + 1);
  // 卡住事件循环 300ms：这一段的 P99 明显变高
  for (let i = 0; i < 3; i++) {
    busy(300);
    await new Promise((r) => setTimeout(r, 40));
  }
  const during = m.eventLoopLagP99Seconds();
  assert.ok(during >= 0.1, `卡顿期间 P99 应升高：${during}`);
  // 之后一分钟都正常：滑出窗口后 P99 回落
  m._rotateLoopWindowForTests(m.LOOP_WINDOWS + 1);
  await new Promise((r) => setTimeout(r, 100));
  const after1m = m.eventLoopLagP99Seconds();
  assert.ok(after1m < 0.1, `卡顿滑出窗口后 P99 应回落：${after1m}`);
  process.env.METRICS_TOKEN = "metrics-secret";
  const text = await (await fetch(`${base}/api/metrics`, { headers: { authorization: "Bearer metrics-secret" } })).text();
  delete process.env.METRICS_TOKEN;
  assert.match(text, /^# HELP nodejs_eventloop_lag_p99_1m_seconds .+$/m);
  assert.doesNotMatch(text, /^nodejs_eventloop_lag_p99_seconds /m, "旧的累计指标名不再输出");
});
