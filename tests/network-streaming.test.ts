/**
 * safeFetch 的流式模式（B1/B2）：LLM / MCP 长连接不能被"整次请求 60s 总时限"截断，
 * 只限制连接到响应头的时间 + 相邻两块数据之间的空闲时间；调用方中止仍然立即生效。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { safeFetch, llmFetch, validateUrl, _setDnsLookupForTests } from "../server/network";

let server: Server;
let base = "";
before(async () => {
  server = createServer((req, res) => {
    const u = new URL(req.url!, "http://x");
    if (u.pathname === "/slow") {
      // 每 interval ms 吐一块，共 n 块
      const n = Number(u.searchParams.get("n")), interval = Number(u.searchParams.get("interval"));
      res.writeHead(200, { "content-type": "text/plain" });
      let i = 0;
      const t = setInterval(() => {
        res.write(`chunk${i}\n`);
        if (++i >= n) {
          clearInterval(t);
          res.end();
        }
      }, interval);
      res.on("close", () => clearInterval(t));
      return;
    }
    if (u.pathname === "/stall") {
      res.writeHead(200, { "content-type": "text/plain" });
      res.write("first\n");
      return; // 之后再也不发
    }
    if (u.pathname === "/echo-size") {
      let size = 0;
      req.on("data", (c) => (size += c.length));
      req.on("end", () => res.end(String(size)));
      return;
    }
    res.end("ok");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = "http://127.0.0.1:" + (server.address() as any).port;
});
after(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
});

test("流式模式：慢速吐数据总时长超过旧的总时限也能完整读完", async () => {
  const started = Date.now();
  const res = await safeFetch(`${base}/slow?n=6&interval=300`, { timeoutMs: 1000, idleTimeoutMs: 1000 });
  const text = await res.text();
  assert.equal(text.split("\n").filter(Boolean).length, 6);
  assert.ok(Date.now() - started > 1500, "总时长应超过 timeoutMs（证明没有总时限）");
});

test("非流式模式仍有总时限：同样的慢速响应会被截断", async () => {
  const res = await safeFetch(`${base}/slow?n=6&interval=300`, { timeoutMs: 1000 }).catch((e) => e);
  const err = res instanceof Response ? await res.text().catch((e) => e) : res;
  assert.ok(err instanceof Error, "应被总时限中止");
});

test("流式模式：响应流空闲超过 idleTimeoutMs 会被中止", async () => {
  const started = Date.now();
  const res = await safeFetch(`${base}/stall`, { timeoutMs: 5000, idleTimeoutMs: 400 });
  await assert.rejects(res.text());
  const spent = Date.now() - started;
  assert.ok(spent < 3000, `应在空闲时限附近中止，实际 ${spent}ms`);
});

test("流式模式：调用方 signal 中止立即生效", async () => {
  const ctrl = new AbortController();
  const res = await safeFetch(`${base}/stall`, { timeoutMs: 5000, idleTimeoutMs: 10_000, signal: ctrl.signal });
  const started = Date.now();
  setTimeout(() => ctrl.abort(), 100);
  await assert.rejects(res.text());
  assert.ok(Date.now() - started < 2000);
});

test("请求正文默认上限 2MB，可按调用放宽", async () => {
  const big = "x".repeat(3 * 1024 * 1024);
  await assert.rejects(safeFetch(`${base}/echo-size`, { method: "POST", body: big }), /请求正文过大/);
  const res = await safeFetch(`${base}/echo-size`, { method: "POST", body: big, maxBodyBytes: 32 * 1024 * 1024 });
  assert.equal(await res.text(), String(big.length));
});

test("llmFetch：没有总时限、空闲时限取自 LLM_IDLE_TIMEOUT_MS、正文上限 32MB", async () => {
  process.env.LLM_IDLE_TIMEOUT_MS = "400";
  process.env.LLM_CONNECT_TIMEOUT_MS = "1000";
  try {
    const slow = await llmFetch(`${base}/slow?n=6&interval=250`);
    assert.equal((await slow.text()).split("\n").filter(Boolean).length, 6);
    const stall = await llmFetch(`${base}/stall`);
    const started = Date.now();
    await assert.rejects(stall.text());
    assert.ok(Date.now() - started < 3000);
    const big = "y".repeat(5 * 1024 * 1024);
    const res = await llmFetch(`${base}/echo-size`, { method: "POST", body: big });
    assert.equal(await res.text(), String(big.length));
  } finally {
    delete process.env.LLM_IDLE_TIMEOUT_MS;
    delete process.env.LLM_CONNECT_TIMEOUT_MS;
  }
});

test("validateUrl：DNS 解析卡住会在时限内报错", async () => {
  process.env.DNS_LOOKUP_TIMEOUT_MS = "300";
  _setDnsLookupForTests(() => new Promise(() => {}));
  try {
    const started = Date.now();
    await assert.rejects(validateUrl("https://stuck.example.com/"), /解析服务地址超时/);
    assert.ok(Date.now() - started < 2000);
  } finally {
    _setDnsLookupForTests(undefined);
    delete process.env.DNS_LOOKUP_TIMEOUT_MS;
  }
});
