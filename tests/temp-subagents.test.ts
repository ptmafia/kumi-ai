/**
 * 临时子 Agent（run_subtasks，设计 docs/superpowers/specs/2026-10-15-temp-subagents-design.md）：
 *   - 并行：3 件子任务同时做（模型请求时间段重叠），全部回来后 Kumi 拿到每件的结果汇总；墙钟时间明显短于串行；
 *   - 能力子集：子任务只拿到声明的、且 Kumi 当时可用的工具；提问、卡片、保存、发布、搭建、再拆子任务（深度 1）一律不给；全不给时不派；
 *   - 计量：每件一个子运行行（lane = conv:<号>、parentToolCallId = 这次调用、名字 = 子任务标题），用量各记各的，父运行带 subagents 合计；
 *   - 上限：并行数按设置（1 = 不给工具）；实例名额不够时按顺序做（serial），一个名额都没有时一件都不开始（busy）；预算到了没开始的不再开始；
 *   - 确认不可绕过：子任务里要确认的工具照样出确认卡（转发到顶层运行，名字前缀子任务标题），批准前不执行、批准后只执行一次；
 *   - 取消：父运行停止，在跑的子任务一并停止（cancelled），槽位释放；
 *   - 部分失败：一件的模型出错，其余照常做完，交回的结果如实写哪件没做成。
 * 重启 / kill -9 找回见 tests/temp-subagents-kill9.test.ts。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.KUMI_SUBTASK_BUDGET_POLL_MS = "200";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns, eventsOfRun, findRow, findRows } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput, type ScriptedReply } from "./helpers/scripted-model.ts";
import { WAIT_CAP_MS } from "./helpers/load.ts";

await setupTestDb("temp-subagents");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Workspaces } = await import("../server/db/entities.ts");
const { harnessRuns, MAX_CONCURRENT_RUNS } = await import("../server/engine/concurrency.ts");

const ws = app.workspace;
const setPermissions = async (patch: Record<string, unknown> | undefined) => {
  const row = await repo(Workspaces).findOneByOrFail({ id: ws });
  const s = JSON.parse(row.settings || "{}");
  await repo(Workspaces).update({ id: ws }, { settings: JSON.stringify({ ...s, assistant: { ...s.assistant, permissions: patch } }) });
};
const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
// Kumi 用工作空间默认模型（第一个建的连接）
await created("provider", "子任务测试模型", { protocol: "openai", baseUrl: model.base, model: "ts-kumi", contextWindow: 32000, maxRetries: 0 }, "k");
const timeTool = await created("tool", "当前时间", { description: "当前时间", type: "builtin", builtin: "current_time", url: "", method: "POST", schema: { type: "object", properties: {} }, headers: {}, approval: false, enabled: true });
const TIME = "tool_" + String(timeTool.id).slice(-12);

const isChild = (i: ScriptInput) => /临时派出的子任务助手/.test(i.system);
const isKumi = (i: ScriptInput) => !isChild(i) && /你是 Kumi/.test(i.system);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Kumi 的脚本：第一轮调 run_subtasks（tasks），拿到结果后写总复盘；其余请求（会话标题）回一句 */
function kumiScript(tasks: unknown[], onResult?: (content: string) => void) {
  return (i: ScriptInput) => {
    if (!isKumi(i)) return { text: "标题" };
    if (i.toolResults.length) {
      onResult?.(i.toolResults[0].content);
      return { text: "总复盘：" + i.toolResults[0].content.slice(0, 200) };
    }
    return { calls: [{ id: "c_sub_" + Math.random().toString(36).slice(2, 8), name: "run_subtasks", args: { tasks } }] };
  };
}

async function startRun(input: string) {
  const s = await app.request("/sessions", "POST", {});
  assert.equal(s.status, 201, s.text);
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  return { sessionId: s.body.id as string, runId: r.body.runId as string };
}

const three = (tools: string[] = [TIME]) => [
  { title: "Meta 上周表现", goal: "分析 Meta 上周（2026-10-05 至 10-11）的表现", tools, output: "结论一句 + 三个要点" },
  { title: "Google 上周表现", goal: "分析 Google 上周（2026-10-05 至 10-11）的表现", tools },
  { title: "Shopify 上周表现", goal: "分析 Shopify 上周（2026-10-05 至 10-11）的表现", tools },
];

