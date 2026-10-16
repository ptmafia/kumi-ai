// 按时间的自动化（server/automations/service.ts）：到点以创建者身份让 Kumi 跑一次；一次只跑一次（并发、重启、两个实例）；
// 错过补偿；权限（创建者降级 / 被移出后不再运行并通知）；额度；确认卡不被绕过（automation 会话）；计费归创建者；运行记录与人话原因。
// 脚本化模型 + 测试时钟。sqlite / pg 都跑。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";

await setupTestDb("automations-service");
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
const { Actions, AssetGrants, Assets, AutomationRuns, Automations, Memberships, Notifications, Runs, ScheduledJobs, Sessions, UsageEvents } = await import("../server/db/entities.ts");
const sched = await import("../server/engine/scheduler.ts");
const { runHooksSettled } = await import("../server/engine/run-hooks.ts");
const { runIsAutomation } = await import("../server/engine/approval-mode.ts");
const { getAsset } = await import("../server/assets/repo.ts");
const { listAutomations, automationDetail } = await import("../server/automations/routes.ts");

const ws = app.workspace;
const me = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ctx = { workspaceId: ws, userId: me, role: "owner" as const };
const pr = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "auto-m", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(pr.status, 201, pr.text);
const kumiTurn = (i: ScriptInput) => /你是 Kumi/.test(i.system);
let reply: (i: ScriptInput) => ReturnType<Parameters<typeof model.setScript>[1]> = () => ({ text: "结论：上周 ROAS 2.1，环比 +5%。\n\n依据：花费 1.2 万，收入 2.5 万。" });
const prompts: string[] = [];
model.setScript("auto-m", (i) => {
  if (!kumiTurn(i)) return { text: "会话" };
  if (!i.toolResults.length) prompts.push(i.lastUser);
  return reply(i);
});

// 2026-10-19 是周一；工作空间没有公共本体 → 时区 UTC
const MON = Date.parse("2026-10-19T10:00:00Z");
let clock = Date.parse("2026-10-14T00:00:00Z");
sched._setSchedulerClock(() => clock);

const member = await app.addMember("member");
const memberId = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "member" }))!.userId;
void member;

const create = (o: Partial<Parameters<typeof S.createAutomation>[1]> = {}, who: import("../server/store.ts").Context = ctx) =>
  S.createAutomation(who, { title: "周一投放复盘", instruction: "算上周各渠道花费与 ROAS，给下周预算建议", schedule: { freq: "weekly", days: [1], time: "10:00" }, ...o }, { now: clock });
const runsOf = (id: string) => repo(AutomationRuns).find({ where: { automationId: id }, order: { slotAt: "ASC" } });
const jobOf = (id: string) => repo(ScheduledJobs).findOne({ where: { workspaceId: ws, kind: S.AUTOMATION_JOB, key: id } });
async function settle(id: string) {
  for (const r of await runsOf(id)) if (r.runId) await app.waitRun(r.runId);
  await runHooksSettled();
}
const noticesOf = async (userId: string, kind: string) => (await repo(Notifications).find({ where: { workspaceId: ws, userId, kind }, order: { createdAt: "ASC" } })).map((n) => JSON.parse(n.data));

test("建：资产（类型 automation，私有）+ 定义；下一次按工作空间时区；任务记下应到时间；收件人拿到查看权限", async () => {
  clock = Date.parse("2026-10-14T00:00:00Z");
  const a = await create({ recipients: ["me", "member"] });
  const asset = await getAsset({ ...ctx, system: true }, a.id, { withData: false });
  assert.equal(asset.kind, "automation");
  assert.equal(asset.ownerId, me);
  assert.equal(asset.visibility, "private");
  assert.equal(a.nextRunAt, MON);
  const job = await jobOf(a.id);
  assert.equal(Number(job!.nextRunAt), MON);
  assert.equal(JSON.parse(job!.payload).slot, MON);
  assert.deepEqual(a.recipients, [me, memberId]);
  const g = await repo(AssetGrants).findOne({ where: { assetId: a.id, userId: memberId } });
  assert.equal(g?.permission, "view");
  // 收件人看得到（列表里有），但不能管理
  const list = await listAutomations({ workspaceId: ws, userId: memberId, role: "member" }, "zh");
  const item = list.items.find((x) => x.id === a.id)!;
  assert.ok(item);
  assert.equal(item.canManage, false);
  await S.deleteAutomation(ctx, a.id);
  assert.equal(await jobOf(a.id), null);
  assert.equal(await repo(Automations).countBy({ id: a.id }), 0);
});

