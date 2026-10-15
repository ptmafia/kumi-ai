/**
 * Agent 评估闭环（docs/superpowers/specs/2026-10-07-agent-eval-design.md）：真实运行记录 → deepeval 打分 → 质量 → 低分加入评估集 →
 * 评估集重跑 → 与上一次对比；自动抽样；队列认领与续跑；取消；权限（看不到的会话不给内容）；评判模型不可用时的提示。
 * Agent 用演示模型真实运行（harness 全流程）；评判模型用测试用的假补全（按 schema 生成合法 JSON）。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, updateRows, countRows, findRow, findRows } from "./helpers/db.ts";

await setupTestDb("evals");
await import("../server/assets/hooks");
const { addMember } = await import("./helpers/apps.ts");
const { handleApi } = await import("../server/api.ts");
const server: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (server.address() as any).port;
const { addResource, sha, createApiKey } = await import("../server/store");
const evals = await import("../server/evals/service");
const { fakeCompleter } = await import("../server/evals/deepeval");
const judgePrompts: string[] = [];
evals._setCompleterForTests(async () => async (p, s) => {
  judgePrompts.push(p);
  return fakeCompleter(p, s);
});
const stop = evals.startEvalRunner();
after(async () => {
  stop();
  evals._setCompleterForTests(undefined);
  evals._setRandomForTests(undefined);
  server.closeAllConnections();
  server.close();
  await teardownTestDb();
});

const ws = "ws_evals";
await seedWorkspace({ workspaceId: ws, userId: "u_ev_owner", name: "E" });
const owner = { workspaceId: ws, userId: "u_ev_owner", role: "owner" as const };
const editor = await addMember(ws, "u_ev_editor", "editor");
await addMember(ws, "u_ev_other", "editor");
await addMember(ws, "u_ev_viewer", "viewer");
const cookieOf = async (userId: string) => {
  await insertRow("auth_sessions", { token: sha("tok_" + userId), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=tok_${userId}`;
};
const OWNER = await cookieOf("u_ev_owner");
const EDITOR = await cookieOf("u_ev_editor");
const OTHER = await cookieOf("u_ev_other");
const VIEWER = await cookieOf("u_ev_viewer");
const call = async (auth: string, path: string, method = "GET", body?: unknown) => {
  const headers: Record<string, string> = { "content-type": "application/json", origin: base, "x-workspace-id": ws };
  if (!auth.startsWith("kumi_session=")) headers.authorization = `Bearer ${auth}`;
  else headers.cookie = auth;
  const r = await fetch(base + "/api" + path, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* 非 JSON */
  }
  return { status: r.status, body: json };
};

const agentData = {
  description: "", prompt: "你是客服助手", color: "blue", providerId: "demo", model: "", skillIds: [], toolIds: [], mcpIds: [],
  memoryEnabled: false, memoryWrite: false, artifactEnabled: false, sandboxTools: false, maxTurns: 6, maxTokens: 1024,
  timeoutSeconds: 60, approvalTimeoutSeconds: 60, autoApprove: [], subAgentIds: [], reasoningLevel: "off",
  temperature: 0.3, starters: [], promptTemplates: [], status: "ready",
} as any;
const agent = await addResource(owner, "agent", "客服助手", agentData);
const agent2 = await addResource(owner, "agent", "另一个 Agent", agentData);

async function waitIdle(cookie: string, sessionId: string) {
  for (let i = 0; i < 400; i++) {
    const r = await call(cookie, `/sessions/${sessionId}`);
    if (r.status === 200 && !r.body.session.activeRun) return r.body;
    await new Promise((res) => setTimeout(res, 25));
  }
  throw new Error("运行没有结束");
}
/** 编辑者真实跑一轮对话，返回运行 id */
async function chat(cookie: string, text: string, agentId = agent.id) {
  const s = await call(cookie, "/sessions", "POST", { agentId });
  const sid = s.body.id ?? s.body.session?.id;
  const r = await call(cookie, `/sessions/${sid}/runs`, "POST", { input: text });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  await waitIdle(cookie, sid);
  return { sessionId: sid, runId: r.body.runId as string };
}

test("没有模型连接：评估不可用，提示去添加模型", async () => {
  const st = await call(EDITOR, "/evals/status");
  assert.equal(st.body.available, false);
  assert.equal(st.body.judge, null);
  const r = await call(EDITOR, "/evals/runs", "POST", { kind: "records", agentId: agent.id });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /添加一个模型连接/);
});

