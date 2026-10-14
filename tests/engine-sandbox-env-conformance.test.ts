/**
 * SandboxExecutionEnv 对 pi 1.1.0 ExecutionEnv 的一致性（上游 registerEnvConformance）。
 * 后端两种：本地执行器替身（进程内起、真实 HTTP、经 safeFetch），以及平台执行服务的桥接逻辑
 * （Docker 里的 Linux 容器模拟沙箱，没有 Docker 时跳过）。每个用例开一个新 key 的沙箱，cwd 是空目录。
 * 两种后端各再跑一遍「旧协议」：本地执行器的 legacyProtocol 模式，与旧版桥接逻辑的原样副本（tests/fixtures/legacy-cloudflare-bridge.js）——
 * 线上 Worker 没重新部署时，SandboxExecutionEnv 自动降级后同样要过整套一致性用例。
 */
import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { BACKGROUND_CONTEXT as BACKGROUND } from "@earendil-works/chord/context";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "kumi-sbx-conf-data-"));
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";

const { registerEnvConformance } = await import("@earendil-works/pi-durable/testing");
const { createLocalExecutor } = await import("../sandbox/local-executor/server.mjs");
const { handleEnvRequest, HOME } = await import("../sandbox/cloudflare-executor/src/bridge.js");
const { handleEnvRequest: handleLegacyEnvRequest } = await import("./fixtures/legacy-cloudflare-bridge.js");
const { openSandboxEnv } = await import("../server/engine/sandbox-env");

/** 上游套件用 Vitest/Jest 风格的 expect；这里用 node:assert 实现它用到的匹配器 */
function stripUndefined(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stripUndefined);
  if (v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype)
    return Object.fromEntries(Object.entries(v as object).filter(([, x]) => x !== undefined).map(([k, x]) => [k, stripUndefined(x)]));
  return v;
}
function matchObject(actual: unknown, expected: unknown): void {
  if (expected && typeof expected === "object" && !Array.isArray(expected)) {
    assert.ok(actual && typeof actual === "object", `期望对象，实际 ${JSON.stringify(actual)}`);
    for (const [k, v] of Object.entries(expected)) matchObject((actual as Record<string, unknown>)[k], v);
  } else if (Array.isArray(expected)) {
    assert.ok(Array.isArray(actual) && actual.length === expected.length, `数组长度不同：${JSON.stringify(actual)}`);
    expected.forEach((v, i) => matchObject((actual as unknown[])[i], v));
  } else assert.deepStrictEqual(actual, expected);
}
const expect = (actual: unknown, message?: string) => ({
  toBe: (expected: unknown) => assert.strictEqual(actual, expected, message),
  toBeGreaterThan: (expected: number) => assert.ok((actual as number) > expected, message ?? `${actual} > ${expected}`),
  toEqual: (expected: unknown) => assert.deepStrictEqual(stripUndefined(actual), stripUndefined(expected), message),
  toMatchObject: (expected: unknown) => matchObject(actual, expected),
  toBeTruthy: () => assert.ok(actual, message),
  rejects: {
    toThrow: async (expected?: string) => {
      await assert.rejects(actual as Promise<unknown>, (e: unknown) => expected === undefined || String((e as Error)?.message ?? e).includes(expected));
    },
  },
});
const runner = {
  describe,
  expect,
  it: (name: string, fn: () => Promise<void>, timeoutMs?: number) => it(name, { timeout: timeoutMs ?? 60_000 }, fn),
};

// ---------- 本地执行器替身 ----------
const rootDir = mkdtempSync(join(tmpdir(), "kumi-sbx-conf-root-"));
const local: Server = createLocalExecutor({ rootDir, authToken: "secret" });
await new Promise<void>((r) => local.listen(0, "127.0.0.1", r));
const localBase = `http://127.0.0.1:${(local.address() as { port: number }).port}/`;
after(() => new Promise<void>((r) => local.close(() => r())));
const legacyLocal: Server = createLocalExecutor({ rootDir, authToken: "secret", legacyProtocol: true });
await new Promise<void>((r) => legacyLocal.listen(0, "127.0.0.1", r));
const legacyLocalBase = `http://127.0.0.1:${(legacyLocal.address() as { port: number }).port}/`;
after(() => new Promise<void>((r) => legacyLocal.close(() => r())));

