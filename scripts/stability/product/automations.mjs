// 产品稳定性审查：自动化运行时（按时间 / 按条件）+ 通知。进程内驱动（测试时钟、手动 tick、假模型），每条 3 次。
// 用法（在 /tmp/kumi-stabp 下）：node --import tsx scripts/stability/product/automations.mjs [只跑的用例前缀，逗号分隔]
import { join } from "node:path";
import { WS, PROOT, runCase, log, sleep, expect } from "./plib.mjs";
import { setupEnv, newMember, settle, FAR } from "./automations-env.mjs";

const FILE = join(PROOT, "runs-automations.jsonl");
const MOD = "automations";
const ONLY = (process.argv[2] || "").split(",").filter(Boolean);
const want = (name) => !ONLY.length || ONLY.some((p) => name.startsWith(p));

const env = await setupEnv("automations-1");
const { repo, E, S, sched, store, R, state } = env;
const A = await env.imp("shared/automations.ts");
const DAY = 86_400_000, H = 3_600_000;
let clock = Date.parse("2026-11-02T00:00:00Z");
sched._setSchedulerClock(() => clock);
const tick = (o) => sched._tickSchedulerOnce(clock, o);
const ctxOf = async (userId) => ({ ...(await store.authorize(userId, WS)), trusted: false });
const owner = R.owner, editor = R.editor, viewer = R.viewer;
let dayCursor = Date.parse("2026-11-02T00:00:00Z");
/** 每次迭代换一天（额度按 UTC 日计，互不干扰）：返回当天 00:00Z = 本地 08:00 */
const freshDay = (gap = 10) => (dayCursor += gap * DAY);
const created = [];
const draft = (o = {}) => ({ title: "稳定性 · 日报 " + Math.random().toString(36).slice(2, 6), instruction: "算昨天各渠道花费与 ROAS，给结论", schedule: { freq: "daily", time: "10:00" }, ...o });
async function mk(userId, o = {}) {
  const rec = await S.createAutomation(await ctxOf(userId), draft(o), { now: clock });
  created.push(rec.id);
  return rec;
}
const runsOf = (id) => repo(E.AutomationRuns).find({ where: { automationId: id }, order: { slotAt: "ASC" } });
const recOf = async (id) => { const r = await repo(E.Automations).findOne({ where: { id } }); return r ? S.recordOf(r) : null; };
const jobOf = (id) => sched.getJob(WS, S.AUTOMATION_JOB, id);
const notes = async (userId, kind, assetId) => (await repo(E.Notifications).find({ where: { workspaceId: WS, userId, ...(kind ? { kind } : {}), ...(assetId ? { assetId } : {}) }, order: { createdAt: "ASC" } })).map((n) => ({ ...n, data: JSON.parse(n.data) }));
async function cleanup() {
  for (const id of created.splice(0)) {
    await repo(E.Automations).update({ id }, { status: "paused" }).catch(() => undefined);
    await sched.removeJob(WS, S.AUTOMATION_JOB, id).catch(() => undefined);
  }
}
async function rejects(p, pred, label) {
  try { await p; } catch (e) { if (pred(e)) return null; return `${label}：报错不符 ${e?.status} ${e?.code} ${e?.message}`; }
  return `${label}：没有拒绝`;
}
const fails = [];
const check = (cond, msg) => { if (!cond) fails.push(msg); };
const verdict = (extra = {}) => { const f = fails.splice(0); return { ok: !f.length, detail: f.length ? f.join("；") : extra.detail ?? "", ...extra, ...(f.length ? { detail: f.join("；") + (extra.detail ? " | " + extra.detail : "") } : {}) }; };
const C = async (name, fn) => { if (!want(name)) return; fails.length = 0; await runCase(MOD, name, 3, async (i) => { try { return await fn(i); } finally { fails.length = 0; await cleanup(); } }, FILE); };

// ============================================================ 1. 按时间

await C("T1 建：参数校验与上限", async () => {
  clock = freshDay();
  const me = owner.userId;
  const ctx = await ctxOf(me);
  const bad = (o, pred, label) => rejects(S.createAutomation(ctx, draft(o), { now: clock }), pred, label);
  const code = (c) => (e) => e?.code === c;
  const st = (s) => (e) => e?.status === s;
  const errs = [
    await bad({ schedule: "0 9 * * *" }, code("bad_schedule"), "cron 字符串"),
    await bad({ schedule: { freq: "hourly", time: "09:00" } }, code("bad_schedule"), "hourly"),
    await bad({ schedule: { freq: "daily", time: "25:00" } }, code("bad_schedule"), "25:00"),
    await bad({ schedule: { freq: "daily", time: "9:60" } }, code("bad_schedule"), "9:60"),
    await bad({ schedule: { freq: "weekly", days: [8], time: "09:00" } }, code("bad_schedule"), "周 8"),
    await bad({ schedule: { freq: "weekly", days: [], time: "09:00" } }, code("bad_schedule"), "周空"),
    await bad({ schedule: { freq: "monthly", days: [0, 32], time: "09:00" } }, code("bad_schedule"), "月 0/32"),
    await bad({ endsAt: "2020-01-01" }, (e) => e?.status === 400 && /已经过了/.test(e.message), "过去的有效期"),
    await bad({ endsAt: "2026/12/31" }, (e) => e?.status === 400 && /YYYY-MM-DD/.test(e.message), "有效期格式"),
    await bad({ title: "  " }, st(400), "空名字"),
    await bad({ instruction: "" }, st(400), "空要求"),
    await bad({ instruction: "x".repeat(4001) }, st(400), "超长要求"),
    await bad({ recipients: ["不存在的人"] }, code("unknown_recipient"), "未知收件人"),
    await rejects(S.createAutomation(await ctxOf(viewer.userId), draft(), { now: clock }), st(403), "查看者建"),
  ].filter(Boolean);
  // 今天 10:00 已过、有效期到今天 → 一次都不会运行
  clock += 3 * H; // 本地 11:00
  const ymd = A.ymdInZone(clock, env.tz);
  errs.push(await bad({ endsAt: ymd }, (e) => e?.code === "bad_schedule", "有效期内不会运行"));
  // 上限：设成现有数 + 1
  const n = await S.automationCount(WS);
  process.env.AUTOMATIONS_PER_WORKSPACE = String(n + 1);
  try {
    await mk(me);
    errs.push(await bad({}, (e) => e?.status === 409 && e?.code === "automation_limit", "超上限"));
  } finally { delete process.env.AUTOMATIONS_PER_WORKSPACE; }
  // 接口 PATCH 的校验
  const a = await mk(me);
  const p1 = await owner.api(`/automations/${a.id}`, "PATCH", { schedule: { freq: "daily", time: "9:99" } });
  if (p1.status !== 400) errs.push(`PATCH 非法时间 → ${p1.status}`);
  const p2 = await owner.api(`/automations/${a.id}`, "PATCH", { endsAt: "2020-01-01" });
  if (p2.status !== 400) errs.push(`PATCH 过去有效期 → ${p2.status}`);
  const p3 = await owner.api(`/automations/${a.id}`, "PATCH", { cron: "* * * * *" });
  if (p3.status !== 400) errs.push(`PATCH 未知字段 → ${p3.status}`);
  const p4 = await viewer.api(`/automations/${a.id}`, "PATCH", { title: "x" });
  if (![403, 404].includes(p4.status)) errs.push(`查看者 PATCH 别人的 → ${p4.status}`);
  const f = errs.filter(Boolean);
  return { ok: !f.length, detail: f.join("；"), ids: { automationId: a.id } };
});

