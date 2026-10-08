/**
 * 会话里 @ 点名 Agent × 多实例（at-agent 设计 §10.2 最后一条，真实进程 + PostgreSQL，SESSION_STORE=db）：
 * 实例 A 跑主 Agent X 的运行 → 实例 B 跑 @Y 的运行 → 实例 A 再跑 X。每次换实例时 harness 按「上一次运行是别的实例驱动的」
 * 淘汰重建、从数据库重新读会话：B 上的 Y 读得到 A 上 X 的回答，A 上的 X 读得到 B 上 Y 的回答；runs.agentId 各自正确。
 * 只在 TEST_DB=pg 时运行。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { testDialect, testDbUrl } from "./helpers/db.ts";
import { startScriptedModel } from "./helpers/scripted-model.ts";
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

test("多实例：A 跑 X、B 跑 @Y、A 再跑 X，历史在实例之间接得上", { skip: testDialect() !== "pg" ? "需要 TEST_DB=pg" : false, timeout: 180_000 }, async () => {
  const url = testDbUrl()!;
  process.env.DATABASE_URL = url;
  process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "atmi-prep-"));
  const { initDb, closeDb, getDataSource } = await import("../server/db/data-source.ts");
  await initDb({ dropSchema: true });
  await getDataSource().dropDatabase();
  await closeDb();

  const model = await startScriptedModel();
  model.setScript("x-model", (i) => ({ text: /## 会话里的其他 Agent/.test(i.system) ? "X 看到了：" + (JSON.stringify(i.messages).includes("Y 的意见") ? "有 Y 的意见" : "没有") : "X 的初稿" }));
  model.setScript("y-model", (i) => ({ text: /## 被点名回答/.test(i.system) && JSON.stringify(i.messages).includes("X 的初稿") ? "Y 的意见：读到了 X 的初稿" : "Y 没读到" }));
  const shared = mkdtempSync(join(tmpdir(), "atmi-data-"));
  const client = join(shared, "client");
  mkdirSync(client);
  writeFileSync(join(client, "index.html"), "<h1/>");
  const procs: ChildProcess[] = [];
  const logs: Record<string, string> = { a: "", b: "" };
  const start = async (name: "a" | "b") => {
    const port = await freePort();
    const p = spawn(process.execPath, ["--import", "tsx", "server/index.ts", "--production"], {
      cwd: process.cwd(),
      env: { PATH: process.env.PATH, DATABASE_URL: url, SESSION_STORE: "db", INSTANCE_ID: "atmi-" + name, DATA_DIR: shared, PORT: String(port), HOST: "127.0.0.1", KUMI_CLIENT_DIR: client, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", LOG_FORMAT: "json" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    p.stdout!.on("data", (d) => (logs[name] += d));
    p.stderr!.on("data", (d) => (logs[name] += d));
    procs.push(p);
    const base = `http://127.0.0.1:${port}`;
    await until(async () => ((await fetch(`${base}/api/readyz`)).status === 200 ? true : undefined), 90_000, `${name} 就绪\n${logs[name]}`);
    return base;
  };
  try {
    const A = await start("a");
    const B = await start("b");
    const setup = await fetch(`${A}/api/auth/setup`, { method: "POST", headers: { "content-type": "application/json", origin: A }, body: JSON.stringify({ name: "O", email: "o@example.com", password: "owner-password-1" }) });
    assert.equal(setup.status, 200, await setup.text());
    const cookie = setup.headers.get("set-cookie")!.split(";")[0];
    const call = async (base: string, path: string, method = "GET", body?: unknown) => {
      const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie }, ...(body ? { body: JSON.stringify(body) } : {}) });
      return { status: r.status, body: await r.json().catch(() => null) };
    };
    const provider = await call(A, "/resources", "POST", { kind: "provider", name: "脚本模型", data: { protocol: "openai", baseUrl: model.base, model: "x-model", contextWindow: 16000, maxRetries: 0 }, secret: "k" });
    assert.equal(provider.status, 201, JSON.stringify(provider.body));
    const mk = async (name: string, m: string) => {
      const a = await call(A, "/resources", "POST", { kind: "agent", name, data: { ...defaultAgent, providerId: provider.body.id, model: m, interactiveUi: false, artifactEnabled: false, memoryEnabled: false } });
      assert.equal(a.status, 201, JSON.stringify(a.body));
      assert.equal((await call(A, `/agents/${a.body.id}/publish`, "POST", {})).status, 200);
      return a.body.id as string;
    };
    const X = await mk("投放助手", "x-model");
    const Y = await mk("品牌审核", "y-model");
    const s = await call(A, "/sessions", "POST", { agentId: X });
    assert.equal(s.status, 201, JSON.stringify(s.body));
    const ask = async (base: string, body: Record<string, unknown>) => {
      const r = await call(base, `/sessions/${s.body.id}/runs`, "POST", body);
      assert.equal(r.status, 201, JSON.stringify(r.body));
      return until(async () => {
        const x = await call(base, `/runs/${r.body.runId}`);
        return ["running", "awaiting_approval"].includes(x.body?.status) ? undefined : x.body;
      }, 60_000, "运行结束");
    };
    const r1 = await ask(A, { input: "写一版文案" });
    assert.equal(r1.status, "completed", JSON.stringify(r1).slice(0, 300));
    assert.equal(r1.instanceId, "atmi-a");
    const r2 = await ask(B, { input: "看看语气", agentId: Y });
    assert.equal(r2.status, "completed", JSON.stringify(r2).slice(0, 300));
    assert.equal(r2.instanceId, "atmi-b");
    assert.equal(r2.agentId, Y);
    const r3 = await ask(A, { input: "按意见改" });
    assert.equal(r3.agentId, X);
    const detail = await call(B, `/sessions/${s.body.id}`);
    const answers = detail.body.messages.filter((m: any) => m.role === "assistant").map((m: any) => m.content);
    assert.deepEqual(answers, ["X 的初稿", "Y 的意见：读到了 X 的初稿", "X 看到了：有 Y 的意见"]);
    assert.deepEqual(detail.body.runs.map((r: any) => r.agentId), [X, Y, X]);
  } finally {
    for (const p of procs) p.kill("SIGKILL");
    await model.close();
  }
});