let providerId = "";
test("有模型连接后可用；所有者能设默认评判模型，编辑者不能", async () => {
  const p = await addResource(owner, "provider", "评判模型", { protocol: "openai", baseUrl: "https://judge.example.com/v1", model: "judge-1" }, "sk-test");
  providerId = p.id;
  const st = await call(EDITOR, "/evals/status");
  assert.equal(st.body.available, true);
  assert.equal(st.body.judge.providerId, p.id);
  assert.equal(st.body.judge.auto, true, "没选过评判模型：标出是默认用的第一个连接");
  assert.equal((await call(EDITOR, "/evals/settings", "PUT", { providerId: p.id, model: "judge-2" })).status, 403);
  const saved = await call(OWNER, "/evals/settings", "PUT", { providerId: p.id, model: "judge-2" });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.judge.model, "judge-2");
  assert.equal(saved.body.judge.auto, false);
});

let recordsRunId = "";
let record1 = { sessionId: "", runId: "" };
test("评估真实运行记录：选这个 Agent 已完成、自己看得到的运行，deepeval 打分并汇总", async () => {
  record1 = await chat(EDITOR, "退货要多久到账？");
  await chat(EDITOR, "怎么修改收货地址？");
  await chat(OTHER, "别人的私密问题");
  await chat(EDITOR, "另一个 Agent 的问题", agent2.id);
  const r = await call(EDITOR, "/evals/runs", "POST", { kind: "records", agentId: agent.id, limit: 10 });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.total, 2, "只选自己看得到、这个 Agent 的运行");
  recordsRunId = r.body.id;
  await evals._drainEvals();
  const done = await call(EDITOR, `/evals/runs/${recordsRunId}`);
  assert.equal(done.body.status, "completed");
  assert.equal(done.body.done, 2);
  assert.deepEqual(Object.keys(done.body.summary.metrics).sort(), ["answer_relevancy", "task_completion"]);
  const row = done.body.results.find((x: any) => x.input === "退货要多久到账？");
  assert.ok(row, "输入来自运行记录");
  assert.ok(row.actualOutput.length > 0, "回答来自运行记录");
  assert.equal(row.sessionId, record1.sessionId);
  assert.equal(row.scores.length, 2);
  for (const s of row.scores) assert.ok(s.score >= 0 && s.score <= 1);
  assert.equal(done.body.config.judge.model, "judge-2", "用默认评判模型");
  assert.ok(judgePrompts.some((p) => p.includes("退货要多久到账")), "评判模型看到的是真实对话");
});

test("权限：别人能看汇总分数，但看不到别人会话里的对话内容；看不到也不能加入评估集；查看者不能发起", async () => {
  const theirs = await call(OTHER, `/evals/runs/${recordsRunId}`);
  assert.equal(theirs.status, 200);
  for (const r of theirs.body.results) {
    assert.equal(r.hidden, true);
    assert.equal(r.input, "");
    assert.equal(r.actualOutput, "");
    assert.equal(r.sessionId, null);
    assert.ok(r.scores.length > 0, "分数照常显示");
    for (const m of r.scores) assert.equal(m.reason, undefined, "评判理由常引用对话内容，看不到会话时不给（终审 I1）");
  }
  assert.ok(!JSON.stringify(theirs.body).includes("退货要多久到账"), "响应里任何地方都没有对话内容");
  const set = await call(OTHER, "/evals/sets", "POST", { name: "别人的集" });
  assert.equal((await call(OTHER, `/evals/results/${theirs.body.results[0].id}/to-set`, "POST", { setId: set.body.id })).status, 403);
  assert.equal((await call(VIEWER, "/evals/runs", "POST", { kind: "records", agentId: agent.id })).status, 403);
});

