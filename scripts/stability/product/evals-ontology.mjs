// 产品稳定性审查 · 评估 / 质量（组 evals-ontology）。本体部分在 eo-onto.mjs、eo-ui.mjs。
// 用法：cd /tmp/kumi-stabp/scripts/stability/product && node evals-ontology.mjs [case 前缀过滤]
// 真实模型：deepseek（openrouter-claude 连接），Agent「走查 3 · 无工具」；评估集 1–2 条小题。
import { makeCopy, Server, roles, runCase, log, sleep, dbAll, expect, record, PROOT } from "./plib.mjs";
import { join } from "node:path";

const FILE = `${PROOT}/runs-evals-ontology.jsonl`;
const M = "evals";
const ONLY = process.argv[2] || "";
const AGENT = "agent_0352165c88c444f49e021b06205282bb"; // 走查 3 · 无工具（deepseek）
const JUDGE = { providerId: "provider_617f8b25af064e0a95283d3ad53f2b04", model: "~deepseek/deepseek-flash-latest" };
const SRC_RUN = "run_573fd7e3f6c34b0b99dea1018478ba83"; // 这个 Agent 已完成的一次运行（种子里的会话）
const CASES2 = [
  { input: "1 加 1 等于几？只回答阿拉伯数字。", expectedOutput: "2" },
  { input: "把「你好」翻译成英文，只回答一个单词。", expectedOutput: "Hello" },
];
const CASES1 = [CASES2[0]];

const dir = makeCopy("eo-evals");
const DB = join(dir, "data", "kumi.sqlite");
const srv = new Server(dir);
const T0 = Date.now();
log("起服务", await srv.start(), srv.base, "pid", srv.pid);
let R = await roles(srv.base);
const relogin = async () => { R = await roles(srv.base); };
const want = (n) => !ONLY || n.startsWith(ONLY);

const newSet = async (cases, name = "稳定性 " + Date.now()) => R.owner.ok("/evals/sets", "POST", { name, cases });
const startRun = (setId, extra = {}) => R.owner.api("/evals/runs", "POST", { kind: "dataset", agentId: AGENT, setId, judge: JUDGE, ...extra });

