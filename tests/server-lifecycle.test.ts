/**
 * 真实进程的生命周期（零停机发布）：起服务 → readyz 200 → SIGTERM → readyz 立即 503（draining）而普通请求照常
 * → 退出码 0。没有 DATA_DIR 进程锁（会话由所有权租约保护）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { WAIT_CAP_MS } from "./helpers/load.ts";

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

// readyz 503 只在 SIGTERM 之后的摘流量窗口（PRESTOP_DELAY_MS）里看得到，窗口过了服务就停止接收连接，所以窗口本身要够宽
const PRESTOP_MS = 8_000;
// 等条件（日志里的一行、端口上 readyz 的状态），上限 WAIT_CAP_MS 只是兜底：机器满载时 tsx 现编译整个服务端要远超以前的 30 / 60 秒
test("SIGTERM 排空：readyz 立即 503，排空期间普通请求照常；随后干净退出", { timeout: WAIT_CAP_MS * 2 }, async () => {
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
      // 不读开发机的 .env（否则会连上本地开发库、带上真实服务配置）
      KUMI_SKIP_DOTENV: "1",
      DATA_DIR: join(dir, "data"),
      PORT: String(port),
      HOST: "127.0.0.1",
      KUMI_CLIENT_DIR: client,
      // 摘流量的窗口（readyz 503、普通请求照常）开得够宽：满载时 SIGTERM 之后到下一次 readyz 请求就可能隔一两秒
      PRESTOP_DELAY_MS: String(PRESTOP_MS),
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
    }, WAIT_CAP_MS, "readyz 200\n" + out);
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
    assert.equal(existsSync(join(dir, "data", ".server-lock")), false, "不再有 DATA_DIR 进程锁");

    child.kill("SIGTERM");
    const draining = await until(async () => {
      const r = await fetch(`${base}/api/readyz`);
      return r.status === 503 ? r.json() : undefined;
    }, PRESTOP_MS, "readyz 503（只在摘流量窗口里可见）");
    assert.equal(draining.status, "draining");
    const during = await fetch(`${base}/api/auth/status`);
    assert.equal(during.status, 200, "排空期间普通请求照常");
    assert.equal(await exited, 0, out);
  } finally {
    child.kill("SIGKILL");
  }
});

// 「立即」原来用「SIGTERM 后 3 秒内退出」证明，满载时进程拿到 CPU 都可能超过 3 秒。现在不看绝对时长，看走的是哪条路：
//   - 退出码 0：启动阶段的信号处理生效（没注册处理函数时是被信号杀死，退出码为 null）；
//     （不断言日志里的「启动中收到 SIGTERM，直接退出」：macOS 上 stdout 管道是异步写，process.exit 之前那一行可能来不及送出）
//   - 把走排空那条路要等的时长（PRESTOP_DELAY_MS）设成 10 分钟：若误走排空，至少 10 分钟才退出，而这里退出等待的上限远小于它，必然失败。
// 所以「不等编排系统 SIGKILL、不走排空」照样被证明，只是不再拿 3 秒当尺子。
const EARLY_EXIT_CAP_MS = 120_000;
test("启动中（数据库还连不上、正在重试）收到 SIGTERM：立即退出（不等编排系统 SIGKILL）", { timeout: WAIT_CAP_MS + EARLY_EXIT_CAP_MS + 30_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "srv-early-"));
  const port = await freePort();
  const child = spawn(process.execPath, ["--import", "tsx", "server/index.ts", "--production"], {
    cwd: process.cwd(),
    env: { PATH: process.env.PATH, KUMI_SKIP_DOTENV: "1", DATA_DIR: join(dir, "data"), PORT: String(port), HOST: "127.0.0.1", DATABASE_URL: "postgres://u:p@127.0.0.1:1/none", KUMI_CLIENT_DIR: dir, LOG_FORMAT: "json", PRESTOP_DELAY_MS: "600000", DRAIN_TIMEOUT_MS: "600000" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  const exited = new Promise<number | null>((r) => child.on("exit", (code) => r(code)));
  try {
    await until(async () => (/数据库初始化失败/.test(out) ? true : undefined), WAIT_CAP_MS, "进入数据库重试\n" + out);
    const r = await fetch(`http://127.0.0.1:${port}/api/readyz`);
    assert.equal((await r.json()).status, "starting");
    const t0 = Date.now();
    child.kill("SIGTERM");
    const code = await Promise.race([exited, new Promise<"still running">((res) => setTimeout(() => res("still running"), EARLY_EXIT_CAP_MS).unref())]);
    assert.equal(code, 0, `退出码（走排空要等 10 分钟，这里 ${EARLY_EXIT_CAP_MS / 1000} 秒还没退出就是没走启动中的直接退出）\n` + out);
    console.log(`  启动中 SIGTERM → 退出用了 ${Date.now() - t0}ms`);
  } finally {
    child.kill("SIGKILL");
  }
});
