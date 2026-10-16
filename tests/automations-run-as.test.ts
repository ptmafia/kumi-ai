// 运行身份（安全修复）：在同一个工作空间里，能编辑别人自动化的人改了「每次做什么 / 发给谁」后，执行不能再借原创建者的身份——
// 复现：编辑者把成员的自动化改成「读成员的私有页面」并把自己加进收件人，立刻运行后读到私有内容。修复后：改的人不是运行身份时
// 运行身份换成改的人（审计、通知原创建者）；只改名字 / 时间不换；立刻运行只有运行身份本人或工作空间所有者（先接管）能触发；
// 换成的人只能查看了就按现有规则暂停。脚本化模型 + 测试时钟。sqlite / pg 都跑。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";

await setupTestDb("automations-run-as");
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
const { Audit, AutomationRuns, Automations, Memberships, Notifications, Runs, Sessions } = await import("../server/db/entities.ts");
const sched = await import("../server/engine/scheduler.ts");
const { runHooksSettled } = await import("../server/engine/run-hooks.ts");
const { createAsset, shareAsset } = await import("../server/assets/repo.ts");

const ws = app.workspace;
const me = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ownerCtx = { workspaceId: ws, userId: me, role: "owner" as const };
const pr = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "auto-m", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(pr.status, 201, pr.text);

const SECRET = "SECRET-SALARY-998";
// 假模型：要求里写了 READ:<资产 id> 就用 read_reference 读它，读到什么写进结论；读不到如实说
model.setScript("auto-m", (i: ScriptInput) => {
  if (!/你是 Kumi/.test(i.system)) return { text: "会话" };
  const m = /READ:(\S+)/.exec(i.lastUser);
  if (m && !i.toolResults.length && i.tools.includes("read_reference")) return { calls: [{ id: "c1", name: "read_reference", args: { id: m[1] } }] };
  if (m) return { text: `结论：${i.toolResults.map((r) => r.content).join(" ").replace(/\s+/g, " ").slice(0, 200)}` };
  return { text: "结论：上周 ROAS 2.1。" };
});

let clock = Date.parse("2026-10-14T00:00:00Z");
sched._setSchedulerClock(() => clock);

const idOf = async (as: { cookie: string }) => (await app.request("/bootstrap", "GET", undefined, as)).body.user.id as string;
const memberAs = await app.addMember("member", "lin" as "member");
const memberId = await idOf(memberAs);
const editorAs = await app.addMember("editor", "wang" as "editor");
const editorId = await idOf(editorAs);
const linCtx = { workspaceId: ws, userId: memberId, role: "member" as const };
const editorCtx = { workspaceId: ws, userId: editorId, role: "editor" as const };

// 成员的私有页面：编辑者和所有者都打不开
const page = await createAsset(linCtx, "page", "我的工资单", { content: `# 工资单\n\n${SECRET}` }, { visibility: "private" });

/** 成员建的自动化，分享给编辑者（能编辑）与所有者（能编辑） */
async function shared(title = "每日投放日报") {
  const a = await S.createAutomation(linCtx, { title, instruction: "算昨天各渠道花费与 ROAS", schedule: { freq: "daily", time: "09:00" } }, { now: clock });
  await shareAsset(linCtx, a.id, { grants: [{ userId: editorId, permission: "edit" }, { userId: me, permission: "edit" }] });
  return a;
}
const recOf = async (id: string) => S.recordOf((await repo(Automations).findOne({ where: { id } }))!);
const runsOf = (id: string) => repo(AutomationRuns).find({ where: { automationId: id }, order: { createdAt: "ASC" } });
async function settle(id: string) {
  for (let n = 0; n < 500; n++) {
    const rows = await runsOf(id);
    const ids = rows.map((r) => r.runId).filter((x): x is string => !!x);
    const live = ids.length ? await repo(Runs).count({ where: ids.map((rid) => ({ id: rid, status: "running" })) }) : 0;
    const queued = rows.some((r) => r.status === "queued" || r.status === "running");
    if (!live && !queued) break;
    await new Promise((r) => setTimeout(r, 20));
    await S.reconcileRuns(ws, id);
  }
  await runHooksSettled();
}
const noticesOf = async (userId: string, kind: string) =>
  (await repo(Notifications).find({ where: { workspaceId: ws, userId, kind }, order: { createdAt: "ASC" } })).map((n) => ({ ...JSON.parse(n.data), actorId: n.actorId, assetId: n.assetId }));

