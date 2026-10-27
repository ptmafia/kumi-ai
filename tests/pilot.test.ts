/**
 * 平台管理 · 试点（server/pilot/）：三个成功指标（第一次算对的数、每周拍板、两周后还在用）与卡点按工作空间拼出来，只读现有记录；
 * 回答下面的「这条回答不对」写一条审计、落到试点页。非平台管理员 403；看不到会话的人不能对它反馈；API Key 不行。三库同一套断言。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { findRows, insertRow, seedUser, seedWorkspace, setupTestDb, teardownTestDb, updateRows } from "./helpers/db.ts";

let app: Server;
let base = "";
let sha: (s: string) => string;
const DAY = 86_400_000;
const NOW = Date.now();
const ADMIN = "u_pk_admin";

before(async () => {
  process.env.PLATFORM_ADMIN_USER_IDS = ADMIN;
  await setupTestDb("pilot");
  const { handleApi } = await import("../server/api.ts");
  app = createServer((req, res) => void handleApi(req, res));
  app.keepAliveTimeout = 65_000;
  app.headersTimeout = 66_000;
  await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
  base = "http://127.0.0.1:" + (app.address() as any).port;
  sha = (await import("../server/store.ts")).sha;
});
after(async () => {
  delete process.env.PLATFORM_ADMIN_USER_IDS;
  app.closeAllConnections();
  app.close();
  await teardownTestDb();
});

async function login(userId: string): Promise<string> {
  await insertRow("auth_sessions", { token: sha("tok_" + userId), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=tok_${userId}`;
}
async function call(cookie: string, ws: string, path: string, method = "GET", body?: unknown, headers: Record<string, string> = {}) {
  const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie, "x-workspace-id": ws, ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null, text };
}
/** 测试助手不认的表（onboarding、onto_gaps、decision_receipts）：直接按实体插 */
async function put(entity: "Onboarding" | "OntoGaps" | "DecisionReceipts", row: Record<string, unknown>) {
  const { repo } = await import("../server/db/data-source.ts");
  const E = await import("../server/db/entities.ts");
  await repo(E[entity] as any).insert(row);
}
let n = 0;
async function session(ws: string, kind = "conversation"): Promise<string> {
  const id = `session_${(++n).toString(16).padStart(32, "0")}`;
  await insertRow("sessions", { id, workspaceId: ws, agentId: "agent_x", name: `会话 ${n}`, createdAt: NOW, updatedAt: NOW, kind });
  return id;
}
async function run(ws: string, sessionId: string, at: number, o: { status?: string; error?: string | null; guard?: string | null; parentRunId?: string } = {}): Promise<string> {
  const id = `run_pk_${++n}`;
  await insertRow("runs", { id, workspaceId: ws, sessionId, status: o.status ?? "completed", mode: "chat", snapshot: "{}", createdAt: at, finishedAt: at + 1000, cost: 0, error: o.error ?? null, guard: o.guard ?? null, parentRunId: o.parentRunId ?? null });
  return id;
}
async function approval(ws: string, runId: string, at: number, decidedBy: string | null, status = "completed") {
  await insertRow("actions", { id: `act_pk_${++n}`, workspaceId: ws, runId, toolCallId: `tc_${n}`, name: "pause_campaign", args: "{}", status, createdAt: at, updatedAt: at, decidedBy, kind: "approval" });
}
async function receipt(ws: string, userId: string, at: number, kind: string, actionId = "ok") {
  await put("DecisionReceipts", { id: `rcpt_pk_${++n}`, workspaceId: ws, userId, itemId: `it_${n}`, kind, actionId, title: '"x"', done: '"x"', createdAt: at });
}

let wsA = "";
let wsB = "";
let ownerA = "";
let cookieA = "";
let sessA = "";
let runA = "";

