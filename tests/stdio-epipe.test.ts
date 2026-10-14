/**
 * 稳定性审查 I5：日志管道断开（日志采集 / 父进程挂掉）之后再 SIGTERM，进程不能 100% CPU 空转——
 * 写日志遇到 EPIPE 要静默丢弃（之后不再写那条管道），uncaughtException 处理不能再写同一条管道形成循环，SIGTERM 照常尽快退出。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as any).port;
      s.close(() => resolve(p));
    });
  });

async function until<T>(fn: () => Promise<T | undefined>, ms: number, what: string): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = await fn().catch(() => undefined);
    if (v !== undefined) return v;
    if (Date.now() - t0 > ms) throw new Error("等待超时：" + what);
    await new Promise((r) => setTimeout(r, 100));
  }
}

const cpuOf = (pid: number): number | null => {
  try {
    return Number(execFileSync("ps", ["-o", "pcpu=", "-p", String(pid)]).toString().trim());
  } catch {
    return null;
  }
};

test("日志管道断开后 SIGTERM：几秒内退出，不空转", { timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "srv-epipe-"));
  const client = join(dir, "client");
  mkdirSync(client);
  writeFileSync(join(client, "index.html"), "<h1>app</h1>");
  writeFileSync(join(client, "version.json"), JSON.stringify({ version: "t-1" }));
  const port = await freePort();
  const child = spawn(process.execPath, ["--import", "tsx", "server/index.ts", "--production"], {
    cwd: process.cwd(),
    env: {
      PATH: process.env.PATH,
      KUMI_SKIP_DOTENV: "1",
      DATA_DIR: join(dir, "data"),
      PORT: String(port),
      HOST: "127.0.0.1",
      KUMI_CLIENT_DIR: client,
      PRESTOP_DELAY_MS: "300",
      // 生产缺省的排空上限：空转时进程会一直挂到硬截止（10 分钟级）
      DRAIN_TIMEOUT_MS: "600000",
      LOG_FORMAT: "json",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  const exited = new Promise<number | null>((r) => child.on("exit", (code) => r(code)));
  const base = `http://127.0.0.1:${port}`;
  try {
    await until(async () => ((await fetch(`${base}/api/readyz`)).status === 200 ? true : undefined), 60_000, "readyz 200\n" + out);
    // 关掉读端：子进程之后写 stdout / stderr 都会 EPIPE
    child.stdout.destroy();
    child.stderr.destroy();
    await new Promise((r) => setTimeout(r, 300));
    // 断管道后照常服务（写日志失败不影响请求）
    assert.equal((await fetch(`${base}/api/auth/status`)).status, 200);
    const t0 = Date.now();
    child.kill("SIGTERM");
    const samples: (number | null)[] = [];
    const done = await Promise.race([
      exited.then(() => true),
      (async () => {
        for (let i = 0; i < 16; i++) {
          await new Promise((r) => setTimeout(r, 500));
          samples.push(cpuOf(child.pid!));
        }
        return false;
      })(),
    ]);
    const spun = samples.filter((c) => c !== null && c > 80).length;
    assert.ok(done, `SIGTERM 后 8 秒内应退出（CPU 采样 ${JSON.stringify(samples)}）`);
    assert.ok(Date.now() - t0 < 8000);
    assert.ok(spun <= 1, `不应空转（CPU 采样 ${JSON.stringify(samples)}）`);
  } finally {
    child.kill("SIGKILL");
  }
});
