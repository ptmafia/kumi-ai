// 自动化运行时 + 通知的稳定性修复（产品稳定性审查 I9–I11、M10–M14）：
// 延长有效期后能恢复；创建者降为查看者 / 被移出后有人能处理（工作空间所有者「接管」、交接后的资产所有者收通知）；
// 立刻运行被跳过时如实返回；每日额度按自动化时区的本地日；第 3 次失败只发一条「已暂停」；错过补偿的说明与通知；
// 通知按「此刻能否打开」计算可用性。脚本化模型 + 测试时钟。sqlite / pg 都跑。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";

await setupTestDb("automations-stability");
await import("../server/assets/hooks");
const S = await import("../server/automations/service.ts");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  sched._setSchedulerClock(undefined);
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Assets, Audit, AssetGrants, AutomationRuns, Automations, Memberships, Notifications, Runs, ScheduledJobs } = await import("../server/db/entities.ts");
const sched = await import("../server/engine/scheduler.ts");
const { runHooksSettled } = await import("../server/engine/run-hooks.ts");
const { createAsset, shareAsset, trashAsset } = await import("../server/assets/repo.ts");
const { listNotifications } = await import("../server/assets/notifications.ts");
const { listAutomations } = await import("../server/automations/routes.ts");

const ws = app.workspace;
const me = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ctx = { workspaceId: ws, userId: me, role: "owner" as const };
const pr = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "auto-m", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(pr.status, 201, pr.text);
const kumiTurn = (i: ScriptInput) => /你是 Kumi/.test(i.system);
model.setScript("auto-m", (i) => (kumiTurn(i) ? { text: "结论：上周 ROAS 2.1，环比 +5%。" } : { text: "会话" }));

let clock = Date.parse("2026-10-14T00:00:00Z");
sched._setSchedulerClock(() => clock);

const idOf = async (as: { cookie: string }) => (await app.request("/bootstrap", "GET", undefined, as)).body.user.id as string;
const memberAs = await app.addMember("member", "lin" as "member");
const memberId = await idOf(memberAs);
const editorAs = await app.addMember("editor", "wang" as "editor");
const editorId = await idOf(editorAs);
const linCtx = { workspaceId: ws, userId: memberId, role: "member" as const };

const create = (o: Partial<Parameters<typeof S.createAutomation>[1]> = {}, who: import("../server/store.ts").Context = ctx) =>
  S.createAutomation(who, { title: "每日投放日报", instruction: "算昨天各渠道花费与 ROAS（私密要求）", schedule: { freq: "daily", time: "09:00" }, ...o }, { now: clock });
const runsOf = (id: string) => repo(AutomationRuns).find({ where: { automationId: id }, order: { slotAt: "ASC" } });
const recOf = async (id: string) => S.recordOf((await repo(Automations).findOne({ where: { id } }))!);
const jobOf = (id: string) => repo(ScheduledJobs).findOne({ where: { workspaceId: ws, kind: S.AUTOMATION_JOB, key: id } });
async function settle(id: string) {
  for (const r of await runsOf(id)) if (r.runId) await app.waitRun(r.runId);
  await runHooksSettled();
}
const noticesOf = async (userId: string, kind: string, assetId?: string) =>
  (await repo(Notifications).find({ where: { workspaceId: ws, userId, kind, ...(assetId ? { assetId } : {}) }, order: { createdAt: "ASC" } })).map((n) => JSON.parse(n.data));