await C("T2 到点只跑一次（重复 tick + 两个实例并发）", async () => {
  clock = freshDay();
  const a = await mk(owner.userId);
  const slot = a.nextRunAt;
  check(slot === clock + 2 * H, `下一次应是本地 10:00（${new Date(clock + 2 * H).toISOString()}），实际 ${new Date(slot).toISOString()}`);
  clock = slot + 1000;
  const [n1, n2] = await Promise.all([tick({ instanceId: "inst-A" }), tick({ instanceId: "inst-B" })]);
  const n3 = await tick({ instanceId: "inst-A" });
  await settle(env, a.id);
  const n4 = await tick({ instanceId: "inst-B" });
  const runs = await runsOf(a.id);
  const sessRuns = runs[0]?.sessionId ? await repo(E.Runs).find({ where: { sessionId: runs[0].sessionId } }) : [];
  const ns = await notes(owner.userId, "automation", a.id);
  check(runs.length === 1, `运行记录应 1 条，实际 ${runs.length}（认领 ${n1}/${n2}/${n3}/${n4}）`);
  check(runs[0]?.status === "done", `状态应 done，实际 ${runs[0]?.status} ${runs[0]?.note}`);
  check(sessRuns.length === 1, `会话里 Kumi 运行应 1 次，实际 ${sessRuns.length}`);
  check(ns.length === 1 && ns[0].data.status === "done" && ns[0].data.summary, `完成通知应 1 条带摘要，实际 ${JSON.stringify(ns.map((x) => x.data))}`);
  const job = await jobOf(a.id);
  check(job && Number(job.nextRunAt) === slot + DAY, `下一次应排到明天同一时刻，实际 ${job && new Date(Number(job.nextRunAt)).toISOString()}`);
  return verdict({ ids: { automationId: a.id, runId: runs[0]?.runId, sessionId: runs[0]?.sessionId } });
});

await C("T3a 错过补偿：停机跨 3 个点、6 小时内恢复", async () => {
  clock = freshDay();
  const a = await mk(owner.userId);
  const s1 = a.nextRunAt;
  clock = s1 + 3 * DAY + 2 * H; // 第 4 个点之后 2 小时恢复
  await tick();
  await settle(env, a.id);
  const runs = await runsOf(a.id);
  check(runs.length === 1, `应只补 1 次，实际 ${runs.length} 条 ${JSON.stringify(runs.map((r) => [new Date(Number(r.slotAt)).toISOString(), r.status]))}`);
  const r = runs[0];
  check(r && Number(r.slotAt) === s1 + 3 * DAY, `补跑的应是最近一次 ${new Date(s1 + 3 * DAY).toISOString()}，实际 ${r && new Date(Number(r.slotAt)).toISOString()}`);
  check(r && Number(r.missed) === 3, `missed 应 3，实际 ${r?.missed}`);
  const det = await owner.ok(`/automations/${a.id}`);
  const view = det.runs?.[0];
  check(view?.note && /错过/.test(JSON.stringify(view.note)), `运行完成后详情应保留「之前错过的 3 次没有补跑」，实际 note=${JSON.stringify(view?.note)} status=${view?.status}`);
  const ns = await notes(owner.userId, "automation", a.id);
  check(ns.some((n) => /错过/.test(JSON.stringify(n.data))), `通知里应说明错过了 3 次，实际 ${JSON.stringify(ns.map((n) => n.data))}`);
  const job = await jobOf(a.id);
  check(job && Number(job.nextRunAt) === s1 + 4 * DAY, `下一次应排到 ${new Date(s1 + 4 * DAY).toISOString()}，实际 ${job && new Date(Number(job.nextRunAt)).toISOString()}`);
  return verdict({ ids: { automationId: a.id, runRowId: r?.id } });
});

await C("T3b 错过补偿：超过 6 小时只记「错过了」、不补跑", async () => {
  clock = freshDay();
  const a = await mk(owner.userId);
  const s1 = a.nextRunAt;
  clock = s1 + 2 * DAY + 7 * H;
  await tick();
  const runs = await runsOf(a.id);
  check(runs.length === 1 && runs[0].status === "missed" && !runs[0].runId, `应只有 1 条 missed 记录，实际 ${JSON.stringify(runs.map((r) => [r.status, r.missed, r.runId]))}`);
  const ns = await notes(owner.userId, null, a.id);
  check(ns.length > 0, `错过了（今天的没有跑）应通知创建者，实际没有任何通知`);
  const job = await jobOf(a.id);
  check(job && Number(job.nextRunAt) === s1 + 3 * DAY, `下一次应排到明天 ${new Date(s1 + 3 * DAY).toISOString()}，实际 ${job && new Date(Number(job.nextRunAt)).toISOString()}`);
  const list = await owner.ok("/automations");
  const it = list.items.find((x) => x.id === a.id);
  check(it?.last?.status === "missed", `列表最近一次应显示 missed，实际 ${JSON.stringify(it?.last)}`);
  return verdict({ ids: { automationId: a.id } });
});

