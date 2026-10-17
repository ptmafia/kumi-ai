// 临时子 Agent（run_subtasks）的崩溃恢复：两件子任务一件已做完、一件做到一半时进程被 kill -9，重启后父运行续跑——
// run_subtasks（durableReplay "safe"）重跑，按任务拥有的子会话找回同一批子 conversation、按 memo 找回同一批子运行号，
// 做完的那件直接拿回结果（不再请求模型），没做完的那件重发请求后做完；子任务只交一次、子运行不重复、用量不重复。
// 子进程夹具与 tests/durable-subagent-kill9.test.ts 相同（tests/fixtures/durable-crash-child.ts）。sqlite 与 pg（TEST_DB=pg）都跑。
// 所有等待都是等条件（子进程输出的一行、模型收到的请求、数据库里的行），上限 WAIT_CAP_MS 只是兜底：
// 机器满载时子进程用 tsx 现编译整个服务端可能要一两分钟，以前固定 60 秒会误报
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type ServerResponse } from "node:http";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { setupTestDb, teardownTestDb, seedWorkspace, findRow, findRows, insertRow, eventsOfRun } from "./helpers/db.ts";
import { WAIT_CAP_MS, waitUntil } from "./helpers/load.ts";

await setupTestDb("temp-subagents-kill9");
const children: ChildProcess[] = [];
after(async () => {
  for (const c of children) if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL");
  await teardownTestDb();
});

const { ctx } = await seedWorkspace({ workspaceId: "ws_subtask_kill9", userId: "u_subtask_kill9" });
const CHILD = fileURLToPath(new URL("./fixtures/durable-crash-child.ts", import.meta.url));

type Who = "kumi" | "A" | "B" | "other";
type Req = { who: Who; lastRole: string; lastText: string; body: any };
const textOf = (m: any): string => (typeof m?.content === "string" ? m.content : Array.isArray(m?.content) ? m.content.map((c: any) => c?.text ?? "").join("") : "");

async function startChat(reply: (r: Req) => { text: string } | { call: { name: string; args: unknown } } | "hang") {
  const requests: Req[] = [];
  const hung = new Set<ServerResponse>();
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    const messages: any[] = body.messages ?? [];
    const system = messages.filter((m) => m.role === "system").map(textOf).join("\n");
    const firstUser = textOf(messages.find((m) => m.role === "user"));
    const last = messages[messages.length - 1];
    const who: Who = /临时派出的子任务助手/.test(system) ? (/甲平台/.test(firstUser) ? "A" : "B") : /你是 Kumi/.test(system) ? "kumi" : "other";
    const r: Req = { who, lastRole: last?.role ?? "", lastText: textOf(last), body };
    requests.push(r);
    const out = reply(r);
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const chunk = (delta: unknown, finish: string | null = null) =>
      res.write("data: " + JSON.stringify({ id: "chatcmpl-st9", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] }) + "\n\n");
    chunk({ role: "assistant" });
    if (out === "hang") {
      hung.add(res);
      res.on("close", () => hung.delete(res));
      return;
    }
    if ("call" in out) {
      chunk({ tool_calls: [{ index: 0, id: "call_subtasks_k9", type: "function", function: { name: out.call.name, arguments: JSON.stringify(out.call.args) } }] });
      chunk({}, "tool_calls");
    } else {
      chunk({ content: out.text });
      chunk({}, "stop");
    }
    const usage = who === "A" || who === "B" ? { prompt_tokens: 11, completion_tokens: 3, total_tokens: 14 } : { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 };
    res.write("data: " + JSON.stringify({ id: "chatcmpl-st9", object: "chat.completion.chunk", created: 1, model: body.model, choices: [], usage }) + "\n\n");
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    base: "http://127.0.0.1:" + (server.address() as any).port,
    requests,
    async waitFor(pred: (r: Req) => boolean, timeoutMs = WAIT_CAP_MS) {
      const deadline = Date.now() + timeoutMs;
      while (!requests.some(pred)) {
        if (Date.now() > deadline) throw new Error("等模型请求超时：" + JSON.stringify(requests.map((r) => [r.who, r.lastRole])));
        await new Promise((r) => setTimeout(r, 50));
      }
    },
    close: () =>
      new Promise<void>((r) => {
        for (const res of hung) res.destroy();
        server.closeAllConnections?.();
        server.close(() => r());
      }),
  };
}

type Child = { proc: ChildProcess; next: (pred: (m: any) => boolean, timeoutMs?: number) => Promise<any>; exited: Promise<number | null>; stderr: () => string };

function startChild(mode: "start" | "restart", cfg: Record<string, unknown>): Child {
  const env: NodeJS.ProcessEnv = { ...process.env, CRASH_CHILD: JSON.stringify(cfg), INSTANCE_ID: "subtask-kill9-instance" };
  delete env.NODE_TEST_CONTEXT;
  const proc = spawn(process.execPath, ["--import", "tsx", CHILD, mode], { env, stdio: ["ignore", "pipe", "pipe"] });
  children.push(proc);
  let err = "";
  proc.stderr!.on("data", (d) => (err += String(d)));
  const lines: any[] = [];
  createInterface({ input: proc.stdout! }).on("line", (l) => {
    try {
      lines.push(JSON.parse(l));
    } catch {
      err += l + "\n";
    }
  });
  const exited = new Promise<number | null>((r) => proc.on("exit", (code) => r(code)));
  return {
    proc,
    exited,
    stderr: () => err,
    async next(pred, timeoutMs = WAIT_CAP_MS) {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const hit = lines.find(pred);
        if (hit) return hit;
        if (proc.exitCode !== null || proc.signalCode !== null) throw new Error(`子进程（${mode}）已退出：${proc.exitCode}\n${err.slice(-3000)}`);
        if (Date.now() > deadline) throw new Error(`等子进程（${mode}）输出超时\n${err.slice(-3000)}`);
        await new Promise((r) => setTimeout(r, 100));
      }
    },
  };
}

