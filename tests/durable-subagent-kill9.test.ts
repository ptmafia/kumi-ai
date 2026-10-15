// 恢复批 V3 退出标准（迁移计划 §5.3）：子 Agent 运行中被 kill -9，重启后父子都续完、用量不重复。
//
// 子进程用 V1 的夹具（tests/fixtures/durable-crash-child.ts）：start 发起父运行，父 Agent 调 call_agent 把子任务交给子 Agent，
// 子 Agent 的模型请求挂住时父进程 SIGKILL 它；restart 做 server/index.ts 启动时的接管，父运行 resume——call_agent（durableReplay
// "safe"）重跑，按任务拥有的子会话与 requestId 找回同一个子运行，子 conversation 里没跑完的生成重发请求，答完交回父 Agent。
// 模型服务跑在本进程，被杀的进程发出的请求在这里数得清。sqlite（同一个 DATA_DIR 的库文件）与 pg（TEST_DB=pg）都跑。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type ServerResponse } from "node:http";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { setupTestDb, teardownTestDb, seedWorkspace, findRow, findRows, insertRow, eventsOfRun } from "./helpers/db.ts";

await setupTestDb("durable-subagent-kill9");
const children: ChildProcess[] = [];
after(async () => {
  for (const c of children) if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL");
  await teardownTestDb();
});

const { ctx } = await seedWorkspace({ workspaceId: "ws_sub_kill9", userId: "u_sub_kill9" });
const CHILD = fileURLToPath(new URL("./fixtures/durable-crash-child.ts", import.meta.url));
/** 后台子 Agent 场景的子进程：重启后等会话里的后台任务做完 */
const BG_CHILD = fileURLToPath(new URL("./fixtures/durable-subagent-child.ts", import.meta.url));

// ---------------------------------------------------------------- 模型服务：按系统提示词分父 / 子

type Req = { who: "parent" | "child"; lastRole: string; lastText: string; body: any };
const textOf = (m: any): string => (typeof m?.content === "string" ? m.content : Array.isArray(m?.content) ? m.content.map((c: any) => c?.text ?? "").join("") : "");