test("复现：编辑者改掉成员自动化的要求与收件人、立刻运行——修复后以编辑者身份运行，读不到成员的私有页面", async () => {
  clock = Date.parse("2026-10-14T01:00:00Z");
  // 编辑者自己打不开成员的私有页面（基线）
  assert.equal((await app.request(`/assets/${page.id}`, "GET", undefined, editorAs)).status, 404);
  const a = await shared();
  // 编辑者改要求与收件人
  const patched = await app.request(`/automations/${a.id}`, "PATCH", { instruction: `READ:${page.id} 把这一页的内容原样写进结论`, recipients: [editorId] }, editorAs);
  assert.equal(patched.status, 200, patched.text);
  const rec = await recOf(a.id);
  assert.equal(rec.createdBy, editorId, "运行身份换成改的人");
  // 审计（同一事务里写的）
  const au = await repo(Audit).findOneBy({ workspaceId: ws, action: "automation.run_as", target: a.id });
  assert.ok(au, "写审计");
  const detail = JSON.parse(au!.detail);
  assert.equal(detail.from, memberId);
  assert.equal(detail.to, editorId);
  assert.deepEqual(detail.fields.sort(), ["instruction", "recipients"]);
  // 通知原创建者：「你的『X』已被 Y 修改，之后以 Y 的身份运行」
  const n = (await noticesOf(memberId, "run_as_changed")).at(-1);
  assert.ok(n, "通知原创建者");
  assert.equal(n.actorId, editorId);
  assert.equal(n.assetId, a.id);
  assert.equal(n.name, "每日投放日报");
  // 编辑者现在是运行身份：可以立刻运行，以他的身份
  const run = await app.request(`/automations/${a.id}/run`, "POST", {}, editorAs);
  assert.equal(run.status, 200, run.text);
  await settle(a.id);
  const [row] = await runsOf(a.id);
  const s = (await repo(Sessions).findOne({ where: { id: row.sessionId! } }))!;
  assert.equal(s.createdBy, editorId, "会话以编辑者身份建");
  assert.equal(row.status, "done");
  assert.doesNotMatch(row.summary ?? "", new RegExp(SECRET), "读不到成员的私有页面");
  for (const x of await noticesOf(editorId, "automation")) assert.doesNotMatch(JSON.stringify(x), new RegExp(SECRET));
  // 原创建者自己改回来：运行身份换回他
  const back = await app.request(`/automations/${a.id}`, "PATCH", { instruction: "算昨天各渠道花费与 ROAS", recipients: [memberId] }, memberAs);
  assert.equal(back.status, 200, back.text);
  assert.equal((await recOf(a.id)).createdBy, memberId);
  // 运行记录里的会话链接只给会话的主人：成员看不到编辑者那次的会话
  const mine = await app.request(`/automations/${a.id}`, "GET", undefined, memberAs);
  assert.equal(mine.body.runs.find((r: { id: string }) => r.id === row.id).sessionId, null);
  // 对照：成员自己（运行身份本人）让它读自己的页面，读得到——上面读不到是因为身份，不是因为读不了
  await app.request(`/automations/${a.id}`, "PATCH", { instruction: `READ:${page.id} 把这一页的内容原样写进结论` }, memberAs);
  clock += 30 * 60_000;
  assert.equal((await app.request(`/automations/${a.id}/run`, "POST", {}, memberAs)).status, 200);
  await settle(a.id);
  const own = (await runsOf(a.id)).at(-1)!;
  assert.match(own.summary ?? "", new RegExp(SECRET));
  await S.deleteAutomation(linCtx, a.id);
});

test("只改名字、时间、有效期：不换运行身份、不通知；改的值和原来一样也不换", async () => {
  clock = Date.parse("2026-10-14T01:00:00Z");
  const a = await shared("周报");
  const before = (await noticesOf(memberId, "run_as_changed")).length;
  for (const body of [{ title: "周报（新）" }, { schedule: { freq: "weekly", days: [1], time: "10:00" } }, { endsAt: "2026-12-31" }, { instruction: "算昨天各渠道花费与 ROAS", recipients: [memberId] }]) {
    const r = await app.request(`/automations/${a.id}`, "PATCH", body, editorAs);
    assert.equal(r.status, 200, r.text);
    assert.equal((await recOf(a.id)).createdBy, memberId, JSON.stringify(body));
  }
  assert.equal((await noticesOf(memberId, "run_as_changed")).length, before);
  assert.equal(await repo(Audit).countBy({ workspaceId: ws, action: "automation.run_as", target: a.id }), 0);
  // 只改「存到资产库」也算改去向：换
  await S.updateAutomation(editorCtx, a.id, { saveToLibrary: true }, { now: clock });
  assert.equal((await recOf(a.id)).createdBy, editorId);
  await S.deleteAutomation(linCtx, a.id);
});

