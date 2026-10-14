// 在对话里新建自动化（server/automations/tools.ts、shared/automation-intent.ts、server/engine/intent-hints.ts）：
// - 意图（中英日）：「每周一 10 点把复盘发给我」→ 按时间；「低于 1 就提醒我」→ 按条件；问「自动化是什么」、问数不进；
// - 提示：按时间的消息前加一句让 Kumi 第一步调 create_automation；
// - create_automation 一律出确认卡（时间、每次做什么、发给谁、会不会改投放），确认后才建；卡上可以改时间；参数不对不出卡、原因交给模型；
// - 自动化自己的会话（无人值守）里没有建自动化的工具。sqlite / pg 都跑。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { automationIntent } from "../shared/automation-intent.ts";

const CASES: { text: string; want: "schedule" | "condition" | null }[] = [
  // 中文
  { text: "每周一 10 点把上周投放复盘发给我", want: "schedule" },
  { text: "每天早上 9 点帮我出一份昨天的投放日报", want: "schedule" },
  { text: "每个月 1 号帮我汇总上个月各渠道的花费", want: "schedule" },
  { text: "工作日每天下午 6 点发我今天的花费", want: "schedule" },
  { text: "每天 9 点盯 Meta，ROAS 连续 2 天低于 1 就提醒我", want: "condition" },
  { text: "预算花到 90% 时告诉我", want: "condition" },
  { text: "有新的差评的时候通知负责人", want: "condition" },
  { text: "自动化是什么", want: null },
  { text: "怎么设置每天的提醒？", want: null },
  { text: "看一下每天的花费", want: null },
  { text: "每天的 ROAS 怎么样", want: null },
  { text: "上周 ROAS 最差的 3 个活动", want: null },
  { text: "提醒我一下明天开会", want: null },
  // English
  { text: "Send me a recap of last week's ads every Monday at 10am", want: "schedule" },
  { text: "Every morning, email the team yesterday's spend by channel", want: "schedule" },
  { text: "Alert me when ROAS drops below 1", want: "condition" },
  { text: "Let me know if daily spend goes over 5000", want: "condition" },
  { text: "What is an automation?", want: null },
  { text: "Show me daily spend for last week", want: null },
  { text: "How do I set up a weekly report?", want: null },
  // 日本語
  { text: "毎週月曜10時に先週の広告レポートを送って", want: "schedule" },
  { text: "毎朝9時に昨日の広告費をまとめて", want: "schedule" },
  { text: "ROASが1を下回ったら知らせて", want: "condition" },
  { text: "自動化とは何ですか", want: null },
  { text: "先週のROASが一番低いキャンペーンは？", want: null },
];

test("意图（中英日）：按时间 / 按条件 / 不进（问问题、问数、只说了提醒）", () => {
  for (const c of CASES) assert.equal(automationIntent(c.text), c.want, c.text);
});

await setupTestDb("automations-tools");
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
const { Automations, AutomationRuns, Memberships } = await import("../server/db/entities.ts");
const sched = await import("../server/engine/scheduler.ts");
const { runHooksSettled } = await import("../server/engine/run-hooks.ts");

const ws = app.workspace;
const me = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const pr = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "auto-t", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(pr.status, 201, pr.text);
const kumiTurn = (i: ScriptInput) => /你是 Kumi/.test(i.system);
let script: (i: ScriptInput) => ReturnType<Parameters<typeof model.setScript>[1]> = () => ({ text: "好" });
model.setScript("auto-t", (i) => (kumiTurn(i) ? script(i) : { text: "会话" }));
let clock = Date.parse("2026-10-14T02:00:00Z");
sched._setSchedulerClock(() => clock);

async function start(input: string) {
  const sid = (await app.request("/sessions", "POST", {})).body.id;
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  return { sessionId: sid as string, runId: r.body.runId as string };
}
const waiting = (runId: string) => app.waitRun(runId, (r) => r.status !== "running");
const ARGS = { title: "周一投放复盘", instruction: "算上周（周一到周日）各渠道的花费、ROAS 与环比，列出最好和最差的 3 个活动，给出下周预算建议", schedule: { freq: "weekly", days: [1], time: "10:00" }, recipients: ["me"], save_to_library: true, writes: false };
const allText = (i: ScriptInput) => JSON.stringify(i.messages);