for (const [name, base] of [
  ["SandboxExecutionEnv 一致性（本地执行器）", localBase],
  ["SandboxExecutionEnv 一致性（本地执行器 · 旧协议自动降级）", legacyLocalBase],
] as const) {
  registerEnvConformance(runner, name, async (use) => {
    const env = await openSandboxEnv({ baseUrl: base, token: "secret", key: `ws/conf-${randomUUID()}` });
    try {
      await use(env);
    } finally {
      await env.cleanup(BACKGROUND);
      await env.close();
    }
  });
}

// ---------- 平台执行服务的桥接逻辑（Docker 容器模拟沙箱） ----------
const dockerOk = spawnSync("docker", ["image", "inspect", "python:3.12-slim"], { stdio: "ignore" }).status === 0;
if (dockerOk) {
  const containers = new Map<string, string>();
  const containerFor = (id: string) => {
    let name = containers.get(id);
    if (!name) {
      name = `kumi-sbx-conf-${id}-${process.pid}`.slice(0, 120);
      execFileSync("docker", ["run", "-d", "--rm", "--name", name, "python:3.12-slim", "sleep", "600"], { stdio: "ignore" });
      containers.set(id, name);
    }
    return name;
  };
  after(() => {
    for (const n of containers.values()) spawnSync("docker", ["rm", "-f", n], { stdio: "ignore" });
  });
  const run = (args: string[], input?: string) =>
    new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
      const p = spawn("docker", args);
      let stdout = "";
      let stderr = "";
      p.stdout.on("data", (c) => (stdout += c));
      p.stderr.on("data", (c) => (stderr += c));
      p.on("close", (status) => resolve({ status, stdout, stderr }));
      if (input !== undefined) p.stdin.end(input);
      else p.stdin.end();
    });
  const adapter = (id: string) => ({
    async exec(cmd: string, o: { cwd?: string; env?: Record<string, string>; timeout?: number } = {}) {
      const secs = String(Math.max(1, Math.ceil((o.timeout ?? 600_000) / 1000)));
      const args = ["exec", "-w", o.cwd ?? HOME, ...Object.entries(o.env ?? {}).flatMap(([k, v]) => ["-e", `${k}=${v}`]), containerFor(id), "timeout", secs, "bash", "-c", cmd];
      const r = await run(args);
      if (r.status === 124) throw new Error("命令超时（timeout）");
      return { exitCode: r.status ?? 1, stdout: r.stdout, stderr: r.stderr };
    },
    async readFile(path: string) {
      const r = await run(["exec", containerFor(id), "base64", "-w0", path]);
      if (r.status !== 0) throw new Error(r.stderr || "No such file");
      return { content: r.stdout.trim(), encoding: "base64" };
    },
    async writeFile(path: string, b64: string) {
      const r = await run(["exec", "-i", containerFor(id), "bash", "-c", `base64 -d > '${path}'`], b64);
      if (r.status !== 0) throw new Error(r.stderr);
    },
    async destroy() {},
  });
  const bridgeOf = async (handle: typeof handleEnvRequest) => {
    const bridge = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const request = new Request(`http://127.0.0.1${req.url}`, { method: req.method, headers: req.headers as Record<string, string>, body: Buffer.concat(chunks) });
      const r = (await handle(request, { token: "secret", getSandbox: adapter })) ?? new Response("not found", { status: 404 });
      res.writeHead(r.status, { "content-type": "application/json" });
      res.end(Buffer.from(await r.arrayBuffer()));
    });
    await new Promise<void>((r) => bridge.listen(0, "127.0.0.1", r));
    after(() => new Promise<void>((r) => bridge.close(() => r())));
    return `http://127.0.0.1:${(bridge.address() as { port: number }).port}/`;
  };
  for (const [name, base] of [
    ["SandboxExecutionEnv 一致性（平台执行服务桥接）", await bridgeOf(handleEnvRequest)],
    ["SandboxExecutionEnv 一致性（旧版平台执行服务桥接 · 自动降级）", await bridgeOf(handleLegacyEnvRequest)],
  ] as const) {
    registerEnvConformance(runner, name, async (use) => {
      const env = await openSandboxEnv({ baseUrl: base, token: "secret", key: `ws/c${randomUUID().slice(0, 12)}` });
      try {
        await use(env);
      } finally {
        await env.cleanup(BACKGROUND);
      }
    });
  }
} else {
  it("SandboxExecutionEnv 一致性（平台执行服务桥接）", { skip: "需要 Docker 与 python:3.12-slim 镜像" }, () => {});
}

