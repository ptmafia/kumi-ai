/**
 * 第五轮真实模型走查（deepseek-flash，2026-10-09，/tmp/kumi-real-model-walk/r5-*）的服务端修正：
 *   1. 说要提问却没调 ask_user：运行结束前补一轮隐藏的提醒（每次运行最多一次，runs.guard.askNudged、run_notice「已提醒提问…」）；
 *      没有能回答的人（Solo、评估、关了交互卡片）不补；
 *   2. 第一句又是英文：系统提示词最前面加用户语言写的「回复语言」规则，技能目录的框架文字换成用户的语言；末尾的提醒照旧；
 *   3. 日期默认成了去年：系统提示词里写今天的日期与用户的时区（x-time-zone，没有时用服务器时区），按用户的语言写；
 *   4. 收尾提醒要求如实说明实际执行了几次、复用了几次；
 *   9. 计算器结果去掉浮点尾巴。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns, eventsOfRun, findRow, updateRows } from "./helpers/db.ts";
import { startApp, startScriptedModel, stripReminder, type ScriptInput } from "./helpers/scripted-model.ts";
import { LANGUAGE_REMINDERS, LANGUAGE_RULES, todaySection } from "../server/engine/language-reminder.ts";
import { ASK_REMINDERS, LOOP_REMINDERS, NOTICE_ASK, guardNotices } from "../shared/run-guard.ts";
import { SKILL_DIRECTORY_FRAME } from "../server/engine/skills-resources.ts";

await setupTestDb("real-model-r5");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

const { saysWillAsk } = await import("../server/engine/loop-guard.ts");
const { executeBuiltin } = await import("../server/runtime.ts");

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
let script: (i: ScriptInput) => any = () => ({ text: "好" });
// 自动起会话名的请求不带工具：直接给个名字
model.setScript("r5-model", (i) => (i.tools.length ? script(i) : { text: "会话" }));
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "r5-model", contextWindow: 32000, maxRetries: 0 }, "k");
const agentOf = async (name: string, extra: Record<string, unknown> = {}) => {
  const a = await created("agent", name, { prompt: "你负责策划营销活动。", providerId: provider.id, model: "r5-model", memoryEnabled: false, ...extra });
  assert.equal((await app.request(`/agents/${a.id}/publish`, "POST", {})).status, 200);
  return a;
};
const planner = await agentOf("活动策划");

async function run(agentId: string, input: string, o: { headers?: Record<string, string>; approvalMode?: string; kind?: string } = {}) {
  const s = await app.request("/sessions", "POST", { agentId, ...(o.approvalMode ? { approvalMode: o.approvalMode } : {}) });
  assert.equal(s.status, 201, s.text);
  if (o.kind) await updateRows("sessions", { id: s.body.id }, { kind: o.kind });
  const from = model.bodies.length;
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input }, o.headers ? { headers: o.headers } : undefined);
  assert.equal(r.status, 201, r.text);
  const done = await app.waitRun(r.body.runId);
  return { done, runId: r.body.runId as string, sessionId: s.body.id as string, bodies: model.bodies.slice(from).filter((b) => b.tools?.length) };
}
const guardOf = async (runId: string) => {
  const r = await findRow<any>("runs", { id: runId });
  return r.guard ? JSON.parse(r.guard) : null;
};
const notices = async (runId: string) => (await eventsOfRun(runId, "run_notice")).map((e) => JSON.parse(e.data).text as string);
const textOf = (m: any) => (typeof m?.content === "string" ? m.content : (m?.content ?? []).map((b: any) => b.text ?? "").join(""));
const system = (b: any) => textOf(b.messages.find((m: any) => m.role === "system" || m.role === "developer"));
const nudged = (b: any) => b.messages.some((m: any) => Object.values(ASK_REMINDERS).some((r) => textOf(m).includes(r)));

// ---------------------------------------------------------------- 1

test("1. 判断「说了要问」：中 / 英 / 日的常见说法算；不需要问、已经在文字里问了、只是在做事的不算", () => {
  for (const t of [
    "已经知道的信息：预算 5 万元、渠道含小红书。还缺几项会明显改变方案的信息，我用一张表单问齐。",
    "我先问清几个信息，再给你方案。",
    "开始之前需要确认几件事。",
    "请先填写下面的表单。",
    "I'll ask a few quick questions first, then draft the plan.",
    "Let me collect a few details with a short form before I start.",
    "I'll load the campaign brief skill first, then ask for the missing details.",
    "いくつか確認させてください。",
    "フォームで必要な情報をお伺いします。",
  ])
    assert.equal(saysWillAsk(t), true, t);
  for (const t of [
    "方案如下：预算按 Meta 50% / Google 30% / 邮件 20% 分配。",
    "信息已经够了，不需要再确认，直接给方案。",
    "我先问清几个信息：目标是拉新还是转化？预算多少？",
    "Here is the plan. No need to ask anything else.",
    "Budget split: Meta 50%, Google 30%.",
    "予算は Meta に 50% 配分します。",
    "",
  ])
    assert.equal(saysWillAsk(t), false, t);
});

test("1. 说要提问却没调 ask_user：补一轮隐藏的提醒，模型再作答；会话里看不到提醒，runs.guard 与提示记下", async () => {
  script = (i) => (nudged({ messages: i.messages }) ? { text: "不需要问了：按常见做法，预算按 Meta 50% / Google 30% / 邮件 20% 分。" } : { text: "已经知道的信息：预算 5 万元。还缺几项信息，我用一张表单问齐。" });
  const { done, runId, sessionId, bodies } = await run(planner.id, "策划一个 5 万元的小红书新客首单活动，11 月上旬做。");
  assert.equal(done.status, "completed", done.error);
  assert.equal(bodies.length, 2, "原来那一轮 + 提醒之后的一轮");
  assert.equal(nudged(bodies[0]), false);
  assert.equal(nudged(bodies[1]), true, "第二次请求带提醒");
  assert.ok(textOf(bodies[1].messages.at(-1)).includes(ASK_REMINDERS.zh), "提醒是最后一条（中文用户用中文提醒）");
  assert.equal(stripReminder(ASK_REMINDERS.zh), "", "假模型剥得掉");
  assert.deepEqual(await guardOf(runId), { repeats: 0, reused: 0, reminded: false, askNudged: true });
  assert.deepEqual(await notices(runId), [NOTICE_ASK]);
  assert.deepEqual(guardNotices({ askNudged: true }), [NOTICE_ASK], "重新打开会话时按 runs.guard 补上提示");
  // 会话里：用户一条、助手两条，没有提醒那条隐藏消息
  const d = await app.request(`/sessions/${sessionId}`);
  const msgs = d.body.messages as any[];
  assert.equal(msgs.filter((m) => m.role === "user").length, 1);
  assert.ok(!JSON.stringify(msgs).includes(ASK_REMINDERS.zh), "提醒不进会话显示");
  assert.match(msgs.filter((m) => m.role === "assistant").at(-1).content, /不需要问了/);
  // 排队提示里也看不到它
  for (const e of await eventsOfRun(runId, "queue_updated")) assert.ok(!e.data.includes(ASK_REMINDERS.zh));
});

test("1. 提醒之后模型调用了 ask_user：提问卡出现，运行等人回答", async () => {
  let n = 0;
  script = (i) =>
    nudged({ messages: i.messages }) && !i.toolResults.length
      ? { calls: [{ id: `ask_${++n}`, name: "ask_user", args: { title: "活动的几个关键信息", form: { type: "object", properties: { budget: { type: "number", title: "总预算" } } } } }] }
      : { text: "我先问清几个信息。" };
  const s = await app.request("/sessions", "POST", { agentId: planner.id });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "帮我策划双十一" });
  assert.equal(r.status, 201, r.text);
  const waiting = await app.waitRun(r.body.runId, (x: any) => x.status === "awaiting_approval");
  assert.ok(waiting.actions.find((a: any) => a.kind === "question"), "发出了提问");
  await app.request(`/runs/${r.body.runId}/cancel`, "POST", {});
  await app.waitRun(r.body.runId);
});

test("1. 每次运行最多提醒一次：提醒之后还是只说不问，就照常结束", async () => {
  script = () => ({ text: "我先问清几个信息。" });
  const { done, runId, bodies } = await run(planner.id, "帮我策划一个活动");
  assert.equal(done.status, "completed", done.error);
  assert.equal(bodies.length, 2);
  assert.equal((await guardOf(runId)).askNudged, true);
});

test("1. 不补提醒：调了工具、文字里已经问了、Solo（没人回答）、评估（记录模式）、关了交互卡片（没有 ask_user）", async () => {
  script = () => ({ text: "我用一张表单问齐。" });
  const solo = await run(planner.id, "帮我策划一个活动", { approvalMode: "solo" });
  assert.equal(solo.bodies.length, 1, "Solo");
  assert.equal(await guardOf(solo.runId), null);
  const noCards = await agentOf("没有卡片", { interactiveUi: false });
  const plain = await run(noCards.id, "帮我策划一个活动");
  assert.equal(plain.bodies.length, 1, "没有 ask_user");
  const evalRun = await run(planner.id, "帮我策划一个活动", { kind: "eval" });
  assert.equal(evalRun.bodies.length, 1, "评估");
  script = () => ({ text: "我先问清几个信息：目标是拉新还是转化？预算多少？" });
  assert.equal((await run(planner.id, "帮我策划一个活动")).bodies.length, 1, "文字里已经问了");
});

// ---------------------------------------------------------------- 2

test("2. 第一次请求：系统提示词最前面是用户语言写的回复语言规则，末尾有同一语言的提醒；技能目录的框架文字也换成用户的语言", async () => {
  script = () => ({ text: "ok" });
  for (const [input, lang] of [
    ["策划一个 5 万元的小红书新客首单活动，11 月上旬做。", "zh"],
    ["Plan a Black Friday campaign with a 50k budget.", "en"],
    ["11 月上旬のキャンペーンを企画して", "ja"],
  ] as const) {
    const { bodies } = await run(planner.id, input);
    const sys = system(bodies[0]);
    assert.ok(sys.startsWith(LANGUAGE_RULES[lang]), `${lang}：系统提示词开头是回复语言规则，实际：${sys.slice(0, 80)}`);
    assert.ok(textOf(bodies[0].messages.at(-1)).endsWith(LANGUAGE_REMINDERS[lang]), `${lang}：末尾的提醒`);
    // 交互卡片开着：有内置技能的目录
    assert.ok(sys.includes(SKILL_DIRECTORY_FRAME[lang]), `${lang}：技能目录的框架文字`);
    assert.ok(!sys.includes("The following skills provide specialized instructions"), "不再有 harness 自带的英文框架");
    for (const other of ["zh", "en", "ja"] as const) if (other !== lang) assert.ok(!sys.includes(SKILL_DIRECTORY_FRAME[other]), `${lang}：不该有 ${other} 的框架`);
    assert.match(sys, /<available_skills>[\s\S]*<name>kumi-cards<\/name>/);
  }
});

// ---------------------------------------------------------------- 3

test("3. 系统提示词里有今天的日期（按用户的时区与语言）；时区不认识时用服务器时区", async () => {
  script = () => ({ text: "ok" });
  const iso = (tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  for (const tz of ["Pacific/Kiritimati", "Pacific/Pago_Pago", "Asia/Shanghai"]) {
    const { bodies } = await run(planner.id, "11 月上旬做个活动", { headers: { "x-time-zone": tz } });
    const sys = system(bodies[0]);
    assert.ok(sys.includes(`（${iso(tz)}），用户所在时区 ${tz}`), `${tz}：${sys.slice(0, 300)}`);
    assert.ok(sys.includes("## 今天\n今天是 "), "中文写");
  }
  const en = await run(planner.id, "Plan a campaign for early November", { headers: { "x-time-zone": "America/New_York" } });
  assert.match(system(en.bodies[0]), new RegExp(`## Today\\nToday is \\w+day, .*\\(${iso("America/New_York")}\\); the user's time zone is America/New_York`));
  const bad = await run(planner.id, "11 月上旬做个活动", { headers: { "x-time-zone": "Not/AZone" } });
  const serverTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  assert.ok(system(bad.bodies[0]).includes(`用户所在时区 ${serverTz}`), "不认识的时区用服务器时区");
  // 纯函数：同一时刻在不同时区可能是不同的日子
  const at = new Date("2026-10-09T20:00:00Z");
  assert.match(todaySection("zh", at, "Asia/Tokyo"), /2026年10月10日星期六（2026-10-10）/);
  assert.match(todaySection("ja", at, "America/Los_Angeles"), /2026年10月9日金曜日（2026-10-09）/);
  assert.match(todaySection("en", at, "UTC"), /Friday, October 9, 2026 \(2026-10-09\)/);
});

// ---------------------------------------------------------------- 4

test("4. 收尾提醒要求如实说明实际执行了几次、复用了几次（三种语言；假模型剥得掉）", async () => {
  for (const k of ["remind", "finalLoop", "finalLimit"] as const) {
    assert.match(LOOP_REMINDERS[k].zh, /如实说明实际执行了几次、复用了几次/);
    assert.match(LOOP_REMINDERS[k].en, /how many calls actually ran and how many reused/);
    assert.match(LOOP_REMINDERS[k].ja, /実際に実行した/);
    for (const r of Object.values(LOOP_REMINDERS[k])) assert.equal(stripReminder("结果\n" + r), "结果");
  }
  // @ts-expect-error 走查脚本是没有类型声明的 .mjs
  const { stripReminder: walkStrip } = (await import("../scripts/walkthrough-env.mjs")) as { stripReminder: (s: string) => string };
  for (const r of [...Object.values(LOOP_REMINDERS).flatMap((x) => Object.values(x)), ...Object.values(ASK_REMINDERS)]) assert.equal(walkStrip("结果\n" + r), "结果", r);
});

// ---------------------------------------------------------------- 9

test("9. 计算器结果去掉浮点尾巴：50000 × 0.55 = 27500，0.1 + 0.2 = 0.3；真实的小数照样保留", () => {
  assert.equal(executeBuiltin("calculator", { a: 50000, b: 0.55, operation: "multiply" }).result, 27500);
  assert.equal(executeBuiltin("calculator", { a: 0.1, b: 0.2, operation: "add" }).result, 0.3);
  assert.equal(executeBuiltin("calculator", { a: 1, b: 3, operation: "rate" }).result, 33.3333333333333);
  assert.equal(executeBuiltin("calculator", { a: 1234567890.12, b: 1, operation: "multiply" }).result, 1234567890.12);
  assert.equal(executeBuiltin("calculator", { a: 300, b: 12000, operation: "rate" }).result, 2.5);
});