test("草稿校验：认不出的收件人列出能选的人；不合法的时间、过期的有效期都不建", async () => {
  await assert.rejects(create({ recipients: ["不存在的人"] }), (e: any) => e.code === "unknown_recipient" && /member/.test(JSON.stringify(e.params)));
  await assert.rejects(create({ schedule: { freq: "weekly", days: [], time: "10:00" } }), (e: any) => e.code === "bad_schedule");
  await assert.rejects(create({ endsAt: "2026-10-01" }), (e: any) => e.code === "bad_automation");
  await assert.rejects(create({}, { workspaceId: ws, userId: memberId, role: "viewer" as never }), (e: any) => e.status === 403);
});

test("到点：以创建者身份跑一次 Kumi（automation 会话、确认方式固定始终询问）；完成后写摘要、通知收件人、存到资产库并给收件人查看权限；计费记在创建者名下", async () => {
  clock = Date.parse("2026-10-14T00:00:00Z");
  const a = await create({ recipients: ["me", "member"], saveToLibrary: true });
  clock = MON;
  assert.equal(await sched._tickSchedulerOnce(clock), 1);
  await settle(a.id);
  const [run] = await runsOf(a.id);
  assert.equal(run.status, "done");
  assert.equal(Number(run.slotAt), MON);
  assert.match(run.summary!, /上周 ROAS 2.1/);
  const s = (await repo(Sessions).findOne({ where: { id: run.sessionId! } }))!;
  assert.equal(s.kind, "automation");
  assert.equal(s.approvalMode, "ask");
  assert.equal(s.createdBy, me);
  assert.equal(await runIsAutomation(ws, run.runId!), true);
  assert.match(prompts.at(-1)!, /这是一次定时自动化的运行/);
  // 名字不进给模型的要求（谁能改名字都不换运行身份）
  assert.doesNotMatch(prompts.at(-1)!, /周一投放复盘/);
  assert.match(prompts.at(-1)!, /算上周各渠道花费与 ROAS/);
  // 资产库：消息，创建者所有，收件人能看
  const report = (await repo(Assets).findOne({ where: { id: run.assetId! } }))!;
  assert.equal(report.kind, "message");
  assert.equal(report.ownerId, me);
  assert.match(report.name, /周一投放复盘 10\/19/);
  assert.equal((await repo(AssetGrants).findOne({ where: { assetId: report.id, userId: memberId } }))?.permission, "view");
  // 通知：两个收件人各一条（创建者的带会话）
  const mine = (await noticesOf(me, "automation")).at(-1);
  const lin = (await noticesOf(memberId, "automation")).at(-1);
  assert.equal(mine.status, "done");
  assert.equal(mine.sessionId, run.sessionId);
  assert.equal(lin.reportId, report.id);
  assert.equal(lin.sessionId, undefined, "收件人看不到创建者的会话，不给链接");
  // 计费：这次运行的用量记在创建者名下（来源与自动规则会话同一类）
  const usage = await repo(UsageEvents).find({ where: { workspaceId: ws, runId: run.runId! } });
  assert.ok(usage.length > 0);
  assert.ok(usage.every((u) => u.userId === me));
  // 下一次排到下周一
  const job = (await jobOf(a.id))!;
  assert.equal(Number(job.nextRunAt), MON + 7 * 86_400_000);
  assert.equal(JSON.parse(job.payload).slot, MON + 7 * 86_400_000);
  // 详情：最近运行、收件人名字
  const d = await automationDetail(ctx, a.id, "zh");
  assert.equal(d.runs![0].status, "done");
  assert.equal(d.runs![0].assetId, report.id);
  assert.deepEqual(d.def!.recipientNames.map((r) => r.id), [me, memberId]);
  await S.deleteAutomation(ctx, a.id);
});