let setId = "";
test("闭环：评估结果 / 运行记录加入评估集——低分不把这次回答当期望输出（K-16），用例记下加入时的分数作基线（K-18）", async () => {
  const set = await call(EDITOR, "/evals/sets", "POST", { name: "客服回归集", cases: [{ input: "营业时间？", expectedOutput: "9 点到 18 点" }] });
  assert.equal(set.status, 201, JSON.stringify(set.body));
  setId = set.body.id;
  const run = await call(EDITOR, `/evals/runs/${recordsRunId}`);
  const low = run.body.results.find((x: any) => x.input === "怎么修改收货地址？");
  const high = run.body.results.find((x: any) => x.input === "退货要多久到账？");
  await updateRows("eval_results", { id: low.id }, { passed: false });
  await updateRows("eval_results", { id: high.id }, { passed: true });
  // 低分：不传期望输出时留空（不把错答案固化成标准）；记下当时的分数
  const added = await call(EDITOR, `/evals/results/${low.id}/to-set`, "POST", { setId });
  assert.equal(added.status, 200, JSON.stringify(added.body));
  assert.equal(added.body.data.cases.length, 2);
  const c2 = added.body.data.cases[1];
  assert.equal(c2.input, low.input);
  assert.equal(c2.expectedOutput, undefined, "低分回答不当期望输出");
  assert.equal(c2.baseline.passed, false);
  assert.equal(c2.baseline.evalRunId, recordsRunId);
  assert.deepEqual(c2.baseline.scores.map((s: any) => s.id).sort(), ["answer_relevancy", "task_completion"]);
  for (const s of c2.baseline.scores) assert.equal(typeof s.score, "number");
  // 高分：默认用这次回答作期望输出（另一个评估集，不影响下面的回归）
  const side = await call(EDITOR, "/evals/sets", "POST", { name: "旁路集" });
  const hi = await call(EDITOR, `/evals/results/${high.id}/to-set`, "POST", { setId: side.body.id });
  assert.equal(hi.body.data.cases[0].expectedOutput, high.actualOutput.trim(), "通过的回答可以作期望输出");
  assert.equal(hi.body.data.cases[0].baseline.passed, true);
  // 从会话里的运行记录加入：不知道好坏，不预填；这次运行评过分就用那次分数作基线
  // 同一道题（record1 就是「退货要多久到账？」）再加进旁路集：重复题 409，不静默加第二条（稳定性 M21）
  const dup = await call(EDITOR, `/evals/sets/${side.body.id}/cases`, "POST", { fromRunId: record1.runId });
  assert.equal(dup.status, 409, JSON.stringify(dup.body));
  assert.equal(dup.body.code, "duplicate_case");
  assert.equal((await call(EDITOR, `/evals/results/${high.id}/to-set`, "POST", { setId: side.body.id })).status, 409, "评估结果再加一次同样 409");
  const side2 = await call(EDITOR, "/evals/sets", "POST", { name: "旁路集 2" });
  const plain = await call(EDITOR, `/evals/sets/${side2.body.id}/cases`, "POST", { fromRunId: record1.runId });
  assert.equal(plain.status, 200, JSON.stringify(plain.body));
  assert.equal(plain.body.data.cases[0].expectedOutput, undefined, "运行记录不预填期望输出");
  assert.equal(plain.body.data.cases[0].baseline.evalRunId, recordsRunId, "用这次运行最近的评估分数作基线");
  const fromRun = await call(EDITOR, `/evals/sets/${setId}/cases`, "POST", { fromRunId: record1.runId, expectedOutput: "3–5 个工作日到账" });
  assert.equal(fromRun.body.data.cases.length, 3);
  assert.equal(fromRun.body.data.cases[2].expectedOutput, "3–5 个工作日到账");
  assert.equal(fromRun.body.data.cases[2].sourceRunId, record1.runId);
  assert.ok(fromRun.body.data.cases[2].baseline, "运行记录评过分，有基线");
  // 编辑保存用例不丢基线
  const kept = await call(EDITOR, `/evals/sets/${setId}`, "PUT", { cases: fromRun.body.data.cases });
  assert.deepEqual(kept.body.data.cases[1].baseline, c2.baseline);
  const lib = await call(OTHER, "/assets?kind=evalset");
  assert.ok(JSON.stringify(lib.body).includes(setId), "评估集是资产，默认全员可查看");
  assert.equal((await call(OTHER, `/evals/sets/${setId}`, "PUT", { cases: [] })).status, 403, "别人只能查看");
  assert.equal((await call(EDITOR, `/evals/sets/${setId}`, "PUT", { cases: [{ input: "" }] })).status, 400, "用例要有输入");
});