test("准备：A 是两周多以前建的试点空间（在用）、B 是三天前建的新空间", async () => {
  await seedWorkspace({ workspaceId: "ws_pk_admin", userId: ADMIN, name: "平台运营" });
  // A：20 天前建，所有者注册后 30 分钟拿到第一个算对的数；近 7 天用了 2 天
  wsA = "ws_pk_a";
  ownerA = "u_pk_owner_a";
  await seedWorkspace({ workspaceId: wsA, userId: ownerA, name: "跑鞋品牌", createdAt: NOW - 20 * DAY });
  await updateRows("users", { id: ownerA }, { createdAt: NOW - 20 * DAY });
  await put("Onboarding", { workspaceId: wsA, userId: ownerA, sessionId: "session_onb", track: "owner", state: "{}", locale: "zh", createdAt: NOW - 20 * DAY + 60_000, updatedAt: NOW, firstAnswerAt: NOW - 20 * DAY + 30 * 60_000, firstQuestionAt: null, finishedAt: null });
  await seedUser("u_pk_member_a");
  await insertRow("memberships", { workspaceId: wsA, userId: "u_pk_member_a", role: "member" });
  sessA = await session(wsA);
  runA = await run(wsA, sessA, NOW - 1 * DAY);
  await run(wsA, sessA, NOW - 2 * DAY, { status: "failed", error: "运行未完成：model_error" });
  await run(wsA, sessA, NOW - 2 * DAY + 1000, { status: "completed", guard: JSON.stringify({ repeats: 0, wrapUp: "timeout", summarized: true }) });
  await run(wsA, sessA, NOW - 2 * DAY + 2000, { status: "aborted", error: "已达到运行时间上限" });
  // 子运行、自动规则的会话：不算在用、不算卡点
  await run(wsA, sessA, NOW - 5 * DAY, { parentRunId: runA, status: "failed" });
  const auto = await session(wsA, "automation");
  await run(wsA, auto, NOW - 6 * DAY, { status: "failed" });
  // 拍板：人点的允许 2 次（一次在 7 天前，算这段时间不算本周）；免确认 / Solo / 拒绝不算
  await approval(wsA, runA, NOW - 1 * DAY, ownerA);
  await approval(wsA, runA, NOW - 10 * DAY, "u_pk_member_a", "failed");
  await approval(wsA, runA, NOW - 1 * DAY, "auto");
  await approval(wsA, runA, NOW - 1 * DAY, "solo");
  await approval(wsA, runA, NOW - 1 * DAY, ownerA, "rejected");
  // 决策台：学到的说法处理 1 次算；「先不」与确认卡类的（已在上面算过）不算
  await receipt(wsA, ownerA, NOW - 3 * DAY, "learned");
  await receipt(wsA, ownerA, NOW - 3 * DAY, "suggestion", "defer");
  await receipt(wsA, ownerA, NOW - 3 * DAY, "approval");
  // 纠正：这段时间里被纠正过的说法 1 个（早的不算）
  await put("OntoGaps", { id: "gap_pk_1", workspaceId: wsA, ontologyId: "o1", kind: "correction", key: "roas", term: "ROAS", count: 2, users: "[]", detail: "{}", status: "open", firstSeenAt: NOW - 3 * DAY, lastSeenAt: NOW - 2 * DAY });
  await put("OntoGaps", { id: "gap_pk_2", workspaceId: wsA, ontologyId: "o1", kind: "correction", key: "cpa", term: "CPA", count: 1, users: "[]", detail: "{}", status: "open", firstSeenAt: NOW - 60 * DAY, lastSeenAt: NOW - 40 * DAY });
  // B：3 天前建，没走上手、没拿到答案
  wsB = "ws_pk_b";
  await seedWorkspace({ workspaceId: wsB, userId: "u_pk_owner_b", name: "护肤店", createdAt: NOW - 3 * DAY });
  await run(wsB, await session(wsB), NOW - 2 * DAY);
  cookieA = await login(ownerA);
});

test("回答下面「这条回答不对」：看得到会话的人都能发，写一条审计（脱敏、截断）", async () => {
  const r = await call(cookieA, wsA, "/feedback", "POST", { runId: runA, note: "  花费和后台对不上  ", answer: "上周花费 $1,200……".repeat(500) });
  assert.equal(r.status, 201, r.text);
  const rows = await findRows("audit", { workspaceId: wsA, action: "answer.feedback" });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].target, sessA);
  assert.equal(rows[0].userId, ownerA);
  const d = JSON.parse(rows[0].detail);
  assert.equal(d.note, "花费和后台对不上");
  assert.equal(d.runId, runA);
  assert.equal(d.sessionId, sessA);
  assert.ok(d.answer.length <= 1500 && d.answer.startsWith("上周花费"));
  // 不写原因也能发
  assert.equal((await call(cookieA, wsA, "/feedback", "POST", { runId: runA })).status, 201);
  // 查看者看得到这段对话，也能说不对
  await seedUser("u_pk_viewer_a");
  await insertRow("memberships", { workspaceId: wsA, userId: "u_pk_viewer_a", role: "viewer" });
  const viewer = await login("u_pk_viewer_a");
  assert.equal((await call(viewer, wsA, "/feedback", "POST", { runId: runA, note: "口径不对" })).status, 201);
  // 别的空间的运行：当作不存在
  assert.equal((await call(cookieA, wsA, "/feedback", "POST", { runId: "run_nope" })).status, 404);
  const b = await login("u_pk_owner_b");
  assert.equal((await call(b, wsB, "/feedback", "POST", { runId: runA })).status, 404);
});

