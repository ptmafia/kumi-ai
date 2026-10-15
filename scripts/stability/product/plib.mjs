// 产品模块稳定性审查公用：每个用例组一份独立数据副本 + 一个随机端口的生产服务；四种角色登录；记录 runs.jsonl。
// 金副本：/tmp/stab-product/data（setup.mjs 生成：3008 只读备份 + 门槛种子 + 所有者一次性密码）。不读 .env、不碰 3008。
import { spawn } from "node:child_process";
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const W = process.env.STAB_W || new URL("../../..", import.meta.url).pathname.replace(/\/$/, "");
export const PROOT = process.env.PROD_ROOT || "/tmp/stab-product";
export const GOLD = join(PROOT, "data");
export const WS = "ws_083e2f4b988b46a2a2f4077b5920c8b6";
export const FAKE = process.env.GATE_FAKE_URL || "http://127.0.0.1:47331";
/** 测试账号用的一次性密码：每个进程随机生成（脚本里不写任何密码）；tag 不同得到不同的密码。要跨进程复用时设 STAB_TEST_PW */
const PW_BASE = process.env.STAB_TEST_PW || "Stab-" + randomBytes(12).toString("base64url");
export const testPw = (tag = "") => PW_BASE + (tag ? "-" + tag : "");
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const log = (...s) => console.error(`[${new Date().toLocaleTimeString("zh-CN", { hour12: false })}]`, ...s);
export const seed = () => JSON.parse(readFileSync(join(PROOT, "seed.out"), "utf8").trim().split("\n").at(-1));
export const ownerPw = () => readFileSync(join(PROOT, ".onetime-pw"), "utf8").trim();

/** 新的一份数据副本：$PROOT/<name>/data（金副本没有服务在跑，直接复制文件） */
export function makeCopy(name) {
  const dir = join(PROOT, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, "data"), { recursive: true });
  for (const f of ["kumi.sqlite", ".encryption-key"]) if (existsSync(join(GOLD, f))) copyFileSync(join(GOLD, f), join(dir, "data", f));
  if (existsSync(join(GOLD, "artifacts"))) cpSync(join(GOLD, "artifacts"), join(dir, "data", "artifacts"), { recursive: true });
  return dir;
}

export async function freePort() {
  const p = createServer();
  await new Promise((r) => p.listen(0, "127.0.0.1", r));
  const port = p.address().port;
  await new Promise((r) => p.close(r));
  return port;
}
const SYSTEM = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG", "TZ", "TERM"];
export function serverEnv(port, dataDir, extra = {}) {
  const e = {};
  for (const k of SYSTEM) if (process.env[k]) e[k] = process.env[k];
  return {
    ...e, KUMI_SKIP_DOTENV: "1", KUMI_MEMORY_CONSOLIDATION: "off", HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0",
    ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", MAX_CONCURRENT_RUNS: "50", MAX_RUNS_PER_WORKSPACE: "50", RATE_LIMIT_DISABLED: "1",
    ...extra,
  };
}

export class Server {
  /** dir：makeCopy 的目录；extra：额外环境变量（DATABASE_URL / INSTANCE_ID …） */
  constructor(dir, extra = {}, tag = "server") { this.dir = dir; this.extra = extra; this.port = 0; this.child = null; this.logFile = join(dir, tag + ".log"); }
  get base() { return `http://127.0.0.1:${this.port}`; }
  get pid() { return this.child?.pid; }
  async start({ nodeArgs = [] } = {}) {
    if (!this.port) this.port = await freePort();
    const child = spawn(process.execPath, [...nodeArgs, join(W, "dist/server.js"), "--production"], { cwd: W, env: serverEnv(this.port, join(this.dir, "data"), this.extra), stdio: ["ignore", "pipe", "pipe"] });
    this.child = child;
    const onData = (d) => appendFileSync(this.logFile, d);
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    process.once("exit", () => child.exitCode === null && child.kill("SIGKILL"));
    const t0 = Date.now();
    for (let i = 0; i < 1800; i++) {
      if (child.exitCode !== null) throw new Error("服务退出，见 " + this.logFile);
      try { if ((await fetch(this.base + "/api/auth/status")).ok) return Date.now() - t0; } catch {}
      await sleep(100);
    }
    throw new Error("服务没起来");
  }
  async stop() {
    const c = this.child;
    if (!c || c.exitCode !== null) return;
    const exited = new Promise((r) => c.once("exit", r));
    c.kill("SIGTERM");
    await Promise.race([exited, sleep(20000)]);
    if (c.exitCode === null) { c.kill("SIGKILL"); await exited; }
  }
  async kill9() { const c = this.child; const exited = new Promise((r) => c.once("exit", r)); c.kill("SIGKILL"); await exited; }
}

