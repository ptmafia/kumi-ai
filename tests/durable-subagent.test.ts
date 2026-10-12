/**
 * pi-durable 迁移恢复批 V3：call_agent 的子 Agent 跑在任务拥有的子会话里。
 *   - 子 Agent 真实往返：同一个 durable 存储里多一个子 conversation（由 call_agent 的任务拥有），不新建会话；子运行行 lane = conv:<号>；
 *   - 子 Agent 用自己的系统提示词、工具与工具上下文；工具事件转发到顶层运行（名字带子 Agent 前缀）；
 *   - 用量各自计量：父运行行只有父自己的 tokens，子运行行是子 conversation 的；会话详情 / 运行详情的父运行带 subagents 合计；
 *     三层委派 A→B→C 的孙运行也合计到顶层；
 *   - 子 Agent 换了连接后再委派，打的是新连接；
 *   - 父运行停止：子 conversation 一并中止，子运行行落 cancelled，并发槽位释放；
 *   - 删除父会话：子 conversation 的存储随会话一起清掉。
 *   - 收尾批 E3 从旧运行时的 call_agent 用例迁来：子 Agent 用自己绑定的 MCP 工具；两个父运行抢最后一个并发槽位；
 *     接近饱和的委派链不自锁；子运行刚占槽位时父运行被停止；真实父 + 演示子。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns, eventsOfRun, findRow, findRows, countRows } from "./helpers/db.ts";
import { startApp, startScriptedModel } from "./helpers/scripted-model.ts";

await setupTestDb("durable-subagent");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = (modelName: string) => created("provider", "Scripted " + modelName, { protocol: "openai", baseUrl: model.base, model: modelName, contextWindow: 16000, maxRetries: 0 }, "k");
const agent = (name: string, providerId: string, modelName: string, extra: Record<string, unknown> = {}) =>
  created("agent", name, { prompt: `你是${name}`, description: `${name}的说明`, providerId, model: modelName, memoryEnabled: false, status: "draft", ...extra });
const timeTool = () => created("tool", "当前时间", { description: "当前时间", type: "builtin", builtin: "current_time", url: "", method: "POST", schema: { type: "object", properties: {} }, headers: {}, approval: false, enabled: true });
const lastSystem = (m: string) => [...model.bodies].reverse().find((b) => b.model === m)?.messages?.find((x: any) => x.role === "system");
const textOf = (c: unknown) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((b: any) => b?.text ?? "").join("") : "");

async function startRun(agentId: string, input: string) {
  const s = await app.request("/sessions", "POST", { agentId });
  assert.equal(s.status, 201, s.text);
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  return { sessionId: s.body.id as string, runId: r.body.runId as string };
}

test("call_agent：子 Agent 在任务拥有的子会话里真实往返，用自己的提示词与工具；工具事件转发到顶层；用量各记各的，父运行带子 Agent 合计", async () => {
  model.setScript("sa-parent", (i) =>
    i.toolResults.length ? { text: "父总结:" + i.toolResults[0].content, usage: 11, outputTokens: 4 } : { calls: [{ id: "c_delegate", name: "call_agent", args: { name: "小助手", input: "帮我看看几点" } }], usage: 10, outputTokens: 2 },
  );
  model.setScript("sa-child", (i) =>
    i.toolResults.length ? { text: "子回复:现在是下午", usage: 7, outputTokens: 3 } : { calls: [{ id: "c_time", name: (tools) => tools.find((t) => t.startsWith("tool_")), args: {} }], usage: 6, outputTokens: 1 },
  );
  const pp = await provider("sa-parent");
  const cp = await provider("sa-child");
  const tool = await timeTool();
  const child = await agent("小助手", cp.id, "sa-child", { toolIds: [tool.id] });
  const parent = await agent("调度员", pp.id, "sa-parent", { subAgentIds: [child.id] });
  const { sessionId, runId } = await startRun(parent.id, "几点了");
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);

  // 子 Agent 自己的系统提示词（指令是子 Agent 的，不是父的）、自己的工具（当前时间），不带 call_agent
  const childSystem = textOf(lastSystem("sa-child")?.content);
  assert.match(childSystem, /你是小助手/);
  assert.doesNotMatch(childSystem, /你是调度员/);
  const childTools = ([...model.bodies].reverse().find((b) => b.model === "sa-child")?.tools ?? []).map((t: any) => t.function?.name);
  assert.ok(childTools.some((n: string) => n.startsWith("tool_")), JSON.stringify(childTools));
  assert.ok(!childTools.includes("call_agent"), JSON.stringify(childTools));
  // 父 Agent 拿到了子 Agent 的回答
  const parentFinal = [...model.bodies].reverse().find((b) => b.model === "sa-parent");
  assert.match(JSON.stringify(parentFinal.messages), /子回复:现在是下午/);

  // 子运行行：挂在父会话下，lane = conv:<子 conversation 号>，用量是子 conversation 自己的
  const [row] = await findRows<any>("runs", { parentRunId: runId });
  assert.ok(row, "应当有子运行行");
  assert.equal(row.sessionId, sessionId);
  assert.match(row.lane, /^conv:\d+$/);
  assert.equal(row.parentToolCallId, "c_delegate");
  assert.equal(row.status, "completed");
  assert.equal(Number(row.inputTokens), 13);
  assert.equal(Number(row.outputTokens), 4);
  assert.equal(Number(row.toolCalls), 1);
  // 父运行行只记父自己的（10 + 11 / 2 + 4），不再上卷子 Agent 的
  const parentRow = await findRow<any>("runs", { id: runId });
  assert.equal(Number(parentRow.inputTokens), 21);
  assert.equal(Number(parentRow.outputTokens), 6);
  // 没有为子 Agent 新建会话
  assert.equal((await findRows("sessions", { agentId: child.id })).length, 0);

  // 事件：子运行自己的事件在子运行号下；工具开始 / 结束转发到顶层运行，名字带子 Agent 前缀；父运行收到 subagent_started / finished
  const childTool = (await eventsOfRun(row.id, "tool_started")).map((e) => JSON.parse(e.data));
  assert.equal(childTool.length, 1);
  const forwarded = (await eventsOfRun(runId, "tool_started")).map((e) => JSON.parse(e.data).name as string);
  assert.ok(forwarded.some((n) => n.startsWith("小助手 · ")), JSON.stringify(forwarded));
  const fin = (await eventsOfRun(runId, "subagent_finished")).map((e) => JSON.parse(e.data));
  assert.deepEqual(fin.map((f) => [f.agent, f.status, f.runId]), [["小助手", "completed", row.id]]);
  assert.equal((await eventsOfRun(runId, "subagent_started")).length, 1);
  assert.ok((await eventsOfRun(row.id, "message_saved")).length > 0, "子运行的消息事件写在子运行号下");

  // 会话详情：主消息不含子 Agent 的对话；subRuns 里有子 Agent 的消息；父运行带 subagents 合计
  const detail = await app.request(`/sessions/${sessionId}`);
  assert.equal(detail.status, 200, detail.text);
  assert.ok(!detail.body.messages.some((m: any) => m.role === "user" && /帮我看看几点/.test(m.content)), "子 Agent 收到的任务不出现在主消息里");
  assert.ok(!detail.body.messages.some((m: any) => /^子回复:现在是下午/.test(m.content) && m.role === "assistant"), "子 Agent 的回答不作为主消息");
  const sub = detail.body.subRuns.find((x: any) => x.runId === row.id);
  assert.ok(sub, JSON.stringify(detail.body.subRuns));
  assert.equal(sub.agentName, "小助手");
  assert.equal(sub.parentRunId, runId);
  assert.ok(sub.messages.some((m: any) => m.role === "assistant" && /子回复:现在是下午/.test(m.content)), JSON.stringify(sub.messages));
  assert.ok(sub.messages.some((m: any) => m.role === "user" && /帮我看看几点/.test(m.content)));
  const top = detail.body.runs.find((r: any) => r.id === runId);
  assert.deepEqual({ runs: top.subagents.runs, input: top.subagents.inputTokens, output: top.subagents.outputTokens }, { runs: 1, input: 13, output: 4 });
  assert.equal(Number(top.inputTokens), 21, "会话详情里父运行的 tokens 仍只是它自己的");
  // 运行详情同样带 subagents
  const runDetail = await app.request(`/runs/${runId}`);
  assert.equal(runDetail.body.subagents?.inputTokens, 13);
});

test("三层委派 A→B→C：每层各记各的，孙运行的用量也合计到顶层运行的 subagents", async () => {
  model.setScript("sa3-a", (i) => (i.toolResults.length ? { text: "A 完成", usage: 5, outputTokens: 1 } : { calls: [{ id: "a_call", name: "call_agent", args: { name: "B 层", input: "交给 B" } }], usage: 5, outputTokens: 1 }));
  model.setScript("sa3-b", (i) => (i.toolResults.length ? { text: "B 完成", usage: 4, outputTokens: 2 } : { calls: [{ id: "b_call", name: "call_agent", args: { name: "C 层", input: "交给 C" } }], usage: 4, outputTokens: 2 }));
  model.setScript("sa3-c", () => ({ text: "C 的结果", usage: 9, outputTokens: 5 }));
  const pa = await provider("sa3-a");
  const pb = await provider("sa3-b");
  const pc = await provider("sa3-c");
  const c = await agent("C 层", pc.id, "sa3-c");
  const b = await agent("B 层", pb.id, "sa3-b", { subAgentIds: [c.id] });
  const a = await agent("A 层", pa.id, "sa3-a", { subAgentIds: [b.id] });
  const { sessionId, runId } = await startRun(a.id, "开始");
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  const [bRow] = await findRows<any>("runs", { parentRunId: runId });
  const [cRow] = await findRows<any>("runs", { parentRunId: bRow.id });
  assert.ok(bRow && cRow, "B、C 两层都有子运行行");
  assert.equal(bRow.status, "completed");
  assert.equal(cRow.status, "completed");
  assert.deepEqual([Number(bRow.inputTokens), Number(bRow.outputTokens)], [8, 4]);
  assert.deepEqual([Number(cRow.inputTokens), Number(cRow.outputTokens)], [9, 5]);
  const aRow = await findRow<any>("runs", { id: runId });
  assert.deepEqual([Number(aRow.inputTokens), Number(aRow.outputTokens)], [10, 2]);
  const detail = await app.request(`/sessions/${sessionId}`);
  const top = detail.body.runs.find((r: any) => r.id === runId);
  assert.deepEqual({ runs: top.subagents.runs, input: top.subagents.inputTokens, output: top.subagents.outputTokens }, { runs: 2, input: 17, output: 9 });
  assert.equal(detail.body.subRuns.length, 2);
  // 孙运行的工具事件也一路转发到顶层运行（这里 B 调 call_agent，B 的工具事件转发到 A）
  const forwarded = (await eventsOfRun(runId, "tool_started")).map((e) => JSON.parse(e.data).name as string);
  assert.ok(forwarded.some((n) => n.startsWith("B 层 · ")), JSON.stringify(forwarded));
});

test("子 Agent 换了模型连接后再委派：打的是新连接，子 conversation 的模型按当时的配置", async () => {
  model.setScript("sw-parent", (i) => (i.toolResults.length ? { text: "完成:" + i.toolResults[0].content } : { calls: [{ id: "sw_call", name: "call_agent", args: { name: "切换者", input: "做事" } }] }));
  model.setScript("sw-a", () => ({ text: "来自A" }));
  model.setScript("sw-b", () => ({ text: "来自B" }));
  const pp = await provider("sw-parent");
  const pa = await provider("sw-a");
  const pb = await provider("sw-b");
  const child = await agent("切换者", pa.id, "sw-a");
  const parent = await agent("父", pp.id, "sw-parent", { subAgentIds: [child.id] });
  const s = await app.request("/sessions", "POST", { agentId: parent.id });
  const r1 = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "第一次" });
  assert.equal((await app.waitRun(r1.body.runId)).status, "completed");
  const before = model.bodies.filter((b) => b.model === "sw-b").length;
  const patched = await app.request(`/resources/${child.id}`, "PUT", { kind: "agent", name: child.name, data: { ...child.data, providerId: pb.id, model: "sw-b" } });
  assert.equal(patched.status, 200, patched.text);
  const r2 = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "第二次" });
  assert.equal((await app.waitRun(r2.body.runId)).status, "completed");
  assert.equal(model.bodies.filter((b) => b.model === "sw-b").length, before + 1, "第二次委派打到连接 B");
  const last = [...model.bodies].reverse().find((b) => b.model === "sw-parent");
  assert.match(JSON.stringify(last.messages), /来自B/);
});

test("父运行在子 Agent 运行中被停止：子 conversation 一并中止，子运行落 cancelled，并发槽位释放", async () => {
  model.setScript("st-parent", (i) => (i.toolResults.length ? { text: "不该走到这里" } : { calls: [{ id: "st_call", name: "call_agent", args: { name: "慢子", input: "慢慢做" } }] }));
  model.setScript("st-child", () => ({ text: "慢", delayMs: 3000 }));
  const pp = await provider("st-parent");
  const cp = await provider("st-child");
  const child = await agent("慢子", cp.id, "st-child");
  const parent = await agent("停止者", pp.id, "st-parent", { subAgentIds: [child.id] });
  const { runId } = await startRun(parent.id, "开始");
  // 等子运行开始
  let childRow: any;
  for (let n = 0; n < 300 && !childRow; n++) {
    [childRow] = await findRows<any>("runs", { parentRunId: runId });
    if (!childRow) await new Promise((r) => setTimeout(r, 20));
  }
  assert.ok(childRow, "子运行应当已经开始");
  const { harnessRuns } = await import("../server/engine/concurrency.ts");
  assert.ok(harnessRuns.has(childRow.id), "子运行占着并发槽位");
  const c = await app.request(`/runs/${runId}/cancel`, "POST", {});
  assert.equal(c.status, 200, c.text);
  const done = await app.waitRun(runId);
  assert.equal(done.status, "cancelled", JSON.stringify(done));
  const after = await findRow<any>("runs", { id: childRow.id });
  assert.equal(after.status, "cancelled", JSON.stringify(after));
  for (let n = 0; n < 100 && harnessRuns.has(childRow.id); n++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(!harnessRuns.has(childRow.id), "子运行的槽位已释放");
});

test("删除父会话：子 Agent 的子 conversation 与会话正文同一个存储，一并清掉", async () => {
  model.setScript("del-parent", (i) => (i.toolResults.length ? { text: "好了" } : { calls: [{ id: "del_call", name: "call_agent", args: { name: "被删的子", input: "做" } }] }));
  model.setScript("del-child", () => ({ text: "子做完了" }));
  const pp = await provider("del-parent");
  const cp = await provider("del-child");
  const child = await agent("被删的子", cp.id, "del-child");
  const parent = await agent("删者", pp.id, "del-parent", { subAgentIds: [child.id] });
  const { sessionId, runId } = await startRun(parent.id, "开始");
  assert.equal((await app.waitRun(runId)).status, "completed");
  assert.ok((await countRows("session_commits", { sessionId })) > 0);
  // 过渡做法留下的 `<会话>~<子运行号>` 存储不再出现
  const { getDataSource } = await import("../server/db/data-source.ts");
  const strays = await getDataSource().query(`SELECT COUNT(*) AS n FROM session_meta WHERE ${getDataSource().driver.escape("sessionId")} LIKE $1`.replace("$1", getDataSource().options.type === "postgres" ? "$1" : "?"), [`${sessionId}~%`]);
  assert.equal(Number(strays[0].n), 0, "不再为子 Agent 建独立存储");
  const del = await app.request(`/sessions/${sessionId}?purge=1`, "DELETE");
  assert.ok(del.status === 200 || del.status === 204, del.text);
  assert.equal(await countRows("session_commits", { sessionId }), 0, "会话正文（含子 conversation）已清掉");
});

test("后台子 Agent（background: true）：父运行马上答完；子 Agent 在锚任务拥有的子会话里接着做，做完结果写回会话、子运行各自计量", async () => {
  model.setScript("bg-parent", (i) =>
    i.toolResults.length ? { text: "已经交给后台了", usage: 3, outputTokens: 1 } : { calls: [{ id: "bg_call", name: "call_agent", args: { name: "后台子", input: "整理全部数据", background: true } }], usage: 3, outputTokens: 1 },
  );
  model.setScript("bg-child", () => ({ text: "整理好了：共 3 条", delayMs: 400, usage: 9, outputTokens: 4 }));
  const pp = await provider("bg-parent");
  const cp = await provider("bg-child");
  const child = await agent("后台子", cp.id, "bg-child");
  const parent = await agent("后台父", pp.id, "bg-parent", { subAgentIds: [child.id] });
  const { sessionId, runId } = await startRun(parent.id, "帮我整理");
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  // 父运行答完时子 Agent 还在做；工具结果告诉模型「已交给后台」
  const [row0] = await findRows<any>("runs", { parentRunId: runId });
  assert.ok(row0, "后台子运行行已建");
  assert.match(row0.lane, /^conv:\d+$/);
  const toolMsg = [...model.bodies].reverse().find((b) => b.model === "bg-parent").messages.find((m: any) => m.role === "tool");
  assert.match(textOf(toolMsg.content), /后台/);
  // 等子运行做完
  let row: any = row0;
  for (let n = 0; n < 300 && row.status === "running"; n++) {
    await new Promise((r) => setTimeout(r, 30));
    row = await findRow<any>("runs", { id: row0.id });
  }
  assert.equal(row.status, "completed", row.error ?? "");
  assert.deepEqual([Number(row.inputTokens), Number(row.outputTokens)], [9, 4]);
  // 结果写回会话（只写一次），界面按 details 显示
  let reports: any[] = [];
  for (let n = 0; n < 200 && !reports.length; n++) {
    const d = await app.request(`/sessions/${sessionId}`);
    reports = d.body.messages.filter((m: any) => m.role === "custom" && m.data?.customType === "kumi.subagent_report");
    if (!reports.length) await new Promise((r) => setTimeout(r, 30));
  }
  assert.equal(reports.length, 1, "结果写回会话一次");
  assert.equal(reports[0].data.details.agent, "后台子");
  assert.equal(reports[0].data.details.status, "completed");
  assert.match(reports[0].data.details.text, /整理好了：共 3 条/);
  const detail = await app.request(`/sessions/${sessionId}`);
  const top = detail.body.runs.find((r: any) => r.id === runId);
  assert.equal(top.subagents.inputTokens, 9);
  assert.ok(detail.body.subRuns.some((x: any) => x.runId === row0.id && x.messages.some((m: any) => /整理好了/.test(m.content))));
  // 下一轮父 Agent 看得到后台结果（写进记录的说明，模型看到的是 user 消息）
  model.setScript("bg-parent", (i) => ({ text: "收到" }));
  const r2 = await app.request(`/sessions/${sessionId}/runs`, "POST", { input: "结果呢" });
  assert.equal((await app.waitRun(r2.body.runId)).status, "completed");
  const last = [...model.bodies].reverse().find((b) => b.model === "bg-parent");
  assert.match(JSON.stringify(last.messages), /整理好了：共 3 条/);
});

test("子 Agent 里的 search_memory 用子运行自己的工具上下文：这次工具调用本身成功（不只看最终回复）", async () => {
  model.setScript("mem-parent", (i) => (i.toolResults.length ? { text: "好" } : { calls: [{ id: "mem_call", name: "call_agent", args: { name: "查记忆的子", input: "有没有记住什么" } }] }));
  model.setScript("mem-child", (i) => (i.toolResults.length ? { text: "查过了" } : { calls: [{ id: "mem_search", name: "search_memory", args: { query: "偏好" } }] }));
  const pp = await provider("mem-parent");
  const cp = await provider("mem-child");
  const child = await agent("查记忆的子", cp.id, "mem-child", { memoryEnabled: true });
  const parent = await agent("不查记忆的父", pp.id, "mem-parent", { subAgentIds: [child.id] });
  const { sessionId, runId } = await startRun(parent.id, "开始");
  assert.equal((await app.waitRun(runId)).status, "completed");
  const childTools = ([...model.bodies].reverse().find((b) => b.model === "mem-child")?.tools ?? []).map((t: any) => t.function?.name);
  assert.ok(childTools.includes("search_memory"), JSON.stringify(childTools));
  const detail = await app.request(`/sessions/${sessionId}`);
  const sub = detail.body.subRuns[0];
  const results = sub.messages.filter((m: any) => m.role === "toolResult");
  assert.equal(results.length, 1, JSON.stringify(sub.messages.map((m: any) => m.role)));
  assert.notEqual(results[0].data?.isError, true, JSON.stringify(results[0]).slice(0, 400));
  // search_memory 不需要确认：完全不经过确认流程（不是自动批准），不留确认记录
  const [row] = await findRows<any>("runs", { parentRunId: runId });
  assert.equal((await findRows("actions", { runId: row.id })).length, 0);
  assert.equal((await findRows("actions", { runId })).length, 0);
});

test("委派深度上限：A→B→C 成功，C 再委派 D 被拒（工具错误交回 C），D 不会被调用；每层运行照常完成", async () => {
  const mk = (m: string, next: string | null, final: string) =>
    model.setScript(m, (i) => (i.toolResults.length || !next ? { text: final + (i.toolResults[0] ? ":" + i.toolResults[0].content : "") } : { calls: [{ id: m + "_c", name: "call_agent", args: { name: next, input: "往下" } }] }));
  mk("dp-a", "深 B", "A 完");
  mk("dp-b", "深 C", "B 完");
  mk("dp-c", "深 D", "C 完");
  mk("dp-d", null, "D 完");
  const [pa, pb, pc, pd] = await Promise.all(["dp-a", "dp-b", "dp-c", "dp-d"].map(provider));
  const d = await agent("深 D", pd.id, "dp-d");
  const c = await agent("深 C", pc.id, "dp-c", { subAgentIds: [d.id] });
  const b = await agent("深 B", pb.id, "dp-b", { subAgentIds: [c.id] });
  const a = await agent("深 A", pa.id, "dp-a", { subAgentIds: [b.id] });
  const { runId } = await startRun(a.id, "开始");
  assert.equal((await app.waitRun(runId)).status, "completed");
  assert.equal(model.bodies.filter((x) => x.model === "dp-d").length, 0, "D 没有被调用");
  const cLast = [...model.bodies].reverse().find((x) => x.model === "dp-c");
  const cTool = cLast.messages.find((m: any) => m.role === "tool");
  assert.ok(cTool, "C 拿到了委派失败的工具结果");
  const [bRow] = await findRows<any>("runs", { parentRunId: runId });
  const [cRow] = await findRows<any>("runs", { parentRunId: bRow.id });
  assert.equal(cRow.status, "completed");
  assert.equal((await findRows<any>("runs", { parentRunId: cRow.id })).length, 0, "D 没有子运行行");
});

test("并发上限：委派时槽位已满 → call_agent 返回 429 的工具错误，不留子 conversation / 子运行行；父运行照常收尾、槽位归还", async () => {
  const { harnessRuns, MAX_CONCURRENT_RUNS, totalRunCount } = await import("../server/engine/concurrency.ts");
  const fillers: string[] = [];
  model.setScript("cc-parent", (i) => {
    if (i.toolResults.length) return { text: "父收到:" + i.toolResults[0].content };
    // 父 Agent 决定委派的这一刻把槽位占满
    while (totalRunCount() < MAX_CONCURRENT_RUNS) {
      const k = "run_filler_" + fillers.length;
      fillers.push(k);
      harnessRuns.set(k, new Promise<void>(() => {}));
    }
    return { calls: [{ id: "cc_call", name: "call_agent", args: { name: "满载子", input: "做" } }] };
  });
  model.setScript("cc-child", () => ({ text: "不该被调用" }));
  const pp = await provider("cc-parent");
  const cp = await provider("cc-child");
  const child = await agent("满载子", cp.id, "cc-child");
  const parent = await agent("满载父", pp.id, "cc-parent", { subAgentIds: [child.id] });
  try {
    const { runId } = await startRun(parent.id, "开始");
    assert.equal((await app.waitRun(runId)).status, "completed");
    const last = [...model.bodies].reverse().find((x) => x.model === "cc-parent");
    assert.match(JSON.stringify(last.messages), /上限/);
    assert.equal(model.bodies.filter((x) => x.model === "cc-child").length, 0);
    assert.equal((await findRows<any>("runs", { parentRunId: runId })).length, 0, "不留子运行行");
    assert.ok(!harnessRuns.has(runId), "父运行的槽位已归还");
  } finally {
    for (const k of fillers) harnessRuns.delete(k);
  }
});

test("子 Agent 要确认的工具：确认卡出现在顶层运行的事件流上，批准后子 Agent 接着执行（工具只执行一次），文字与消息不转发到顶层", async () => {
  let calls = 0;
  const { createServer } = await import("node:http");
  const srv = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      calls++;
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  try {
    const url = `http://127.0.0.1:${(srv.address() as any).port}/order`;
    const tool = await created("tool", "下单", { description: "下单（写操作）", type: "http", url, method: "POST", schema: { type: "object", properties: { item: { type: "string" } } }, headers: {}, approval: true, enabled: true });
    model.setScript("ap-parent", (i) => (i.toolResults.length ? { text: "父:" + i.toolResults[0].content } : { calls: [{ id: "ap_call", name: "call_agent", args: { name: "下单子", input: "下一单" } }] }));
    model.setScript("ap-child", (i) => (i.toolResults.length ? { text: "子:下好了" } : { calls: [{ id: "ap_order", name: (tools) => tools.find((t) => t.startsWith("tool_")), args: { item: "咖啡" } }] }));
    const pp = await provider("ap-parent");
    const cp = await provider("ap-child");
    const child = await agent("下单子", cp.id, "ap-child", { toolIds: [tool.id] });
    const parent = await agent("下单父", pp.id, "ap-parent", { subAgentIds: [child.id] });
    const { runId } = await startRun(parent.id, "开始");
    let required: any;
    for (let n = 0; n < 300 && !required; n++) {
      required = (await eventsOfRun(runId, "approval_required"))[0];
      if (!required) await new Promise((r) => setTimeout(r, 20));
    }
    assert.ok(required, "确认卡出现在顶层运行的事件流上");
    assert.equal(calls, 0, "批准前不执行");
    const actionId = JSON.parse(required.data).actionId;
    const dec = await app.request(`/actions/${actionId}/decision`, "POST", { approved: true });
    assert.equal(dec.status, 200, dec.text);
    const done = await app.waitRun(runId);
    assert.equal(done.status, "completed", done.error);
    assert.equal(calls, 1, "工具只执行一次");
    // 确认记录推进到终态（不停在 approved），顶层运行上也有 approval_decided
    assert.equal((await findRow<any>("actions", { id: actionId })).status, "completed");
    assert.ok((await eventsOfRun(runId, "approval_decided")).length > 0);
    const [row] = await findRows<any>("runs", { parentRunId: runId });
    assert.equal(row.status, "completed");
    // 顶层运行的事件里没有子 Agent 的文字 / 消息（只转发工具开始 / 结束）
    const top = await eventsOfRun(runId, "message_saved");
    assert.ok(!top.some((e) => /子:下好了/.test(e.data) && JSON.parse(e.data).role === "assistant" && !/父:/.test(e.data)), "子 Agent 的回答不作为顶层消息");
    assert.ok((await eventsOfRun(row.id, "message_saved")).some((e) => /子:下好了/.test(e.data)));
  } finally {
    srv.close();
  }
});

// ---------------------------------------------------------------- 收尾批 E3：从旧运行时的 call_agent 用例迁过来的语义

test("子 Agent 能用自己绑定的 MCP 工具（父 Agent 没有绑这个 MCP）：子 conversation 里真的调到远端工具，结果不是错误", async () => {
  const { startMcpUiServer } = await import("./helpers/mcp-ui-server.ts");
  const srv = await startMcpUiServer();
  try {
    const mcp = await created("mcp", "子的图表服务", { url: srv.url, auth: "none", transport: "streamable-http", approval: false });
    const discovered = await app.request(`/mcp/${mcp.id}/discover`, "POST", {});
    assert.equal(discovered.status, 200, discovered.text);
    const cur = (await app.request(`/resources/${mcp.id}`)).body;
    const saved = await app.request(`/resources/${mcp.id}`, "PUT", { kind: "mcp", name: cur.name, data: { ...cur.data, enabledTools: ["show_chart"] } });
    assert.equal(saved.status, 200, saved.text);
    model.setScript("mcp-parent", (i) => (i.toolResults.length ? { text: "父:" + i.toolResults[0].content } : { calls: [{ id: "mcp_call", name: "call_agent", args: { name: "画图子", input: "画一下转化率" } }] }));
    model.setScript("mcp-child", (i) =>
      i.toolResults.length ? { text: "子:" + i.toolResults[0].content } : { calls: [{ id: "mcp_chart", name: (tools) => tools.find((t) => t.startsWith("mcp_")), args: { metric: "转化率" } }] },
    );
    const pp = await provider("mcp-parent");
    const cp = await provider("mcp-child");
    const child = await agent("画图子", cp.id, "mcp-child", { mcpIds: [mcp.id] });
    const parent = await agent("画图父", pp.id, "mcp-parent", { subAgentIds: [child.id] });
    const { sessionId, runId } = await startRun(parent.id, "开始");
    const done = await app.waitRun(runId);
    assert.equal(done.status, "completed", done.error);
    // 父 Agent 的工具里没有这个 MCP 工具，子 Agent 的有
    const parentTools = (model.bodies.find((b) => b.model === "mcp-parent")?.tools ?? []).map((t: any) => t.function?.name as string);
    assert.ok(!parentTools.some((n: string) => n.startsWith("mcp_")), JSON.stringify(parentTools));
    const childTools = (model.bodies.find((b) => b.model === "mcp-child")?.tools ?? []).map((t: any) => t.function?.name as string);
    assert.ok(childTools.some((n: string) => n.startsWith("mcp_")), JSON.stringify(childTools));
    // 远端真的被调了一次，参数是子 Agent 给的
    assert.deepEqual(srv.calls.map((c) => [c.name, (c.args as any).metric]), [["show_chart", "转化率"]]);
    const [row] = await findRows<any>("runs", { parentRunId: runId });
    assert.equal(row.status, "completed");
    assert.equal(Number(row.toolCalls), 1);
    // 子 conversation 里这次工具调用本身成功（不只看最终回复）
    const detail = await app.request(`/sessions/${sessionId}`);
    const sub = detail.body.subRuns.find((x: any) => x.runId === row.id);
    const results = sub.messages.filter((m: any) => m.role === "toolResult");
    assert.equal(results.length, 1, JSON.stringify(sub.messages.map((m: any) => m.role)));
    assert.notEqual(results[0].data?.isError, true, JSON.stringify(results[0]).slice(0, 400));
    assert.match(JSON.stringify(results[0]), /已画出 转化率 的折线图/);
    // 父 Agent 拿到的是子 Agent 用 MCP 结果写的回答
    const parentLast = [...model.bodies].reverse().find((b) => b.model === "mcp-parent");
    assert.match(JSON.stringify(parentLast.messages), /子:[^"]*已画出 转化率 的折线图/);
  } finally {
    await srv.close();
  }
});

test("两个父运行同时委派、抢最后一个并发槽位：恰好一个子运行成功，另一个拿到 429；结束后槽位全部归还", async () => {
  const { harnessRuns, MAX_CONCURRENT_RUNS, totalRunCount } = await import("../server/engine/concurrency.ts");
  const baseline = totalRunCount();
  // 两个父运行各占一个，剩一个空位给子运行抢
  const fillers: string[] = [];
  while (totalRunCount() < MAX_CONCURRENT_RUNS - 3) {
    const k = "run_race_filler_" + fillers.length;
    fillers.push(k);
    harnessRuns.set(k, new Promise<void>(() => {}));
  }
  const reserved: string[] = [];
  const orig = harnessRuns.set;
  try {
    for (const p of ["race-p1", "race-p2"])
      model.setScript(p, (i) => (i.toolResults.length ? { text: "父收到:" + i.toolResults[0].content } : { calls: [{ id: p + "_call", name: "call_agent", args: { name: "抢槽位的子", input: "抢" } }], delayMs: 50 }));
    // 子 Agent 慢慢答：赢的一方在输的一方委派时仍占着最后一个槽位
    model.setScript("race-child", () => ({ text: "抢到了", delayMs: 800 }));
    const cp = await provider("race-child");
    const child = await agent("抢槽位的子", cp.id, "race-child");
    const parents = await Promise.all(["race-p1", "race-p2"].map(async (m, n) => agent("抢槽位的父" + n, (await provider(m)).id, m, { subAgentIds: [child.id] })));
    harnessRuns.set = function (k: string, v: Promise<void>) {
      reserved.push(k);
      return orig.call(this, k, v);
    };
    const runs = await Promise.all(parents.map((p) => startRun(p.id, "开始")));
    const done = await Promise.all(runs.map((r) => app.waitRun(r.runId)));
    assert.deepEqual(done.map((d) => d.status), ["completed", "completed"], JSON.stringify(done));
    // 子 Agent 只被调了一次；只有一个子运行行（429 的一方不留行）
    assert.equal(model.bodies.filter((b) => b.model === "race-child").length, 1);
    const rows = (await Promise.all(runs.map((r) => findRows<any>("runs", { parentRunId: r.runId })))).flat();
    assert.equal(rows.length, 1, JSON.stringify(rows));
    assert.equal(rows[0].status, "completed");
    // 输的一方拿到的是并发上限的工具错误
    const lastOf = (m: string) => JSON.stringify([...model.bodies].reverse().find((b) => b.model === m).messages);
    const tails = ["race-p1", "race-p2"].map(lastOf);
    assert.equal(tails.filter((t) => /抢到了/.test(t)).length, 1, tails.join("\n"));
    assert.equal(tails.filter((t) => /当前运行数量已达上限/.test(t)).length, 1, tails.join("\n"));
    // 槽位全部归还：两个父运行与赢的子运行都释放了，回到只剩占位
    for (let n = 0; n < 200 && totalRunCount() !== fillers.length + baseline; n++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(totalRunCount(), fillers.length + baseline);
    for (const k of reserved) assert.ok(!harnessRuns.has(k), "槽位 " + k + " 没有归还");
  } finally {
    harnessRuns.set = orig;
    for (const k of fillers) harnessRuns.delete(k);
  }
  assert.equal(totalRunCount(), baseline);
});

test("接近饱和时的委派链：A→B→C 恰好用完余量时逐跳成功、全部归还；余量少一个时 C 那一跳立即 429（B 收到工具错误照常收尾，不挂起）", async () => {
  const { harnessRuns, MAX_CONCURRENT_RUNS, totalRunCount } = await import("../server/engine/concurrency.ts");
  const baseline = totalRunCount();
  const mk = (m: string, next: string | null) =>
    model.setScript(m, (i) => (i.toolResults.length || !next ? { text: m + " 完" + (i.toolResults[0] ? ":" + i.toolResults[0].content : "") } : { calls: [{ id: m + "_c", name: "call_agent", args: { name: next, input: "往下" } }] }));
  mk("sat-a", "饱和 B");
  mk("sat-b", "饱和 C");
  mk("sat-c", null);
  const [pa, pb, pc] = await Promise.all(["sat-a", "sat-b", "sat-c"].map(provider));
  const c = await agent("饱和 C", pc.id, "sat-c");
  const b = await agent("饱和 B", pb.id, "sat-b", { subAgentIds: [c.id] });
  const a = await agent("饱和 A", pa.id, "sat-a", { subAgentIds: [b.id] });
  const fill = (n: number) => {
    const ks: string[] = [];
    while (totalRunCount() < n) {
      const k = "run_sat_filler_" + Math.random().toString(36).slice(2);
      ks.push(k);
      harnessRuns.set(k, new Promise<void>(() => {}));
    }
    return ks;
  };
  const settle = async (want: number) => {
    for (let n = 0; n < 200 && totalRunCount() !== want; n++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(totalRunCount(), want);
  };
  // 余量正好 3（A、B、C 各一个）：逐跳成功
  let fillers = fill(MAX_CONCURRENT_RUNS - 3);
  try {
    const { runId } = await startRun(a.id, "开始");
    assert.equal((await app.waitRun(runId)).status, "completed");
    assert.equal(model.bodies.filter((x) => x.model === "sat-c").length, 1, "C 被调用了一次");
    const [bRow] = await findRows<any>("runs", { parentRunId: runId });
    const [cRow] = await findRows<any>("runs", { parentRunId: bRow.id });
    assert.deepEqual([bRow.status, cRow.status], ["completed", "completed"]);
    await settle(fillers.length + baseline);
  } finally {
    for (const k of fillers) harnessRuns.delete(k);
  }
  // 余量只有 2（A、B）：C 那一跳立即 429，B 拿到工具错误照常答完，A 也照常完成
  fillers = fill(MAX_CONCURRENT_RUNS - 2);
  try {
    const cCalls = model.bodies.filter((x) => x.model === "sat-c").length;
    const { runId } = await startRun(a.id, "再来");
    assert.equal((await app.waitRun(runId)).status, "completed");
    assert.equal(model.bodies.filter((x) => x.model === "sat-c").length, cCalls, "C 没有被调用");
    const [bRow] = await findRows<any>("runs", { parentRunId: runId });
    assert.equal(bRow.status, "completed");
    assert.equal((await findRows<any>("runs", { parentRunId: bRow.id })).length, 0, "C 没有子运行行");
    const bLast = [...model.bodies].reverse().find((x) => x.model === "sat-b");
    assert.match(JSON.stringify(bLast.messages), /当前运行数量已达上限/);
    await settle(fillers.length + baseline);
  } finally {
    for (const k of fillers) harnessRuns.delete(k);
  }
  assert.equal(totalRunCount(), baseline);
});

test("子运行刚占上槽位（子 conversation 还没建好）的同一 tick 发出停止：父运行落 cancelled，子运行的槽位释放，不留 running 的子运行行", async () => {
  const { harnessRuns, totalRunCount } = await import("../server/engine/concurrency.ts");
  const baseline = totalRunCount();
  model.setScript("rsv-parent", (i) => (i.toolResults.length ? { text: "不该走到这里" } : { calls: [{ id: "rsv_call", name: "call_agent", args: { name: "占位子", input: "做" } }] }));
  model.setScript("rsv-child", () => ({ text: "慢", delayMs: 2000 }));
  const pp = await provider("rsv-parent");
  const cp = await provider("rsv-child");
  const child = await agent("占位子", cp.id, "rsv-child");
  const parent = await agent("占位父", pp.id, "rsv-parent", { subAgentIds: [child.id] });
  const s = await app.request("/sessions", "POST", { agentId: parent.id });
  assert.equal(s.status, 201, s.text);
  let parentRunId: string | undefined;
  let childRunId: string | undefined;
  let cancel: Promise<unknown> | undefined;
  const orig = harnessRuns.set;
  harnessRuns.set = function (k: string, v: Promise<void>) {
    const r = orig.call(this, k, v);
    // 子运行占位的同一 tick 发出停止：此刻子运行行与子 conversation 都还没有
    if (parentRunId && k !== parentRunId && !childRunId) {
      childRunId = k;
      cancel = app.request(`/runs/${parentRunId}/cancel`, "POST", {});
    }
    return r;
  };
  try {
    const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "开始" });
    assert.equal(r.status, 201, r.text);
    parentRunId = r.body.runId;
    // 父运行的槽位在 POST 返回前就登记了；之后第一个登记的就是子运行
    const done = await app.waitRun(parentRunId!);
    assert.equal(done.status, "cancelled", JSON.stringify(done));
  } finally {
    harnessRuns.set = orig;
  }
  assert.ok(childRunId, "子运行应当占过槽位");
  assert.equal(((await cancel) as any).status, 200);
  for (let n = 0; n < 200 && totalRunCount() !== baseline; n++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(totalRunCount(), baseline, "槽位全部归还");
  assert.ok(!harnessRuns.has(childRunId!));
  const row = await findRow<any>("runs", { id: childRunId! });
  // 停止是经接口异步到达的：子 Agent 可能已经发出了模型请求，但不会答完——子运行行（建了的话）落终态
  assert.ok(!row || ["cancelled", "failed"].includes(row.status), JSON.stringify(row));
});

test("真实连接的父 Agent 委派给演示子 Agent：子 conversation 用演示模型答完，子运行行 mode = demo", async () => {
  model.setScript("demo-parent", (i) => (i.toolResults.length ? { text: "父:" + i.toolResults[0].content } : { calls: [{ id: "demo_call", name: "call_agent", args: { name: "演示子", input: "随便说点" } }] }));
  const pp = await provider("demo-parent");
  const child = await created("agent", "演示子", { prompt: "你是演示子", description: "演示子的说明", providerId: "demo", model: "", memoryEnabled: false, status: "draft" });
  const parent = await agent("真实父", pp.id, "demo-parent", { subAgentIds: [child.id] });
  const { runId } = await startRun(parent.id, "开始");
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  const [row] = await findRows<any>("runs", { parentRunId: runId });
  assert.equal(row.status, "completed", row.error ?? "");
  assert.equal(row.mode, "demo");
  const last = [...model.bodies].reverse().find((b) => b.model === "demo-parent");
  const toolMsg = last.messages.find((m: any) => m.role === "tool");
  assert.ok(toolMsg && textOf(toolMsg.content).length > 0, JSON.stringify(last.messages));
  assert.doesNotMatch(textOf(toolMsg.content), /未能完成|unavailable/i);
});