await C("T4a 创建者降级为查看者", async () => {
  clock = freshDay();
  const m = await newMember(env, "member", "stab-demote");
  const a = await mk(m.userId);
  await owner.ok(`/members/${m.userId}`, "PATCH", { role: "viewer" });
  clock = a.nextRunAt + 1000;
  await tick();
  const runs = await runsOf(a.id);
  const rec = await recOf(a.id);
  check(runs.length === 1 && runs[0].status === "skipped" && !runs[0].runId, `应 skipped 不跑模型，实际 ${JSON.stringify(runs.map((r) => [r.status, r.runId]))}`);
  check(rec.status === "paused" && rec.pausedReason?.code === "viewer", `应 paused/viewer，实际 ${rec.status} ${JSON.stringify(rec.pausedReason)}`);
  const ns = await notes(m.userId, "automation_paused", a.id);
  check(ns.length === 1, `应通知创建者 1 条暂停，实际 ${ns.length}`);
  check(!(await jobOf(a.id)), "暂停后定时任务应删掉");
  // 谁能恢复
  const r1 = await m.api(`/automations/${a.id}/resume`, "POST");
  const r2 = await owner.api(`/automations/${a.id}/resume`, "POST");
  const d2 = await owner.api(`/automations/${a.id}`);
  const det = { viewerResume: r1.status, ownerResume: r2.status, ownerDetail: d2.status, ownerResumeMsg: r2.body?.error ?? r2.body?.message };
  check(r1.status === 409 || r1.status === 403, `查看者自己恢复应被拒，实际 ${r1.status}`);
  // 修复后（产品稳定性审查 I10）：所有者在列表的「需要处理」里看得到（只有元信息），详情是只读元信息视图；
  // 接管是显式操作——直接恢复 409 takeover_required，先 POST /takeover 再恢复（接管前看不到指令）
  const lst = await owner.api(`/automations`);
  const attention = (lst.body?.attention ?? []).some((x) => x.id === a.id);
  check(attention, `所有者的列表「需要处理」里应有这条，实际 ${JSON.stringify(lst.body?.attention ?? null).slice(0, 160)}`);
  check(d2.status === 200 && d2.body?.restricted === true && !d2.body?.instruction, `所有者详情应是只读元信息（restricted、不含指令），实际 ${d2.status} ${JSON.stringify(d2.body).slice(0, 160)}`);
  check(r2.status === 409 && r2.body?.code === "takeover_required", `所有者直接恢复应 409 takeover_required，实际 ${r2.status} ${JSON.stringify(r2.body).slice(0, 120)}`);
  // 角色恢复后创建者自己能恢复
  await owner.ok(`/members/${m.userId}`, "PATCH", { role: "member" });
  const r3 = await m.api(`/automations/${a.id}/resume`, "POST");
  check(r3.status === 200 && r3.body?.status === "active", `角色恢复后创建者恢复应 200 active，实际 ${r3.status} ${JSON.stringify(r3.body)}`);
  return verdict({ ids: { automationId: a.id, member: m.userId }, detail: JSON.stringify(det) });
});

await C("T4b 创建者被移出（资产交接给编辑者）", async () => {
  clock = freshDay();
  const m = await newMember(env, "member", "stab-remove");
  const a = await mk(m.userId);
  const rm = await owner.api(`/members/${m.userId}?transferTo=${editor.userId}`, "DELETE");
  check(rm.status === 200, `移出应 200，实际 ${rm.status} ${JSON.stringify(rm.body)}`);
  const rec = await recOf(a.id);
  check(rec.status === "paused" && rec.pausedReason?.code === "member_left", `移出后应立即暂停 member_left，实际 ${rec.status} ${JSON.stringify(rec.pausedReason)}`);
  clock = a.nextRunAt + 1000;
  await tick();
  const runs = await runsOf(a.id);
  check(runs.length === 0, `暂停后到点不应有运行，实际 ${runs.length}`);
  const ownerN = await notes(owner.userId, "automation_paused", a.id);
  const editorN = await notes(editor.userId, "automation_paused", a.id);
  const editorH = await notes(editor.userId, "handover");
  check(ownerN.length + editorN.length >= 1, `应有人收到暂停通知，实际所有者 ${ownerN.length}、接收人 ${editorN.length}`);
  // 收到通知的人点开（去自动化详情）要能打开
  const ownerOpen = await owner.api(`/automations/${a.id}`);
  const ownerList = await owner.api(`/notifications`);
  const item = ownerList.body?.items?.find((x) => x.assetId === a.id && x.kind === "automation_paused");
  if (ownerN.length) check(ownerOpen.status === 200, `所有者收到「创建者离开、自动化暂停」通知，点开详情应能打开并接管，实际 ${ownerOpen.status}（assetAvailable=${item?.assetAvailable}）`);
  check(editorN.length >= 1, `资产已交接给编辑者（现在的所有者、唯一能恢复的人），暂停通知应发给他，实际 ${editorN.length}（他只收到 handover ${editorH.length} 条）`);
  // 接收人接管恢复
  const r = await editor.api(`/automations/${a.id}/resume`, "POST");
  const rec2 = await recOf(a.id);
  check(r.status === 200 && rec2.createdBy === editor.userId, `接收人恢复 = 接管，应 200 且 createdBy 换成他，实际 ${r.status} ${rec2.createdBy}`);
  return verdict({ ids: { automationId: a.id, removed: m.userId }, detail: `所有者收到 ${ownerN.length}、点开 ${ownerOpen.status}；编辑者收到 ${editorN.length}` });
});

await C("T5 每日额度用尽与次日恢复", async () => {
  clock = freshDay();
  process.env.AUTOMATION_RUNS_PER_DAY = "1";
  try {
    const a = await mk(owner.userId);
    // 本地 08:30 手动运行一次（用掉今天的 1 次）
    clock += 30 * 60_000;
    const run = await owner.api(`/automations/${a.id}/run`, "POST");
    check(run.status === 200, `立即运行应 200，实际 ${run.status} ${JSON.stringify(run.body)}`);
    await settle(env, a.id);
    // 10:00 到点 → 额度用完
    clock = a.nextRunAt + 1000;
    await tick();
    let runs = await runsOf(a.id);
    const sk = runs.find((r) => Number(r.slotAt) === a.nextRunAt);
    check(sk?.status === "skipped" && /次数用完/.test(sk?.note ?? ""), `到点应 skipped（额度用完），实际 ${sk?.status} ${sk?.note}`);
    const ns = await notes(owner.userId, "automation", a.id);
    check(ns.some((n) => n.data.status === "skipped"), `应通知创建者这次没运行，实际 ${JSON.stringify(ns.map((n) => n.data.status))}`);
    // 再手动运行一次：额度用完 → 结果
    const again = await owner.api(`/automations/${a.id}/run`, "POST");
    check(again.status === 200 && again.body?.status === "skipped", `额度用完时立即运行应返回 skipped，实际 ${again.status} ${JSON.stringify(again.body)}`);
    // 第二天到点恢复
    clock = a.nextRunAt + DAY + 1000;
    await tick();
    await settle(env, a.id);
    runs = await runsOf(a.id);
    const d2 = runs.find((r) => Number(r.slotAt) === a.nextRunAt + DAY);
    check(d2?.status === "done", `第二天应正常运行 done，实际 ${d2?.status} ${d2?.note}`);
    const rec = await recOf(a.id);
    check(rec.status === "active" && rec.failures === 0, `额度不算失败，应 active/0，实际 ${rec.status}/${rec.failures}`);
    return verdict({ ids: { automationId: a.id } });
  } finally { delete process.env.AUTOMATION_RUNS_PER_DAY; }
});