/**
 * 一道闸：每件子任务的第一次模型请求都停在闸前，直到 size 件各自的第一次请求都到了才一起放行。
 * 用来证明「size 件同时在途」——按顺序做的实现里第一件拿不到回复、第二件根本不会开始，闸永远凑不齐（到 WAIT_CAP_MS 兜底放行，断言失败）。
 * 不看墙钟，负载多高都一样。
 */
function gate(size: number) {
  const arrived = new Set<string>();
  let release!: () => void;
  const opened = new Promise<void>((r) => (release = r));
  const g = {
    arrived,
    /** 闸是凑齐了才开的（不是兜底超时开的） */
    full: false,
    pass(goal: string): Promise<unknown> {
      arrived.add(goal);
      if (arrived.size >= size && !g.full) {
        g.full = true;
        release();
      }
      // 兜底计时器 unref：闸凑齐后不让它把测试进程多拖 WAIT_CAP_MS
      return Promise.race([opened, new Promise((r) => setTimeout(r, WAIT_CAP_MS).unref())]);
    },
  };
  return g;
}

/**
 * 子任务的脚本：先调一次工具、再交回结果；每次回复前停 delayMs。
 * spans 记每次请求**真实的**在途时间段：请求到达假模型 → 响应写完（onEnd），不是「到达 + delayMs」的推算值——
 * 负载下请求到达的间隔会被拉长，推算的时间段会误判成不重叠
 */
function childScript(o: { delayMs: number; spans?: { goal: string; start: number; end: number }[]; tools?: string[][]; fail?: RegExp; usage?: number; gate?: ReturnType<typeof gate> }) {
  return (i: ScriptInput): ScriptedReply => {
    const goal = i.lastUser;
    o.tools?.push(i.tools);
    const span = { goal, start: Date.now(), end: Number.POSITIVE_INFINITY };
    o.spans?.push(span);
    const onEnd = () => void (span.end = Date.now());
    if (o.fail?.test(goal)) {
      span.end = span.start;
      return { text: "", httpError: 400 };
    }
    if (!i.toolResults.length) return { calls: [{ id: "t_" + Math.random().toString(36).slice(2, 8), name: TIME, args: {} }], delayMs: o.delayMs, usage: o.usage ?? 7, outputTokens: 2, onEnd, ...(o.gate ? { waitFor: o.gate.pass(goal) } : {}) };
    return { text: `结果：${goal.slice(2, 8)} 很好`, delayMs: o.delayMs, usage: o.usage ?? 7, outputTokens: 3, onEnd };
  };
}

