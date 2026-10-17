/**
 * 运行状态（docs/superpowers/plans/2026-10-09-run-status.md §S）：
 *   - 已读 / 未读：每人一个已读点（session_reads）；顶层运行结束写 sessions.lastFinishedAt；
 *     结束在已读点之后 = 未读。开始运行把发起人的已读点推到现在；没有已读记录（从没打开过）不算未读。
 *   - 列表行 unread、bootstrap 与 GET /sessions/active 的 unreadSessions；POST /sessions/:id/read 只要能查看。
 *   - 推理：reasoning_started / reasoning_finished { ms, totalMs }，runs.reasoningMs 累计。
 *   - 彻底删除会话时已读记录一起删。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, insertRow, countRows, eventsOfRun, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, stripReminder, type ScriptedReply, type ScriptInput } from "./helpers/scripted-model.ts";

await setupTestDb("run-status");
const model = await startScriptedModel();
const app = await startApp();
const { harnessRuns, abortRunCascade } = await import("../server/engine/concurrency");
after(async () => {
  // 停掉还在途的运行并等它们落定（用 requestRunCancel，见 stopInflightRuns 的说明），否则会让测试进程挂住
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
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "rs-model", contextWindow: 16000, maxRetries: 0 }, "k");
const agent = await created("agent", "状态", { prompt: "你是助手", providerId: provider.id, model: "rs-model", toolIds: [], memoryEnabled: false, status: "draft" });
// 慢一点的回复：运行中能做事（标记已读、看列表）
let script: (i: ScriptInput) => ScriptedReply = () => ({ text: "好" });
model.setScript("rs-model", (i) => (stripReminder(i.lastUser).includes("慢") ? { text: "好", delayMs: 300 } : script(i)));

const ownerId = (await app.request("/bootstrap")).body.user.id as string;
const newSession = async () => {
  const r = await app.request("/sessions", "POST", { agentId: agent.id });
  assert.equal(r.status, 201, r.text);
  return r.body.id as string;
};
const start = async (sessionId: string, input: string) => {
  const r = await app.request(`/sessions/${sessionId}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  return r.body.runId as string;
};
const listed = async (sessionId: string, as?: { cookie: string }) => {
  const r = await app.request("/sessions?kind=conversation", "GET", undefined, as);
  assert.equal(r.status, 200, r.text);
  return (r.body.items as any[]).find((x) => x.id === sessionId);
};
const counts = async (as?: { cookie: string }) => {
  const b = (await app.request("/bootstrap", "GET", undefined, as)).body;
  const a = (await app.request("/sessions/active", "GET", undefined, as)).body;
  return { bootstrap: b.unreadSessions, active: a.unreadSessions, recent: b.recentSessions as any[] };
};
const markRead = (sessionId: string, as?: { cookie: string }) => app.request(`/sessions/${sessionId}/read`, "POST", {}, as);
const grant = (sessionId: string, userId: string, permission = "view") =>
  insertRow("asset_grants", { assetId: sessionId, userId, permission, grantedBy: ownerId, createdAt: Date.now() });

test("运行在已读之后结束 → 未读；打开（标记已读）后消失；计数跟着变", async () => {
  const sid = await newSession();
  const runId = await start(sid, "慢一点");
  assert.equal((await markRead(sid)).status, 200);
  assert.equal((await app.waitRun(runId)).status, "completed");
  assert.equal((await listed(sid)).unread, true);
  let c = await counts();
  assert.equal(c.recent.find((x) => x.id === sid)?.unread, true);
  assert.equal(c.bootstrap, 1);
  assert.equal(c.active, 1);
  assert.equal(!("lastFinishedAt" in (await listed(sid))), true, "lastFinishedAt 不对外");
  const r = await markRead(sid);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true });
  assert.equal((await listed(sid)).unread, undefined);
  c = await counts();
  assert.equal(c.bootstrap, 0);
  assert.equal(c.active, 0);
});

test("开始新的运行清掉上一次的未读", async () => {
  const sid = await newSession();
  await app.waitRun(await start(sid, "第一次"));
  assert.equal((await listed(sid)).unread, true, "开始时标了已读，结束在那之后 → 未读");
  const runId = await start(sid, "慢一点");
  assert.equal((await listed(sid)).unread, undefined, "开始运行把已读点推到现在");
  await app.waitRun(runId);
  await markRead(sid);
  assert.equal((await counts()).bootstrap, 0);
});

test("分享给我的会话：从没打开过不算未读；打开过之后再有运行结束 → 只对我未读", async () => {
  const bob = await app.addMember("member");
  const bobId = (await app.request("/bootstrap", "GET", undefined, bob)).body.user.id as string;
  const sid = await newSession();
  await app.waitRun(await start(sid, "第一次"));
  await markRead(sid);
  await grant(sid, bobId);
  const seen = await listed(sid, bob);
  assert.ok(seen, "bob 看得到这个会话");
  assert.equal(seen.unread, undefined, "从没打开过 → 不亮");
  assert.equal((await counts(bob)).bootstrap, 0);
  assert.equal((await markRead(sid, bob)).status, 200, "只能查看也能标记已读");
  await app.waitRun(await start(sid, "第二次"));
  await markRead(sid);
  assert.equal((await listed(sid)).unread, undefined, "发起人已经看过");
  assert.equal((await listed(sid, bob)).unread, true, "bob 没看过这次结果");
  assert.equal((await counts(bob)).bootstrap, 1);
  assert.equal((await counts(bob)).active, 1);
  assert.equal((await counts()).bootstrap, 0);
});

test("标记已读：查看者可以；没有权限的人 403 / 404", async () => {
  const viewer = await app.addMember("viewer");
  const viewerId = (await app.request("/bootstrap", "GET", undefined, viewer)).body.user.id as string;
  const stranger = await app.addMember("member");
  const sid = await newSession();
  await grant(sid, viewerId);
  assert.equal((await markRead(sid, viewer)).status, 200);
  const r = await markRead(sid, stranger);
  assert.ok([403, 404].includes(r.status), r.text);
  assert.equal(await countRows("session_reads", { sessionId: sid, userId: viewerId }), 1);
  // 重复标记不报错（三种数据库的 upsert）
  assert.equal((await markRead(sid, viewer)).status, 200);
  assert.equal(await countRows("session_reads", { sessionId: sid, userId: viewerId }), 1);
});

test("推理：reasoning_started / reasoning_finished 带时长，到正文开始就停表；runs[].reasoningMs 累计", async () => {
  script = () => ({ reasoning: "先想一想", reasoningDelayMs: 300, text: "想好了", chunks: [{ text: "，继续说", delayMs: 4000 }] });
  // 正文第二段晚 4 秒才到：没在正文开始时停表的实现至少 4.3 秒；上限留 3 秒余量，高负载下也不误报
  const sid = await newSession();
  const runId = await start(sid, "需要推理");
  await app.waitRun(runId);
  script = () => ({ text: "好" });
  assert.equal((await eventsOfRun(runId, "reasoning_started")).length, 1);
  const fin = await eventsOfRun(runId, "reasoning_finished");
  assert.equal(fin.length, 1);
  const data = typeof fin[0].data === "string" ? JSON.parse(fin[0].data) : fin[0].data;
  assert.ok(data.ms >= 250, `ms=${data.ms}`);
  assert.ok(data.ms < 3000, `正文开始就停表，不算正文输出的时间：ms=${data.ms}`);
  assert.equal(data.totalMs, data.ms);
  const s = await app.request(`/sessions/${sid}`);
  const run = (s.body.runs as any[]).find((r) => r.id === runId);
  assert.equal(typeof run.reasoningMs, "number");
  assert.ok(run.reasoningMs >= 250 && run.reasoningMs < 3000, `reasoningMs=${run.reasoningMs}`);
});

test("没有推理的运行：reasoningMs 是 0，没有推理事件", async () => {
  const sid = await newSession();
  const runId = await start(sid, "普通");
  await app.waitRun(runId);
  assert.equal((await eventsOfRun(runId, "reasoning_started")).length, 0);
  const run = ((await app.request(`/sessions/${sid}`)).body.runs as any[]).find((r) => r.id === runId);
  assert.equal(run.reasoningMs, 0);
});

test("彻底删除会话：已读记录一起删", async () => {
  const sid = await newSession();
  await app.waitRun(await start(sid, "删掉我"));
  assert.ok((await countRows("session_reads", { sessionId: sid })) >= 1);
  const del = await app.request(`/sessions/${sid}?purge=1`, "DELETE");
  assert.equal(del.status, 200, del.text);
  assert.equal(await countRows("session_reads", { sessionId: sid }), 0);
});

test("服务中断回收：释放会话时写 lastFinishedAt，看过的人看到未读", async () => {
  const { interruptRuns } = await import("../server/engine/recovery.ts");
  const { updateRows, findRow } = await import("./helpers/db.ts");
  const sid = await newSession();
  await markRead(sid);
  const runId = "run_rs_interrupted";
  await insertRow("runs", { id: runId, workspaceId: app.workspace, sessionId: sid, status: "running", mode: "live", snapshot: "{}", createdAt: Date.now() });
  await updateRows("sessions", { id: sid }, { activeRun: runId });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(await interruptRuns([runId], "服务重启"), 1);
  const s = await findRow("sessions", { id: sid });
  assert.equal(s.activeRun, null);
  assert.ok(Number(s.lastFinishedAt) > 0);
  assert.equal((await listed(sid)).unread, true);
  await markRead(sid);
});
