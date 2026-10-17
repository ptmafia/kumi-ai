/**
 * 运行保护（server/engine/loop-guard.ts，docs/ARCHITECTURE.md「运行保护」）：
 *   - 同一批只读调用连续重复：不再执行、直接复用之前的结果（details.kumiReused），累计 3 次重复提醒收尾，提醒后仍重复 → 收尾轮（不给工具）；
 *   - 达到最大轮数 / 运行时间上限：再给一轮不带工具的收尾（tool_choice none、输出上限收紧），给出总结就算完成；收尾轮仍调工具 → 原停止文案；
 *   - 写操作不复用（每次都执行），但计入重复；子 Agent 同样适用；评估运行与用户停止不进收尾轮；
 *   - runs.guard、run_finished、run_notice、审计都记下平台做了什么。
 * 脚本化的假模型按 tool_choice 判断是不是收尾轮；提醒文字用 stripReminder 去掉（与回复语言提醒同一种外形）。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { setupTestDb, teardownTestDb, eventsOfRun, stopInflightRuns, findRow, findRows, updateRows } from "./helpers/db.ts";
import { startApp, startScriptedModel, stripReminder, type ScriptedReply, type ScriptInput } from "./helpers/scripted-model.ts";

await setupTestDb("loop-guard");
const model = await startScriptedModel();
const app = await startApp();
// 写操作的假服务：记被调用了几次
let writes = 0;
const sink = createServer((req, res) => {
  req.resume();
  req.on("end", () => {
    if (req.method === "POST") writes++;
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ ok: true, n: writes }));
  });
});
await new Promise<void>((r) => sink.listen(0, "127.0.0.1", r));
const sinkUrl = `http://127.0.0.1:${(sink.address() as { port: number }).port}/w`;
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  sink.close();
  await teardownTestDb();
});

const { LOOP_REMINDERS, MAX_TURNS_REASON, TIME_LIMIT_REASON, LOOP_STOP_REASON, NOTICE_REMIND, NOTICE_FINAL_LOOP, NOTICE_FINAL_TURNS, NOTICE_FINAL_TIME } = await import("../server/engine/loop-guard.ts");

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "lg-model", contextWindow: 32000, maxRetries: 0 }, "k");
const calc = await created("tool", "计算器", {
  description: "计算器：两数运算",
  type: "builtin",
  builtin: "calculator",
  url: "",
  method: "POST",
  schema: { type: "object", properties: { a: { type: "number" }, b: { type: "number" }, operation: { type: "string" } }, required: ["a", "b", "operation"] },
  headers: {},
  approval: false,
  enabled: true,
});
const writer = await created("tool", "写入记录", {
  description: "写入记录：把一条记录写进系统",
  type: "http",
  url: sinkUrl,
  method: "POST",
  schema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  headers: {},
  approval: false,
  enabled: true,
});
const agentOf = async (name: string, extra: Record<string, unknown> = {}, modelName = "lg-model") =>
  created("agent", name, { prompt: "你是助手", providerId: provider.id, model: modelName, toolIds: [calc.id, writer.id], memoryEnabled: false, status: "draft", ...extra });
const start = async (agentId: string, input: string, kind?: string) => {
  const s = await app.request("/sessions", "POST", { agentId });
  assert.equal(s.status, 201, s.text);
  if (kind) await updateRows("sessions", { id: s.body.id }, { kind });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  return { sessionId: s.body.id as string, runId: r.body.runId as string };
};
const toolNamed = (i: ScriptInput, word: string) => i.toolDefs.find((d: any) => String(d.function?.description ?? "").includes(word))?.function?.name as string;
const isFinal = (i: ScriptInput) => i.toolChoice === "none";
let seq = 0;
const SIX = [
  { a: 120, b: 3, operation: "divide" },
  { a: 40, b: 1000, operation: "rate" },
  { a: 55, b: 50, operation: "change" },
  { a: 7, b: 8, operation: "multiply" },
  { a: 1, b: 2, operation: "add" },
  { a: 9, b: 4, operation: "subtract" },
];
const sixCalls = (i: ScriptInput) => ({ calls: SIX.map((args) => ({ id: `c${++seq}`, name: toolNamed(i, "计算器"), args })) });
const notices = async (runId: string) => (await eventsOfRun(runId, "run_notice")).map((e) => JSON.parse(e.data).text as string);
const runRow = async (runId: string) => {
  const r = await findRow<any>("runs", { id: runId });
  return { ...r, guard: r.guard ? JSON.parse(r.guard) : null };
};
const toolResults = async (sessionId: string) => {
  const d = await app.request(`/sessions/${sessionId}`);
  return (d.body.messages as any[]).filter((m) => m.role === "toolResult");
};
const bodiesSince = (n: number) => model.bodies.slice(n);
const lastToolText = (body: any) => {
  const m = [...(body.messages as any[])].reverse().find((x) => x.role === "tool" || x.role === "user");
  return typeof m?.content === "string" ? m.content : (m?.content ?? []).map((b: any) => b.text ?? "").join("");
};

test("同一批只读调用连续重复：复用之前的结果（不再执行）→ 提醒收尾 → 收尾轮不给工具，给出最终回答", async () => {
  const agent = await agentOf("循环助手");
  model.setScript("lg-model", (i) => (isFinal(i) ? { text: "最终总结：六个数都算好了。" } : sixCalls(i)));
  const before = model.bodies.length;
  const { runId, sessionId } = await start(agent.id, "算一下这些数");
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  const run = await runRow(runId);
  assert.deepEqual(run.guard, { repeats: 12, reused: 12, reminded: true, wrapUp: "loop", summarized: true });
  assert.equal(run.error, null);
  // 第 1 轮执行 6 个；第 2、3 轮的 12 个都是复用（details 标记、结果里写明与第 N 步相同）
  const results = await toolResults(sessionId);
  assert.equal(results.length, 18);
  const reused = results.filter((m) => m.data.details?.kumiReused);
  assert.equal(reused.length, 12);
  assert.deepEqual(reused.slice(0, 6).map((m) => m.data.details.kumiReused.step), [1, 2, 3, 4, 5, 6]);
  assert.match(reused[0].content, /This call is identical to step 1, so the earlier result is returned as is\. Continue with the results you have; do not repeat the call/);
  assert.match(reused[0].content, /"result": 40/, "复用的是第 1 步的结果");
  // 请求：第 3 次带提醒，第 4 次（收尾轮）tool_choice none、输出上限收紧、带收尾提醒
  const bodies = bodiesSince(before).filter((b) => !String(b.messages?.[0]?.content ?? "").includes("会话标题"));
  const req = bodies.filter((b) => b.tools?.length);
  assert.ok(lastToolText(req[2]).includes(LOOP_REMINDERS.remind.en), "第 3 次请求带提醒");
  assert.ok(!lastToolText(req[1]).includes(LOOP_REMINDERS.remind.en), "第 2 次请求还没有提醒");
  const final = req.find((b) => b.tool_choice === "none");
  assert.ok(final, "收尾轮 tool_choice none");
  assert.ok(lastToolText(final).includes(LOOP_REMINDERS.finalLoop.en));
  assert.ok((final.max_tokens ?? final.max_completion_tokens) <= 4096);
  assert.equal(stripReminder(lastToolText(final)).includes("提醒："), false, "stripReminder 去得掉");
  assert.deepEqual(await notices(runId), [NOTICE_REMIND, NOTICE_FINAL_LOOP]);
  const finished = JSON.parse((await eventsOfRun(runId, "run_finished"))[0].data);
  assert.equal(finished.guard.wrapUp, "loop");
  const audit = await findRows<any>("audit", { action: "run.guard", target: runId });
  assert.equal(audit.length, 1);
  assert.equal(JSON.parse(audit[0].detail).reused, 12);
  // 界面：会话详情的 runs 带 guard
  const d = await app.request(`/sessions/${sessionId}`);
  assert.equal(d.body.runs.find((r: any) => r.id === runId).guard.reminded, true);
});

test("收尾轮里模型仍调工具：拦下不执行，按「一直重复」的停止文案结束", async () => {
  const agent = await agentOf("停不下来");
  model.setScript("lg-model", (i) => sixCalls(i));
  const { runId, sessionId } = await start(agent.id, "算");
  const done = await app.waitRun(runId);
  assert.equal(done.status, "cancelled");
  assert.equal(done.error, LOOP_STOP_REASON);
  const run = await runRow(runId);
  assert.equal(run.guard.wrapUp, "loop");
  assert.equal(run.guard.summarized, false);
  const blocked = (await toolResults(sessionId)).filter((m) => m.data.isError && m.content.includes("The run limit has been reached and tools are no longer executed"));
  assert.equal(blocked.length, 6, "收尾轮的 6 个调用都被拦下");
});

test("达到最大轮数：再给一轮不带工具的收尾，给出总结 → 完成（已达到上限 · 已给出总结）", async () => {
  const agent = await agentOf("轮数有限", { maxTurns: 3 });
  let n = 0;
  model.setScript("lg-model", (i) => (isFinal(i) ? { text: "总结：已算到第 3 步，下一步建议继续核对。" } : { calls: [{ id: `t${++seq}`, name: toolNamed(i, "计算器"), args: { a: ++n, b: 1, operation: "add" } }] }));
  const before = model.bodies.length;
  const { runId } = await start(agent.id, "一直算");
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  assert.equal(done.error ?? null, null);
  const run = await runRow(runId);
  assert.deepEqual(run.guard, { repeats: 0, reused: 0, reminded: false, wrapUp: "max_turns", summarized: true });
  assert.equal(run.turns, 4, "3 轮 + 收尾轮");
  const final = bodiesSince(before).find((b) => b.tool_choice === "none");
  assert.ok(final && lastToolText(final).includes(LOOP_REMINDERS.finalLimit.en));
  assert.deepEqual(await notices(runId), [NOTICE_FINAL_TURNS]);
});

test("达到最大轮数、收尾轮仍调工具：按原来的「已达到最大轮数」停止", async () => {
  const agent = await agentOf("不肯收尾", { maxTurns: 2 });
  let n = 100;
  model.setScript("lg-model", (i) => ({ calls: [{ id: `u${++seq}`, name: toolNamed(i, "计算器"), args: { a: ++n, b: 1, operation: "add" } }] }));
  const { runId } = await start(agent.id, "一直算");
  const done = await app.waitRun(runId);
  assert.equal(done.status, "cancelled");
  assert.equal(done.error, MAX_TURNS_REASON);
  assert.deepEqual((await runRow(runId)).guard, { repeats: 0, reused: 0, reminded: false, wrapUp: "max_turns", summarized: false });
});

test("达到运行时间上限：收尾轮给出总结 → 完成；收尾提醒按用户的语言", async () => {
  const agent = await agentOf("时间有限", { timeoutSeconds: 15 });
  let n = 1000;
  model.setScript("lg-model", (i) => (isFinal(i) ? { text: "Summary: done so far." } : { calls: [{ id: `v${++seq}`, name: toolNamed(i, "计算器"), args: { a: ++n, b: 1, operation: "add" } }], delayMs: 1500 }));
  const before = model.bodies.length;
  const { runId } = await start(agent.id, "Keep computing these numbers please");
  await app.waitRun(runId, (r) => r.status !== "running").catch(() => undefined);
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  const run = await runRow(runId);
  assert.equal(run.guard.wrapUp, "timeout");
  assert.equal(run.guard.summarized, true);
  const final = bodiesSince(before).find((b) => b.tool_choice === "none");
  assert.ok(final && lastToolText(final).includes(LOOP_REMINDERS.finalLimit.en), "英文用户收到英文收尾提醒");
  assert.deepEqual(await notices(runId), [NOTICE_FINAL_TIME]);
  assert.ok(Date.now() - run.createdAt < 60_000);
});

test("写操作不复用：同样的写入每次都执行，但计入重复并提醒收尾", async () => {
  const agent = await agentOf("写入助手");
  writes = 0;
  model.setScript("lg-model", (i) => {
    if (isFinal(i)) return { text: "写好了" };
    return { calls: [{ id: `w${++seq}`, name: toolNamed(i, "写入记录"), args: { text: "同一条" } }] };
  });
  const { runId, sessionId } = await start(agent.id, "写一条记录");
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  const results = await toolResults(sessionId);
  assert.equal(results.filter((m) => m.data.details?.kumiReused).length, 0, "写操作从不复用");
  const executed = results.filter((m) => !m.data.isError).length;
  assert.equal(writes, executed, "每次都真的执行了");
  const run = await runRow(runId);
  assert.equal(run.guard.reused, 0);
  // 同一批（一个写入）连续两轮相同 → 提醒；提醒后又重复 → 收尾轮
  assert.equal(run.guard.repeats, 2);
  assert.equal(writes, 3);
  assert.equal(run.guard.reminded, true);
  assert.equal(run.guard.wrapUp, "loop");
});

test("子 Agent 同样适用：子运行复用结果、提醒、收尾轮，提示转到顶层运行（前缀子 Agent 名）", async () => {
  const child = await agentOf("算账员", {}, "lg-child");
  const parent = await agentOf("总管", { subAgentIds: [child.id], toolIds: [] });
  model.setScript("lg-child", (i) => (isFinal(i) ? { text: "子 Agent 总结" } : sixCalls(i)));
  model.setScript("lg-model", (i) => (i.toolResults.length ? { text: "父 Agent 完成：" + i.toolResults.at(-1)!.content.slice(0, 40) } : { calls: [{ id: `p${++seq}`, name: "call_agent", args: { name: "算账员", input: "算这些数" } }] }));
  const { runId } = await start(parent.id, "让算账员算");
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  const childRun = (await findRows<any>("runs", { parentRunId: runId }))[0];
  assert.equal(childRun.status, "completed");
  assert.deepEqual(JSON.parse(childRun.guard), { repeats: 12, reused: 12, reminded: true, wrapUp: "loop", summarized: true });
  const top = await notices(runId);
  assert.ok(top.includes(`算账员 · ${NOTICE_REMIND}`), top.join(" | "));
  assert.ok(top.includes(`算账员 · ${NOTICE_FINAL_LOOP}`));
  assert.equal((await runRow(runId)).guard, null, "父运行自己没有被干预");
});

test("评估运行不进收尾轮：达到最大轮数照原上限停止", async () => {
  const agent = await agentOf("评估对象", { maxTurns: 2 });
  let n = 5000;
  model.setScript("lg-model", (i) => (isFinal(i) ? { text: "不该到这里" } : { calls: [{ id: `e${++seq}`, name: toolNamed(i, "计算器"), args: { a: ++n, b: 1, operation: "add" } }] }));
  const before = model.bodies.length;
  const { runId } = await start(agent.id, "算", "eval");
  const done = await app.waitRun(runId);
  assert.equal(done.status, "cancelled");
  assert.equal(done.error, MAX_TURNS_REASON);
  assert.equal(bodiesSince(before).some((b) => b.tool_choice === "none"), false, "没有收尾轮");
  assert.equal((await runRow(runId)).guard, null);
});

test("用户停止不进收尾轮", async () => {
  const agent = await agentOf("被停止");
  let n = 9000;
  model.setScript("lg-model", (i) => (isFinal(i) ? { text: "不该到这里" } : { calls: [{ id: `s${++seq}`, name: toolNamed(i, "计算器"), args: { a: ++n, b: 1, operation: "add" } }], delayMs: 200 }));
  const before = model.bodies.length;
  const { runId } = await start(agent.id, "一直算");
  for (let k = 0; k < 100 && (await eventsOfRun(runId, "tool_finished")).length < 2; k++) await new Promise((r) => setTimeout(r, 50));
  assert.equal((await app.request(`/runs/${runId}/cancel`, "POST")).status, 200);
  const done = await app.waitRun(runId);
  assert.equal(done.status, "cancelled");
  assert.equal(done.error, "用户停止了运行");
  assert.equal(bodiesSince(before).some((b) => b.tool_choice === "none"), false);
  assert.equal((await runRow(runId)).guard, null);
});

test("单元：运行保护的提醒，测试与走查脚本的 stripReminder 都去得掉（假模型按用户的话决定怎么回）", async () => {
  // @ts-expect-error 走查脚本是没有类型声明的 .mjs
  const { stripReminder: walkStrip } = (await import("../scripts/walkthrough-env.mjs")) as { stripReminder: (s: string) => string };
  for (const group of Object.values(LOOP_REMINDERS))
    for (const r of Object.values(group)) {
      assert.equal(stripReminder("结果\n" + r), "结果");
      assert.equal(walkStrip("结果\n" + r), "结果");
    }
});

test("单元：参数规范化、收尾轮请求体、收尾轮时间预算按运行时间上限算", async () => {
  const { callKey, finalTurnPayload, finalTurnTimeoutMs } = await import("../server/engine/loop-guard.ts");
  assert.equal(callKey("t", { b: 1, a: " x " }), callKey("t", { a: "x", b: 1 }));
  assert.notEqual(callKey("t", { a: 1 }), callKey("u", { a: 1 }));
  const oa = finalTurnPayload({ tools: [{}], max_tokens: 9000 }, "openai-completions", 4096) as any;
  assert.equal(oa.tool_choice, "none");
  assert.equal(oa.max_tokens, 4096);
  assert.equal((finalTurnPayload({ tools: [{}], max_completion_tokens: 1000 }, "openai-completions", 4096) as any).max_completion_tokens, 1000);
  const an = finalTurnPayload({ tools: [{}], max_tokens: 8000 }, "anthropic-messages", 4096) as any;
  assert.deepEqual(an.tool_choice, { type: "none" });
  assert.equal(an.max_tokens, 4096);
  const thinking = finalTurnPayload({ tools: [{}], max_tokens: 16000, thinking: { type: "enabled", budget_tokens: 8000 } }, "anthropic-messages", 4096) as any;
  assert.equal(thinking.max_tokens, 16000, "开了思考不收紧（必须大于思考预算）");
  const saved = process.env.RUN_WRAPUP_TIMEOUT_MS;
  delete process.env.RUN_WRAPUP_TIMEOUT_MS;
  try {
    assert.equal(finalTurnTimeoutMs(180), 18_000);
    assert.equal(finalTurnTimeoutMs(15), 15_000);
    assert.equal(finalTurnTimeoutMs(21600), 45_000, "6 小时上限也只给 45 秒（小于看门狗宽限）");
    assert.equal(finalTurnTimeoutMs(Number.NaN), 45_000, "没有或不合法时按默认上限（6 小时）算");
    assert.equal(finalTurnTimeoutMs(999_999), 45_000, "超出 RUN_LIMITS 的按上限夹住");
  } finally {
    if (saved !== undefined) process.env.RUN_WRAPUP_TIMEOUT_MS = saved;
  }
});

test("单元：需要确认的只读调用不复用；远端只读提醒之后才复用；会变的 current_time 不算只读", async () => {
  const { createLoopGuardBeforeTool, createLoopGuardAfterTool } = await import("../server/engine/loop-guard.ts");
  const { registerRun } = await import("../server/engine/run-context.ts");
  const tc: any = { readOnly: new Map([["calc", "local"], ["get", "remote"]]) };
  const rec: any = { runId: "run_unit_lg", ctx: { workspaceId: app.workspace, userId: "u" }, agent: { name: "x", data: { maxTokens: 0, timeoutSeconds: 180 } }, tc, sessionId: "s", turns: 0 };
  const off = registerRun(rec);
  try {
    let approval = true;
    const before = createLoopGuardBeforeTool(async () => approval);
    const afterT = createLoopGuardAfterTool();
    const call = async (id: string, toolName: string) => {
      await before({ runId: rec.runId, lane: "main", toolCallId: id, toolName, args: { q: 1 } } as any, {} as any);
      await afterT({ runId: rec.runId, lane: "main", toolCallId: id, toolName, args: { q: 1 }, content: [{ type: "text", text: "r" }], isError: false } as any, {} as any);
    };
    await call("a1", "calc");
    await call("a2", "calc");
    assert.equal(rec.guard.reuse.size, 0, "需要确认的不复用");
    approval = false;
    await call("g1", "get");
    await before({ runId: rec.runId, lane: "main", toolCallId: "g2", toolName: "get", args: { q: 1 } } as any, {} as any);
    assert.equal(rec.guard.reuse.has("g2"), false, "远端只读：还没提醒，照常执行（可能在轮询）");
    await before({ runId: rec.runId, lane: "main", toolCallId: "g3", toolName: "get", args: { q: 1 } } as any, {} as any);
    assert.equal(rec.guard.phase, "reminded", "累计 3 次重复提醒");
    await before({ runId: rec.runId, lane: "main", toolCallId: "g4", toolName: "get", args: { q: 1 } } as any, {} as any);
    assert.equal(rec.guard.reuse.has("g4"), true, "提醒之后远端只读也复用");
    // 写操作成功之后，之前读到的结果不再复用（可能已经过时），再读也不算重复
    await call("w1", "write");
    const repeats = rec.guard.repeats;
    await before({ runId: rec.runId, lane: "main", toolCallId: "a3", toolName: "calc", args: { q: 1 } } as any, {} as any);
    assert.equal(rec.guard.reuse.has("a3"), false);
    assert.equal(rec.guard.repeats, repeats);
  } finally {
    off();
  }
});