/** 一组时间段里最多有几段同时进行 */
const maxOverlap = (spans: { start: number; end: number }[]) => {
  const pts = spans.flatMap((s) => [[s.start, 1] as const, [s.end, -1] as const]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let cur = 0;
  let max = 0;
  for (const [, d] of pts) max = Math.max(max, (cur += d));
  return max;
};

test("并行：3 件子任务同时做、各自只拿到声明的工具；Kumi 拿到每件的结果汇总；子运行各记各的、名字是子任务标题；三件的模型请求同时在途", async () => {
  const spans: { goal: string; start: number; end: number }[] = [];
  const childTools: string[][] = [];
  let result = "";
  let kumiTools: string[] = [];
  // 三件的第一次请求互相等：三件都到了才一起回复（见 gate）
  const g = gate(3);
  model.setScript("ts-kumi", (i) => {
    if (isChild(i)) return childScript({ delayMs: 400, spans, tools: childTools, gate: g })(i);
    if (isKumi(i) && !kumiTools.length) kumiTools = i.tools;
    return kumiScript(three(), (c) => (result = c))(i);
  });
  const t0 = Date.now();
  const { sessionId, runId } = await startRun("分别分析 Meta、Google、Shopify 上周表现再出总复盘");
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  assert.ok(kumiTools.includes("run_subtasks"), "Kumi 有 run_subtasks");

  // 并行：三件的第一次模型请求同时停在闸前（凑齐才放行），真实在途时间段最多 3 段重叠。
  // 以前用「墙钟 < 串行下限 2.4 秒」佐证，机器满载时调度本身就能拖过 2.4 秒；闸不看时间，按顺序做的实现凑不齐三件，必然失败
  assert.equal(new Set(spans.map((s) => s.goal)).size, 3);
  assert.ok(g.full, `三件的第一次请求没有同时在途（闸前只到过 ${g.arrived.size} 件）`);
  assert.equal(maxOverlap(spans), 3, JSON.stringify(spans.map((s) => [s.goal.slice(2, 8), s.start - t0, s.end - t0])));

  // 能力子集：只有声明的工具；不给提问、卡片、再拆子任务、委派、搭建
  for (const tools of childTools) {
    assert.deepEqual(tools.filter((n) => n !== "no_tools_available"), [TIME], JSON.stringify(tools));
  }

  // Kumi 拿到三件的结果（按序号），汇总
  const parsed = JSON.parse(result.slice(result.indexOf("{")));
  assert.equal(parsed.summary, "3/3");
  assert.deepEqual(parsed.subtasks.map((x: any) => [x.title, x.status]), [["Meta 上周表现", "completed"], ["Google 上周表现", "completed"], ["Shopify 上周表现", "completed"]]);
  assert.match(parsed.subtasks[0].result, /结果：/);

  // 子运行行：3 个，挂在这次调用下，名字是子任务标题，lane = conv:<号>，用量各记各的（每件 2 次请求 × 7 / 2+3）
  const rows = await findRows<any>("runs", { parentRunId: runId });
  assert.equal(rows.length, 3);
  for (const r of rows) {
    assert.match(r.lane, /^conv:\d+$/);
    assert.equal(r.status, "completed", r.error ?? "");
    assert.equal(Number(r.inputTokens), 14);
    assert.equal(Number(r.outputTokens), 5);
    assert.equal(r.toolCalls, 1);
  }
  assert.equal(new Set(rows.map((r) => r.parentToolCallId)).size, 1);
  assert.deepEqual(rows.map((r) => JSON.parse(r.snapshot).name).sort(), ["Google 上周表现", "Meta 上周表现", "Shopify 上周表现"]);
  const parent = await findRow<any>("runs", { id: runId });
  assert.ok(Number(parent.inputTokens) < 42, "父运行只记自己的");

  // 事件：每件 subagent_started / finished 带 subtask；工具事件转发到顶层，名字前缀子任务标题
  const startedEv = (await eventsOfRun(runId, "subagent_started")).map((e) => JSON.parse(e.data));
  assert.equal(startedEv.length, 3);
  assert.deepEqual(startedEv.map((e) => e.subtask.total), [3, 3, 3]);
  const fin = (await eventsOfRun(runId, "subagent_finished")).map((e) => JSON.parse(e.data));
  assert.deepEqual(fin.map((e) => e.status), ["completed", "completed", "completed"]);
  assert.ok(fin.every((e) => typeof e.subtask.durationMs === "number"));
  const forwarded = (await eventsOfRun(runId, "tool_started")).map((e) => JSON.parse(e.data).name as string);
  assert.ok(forwarded.some((n) => n.startsWith("Meta 上周表现 · ")), JSON.stringify(forwarded));

  // 会话详情：父运行带 subagents 合计（3 次）；subRuns 3 个按调用挂；工具结果 details 带每件的状态与用量
  const detail = await app.request(`/sessions/${sessionId}`);
  const top = detail.body.runs.find((r: any) => r.id === runId);
  assert.deepEqual([top.subagents.runs, top.subagents.inputTokens], [3, 42]);
  assert.equal(detail.body.subRuns.length, 3);
  assert.ok(detail.body.subRuns.every((s: any) => s.parentToolCallId === rows[0].parentToolCallId && typeof s.startedAt === "number"));
  const toolMsg = detail.body.messages.find((m: any) => m.role === "toolResult" && m.data?.toolName === "run_subtasks");
  const d = toolMsg.data.details;
  assert.equal(d.parallel, 3);
  assert.deepEqual(d.subtasks.map((x: any) => x.status), ["completed", "completed", "completed"]);
  assert.ok(d.subtasks.every((x: any) => x.usage.inputTokens === 14 && x.durationMs >= 0 && x.runId));
  // 子任务不出现在资产库
  const assets = (await app.request("/bootstrap")).body.resources.filter((r: any) => r.kind === "agent").map((r: any) => r.name);
  assert.ok(!assets.some((n: string) => /上周表现/.test(n)), JSON.stringify(assets));
});

test("能力子集：交付、提问、搭建、再拆子任务、不认识的工具一律不给（写进 denied）；一件都拿不到工具时不派，原因交给模型", async () => {
  const childTools: string[][] = [];
  let result = "";
  model.setScript("ts-kumi", (i) => {
    if (isChild(i)) return childScript({ delayMs: 0, tools: childTools })(i);
    return kumiScript(
      [
        { title: "甲", goal: "做甲", tools: [TIME, "ask_user", "save_ontology", "publish_app", "start_build", "run_subtasks", "call_agent", "no_such_tool"] },
        { title: "甲", goal: "做乙", tools: [TIME, "show_card", "remember"] },
      ],
      (c) => (result = c),
    )(i);
  });
  const { sessionId, runId } = await startRun("分别做甲和乙");
  assert.equal((await app.waitRun(runId)).status, "completed");
  for (const tools of childTools) assert.deepEqual(tools.filter((n) => n !== "no_tools_available"), [TIME]);
  const detail = await app.request(`/sessions/${sessionId}`);
  const d = detail.body.messages.find((m: any) => m.role === "toolResult" && m.data?.toolName === "run_subtasks").data.details;
  assert.deepEqual(d.subtasks.map((x: any) => x.title), ["甲", "甲 2"], "同名标题去重");
  assert.deepEqual(d.subtasks[0].denied, ["ask_user", "save_ontology", "publish_app", "start_build", "run_subtasks", "call_agent", "no_such_tool"]);
  assert.deepEqual(d.subtasks[1].denied, ["show_card", "remember"]);
  assert.match(result, /2\/2/);

  // 全都不给：不派（没有子运行），工具结果是错误、写明原因
  let refused = "";
  model.setScript("ts-kumi", (i) => {
    if (isChild(i)) return { text: "不该被调用" };
    if (!isKumi(i)) return { text: "标题" };
    if (i.toolResults.length) {
      refused = i.toolResults[0].content;
      return { text: "我自己做" };
    }
    return { calls: [{ id: "c_refuse", name: "run_subtasks", args: { tasks: [{ title: "A", goal: "a", tools: ["publish_app"] }, { title: "B", goal: "b", tools: [TIME] }] } }] };
  });
  const r2 = await startRun("分别做 A 和 B");
  assert.equal((await app.waitRun(r2.runId)).status, "completed");
  assert.match(refused, /子任务「A」声明的工具这次都不能给它/);
  assert.equal((await findRows<any>("runs", { parentRunId: r2.runId })).length, 0);

  // 只有一件：不派
  model.setScript("ts-kumi", (i) => {
    if (!isKumi(i)) return { text: "标题" };
    if (i.toolResults.length) {
      refused = i.toolResults[0].content;
      return { text: "好" };
    }
    return { calls: [{ id: "c_one", name: "run_subtasks", args: { tasks: [{ title: "A", goal: "a", tools: [TIME] }] } }] };
  });
  const r3 = await startRun("做 A");
  assert.equal((await app.waitRun(r3.runId)).status, "completed");
  assert.equal((await findRows<any>("runs", { parentRunId: r3.runId })).length, 0);
});

test("上限：并行数按设置（2 件同时，第 3 件排队）；设成 1 时不给 run_subtasks；实例名额只剩 1 个时按顺序做（serial），没有名额时一件都不开始（busy）", async () => {
  const spans: { goal: string; start: number; end: number }[] = [];
  // 前两件的第一次请求互相等（证明确实 2 件同时）；第 3 件要等前面有一件做完才开始，真实在途时间段最多 2 段重叠
  const g2 = gate(2);
  model.setScript("ts-kumi", (i) => (isChild(i) ? childScript({ delayMs: 250, spans, gate: g2 })(i) : kumiScript(three())(i)));
  await setPermissions({ limits: { parallelSubtasks: 2 } });
  try {
    const a = await startRun("分别分析三个平台");
    assert.equal((await app.waitRun(a.runId)).status, "completed");
    assert.ok(g2.full, "前两件同时在途");
    assert.equal(maxOverlap(spans), 2, "同时最多 2 件");
    assert.equal((await findRows<any>("runs", { parentRunId: a.runId })).filter((r: any) => r.status === "completed").length, 3);

    // 设成 1：不给工具
    await setPermissions({ limits: { parallelSubtasks: 1 } });
    let tools: string[] = [];
    model.setScript("ts-kumi", (i) => {
      if (isKumi(i)) tools = i.tools;
      return { text: "好" };
    });
    const b = await startRun("分别分析三个平台");
    assert.equal((await app.waitRun(b.runId)).status, "completed");
    assert.ok(tools.length && !tools.includes("run_subtasks"), JSON.stringify(tools));
  } finally {
    await setPermissions(undefined);
  }

  // 实例名额：先占满到只剩 Kumi 自己 + 1 个，再全占满
  const fillers: string[] = [];
  const fill = (n: number) => {
    for (let k = 0; k < n; k++) {
      const key = `filler_${fillers.length}`;
      fillers.push(key);
      harnessRuns.set(key, new Promise<void>(() => undefined));
    }
  };
  try {
    spans.length = 0;
    let result = "";
    model.setScript("ts-kumi", (i) => (isChild(i) ? childScript({ delayMs: 150, spans })(i) : kumiScript(three(), (c) => (result = c))(i)));
    // Kumi 自己占 1 个，留 1 个给子任务
    fill(MAX_CONCURRENT_RUNS - 2 - harnessRuns.size);
    const c = await startRun("分别分析三个平台");
    assert.equal((await app.waitRun(c.runId)).status, "completed");
    assert.equal(maxOverlap(spans), 1, "按顺序做");
    assert.match(result, /"degraded": ?"serial"|degraded: serial|"serial"/);
    assert.equal((await findRows<any>("runs", { parentRunId: c.runId })).length, 3);

    // 全占满（只剩 Kumi 自己那 1 个）：一件都不开始
    fill(1);
    model.setScript("ts-kumi", (i) => (isChild(i) ? { text: "不该被调用" } : kumiScript(three(), (x) => (result = x))(i)));
    const d = await startRun("分别分析三个平台");
    assert.equal((await app.waitRun(d.runId)).status, "completed");
    assert.match(result, /busy/);
    assert.match(result, /没有空闲名额/);
    assert.equal((await findRows<any>("runs", { parentRunId: d.runId })).length, 0);
  } finally {
    for (const k of fillers) harnessRuns.delete(k);
  }
});

test("预算：合计 tokens 到了上限，在跑的停下、没开始的不再开始（skipped），结果写明", async () => {
  process.env.KUMI_SUBTASK_TOKEN_BUDGET = "10000";
  // 2 件同时、第 3 件排队
  await setPermissions({ limits: { parallelSubtasks: 2 } });
  let result = "";
  try {
    model.setScript("ts-kumi", (i) => (isChild(i) ? childScript({ delayMs: 300, usage: 6000 })(i) : kumiScript(three(), (c) => (result = c))(i)));
    const { sessionId, runId } = await startRun("分别分析三个平台");
    assert.equal((await app.waitRun(runId)).status, "completed");
    const detail = await app.request(`/sessions/${sessionId}`);
    const d = detail.body.messages.find((m: any) => m.role === "toolResult" && m.data?.toolName === "run_subtasks").data.details;
    assert.equal(d.degraded, "budget");
    assert.ok(d.budget.used >= 10000, JSON.stringify(d.budget));
    assert.equal(d.subtasks[2].status, "skipped", JSON.stringify(d.subtasks.map((x: any) => x.status)));
    assert.match(result, /用量到了上限/);
  } finally {
    delete process.env.KUMI_SUBTASK_TOKEN_BUDGET;
    await setPermissions(undefined);
  }
});

test("确认不可绕过：子任务里要确认的工具出确认卡（转发到顶层，名字前缀子任务标题），批准前不执行，批准后只执行一次；拒绝的那件如实交回", async () => {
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
    const url = `http://127.0.0.1:${(srv.address() as any).port}/pause`;
    const tool = await created("tool", "暂停广告", { description: "暂停广告（写操作）", type: "http", url, method: "POST", schema: { type: "object", properties: { platform: { type: "string" } } }, headers: {}, approval: true, enabled: true });
    const PAUSE = "tool_" + String(tool.id).slice(-12);
    let result = "";
    model.setScript("ts-kumi", (i) => {
      if (isChild(i)) {
        if (!i.toolResults.length) return { calls: [{ id: "p_" + (/Meta/.test(i.lastUser) ? "meta" : "google"), name: PAUSE, args: { platform: /Meta/.test(i.lastUser) ? "meta" : "google" } }] };
        return { text: "处理结果：" + i.toolResults[0].content.slice(0, 80) };
      }
      return kumiScript(
        [
          { title: "停 Meta", goal: "暂停 Meta 上 ROAS 低于 1 的广告", tools: [PAUSE] },
          { title: "停 Google", goal: "暂停 Google 上 ROAS 低于 1 的广告", tools: [PAUSE] },
        ],
        (c) => (result = c),
      )(i);
    });
    const { runId } = await startRun("分别处理 Meta 和 Google 上 ROAS 低于 1 的广告");
    let req: any[] = [];
    for (let n = 0; n < 400 && req.length < 2; n++) {
      req = (await eventsOfRun(runId, "approval_required")).map((e) => JSON.parse(e.data)).filter((x) => / · /.test(x.name));
      if (req.length < 2) await sleep(20);
    }
    assert.equal(req.length, 2, "两张确认卡都转发到顶层运行");
    assert.deepEqual(req.map((x) => x.name.split(" · ")[0]).sort(), ["停 Google", "停 Meta"], "确认卡写明来自哪个子任务");
    assert.deepEqual(req.map((x) => x.subtask).sort(), ["停 Google", "停 Meta"], "转发的确认带子任务标题");
    assert.equal(calls, 0, "批准前不执行");
    const meta = req.find((x) => x.name.startsWith("停 Meta"));
    const google = req.find((x) => x.name.startsWith("停 Google"));
    assert.equal((await app.request(`/actions/${meta.actionId}/decision`, "POST", { approved: true })).status, 200);
    assert.equal((await app.request(`/actions/${google.actionId}/decision`, "POST", { approved: false, reason: "先别停 Google" })).status, 200);
    const done = await app.waitRun(runId);
    assert.equal(done.status, "completed", done.error);
    assert.equal(calls, 1, "只执行批准的那一次");
    const parsed = JSON.parse(result.slice(result.indexOf("{")));
    assert.match(parsed.subtasks.find((x: any) => x.title === "停 Google").result, /先别停 Google|拒绝/);
  } finally {
    srv.close();
  }
});