test("一次到点只跑一次：两个实例同时 tick 只有一个认领；重跑同一 slot 撞唯一行；中途重启（会话已建、运行 id 没写回）接上已有的运行，不再起第二个", async () => {
  clock = Date.parse("2026-10-14T00:00:00Z");
  const a = await create();
  clock = MON;
  const n = await Promise.all([sched._tickSchedulerOnce(clock, { instanceId: "inst_a" }), sched._tickSchedulerOnce(clock, { instanceId: "inst_b" })]);
  assert.equal(n[0] + n[1], 1);
  await settle(a.id);
  const sessionsBefore = await repo(Sessions).countBy({ workspaceId: ws, kind: "automation" });
  const rec = S.recordOf((await repo(Automations).findOne({ where: { id: a.id } }))!);
  // 同一 slot 再跑一次（处理函数重试）：已经完成，什么都不做
  await S.fireSlot(rec, MON, { manual: false, now: MON });
  assert.equal((await runsOf(a.id)).length, 1);
  // 模拟重启：这一行回到「排队中」、运行 id 丢了（会话还在）→ 接上会话里已有的运行
  const [row] = await runsOf(a.id);
  const runId = row.runId;
  await repo(AutomationRuns).update({ id: row.id }, { status: "queued", runId: null });
  await S.fireSlot(rec, MON, { manual: false, now: MON + 1000 });
  const [again] = await runsOf(a.id);
  assert.equal(again.runId, runId);
  assert.equal(await repo(Sessions).countBy({ workspaceId: ws, kind: "automation" }), sessionsBefore);
  assert.equal(await repo(Runs).countBy({ workspaceId: ws, sessionId: row.sessionId! }), 1);
  // 对账：已经结束的运行补上结束处理
  await S.reconcileRuns(ws, a.id);
  assert.equal((await runsOf(a.id))[0].status, "done");
  await S.deleteAutomation(ctx, a.id);
});

test("错过补偿：6 小时内补最近一次（之前错过的记次数）；更久的只记「错过了」不补；下一次照常", async () => {
  clock = Date.parse("2026-10-14T00:00:00Z");
  const a = await create({ schedule: { freq: "daily", time: "09:00" } });
  const first = Date.parse("2026-10-14T09:00:00Z");
  assert.equal(a.nextRunAt, first);
  // 停了两天多，第三天 10:00 回来：补 10-16 09:00 这一次，错过 2 次
  clock = Date.parse("2026-10-16T10:00:00Z");
  await sched._tickSchedulerOnce(clock);
  await settle(a.id);
  let runs = await runsOf(a.id);
  assert.equal(runs.length, 1);
  assert.equal(Number(runs[0].slotAt), Date.parse("2026-10-16T09:00:00Z"));
  assert.equal(runs[0].missed, 2);
  assert.equal(Number((await jobOf(a.id))!.nextRunAt), Date.parse("2026-10-17T09:00:00Z"));
  // 10-17 09:00 过了 8 小时才回来：不补
  clock = Date.parse("2026-10-17T17:00:00Z");
  await sched._tickSchedulerOnce(clock);
  runs = await runsOf(a.id);
  assert.equal(runs.length, 2);
  assert.equal(runs[1].status, "missed");
  assert.equal(runs[1].runId, null);
  assert.equal(JSON.parse(runs[1].note!).message, S.NOTE.missed);
  assert.equal(Number((await jobOf(a.id))!.nextRunAt), Date.parse("2026-10-18T09:00:00Z"));
  await S.deleteAutomation(ctx, a.id);
});