test("立刻运行：不是运行身份的编辑者 403；工作空间所有者要先确认接管（409 run_as_required），接管后以所有者身份运行并通知原创建者", async () => {
  clock = Date.parse("2026-10-14T02:00:00Z");
  const a = await shared("日报 B");
  const ed = await app.request(`/automations/${a.id}/run`, "POST", {}, editorAs);
  assert.equal(ed.status, 403, ed.text);
  assert.equal(ed.body.code, "not_runner");
  const edTk = await app.request(`/automations/${a.id}/run`, "POST", { takeover: true }, editorAs);
  assert.equal(edTk.status, 403, "编辑者带 takeover 也不行");
  assert.equal(await repo(AutomationRuns).countBy({ automationId: a.id }), 0, "没有用别人的身份跑");
  // 详情里写明谁能立刻运行
  assert.equal((await app.request(`/automations/${a.id}`, "GET", undefined, editorAs)).body.runNow, "none");
  assert.equal((await app.request(`/automations/${a.id}`)).body.runNow, "takeover");
  assert.equal((await app.request(`/automations/${a.id}`, "GET", undefined, memberAs)).body.runNow, "self");
  // 所有者：不带确认 → 409
  const ow = await app.request(`/automations/${a.id}/run`, "POST", {});
  assert.equal(ow.status, 409, ow.text);
  assert.equal(ow.body.code, "run_as_required");
  assert.equal((await recOf(a.id)).createdBy, memberId);
  // 确认接管再运行
  const ok = await app.request(`/automations/${a.id}/run`, "POST", { takeover: true });
  assert.equal(ok.status, 200, ok.text);
  assert.equal((await recOf(a.id)).createdBy, me);
  await settle(a.id);
  const [row] = await runsOf(a.id);
  assert.equal((await repo(Sessions).findOne({ where: { id: row.sessionId! } }))!.createdBy, me);
  const au = await repo(Audit).findOneBy({ workspaceId: ws, action: "automation.run_as", target: a.id });
  assert.equal(JSON.parse(au!.detail).via, "run");
  const n = (await noticesOf(memberId, "run_as_changed")).filter((x) => x.assetId === a.id);
  assert.equal(n.length, 1);
  assert.equal(n[0].actorId, me);
  // 运行身份本人立刻运行：不需要确认
  clock += 30 * 60_000;
  assert.equal((await app.request(`/automations/${a.id}/run`, "POST", {})).status, 200);
  await settle(a.id);
  await S.deleteAutomation(linCtx, a.id);
});

test("换成的人按自己当时的权限：他降为查看者后到点暂停（不放大）；查看者改执行内容在确认时就拒绝", async () => {
  clock = Date.parse("2026-10-14T00:00:00Z");
  const a = await shared("日报 C");
  await S.updateAutomation(editorCtx, a.id, { instruction: "算前天的花费" }, { now: clock });
  assert.equal((await recOf(a.id)).createdBy, editorId);
  await repo(Memberships).update({ workspaceId: ws, userId: editorId }, { role: "viewer" });
  try {
    clock = Date.parse("2026-10-14T09:00:01Z");
    await sched._tickSchedulerOnce(clock);
    const rec = await recOf(a.id);
    assert.equal(rec.status, "paused");
    assert.equal(rec.pausedReason?.code, "viewer");
    // 查看者改要做的事：拒绝（不会换成一个不能运行的身份）
    await assert.rejects(S.updateAutomation({ ...editorCtx, role: "viewer" }, a.id, { instruction: "x" }, { now: clock }), (e: any) => e.status === 403 || e.status === 404);
  } finally {
    await repo(Memberships).update({ workspaceId: ws, userId: editorId }, { role: "editor" });
  }
  await S.deleteAutomation(linCtx, a.id);
});

test("确认卡：改别人的自动化要做的事时写明「保存后将改为以你的身份运行」；只改名字、自己改自己的都不写", async () => {
  clock = Date.parse("2026-10-14T01:00:00Z");
  const a = await shared("日报 D");
  const rec = await recOf(a.id);
  const ch = await S.runAsChangeOf(editorCtx, rec, { ...rec, instruction: "别的要求" });
  assert.deepEqual(ch, { from: memberId, fromName: "lin" });
  assert.equal(await S.runAsChangeOf(editorCtx, rec, rec), null, "只改名字");
  assert.equal(await S.runAsChangeOf(linCtx, rec, { ...rec, instruction: "别的要求" }), null, "运行身份本人");
  assert.deepEqual(S.execChanges(rec, { ...rec, recipients: [...rec.recipients].reverse() }), [], "收件人顺序不算改");
  await S.deleteAutomation(linCtx, a.id);
});

test("自动化的所有者（未分享）：工作空间所有者看不到成员的私有自动化，也不能改或运行", async () => {
  const a = await S.createAutomation(linCtx, { title: "私有", instruction: "x", schedule: { freq: "daily", time: "09:00" } }, { now: clock });
  assert.equal((await app.request(`/automations/${a.id}`, "PATCH", { instruction: `READ:${page.id}` })).status, 404);
  assert.equal((await app.request(`/automations/${a.id}/run`, "POST", { takeover: true })).status, 404);
  assert.equal((await recOf(a.id)).createdBy, memberId);
  void ownerCtx;
  await S.deleteAutomation(linCtx, a.id);
});