test("取消：父运行停止时在跑的子任务一并停止（cancelled），没开始的不再开始，并发槽位释放", async () => {
  await setPermissions({ limits: { parallelSubtasks: 2 } });
  try {
    model.setScript("ts-kumi", (i) => (isChild(i) ? { text: "慢", delayMs: 4000 } : kumiScript(three())(i)));
    const { runId } = await startRun("分别分析三个平台");
    let rows: any[] = [];
    for (let n = 0; n < 300 && rows.length < 2; n++) {
      rows = await findRows<any>("runs", { parentRunId: runId });
      if (rows.length < 2) await sleep(20);
    }
    assert.equal(rows.length, 2, "两件在跑");
    const c = await app.request(`/runs/${runId}/cancel`, "POST", {});
    assert.equal(c.status, 200, c.text);
    const done = await app.waitRun(runId);
    assert.equal(done.status, "cancelled", JSON.stringify(done));
    const after = await findRows<any>("runs", { parentRunId: runId });
    assert.equal(after.length, 2, "第三件没有开始");
    for (const r of after) assert.equal(r.status, "cancelled", JSON.stringify(r));
    for (let n = 0; n < 100 && after.some((r) => harnessRuns.has(r.id)); n++) await sleep(20);
    assert.ok(!after.some((r) => harnessRuns.has(r.id)), "槽位已释放");
  } finally {
    await setPermissions(undefined);
  }
});