async function seed(chatBase: string) {
  const { addResource, id, now } = await import("../server/store.ts");
  await addResource(ctx, "provider", "子任务崩溃模型", {
    protocol: "openai" as const,
    baseUrl: chatBase + "/v1",
    model: "subtask-kill9-model",
    contextWindow: 16000,
    inputCost: 0,
    outputCost: 0,
    cacheRetention: "short" as const,
    supportsReasoning: false,
    supportsImages: false,
    maxRetries: 0,
  }, "fixture-only-key");
  const { ensureKumiAgent } = await import("../server/engine/kumi.ts");
  const kumiId = await ensureKumiAgent(ctx);
  const sessionId = "session_subtask_k9_" + id("s");
  await insertRow("sessions", { id: sessionId, workspaceId: ctx.workspaceId, agentId: kumiId, name: "k9", createdAt: now(), updatedAt: now(), createdBy: ctx.userId });
  return { workspaceId: ctx.workspaceId, userId: ctx.userId, agentId: kumiId, sessionId, text: "分别分析甲平台和乙平台上周表现再出总复盘" };
}

test("kill -9：一件子任务做完、另一件做到一半时被杀，重启后找回同一批子任务续跑；做完的不重做，子任务只交一次，用量不重复", async () => {
  let hangB = true;
  const tasks = [
    { title: "甲平台", goal: "分析甲平台上周表现", tools: ["search_memory"] },
    { title: "乙平台", goal: "分析乙平台上周表现", tools: ["search_memory"] },
  ];
  const chat = await startChat((r) => {
    if (r.who === "A") return { text: "甲答案：ROAS 2.1" };
    if (r.who === "B") return hangB ? "hang" : { text: "乙答案：ROAS 0.8" };
    if (r.who === "other") return { text: "标题" };
    // 汇总只写各件交回的结论（不照抄工具结果的原文：原文里的字段名会被运行保护当成实现细节外露、要求重写）
    if (r.lastRole === "tool") {
      const parsed = JSON.parse(r.lastText.slice(r.lastText.indexOf("{"), r.lastText.lastIndexOf("}") + 1));
      return { text: "总复盘：" + parsed.subtasks.map((x: any) => x.result).join("；") };
    }
    return { call: { name: "run_subtasks", args: { tasks } } };
  });
  try {
    const cfg = await seed(chat.base);
    const a = startChild("start", cfg);
    const { started: runId } = await a.next((m) => m.started);
    await chat.waitFor((r) => r.who === "B");
    // 甲做完、乙在途
    let rows: any[] = [];
    await waitUntil(async () => {
      rows = await findRows<any>("runs", { parentRunId: runId });
      return rows.length === 2 && rows.some((x) => x.status === "completed") ? true : undefined;
    }, () => "甲做完、乙在途：" + JSON.stringify(rows.map((x) => [x.id, x.status])));
    assert.equal(rows.length, 2, JSON.stringify(rows.map((x) => [x.id, x.status])));
    const doneA = rows.find((x) => x.status === "completed");
    const runningB = rows.find((x) => x.status === "running");
    assert.ok(doneA && runningB, JSON.stringify(rows.map((x) => x.status)));
    a.proc.kill("SIGKILL");
    await a.exited;
    assert.equal(a.proc.signalCode, "SIGKILL");
    hangB = false;

    const b = startChild("restart", { ...cfg, runId });
    const r = await b.next((m) => "resumed" in m);
    assert.equal(r.resumed, 1, "启动接管接上了父运行");
    await b.next((m) => m.settled === runId);
    assert.equal(await b.exited, 0, b.stderr().slice(-3000));

    const parent = await findRow<any>("runs", { id: runId });
    assert.equal(parent.status, "completed", parent.error ?? "");
    const after = await findRows<any>("runs", { parentRunId: runId });
    assert.equal(after.length, 2, "子运行不重复");
    assert.deepEqual(new Set(after.map((x) => x.id)), new Set([doneA.id, runningB.id]), "同一批子运行号");
    for (const x of after) assert.equal(x.status, "completed", x.error ?? "");

    // 模型请求：甲 1 次（做完的不重做）；乙 2 次（挂住被杀的那次 + 重启后重发）；每次请求里子任务的目标只有一条
    const reqA = chat.requests.filter((x) => x.who === "A");
    const reqB = chat.requests.filter((x) => x.who === "B");
    assert.equal(reqA.length, 1);
    assert.equal(reqB.length, 2);
    for (const k of [...reqA, ...reqB]) assert.equal(k.body.messages.filter((m: any) => m.role === "user" && /上周表现/.test(textOf(m))).length, 1, "子任务只交一次");
    // Kumi 拿到两件的结果
    const kumi = chat.requests.filter((x) => x.who === "kumi");
    const final = kumi.at(-1)!;
    assert.match(textOf(final.body.messages.at(-1)), /甲答案：ROAS 2\.1[\s\S]*乙答案：ROAS 0\.8/);

    // 用量不重复：每件子运行只记完成的那次请求；计量各一条
    for (const x of after) {
      assert.equal(Number(x.inputTokens), 11);
      assert.equal((await findRows<any>("usage_events", { runId: x.id })).length, 1);
    }
    assert.equal((await eventsOfRun(runId, "run_finished")).length, 1);
    const started = (await eventsOfRun(runId, "subagent_started")).map((e) => JSON.parse(e.data).runId);
    assert.equal(new Set(started).size, 2, "每件只开始一次");
  } finally {
    await chat.close();
  }
});
