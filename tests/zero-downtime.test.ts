/**
 * 零停机发布（端到端，真实进程 + PostgreSQL）：两个实例共用一个库（SESSION_STORE=db）。
 * 实例 A 上有一个正在流式输出的运行时给 A 发 SIGTERM：
 *   - A 的 readyz 立即 503（负载均衡摘除），A 上新发起的运行回 503 + Retry-After，B 照常接新运行；
 *   - A 上在途的运行**正常跑完**（completed，不是 interrupted），从 B 也能看到完整结果；
 *   - A 随后以退出码 0 退出。
 * 只在 TEST_DB=pg 时运行（sqlite / JSONL 是单实例形态）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import http from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { testDialect, testDbUrl } from "./helpers/db.ts";
import { defaultAgent } from "../shared/types.ts";

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as any).port;
      s.close(() => resolve(p));
    });
  });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => Promise<T | undefined>, ms: number, what: string): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = await fn().catch(() => undefined);
    if (v !== undefined) return v;
    if (Date.now() - t0 > ms) throw new Error("等待超时：" + what);
    await sleep(150);
  }
}

/** 慢速流式的 OpenAI 兼容模型：每 300ms 吐一个字，共 20 个（约 6 秒） */
/** 慢模型收到的聊天请求数：用来确认运行已经在流式输出，而不是睡一个估计够用的时长 */
let slowModelRequests = 0;
function slowModel() {
  return http.createServer(async (req, res) => {
    for await (const _ of req);
    if (!req.url?.includes("/chat/completions")) return void res.writeHead(404).end();
    slowModelRequests++;
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const chunk = (delta: object, finish: string | null = null) =>
      res.write("data: " + JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] }) + "\n\n");
    chunk({ role: "assistant", content: "" });
    for (let i = 0; i < 20; i++) {
      await sleep(300);
      chunk({ content: "字" });
    }
    chunk({}, "stop");
    res.write("data: " + JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "m", choices: [], usage: { prompt_tokens: 5, completion_tokens: 20, total_tokens: 25 } }) + "\n\n");
    res.end("data: [DONE]\n\n");
  });
}

test("滚动发布：被停的实例让在途运行跑完、不接新运行，另一个实例照常服务", { skip: testDialect() !== "pg" ? "需要 TEST_DB=pg" : false, timeout: 180_000 }, async () => {
  const url = testDbUrl()!;
  // 空库
  process.env.DATABASE_URL = url;
  process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "zd-prep-"));
  const { initDb, closeDb, getDataSource } = await import("../server/db/data-source.ts");
  await initDb({ dropSchema: true });
  await getDataSource().dropDatabase();
  await closeDb();

  const model = slowModel();
  await new Promise<void>((r) => model.listen(0, "127.0.0.1", r));
  const modelBase = `http://127.0.0.1:${(model.address() as any).port}/v1`;
  const shared = mkdtempSync(join(tmpdir(), "zd-data-"));
  const client = join(shared, "client");
  mkdirSync(client);
  writeFileSync(join(client, "index.html"), "<h1/>");
  const procs: ChildProcess[] = [];
  const logs: Record<string, string> = { a: "", b: "" };
  const start = async (name: "a" | "b") => {
    const port = await freePort();
    const p = spawn(process.execPath, ["--import", "tsx", "server/index.ts", "--production"], {
      cwd: process.cwd(),
      env: {
        PATH: process.env.PATH,
        DATABASE_URL: url,
        SESSION_STORE: "db",
        INSTANCE_ID: "zd-" + name,
        DATA_DIR: shared,
        PORT: String(port),
        HOST: "127.0.0.1",
        KUMI_CLIENT_DIR: client,
        ALLOW_PRIVATE_INTEGRATIONS: "true",
        PRIVATE_INTEGRATION_HOSTS: "127.0.0.1",
        PRESTOP_DELAY_MS: "500",
        DRAIN_TIMEOUT_MS: "60000",
        LOG_FORMAT: "json",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    p.stdout!.on("data", (d) => (logs[name] += d));
    p.stderr!.on("data", (d) => (logs[name] += d));
    procs.push(p);
    const base = `http://127.0.0.1:${port}`;
    await until(async () => ((await fetch(`${base}/api/readyz`)).status === 200 ? true : undefined), 90_000, `${name} 就绪\n${logs[name]}`);
    return { p, base, exited: new Promise<number | null>((r) => p.on("exit", (c) => r(c))) };
  };
  try {
    const A = await start("a");
    const B = await start("b");
    // 初始化账号、模型连接、Agent（经 A）
    const H = { "content-type": "application/json", origin: A.base };
    const setup = await fetch(`${A.base}/api/auth/setup`, { method: "POST", headers: H, body: JSON.stringify({ name: "O", email: "o@example.com", password: "owner-password-1" }) });
    assert.equal(setup.status, 200, await setup.text());
    const cookie = setup.headers.get("set-cookie")!.split(";")[0];
    const call = async (base: string, path: string, method = "GET", body?: unknown) => {
      const r = await fetch(base + "/api" + path, { method, headers: { ...H, origin: base, cookie }, ...(body ? { body: JSON.stringify(body) } : {}) });
      return { status: r.status, headers: r.headers, body: await r.json().catch(() => null) };
    };
    const provider = await call(A.base, "/resources", "POST", { kind: "provider", name: "慢模型", data: { protocol: "openai", baseUrl: modelBase, model: "m", contextWindow: 16000 }, secret: "fixture-key" });
    assert.equal(provider.status, 201, JSON.stringify(provider.body));
    const agent = await call(A.base, "/resources", "POST", { kind: "agent", name: "写手", data: { ...defaultAgent, providerId: provider.body.id, model: "m", timeoutSeconds: 120 } });
    assert.equal(agent.status, 201, JSON.stringify(agent.body));
    const run = await call(A.base, `/agents/${agent.body.id}/runs`, "POST", { input: "写二十个字" });
    assert.equal(run.status, 201, JSON.stringify(run.body));
    // 运行正在流式输出：模型已经收到请求（整段输出约 6 秒，远长于这里到 SIGTERM 的间隔）
    await until(async () => (slowModelRequests >= 1 ? true : undefined), 30_000, "模型收到请求");

    A.p.kill("SIGTERM");
    await until(async () => ((await fetch(`${A.base}/api/readyz`)).status === 503 ? true : undefined), 5000, "A readyz 503");
    const refused = await call(A.base, `/agents/${agent.body.id}/runs`, "POST", { input: "新任务" });
    assert.equal(refused.status, 503, "排空中的实例不接新运行");
    assert.ok(Number(refused.headers.get("retry-after")) > 0);
    const onB = await call(B.base, `/agents/${agent.body.id}/runs`, "POST", { input: "新任务" });
    assert.equal(onB.status, 201, "另一个实例照常接新运行：" + JSON.stringify(onB.body));

    // A 上的运行正常跑完（不是被中断）；从 B 读结果
    const finished = await until(async () => {
      const r = await call(B.base, `/runs/${run.body.runId}`);
      return ["running", "awaiting_approval"].includes(r.body?.status ?? r.body?.run?.status) ? undefined : r.body;
    }, 60_000, "A 上的运行结束");
    const status = finished.status ?? finished.run?.status;
    assert.equal(status, "completed", JSON.stringify(finished).slice(0, 500));
    assert.equal(await A.exited, 0, logs.a.slice(-2000));
  } finally {
    for (const p of procs) p.kill("SIGKILL");
    model.close();
  }
});
