/**
 * ask_user 多实例（spec §13.2，沿用审批跨实例的做法，真实进程 + PostgreSQL）：两个实例共用一个库（SESSION_STORE=db）。
 * 实例 A 驱动运行、模型提问；回答经实例 B 的接口写进库（B 没有等待方）；A 在轮询里拿到回答、模型照常继续、运行完成。
 * 只在 TEST_DB=pg 时运行（sqlite / JSONL 是单实例形态）。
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

test("多实例：A 驱动的运行在等回答，经 B 回答后 A 继续跑完", { skip: testDialect() !== "pg" ? "需要 TEST_DB=pg" : false, timeout: 180_000 }, async () => {
  const url = testDbUrl()!;
  process.env.DATABASE_URL = url;
  process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "ask-mi-prep-"));
  const { initDb, closeDb, getDataSource } = await import("../server/db/data-source.ts");
  await initDb({ dropSchema: true });
  await getDataSource().dropDatabase();
  await closeDb();

  const model = await startScriptedModel();
  model.setScript("m", (i) =>
    i.toolResults.length
      ? { text: "收到回答：" + i.toolResults[0].content }
      : { calls: [{ id: "call_mi", name: "ask_user", args: { title: "预算多少？", form: { type: "object", properties: { budget: { type: "number", title: "预算" } }, required: ["budget"] } } }] },
  );
  const shared = mkdtempSync(join(tmpdir(), "ask-mi-data-"));
  const client = join(shared, "client");
  mkdirSync(client);
  writeFileSync(join(client, "index.html"), "<h1/>");
  const procs: ChildProcess[] = [];
  const logs: Record<string, string> = { a: "", b: "" };
  const start = async (name: "a" | "b") => {
    const port = await freePort();
    const p = spawn(process.execPath, ["--import", "tsx", "server/index.ts", "--production"], {
      cwd: process.cwd(),
      env: { PATH: process.env.PATH, DATABASE_URL: url, SESSION_STORE: "db", INSTANCE_ID: "ask-" + name, DATA_DIR: shared, PORT: String(port), HOST: "127.0.0.1", KUMI_CLIENT_DIR: client, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", APPROVAL_POLL_MS: "200", LOG_FORMAT: "json", KUMI_SKIP_DOTENV: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    p.stdout!.on("data", (d) => (logs[name] += d));
    p.stderr!.on("data", (d) => (logs[name] += d));
    procs.push(p);
    const base = `http://127.0.0.1:${port}`;
    await until(async () => ((await fetch(`${base}/api/readyz`)).status === 200 ? true : undefined), 90_000, `${name} 就绪\n${logs[name]}`);
    return { base };
  };
  try {
    const A = await start("a");
    const B = await start("b");
    const H = { "content-type": "application/json" };
    const setup = await fetch(`${A.base}/api/auth/setup`, { method: "POST", headers: { ...H, origin: A.base }, body: JSON.stringify({ name: "O", email: "o@example.com", password: "owner-password-1" }) });
    assert.equal(setup.status, 200, await setup.text());
    const cookie = setup.headers.get("set-cookie")!.split(";")[0];
    const call = async (base: string, path: string, method = "GET", body?: unknown) => {
      const r = await fetch(base + "/api" + path, { method, headers: { ...H, origin: base, cookie }, ...(body ? { body: JSON.stringify(body) } : {}) });
      return { status: r.status, body: await r.json().catch(() => null) };
    };
    const ws = (await call(A.base, "/bootstrap")).body.workspace.id;
    const callWs = (base: string, path: string, method = "GET", body?: unknown) =>
      fetch(base + "/api" + path, { method, headers: { ...H, origin: base, cookie, "x-workspace-id": ws }, ...(body ? { body: JSON.stringify(body) } : {}) }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
    const provider = await callWs(A.base, "/resources", "POST", { kind: "provider", name: "脚本模型", data: { protocol: "openai", baseUrl: model.base, model: "m", contextWindow: 16000, maxRetries: 0 }, secret: "k" });
    assert.equal(provider.status, 201, JSON.stringify(provider.body));
    const agent = await callWs(A.base, "/resources", "POST", { kind: "agent", name: "问问", data: { ...defaultAgent, providerId: provider.body.id, model: "m", status: "draft", memoryEnabled: false } });
    assert.equal(agent.status, 201, JSON.stringify(agent.body));
    const session = await callWs(A.base, "/sessions", "POST", { agentId: agent.body.id });
    const run = await callWs(A.base, `/sessions/${session.body.id}/runs`, "POST", { input: "做预算" });
    assert.equal(run.status, 201, JSON.stringify(run.body));
    const runId = run.body.runId;

    const pending = await until(async () => {
      const r = await callWs(B.base, `/runs/${runId}`);
      return r.body?.status === "awaiting_approval" ? r.body.actions.find((a: any) => a.kind === "question") : undefined;
    }, 30_000, "A 上的运行在等回答");
    const answered = await callWs(B.base, `/actions/${pending.id}/answer`, "POST", { values: { budget: 12345 } });
    assert.equal(answered.status, 200, JSON.stringify(answered.body));
    assert.equal(answered.body.resumed, false, "B 上没有等待方：只写库，由 A 在轮询里拿到");
    const finished = await until(async () => {
      const r = await callWs(B.base, `/runs/${runId}`);
      return ["running", "awaiting_approval"].includes(r.body?.status) ? undefined : r.body;
    }, 30_000, "运行结束");
    assert.equal(finished.status, "completed", JSON.stringify(finished).slice(0, 500));
    const last = model.bodies.at(-1).messages.filter((m: any) => m.role === "tool").at(-1);
    assert.match(JSON.stringify(last.content), /12345/);
  } finally {
    for (const p of procs) p.kill("SIGKILL");
    await model.close();
  }
});