async function startChat(reply: (r: Req, n: { parent: number; child: number }) => { text: string } | { call: { name: string; args: unknown } } | "hang") {
  const requests: Req[] = [];
  const hung = new Set<ServerResponse>();
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    const messages: any[] = body.messages ?? [];
    const system = messages.filter((m) => m.role === "system").map(textOf).join("\n");
    const last = messages[messages.length - 1];
    const r: Req = { who: system.includes("你是子助手") ? "child" : "parent", lastRole: last?.role ?? "", lastText: textOf(last), body };
    requests.push(r);
    const out = reply(r, { parent: requests.filter((x) => x.who === "parent").length, child: requests.filter((x) => x.who === "child").length });
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const chunk = (delta: unknown, finish: string | null = null) =>
      res.write("data: " + JSON.stringify({ id: "chatcmpl-k9", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] }) + "\n\n");
    chunk({ role: "assistant" });
    if (out === "hang") {
      hung.add(res);
      res.on("close", () => hung.delete(res));
      return;
    }
    if ("call" in out) {
      chunk({ tool_calls: [{ index: 0, id: "call_sub_k9", type: "function", function: { name: out.call.name, arguments: JSON.stringify(out.call.args) } }] });
      chunk({}, "tool_calls");
    } else {
      chunk({ content: out.text });
      chunk({}, "stop");
    }
    const usage = r.who === "child" ? { prompt_tokens: 11, completion_tokens: 3, total_tokens: 14 } : { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 };
    res.write("data: " + JSON.stringify({ id: "chatcmpl-k9", object: "chat.completion.chunk", created: 1, model: body.model, choices: [], usage }) + "\n\n");
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    base: "http://127.0.0.1:" + (server.address() as any).port,
    requests,
    async waitFor(pred: (r: Req) => boolean, timeoutMs = 60_000) {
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

// ---------------------------------------------------------------- 子进程

type Child = { proc: ChildProcess; next: (pred: (m: any) => boolean, timeoutMs?: number) => Promise<any>; exited: Promise<number | null>; stderr: () => string };

function startChild(mode: "start" | "restart", cfg: Record<string, unknown>, script = CHILD): Child {
  // HEARTBEAT_MS=1000：重启进程对本实例号名下心跳还新鲜的运行要观察一个心跳周期（稳定性审查 I4），缩短心跳让用例不白等
  const env: NodeJS.ProcessEnv = { ...process.env, CRASH_CHILD: JSON.stringify(cfg), INSTANCE_ID: "sub-kill9-instance", HEARTBEAT_MS: "1000" };
  delete env.NODE_TEST_CONTEXT;
  const proc = spawn(process.execPath, ["--import", "tsx", script, mode], { env, stdio: ["ignore", "pipe", "pipe"] });
  children.push(proc);
  let err = "";
  proc.stderr!.on("data", (d) => (err += String(d)));
  const lines: any[] = [];
  createInterface({ input: proc.stdout! }).on("line", (l) => {
    try {
      lines.push(JSON.parse(l));
    } catch {
      err += l + "\n"; // 日志行：出错时一并打印
    }
  });
  const exited = new Promise<number | null>((r) => proc.on("exit", (code) => r(code)));
  return {
    proc,
    exited,
    stderr: () => err,
    async next(pred, timeoutMs = 60_000) {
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

async function seed(chatBase: string, label: string) {
  const { addResource, id, now } = await import("../server/store.ts");
  const provider = await addResource(ctx, "provider", "子 Agent 崩溃模型 " + label, {
    protocol: "openai" as const,
    baseUrl: chatBase + "/v1",
    model: "sub-kill9-model",
    contextWindow: 16000,
    inputCost: 0,
    outputCost: 0,
    cacheRetention: "short" as const,
    supportsReasoning: false,
    supportsImages: false,
    maxRetries: 0,
  }, "fixture-only-key");
  const base = {
    description: "",
    color: "blue",
    providerId: provider.id,
    model: "",
    skillIds: [],
    toolIds: [],
    mcpIds: [],
    integrationIds: [],
    memoryEnabled: false,
    memoryWrite: false,
    artifactEnabled: false,
    sandboxTools: false,
    interactiveUi: false,
    maxTurns: 12,
    maxTokens: 4096,
    timeoutSeconds: 180,
    approvalTimeoutSeconds: 600,
    autoApprove: [],
    reasoningLevel: "off",
    temperature: 0.3,
    starters: [],
    promptTemplates: [],
    status: "ready",
  };
  const child = await addResource(ctx, "agent", "子助手", { ...base, prompt: "你是子助手", description: "做子任务", subAgentIds: [] } as never);
  const parent = await addResource(ctx, "agent", "父助手 " + label, { ...base, prompt: "你是父助手", subAgentIds: [child.id] } as never);
  const sessionId = "session_sub_k9_" + label + "_" + id("s");
  await insertRow("sessions", { id: sessionId, workspaceId: ctx.workspaceId, agentId: parent.id, name: label, createdAt: now(), updatedAt: now(), createdBy: ctx.userId });
  return { workspaceId: ctx.workspaceId, userId: ctx.userId, agentId: parent.id, sessionId, childAgentId: child.id };
}

test("kill -9：子 Agent 运行中（它的模型请求进行到一半）被杀，重启后父子都续完；子任务只交一次，用量不重复", async () => {
  let hangChild = true;
  const chat = await startChat((r) => {
    if (r.who === "child") return hangChild ? "hang" : { text: "子答案：42" };
    return r.lastRole === "tool" ? { text: "父完成：" + r.lastText } : { call: { name: "call_agent", args: { name: "子助手", input: "算一下答案" } } };
  });
  try {
    const cfg = await seed(chat.base, "k9sub");
    const a = startChild("start", cfg);
    const { started: runId } = await a.next((m) => m.started);
    await chat.waitFor((r) => r.who === "child");
    // 子运行行已经建好、在途
    const [childRow0] = await findRows<any>("runs", { parentRunId: runId });
    assert.ok(childRow0, "被杀时子运行行已建好");
    assert.equal(childRow0.status, "running");
    a.proc.kill("SIGKILL");
    await a.exited;
    assert.equal(a.proc.signalCode, "SIGKILL");
    hangChild = false;

    const b = startChild("restart", { ...cfg, runId });
    const r = await b.next((m) => "resumed" in m);
    assert.equal(r.resumed, 1, "启动接管接上了父运行");
    await b.next((m) => m.settled === runId);
    assert.equal(await b.exited, 0, b.stderr().slice(-3000));

    const parentRow = await findRow<any>("runs", { id: runId });
    assert.equal(parentRow.status, "completed", parentRow.error ?? "");
    // 只有一个子运行（重跑找回同一个），它也完成了，用的是同一个子运行号
    const childRows = await findRows<any>("runs", { parentRunId: runId });
    assert.equal(childRows.length, 1, JSON.stringify(childRows.map((x: any) => [x.id, x.status])));
    assert.equal(childRows[0].id, childRow0.id);
    assert.equal(childRows[0].status, "completed", childRows[0].error ?? "");
    assert.match(childRows[0].lane, /^conv:\d+$/);

    // 模型请求：父 2 次（委派、总结），子 2 次（被杀时挂住的那次 + 重启后重发的那次）；子任务只交给子 Agent 一次
    const parents = chat.requests.filter((x) => x.who === "parent");
    const kids = chat.requests.filter((x) => x.who === "child");
    assert.equal(parents.length, 2, JSON.stringify(parents.map((x) => x.lastRole)));
    assert.equal(kids.length, 2);
    for (const k of kids) assert.equal(k.body.messages.filter((m: any) => m.role === "user" && /算一下答案/.test(textOf(m))).length, 1, "子 conversation 里子任务只有一条");
    assert.match(textOf(parents[1].body.messages.at(-1)), /子答案：42/);

    // 用量不重复：子运行行只记子 conversation 完成的那次请求（挂住被杀的那次没有结果、不计）；父运行行不含子 Agent 的
    assert.equal(Number(childRows[0].inputTokens), 11);
    assert.equal(Number(childRows[0].outputTokens), 3);
    assert.ok(Number(parentRow.inputTokens) <= 10 && Number(parentRow.inputTokens) % 5 === 0, "父运行只记父自己的：" + parentRow.inputTokens);
    // 计量（usage_events）每次完成的请求只记一次：子运行 1 条，父运行 2 条
    const meteredChild = await findRows<any>("usage_events", { runId: childRows[0].id });
    const meteredParent = await findRows<any>("usage_events", { runId });
    assert.equal(meteredChild.length, 1, JSON.stringify(meteredChild));
    assert.equal(meteredParent.length, 2, JSON.stringify(meteredParent));
    assert.equal(meteredChild.reduce((s: number, e: any) => s + Number(e.inputTokens), 0), 11);

    // 父运行只收尾一次；子 Agent 的结束事件以完成告终
    assert.equal((await eventsOfRun(runId, "run_finished")).length, 1);
    const fin = (await eventsOfRun(runId, "subagent_finished")).map((e) => JSON.parse(e.data).status);
    assert.equal(fin.at(-1), "completed", JSON.stringify(fin));
    assert.equal((await findRow<any>("sessions", { id: cfg.sessionId })).activeRun, null);
  } finally {
    await chat.close();
  }
});

test("kill -9：后台子 Agent 做到一半被杀（父运行早已答完），重启后投递任务接着做完、结果只写回一次，用量不重复", async () => {
  let hangChild = true;
  const chat = await startChat((r) => {
    if (r.who === "child") return hangChild ? "hang" : { text: "后台答案：7" };
    return r.lastRole === "tool" ? { text: "已交给后台" } : { call: { name: "call_agent", args: { name: "子助手", input: "慢慢算", background: true } } };
  });
  try {
    const cfg = await seed(chat.base, "k9bg");
    const a = startChild("start", cfg, BG_CHILD);
    const { started: runId } = await a.next((m) => m.started);
    await chat.waitFor((r) => r.who === "child");
    // 父运行已经答完；后台子运行在途
    for (let n = 0; n < 200 && (await findRow<any>("runs", { id: runId })).status === "running"; n++) await new Promise((r) => setTimeout(r, 50));
    assert.equal((await findRow<any>("runs", { id: runId })).status, "completed");
    const [childRow0] = await findRows<any>("runs", { parentRunId: runId });
    assert.equal(childRow0.status, "running");
    a.proc.kill("SIGKILL");
    await a.exited;
    hangChild = false;

    const b = startChild("restart", cfg, BG_CHILD);
    await b.next((m) => "resumed" in m);
    await b.next((m) => m.settled === cfg.sessionId);
    assert.equal(await b.exited, 0, b.stderr().slice(-3000));

    const childRows = await findRows<any>("runs", { parentRunId: runId });
    assert.equal(childRows.length, 1);
    assert.equal(childRows[0].status, "completed", childRows[0].error ?? "");
    assert.equal(Number(childRows[0].inputTokens), 11, "挂住被杀的那次请求不计");
    const kids = chat.requests.filter((x) => x.who === "child");
    assert.equal(kids.length, 2);
    for (const k of kids) assert.equal(k.body.messages.filter((m: any) => m.role === "user" && /慢慢算/.test(textOf(m))).length, 1, "子任务只交一次");
    assert.equal((await findRows<any>("usage_events", { runId: childRows[0].id })).length, 1);
    // 结果写回会话一次
    const { readSessionDetail } = await import("../server/engine/session-read.ts");
    const detail = await readSessionDetail(ctx, cfg.sessionId);
    const reports = detail.messages.filter((m: any) => m.role === "custom" && m.data?.customType === "kumi.subagent_report");
    assert.equal(reports.length, 1, JSON.stringify(detail.messages.map((m: any) => m.role)));
    assert.match(String((reports[0].data as any).details.text), /后台答案：7/);
  } finally {
    await chat.close();
  }
});