/** 轮询评估任务直到不是 running；返回 { run, statuses, progress, ms } */
async function waitRun(id, timeoutMs = 8 * 60_000, c = R.owner) {
  const t0 = Date.now();
  const statuses = [];
  const progress = [];
  for (;;) {
    const r = await c.api(`/evals/runs/${id}`);
    if (r.status !== 200) throw new Error(`GET /evals/runs/${id} → ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
    const run = r.body;
    if (statuses.at(-1) !== run.status) statuses.push(run.status);
    if (progress.at(-1) !== run.done) progress.push(run.done);
    if (run.status !== "running") return { run, statuses, progress, ms: Date.now() - t0 };
    if (Date.now() - t0 > timeoutMs) return { run, statuses, progress, ms: Date.now() - t0, timedOut: true };
    await sleep(1000);
  }
}
const resultRows = (evrun) => dbAll(DB, "select id,status,error,attempts,sessionId,sourceRunId,passed from eval_results where evalRunId=? order by createdAt", evrun);
const runRow = (id) => dbAll(DB, "select id,status,error,inputTokens,cacheReadTokens from runs where id=?", id)[0];

/** 结果可读：每条有输入、回答、分数（指标名 + 0..1 分 + 理由）、判定 */
function readable(run) {
  const bad = [];
  for (const x of run.results) {
    if (x.status !== "done") { bad.push(`${x.id} status=${x.status} error=${x.error}`); continue; }
    if (!x.input || !x.actualOutput) bad.push(`${x.id} 缺输入或回答`);
    if (typeof x.passed !== "boolean") bad.push(`${x.id} passed=${x.passed}`);
    if (!x.scores?.length) bad.push(`${x.id} 没有分数`);
    for (const s of x.scores ?? []) {
      if (!s.name || typeof s.score !== "number" || s.score < 0 || s.score > 1) bad.push(`${x.id} 分数不合格 ${JSON.stringify(s).slice(0, 120)}`);
      if (!s.reason || /^\s*[{[]/.test(s.reason)) bad.push(`${x.id} 理由缺失或是原始 JSON：${String(s.reason).slice(0, 80)}`);
    }
  }
  if (typeof run.summary?.passRate !== "number") bad.push("summary.passRate 不是数字");
  return bad;
}

// ───────── E1 评估集：建、从会话加入、手写、校验 ─────────
if (want("E1")) {
  await runCase(M, "E1a 建评估集（手写 2 题）+ 从会话加入一题", 3, async (i) => {
    const set = await newSet(CASES2);
    expect(set.data.cases.length === 2 && set.data.cases.every((c) => c.id), "建出来的用例数 / id 不对：" + JSON.stringify(set.data.cases).slice(0, 200));
    const add = await R.owner.api(`/evals/sets/${set.id}/cases`, "POST", { fromRunId: SRC_RUN });
    expect(add.status === 200, `从会话加入 → ${add.status} ${JSON.stringify(add.body).slice(0, 200)}`);
    const got = await R.owner.ok(`/evals/sets/${set.id}`);
    const c = got.data.cases.find((x) => x.sourceRunId === SRC_RUN);
    expect(got.data.cases.length === 3 && c && c.input?.length > 0, "从会话加入后用例不对：" + JSON.stringify(got.data.cases.map((x) => [x.id, x.sourceRunId, x.input?.slice(0, 30)])));
    expect(!c.expectedOutput, "从会话加入不应默认把回答当期望输出（K-16）");
    // 手写一题追加 + 按条改 + 按条删
    const app = await R.owner.ok(`/evals/sets/${set.id}/cases`, "POST", { cases: [{ input: "手写第 4 题", expectedOutput: "x" }] });
    const c4 = app.data.cases.at(-1);
    const pat = await R.owner.api(`/evals/sets/${set.id}/cases/${c4.id}`, "PATCH", { expectedOutput: "y" });
    expect(pat.status === 200 && pat.body.case.expectedOutput === "y", "按条改失败 " + pat.status);
    const del = await R.owner.api(`/evals/sets/${set.id}/cases/${c4.id}`, "DELETE");
    expect(del.status === 200 && del.body.count === 3, "按条删失败 " + JSON.stringify(del.body));
    return { ok: true, ids: { setId: set.id } };
  }, FILE);

  await runCase(M, "E1b 校验：空名 / 空题 / 超长题 / 空集跑评估 / 不存在的会话运行", 3, async () => {
    const issues = [];
    const chk = async (label, p, wantStatus, body, method = "POST") => {
      const r = await R.owner.api(p, method, body);
      const msgText = typeof r.body === "object" ? r.body?.error ?? "" : String(r.body);
      if (r.status !== wantStatus) issues.push(`${label}：期望 ${wantStatus} 实际 ${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
      else if (wantStatus >= 400 && (!msgText || /zod|invalid_type|too_big|Expected|ZodError|\[\{/.test(msgText))) issues.push(`${label}：错误文案不是给人看的「${msgText.slice(0, 160)}」`);
      return r;
    };
    await chk("空名字", "/evals/sets", 400, { name: "  ", cases: CASES1 });
    await chk("空题目", "/evals/sets", 400, { name: "空题", cases: [{ input: "   " }] });
    await chk("超长题 8001 字", "/evals/sets", 400, { name: "超长", cases: [{ input: "长".repeat(8001) }] });
    const ok8000 = await chk("8000 字边界", "/evals/sets", 201, { name: "边界", cases: [{ input: "长".repeat(8000) }] });
    const empty = await chk("空集可以建", "/evals/sets", 201, { name: "空集" });
    if (empty.status === 201) {
      const r = await chk("空集跑评估", "/evals/runs", 400, { kind: "dataset", agentId: AGENT, setId: empty.body.id, judge: JUDGE });
      if (r.status === 400 && !/还没有用例/.test(r.body?.error ?? "")) issues.push("空集跑评估文案：" + r.body?.error);
    }
    if (ok8000.status === 201) await chk("不存在的运行加入", `/evals/sets/${ok8000.body.id}/cases`, 404, { fromRunId: "run_doesnotexist" });
    await chk("501 题超上限", "/evals/sets", 400, { name: "超量", cases: Array.from({ length: 501 }, (_, k) => ({ input: "题 " + k })) });
    return { ok: !issues.length, detail: issues.join("；") || undefined };
  }, FILE);

  await runCase(M, "E1c 重复题：同一题加两次 / 同一会话运行加两次", 3, async () => {
    const set = await newSet([CASES1[0], CASES1[0]]);
    const a1 = await R.owner.ok(`/evals/sets/${set.id}/cases`, "POST", { fromRunId: SRC_RUN });
    const a2 = await R.owner.api(`/evals/sets/${set.id}/cases`, "POST", { fromRunId: SRC_RUN });
    const got = await R.owner.ok(`/evals/sets/${set.id}`);
    const inputs = got.data.cases.map((c) => c.input);
    const dup = inputs.length - new Set(inputs).size;
    // 修复后（产品稳定性审查 M21）：同一运行再加一次 409 duplicate_case 并说是第几条；建集时的重复题跳过
    const ok = a2.status === 409 && a2.body?.code === "duplicate_case" && dup === 0;
    return { ok, detail: `建集 2 条同题 + 同一运行加两次：第二次加 ${a2.status} ${a2.body?.code ?? ""}「${a2.body?.error ?? ""}」；最终 ${inputs.length} 条，重复 ${dup} 条（第一次加 ${a1?.data?.cases?.length ?? "?"} 条）`, ids: { setId: set.id, dupCount: dup } };
  }, FILE);

  await runCase(M, "E1d 并发追加 6 条不互相覆盖 + 角色权限", 3, async () => {
    const set = await newSet(CASES1);
    const rs = await Promise.all(Array.from({ length: 6 }, (_, k) => R.owner.api(`/evals/sets/${set.id}/cases`, "POST", { cases: [{ input: `并发 ${k}` }] })));
    const got = await R.owner.ok(`/evals/sets/${set.id}`);
    const issues = [];
    if (rs.some((r) => r.status !== 200)) issues.push("并发追加有失败：" + rs.map((r) => r.status).join(","));
    if (got.data.cases.length !== 7) issues.push(`并发追加后期望 7 条，实际 ${got.data.cases.length}`);
    for (const role of ["member", "viewer"]) {
      const r = await R[role].api("/evals/sets", "POST", { name: "越权", cases: CASES1 });
      if (r.status !== 403) issues.push(`${role} 建评估集期望 403 实际 ${r.status}`);
      const r2 = await R[role].api("/evals/runs", "POST", { kind: "dataset", agentId: AGENT, setId: set.id, judge: JUDGE });
      if (r2.status < 400) issues.push(`${role} 发起评估期望被拒，实际 ${r2.status}`);
    }
    return { ok: !issues.length, detail: issues.join("；") || undefined, ids: { setId: set.id } };
  }, FILE);
}

// ───────── E7a 自动评估设置（不用模型） ─────────
if (want("E7")) {
  await runCase(M, "E7a 自动评估设置：开关 / 频率 / 校验 / 权限 / 重启后保留", 3, async (i) => {
    const issues = [];
    const pct = [30, 55, 100][i - 1];
    const put = await R.owner.api(`/evals/agents/${AGENT}/policy`, "PUT", { enabled: true, samplePercent: pct, judge: JUDGE });
    if (put.status !== 200 || put.body.enabled !== true || put.body.samplePercent !== pct) issues.push(`打开失败 ${put.status} ${JSON.stringify(put.body).slice(0, 160)}`);
    for (const bad of [0, 101, -5]) {
      const r = await R.owner.api(`/evals/agents/${AGENT}/policy`, "PUT", { enabled: true, samplePercent: bad });
      if (r.status !== 400) issues.push(`samplePercent=${bad} 期望 400 实际 ${r.status}`);
    }
    const v = await R.viewer.api(`/evals/agents/${AGENT}/policy`, "PUT", { enabled: false, samplePercent: 10 });
    if (v.status !== 403 && v.status !== 404) issues.push(`viewer 改策略期望 403 实际 ${v.status}`);
    const m = await R.member.api(`/evals/agents/${AGENT}/policy`, "PUT", { enabled: false, samplePercent: 10 });
    if (m.status !== 403 && m.status !== 404) issues.push(`member 改策略期望 403 实际 ${m.status}`);
    await srv.stop();
    await srv.start();
    await relogin();
    const g = await R.owner.ok(`/evals/agents/${AGENT}/policy`);
    if (!g.enabled || g.samplePercent !== pct || g.judge?.providerId !== JUDGE.providerId) issues.push(`重启后策略丢失：${JSON.stringify(g).slice(0, 200)}`);
    const q = await R.owner.ok(`/evals/agents/${AGENT}/quality`);
    if (!q.policy?.enabled || q.policy.samplePercent !== pct) issues.push(`质量页的策略与设置不一致：${JSON.stringify(q.policy)}`);
    const off = await R.owner.ok(`/evals/agents/${AGENT}/policy`, "PUT", { enabled: false, samplePercent: pct });
    if (off.enabled) issues.push("关闭失败");
    return { ok: !issues.length, detail: issues.join("；") || undefined };
  }, FILE);
}

// ───────── E2 跑评估：状态流转、进度、分数可读 ─────────
const doneRuns = [];
if (want("E2")) {
  // 跑评估期间把自动评估开到 100%：评估集重跑建的评估会话不应再被自动评估（交叉检查，不额外花模型）
  await R.owner.ok(`/evals/agents/${AGENT}/policy`, "PUT", { enabled: true, samplePercent: 100, judge: JUDGE });
  await runCase(M, "E2 跑评估（2 题）：running→completed、进度单调、每题判定可读", 3, async () => {
    const set = await newSet(CASES2);
    const r = await startRun(set.id);
    expect(r.status === 201, `发起 → ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
    const first = r.body.status;
    const w = await waitRun(r.body.id);
    const issues = [];
    if (w.timedOut) issues.push(`8 分钟还没跑完：${JSON.stringify(resultRows(r.body.id))}`);
    if (w.run.status !== "completed") issues.push(`最终状态 ${w.run.status}`);
    for (let k = 1; k < w.progress.length; k++) if (w.progress[k] < w.progress[k - 1]) issues.push("进度倒退 " + w.progress.join("→"));
    if (w.run.done !== 2 || w.run.total !== 2) issues.push(`done/total=${w.run.done}/${w.run.total}`);
    issues.push(...readable(w.run));
    // 评估会话：已归档、不在会话列表、不被自动评估
    const sids = w.run.results.map((x) => x.sessionId).filter(Boolean);
    const arch = sids.length ? dbAll(DB, `select id,archived from sessions where id in (${sids.map(() => "?").join(",")})`, ...sids) : [];
    if (arch.some((s) => !s.archived)) issues.push("评估会话没归档：" + JSON.stringify(arch));
    const auto = sids.length ? dbAll(DB, `select id from eval_results where caseId is null and sessionId in (${sids.map(() => "?").join(",")})`, ...sids) : [];
    if (auto.length) issues.push(`评估会话被自动评估了 ${auto.length} 条`);
    // changedSince 轮询
    const part = await R.owner.ok(`/evals/runs/${r.body.id}?changedSince=0`);
    if (!part.partial || part.results.length !== 2) issues.push("changedSince=0 应返回全部 2 条 partial 结果");
    doneRuns.push(r.body.id);
    const scores = w.run.results.map((x) => `${x.passed ? "过" : "没过"}[${x.scores.map((s) => `${s.key}:${s.score}`).join(",")}]`).join(" ");
    return { ok: !issues.length, detail: (issues.join("；") || "") + ` | 状态 ${first}→${w.statuses.join("→")} 进度 ${w.progress.join("→")} 用时 ${Math.round(w.ms / 1000)}s 通过率 ${w.run.summary.passRate} ${scores}`, ids: { evalRunId: r.body.id, setId: set.id, sessions: sids } };
  }, FILE);
  await R.owner.ok(`/evals/agents/${AGENT}/policy`, "PUT", { enabled: false, samplePercent: 100, judge: JUDGE });
}

// ───────── E5 重启后结果仍在 ─────────
if (want("E5")) {
  if (!doneRuns.length) doneRuns.push(...dbAll(DB, "select id from eval_runs where kind='dataset' and status='completed' order by createdAt desc limit 3").map((r) => r.id));
  await runCase(M, "E5 评估结果在服务重启（SIGTERM / kill -9）后仍在", 3, async (i) => {
    const before = await Promise.all(doneRuns.map((id) => R.owner.ok(`/evals/runs/${id}`)));
    if (i === 2) await srv.kill9(); else await srv.stop();
    await srv.start();
    await relogin();
    const after = await Promise.all(doneRuns.map((id) => R.owner.ok(`/evals/runs/${id}`)));
    const strip = (x) => JSON.stringify({ s: x.status, sum: x.summary, res: x.results.map((y) => [y.id, y.status, y.passed, y.scores.map((s) => s.score)]) });
    const diff = before.filter((b, k) => strip(b) !== strip(after[k])).map((b) => b.id);
    const list = await R.owner.ok("/evals/runs?kind=dataset");
    const missing = doneRuns.filter((id) => !list.items.some((x) => x.id === id));
    return { ok: !diff.length && !missing.length, detail: diff.length || missing.length ? `重启后变化：${diff.join(",")} 列表缺：${missing.join(",")}` : `${doneRuns.length} 个任务${i === 2 ? "（kill -9）" : ""}重启前后一致`, ids: { runs: doneRuns } };
  }, FILE);
}

// ───────── E3 取消 ─────────
if (want("E3")) {
  await runCase(M, "E3 取消：进行中取消 → cancelled，不再变回、没有残留进行中的行与 Agent 运行", 3, async (i) => {
    const set = await newSet(CASES2);
    const r = await startRun(set.id);
    expect(r.status === 201, "发起失败 " + r.status);
    const id = r.body.id;
    // 第 1 次：一发起就取消；第 2、3 次：等到有一条 Agent 运行已经开始再取消
    if (i > 1) for (let k = 0; k < 60 && !resultRows(id).some((x) => x.sourceRunId); k++) await sleep(500);
    const c = await R.owner.api(`/evals/runs/${id}/cancel`, "POST", {});
    const issues = [];
    if (c.status !== 200 || c.body.status !== "cancelled") issues.push(`取消 → ${c.status} ${c.body?.status}`);
    const c2 = await R.owner.api(`/evals/runs/${id}/cancel`, "POST", {});
    if (c2.status !== 200) issues.push(`重复取消 → ${c2.status} ${JSON.stringify(c2.body).slice(0, 120)}`);
    // 等处理中的行收尾
    let rows = [];
    for (let k = 0; k < 90; k++) { rows = resultRows(id); if (!rows.some((x) => x.status === "running" || x.status === "pending")) break; await sleep(1000); }
    const run = await R.owner.ok(`/evals/runs/${id}`);
    if (run.status !== "cancelled") issues.push(`取消后状态变成 ${run.status}`);
    if (rows.some((x) => x.status === "running" || x.status === "pending")) issues.push("90 秒后还有进行中的行：" + JSON.stringify(rows));
    const agentRuns = rows.map((x) => x.sourceRunId).filter(Boolean).map(runRow);
    if (agentRuns.some((x) => x && ["running", "awaiting_approval"].includes(x.status))) issues.push("Agent 运行没停：" + JSON.stringify(agentRuns));
    if (rows.some((x) => x.status === "done")) issues.push(`取消后仍有行记成 done：${rows.filter((x) => x.status === "done").length} 条（取消前已完成的除外）`);
    const view = run.results.map((x) => x.status).join(",");
    return { ok: !issues.length, detail: (issues.join("；") || "") + ` | 行状态 ${view}，Agent 运行 ${agentRuns.map((x) => x?.status).join(",")}`, ids: { evalRunId: id } };
  }, FILE);
}

// ───────── E4 并发两次跑 ─────────
if (want("E4")) {
  await runCase(M, "E4 同一评估集并发发起两次（各 1 题）：都完成、互不串结果", 3, async () => {
    const set = await newSet(CASES1);
    const [a, b] = await Promise.all([startRun(set.id), startRun(set.id)]);
    expect(a.status === 201 && b.status === 201, `发起 ${a.status}/${b.status}`);
    const [wa, wb] = await Promise.all([waitRun(a.body.id), waitRun(b.body.id)]);
    const issues = [];
    for (const w of [wa, wb]) {
      if (w.run.status !== "completed") issues.push(`${w.run.id} 状态 ${w.run.status}${w.timedOut ? "（超时）" : ""}`);
      if (w.run.results.length !== 1) issues.push(`${w.run.id} 结果 ${w.run.results.length} 条`);
      issues.push(...readable(w.run).map((x) => w.run.id + " " + x));
    }
    const sa = wa.run.results[0]?.sessionId, sb = wb.run.results[0]?.sessionId;
    if (sa && sa === sb) issues.push("两次评估用了同一个会话");
    return { ok: !issues.length, detail: issues.join("；") || `用时 ${Math.round(wa.ms / 1000)}s / ${Math.round(wb.ms / 1000)}s`, ids: { a: a.body.id, b: b.body.id } };
  }, FILE);
}

// ───────── E6 跑到一半 kill -9 ─────────
if (want("E6")) {
  await runCase(M, "E6 跑到一半 kill -9 服务 → 重启后续跑完成或明确标为出错（不永远 running）", 3, async () => {
    const set = await newSet(CASES1);
    const r = await startRun(set.id);
    expect(r.status === 201, "发起失败 " + r.status);
    const id = r.body.id;
    let rows = [];
    for (let k = 0; k < 120; k++) { rows = resultRows(id); if (rows.some((x) => x.status === "running" && x.sourceRunId)) break; await sleep(250); }
    const killedAt = Date.now();
    const agentRun = rows.find((x) => x.sourceRunId)?.sourceRunId;
    const agentStatusBefore = agentRun ? runRow(agentRun)?.status : null;
    await srv.kill9();
    await srv.start();
    await relogin();
    const mid = await R.owner.ok(`/evals/runs/${id}`);
    const w = await waitRun(id, 10 * 60_000);
    const after = resultRows(id);
    const issues = [];
    if (w.timedOut) issues.push(`重启 10 分钟后仍是 running：${JSON.stringify(after)}`);
    if (w.run.status === "completed" && w.run.results.some((x) => x.status === "running" || x.status === "pending")) issues.push("任务已完成但还有进行中的行");
    const recoverS = Math.round((Date.now() - killedAt) / 1000);
    return {
      ok: !issues.length,
      detail: (issues.join("；") || "") + ` | kill 时 Agent 运行 ${agentStatusBefore}；重启后立即看 ${mid.status} ${mid.done}/${mid.total}；最终 ${w.run.status}，行 ${after.map((x) => `${x.status}(尝试 ${x.attempts}${x.error ? "，" + x.error : ""})`).join(",")}；kill 到结束 ${recoverS}s`,
      ids: { evalRunId: id, agentRun },
    };
  }, FILE);
}

// ───────── E7b 自动评估触发（真实对话） ─────────
if (want("E7")) {
  await runCase(M, "E7b 自动评估触发：开 100% 时一次对话入队并打分；关掉后不入队", 3, async () => {
    const chat = async (input) => {
      const s = await R.owner.ok("/sessions", "POST", { agentId: AGENT });
      const run = await R.owner.ok(`/sessions/${s.id}/runs`, "POST", { input });
      for (let k = 0; k < 240; k++) { const x = runRow(run.runId); if (x && !["running", "awaiting_approval", "queued"].includes(x.status)) return { ...x, sessionId: s.id }; await sleep(500); }
      return { ...runRow(run.runId), sessionId: s.id, timedOut: true };
    };
    const issues = [];
    await R.owner.ok(`/evals/agents/${AGENT}/policy`, "PUT", { enabled: true, samplePercent: 100, judge: JUDGE });
    const on = await chat("2 加 3 等于几？只回答数字。");
    if (on.status !== "completed") issues.push(`对话没完成 ${on.status}`);
    let row;
    for (let k = 0; k < 120; k++) { row = dbAll(DB, "select r.id,r.status,r.passed,r.error,e.kind,e.status runStatus,e.day from eval_results r join eval_runs e on e.id=r.evalRunId where r.sourceRunId=? and r.caseId is null", on.id)[0]; if (row && row.status !== "pending" && row.status !== "running") break; await sleep(1000); }
    if (!row) issues.push("开了 100% 自动评估，对话完成后没有入队");
    else if (row.status !== "done") issues.push(`自动评估没打完分：${JSON.stringify(row)}`);
    else if (row.kind !== "auto") issues.push("入队的不是 auto 任务");
    await R.owner.ok(`/evals/agents/${AGENT}/policy`, "PUT", { enabled: false, samplePercent: 100, judge: JUDGE });
    const off = await chat("3 加 3 等于几？只回答数字。");
    await sleep(3000);
    const row2 = dbAll(DB, "select id from eval_results where sourceRunId=?", off.id);
    if (row2.length) issues.push("关掉后仍然入队了");
    const q = await R.owner.ok(`/evals/agents/${AGENT}/quality`);
    if (!(q.evaluated >= 1)) issues.push("质量页 evaluated 没算上自动评估");
    return { ok: !issues.length, detail: (issues.join("；") || "") + ` | 自动评估行 ${JSON.stringify(row)}；质量 evaluated=${q.evaluated} passRate=${q.passRate}`, ids: { onRun: on.id, offRun: off.id } };
  }, FILE);
}

// ───────── 质量概览接口（顺带看耗时） ─────────
if (want("E8")) {
  await runCase(M, "E8 质量概览 / 任务列表接口可用（耗时、分页）", 3, async () => {
    const t1 = Date.now();
    const ov = await R.owner.api("/evals/overview?days=7");
    const ovMs = Date.now() - t1;
    const t2 = Date.now();
    const ls = await R.owner.api("/evals/runs?limit=2");
    const lsMs = Date.now() - t2;
    const issues = [];
    if (ov.status !== 200) issues.push("overview " + ov.status);
    if (ls.status !== 200 || ls.body.items.length > 2) issues.push("runs 分页 " + ls.status);
    if (ls.body?.nextCursor) {
      const p2 = await R.owner.api(`/evals/runs?limit=2&cursor=${ls.body.nextCursor}`);
      if (p2.status !== 200 || p2.body.items.some((x) => ls.body.items.some((y) => y.id === x.id))) issues.push("第二页与第一页重复");
    }
    const bad = await R.owner.api("/evals/runs?cursor=garbage");
    if (bad.status !== 400) issues.push("坏游标期望 400 实际 " + bad.status);
    return { ok: !issues.length, detail: (issues.join("；") || "") + ` | overview ${ovMs}ms ${ov.bytes.length}B（${ov.body?.agents?.length} 个 Agent）runs ${lsMs}ms` };
  }, FILE);
}

// 用量：本次脚本期间的模型用量（未命中缓存输入）
const usage = dbAll(DB, "select source, sum(inputTokens) inp, sum(cacheReadTokens) cr, sum(outputTokens) outp, count(*) n from usage_events where at >= ? group by source", T0);
const miss = usage.reduce((n, u) => n + u.inp, 0); // inputTokens 已去掉缓存命中
record({ module: M, case: "用量", iter: 0, ok: true, ms: Date.now() - T0, detail: `未命中缓存输入 ${miss}；${JSON.stringify(usage)}` }, FILE);
log("用量", miss, JSON.stringify(usage));
await srv.stop();