test("I9 过了有效期：延长有效期后自动回到运行中，「恢复」也能成功；有效期没延长时恢复仍提示改有效期；过期的也能改名字", async () => {
  clock = Date.parse("2026-10-14T00:00:00Z");
  const a = await create({ endsAt: "2026-10-15" });
  for (const day of ["2026-10-14", "2026-10-15"]) {
    clock = Date.parse(`${day}T09:00:01Z`);
    await sched._tickSchedulerOnce(clock);
    await settle(a.id);
  }
  assert.equal((await recOf(a.id)).status, "expired");
  await assert.rejects(S.setAutomationStatus(ctx, a.id, "active", { now: clock }), (e: any) => e.status === 409 && /改一下有效期/.test(e.message));
  // 过期的改名字：不因为旧的有效期已经过了而报错
  await S.updateAutomation(ctx, a.id, { title: "每日投放日报（旧）" }, { now: clock });
  assert.equal((await recOf(a.id)).status, "expired");
  // 延长有效期 → 回到运行中、排好下一次
  await S.updateAutomation(ctx, a.id, { endsAt: "2026-10-20" }, { now: clock });
  const r = await recOf(a.id);
  assert.equal(r.status, "active");
  assert.equal(r.pausedReason, null);
  assert.equal(r.nextRunAt, Date.parse("2026-10-16T09:00:00Z"));
  assert.equal(Number((await jobOf(a.id))!.nextRunAt), Date.parse("2026-10-16T09:00:00Z"));
  // 「恢复」照报错文案的指引也能成功（已经在运行中）
  const again = await S.setAutomationStatus(ctx, a.id, "active", { now: clock });
  assert.equal(again.status, "active");
  // 已经过期、再手动恢复（先把状态改回过期模拟只延长了有效期的旧数据）
  await repo(Automations).update({ id: a.id }, { status: "expired" });
  await sched.removeJob(ws, S.AUTOMATION_JOB, a.id);
  const resumed = await S.setAutomationStatus(ctx, a.id, "active", { now: clock });
  assert.equal(resumed.status, "active");
  assert.ok(await jobOf(a.id));
  await S.deleteAutomation(ctx, a.id);
});

test("I10 创建者降为查看者：暂停通知也发给工作空间所有者；所有者在列表「需要处理」里只看到元信息；接管是显式操作、写审计、通知原创建者；接管后才能恢复", async () => {
  clock = Date.parse("2026-10-14T00:00:00Z");
  const a = await create({}, linCtx);
  await repo(Memberships).update({ workspaceId: ws, userId: memberId }, { role: "viewer" });
  try {
    clock = Date.parse("2026-10-14T09:00:01Z");
    await sched._tickSchedulerOnce(clock);
    const rec = await recOf(a.id);
    assert.equal(rec.status, "paused");
    assert.equal(rec.pausedReason?.code, "viewer");
    assert.equal((await noticesOf(memberId, "automation_paused", a.id)).length, 1);
    assert.equal((await noticesOf(me, "automation_paused", a.id)).length, 1, "工作空间所有者也收到");
    // 所有者的通知能点开（去自动化详情，只有元信息）
    const n = (await listNotifications(ctx, {})).items.find((x) => x.assetId === a.id && x.kind === "automation_paused")!;
    assert.equal(n.assetAvailable, true);
    // 列表：需要处理（不含指令）
    const list = await listAutomations(ctx, "zh");
    assert.equal(list.items.some((x) => x.id === a.id), false, "私有内容不进所有者的列表");
    const att = (list.attention ?? []).find((x) => x.id === a.id)!;
    assert.ok(att, "所有者看到需要处理的暂停自动化");
    assert.equal(att.title, "每日投放日报");
    assert.equal(att.createdBy, memberId);
    assert.equal(att.createdByName, "lin");
    assert.equal(att.pausedReason?.code, "viewer");
    assert.equal(typeof att.pausedAt, "number");
    assert.doesNotMatch(JSON.stringify(att), /私密要求/);
    // 详情：所有者只拿到元信息
    const det = await app.request(`/automations/${a.id}`);
    assert.equal(det.status, 200, det.text);
    assert.equal(det.body.restricted, true);
    assert.doesNotMatch(det.text, /私密要求/);
    // 其他人（编辑者）既看不到也不能接管
    assert.equal((await app.request(`/automations/${a.id}`, "GET", undefined, editorAs)).status, 404);
    assert.equal((await app.request(`/automations/${a.id}/takeover`, "POST", {}, editorAs)).status, 404);
    assert.equal(((await listAutomations({ workspaceId: ws, userId: editorId, role: "editor" }, "zh")).attention ?? []).length, 0);
    // 创建者（查看者）自己恢复、接管都不行
    assert.equal((await app.request(`/automations/${a.id}/resume`, "POST", {}, memberAs)).status, 403);
    assert.equal((await app.request(`/automations/${a.id}/takeover`, "POST", {}, memberAs)).status, 403);
    // 所有者直接恢复：先接管
    const res = await app.request(`/automations/${a.id}/resume`, "POST", {});
    assert.equal(res.status, 409);
    assert.equal(res.body.code, "takeover_required");
    // 接管
    const tk = await app.request(`/automations/${a.id}/takeover`, "POST", {});
    assert.equal(tk.status, 200, tk.text);
    assert.equal(tk.body.status, "paused");
    const after1 = await recOf(a.id);
    assert.equal(after1.createdBy, me);
    assert.equal(after1.pausedReason, null);
    assert.equal((await repo(Assets).findOneBy({ id: a.id }))!.ownerId, me);
    assert.ok(await repo(Audit).findOneBy({ workspaceId: ws, action: "automation.takeover", target: a.id }));
    const tn = (await noticesOf(memberId, "automation_takeover", a.id)).at(-1);
    assert.ok(tn, "通知原创建者");
    // 原创建者还能看（查看权限），点得开
    assert.equal((await repo(AssetGrants).findOneBy({ assetId: a.id, userId: memberId }))?.permission, "view");
    assert.equal((await app.request(`/automations/${a.id}`, "GET", undefined, memberAs)).status, 200);
    // 接管后：完整详情（看得到要求）、能恢复，以所有者身份运行
    const full = await app.request(`/automations/${a.id}`);
    assert.match(full.text, /私密要求/);
    assert.equal((await app.request(`/automations/${a.id}/resume`, "POST", {})).body.status, "active");
    assert.equal(((await listAutomations(ctx, "zh")).attention ?? []).some((x) => x.id === a.id), false);
  } finally {
    await repo(Memberships).update({ workspaceId: ws, userId: memberId }, { role: "member" });
  }
  await S.deleteAutomation(ctx, a.id);
});