test("权限：创建者变成查看者 → 到点不跑、暂停并通知他；被移出工作空间 → 暂停并通知所有者；能管理的人恢复 = 接管，以自己的身份运行", async () => {
  const linCtx = { workspaceId: ws, userId: memberId, role: "member" as const };
  clock = Date.parse("2026-10-14T00:00:00Z");
  const a = await create({}, linCtx);
  await repo(Memberships).update({ workspaceId: ws, userId: memberId }, { role: "viewer" });
  clock = MON;
  await sched._tickSchedulerOnce(clock);
  let rec = (await repo(Automations).findOne({ where: { id: a.id } }))!;
  assert.equal(rec.status, "paused");
  assert.equal(JSON.parse(rec.pausedReason!).code, "viewer");
  const [r1] = await runsOf(a.id);
  assert.equal(r1.status, "skipped");
  assert.equal(r1.sessionId, null, "没有起会话");
  assert.equal((await noticesOf(memberId, "automation_paused")).at(-1).reason, "viewer");
  assert.equal(await jobOf(a.id), null);
  // 角色恢复后本人可以恢复
  await repo(Memberships).update({ workspaceId: ws, userId: memberId }, { role: "member" });
  await S.setAutomationStatus(linCtx, a.id, "active", { now: clock });
  assert.equal((await repo(Automations).findOne({ where: { id: a.id } }))!.status, "active");
  // 移出（交接给所有者）：钩子暂停并通知所有者
  const del = await app.request(`/members/${memberId}?transferTo=${me}`, "DELETE");
  assert.equal(del.status, 200, del.text);
  rec = (await repo(Automations).findOne({ where: { id: a.id } }))!;
  assert.equal(rec.status, "paused");
  assert.equal(JSON.parse(rec.pausedReason!).code, "member_left");
  assert.equal((await noticesOf(me, "automation_paused")).at(-1).reason, "member_left");
  // 资产已交接给所有者：所有者恢复 = 接管
  await S.setAutomationStatus(ctx, a.id, "active", { now: clock });
  rec = (await repo(Automations).findOne({ where: { id: a.id } }))!;
  assert.equal(rec.status, "active");
  assert.equal(rec.createdBy, me);
  await S.deleteAutomation(ctx, a.id);
});

test("额度：工作空间每天的运行次数用完 → 这次不跑、写原因并通知创建者（手动运行也算）", async () => {
  process.env.AUTOMATION_RUNS_PER_DAY = "1";
  try {
    clock = Date.parse("2026-10-20T00:00:00Z");
    const a = await create({ schedule: { freq: "daily", time: "09:00" } });
    clock = Date.parse("2026-10-20T08:00:00Z");
    const manual = await S.runAutomationNow(ctx, a.id, { now: clock });
    assert.equal(manual.status, "running");
    await settle(a.id);
    clock = Date.parse("2026-10-20T09:00:00Z");
    await sched._tickSchedulerOnce(clock);
    const runs = await runsOf(a.id);
    assert.equal(runs.length, 2);
    assert.equal(runs[0].manual, 1);
    assert.equal(runs[1].status, "skipped");
    const note = JSON.parse(runs[1].note!);
    assert.equal(note.message, S.NOTE.quota);
    assert.equal(note.params.n, 1);
    assert.equal((await noticesOf(me, "automation")).at(-1).status, "skipped");
    await S.deleteAutomation(ctx, a.id);
  } finally {
    delete process.env.AUTOMATION_RUNS_PER_DAY;
  }
});

test("每个工作空间最多几个（AUTOMATIONS_PER_WORKSPACE）", async () => {
  process.env.AUTOMATIONS_PER_WORKSPACE = "1";
  try {
    clock = Date.parse("2026-10-14T00:00:00Z");
    const a = await create();
    await assert.rejects(create({ title: "第二个" }), (e: any) => e.code === "automation_limit");
    await S.deleteAutomation(ctx, a.id);
  } finally {
    delete process.env.AUTOMATIONS_PER_WORKSPACE;
  }
});

