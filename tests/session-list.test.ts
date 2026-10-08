/**
 * 会话列表接口（规模化审查 S-04 / S-05 / S-10）：GET /sessions 服务端游标分页、按类型（默认只列真实会话）/ 归档 / Agent 筛选、
 * 按名称与最后一次提问搜索、返回总数；可见性 = 自己的 + 分享给我的（工作空间所有者也看不到别人的私有会话）。
 * bootstrap 不再带会话全量：只带侧边栏「最近」（真实会话、未归档、最近 30 个）与正在运行的会话（待确认数、轮询用）。
 * GET /sessions/active 是运行中轮询的轻量接口。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, updateRows } from "./helpers/db.ts";

await setupTestDb("session-list");
const { handleApi } = await import("../server/api.ts");
const app: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (app.address() as any).port;
after(async () => {
  app.closeAllConnections();
  app.close();
  await teardownTestDb();
});
const { sha, createApiKey } = await import("../server/store");
const { addMember, addAgent } = await import("./helpers/apps.ts");
const { createSession } = await import("../server/engine/sessions.ts");
const { shareAsset } = await import("../server/assets/repo.ts");
const ws = "ws_session_list";
const { ctx: owner } = await seedWorkspace({ workspaceId: ws, userId: "u_sl_owner", name: "SL" });
const sato = await addMember(ws, "u_sl_sato", "editor");
const viewer = await addMember(ws, "u_sl_viewer", "viewer");
for (const [tok, uid] of [["tok_sl_owner", owner.userId], ["tok_sl_sato", sato.userId], ["tok_sl_viewer", viewer.userId]] as const)
  await insertRow("auth_sessions", { token: sha(tok), userId: uid, expiresAt: Date.now() + 3600_000 });
const as = (tok: string) => async (path: string) => {
  const r = await fetch(base + "/api" + path, { headers: { cookie: `kumi_session=${tok}`, "x-workspace-id": ws, origin: base } });
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
};
const O = as("tok_sl_owner"),
  SATO = as("tok_sl_sato"),
  V = as("tok_sl_viewer");

const agentA = await addAgent(owner, "周报助手");
const agentB = await addAgent(owner, "客服助手");
let clock = 1_000_000;
const at = async (id: string) => updateRows("sessions", { id }, { updatedAt: ++clock });
const mk = async (ctx: any, agent: string, name: string, o: any = {}) => {
  const s = await createSession(ctx, agent, name, o);
  await at(s.id);
  return s.id;
};
// 所有者：3 个真实会话（A A B）、1 个调试、2 个评估（已归档）、1 个应用发起、1 个已归档的真实会话
const o1 = await mk(owner, agentA, "本周投放复盘");
const o2 = await mk(owner, agentA, "落地页诊断");
const o3 = await mk(owner, agentB, "客户投诉整理");
const oDebug = await mk(owner, agentA, "随便起的名字", { kind: "debug" });
const oEval1 = await mk(owner, agentA, "[评估] 回归集 · 1", { kind: "eval" });
const oEval2 = await mk(owner, agentA, "[评估] 回归集 · 2", { kind: "eval" });
await updateRows("sessions", { id: oEval1 }, { archived: true });
await updateRows("sessions", { id: oEval2 }, { archived: true });
const oApp = await mk(owner, agentA, "应用里的会话", { appRef: "res:app_x", appUserId: owner.userId });
const oArchived = await mk(owner, agentB, "上个月的复盘");
await updateRows("sessions", { id: oArchived }, { archived: true });
// 佐藤：1 个私有、1 个单独分享给所有者、1 个对全员可查看
const sPrivate = await mk(sato, agentA, "佐藤的私有会话");
const sGranted = await mk(sato, agentA, "分享给所有者的会话");
await shareAsset(sato, sGranted, { grants: [{ userId: owner.userId, permission: "view" }] });
const sPublic = await mk(sato, agentB, "全员可看的会话");
await shareAsset(sato, sPublic, { visibility: "view" });
// 最后一次提问（搜索用）
await updateRows("sessions", { id: o3 }, { lastPreview: "帮我把这批工单按退款原因分类" });

const ids = (b: any) => b.items.map((s: any) => s.id);

test("GET /sessions：默认只列真实会话、未归档；自己的 + 分享给我的，按最近活动倒序；带总数", async () => {
  const r = await O("/sessions");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(ids(r.body), [sPublic, sGranted, o3, o2, o1]);
  assert.equal(r.body.total, 5);
  assert.equal(r.body.nextCursor, null);
  assert.ok(!ids(r.body).includes(sPrivate), "工作空间所有者也看不到别人的私有会话");
  const first = r.body.items.find((s: any) => s.id === o3);
  assert.equal(first.kind, "conversation");
  assert.equal(first.archived, 0);
  assert.equal(first.agentId, agentB);
});

test("游标分页：每页 2 个，翻到底不重不漏；只有第一页带总数", async () => {
  const seen: string[] = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    const r: any = await O(`/sessions?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    assert.equal(r.status, 200);
    if (!pages) assert.equal(r.body.total, 5);
    seen.push(...ids(r.body));
    cursor = r.body.nextCursor;
    pages++;
  } while (cursor && pages < 10);
  assert.equal(pages, 3);
  assert.deepEqual(seen, [sPublic, sGranted, o3, o2, o1]);
  assert.equal((await O("/sessions?cursor=not-a-cursor")).status, 400);
});

test("按类型 / 归档 / Agent 筛选", async () => {
  assert.deepEqual(ids((await O("/sessions?kind=debug")).body), [oDebug]);
  assert.deepEqual(ids((await O("/sessions?kind=eval")).body), [], "评估会话跑完就归档");
  assert.deepEqual(ids((await O("/sessions?kind=eval&archived=1")).body), [oEval2, oEval1]);
  assert.deepEqual(ids((await O("/sessions?kind=app")).body), [oApp]);
  assert.deepEqual(ids((await O("/sessions?archived=1")).body), [oArchived]);
  assert.deepEqual(ids((await O("/sessions?archived=all")).body), [sPublic, sGranted, oArchived, o3, o2, o1]);
  assert.deepEqual(ids((await O(`/sessions?agentId=${agentB}`)).body), [sPublic, o3]);
  const all = await O("/sessions?kind=all&archived=all");
  assert.equal(all.body.total, 10);
  assert.equal((await O("/sessions?kind=bogus")).status, 400);
});

test("搜索：名称与最后一次提问，不区分大小写；LIKE 通配符按字面匹配", async () => {
  assert.deepEqual(ids((await O("/sessions?q=" + encodeURIComponent("复盘"))).body), [o1]);
  assert.deepEqual(ids((await O("/sessions?q=" + encodeURIComponent("退款"))).body), [o3], "命中最后一次提问");
  assert.deepEqual(ids((await O("/sessions?q=" + encodeURIComponent("%"))).body), []);
  const r = await O("/sessions?archived=all&q=" + encodeURIComponent("复盘"));
  assert.deepEqual(ids(r.body), [oArchived, o1]);
  assert.equal(r.body.total, 2);
});

test("ids：按 id 取会话（资产详情页「来自会话」判断是否还在），看不到的不返回", async () => {
  const r = await O(`/sessions?kind=all&archived=all&ids=${o1},${sPrivate},session_missing`);
  assert.deepEqual(ids(r.body), [o1]);
});

test("成员只看到自己的与分享给自己的；查看者同理", async () => {
  assert.deepEqual(ids((await SATO("/sessions")).body), [sPublic, sGranted, sPrivate]);
  assert.deepEqual(ids((await V("/sessions")).body), [sPublic]);
});

test("限定了 Agent 的 API Key：只看得到范围内 Agent 的会话", async () => {
  const { key } = await createApiKey(owner, "ci", "editor", [agentB], null);
  const r = await fetch(base + "/api/sessions?archived=all", { headers: { authorization: `Bearer ${key}`, "x-workspace-id": ws } });
  const body: any = await r.json();
  assert.equal(r.status, 200, JSON.stringify(body));
  assert.deepEqual(ids(body), [sPublic, oArchived, o3]);
});

test("bootstrap：不带会话全量；「最近」只有真实会话（未归档，最多 30 个）；运行中的会话带运行状态", async () => {
  await updateRows("sessions", { id: oDebug }, { activeRun: "run_waiting" });
  await insertRow("runs", { id: "run_waiting", workspaceId: ws, agentId: agentA, sessionId: oDebug, status: "awaiting_approval", mode: "live", snapshot: "{}", createdAt: Date.now() });
  const b = (await O("/bootstrap")).body;
  assert.equal(b.sessions, undefined, "不再带会话全量");
  assert.equal(b.runs, undefined, "不再带最近 100 条运行");
  assert.deepEqual(b.recentSessions.map((s: any) => s.id), [sPublic, sGranted, o3, o2, o1]);
  assert.deepEqual(b.activeSessions.map((s: any) => [s.id, s.kind, s.activeRunStatus]), [[oDebug, "debug", "awaiting_approval"]]);
  const light = await O("/sessions/active");
  assert.equal(light.status, 200);
  assert.deepEqual(light.body.active.map((s: any) => [s.id, s.activeRunStatus]), [[oDebug, "awaiting_approval"]]);
  assert.equal(typeof light.body.unreadNotifications, "number");
  // 别人私有会话在跑：不出现在我的运行中列表里
  await updateRows("sessions", { id: sPrivate }, { activeRun: "run_other" });
  await insertRow("runs", { id: "run_other", workspaceId: ws, agentId: agentA, sessionId: sPrivate, status: "running", mode: "live", snapshot: "{}", createdAt: Date.now() });
  assert.deepEqual((await O("/sessions/active")).body.active.map((s: any) => s.id), [oDebug]);
  assert.deepEqual((await SATO("/sessions/active")).body.active.map((s: any) => s.id), [sPrivate]);
  await updateRows("sessions", { id: sPrivate }, { activeRun: null });
  await updateRows("sessions", { id: oDebug }, { activeRun: null });
});

test("bootstrap.agentRuns7d：近 7 天每个 Agent 的运行次数，只数自己看得到的会话", async () => {
  const t = Date.now();
  await insertRow("runs", { id: "run_a1", workspaceId: ws, agentId: agentA, sessionId: o1, status: "completed", mode: "live", snapshot: "{}", createdAt: t - 1000 });
  await insertRow("runs", { id: "run_a2", workspaceId: ws, agentId: agentA, sessionId: o2, status: "completed", mode: "live", snapshot: "{}", createdAt: t - 2000 });
  await insertRow("runs", { id: "run_old", workspaceId: ws, agentId: agentA, sessionId: o2, status: "completed", mode: "live", snapshot: "{}", createdAt: t - 8 * 86400_000 });
  await insertRow("runs", { id: "run_priv", workspaceId: ws, agentId: agentA, sessionId: sPrivate, status: "completed", mode: "live", snapshot: "{}", createdAt: t - 1000 });
  const b = (await O("/bootstrap")).body;
  // run_waiting（调试会话）也算 A 的运行；按 runs.agentId 计（会话里 @ 点名的回答记在被点名的 Agent 名下）
  assert.equal(b.agentRuns7d[agentA], 3);
  assert.equal(b.agentRuns7d[agentB] ?? 0, 0);
});

test("运行开始时记下最后一次提问（搜索用）", async () => {
  const sid = await mk(owner, agentA, "新会话");
  const r = await fetch(base + "/api/sessions/" + sid + "/runs", {
    method: "POST",
    headers: { cookie: "kumi_session=tok_sl_owner", "x-workspace-id": ws, origin: base, "content-type": "application/json" },
    body: JSON.stringify({ input: "统计一下华东区的退货率" }),
  });
  assert.equal(r.status, 201, await r.text());
  const found = await O("/sessions?q=" + encodeURIComponent("华东区的退货"));
  assert.deepEqual(ids(found.body), [sid]);
  // 等运行收尾再关库
  for (let i = 0; i < 100 && (await O(`/sessions?ids=${sid}`)).body.items[0]?.activeRun; i++) await new Promise((r) => setTimeout(r, 20));
});

test("bootstrap.agentLastUsed：每个 Agent 最近一次真实会话的活动时间（Agent 列表「最近使用」排序），只数自己看得到的", async () => {
  const b = (await O("/bootstrap")).body;
  const all = (await O("/sessions?archived=all&limit=100")).body.items;
  const latest = (agentId: string) => Math.max(...all.filter((s: any) => s.agentId === agentId).map((s: any) => s.updatedAt));
  assert.equal(b.agentLastUsed[agentA], latest(agentA));
  assert.equal(b.agentLastUsed[agentB], latest(agentB));
  // 调试会话（oDebug）、评估会话不算
  assert.ok(b.agentLastUsed[agentA] < Date.now() + 1);
});