test("I10 需要处理的暂停自动化：工作空间所有者可以直接删除（写审计、通知原创建者）", async () => {
  clock = Date.parse("2026-10-14T00:00:00Z");
  const a = await create({}, linCtx);
  await repo(Memberships).update({ workspaceId: ws, userId: memberId }, { role: "viewer" });
  try {
    clock = Date.parse("2026-10-14T09:00:01Z");
    await sched._tickSchedulerOnce(clock);
    assert.equal((await app.request(`/automations/${a.id}`, "DELETE", undefined, editorAs)).status, 404);
    const d = await app.request(`/automations/${a.id}`, "DELETE");
    assert.equal(d.status, 200, d.text);
    assert.equal(await repo(Automations).countBy({ id: a.id }), 0);
    assert.ok(await repo(Audit).findOneBy({ workspaceId: ws, action: "automation.delete", target: a.id }));
    assert.equal((await noticesOf(memberId, "automation_takeover", a.id)).at(-1)?.deleted, true);
  } finally {
    await repo(Memberships).update({ workspaceId: ws, userId: memberId }, { role: "member" });
  }
});

test("I11 创建者被移出、资产交接给编辑者：暂停通知发给接收人（点得开、恢复 = 接管），不发给打不开它的所有者", async () => {
  clock = Date.parse("2026-10-14T00:00:00Z");
  const tmpAs = await app.addMember("member", "zhao" as "member");
  const tmpId = await idOf(tmpAs);
  const a = await create({}, { workspaceId: ws, userId: tmpId, role: "member" });
  const rm = await app.request(`/members/${tmpId}?transferTo=${editorId}`, "DELETE");
  assert.equal(rm.status, 200, rm.text);
  const rec = await recOf(a.id);
  assert.equal(rec.status, "paused");
  assert.equal(rec.pausedReason?.code, "member_left");
  assert.equal((await noticesOf(editorId, "automation_paused", a.id)).length, 1);
  assert.equal((await noticesOf(me, "automation_paused", a.id)).length, 0);
  const n = (await app.request("/notifications", "GET", undefined, editorAs)).body.items.find((x: any) => x.assetId === a.id && x.kind === "automation_paused");
  assert.equal(n.assetAvailable, true);
  assert.equal((await app.request(`/automations/${a.id}`, "GET", undefined, editorAs)).status, 200);
  const r = await app.request(`/automations/${a.id}/resume`, "POST", {}, editorAs);
  assert.equal(r.status, 200, r.text);
  assert.equal((await recOf(a.id)).createdBy, editorId);
  await S.deleteAutomation({ workspaceId: ws, userId: editorId, role: "editor" }, a.id);
});