await C("T5b 每日额度按工作空间时区的「一天」计", async () => {
  const day = freshDay();
  clock = day - 60 * 60_000; // 本地 07:00
  process.env.AUTOMATION_RUNS_PER_DAY = "1";
  try {
    const a = await mk(owner.userId);
    const r1 = await owner.ok(`/automations/${a.id}/run`, "POST");
    await settle(env, a.id);
    clock = day + 60 * 60_000; // 同一本地日 09:00（UTC 已是第二天）
    const r2 = await owner.ok(`/automations/${a.id}/run`, "POST");
    await settle(env, a.id);
    const runs = await runsOf(a.id);
    const st = runs.map((r) => r.status);
    check(st.filter((x) => x === "done").length === 1, `同一本地日（Asia/Shanghai 07:00 与 09:00）额度 1 次，应只跑 1 次，实际 ${JSON.stringify(st)}（额度按 UTC 日在本地 08:00 重置）`);
    return verdict({ ids: { automationId: a.id } });
  } finally { delete process.env.AUTOMATION_RUNS_PER_DAY; }
});

await C("T6 连续失败 3 次自动暂停并通知", async () => {
  clock = freshDay();
  const a = await mk(owner.userId);
  state.mode = "fail";
  try {
    for (let k = 0; k < 4; k++) {
      clock = a.nextRunAt + k * DAY + 1000;
      await tick();
      await settle(env, a.id);
    }
  } finally { state.mode = "ok"; }
  const runs = await runsOf(a.id);
  const rec = await recOf(a.id);
  check(runs.length === 3 && runs.every((r) => r.status === "failed"), `应 3 条 failed、第 4 天不跑，实际 ${JSON.stringify(runs.map((r) => r.status))}`);
  check(rec.status === "paused" && rec.pausedReason?.code === "failed", `应 paused/failed，实际 ${rec.status} ${JSON.stringify(rec.pausedReason)}`);
  const nf = await notes(owner.userId, "automation", a.id);
  const np = await notes(owner.userId, "automation_paused", a.id);
  check(np.length === 1, `暂停通知应 1 条，实际 ${np.length}`);
  const notesText = nf.map((n) => n.data.note?.message ?? "");
  check(!/\b(error|status|http)\b/i.test(JSON.stringify(nf.map((n) => n.data.note))), `失败原因不应露实现细节：${JSON.stringify(notesText)}`);
  // 第 3 次失败那条说「下次到点会再试」但同时已暂停：前后矛盾
  // 修复后（产品稳定性审查 M12）：触发暂停的第 3 次失败不再单独发「下次到点会再试」，只发一条合并的「已暂停」——失败通知 2 条 + 暂停 1 条。
  // 通知按时间倒序：不能用 nf.at(-1)（那是第 1 次）判断，按 slot 找第 3 次
  const third = nf.filter((n) => n.data?.status === "failed").length;
  check(third === 2, `第 3 次失败应并进「已暂停」通知、不再单发失败通知，实际失败通知 ${third} 条`);
  const pausedText = JSON.stringify(np[0]?.data ?? {});
  check(!/下次到点会再试/.test(pausedText), `暂停通知不应说「下次到点会再试」：${pausedText.slice(0, 160)}`);
  return verdict({ ids: { automationId: a.id }, detail: `失败通知 ${nf.length} 条、暂停 ${np.length} 条` });
});

await C("T7 暂停 / 恢复 / 删除后不再触发", async () => {
  clock = freshDay();
  const a = await mk(owner.userId);
  const p = await owner.api(`/automations/${a.id}/pause`, "POST");
  check(p.status === 200 && p.body.status === "paused", `暂停应 200，实际 ${p.status}`);
  clock = a.nextRunAt + 1000;
  await tick();
  check((await runsOf(a.id)).length === 0, "暂停后到点不应运行");
  // 暂停跨 2 天后恢复：不补跑
  clock = a.nextRunAt + 2 * DAY + 3 * H;
  const r = await owner.api(`/automations/${a.id}/resume`, "POST");
  check(r.status === 200 && r.body.nextAt === a.nextRunAt + 3 * DAY, `恢复后下一次应是明天 ${new Date(a.nextRunAt + 3 * DAY).toISOString()}，实际 ${r.status} ${r.body?.nextAt && new Date(r.body.nextAt).toISOString()}`);
  await tick();
  check((await runsOf(a.id)).length === 0, "恢复后不应补跑暂停期间的");
  clock = a.nextRunAt + 3 * DAY + 1000;
  await tick();
  await settle(env, a.id);
  check((await runsOf(a.id)).length === 1, `恢复后下一次到点应运行 1 次，实际 ${(await runsOf(a.id)).length}`);
  // 删除
  const d = await owner.api(`/automations/${a.id}`, "DELETE");
  check(d.status === 200, `删除应 200，实际 ${d.status}`);
  check(!(await jobOf(a.id)), "删除后定时任务应删掉");
  clock = a.nextRunAt + 4 * DAY + 1000;
  await tick();
  check((await repo(E.AutomationRuns).countBy({ automationId: a.id })) === 0, "删除后运行记录清掉、不再运行");
  const g = await owner.api(`/automations/${a.id}`);
  check(g.status === 404, `删除后详情应 404，实际 ${g.status}`);
  const list = await owner.ok("/notifications?limit=100");
  const ns = list.items.filter((x) => x.assetId === a.id);
  check(ns.length > 0 && ns.every((x) => x.assetAvailable === false), `删除后它的通知应标为不可打开，实际 ${JSON.stringify(ns.map((x) => x.assetAvailable))}`);
  return verdict({ ids: { automationId: a.id } });
});