test("评估集重跑：每条新会话里让 Agent 真实回答再打分（评估会话归档、不触发自动评估）；第二次能和上一次对比", async () => {
  const first = await call(EDITOR, "/evals/runs", "POST", { kind: "dataset", agentId: agent.id, setId });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(first.body.total, 3);
  assert.deepEqual(first.body.config.metrics.map((m: any) => m.key), ["correctness", "answer_relevancy", "task_completion"], "有期望输出时默认带上正确性；加入时评过的任务完成度也带上，才能和当时比较（K-18）");
  await evals._drainEvals();
  const done = await call(EDITOR, `/evals/runs/${first.body.id}`);
  assert.equal(done.body.status, "completed", JSON.stringify(done.body.results.map((r: any) => r.error)));
  for (const r of done.body.results) {
    assert.equal(r.status, "done", r.error);
    assert.ok(r.actualOutput, "Agent 真实回答了");
    assert.ok(r.sourceRunId && r.sessionId);
  }
  const s = await call(EDITOR, `/sessions/${done.body.results[0].sessionId}`);
  assert.ok(s.body.session.archived, "评估会话跑完归档");
  assert.equal(s.body.session.kind, "eval", "评估会话建时写入类型（不靠名称前缀）");
  // 评估会话不会被自动评估（即使开了 100% 抽样）
  await call(EDITOR, `/evals/agents/${agent.id}/policy`, "PUT", { enabled: true, samplePercent: 100 });
  evals._setRandomForTests(() => 0);
  const evalRow = done.body.results[0];
  assert.equal(await evals.maybeAutoEval({ workspaceId: ws, userId: editor.userId, runId: evalRow.sourceRunId, sessionId: evalRow.sessionId, agentId: agent.id, status: "completed", demo: false }), false);
  await call(EDITOR, `/evals/agents/${agent.id}/policy`, "PUT", { enabled: false, samplePercent: 20 });
  // 别人：能看到评估集（默认全员可查看）就能看输入与期望；回答、理由属于发起人的评估会话，看不到（终审 I2）
  const theirs = await call(OTHER, `/evals/runs/${first.body.id}`);
  for (const r of theirs.body.results) {
    assert.ok(r.input, "评估集看得到，输入可见");
    assert.equal(r.inputHidden, false);
    assert.equal(r.hidden, true);
    assert.equal(r.actualOutput, "");
    for (const m of r.scores) assert.equal(m.reason, undefined);
  }
  assert.equal(done.body.previous, null);
  // 第一次回归就有基线：来自评估结果 / 评过分的运行记录的两条与加入时的分数对比；手写的用例没有基线
  const byInput = (rs: any[], s: string) => rs.find((r: any) => r.input === s);
  assert.equal(byInput(done.body.results, "营业时间？").vsBaseline, null);
  for (const s of ["怎么修改收货地址？", "退货要多久到账？"]) {
    const v = byInput(done.body.results, s).vsBaseline;
    assert.ok(v && typeof v.before === "number" && typeof v.after === "number" && v.at > 0, s);
    assert.ok(["improved", "regressed", "unchanged"].includes(v.tone));
    assert.equal(byInput(done.body.results, s).vsPrevious, null);
  }
  assert.equal(done.body.comparison.baseline.n, 2);
  assert.equal(done.body.comparison.previous, null);
  const second = await call(EDITOR, "/evals/runs", "POST", { kind: "dataset", agentId: agent.id, setId });
  await evals._drainEvals();
  const again = await call(EDITOR, `/evals/runs/${second.body.id}`);
  assert.equal(again.body.previous.id, first.body.id, "和上一次（同 Agent、同评估集）对比");
  // 逐条和上一次比（按用例）；汇总改善 / 退步 / 持平
  for (const r of again.body.results) assert.ok(r.vsPrevious, "每条用例都有上一次的分数");
  const cmp = again.body.comparison.previous;
  assert.equal(cmp.n, 3);
  assert.equal(cmp.improved + cmp.regressed + cmp.unchanged, 3);
  assert.equal(again.body.comparison.baseline.n, 2);
  // 评估会话不会被「评估运行记录」选中
  const rec = await call(EDITOR, "/evals/runs", "POST", { kind: "records", agentId: agent.id, limit: 50 });
  assert.equal(rec.body.total, 2, "只有那两条真实对话");
  await evals._drainEvals();
});

test("自动评估：Agent 开启后运行结束按抽样入队（每个 Agent 每天一个自动评估任务）；评估会话、演示模型、失败的运行不评", async () => {
  assert.equal((await call(OTHER, `/evals/agents/${agent.id}/policy`, "PUT", { enabled: true, samplePercent: 100 })).status, 200, "编辑者都能改（Agent 默认全员可编辑）");
  const p = await call(EDITOR, `/evals/agents/${agent.id}/policy`, "PUT", { enabled: true, samplePercent: 100, metrics: [{ id: "tone", key: "custom", name: "礼貌", criteria: "回答是否礼貌", threshold: 0.5 }] });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  const e = { workspaceId: ws, userId: editor.userId, runId: record1.runId, sessionId: record1.sessionId, agentId: agent.id, status: "completed", demo: false };
  evals._setRandomForTests(() => 0.5);
  assert.equal(await evals.maybeAutoEval(e), true);
  assert.equal(await evals.maybeAutoEval({ ...e, demo: true }), false, "演示模型不评");
  assert.equal(await evals.maybeAutoEval({ ...e, status: "failed" }), false);
  await call(EDITOR, `/evals/agents/${agent.id}/policy`, "PUT", { enabled: true, samplePercent: 30 });
  assert.equal(await evals.maybeAutoEval(e), false, "没抽中（0.5 ≥ 30%）");
  evals._setRandomForTests(() => 0.1);
  assert.equal(await evals.maybeAutoEval(e), true);
  await evals._drainEvals();
  const runs = await call(EDITOR, `/evals/runs?agentId=${agent.id}`);
  const autos = runs.body.items.filter((r: any) => r.kind === "auto");
  assert.equal(autos.length, 1, "同一天只有一个自动评估任务");
  assert.equal(autos[0].done, 2);
  const q = await call(EDITOR, `/evals/agents/${agent.id}/quality?days=7`);
  assert.equal(q.status, 200);
  // 两次自动评估评的是同一条记录：质量里只算最近一次（K-44）；自定义指标在第一次的评分里
  assert.ok(q.body.evaluated >= 1);
  const autoRun = await call(EDITOR, `/evals/runs/${autos[0].id}`);
  assert.ok(autoRun.body.results.some((r: any) => r.scores.some((m: any) => m.id === "tone")), "自定义指标打了分");
  assert.equal(q.body.policy.enabled, true);
  const ov = await call(VIEWER, "/evals/overview");
  assert.equal(ov.status, 200);
  assert.ok(ov.body.agents.some((a: any) => a.agentId === agent.id && a.evaluated > 0));
});

