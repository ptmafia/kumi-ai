/**
 * 本地开发用执行服务（sandbox/local-executor/server.mjs）的 /env/* 有状态协议（spec Phase 9）。
 * 直接在进程内起服务（listen 127.0.0.1:0），走真实 HTTP。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";

const { createLocalExecutor } = (await import("../sandbox/local-executor/server.mjs")) as {
  createLocalExecutor: (o: { rootDir: string; authToken?: string; idleMs?: number }) => Server;
};

const rootDir = mkdtempSync(join(tmpdir(), "kumi-local-exec-"));
const server = createLocalExecutor({ rootDir, authToken: "t0k" });
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const port = (server.address() as { port: number }).port;
const base = `http://127.0.0.1:${port}`;
test.after(() => new Promise<void>((r) => server.close(() => r())));

async function call(path: string, body: unknown, token = "t0k") {
  const r = await fetch(base + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  return { status: r.status, body: (await r.json()) as any };
}

test("/env：open → write → read → exec → list → remove → close 走完一遍", async () => {
  const opened = await call("/env/open", { key: "ws1/sess1" });
  assert.equal(opened.status, 200);
  const envId = opened.body.envId as string;
  assert.ok(envId);
  assert.equal(typeof opened.body.cwd, "string");

  // 同 key 复用同一个 env
  const again = await call("/env/open", { key: "ws1/sess1" });
  assert.equal(again.body.envId, envId);

  const w = await call("/env/fs", { envId, op: "write", path: "notes/a.txt", content: "你好\n第二行\n" });
  assert.equal(w.status, 200);
  assert.equal(w.body.ok, true);

  const r = await call("/env/fs", { envId, op: "read", path: "notes/a.txt" });
  assert.deepEqual(r.body, { ok: true, value: "你好\n第二行\n" });

  const lines = await call("/env/fs", { envId, op: "readLines", path: "notes/a.txt", maxLines: 1 });
  assert.deepEqual(lines.body, { ok: true, value: ["你好"] });

  const ex = await call("/env/exec", { envId, command: "cat notes/a.txt; echo oops 1>&2; exit 3" });
  assert.equal(ex.status, 200);
  assert.equal(ex.body.ok, true);
  assert.equal(ex.body.value.exitCode, 3);
  assert.equal(ex.body.value.stdout, "你好\n第二行\n");
  assert.equal(ex.body.value.stderr, "oops\n");
  assert.equal(ex.body.value.truncated, false);

  const ls = await call("/env/fs", { envId, op: "list", path: "notes" });
  assert.equal(ls.body.ok, true);
  assert.equal(ls.body.value.length, 1);
  assert.equal(ls.body.value[0].name, "a.txt");
  assert.equal(ls.body.value[0].kind, "file");
  assert.equal(ls.body.value[0].size, Buffer.byteLength("你好\n第二行\n"));

  const info = await call("/env/fs", { envId, op: "info", path: "notes" });
  assert.equal(info.body.value.kind, "directory");

  assert.deepEqual((await call("/env/fs", { envId, op: "exists", path: "notes/a.txt" })).body, { ok: true, value: true });
  const rm = await call("/env/fs", { envId, op: "remove", path: "notes", recursive: true });
  assert.equal(rm.body.ok, true);
  assert.deepEqual((await call("/env/fs", { envId, op: "exists", path: "notes/a.txt" })).body, { ok: true, value: false });

  const closed = await call("/env/close", { envId });
  assert.equal(closed.status, 200);
  // 关闭后 envId 失效
  assert.equal((await call("/env/fs", { envId, op: "exists", path: "x" })).status, 404);
});

test("/env/fs：读不存在的文件返回 ok:false + not_found；越出根目录返回 permission_denied", async () => {
  const { envId } = (await call("/env/open", { key: "ws1/sess2" })).body;
  const missing = await call("/env/fs", { envId, op: "read", path: "nope.txt" });
  assert.equal(missing.status, 200);
  assert.equal(missing.body.ok, false);
  assert.equal(missing.body.error.code, "not_found");
  const escape = await call("/env/fs", { envId, op: "read", path: "../../etc/passwd" });
  assert.equal(escape.body.ok, false);
  assert.equal(escape.body.error.code, "permission_denied");
  const abs = await call("/env/fs", { envId, op: "write", path: "/etc/kumi-should-not-exist", content: "x" });
  assert.equal(abs.body.ok, false);
  assert.equal(abs.body.error.code, "permission_denied");
  assert.equal(existsSync("/etc/kumi-should-not-exist"), false);
});

test("/env/exec：超时返回 ok:false + timeout；输出超限时 truncated=true", async () => {
  const { envId } = (await call("/env/open", { key: "ws1/sess3" })).body;
  const t = await call("/env/exec", { envId, command: "sleep 5", timeout: 0.3 });
  assert.equal(t.body.ok, false);
  assert.equal(t.body.error.code, "timeout");
  const big = await call("/env/exec", { envId, command: "head -c 300000 /dev/zero | tr '\\0' 'a'", maxOutputBytes: 1000 });
  assert.equal(big.body.ok, true);
  assert.equal(big.body.value.truncated, true);
  assert.ok(big.body.value.stdout.length <= 1000);
});

test("/env：鉴权失败 401；未知 envId 404；旧的 POST / 协议继续可用（返回 exitCode/stdout/stderr）", async () => {
  assert.equal((await call("/env/open", { key: "k" }, "")).status, 401);
  assert.equal((await call("/env/exec", { envId: "nope", command: "true" })).status, 404);
  const legacy = await call("/", {
    executionId: "act_1",
    skill: "demo",
    path: "scripts/run.sh",
    args: ["a b"],
    files: [{ path: "scripts/run.sh", base64: Buffer.from('echo "arg=$1"').toString("base64") }],
  });
  assert.equal(legacy.status, 200);
  assert.equal(legacy.body.exitCode, 0);
  assert.equal(legacy.body.stdout.trim(), "arg=a b");
});

test("/env/expose：返回沙箱端口的预览地址（本地开发实现是 http://127.0.0.1:<port>/）；端口非法 400", async () => {
  const { envId } = (await call("/env/open", { key: "ws1/expose" })).body;
  const r = await call("/env/expose", { envId, port: 5173 });
  assert.equal(r.status, 200);
  assert.equal(r.body.url, "http://127.0.0.1:5173/");
  assert.equal((await call("/env/expose", { envId, port: 80 })).status, 400);
});