test("M10 立刻运行被跳过（每日额度用完）：返回 skipped + 原因码 + 人话，不是 queued", async () => {
  process.env.AUTOMATION_RUNS_PER_DAY = "1";
  try {
    clock = Date.parse("2026-11-03T02:00:00Z");
    const a = await create();
    const r1 = await app.request(`/automations/${a.id}/run`, "POST", {});
    assert.equal(r1.status, 200, r1.text);
    assert.equal(r1.body.status, "running");
    await settle(a.id);
    clock += 60_000;
    const r2 = await app.request(`/automations/${a.id}/run`, "POST", {});
    assert.equal(r2.status, 200, r2.text);
    assert.equal(r2.body.status, "skipped");
    assert.equal(r2.body.reason, "quota");
    assert.match(r2.body.message, /次数用完/);
    clock += 60_000;
    const en = await app.request(`/automations/${a.id}/run`, "POST", {}, { headers: { "x-locale": "en" } });
    assert.equal(en.body.status, "skipped");
    assert.doesNotMatch(en.body.message, /[一-鿿]/, "按请求语言写");
    await S.deleteAutomation(ctx, a.id);
  } finally {
    delete process.env.AUTOMATION_RUNS_PER_DAY;
  }
});

test("M11 每日额度按自动化时区的本地日：Asia/Shanghai 07:00 与 09:00 是同一天，额度 1 次只跑 1 次；本地第二天恢复", async () => {
  process.env.AUTOMATION_RUNS_PER_DAY = "1";
  try {
    clock = Date.parse("2026-11-09T22:00:00Z");
    const a = await create();
    await repo(Automations).update({ id: a.id }, { timezone: "Asia/Shanghai" });
    clock = Date.parse("2026-11-09T23:00:00Z"); // 上海 11-10 07:00
    assert.equal((await S.runAutomationNow(ctx, a.id, { now: clock })).status, "running");
    await settle(a.id);
    clock = Date.parse("2026-11-10T01:00:00Z"); // 上海 11-10 09:00（UTC 已是第二天）
    assert.equal((await S.runAutomationNow(ctx, a.id, { now: clock })).status, "skipped");
    clock = Date.parse("2026-11-10T16:30:00Z"); // 上海 11-11 00:30
    assert.equal((await S.runAutomationNow(ctx, a.id, { now: clock })).status, "running");
    await settle(a.id);
    await S.deleteAutomation(ctx, a.id);
  } finally {
    delete process.env.AUTOMATION_RUNS_PER_DAY;
  }
});