test("「每周一 10 点把上周投放复盘发给我」：提示让 Kumi 第一步调 create_automation；确认卡写清时间、每次做什么、发给谁、会不会改投放；允许后才建", async () => {
  let tools: string[] = [];
  let hinted = false;
  script = (i) => {
    if (!i.toolResults.length) {
      tools = i.tools;
      hinted = /第一步就调用 create_automation/.test(allText(i));
      return { calls: [{ id: "c_auto", name: "create_automation", args: ARGS }] };
    }
    return { text: "建好了：每周一 10:00 运行，结果发给你。" };
  };
  const { runId } = await start("每周一 10 点把上周投放复盘发给我");
  const w = await waiting(runId);
  assert.equal(w.status, "awaiting_approval", w.error);
  assert.ok(tools.includes("create_automation") && tools.includes("update_automation"), tools.join(","));
  assert.ok(hinted, "消息前有建自动化的提示");
  assert.equal(await repo(Automations).countBy({ workspaceId: ws }), 0, "确认前不建");
  const act = w.actions[0];
  assert.equal(act.tool ?? act.name, act.tool ? "create_automation" : "新建自动化");
  assert.equal(act.preview.component, "automation");
  const d = act.preview.data;
  assert.equal(d.op, "create");
  assert.equal(d.title, "周一投放复盘");
  assert.deepEqual(d.schedule, { freq: "weekly", days: [1], time: "10:00" });
  assert.equal(d.timezone, "UTC");
  assert.equal(d.next, Date.parse("2026-10-19T10:00:00Z"));
  assert.deepEqual(d.recipients.map((r: any) => [r.id, r.me]), [[me, true]]);
  assert.equal(d.saveToLibrary, true);
  assert.equal(d.writes, false);
  assert.deepEqual(act.preview.editable, ["/title", "/instruction", "/schedule/time", "/save_to_library"]);
  // 一律要人确认：Solo、免确认名单都不放行（alwaysAsk）
  const ev = await app.request(`/runs/${runId}`);
  assert.equal(ev.status, 200);
  // 在卡上把时间改成 11:00 再允许
  const r = await app.request(`/actions/${act.id}/decision`, "POST", { approved: true, args: { ...ARGS, schedule: { ...ARGS.schedule, time: "11:00" } } });
  assert.equal(r.status, 200, r.text);
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  const rows = await repo(Automations).find({ where: { workspaceId: ws } });
  assert.equal(rows.length, 1);
  assert.deepEqual(JSON.parse(rows[0].schedule), { freq: "weekly", days: [1], time: "11:00" });
  assert.equal(Number(rows[0].nextRunAt), Date.parse("2026-10-19T11:00:00Z"));
  assert.equal(rows[0].saveToLibrary, 1);
});

test("拒绝：不建；参数不对（收件人找不到）不出卡，原因交给模型", async () => {
  const before = await repo(Automations).countBy({ workspaceId: ws });
  script = (i) => (!i.toolResults.length ? { calls: [{ id: "c1", name: "create_automation", args: { ...ARGS, title: "每日日报" } }] } : { text: "好的，不建了。" });
  let { runId } = await start("每天早上 9 点帮我出一份昨天的投放日报");
  let w = await waiting(runId);
  await app.request(`/actions/${w.actions[0].id}/decision`, "POST", { approved: false, reason: "先不用" });
  await app.waitRun(runId);
  assert.equal(await repo(Automations).countBy({ workspaceId: ws }), before);
  let refusal = "";
  script = (i) => {
    if (!i.toolResults.length) return { calls: [{ id: "c2", name: "create_automation", args: { ...ARGS, recipients: ["不存在的人"] } }] };
    refusal = i.toolResults[0].content;
    return { text: "收件人找不到，换一个？" };
  };
  ({ runId } = await start("每周一 10 点把上周投放复盘发给王经理"));
  w = await app.waitRun(runId);
  assert.equal(w.status, "completed");
  assert.equal(w.actions.filter((a: any) => a.status === "awaiting_approval").length, 0, "不出卡");
  assert.match(refusal, /找不到这些收件人/);
});

test("问「自动化是什么」不加提示、不调工具", async () => {
  let text = "";
  script = (i) => {
    text = allText(i);
    return { text: "自动化是让 Kumi 按时间或条件替你做事。" };
  };
  const { runId } = await start("自动化是什么");
  await app.waitRun(runId);
  assert.doesNotMatch(text, /第一步就调用 create_automation|第一步就调用 create_rule/);
});

test("自动化自己的会话（无人值守）里没有建 / 改自动化的工具，也不加意图提示", async () => {
  clock = Date.parse("2026-10-14T02:00:00Z");
  const a = await S.createAutomation({ workspaceId: ws, userId: me, role: "owner" }, { title: "每天提醒", instruction: "每天 9 点帮我出一份昨天的日报", schedule: { freq: "daily", time: "09:00" } }, { now: clock });
  let tools: string[] = [];
  let text = "";
  script = (i) => {
    tools = i.tools;
    text = allText(i);
    return { text: "结论：好。" };
  };
  clock = Date.parse("2026-10-14T09:00:00Z");
  await sched._tickSchedulerOnce(clock);
  const row = (await repo(AutomationRuns).findOne({ where: { automationId: a.id } }))!;
  await app.waitRun(row.runId!);
  await runHooksSettled();
  assert.ok(tools.length > 0);
  assert.ok(!tools.includes("create_automation") && !tools.includes("update_automation"), tools.join(","));
  assert.doesNotMatch(text, /第一步就调用 create_automation/);
  await S.deleteAutomation({ workspaceId: ws, userId: me, role: "owner" }, a.id);
});

test("提示词同步：Kumi 的系统提示词写了按时间用 create_automation、按条件用 create_rule、只是问的不建", async () => {
  const { KUMI_PROMPT } = await import("../server/engine/kumi.ts");
  assert.match(KUMI_PROMPT, /create_automation 起草/);
  assert.match(KUMI_PROMPT, /条件满足才提醒的（「…低于 1 就提醒我」）用 create_rule/);
  assert.match(KUMI_PROMPT, /只是问自动化是什么/);
});