await C("T8 结束时间 endsAt 与延长后恢复", async () => {
  clock = freshDay();
  const tomorrow = A.ymdInZone(clock + DAY, env.tz);
  const a = await mk(owner.userId, { endsAt: tomorrow });
  for (let k = 0; k < 3; k++) {
    clock = a.nextRunAt + k * DAY + 1000;
    await tick();
    await settle(env, a.id);
  }
  const runs = await runsOf(a.id);
  const rec = await recOf(a.id);
  check(runs.length === 2, `有效期内应跑 2 次（今天、明天），实际 ${runs.length}`);
  check(rec.status === "expired" && !(await jobOf(a.id)), `最后一次后应 expired 且无任务，实际 ${rec.status}`);
  const later = A.ymdInZone(clock + 5 * DAY, env.tz);
  const p = await owner.api(`/automations/${a.id}`, "PATCH", { endsAt: later });
  check(p.status === 200, `延长有效期应 200，实际 ${p.status} ${JSON.stringify(p.body)}`);
  const r = await owner.api(`/automations/${a.id}/resume`, "POST");
  check(r.status === 200 && r.body?.status === "active", `延长有效期后「恢复」应成功（报错文案就是这么指引的），实际 ${r.status} ${JSON.stringify(r.body).slice(0, 160)}；状态 ${(await recOf(a.id)).status}`);
  return verdict({ ids: { automationId: a.id } });
});

await C("T9 立即运行一次（权限、并发、暂停时）", async () => {
  clock = freshDay();
  const a = await mk(owner.userId, { recipients: ["me", viewer.user?.email ?? "wangzhuguan@kumi-gate.test"], saveToLibrary: true });
  state.reply = "结论：昨天 ROAS 2.3。\n\n依据：花费 1 万。";
  const v = await viewer.api(`/automations/${a.id}/run`, "POST");
  check([403, 404].includes(v.status), `收件人（查看者）立即运行应被拒，实际 ${v.status}`);
  const r1 = await owner.api(`/automations/${a.id}/run`, "POST");
  const r2 = await owner.api(`/automations/${a.id}/run`, "POST");
  check(r1.status === 200, `立即运行应 200，实际 ${r1.status} ${JSON.stringify(r1.body)}`);
  check(r2.status === 409, `上一次还在跑时再运行应 409，实际 ${r2.status} ${JSON.stringify(r2.body).slice(0, 100)}`);
  await settle(env, a.id);
  const runs = await runsOf(a.id);
  check(runs.length === 1 && runs[0].status === "done" && Number(runs[0].manual) === 1, `应 1 条手动 done，实际 ${JSON.stringify(runs.map((r) => [r.status, r.manual]))}`);
  const vn = await notes(viewer.userId, "automation", a.id);
  check(vn.length === 1 && !vn[0].data.sessionId && vn[0].data.reportId, `收件人应收到 1 条带报告、不带会话的通知，实际 ${JSON.stringify(vn.map((n) => n.data))}`);
  // 收件人点开：自动化详情、报告
  const vd = await viewer.api(`/automations/${a.id}`);
  check(vd.status === 200, `收件人点开自动化详情应 200，实际 ${vd.status}`);
  if (vn[0]?.data.reportId) {
    const rep = await viewer.api(`/assets/${vn[0].data.reportId}`);
    check(rep.status === 200, `收件人打开报告应 200，实际 ${rep.status}`);
  }
  const on = await notes(owner.userId, "automation", a.id);
  if (on[0]?.data.sessionId) {
    const s = await owner.api(`/sessions/${on[0].data.sessionId}`);
    check(s.status === 200, `创建者打开运行会话应 200，实际 ${s.status}`);
  }
  // 暂停时立即运行
  await owner.ok(`/automations/${a.id}/pause`, "POST");
  const r3 = await owner.api(`/automations/${a.id}/run`, "POST");
  check(r3.status === 409, `暂停时立即运行应 409，实际 ${r3.status}`);
  return verdict({ ids: { automationId: a.id, runId: runs[0]?.runId, sessionId: runs[0]?.sessionId } });
});

// ============================================================ 2. 按条件（本体自动规则）

const R2 = await env.imp("server/ontology/rules.ts");
const { loadRuntime } = await env.imp("server/ontology/runtime.ts");
const { updateObject } = await env.imp("server/ontology/objects.ts");
const CORE = "ontology_0e3ad8a6ac9e46c8a238173548fe44a2";
const sys = { workspaceId: WS, userId: "system", role: "owner", system: true };
const ownerCtx = await ctxOf(owner.userId);
const events = await repo(E.OntoObjects).find({ where: { workspaceId: WS, ontologyId: CORE, type: "store_event" }, order: { key: "ASC" }, take: 3 });
const costOf = (o) => Number(JSON.parse(o.value).cost);
async function setCost(oid, cost) {
  const rt = await loadRuntime(ownerCtx, { ids: [CORE] });
  const cur = await repo(E.OntoObjects).findOne({ where: { id: oid } });
  await updateObject(ownerCtx, rt, oid, { cost }, { expectedVersion: Number(cur.version) });
}
const ruleRuns = async (id) => (await repo(E.OntoRuleRuns).find({ where: { ruleId: id }, order: { at: "ASC", id: "ASC" } })).map((r) => ({ ...r, fired: JSON.parse(r.fired) }));
const checkAt = async (at, ruleId) => { clock = at; await repo(E.OntoRules).update({ id: ruleId }, { nextCheckAt: at }); return R2.checkDueRules(sys, CORE, at); };
const ruleCreated = [];
async function mkRule(draftWhere, o = {}) {
  // 对话里建规则的做法：建的时候按当下数据记基线（rule-tools.ts create_rule）
  const rt = await loadRuntime(ownerCtx, { ids: [CORE] });
  const when = { type: "store_event", where: draftWhere };
  const hits = await R2.computeHits(ownerCtx, rt, { when, ontologyId: CORE, createdBy: owner.userId, lastCheckAt: null }, env.tz, clock).catch((e) => { throw new Error("试算失败 " + e.message); });
  const r = await R2.createRule(ownerCtx, CORE, { title: "稳定性 · 门店活动花费过高 " + Math.random().toString(36).slice(2, 5), when, then: [{ notify: ["creator"] }], ...o }, { mode: "tool", baseline: [...hits.oids], now: clock });
  ruleCreated.push(r.id);
  return { r, baseline: [...hits.oids] };
}
async function ruleCleanup(orig) {
  for (const id of ruleCreated.splice(0)) await R2.deleteRule(ownerCtx, id).catch(() => undefined);
  for (const [oid, c] of orig) await setCost(oid, c).catch(() => undefined);
  await repo(E.ScheduledJobs).update({ workspaceId: WS, kind: R2.RULES_JOB, key: CORE }, { nextRunAt: FAR }).catch(() => undefined);
  await repo(E.Notifications).update({ workspaceId: WS, userId: owner.userId, kind: "ontology_rule" }, { readAt: Date.now() });
}
const CR = async (name, fn) => {
  if (!want(name)) return;
  await runCase(MOD, name, 3, async (i) => {
    const orig = events.map((o) => [o.id, costOf(o)]);
    try { return await fn(i); } finally { fails.length = 0; await ruleCleanup(orig); }
  }, FILE);
};
log("规则用的门店活动", events.map((o) => [o.id, costOf(o)]));