test("部分失败：一件的模型出错，其余照常做完；交回的结果写明哪件没做成，Kumi 照常收尾", async () => {
  let result = "";
  model.setScript("ts-kumi", (i) => (isChild(i) ? childScript({ delayMs: 50, fail: /Google/ })(i) : kumiScript(three(), (c) => (result = c))(i)));
  const { runId } = await startRun("分别分析三个平台");
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  const parsed = JSON.parse(result.slice(result.indexOf("{")));
  assert.equal(parsed.summary, "2/3");
  assert.deepEqual(parsed.subtasks.map((x: any) => x.status), ["completed", "failed", "completed"]);
  assert.ok(parsed.subtasks[1].reason, "写明没做成的原因");
  assert.match(parsed.next, /没做成的如实说明/);
  const rows = await findRows<any>("runs", { parentRunId: runId });
  assert.deepEqual(rows.map((r: any) => r.status).sort(), ["completed", "completed", "failed"]);
});

test("意图提示：「分别分析 Meta、Google、Shopify…」这条消息前给 Kumi 一句用 run_subtasks 的提示；简单问题、设置为不并行时不给", async () => {
  const seen: string[] = [];
  model.setScript("ts-kumi", (i) => {
    if (isKumi(i)) seen.push(JSON.stringify(i.messages));
    return { text: "好" };
  });
  const hint = /用 run_subtasks 同时做/;
  const a = await startRun("分别分析 Meta、Google、Shopify 上周表现再出总复盘");
  await app.waitRun(a.runId);
  assert.match(seen.at(-1)!, hint);
  assert.match(seen.at(-1)!, /「Meta」、「Google」、「Shopify」/);
  const b = await startRun("Meta 和 Google 上周花费分别是多少");
  await app.waitRun(b.runId);
  assert.doesNotMatch(seen.at(-1)!, hint);
  const c = await startRun("Meta、Google、Shopify の先週の成果をそれぞれ分析して、全体の振り返りをまとめて");
  await app.waitRun(c.runId);
  assert.match(seen.at(-1)!, hint);
  await setPermissions({ limits: { parallelSubtasks: 1 } });
  try {
    const d = await startRun("分别分析 Meta、Google、Shopify 上周表现再出总复盘");
    await app.waitRun(d.runId);
    assert.doesNotMatch(seen.at(-1)!, hint, "不并行时没有工具，也不提示");
  } finally {
    await setPermissions(undefined);
  }
});

