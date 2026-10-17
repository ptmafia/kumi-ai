// 恢复批 V1 / V2 退出标准（迁移计划 §5.3）：真的 kill -9。
//
// 子进程（tests/fixtures/durable-crash-child.ts）连同一个库跑引擎：start 发起运行，到了要测的那一步父进程 SIGKILL 它；再起一个
// restart 子进程，做 server/index.ts 启动时的接管（同一个 settleInterruptedRunsAtStartup），等运行落定。模型与工具服务跑在本进程，
// 被杀的子进程发出的请求在这里数得清。sqlite（同一个 DATA_DIR 里的库文件）与 pg（TEST_DB=pg）都跑：
//   1. 运行中被杀（模型请求进行到一半）：重启后接着把同一次运行跑完；
//   2. 等审批时被杀：重启后审批卡仍有效，批准后工具只执行一次；
//   3. 非幂等工具执行中被杀：重启后不重跑，模型拿到 interrupted，不重复执行。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { setupTestDb, teardownTestDb, seedWorkspace, findRow, findRows, eventsOfRun } from "./helpers/db.ts";
import { startScriptedChat, startCountingTool, seedCrashScenario, type ChatReply, type ChatRequest } from "./helpers/durable-crash.ts";

await setupTestDb("durable-kill9");
after(async () => {
  for (const c of children) if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL");
  await teardownTestDb();
});

const { decideApproval } = await import("../server/engine/approval.ts");
const { ctx } = await seedWorkspace({ workspaceId: "ws_kill9", userId: "u_kill9" });
const CHILD = fileURLToPath(new URL("./fixtures/durable-crash-child.ts", import.meta.url));
const children: ChildProcess[] = [];

type Child = { proc: ChildProcess; next: (pred: (m: any) => boolean, timeoutMs?: number) => Promise<any>; exited: Promise<number | null>; stderr: () => string };

function startChild(mode: "start" | "restart", cfg: Record<string, unknown>): Child {
  // HEARTBEAT_MS=1000：重启进程对本实例号名下心跳还新鲜的运行要观察一个心跳周期（稳定性审查 I4），缩短心跳让用例不白等
  const env: NodeJS.ProcessEnv = { ...process.env, CRASH_CHILD: JSON.stringify(cfg), INSTANCE_ID: "kill9-instance", HEARTBEAT_MS: "1000" };
  delete env.NODE_TEST_CONTEXT;
  const proc = spawn(process.execPath, ["--import", "tsx", CHILD, mode], { env, stdio: ["ignore", "pipe", "pipe"] });
  children.push(proc);
  let err = "";
  proc.stderr!.on("data", (d) => (err += String(d)));
  const lines: any[] = [];
  const waiters: (() => void)[] = [];
  createInterface({ input: proc.stdout! }).on("line", (l) => {
    try {
      lines.push(JSON.parse(l));
    } catch {
      return;
    }
    for (const w of waiters.splice(0)) w();
  });
  const exited = new Promise<number | null>((r) => proc.on("exit", (code) => r(code)));
  void exited.then(() => {
    for (const w of waiters.splice(0)) w();
  });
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
        await new Promise<void>((r) => {
          waiters.push(r);
          setTimeout(r, 200);
        });
      }
    },
  };
}

/** kill -9，等它真的没了 */
async function kill9(c: Child): Promise<void> {
  c.proc.kill("SIGKILL");
  await c.exited;
  assert.equal(c.proc.signalCode, "SIGKILL");
}

async function poll<T>(f: () => Promise<T | undefined>, what: string, timeoutMs = 30_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await f();
    if (v !== undefined) return v;
    if (Date.now() > deadline) throw new Error("等待超时：" + what);
    await new Promise((r) => setTimeout(r, 50));
  }
}

const toolResult = (r: ChatRequest) => (r.lastRole === "tool" ? r.lastText : "");

async function setup(label: string, approval: boolean, reply: (r: ChatRequest) => ChatReply) {
  const chat = await startScriptedChat(reply);
  const tool = await startCountingTool();
  const seeded = await seedCrashScenario(ctx, { chatBase: chat.base, toolUrl: tool.url, approval, label });
  const cfg = { workspaceId: ctx.workspaceId, userId: ctx.userId, agentId: seeded.agentId, sessionId: seeded.sessionId };
  return { chat, tool, cfg, ...seeded, close: async () => (await chat.close(), await tool.close()) };
}

/** 重启：起 restart 子进程（启动接管），等它报告接上了几个 */
async function restart(cfg: Record<string, unknown>, runId: string): Promise<Child> {
  const c = startChild("restart", { ...cfg, runId });
  const r = await c.next((m) => "resumed" in m);
  assert.equal(r.resumed, 1, "启动接管接上了这次运行");
  return c;
}