await CR("C1 建好后立刻按当下记基线、不补发；之后新进入的提醒", async () => {
  clock = freshDay() + 30 * 60_000;
  const [e1, e2] = events;
  await setCost(e1.id, 99999);
  const { r, baseline } = await mkRule("cost > 50000");
  check(baseline.includes(e1.id), `建的时候 e1 已符合，应记进基线，实际 ${JSON.stringify(baseline)}`);
  check(r.nextCheckAt === clock + 30 * 60_000, `下一次检查应是今天 09:00（本地），实际 ${new Date(r.nextCheckAt).toISOString()}`);
  check((await notes(owner.userId, "ontology_rule")).filter((n) => !n.readAt && n.data.ruleId === r.id).length === 0, "建的时候不应发通知");
  // 立刻检查一次（自动化页按钮）
  const now = await owner.api(`/automations/${r.id}/run`, "POST");
  check(now.status === 200, `立刻检查一次应 200，实际 ${now.status} ${JSON.stringify(now.body)}`);
  const c1 = await R2.checkDueRules(sys, CORE, clock);
  let mine = (await notes(owner.userId, "ontology_rule")).filter((n) => n.data.ruleId === r.id);
  check(c1.fired === 0 && mine.length === 0, `第一次检查：已在基线里的不应提醒，实际 fired ${c1.fired}、通知 ${mine.length}`);
  await setCost(e2.id, 88888);
  const c2 = await checkAt(clock + DAY, r.id);
  mine = (await notes(owner.userId, "ontology_rule")).filter((n) => n.data.ruleId === r.id);
  check(c2.fired === 1 && mine.length === 1 && mine[0].data.items?.[0]?.oid === e2.id, `新进入的 e2 应提醒 1 次，实际 fired ${c2.fired}、通知 ${JSON.stringify(mine.map((n) => n.data.items))}`);
  return verdict({ ids: { ruleId: r.id } });
});

await CR("C2 未命中静默；邮件未配置时只发站内", async () => {
  clock = freshDay() + 30 * 60_000;
  const { r } = await mkRule("cost > 9000000");
  const before = await repo(E.Notifications).countBy({ workspaceId: WS });
  for (let k = 0; k < 3; k++) await checkAt(clock + (k + 1) * DAY, r.id);
  const after = await repo(E.Notifications).countBy({ workspaceId: WS });
  const runs = await ruleRuns(r.id);
  check(after === before, `未命中不应产生任何通知，实际多了 ${after - before}`);
  check(runs.length === 3 && runs.every((x) => x.status === "ok" && x.fired.count === 0), `应 3 次 ok/0，实际 ${JSON.stringify(runs.map((x) => [x.status, x.fired.count]))}`);
  const boot = await owner.ok("/bootstrap");
  check(!("ruleMail" in (boot.workspace ?? {})) && !("ruleMail" in boot), `邮件未配置时不应出现「自动规则邮件」开关`);
  return verdict({ ids: { ruleId: r.id } });
});

await CR("C3 暂停与恢复：恢复后不对暂停期间补发一堆", async () => {
  clock = freshDay() + 30 * 60_000;
  const [e1, e2, e3] = events;
  const { r } = await mkRule("cost > 50000");
  await checkAt(clock + 30 * 60_000, r.id);
  const p = await owner.api(`/automations/${r.id}/pause`, "POST");
  check(p.status === 200 && p.body.status === "paused", `暂停应 200，实际 ${p.status}`);
  // 暂停期间：e1 进入、e2 进入后又离开；跨 3 个检查点
  await setCost(e1.id, 77777);
  await R2.checkDueRules(sys, CORE, (clock += DAY));
  await setCost(e2.id, 66666);
  await R2.checkDueRules(sys, CORE, (clock += DAY));
  await setCost(e2.id, 1);
  await R2.checkDueRules(sys, CORE, (clock += DAY));
  let mine = (await notes(owner.userId, "ontology_rule")).filter((n) => n.data.ruleId === r.id);
  check(mine.length === 0, `暂停期间不应提醒，实际 ${mine.length}`);
  const pausedRuns = (await ruleRuns(r.id)).filter((x) => x.status === "paused").length;
  check(pausedRuns >= 1, `暂停期间到点应记「已暂停」，实际 ${pausedRuns}`);
  const res = await owner.api(`/automations/${r.id}/resume`, "POST");
  check(res.status === 200 && res.body.nextAt > clock, `恢复应 200、下一次在之后，实际 ${res.status} ${res.body?.nextAt}`);
  await setCost(e3.id, 55555);
  await checkAt(clock + DAY, r.id);
  mine = (await notes(owner.userId, "ontology_rule")).filter((n) => n.data.ruleId === r.id);
  const oids = mine.flatMap((n) => n.data.items.map((x) => x.oid));
  check(mine.length === 1 && oids.includes(e1.id) && oids.includes(e3.id) && !oids.includes(e2.id), `恢复后应 1 条通知（当下仍符合的 e1、e3，不含暂停期间进出过的 e2），实际 ${mine.length} 条 ${JSON.stringify(oids)}`);
  return verdict({ ids: { ruleId: r.id }, detail: `暂停期记录 ${pausedRuns}` });
});

await CR("C4 重复命中合并（同规则 1 小时内未读合并；已读后另起）", async () => {
  clock = freshDay() + 30 * 60_000;
  const [e1, e2, e3] = events;
  const { r } = await mkRule("cost > 50000", { check: "daily@09:00" });
  await setCost(e1.id, 70000);
  await checkAt(clock + 30 * 60_000, r.id);
  await setCost(e2.id, 70000);
  await checkAt(clock + DAY, r.id); // 墙上时间仍在 1 小时内
  let mine = (await notes(owner.userId, "ontology_rule")).filter((n) => n.data.ruleId === r.id);
  check(mine.length === 1 && mine[0].data.count === 2, `两次命中应合并成 1 条 count=2，实际 ${mine.length} 条 ${JSON.stringify(mine.map((n) => n.data.count))}`);
  const unread1 = (await owner.ok("/notifications/unread-count")).count;
  await owner.ok("/notifications/read", "POST", { ids: mine.map((n) => n.id) });
  await setCost(e3.id, 70000);
  await checkAt(clock + DAY, r.id);
  mine = (await notes(owner.userId, "ontology_rule")).filter((n) => n.data.ruleId === r.id);
  check(mine.length === 2, `已读后再命中应另起 1 条，实际 ${mine.length}`);
  // 同一对象 24 小时内离开再进入：防抖
  await setCost(e3.id, 1);
  await checkAt(clock + H, r.id);
  await setCost(e3.id, 70000);
  await checkAt(clock + H, r.id);
  const runs = await ruleRuns(r.id);
  check(runs.at(-1).fired.debounced === 1, `24 小时内离开再进入应防抖，实际 ${JSON.stringify(runs.at(-1).fired)}`);
  return verdict({ ids: { ruleId: r.id }, detail: `未读 ${unread1}` });
});