test("设置接口：所有者能改「并行子任务」，超范围夹到 1–8；成员不能改", async () => {
  try {
    const put = await app.request("/settings/assistant", "PUT", { permissions: { limits: { parallelSubtasks: 2 } } });
    assert.equal(put.status, 200, put.text);
    assert.equal(put.body.settings.permissions.limits.parallelSubtasks, 2);
    const big = await app.request("/settings/assistant", "PUT", { permissions: { limits: { parallelSubtasks: 50 } } });
    assert.equal(big.body.settings.permissions.limits.parallelSubtasks, 8);
    const member = await app.addMember("editor");
    const denied = await app.request("/settings/assistant", "PUT", { permissions: { limits: { parallelSubtasks: 1 } } }, member);
    assert.equal(denied.status, 403, denied.text);
    assert.equal((await app.request("/settings/assistant")).body.settings.permissions.limits.parallelSubtasks, 8);
  } finally {
    await setPermissions(undefined);
  }
});

// 集成 2026-10-15：拒绝守卫（stab-a）覆盖子任务转发的确认卡——子任务里拒绝了，Kumi 自己再提同样的调用直接拦下、不再出卡
test("拒绝守卫覆盖子任务：子任务转发的确认卡被拒绝后，Kumi 再提同工具同参数的调用直接拦下、不再出卡", async () => {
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
    const url = `http://127.0.0.1:${(srv.address() as any).port}/pause`;
    const tool = await created("tool", "暂停广告 2", { description: "暂停广告（写操作）", type: "http", url, method: "POST", schema: { type: "object", properties: { platform: { type: "string" } } }, headers: {}, approval: true, enabled: true });
    const PAUSE = "tool_" + String(tool.id).slice(-12);
    let retried = "";
    model.setScript("ts-kumi", (i) => {
      if (isChild(i)) {
        if (/Meta/.test(i.lastUser)) return !i.toolResults.length ? { calls: [{ id: "p_meta", name: PAUSE, args: { platform: "meta" } }] } : { text: "处理结果：" + i.toolResults[0].content.slice(0, 80) };
        return !i.toolResults.length ? { calls: [{ id: "t_time", name: TIME, args: {} }] } : { text: "现在的时间已取到" };
      }
      if (!isKumi(i)) return { text: "标题" };
      // 第一轮派子任务；拿到结果后自己再提一次同样的暂停（参数顺序、空参数不同也算同一个）；再之后收尾
      if (!i.toolResults.length)
        return { calls: [{ id: "c_sub_guard", name: "run_subtasks", args: { tasks: [{ title: "停 Meta", goal: "暂停 Meta 上 ROAS 低于 1 的广告", tools: [PAUSE] }, { title: "看时间", goal: "看一下现在的时间", tools: [TIME] }] } }] };
      if (i.toolResults.length === 1) return { calls: [{ id: "p_again", name: PAUSE, args: { platform: " meta " } }] };
      retried = i.toolResults.at(-1)!.content;
      return { text: "Meta 没有暂停：你拒绝了。" };
    });
    const { runId } = await startRun("分别处理 Meta 的广告和看一下时间");
    let req: any[] = [];
    for (let n = 0; n < 400 && !req.length; n++) {
      req = (await eventsOfRun(runId, "approval_required")).map((e) => JSON.parse(e.data)).filter((x) => /^停 Meta · /.test(x.name));
      if (!req.length) await sleep(20);
    }
    assert.equal(req.length, 1, "子任务的确认卡转发到顶层");
    assert.equal((await app.request(`/actions/${req[0].actionId}/decision`, "POST", { approved: false, reason: "先别停" })).status, 200);
    const done = await app.waitRun(runId);
    assert.equal(done.status, "completed", done.error);
    assert.equal(calls, 0, "没有执行");
    assert.match(retried, /用户已经拒绝过这个调用/, "Kumi 再提同样的调用被拦下");
    assert.match(retried, /先别停/);
    const all = (await eventsOfRun(runId, "approval_required")).map((e) => JSON.parse(e.data));
    assert.equal(all.length, 1, "不再出第二张确认卡：" + JSON.stringify(all.map((x) => x.name)));
  } finally {
    srv.close();
  }
});

