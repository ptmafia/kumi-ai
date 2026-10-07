/**
 * 前端请求客户端（F2）：超时、错误体安全解析、幂等 GET 的一次自动重试、401 集中处理、版本头检查；
 * 以及安全的 localStorage 封装。都用假的 fetch / 存储驱动，不依赖浏览器。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { API_MESSAGES, DEFAULT_TIMEOUT_MS, UPLOAD_TIMEOUT_MS, createApiClient, errorMessageFor, readErrorMessage, timeoutFor } from "../src/lib/apiClient.ts";
import { readStorage, removeStorage, writeStorage } from "../src/lib/storage.ts";

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const html = (status: number) => new Response("<html><body>Bad Gateway</body></html>", { status, headers: { "content-type": "text/html" } });

function client(plan: Array<(url: string, init: RequestInit) => Promise<Response>>, extra: Partial<Parameters<typeof createApiClient>[0]> = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const sleeps: number[] = [];
  const unauthorized: string[] = [];
  const versions: (string | null)[] = [];
  const c = createApiClient({
    fetch: (url, init) => {
      calls.push({ url, init });
      const next = plan.shift();
      return next ? next(url, init) : Promise.reject(new Error("计划外的请求"));
    },
    getWorkspaceId: () => "w1",
    sleep: async (ms) => void sleeps.push(ms),
    onUnauthorized: (p) => unauthorized.push(p),
    onVersion: (v) => versions.push(v),
    ...extra,
  });
  return { c, calls, sleeps, unauthorized, versions };
}

test("api：成功时返回 JSON，带上工作空间头与 Content-Type", async () => {
  const h = client([async () => json({ a: 1 })]);
  assert.deepEqual(await h.c.request("/x"), { a: 1 });
  assert.equal(h.calls[0].url, "/api/x");
  const headers = h.calls[0].init.headers as Record<string, string>;
  assert.equal(headers["x-workspace-id"], "w1");
  assert.equal(headers["Content-Type"], "application/json");
});

test("api：错误体是 JSON 时用服务端给的 error，带 status", async () => {
  const h = client([async () => json({ error: "名字重复" }, 409)]);
  await assert.rejects(h.c.request("/x", { method: "POST" }), (e: any) => e.message === "名字重复" && e.status === 409);
});

test("api：代理返回 HTML 的 502/503 页面不再报 Unexpected token，换成按状态码的中文说明", async () => {
  const h = client([async () => html(502), async () => html(503)], {});
  await assert.rejects(h.c.request("/x", { method: "POST" }), (e: any) => e.message === API_MESSAGES.unavailable && e.status === 502);
  const h2 = client([async () => html(429)]);
  await assert.rejects(h2.c.request("/x", { method: "POST" }), (e: any) => e.message === API_MESSAGES.tooMany && e.status === 429);
});

test("errorMessageFor：5xx → 服务暂时不可用；429 → 太频繁；其余 → 通用失败（带状态码）", () => {
  assert.equal(errorMessageFor(500), API_MESSAGES.unavailable);
  assert.equal(errorMessageFor(504), API_MESSAGES.unavailable);
  assert.equal(errorMessageFor(429), API_MESSAGES.tooMany);
  assert.match(errorMessageFor(418), /418/);
});

test("readErrorMessage：JSON 但没有 error 字段、或 JSON 解析失败，都退回按状态码的说明", async () => {
  assert.equal(await readErrorMessage(json({}, 500)), API_MESSAGES.unavailable);
  assert.equal(await readErrorMessage(new Response("{oops", { status: 503, headers: { "content-type": "application/json" } })), API_MESSAGES.unavailable);
  assert.equal(await readErrorMessage(json({ error: "具体原因" }, 400)), "具体原因");
});

test("api：成功响应却不是 JSON（例如被代理换成 HTML），报一条可读的错误；空响应体返回 undefined", async () => {
  const h = client([async () => new Response("<html>", { status: 200, headers: { "content-type": "text/html" } }), async () => new Response(null, { status: 204 })]);
  await assert.rejects(h.c.request("/x", { method: "POST" }), (e: any) => e.message === API_MESSAGES.badResponse);
  assert.equal(await h.c.request("/y", { method: "POST" }), undefined);
});

test("api：超时 → 没有 status 的错误，中文说明，标记 timeout", async () => {
  const h = client([
    (_u, init) =>
      new Promise((_, reject) => {
        init.signal!.addEventListener("abort", () => reject(init.signal!.reason));
      }),
  ]);
  await assert.rejects(h.c.request("/slow", { method: "POST", timeoutMs: 20 }), (e: any) => e.status === undefined && e.timeout === true && e.message === API_MESSAGES.timeout);
});

test("api：调用方自己的 signal 取消时原样抛出 AbortError，不当成超时，也不重试", async () => {
  const ac = new AbortController();
  const h = client([
    (_u, init) =>
      new Promise((_, reject) => {
        init.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        ac.abort();
      }),
  ]);
  await assert.rejects(h.c.request("/x", { signal: ac.signal }), (e: any) => e.name === "AbortError" && !e.timeout);
  assert.equal(h.calls.length, 1);
});

test("timeoutFor：普通请求 30 秒；大请求体（上传）默认更长；也可以逐次覆盖", () => {
  assert.equal(timeoutFor({}), DEFAULT_TIMEOUT_MS);
  assert.equal(DEFAULT_TIMEOUT_MS, 30_000);
  assert.equal(timeoutFor({ method: "POST", body: "x".repeat(2 * 1024 * 1024) }), UPLOAD_TIMEOUT_MS);
  assert.ok(UPLOAD_TIMEOUT_MS >= 120_000);
  assert.equal(timeoutFor({ timeoutMs: 1234 }), 1234);
});

test("api：GET 遇到 502/503/504 或网络错误自动重试一次（小退避）；第二次仍失败才报错", async () => {
  const h = client([async () => html(503), async () => json({ ok: 1 })]);
  assert.deepEqual(await h.c.request("/x"), { ok: 1 });
  assert.equal(h.calls.length, 2);
  assert.equal(h.sleeps.length, 1);
  assert.ok(h.sleeps[0] > 0 && h.sleeps[0] <= 1000);

  const n = client([() => Promise.reject(new TypeError("Failed to fetch")), () => Promise.reject(new TypeError("Failed to fetch"))]);
  await assert.rejects(n.c.request("/x"), (e: any) => e.status === undefined && e.message === API_MESSAGES.network);
  assert.equal(n.calls.length, 2);
});

test("api：非 GET、或 500 / 4xx 不自动重试", async () => {
  const post = client([async () => html(503)]);
  await assert.rejects(post.c.request("/x", { method: "POST" }));
  assert.equal(post.calls.length, 1);
  const s500 = client([async () => json({ error: "坏了" }, 500)]);
  await assert.rejects(s500.c.request("/x"));
  assert.equal(s500.calls.length, 1);
});

test("api：401 通知 onUnauthorized（登录接口自己的 401 不算），错误照常抛出", async () => {
  const h = client([async () => json({ error: "请先登录" }, 401), async () => json({ error: "邮箱或密码不正确" }, 401)]);
  await assert.rejects(h.c.request("/sessions"), (e: any) => e.status === 401);
  await assert.rejects(h.c.request("/auth/login", { method: "POST" }), (e: any) => e.status === 401);
  assert.deepEqual(h.unauthorized, ["/sessions"]);
});

test("api：每个响应的 x-app-version 交给 onVersion（成功、失败都算）", async () => {
  const h = client([async () => json({}, 200, { "x-app-version": "v2" }), async () => json({ error: "x" }, 400, { "x-app-version": "v2" }), async () => json({})]);
  await h.c.request("/a");
  await assert.rejects(h.c.request("/b", { method: "POST" }));
  await h.c.request("/c");
  assert.deepEqual(h.versions, ["v2", "v2", null]);
});

test("fetchRaw：同样的头、超时与 401 / 版本处理，但把 Response 原样交回（下载 blob 用）", async () => {
  const h = client([async () => new Response("blob", { status: 200, headers: { "x-app-version": "v3" } }), async () => json({ error: "请先登录" }, 401)]);
  const r = await h.c.fetchRaw("/assets/a/file");
  assert.equal(await r.text(), "blob");
  assert.equal((h.calls[0].init.headers as Record<string, string>)["x-workspace-id"], "w1");
  assert.deepEqual(h.versions, ["v3"]);
  const r2 = await h.c.fetchRaw("/assets/a/file");
  assert.equal(r2.status, 401);
  assert.deepEqual(h.unauthorized, ["/assets/a/file"]);
});

test("safe storage：没有 localStorage（Node、被禁用）时读到 null、写入静默忽略；getItem 抛错也不外抛", () => {
  const g = globalThis as any;
  const saved = g.localStorage;
  try {
    delete g.localStorage;
    assert.equal(readStorage("k"), null);
    writeStorage("k", "v");
    removeStorage("k");
    g.localStorage = {
      getItem() {
        throw new Error("SecurityError");
      },
      setItem() {
        throw new Error("QuotaExceededError");
      },
      removeItem() {
        throw new Error("SecurityError");
      },
    };
    assert.equal(readStorage("k"), null);
    writeStorage("k", "v");
    removeStorage("k");
    const m = new Map<string, string>();
    g.localStorage = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
    writeStorage("k", "v");
    assert.equal(readStorage("k"), "v");
    removeStorage("k");
    assert.equal(readStorage("k"), null);
  } finally {
    if (saved === undefined) delete g.localStorage;
    else g.localStorage = saved;
  }
});

test("appEvents：订阅、派发、取消订阅；某个监听抛错不影响其他监听", async () => {
  const { onAppEvent, emitAppEvent } = await import("../src/lib/appEvents.ts");
  const got: string[] = [];
  const errors = console.error;
  console.error = () => {};
  try {
    const off1 = onAppEvent("newVersion", () => {
      throw new Error("坏监听");
    });
    const off2 = onAppEvent("newVersion", (v) => got.push(v));
    emitAppEvent("newVersion", "v2");
    off2();
    emitAppEvent("newVersion", "v3");
    off1();
    assert.deepEqual(got, ["v2"]);
  } finally {
    console.error = errors;
  }
});

test("api：非幂等请求遇到 Studio 自己的 503 + Retry-After（实例排空 / 启动中，请求没有被执行）自动重试一次；代理的 503 不重试", async () => {
  const h = client([async () => json({ error: "服务正在升级，请稍后重试" }, 503, { "retry-after": "2" }), async () => json({ runId: "r1" }, 201)]);
  assert.deepEqual(await h.c.request("/sessions/s/runs", { method: "POST", body: "{}" }), { runId: "r1" });
  assert.equal(h.calls.length, 2);
  assert.equal(h.sleeps[0], 2000);
  const proxy = client([async () => html(503)]);
  await assert.rejects(proxy.c.request("/x", { method: "POST" }), (e: any) => e.status === 503);
  assert.equal(proxy.calls.length, 1, "没有 Retry-After 的 503 不知道请求有没有被执行，不重试");
});
