/**
 * B4：命令超时在所有后端统一——没给 timeout 时默认 600s（E2B / 自建执行服务 / Cloudflare 一致），
 * 模型给的超时被夹到上限，E2B 沙箱寿命不会因为一个离谱的 timeout 被续到几个小时；E2B 命令响应中止信号。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type Server } from "node:http";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "kumi-exec-timeout-data-"));
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";

const { SandboxExecutionEnv } = await import("../server/engine/sandbox-env");
const { E2bSandboxPool, E2B_EXEC_DEFAULT_TIMEOUT_MS, EXEC_MAX_TIMEOUT_MS, execTimeoutMs } = await import("../server/engine/e2b-env");
const { fakeE2bBackend } = await import("./helpers/fake-e2b");
const { BACKGROUND_CONTEXT, ExecutionError } = await import("@earendil-works/pi-agent-core");
const ctx = BACKGROUND_CONTEXT;

const execBodies: any[] = [];
const server: Server = createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    execBodies.push(JSON.parse(raw || "{}"));
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ ok: true, value: { exitCode: 0, stdout: "", stderr: "", truncated: false } }));
  });
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
test.after(() => new Promise<void>((r) => server.close(() => r())));

test("execTimeoutMs：没给用默认 600s；给了按秒换算；超过上限夹到上限", () => {
  assert.equal(E2B_EXEC_DEFAULT_TIMEOUT_MS, 600_000);
  assert.ok(EXEC_MAX_TIMEOUT_MS >= E2B_EXEC_DEFAULT_TIMEOUT_MS);
  assert.equal(execTimeoutMs(undefined), 600_000);
  assert.equal(execTimeoutMs(5), 5000);
  assert.equal(execTimeoutMs(10 ** 9), EXEC_MAX_TIMEOUT_MS);
});

test("自建执行服务 / Cloudflare：没给 timeout 时也把默认 600s 发给执行服务；离谱的 timeout 被夹到上限", async () => {
  const env = new SandboxExecutionEnv({ baseUrl: base, envId: "e1", cwd: "/" });
  execBodies.length = 0;
  const r1 = await env.exec("true", undefined, ctx);
  assert.ok(r1.ok);
  assert.equal(execBodies[0].timeout, 600);
  const r2 = await env.exec("true", { timeout: 10 ** 9 }, ctx);
  assert.ok(r2.ok);
  assert.equal(execBodies[1].timeout, EXEC_MAX_TIMEOUT_MS / 1000);
});

test("E2B：离谱的 timeout 被夹到上限，沙箱寿命不超过上限 + 余量", async () => {
  const backend = fakeE2bBackend();
  const pool = new E2bSandboxPool(backend, { template: "base", idleMs: 60_000 });
  const env = await pool.acquire("ws1/clamp");
  const sb = backend.created[0];
  let seen: any;
  const orig = sb.commands.run.bind(sb.commands) as any;
  (sb.commands as any).run = async (cmd: string, opts: any) => {
    seen = opts;
    return orig(cmd, opts);
  };
  const r = await env.exec("true", { timeout: 10 ** 9 }, ctx);
  assert.ok(r.ok);
  assert.equal(seen.timeoutMs, EXEC_MAX_TIMEOUT_MS);
  assert.ok(Math.max(...sb.timeoutCalls) <= EXEC_MAX_TIMEOUT_MS + 60_000, sb.timeoutCalls.join(","));
  await pool.closeAll();
});

test("E2B：运行被中止时命令立即返回 aborted，沙箱里的进程被杀掉", async () => {
  const backend = fakeE2bBackend();
  const pool = new E2bSandboxPool(backend, { template: "base", idleMs: 60_000 });
  const env = await pool.acquire("ws1/abort");
  const ctrl = new AbortController();
  const started = Date.now();
  setTimeout(() => ctrl.abort(), 200);
  const r = await env.exec("sleep 20", undefined, { ...ctx, abortSignal: ctrl.signal } as any);
  assert.ok(!r.ok && r.error instanceof ExecutionError && r.error.code === "aborted", JSON.stringify(r));
  assert.ok(Date.now() - started < 5000);
  assert.ok(backend.created[0].killedCommands >= 1, "应杀掉沙箱里仍在跑的命令");
  await pool.closeAll();
});
