/**
 * B4：命令超时——没给 timeout 时默认 600s 并发给执行服务，模型给的超时被夹到上限（一个离谱的 timeout 不会把沙箱续命几个小时）。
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

const { SandboxExecutionEnv, SANDBOX_EXEC_DEFAULT_TIMEOUT_MS, EXEC_MAX_TIMEOUT_MS, execTimeoutMs } = await import("../server/engine/sandbox-env");
const { BACKGROUND_CONTEXT } = await import("@earendil-works/pi-agent-core");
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
  assert.equal(SANDBOX_EXEC_DEFAULT_TIMEOUT_MS, 600_000);
  assert.ok(EXEC_MAX_TIMEOUT_MS >= SANDBOX_EXEC_DEFAULT_TIMEOUT_MS);
  assert.equal(execTimeoutMs(undefined), 600_000);
  assert.equal(execTimeoutMs(5), 5000);
  assert.equal(execTimeoutMs(10 ** 9), EXEC_MAX_TIMEOUT_MS);
});

test("执行服务：没给 timeout 时也把默认 600s 发给执行服务；离谱的 timeout 被夹到上限", async () => {
  const env = new SandboxExecutionEnv({ baseUrl: base, envId: "e1", cwd: "/" });
  execBodies.length = 0;
  const r1 = await env.exec("true", undefined, ctx);
  assert.ok(r1.ok);
  assert.equal(execBodies[0].timeout, 600);
  const r2 = await env.exec("true", { timeout: 10 ** 9 }, ctx);
  assert.ok(r2.ok);
  assert.equal(execBodies[1].timeout, EXEC_MAX_TIMEOUT_MS / 1000);
});