test("私有评估集：别人连输入都看不到；保存用例不丢说明；删除评估任务连评估会话一起删", async () => {
  const set = await call(EDITOR, "/evals/sets", "POST", { name: "私有集", description: "只给自己", cases: [{ input: "私有问题" }] });
  await call(EDITOR, `/assets/${set.body.id}/sharing`, "PUT", { visibility: "private" });
  await call(EDITOR, `/evals/sets/${set.body.id}/cases`, "POST", { cases: [{ input: "第二条" }] });
  const after = await call(EDITOR, `/evals/sets/${set.body.id}`);
  assert.equal(after.body.data.description, "只给自己", "保存用例不丢说明（终审 I9）");
  // 并发追加不丢
  await Promise.all([1, 2, 3].map((n) => call(EDITOR, `/evals/sets/${set.body.id}/cases`, "POST", { cases: [{ input: `并发 ${n}` }] })));
  assert.equal((await call(EDITOR, `/evals/sets/${set.body.id}`)).body.data.cases.length, 5);
  const r = await call(EDITOR, "/evals/runs", "POST", { kind: "dataset", agentId: agent.id, setId: set.body.id });
  await evals._drainEvals();
  const theirs = await call(OTHER, `/evals/runs/${r.body.id}`);
  assert.ok(theirs.body.results.every((x: any) => x.inputHidden && x.input === ""), "看不到私有评估集，输入也不给");
  const sessions = (await call(EDITOR, `/evals/runs/${r.body.id}`)).body.results.map((x: any) => x.sessionId);
  assert.equal((await call(EDITOR, `/evals/runs/${r.body.id}`, "DELETE")).status, 200);
  for (const sid of sessions) assert.equal((await call(EDITOR, `/sessions/${sid}`)).status, 404, "评估会话一起删掉，不会再被当成真实记录");
});

test("续跑：评估集的一条上次的 Agent 运行没完成（中断）→ 在新会话里重跑，不把半截回答当结果（终审 I4）", async () => {
  const set = await call(EDITOR, "/evals/sets", "POST", { name: "续跑集", cases: [{ input: "续跑问题" }] });
  const r = await call(EDITOR, "/evals/runs", "POST", { kind: "dataset", agentId: agent.id, setId: set.body.id });
  await evals._drainEvals();
  const row = (await call(EDITOR, `/evals/runs/${r.body.id}`)).body.results[0];
  // 模拟：那次运行被中断、行被另一个实例认领后崩溃
  await updateRows("runs", { id: row.sourceRunId }, { status: "interrupted" });
  await updateRows("eval_results", { id: row.id }, { status: "running", heartbeatAt: 1, instanceId: "dead", attempts: 1 });
  await updateRows("eval_runs", { id: r.body.id }, { status: "running" });
  await evals._drainEvals();
  const again = (await call(EDITOR, `/evals/runs/${r.body.id}`)).body;
  assert.equal(again.results[0].status, "done");
  assert.notEqual(again.results[0].sourceRunId, row.sourceRunId, "重跑了一次");
  assert.notEqual(again.results[0].sessionId, row.sessionId, "在新会话里");
  assert.equal(again.status, "completed");
});

test("评判模型出错：这一条记为出错，不算 Agent 不通过，不进通过率", async () => {
  evals._setCompleterForTests(async () => async () => {
    throw new Error("评判模型不可用");
  });
  try {
    const r = await call(EDITOR, "/evals/runs", "POST", { kind: "records", agentId: agent.id, runIds: [record1.runId] });
    await evals._drainEvals();
    const done = (await call(EDITOR, `/evals/runs/${r.body.id}`)).body;
    assert.equal(done.results[0].status, "error");
    assert.equal(done.results[0].passed, null);
    assert.equal(done.summary.passRate, null, "出错的不算进通过率");
    assert.equal(done.summary.errors, 1);
    assert.equal(done.status, "completed");
  } finally {
    evals._setCompleterForTests(async () => async (p, s) => fakeCompleter(p, s));
  }
});