await CR("C5 列表里按条件自动化的「条件」句子", async () => {
  clock = freshDay() + 30 * 60_000;
  const { r } = await mkRule("cost > 50000");
  const list = await owner.ok("/automations");
  const it = list.items.find((x) => x.id === r.id);
  const det = await owner.ok(`/automations/${r.id}`);
  check(it && !/^\d{2}\s/.test(it.description), `条件句子开头被截坏：「${it?.description}」`);
  check(!/^\d{2}\s/.test(det.description), `详情条件被截坏：「${det.description}」`);
  return verdict({ ids: { ruleId: r.id }, detail: it?.description });
});

// ============================================================ 3. 通知

const kindsSeen = new Map();
await C("N1 各类型通知生成", async () => {
  clock = freshDay();
  const errs = [];
  const m = await newMember(env, "member", "stab-notify");
  // role
  await owner.ok(`/members/${m.userId}`, "PATCH", { role: "editor" });
  // share
  const art = await owner.ok("/assets/folders", "POST", { name: "稳定性 · 分享测试" });
  await owner.ok(`/assets/${art.id}/sharing`, "PUT", { grants: [{ userId: m.userId, permission: "view" }] });
  // 再分享一次同样的权限：不应重复
  await owner.ok(`/assets/${art.id}/sharing`, "PUT", { grants: [{ userId: m.userId, permission: "view" }] });
  // transfer
  const art2 = await owner.ok("/assets/folders", "POST", { name: "稳定性 · 转让测试" });
  const tr = await owner.api(`/assets/${art2.id}/transfer`, "POST", { toUserId: m.userId });
  if (tr.status !== 200) errs.push(`转让 → ${tr.status} ${JSON.stringify(tr.body).slice(0, 100)}`);
  // setup_request（成员请所有者设置系统集成）
  const intg = Object.values((await import("./plib.mjs")).seed().integrations)[0];
  const sr = await m.api(`/integrations/${intg}/setup-request`, "POST");
  // automation / automation_paused（给成员建一个，立即运行、再暂停）
  const a = await mk(m.userId);
  await m.ok(`/automations/${a.id}/run`, "POST");
  await settle(env, a.id);
  const got = await notes(m.userId);
  const kinds = new Set(got.map((n) => n.kind));
  const ownerKinds = new Set((await notes(owner.userId)).filter((n) => n.createdAt >= 0 && n.actorId === m.userId).map((n) => n.kind));
  for (const k of ["role", "share", "transfer", "automation"]) if (!kinds.has(k)) errs.push(`成员没收到 ${k}`);
  if (sr.status === 200 && sr.body?.sent > 0 && !ownerKinds.has("setup_request")) errs.push("所有者没收到 setup_request");
  const shares = got.filter((n) => n.kind === "share" && n.assetId === art.id);
  if (shares.length !== 1) errs.push(`同样权限再分享一次不应重复通知，实际 ${shares.length} 条`);
  // 邀请：新成员接受邀请后，邀请人（所有者）有没有通知
  const invN = (await notes(owner.userId)).filter((n) => n.actorId === m.userId && !["setup_request"].includes(n.kind));
  for (const n of got) kindsSeen.set(n.kind, (kindsSeen.get(n.kind) ?? 0) + 1);
  // 清理
  await owner.api(`/assets/${art.id}`, "DELETE");
  return { ok: !errs.length, detail: (errs.join("；") || "") + ` | 收到 ${[...kinds].join(",")}；setup-request ${sr.status} sent=${sr.body?.sent}；接受邀请后所有者收到 ${invN.length} 条（没有「邀请已接受」类型）`, ids: { member: m.userId, automationId: a.id } };
});

await C("N2 未读计数：列表、标已读、全部已读、成员互不影响、不能动别人的", async () => {
  clock = freshDay();
  const a = await newMember(env, "member", "stab-unread-a");
  const b = await newMember(env, "member", "stab-unread-b");
  const art = await owner.ok("/assets/folders", "POST", { name: "稳定性 · 未读" });
  const art2 = await owner.ok("/assets/folders", "POST", { name: "稳定性 · 未读 2" });
  const art3 = await owner.ok("/assets/folders", "POST", { name: "稳定性 · 未读 3" });
  for (const x of [art, art2, art3]) await owner.ok(`/assets/${x.id}/sharing`, "PUT", { grants: [{ userId: a.userId, permission: "view" }, { userId: b.userId, permission: "view" }] });
  const cA0 = (await a.ok("/notifications/unread-count")).count;
  const cB0 = (await b.ok("/notifications/unread-count")).count;
  check(cA0 === 3 && cB0 === 3, `各 3 条未读，实际 A ${cA0} B ${cB0}`);
  const la = await a.ok("/notifications");
  const lb = await b.ok("/notifications");
  check(la.items.length === 3 && la.items.every((x) => !x.read), `A 列表 3 条未读，实际 ${la.items.length}`);
  // B 试图标 A 的
  const cross = await b.ok("/notifications/read", "POST", { ids: [la.items[0].id] });
  check(cross.updated === 0, `不能标别人的通知，实际 updated ${cross.updated}`);
  const one = await a.ok("/notifications/read", "POST", { ids: [la.items[0].id] });
  check(one.updated === 1 && (await a.ok("/notifications/unread-count")).count === 2, `A 标 1 条后应剩 2`);
  check((await b.ok("/notifications/unread-count")).count === 3, `B 不受影响应仍 3`);
  const again = await a.ok("/notifications/read", "POST", { ids: [la.items[0].id] });
  check(again.updated === 0, "重复标已读应 0");
  const all = await a.ok("/notifications/read", "POST", {});
  check(all.updated === 2 && (await a.ok("/notifications/unread-count")).count === 0, `全部已读后应 0，实际 updated ${all.updated}`);
  check((await b.ok("/notifications/unread-count")).count === 3, `A 全部已读不影响 B`);
  const la2 = await a.ok("/notifications");
  check(la2.items.every((x) => x.read), "列表里都应是已读");
  // 翻页
  const p1 = await b.ok("/notifications?limit=2");
  const p2 = await b.ok(`/notifications?limit=2&cursor=${p1.nextCursor}`);
  check(p1.items.length === 2 && p2.items.length === 1 && !p2.nextCursor && !p2.items.some((x) => p1.items.some((y) => y.id === x.id)), `翻页 2+1 不重复，实际 ${p1.items.length}+${p2.items.length}`);
  const badCur = await b.api("/notifications?cursor=xxx");
  check(badCur.status === 400, `坏游标应 400，实际 ${badCur.status}`);
  // 切到别的工作空间头：看不到这里的
  const other = await b.api("/notifications/unread-count", "GET", undefined, { headers: { "x-workspace-id": "ws_not_mine" } });
  check(other.status !== 200 || other.body.count === 0, `别的工作空间头不应读到这里的计数，实际 ${other.status} ${JSON.stringify(other.body)}`);
  for (const x of [art, art2, art3]) await owner.api(`/assets/${x.id}`, "DELETE");
  return verdict({ ids: { a: a.userId, b: b.userId } });
});