test("确认卡不被绕过：运行里要调需要确认的工具 → 停在确认卡上（不自动执行），详情显示「在等你确认」", async () => {
  clock = Date.parse("2026-10-14T00:00:00Z");
  const a = await create();
  // 工作空间的自定义工具都改成「要确认」（创建者自己的会话里也一样要确认；automation 会话里 Solo、免确认名单都不放行）
  const { resource, updateResource } = await import("../server/store.ts");
  for (const t of await repo(Assets).find({ where: { workspaceId: ws, kind: "tool" } })) {
    const r = await resource(ctx, t.id, "tool");
    await updateResource(ctx, t.id, r.name, { ...(r.data as object), approval: true, enabled: true });
  }
  reply = (i) => {
    const tool = i.tools.find((n) => n.startsWith("tool_"));
    // 必填参数照工具定义填上（示例工具是计算器：operation / a / b）
    const def = i.toolDefs.find((d: any) => (d.function?.name ?? d.name) === tool);
    const props = Object.keys((def?.function?.parameters ?? def?.parameters)?.properties ?? {});
    const args = Object.fromEntries(props.map((k) => [k, k === "operation" ? "add" : 1]));
    if (tool && !i.toolResults.length) return { calls: [{ id: "w1", name: tool, args }] };
    return { text: "好" };
  };
  try {
    clock = MON;
    await sched._tickSchedulerOnce(clock);
    const [row] = await runsOf(a.id);
    const r = await app.waitRun(row.runId!, (x: any) => x.status !== "running");
    assert.equal(r.status, "awaiting_approval");
    const acts = await repo(Actions).find({ where: { runId: row.runId! } });
    assert.ok(acts.some((x) => x.status === "awaiting_approval"));
    const d = await automationDetail(ctx, a.id, "zh");
    assert.equal(d.runs![0].waiting, true);
    assert.equal(d.runs![0].status, "running");
  } finally {
    reply = () => ({ text: "结论：好。" });
    await stopInflightRuns();
    await runHooksSettled();
  }
  await S.deleteAutomation(ctx, a.id);
});

test("失败：运行没跑完写人话原因（不露实现细节）；连续 3 次暂停并通知创建者", async () => {
  assert.equal(S.humanReason(new Error("ECONNREFUSED 127.0.0.1:5432 at tool_x")), "这次没跑完，下次到点会再试");
  assert.equal(S.humanReason(new Error("模型服务暂时不可用")), "模型服务暂时不可用");
  clock = Date.parse("2026-10-14T00:00:00Z");
  const a = await create({ schedule: { freq: "daily", time: "09:00" } });
  const rec = S.recordOf((await repo(Automations).findOne({ where: { id: a.id } }))!);
  const { createSession } = await import("../server/engine/sessions.ts");
  const { kumiAgentId } = await import("../server/engine/kumi.ts");
  const sess = await createSession(ctx, await kumiAgentId(ctx), "失败的自动化", { kind: "automation", approvalMode: "ask" });
  for (let i = 0; i < 3; i++) {
    const slot = Date.parse("2026-10-14T09:00:00Z") + i * 86_400_000;
    const { row } = await S._internals.slotRow(rec, slot, { manual: false, missed: 0, now: slot });
    // 一次运行被打断（服务重启后接不上）
    await repo(Runs).insert({ id: `run_fail${i}${a.id.slice(-6)}`, workspaceId: ws, sessionId: sess.id, status: "interrupted", mode: "live", snapshot: "{}", inputTokens: 0, outputTokens: 0, turns: 0, toolCalls: 0, error: "lane crashed at /srv/app/x.ts:12", createdAt: slot, finishedAt: slot, lane: null, parentRunId: null, parentToolCallId: null, cost: 0, instanceId: null, heartbeatAt: null, agentId: "a", reasoningMs: 0, waitedMs: 0, guard: null } as never);
    await repo(AutomationRuns).update({ id: row.id }, { status: "running", runId: `run_fail${i}${a.id.slice(-6)}` });
    await S.reconcileRuns(ws, a.id);
  }
  const runs = await runsOf(a.id);
  assert.deepEqual(runs.map((r) => r.status), ["failed", "failed", "failed"]);
  assert.equal(JSON.parse(runs[0].note!).message, S.NOTE.interrupted);
  const after3 = (await repo(Automations).findOne({ where: { id: a.id } }))!;
  assert.equal(after3.status, "paused");
  assert.equal(JSON.parse(after3.pausedReason!).code, "failed");
  assert.equal((await noticesOf(me, "automation_paused")).at(-1).reason, "failed");
  // 恢复：清掉失败次数
  await S.setAutomationStatus(ctx, a.id, "active", { now: clock });
  assert.equal((await repo(Automations).findOne({ where: { id: a.id } }))!.failures, 0);
  await S.deleteAutomation(ctx, a.id);
});