test("会话彻底删除：评估结果里的对话副本一起删", async () => {
  const c = await chat(EDITOR, "要被删掉的对话");
  const r = await call(EDITOR, "/evals/runs", "POST", { kind: "records", agentId: agent.id, runIds: [c.runId] });
  await evals._drainEvals();
  assert.equal((await call(EDITOR, `/sessions/${c.sessionId}?purge=1`, "DELETE")).status, 200);
  const after = (await call(EDITOR, `/evals/runs/${r.body.id}`)).body;
  assert.equal(after.results.length, 0);
});

test("取消：未开始的不再处理；删除只给发起人或所有者", async () => {
  const r = await call(EDITOR, "/evals/runs", "POST", { kind: "dataset", agentId: agent.id, setId });
  const c = await call(EDITOR, `/evals/runs/${r.body.id}/cancel`, "POST", {});
  assert.equal(c.status, 200);
  await evals._drainEvals();
  const after = await call(EDITOR, `/evals/runs/${r.body.id}`);
  assert.equal(after.body.status, "cancelled");
  assert.ok(after.body.results.every((x: any) => ["cancelled", "done", "error"].includes(x.status)));
  assert.equal((await call(OTHER, `/evals/runs/${r.body.id}`, "DELETE")).status, 403);
  assert.equal((await call(OTHER, `/evals/runs/${r.body.id}/cancel`, "POST", {})).status, 403, "取消也只给发起人或所有者");
  assert.equal((await call(EDITOR, `/evals/runs/${r.body.id}`, "DELETE")).status, 200);
  assert.equal((await call(EDITOR, `/evals/runs/${r.body.id}`)).status, 404);
});

test("续跑：心跳过期的「处理中」放回队列重新处理；多次中断的放弃", async () => {
  const r = await call(EDITOR, "/evals/runs", "POST", { kind: "records", agentId: agent.id, runIds: [record1.runId] });
  const rowId = (await call(EDITOR, `/evals/runs/${r.body.id}`)).body.results[0].id;
  // 发起时本实例的运行器已经开始认领（setTimeout 0），先等它处理完，再模拟「另一个实例认领后崩溃」——
  // 否则本实例还在处理这一行时被改成别的实例，两次处理同时写同一行（pg 全量回归里偶发记成出错）
  await evals._drainEvals();
  // 模拟另一个实例认领后崩溃：先把它标成很久以前开始处理的
  await updateRows("eval_results", { id: rowId }, { status: "running", heartbeatAt: 1, instanceId: "dead", attempts: 1 });
  await evals._drainEvals();
  const done = await call(EDITOR, `/evals/runs/${r.body.id}`);
  assert.equal(done.body.results[0].status, "done");
  const r2 = await call(EDITOR, "/evals/runs", "POST", { kind: "records", agentId: agent.id, runIds: [record1.runId] });
  const row2 = (await call(EDITOR, `/evals/runs/${r2.body.id}`)).body.results[0].id;
  await evals._drainEvals();
  await updateRows("eval_results", { id: row2 }, { status: "running", heartbeatAt: 1, instanceId: "dead", attempts: 3 });
  await evals._drainEvals();
  const gave = await call(EDITOR, `/evals/runs/${r2.body.id}`);
  assert.equal(gave.body.results[0].status, "error");
  assert.match(gave.body.results[0].error, /多次中断/);
});

test("稳定性审查 M1：本实例上一代进程遗留的「处理中」启动时立即放回队列（不等心跳过期）；别的实例的、同 id 冲突时都不动", async () => {
  const inst: any = await import("../server/engine/instance");
  const startedAt = inst.instanceProcessStartedAt?.() ?? Date.now();
  const r = await call(EDITOR, "/evals/runs", "POST", { kind: "records", agentId: agent.id, runIds: [record1.runId] });
  const rowId = (await call(EDITOR, `/evals/runs/${r.body.id}`)).body.results[0].id;
  const p = await call(EDITOR, "/evals/runs", "POST", { kind: "records", agentId: agent.id, runIds: [record1.runId] });
  const peerRow = (await call(EDITOR, `/evals/runs/${p.body.id}`)).body.results[0].id;
  await evals._drainEvals();
  // 上一代进程（同一个 INSTANCE_ID）认领后被杀：心跳停在本进程启动之前，但还没过 EVAL_STALE_MS
  await updateRows("eval_results", { id: rowId }, { status: "running", heartbeatAt: startedAt - 1000, instanceId: inst.INSTANCE_ID, attempts: 1 });
  // 别的实例正在处理
  await updateRows("eval_results", { id: peerRow }, { status: "running", heartbeatAt: Date.now(), instanceId: "peer-live", attempts: 1 });
  // 同 id 另有活进程时不接管
  inst.reportInstanceIdConflict("heartbeat");
  assert.equal(await evals.reclaimOwnLeftoverEvals?.(), 0);
  assert.equal((await findRow("eval_results", { id: rowId })).status, "running");
  inst._resetInstanceConflictForTests();
  await evals.reclaimOwnLeftoverEvals?.();
  await evals._drainEvals();
  const done = await call(EDITOR, `/evals/runs/${r.body.id}`);
  assert.equal(done.body.results[0].status, "done", "启动后立即续跑完");
  assert.equal((await findRow("eval_results", { id: peerRow })).status, "running", "别的实例在处理的不动");
  await updateRows("eval_results", { id: peerRow }, { status: "cancelled", finishedAt: Date.now() });
});