await C("N3 点击去处：对象存在且有权限；删除后不可打开", async () => {
  clock = freshDay();
  const m = await newMember(env, "member", "stab-click");
  const art = await owner.ok("/assets/folders", "POST", { name: "稳定性 · 点击" });
  await owner.ok(`/assets/${art.id}/sharing`, "PUT", { grants: [{ userId: m.userId, permission: "view" }] });
  const a = await mk(m.userId);
  await m.ok(`/automations/${a.id}/run`, "POST");
  await settle(env, a.id);
  const list = await m.ok("/notifications?limit=100");
  const errs = [];
  for (const n of list.items) {
    if (!n.assetId || !n.assetAvailable) continue;
    const path = n.kind === "automation" || n.kind === "automation_paused" ? `/automations/${n.assetId}` : `/assets/${n.assetId}`;
    const r = await m.api(path);
    if (r.status !== 200) errs.push(`${n.kind} → ${path} ${r.status}`);
    if (n.data.sessionId) { const s = await m.api(`/sessions/${n.data.sessionId}`); if (s.status !== 200) errs.push(`${n.kind} 会话 ${s.status}`); }
  }
  // 撤销分享后：通知仍标 assetAvailable=true，但点开 403/404
  await owner.ok(`/assets/${art.id}/sharing`, "PUT", { grants: [] });
  const l2 = await m.ok("/notifications?limit=100");
  const sh = l2.items.find((x) => x.assetId === art.id);
  const open = await m.api(`/assets/${art.id}`);
  if (sh?.assetAvailable && open.status !== 200) errs.push(`撤销分享后通知仍可点（assetAvailable=true），点开 ${open.status}——界面会跳到打不开的页面`);
  // 删除后
  await owner.api(`/assets/${art.id}`, "DELETE");
  await m.api(`/automations/${a.id}`, "DELETE");
  const l3 = await m.ok("/notifications?limit=100");
  for (const x of l3.items.filter((x) => x.assetId === art.id || x.assetId === a.id)) if (x.assetAvailable) errs.push(`删除后 ${x.kind} 仍 assetAvailable=true`);
  return { ok: !errs.length, detail: errs.join("；"), ids: { member: m.userId, automationId: a.id, assetId: art.id } };
});

await CR("N4 规则通知：命中通知点开、创建者被移出后的暂停通知与接管", async () => {
  clock = freshDay() + 30 * 60_000;
  const m = await newMember(env, "member", "stab-rule");
  const mctx = await ctxOf(m.userId);
  const rt = await loadRuntime(mctx, { ids: [CORE] });
  let r;
  try {
    r = await R2.createRule(mctx, CORE, { title: "稳定性 · 成员的规则", when: { type: "store_event", where: "cost > 50000" }, then: [{ notify: ["creator"] }] }, { mode: "tool", baseline: [], now: clock });
  } catch (e) { return { ok: false, detail: "成员建只提醒自己的规则失败：" + e.message }; }
  ruleCreated.push(r.id);
  await setCost(events[0].id, 60000);
  await checkAt(clock + 30 * 60_000, r.id); // 基线
  await setCost(events[1].id, 60000);
  await checkAt(clock + DAY, r.id);
  const mn = await m.ok("/notifications?limit=50");
  const hit = mn.items.find((x) => x.kind === "ontology_rule" && x.data.ruleId === r.id);
  check(!!hit, "成员应收到规则提醒");
  if (hit) {
    check(hit.assetAvailable, "提醒应可点");
    const o = await m.api(`/ontology/${hit.assetId}/rules`);
    check(o.status === 200, `成员点开（本体概览的自动规则抽屉）应 200，实际 ${o.status}`);
    const d = await m.api(`/automations/${r.id}`);
    check(d.status === 200, `成员打开这条自动化详情应 200，实际 ${d.status}`);
  }
  const rm = await owner.api(`/members/${m.userId}?transferTo=${editor.userId}`, "DELETE");
  check(rm.status === 200, `移出应 200，实际 ${rm.status} ${JSON.stringify(rm.body).slice(0, 120)}`);
  const rr = await repo(E.OntoRules).findOne({ where: { id: r.id } });
  check(rr.status === "paused", `创建者离开后规则应暂停，实际 ${rr.status}`);
  const on = (await owner.ok("/notifications?limit=100")).items.filter((x) => x.kind === "ontology_rule_paused" && x.data.ruleId === r.id);
  check(on.length === 1, `本体所有者应收到 1 条规则暂停通知，实际 ${on.length}`);
  if (on[0]) {
    const o = await owner.api(`/ontology/${on[0].assetId}/rules`);
    check(o.status === 200, `所有者点开应 200，实际 ${o.status}`);
  }
  const tk = await owner.api(`/ontology/rules/${r.id}/takeover`, "POST");
  check(tk.status === 200 || tk.status === 201, `所有者接管应成功，实际 ${tk.status} ${JSON.stringify(tk.body).slice(0, 120)}`);
  if (tk.body?.id && tk.body.id !== r.id) ruleCreated.push(tk.body.id);
  return verdict({ ids: { ruleId: r.id, member: m.userId } });
});

await cleanup();
log("通知类型统计", JSON.stringify([...kindsSeen]));
log("假模型请求数", env.model.bodies?.length);
await env.close();
process.exit(0);