test("试点页：非平台管理员 403；平台管理员按工作空间拿到三个指标、卡点与反馈", async () => {
  assert.equal((await call(cookieA, wsA, "/admin/pilot")).status, 403);
  const admin = await login(ADMIN);
  const r = await call(admin, "ws_pk_admin", "/admin/pilot?days=14");
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.days, 14);
  const a = r.body.workspaces.find((w: any) => w.id === wsA);
  const b = r.body.workspaces.find((w: any) => w.id === wsB);
  assert.ok(a && b, JSON.stringify(r.body.workspaces.map((w: any) => w.id)));
  assert.equal(a.name, "跑鞋品牌");
  assert.equal(a.members, 3);
  assert.equal(a.joined, false);
  assert.equal(a.firstAnswer.ms, 30 * 60_000);
  assert.deepEqual(a.decisions, { week: 2, total: 3, approvals: 2, desk: 1 });
  assert.equal(a.activity.ageDays, 20);
  assert.equal(a.activity.retained, true);
  assert.equal(a.activity.activeDays7, 3, "1 天前、2 天前、3 天前（决策台）");
  assert.deepEqual(a.stuck, { runs: 4, failed: 1, timeouts: 2, corrections: 1, downvotes: 3 });
  // B：没满两周、没走上手
  assert.equal(b.activity.retained, null);
  assert.equal(b.firstAnswer, null);
  assert.equal(b.stuck.runs, 1);
  // 反馈：最新的在前，带用户、空间名、会话名
  assert.equal(r.body.feedback.length, 3);
  const f = r.body.feedback.find((x: any) => x.note === "花费和后台对不上");
  assert.equal(f.workspaceName, "跑鞋品牌");
  assert.equal(f.sessionId, sessA);
  assert.match(f.sessionName, /^会话 /);
  assert.equal(f.user.email, `${ownerA}@example.com`);
  assert.equal(f.joined, false);
});

test("满两周后最近 7 天没人用：两周后不在用", async () => {
  const { pilotStats } = await import("../server/pilot/service.ts");
  await seedWorkspace({ workspaceId: "ws_pk_c", userId: "u_pk_owner_c", name: "停用的店", createdAt: NOW - 25 * DAY });
  await run("ws_pk_c", await session("ws_pk_c"), NOW - 16 * DAY);
  const s = await pilotStats(ADMIN, 30, NOW);
  const c = s.workspaces.find((w) => w.id === "ws_pk_c")!;
  assert.equal(c.activity.retained, false);
  assert.equal(c.activity.activeDays7, 0);
  assert.equal(c.activity.activeDays, 1);
  // 近 14 天里没动静、但满两周的新空间也要列出来：两周后不在用，写得出上次是哪天
  const s14 = await pilotStats(ADMIN, 14, NOW);
  const c14 = s14.workspaces.find((w) => w.id === "ws_pk_c")!;
  assert.ok(c14, "没动静的满两周新空间也在列");
  assert.equal(c14.activity.retained, false);
  assert.equal(c14.activity.activeDays, 0);
  assert.equal(c14.activity.lastActiveAt, NOW - 16 * DAY);
  // 老账号新建的空间：第一次算对的数从建空间算，不从注册算
  await seedWorkspace({ workspaceId: "ws_pk_d", userId: "u_pk_owner_d", name: "老账号的新空间", createdAt: NOW - 2 * DAY });
  await updateRows("users", { id: "u_pk_owner_d" }, { createdAt: NOW - 300 * DAY });
  await put("Onboarding", { workspaceId: "ws_pk_d", userId: "u_pk_owner_d", sessionId: "session_onb_d", track: "owner", state: "{}", locale: "zh", createdAt: NOW - 2 * DAY, updatedAt: NOW, firstAnswerAt: NOW - 2 * DAY + 10 * 60_000, firstQuestionAt: null, finishedAt: null });
  const d = (await pilotStats(ADMIN, 14, NOW)).workspaces.find((w) => w.id === "ws_pk_d")!;
  assert.equal(d.firstAnswer?.ms, 10 * 60_000);
  // 平台管理员自己的空间也在列（新建的），joined = true
  assert.equal(s.workspaces.find((w) => w.id === "ws_pk_admin")?.joined, true);
});