// 集成 2026-10-15：工具层外露核对（stab-b text-guard）覆盖子任务——标题显示在工作卡片上，露了实现细节先退回改写、不派；
// 目标是给子任务的指令（常要带集成编号、工具名），不核对
test("外露核对覆盖子任务：标题里写了字段名时退回改写，不派；改好后照常派（目标里的工具名、编号照留）", async () => {
  const results: { content: string; isError?: boolean }[] = [];
  const childGoals: string[] = [];
  model.setScript("ts-kumi", (i) => {
    if (isChild(i)) {
      childGoals.push(i.lastUser);
      return { text: "结果：好" };
    }
    if (!isKumi(i)) return { text: "标题" };
    if (!i.toolResults.length)
      return { calls: [{ id: "c_leak", name: "run_subtasks", args: { tasks: [{ title: "按 compute_metric 的结果看", goal: "用 compute_metric 算 Meta 上周花费", tools: [TIME] }, { title: "Google", goal: "看 Google 上周", tools: [TIME] }] } }] };
    results.push(i.toolResults.at(-1)!);
    if (i.toolResults.length === 1)
      return { calls: [{ id: "c_ok", name: "run_subtasks", args: { tasks: [{ title: "按城市看 Meta", goal: "用 compute_metric 算 Meta 上周（2026-10-05 至 10-11）的花费", tools: [TIME] }, { title: "Google", goal: "看 Google 上周", tools: [TIME] }] } }] };
    return { text: "汇总好了" };
  });
  const { runId } = await startRun("分别看 Meta 和 Google 上周花费");
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  assert.match(results[0].content, /用户看不懂的说法/, "第一次退回：" + results[0].content.slice(0, 200));
  // 标题里的工具名（#32 起英文标识只认已知的名字：工具名、本体名）
  assert.match(results[0].content, /「compute_metric」/);
  assert.equal(childGoals.length, 2, "退回的那次没有派，改好后两件都派了：" + JSON.stringify(childGoals));
  assert.ok(childGoals.some((g) => /compute_metric 算 Meta 上周（2026-10-05/.test(g)), "目标里的工具名照留");
  const kids = await findRows<any>("runs", { parentRunId: runId });
  assert.equal(kids.length, 2, "只有改好后那一批子运行");
});