/** HTTP 客户端：cookie 会话 + 工作空间头；api() 默认不抛错，返回 { status, body, headers } */
export class Client {
  constructor(base, locale = "zh") { this.base = base; this.cookie = ""; this.workspace = ""; this.locale = locale; this.user = null; }
  headers(extra = {}) { return { "content-type": "application/json", origin: this.base, cookie: this.cookie, "x-workspace-id": this.workspace, "x-locale": this.locale, ...extra }; }
  async api(path, method = "GET", body, o = {}) {
    const isRaw = body instanceof Uint8Array || typeof body === "string" && o.rawBody;
    const r = await fetch(this.base + "/api" + path, {
      method, headers: this.headers(o.headers ?? {}), body: body === undefined ? undefined : isRaw ? body : JSON.stringify(body), signal: o.signal,
    });
    const sc = r.headers.get("set-cookie");
    if (sc && /^[^=]+=[^;]+/.test(sc) && !o.keepCookie) this.cookie = sc.split(";")[0];
    const buf = Buffer.from(await r.arrayBuffer());
    const text = buf.toString("utf8");
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch {}
    return { status: r.status, body: json ?? (o.bytes ? buf : text), headers: r.headers, bytes: buf };
  }
  async ok(path, method = "GET", body, o = {}) {
    const r = await this.api(path, method, body, o);
    if (r.status >= 300) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
    return r.body;
  }
  async login(email, password, workspaceId = WS) {
    const r = await this.api("/auth/login", "POST", { email, password });
    if (r.status >= 300) throw new Error(`登录失败 ${email} ${r.status} ${JSON.stringify(r.body)}`);
    const boot = await this.ok("/bootstrap");
    this.workspace = workspaceId ?? boot.workspace.id;
    this.user = boot.user ?? boot.me ?? null;
    return boot;
  }
}

/** 四种角色都登录好：{ owner, editor, member, viewer }（种子里的成员密码只在副本里） */
export async function roles(base) {
  const s = seed();
  const out = {};
  for (const role of ["owner", "editor", "member", "viewer"]) {
    const u = s.users[role];
    const c = new Client(base);
    await c.login(u.email, role === "owner" ? ownerPw() : u.password);
    c.role = role; c.userId = u.id;
    out[role] = c;
  }
  return out;
}

/** 用例记录：每次一行 { module, case, iter, ok, ms, detail, ids } 写进 $PROOT/runs.jsonl（也可指定 file） */
export function record(rec, file = join(PROOT, "runs.jsonl")) {
  appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...rec }) + "\n");
}

/** 跑一个用例 n 次：fn(iter) 返回 { ok, detail?, ids? } 或抛错（算失败） */
export async function runCase(module, name, n, fn, file) {
  const res = [];
  for (let i = 1; i <= n; i++) {
    const t0 = Date.now();
    let r;
    try { r = (await fn(i)) ?? { ok: true }; } catch (e) { r = { ok: false, detail: "异常：" + (e?.stack ?? String(e)).slice(0, 800) }; }
    const rec = { module, case: name, iter: i, ms: Date.now() - t0, ...r };
    record(rec, file);
    log(module, name, `#${i}`, rec.ok ? "通过" : "失败", rec.ok ? "" : String(rec.detail ?? "").slice(0, 300));
    res.push(rec);
  }
  return res;
}

export function dbAll(dbFile, sql, ...args) {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try { return db.prepare(sql).all(...args); } finally { db.close(); }
}

/** 断言工具：失败抛带说明的错误 */
export function expect(cond, msg) { if (!cond) throw new Error(msg); }
