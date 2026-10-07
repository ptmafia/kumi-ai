/**
 * 真实进程的生命周期（零停机发布）：起服务 → readyz 200 → SIGTERM → readyz 立即 503（draining）而普通请求照常
 * → 退出码 0、进程锁删除；锁文件是自己 pid 的残留（容器 PID 复用）也能启动。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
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

test("SIGTERM 排空：readyz 立即 503，排空期间普通请求照常；随后干净退出并释放进程锁", { timeout: 90_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "srv-life-"));
  const client = join(dir, "client");
  mkdirSync(client);
  writeFileSync(join(client, "index.html"), "<h1>app</h1>");
  writeFileSync(join(client, "version.json"), JSON.stringify({ version: "t-1" }));
  const port = await freePort();
  const child = spawn(process.execPath, ["--import", "tsx", "server/index.ts", "--production"], {
    cwd: process.cwd(),
    env: {
      PATH: process.env.PATH,
      DATA_DIR: join(dir, "data"),
      PORT: String(port),
      HOST: "127.0.0.1",
      STUDIO_CLIENT_DIR: client,
      PRESTOP_DELAY_MS: "1500",
      DRAIN_TIMEOUT_MS: "2000",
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
    const ready = await until(async () => {
      const r = await fetch(`${base}/api/readyz`);
      return r.status === 200 ? r.json() : undefined;
    }, 60_000, "readyz 200\n" + out);
    assert.equal(ready.version, "t-1");
    const api = await fetch(`${base}/api/auth/status`);
    assert.equal(api.headers.get("x-app-version"), "t-1");
    assert.ok(api.headers.get("x-request-id"));
    const page = await fetch(`${base}/some/route`);
    assert.equal(page.status, 200, "SPA 回落 index.html");
    // 安全头（安全审查 C5）：页面不允许被别的站点嵌入（防点击劫持），脚本只能来自本站
    const csp = page.headers.get("content-security-policy") || "";
    assert.match(csp, /frame-ancestors 'self'/);
    // 不能收紧 script-src：资产预览的 srcdoc / blob 文档继承页面 CSP，会让 HTML 资产里的内联脚本失效（终审 Critical 1）
    assert.doesNotMatch(csp, /script-src|default-src/);
    assert.equal(page.headers.get("x-frame-options"), "SAMEORIGIN");
    assert.equal(api.headers.get("x-frame-options"), "SAMEORIGIN");
    assert.ok(existsSync(join(dir, "data", ".server-lock")));

    child.kill("SIGTERM");
    const draining = await until(async () => {
      const r = await fetch(`${base}/api/readyz`);
      return r.status === 503 ? r.json() : undefined;
    }, 5_000, "readyz 503");
    assert.equal(draining.status, "draining");
    const during = await fetch(`${base}/api/auth/status`);
    assert.equal(during.status, 200, "排空期间普通请求照常");
    assert.equal(await exited, 0, out);
    assert.equal(existsSync(join(dir, "data", ".server-lock")), false, "退出后释放进程锁");
  } finally {
    child.kill("SIGKILL");
  }
});

test("启动中（数据库还连不上、正在重试）收到 SIGTERM：立即退出（不等编排系统 SIGKILL），并释放进程锁", { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "srv-early-"));
  const port = await freePort();
  const child = spawn(process.execPath, ["--import", "tsx", "server/index.ts", "--production"], {
    cwd: process.cwd(),
    env: { PATH: process.env.PATH, DATA_DIR: join(dir, "data"), PORT: String(port), HOST: "127.0.0.1", DATABASE_URL: "postgres://u:p@127.0.0.1:1/none", STUDIO_CLIENT_DIR: dir, LOG_FORMAT: "json" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  const exited = new Promise<number | null>((r) => child.on("exit", (code) => r(code)));
  try {
    await until(async () => (/数据库初始化失败/.test(out) ? true : undefined), 30_000, "进入数据库重试\n" + out);
    const r = await fetch(`http://127.0.0.1:${port}/api/readyz`);
    assert.equal((await r.json()).status, "starting");
    const t0 = Date.now();
    child.kill("SIGTERM");
    assert.equal(await exited, 0, out);
    assert.ok(Date.now() - t0 < 3000, "立即退出");
    assert.equal(existsSync(join(dir, "data", ".server-lock")), false);
  } finally {
    child.kill("SIGKILL");
  }
});