test("数据库并发冲突（pg 序列化失败 / 死锁）：这一行放回队列重新处理，不记成出错、不算一次尝试", async () => {
  let thrown = 0;
  evals._setCompleterForTests(async () => {
    if (thrown++ === 0) throw Object.assign(new Error("could not serialize access due to concurrent update"), { code: "40001" });
    return async (p, s) => fakeCompleter(p, s);
  });
  try {
    const r = await call(EDITOR, "/evals/runs", "POST", { kind: "records", agentId: agent.id, runIds: [record1.runId] });
    await evals._drainEvals();
    const done = await call(EDITOR, `/evals/runs/${r.body.id}`);
    assert.equal(done.body.results[0].status, "done", JSON.stringify(done.body.results[0]));
    assert.ok(thrown >= 2, "冲突后重新处理了");
    assert.equal((await findRow("eval_results", { id: done.body.results[0].id })).attempts, 1, "冲突那次不算尝试");
  } finally {
    evals._setCompleterForTests(async () => async (p, s) => {
      judgePrompts.push(p);
      return fakeCompleter(p, s);
    });
  }
});

test("API Key：能发起与读取（接 CI），受 Agent 范围限制", async () => {
  const scoped: any = await createApiKey(owner, "CI", "editor", [agent.id], null);
  // Key 以创建者（所有者）的身份评估：只能评所有者看得到的记录（编辑者的私有会话不行）
  assert.equal((await call(scoped.key, "/evals/runs", "POST", { kind: "records", agentId: agent.id, runIds: [record1.runId] })).status, 400);
  const mine = await chat(OWNER, "所有者自己的问题");
  const r = await call(scoped.key, "/evals/runs", "POST", { kind: "records", agentId: agent.id, runIds: [mine.runId] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal((await call(scoped.key, "/evals/runs", "POST", { kind: "records", agentId: agent2.id })).status, 403);
  await evals._drainEvals();
  assert.equal((await call(scoped.key, `/evals/runs/${r.body.id}`)).body.status, "completed");
  assert.ok((await countRows("eval_results")) > 0);
});

test("存为评估报告：页面资产（默认私有），按生成者能看到的范围；内容做 HTML 转义", async () => {
  const c = await chat(EDITOR, "<script>alert(1)</script> 报告里的问题");
  const r = await call(EDITOR, "/evals/runs", "POST", { kind: "records", agentId: agent.id, runIds: [c.runId, record1.runId] });
  await evals._drainEvals();
  const mine = await call(EDITOR, `/evals/runs/${r.body.id}/report`, "POST", {});
  assert.equal(mine.status, 201, JSON.stringify(mine.body));
  const page = await call(EDITOR, `/resources/${mine.body.id}`);
  assert.equal(page.body.data.format, "html");
  const html: string = page.body.data.content;
  assert.match(html, /评估报告/);
  assert.match(html, /客服助手/);
  assert.ok(!html.includes("<script>alert(1)</script>"), "对话内容转义");
  assert.equal((await call(OTHER, `/resources/${mine.body.id}`)).status, 404, "报告默认私有");
  // 别人生成同一次评估的报告：看不到的会话只有分数
  const theirs = await call(OTHER, `/evals/runs/${r.body.id}/report`, "POST", {});
  assert.equal(theirs.status, 201);
  const theirHtml: string = (await call(OTHER, `/resources/${theirs.body.id}`)).body.data.content;
  assert.ok(!theirHtml.includes("报告里的问题") && !theirHtml.includes("退货要多久到账"), "不含别人会话的内容");
  assert.match(theirHtml, /看不到的会话只列出分数（2 条）/);
  assert.equal((await call(VIEWER, `/evals/runs/${r.body.id}/report`, "POST", {})).status, 403);
});

test("K-01：对 Agent 有管理权限的人能评估它的全部运行；看不到的会话只给分数，不能加入评估集；没有管理权限的只评自己看得到的", async () => {
  const theirs = await chat(OTHER, "K01 别人的私密问题");
  const mine = await chat(EDITOR, "K01 编辑者自己的问题");
  // 编辑者对所有者建的 Agent 没有管理权限：只评自己看得到的
  const ed = await call(EDITOR, "/evals/runs", "POST", { kind: "records", agentId: agent.id, runIds: [theirs.runId, mine.runId] });
  assert.equal(ed.status, 201, JSON.stringify(ed.body));
  assert.equal(ed.body.total, 1, "编辑者看不到别人的会话");
  // 所有者（对配置类有管理权）：两条都评；看不到的会话只显示分数
  const own = await call(OWNER, "/evals/runs", "POST", { kind: "records", agentId: agent.id, runIds: [theirs.runId, mine.runId] });
  assert.equal(own.status, 201, JSON.stringify(own.body));
  assert.equal(own.body.total, 2);
  await evals._drainEvals();
  const done = await call(OWNER, `/evals/runs/${own.body.id}`);
  assert.equal(done.body.done, 2);
  for (const r of done.body.results) {
    assert.equal(r.status, "done", r.error);
    assert.equal(r.hidden, true, "所有者看不到成员的私有会话");
    assert.equal(r.input, "");
    assert.equal(r.actualOutput, "");
    assert.ok(r.scores.length > 0 && r.scores.every((m: any) => typeof m.score === "number" && m.reason === undefined), "只有分数");
  }
  assert.ok(!JSON.stringify(done.body).includes("K01 别人的私密问题"));
  const set = await call(OWNER, "/evals/sets", "POST", { name: "K01 集" });
  assert.equal((await call(OWNER, `/evals/results/${done.body.results[0].id}/to-set`, "POST", { setId: set.body.id })).status, 403, "看不到的不能加入评估集");
  // 默认范围（不指定 runIds）同一规则：所有者选得到别人的记录
  const all = await call(OWNER, "/evals/runs", "POST", { kind: "records", agentId: agent.id, limit: 200 });
  const allEd = await call(EDITOR, "/evals/runs", "POST", { kind: "records", agentId: agent.id, limit: 200 });
  assert.ok(all.body.total > allEd.body.total, `所有者 ${all.body.total} 条，编辑者 ${allEd.body.total} 条`);
  await evals._drainEvals();
});

test("K-44：质量统计里同一条运行记录只算最近一次评分；评估集回归单独统计；内置构建助手不出现在概览", async () => {
  const qa = await addResource(owner, "agent", "K44 助手", agentData);
  const c = await chat(EDITOR, "K44 问题", qa.id);
  for (let i = 0; i < 3; i++) {
    await call(EDITOR, "/evals/runs", "POST", { kind: "records", agentId: qa.id, runIds: [c.runId] });
    await evals._drainEvals();
  }
  // 旧的两次评分记成不通过，最近一次通过：只算最近一次
  const rows = (await findRows("eval_results", { agentId: qa.id }, { createdAt: "ASC" })) as any[];
  assert.equal(rows.length, 3);
  for (const r of rows.slice(0, 2)) await updateRows("eval_results", { id: r.id }, { passed: false });
  await updateRows("eval_results", { id: rows[2].id }, { passed: true });
  // 一次评估集回归（单独统计）
  const set = await call(EDITOR, "/evals/sets", "POST", { name: "K44 集", cases: [{ input: "K44 回归问题" }] });
  await call(EDITOR, "/evals/runs", "POST", { kind: "dataset", agentId: qa.id, setId: set.body.id });
  await evals._drainEvals();
  const q = await call(EDITOR, `/evals/agents/${qa.id}/quality?days=30`);
  assert.equal(q.body.evaluated, 1, "三次评同一条记录只算一条");
  assert.equal(q.body.passRate, 1, "按最近一次（通过）");
  assert.equal(q.body.low.length, 0, "旧的不通过评分不再算作「最近未通过」");
  assert.equal(q.body.regression.evaluated, 1, "评估集回归单独统计");
  assert.equal(q.body.daily.reduce((n: number, d: any) => n + d.n, 0), 1, "每天的趋势只算真实运行");
  // 主助手 Kumi（工作空间设置 assistant.agentId 记着的）不出现在概览的 Agent 列表
  const builder = await addResource(owner, "agent", "Kumi 替身", agentData);
  await updateRows("workspaces", { id: ws }, { settings: JSON.stringify({ assistant: { agentId: builder.id } }) });
  const ov = await call(EDITOR, "/evals/overview");
  assert.ok(ov.body.agents.some((a: any) => a.agentId === qa.id));
  assert.ok(!ov.body.agents.some((a: any) => a.agentId === builder.id), "Kumi 不在质量概览的 Agent 列表里");
});