test("有效期：最后一次之后自动停（已过有效期），不再排任务", async () => {
  clock = Date.parse("2026-10-14T00:00:00Z");
  const a = await create({ schedule: { freq: "daily", time: "09:00" }, endsAt: "2026-10-15" });
  clock = Date.parse("2026-10-15T09:00:00Z");
  // 跑 10-14 那次（补跑窗口外，记错过）再跑 10-15
  await sched._tickSchedulerOnce(clock);
  await sched._tickSchedulerOnce(clock);
  await settle(a.id);
  const rec = (await repo(Automations).findOne({ where: { id: a.id } }))!;
  assert.equal(rec.status, "expired");
  assert.equal(await jobOf(a.id), null);
  await S.deleteAutomation(ctx, a.id);
});

test("摘要：取回答的第一段结论，跳过标题、表格、代码块", () => {
  const text = "## 上周复盘\n\n**结论**：上周整体 ROAS 1.62，比前一周低 0.21。\n\n| 渠道 | 花费 |\n| --- | --- |\n| Meta | 1 |\n\n下周建议：下调 15%。";
  assert.equal(S.summaryOf(text), "结论：上周整体 ROAS 1.62，比前一周低 0.21。");
  assert.equal(S.summaryOf("| a | b |\n| --- | --- |\n| 1 | 2 |\n\n只有这一句。"), "只有这一句。");
});

test("摘要：去掉回答里给指标标的口径版本括注（稳定性反馈 M26：通知正文里出现「（花费 · 平台口径 v1）」）", () => {
  const text = "结论：双 11 大促（2025-11-01 至 2025-11-11，含预热）全部广告活动总花费 29.16 万元（花费 · 平台口径 v1），平台口径 ROAS 2.26（ROAS（平台口径）· 平台口径 v1）。";
  assert.equal(S.summaryOf(text), "结论：双 11 大促（2025-11-01 至 2025-11-11，含预热）全部广告活动总花费 29.16 万元，平台口径 ROAS 2.26。");
  assert.equal(S.summaryOf("Total spend was $291.6k (Spend · Platform definition v1)."), "Total spend was $291.6k.");
  // 普通括注不动
  assert.equal(S.summaryOf("ROAS 2.26（比上周高 0.1）。"), "ROAS 2.26（比上周高 0.1）。");
});

test("摘要：超长、不闭合的括号不会让去括注的正则回溯爆炸", () => {
  const t0 = Date.now();
  S.summaryOf("开头（" + "a · v1 · ".repeat(5000) + "结尾。");
  S.summaryOf(("（" + "x·v1".repeat(30)).repeat(300));
  assert.ok(Date.now() - t0 < 500, `用了 ${Date.now() - t0}ms`);
});