test("kill -9：运行中（模型请求进行到一半）被杀，重启后接着把同一次运行跑完", async () => {
  let hang = true;
  const s = await setup("k9-generation", false, () => (hang ? { type: "hang" } : { type: "text", text: "续跑完成" }));
  try {
    const a = startChild("start", s.cfg);
    const { started: runId } = await a.next((m) => m.started);
    await s.chat.waitFor(1, 60_000);
    await kill9(a);
    hang = false;
    const row0 = await findRow("runs", { id: runId });
    assert.equal(row0.status, "running", "被杀时运行还在途");
    const b = await restart(s.cfg, runId);
    await b.next((m) => m.settled === runId);
    assert.equal(await b.exited, 0, b.stderr().slice(-2000));
    const row = await findRow("runs", { id: runId });
    assert.equal(row.status, "completed", row.error ?? "");
    assert.equal(s.chat.requests.length, 2, "重启后重发了一次模型请求，接着跑完");
    assert.equal((await findRow("sessions", { id: s.sessionId })).activeRun, null);
    assert.equal((await eventsOfRun(runId, "run_finished")).length, 1);
  } finally {
    await s.close();
  }
});

test("kill -9：等审批时被杀，重启后审批卡仍有效，批准后工具只执行一次", async () => {
  const s = await setup("k9-approval", true, (r) => (toolResult(r) ? { type: "text", text: "订单已记录" } : { type: "tool" }));
  try {
    const a = startChild("start", s.cfg);
    const { started: runId } = await a.next((m) => m.started);
    const card = await poll(async () => (await findRows("actions", { runId })).find((x: any) => x.status === "awaiting_approval"), "审批卡出现");
    // 卡片的事件也要落库了再杀（用户看到了这张卡）：确认行先写库、approval_required 事件异步写入，负载高时行有了事件还没落库，
    // 这时杀掉就只剩重启后发的那一条，下面「重新发出（第 2 条）」永远等不到——并行跑全量时偶发超时，留下的运行又让下一个用例接管到 2 个
    await poll(async () => ((await eventsOfRun(runId, "approval_required")).some((e) => JSON.parse(e.data).actionId === card.id) ? true : undefined), "审批卡的事件落库");
    await kill9(a);
    assert.equal((await findRow("actions", { id: card.id })).status, "awaiting_approval");
    const b = await restart(s.cfg, runId);
    // 重启后钩子重跑，同一张卡重新发出（动作号由 memo 定下，不变）
    await poll(async () => ((await eventsOfRun(runId, "approval_required")).filter((e) => JSON.parse(e.data).actionId === card.id).length >= 2 ? true : undefined), "重启后审批卡重新发出");
    assert.equal((await findRows("actions", { runId })).length, 1, "没有第二张卡");
    assert.equal(s.tool.calls(), 0);
    await decideApproval(ctx, card.id, true);
    await b.next((m) => m.settled === runId);
    assert.equal(await b.exited, 0, b.stderr().slice(-2000));
    const row = await findRow("runs", { id: runId });
    assert.equal(row.status, "completed", row.error ?? "");
    assert.equal(s.tool.calls(), 1, "工具只执行一次");
    assert.equal((await findRow("actions", { id: card.id })).status, "completed");
  } finally {
    await s.close();
  }
});

test("kill -9：非幂等工具执行中被杀，重启后模型拿到 interrupted，不重复执行", async () => {
  const s = await setup("k9-tool", false, (r) => (toolResult(r) ? { type: "text", text: "我先核实一下这单有没有记上" } : { type: "tool" }));
  try {
    s.tool.setHang(true);
    const a = startChild("start", s.cfg);
    const { started: runId } = await a.next((m) => m.started);
    await s.tool.waitFor(1, 60_000);
    await kill9(a);
    s.tool.setHang(false);
    const b = await restart(s.cfg, runId);
    await b.next((m) => m.settled === runId);
    assert.equal(await b.exited, 0, b.stderr().slice(-2000));
    const row = await findRow("runs", { id: runId });
    assert.equal(row.status, "completed", row.error ?? "");
    assert.equal(s.tool.calls(), 1, "不重复执行");
    const last = s.chat.requests.at(-1)!;
    assert.equal(last.lastRole, "tool");
    assert.match(last.lastText, /interrupted and may have partially run/, "模型拿到 interrupted");
    assert.equal((await findRows("interrupted_effects", { sessionId: s.sessionId })).length, 1, "记进中断记录：同参数重调先问人");
    assert.equal((await eventsOfRun(runId, "interrupted_effects")).length, 1, "会话里提示结果未知");
  } finally {
    await s.close();
  }
});