test("M12 第 3 次失败：只发一条合并的「已暂停」（说明连续失败几次、怎么恢复），不再发「下次到点会再试」", async () => {
  clock = Date.parse("2026-10-14T00:00:00Z");
  const a = await create();
  const rec = await recOf(a.id);
  const { createSession } = await import("../server/engine/sessions.ts");
  const { kumiAgentId } = await import("../server/engine/kumi.ts");
  const sess = await createSession(ctx, await kumiAgentId(ctx), "失败的自动化", { kind: "automation", approvalMode: "ask" });
  for (let i = 0; i < 3; i++) {
    const slot = Date.parse("2026-10-14T09:00:00Z") + i * 86_400_000;
    const { row } = await S._internals.slotRow(rec, slot, { manual: false, missed: 0, now: slot });
    const runId = `run_m12${i}${a.id.slice(-6)}`;
    await repo(Runs).insert({ id: runId, workspaceId: ws, sessionId: sess.id, status: "failed", mode: "live", snapshot: "{}", inputTokens: 0, outputTokens: 0, turns: 0, toolCalls: 0, error: "模型服务暂时不可用", createdAt: slot, finishedAt: slot, lane: null, parentRunId: null, parentToolCallId: null, cost: 0, instanceId: null, heartbeatAt: null, agentId: "a", reasoningMs: 0, waitedMs: 0, guard: null } as never);
    await repo(AutomationRuns).update({ id: row.id }, { status: "running", runId });
    await S.reconcileRuns(ws, a.id);
  }
  const failed = await noticesOf(me, "automation", a.id);
  const paused = await noticesOf(me, "automation_paused", a.id);
  assert.equal(failed.length, 2, "前两次各一条失败通知");
  assert.equal(paused.length, 1);
  assert.equal(paused[0].reason, "failed");
  assert.equal(paused[0].note.message, S.NOTE.failedPause);
  assert.equal(paused[0].note.params.n, 3);
  assert.equal((await recOf(a.id)).status, "paused");
  await S.deleteAutomation(ctx, a.id);
});

test("M13 错过补偿：补跑完成后详情与通知保留「之前错过的 N 次没有补跑」；超过 6 小时只记错过时通知创建者", async () => {
  clock = Date.parse("2026-10-14T00:00:00Z");
  const a = await create();
  clock = Date.parse("2026-10-17T11:00:00Z"); // 14、15、16 错过，补 17
  await sched._tickSchedulerOnce(clock);
  await settle(a.id);
  let runs = await runsOf(a.id);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].status, "done");
  assert.equal(runs[0].missed, 3);
  assert.deepEqual(JSON.parse(runs[0].note!), { message: S.NOTE.missedSome, params: { n: 3 } });
  const done = (await noticesOf(me, "automation", a.id)).at(-1);
  assert.equal(done.status, "done");
  assert.equal(done.note?.message, S.NOTE.missedSome);
  assert.equal(done.note?.params?.n, 3);
  // 18 号 09:00 过了 8 小时才回来：不补，只记错过并通知
  clock = Date.parse("2026-10-18T17:00:00Z");
  await sched._tickSchedulerOnce(clock);
  runs = await runsOf(a.id);
  assert.equal(runs.at(-1)!.status, "missed");
  const missed = (await noticesOf(me, "automation", a.id)).at(-1);
  assert.equal(missed.status, "missed");
  assert.equal(missed.note?.message, S.NOTE.missed);
  // 同一个错过的点重试不重复通知
  const n0 = (await noticesOf(me, "automation", a.id)).length;
  await S._internals.slotRow(await recOf(a.id), Number(runs.at(-1)!.slotAt), { manual: false, missed: 0, now: clock, status: "missed" });
  assert.equal((await noticesOf(me, "automation", a.id)).length, n0);
  await S.deleteAutomation(ctx, a.id);
});

test("M14 通知可用性按「此刻能否打开」：撤销分享后不可用（原因 no_access），删除后不可用（原因 deleted）", async () => {
  const f = await createAsset(ctx, "folder", "投放资料", {});
  await shareAsset(ctx, f.id, { grants: [{ userId: memberId, permission: "view" }] });
  const pick = async () => (await listNotifications(linCtx, { limit: 100 })).items.find((x) => x.assetId === f.id && x.kind === "share")!;
  let n = await pick();
  assert.equal(n.assetAvailable, true);
  assert.equal(n.unavailable, undefined);
  await shareAsset(ctx, f.id, { grants: [] });
  n = await pick();
  assert.equal(n.assetAvailable, false);
  assert.equal(n.unavailable, "no_access");
  await shareAsset(ctx, f.id, { grants: [{ userId: memberId, permission: "view" }] });
  await trashAsset(ctx, f.id);
  n = await pick();
  assert.equal(n.assetAvailable, false);
  assert.equal(n.unavailable, "deleted");
});
