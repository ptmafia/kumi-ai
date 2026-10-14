/**
 * 工作卡片的分组（src/features/conversation/workLayout.ts）：过程话 + 工具步骤合成一张卡片，正文只留最终回答。
 * 消息 → buildTurns → workLayout，覆盖多段过程话、中途确认 / 提问、失败、停止、中断、子 Agent、并行调用、事件重放、旧会话、
 * 回答后再记偏好；以及最终回答的服务端取法（shared/final-answer.ts）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { buildTurns, stabilizeTurns, type BuildInput } from "../src/features/conversation/model.ts";
import { createLabeler } from "../src/features/conversation/labels.ts";
import { initialLive, liveReducer, type LiveState, type RunEvent } from "../src/features/conversation/runState.ts";
import { isProcessText, workLayout, workStepNumber } from "../src/features/conversation/workLayout.ts";
import { finalAnswerByMessage, finalAnswerText, taskTitleOf } from "../shared/final-answer.ts";
import { answerTextOf } from "../shared/eval-gate.ts";

const label = createLabeler([] as any, new Map());
let seq = 0;
const at = () => 1000 + ++seq * 1000;
type M = any;
const user = (text: string, runId = "r1"): M => ({ id: `u${++seq}`, role: "user", content: text, data: { role: "user", content: [{ type: "text", text }] }, runId, createdAt: at() });
/** 一条助手消息：先文字，再若干调用 */
const asst = (text: string | null, calls: { id: string; name: string; args?: any }[] = [], runId = "r1", id = `a${++seq}`): M => ({
  id,
  role: "assistant",
  content: text ?? "",
  data: { role: "assistant", content: [...(text ? [{ type: "text", text }] : []), ...calls.map((c) => ({ type: "toolCall", id: c.id, name: c.name, arguments: c.args ?? {} }))], stopReason: calls.length ? "toolUse" : "stop", timestamp: at() },
  runId,
  createdAt: at(),
});
const result = (callId: string, name: string, text = "ok", o: { isError?: boolean; durationMs?: number; runId?: string } = {}): M => ({
  id: `t-${callId}`,
  role: "toolResult",
  content: text,
  data: { role: "toolResult", toolCallId: callId, toolName: name, content: [{ type: "text", text }], isError: !!o.isError, timestamp: at(), ...(o.durationMs !== undefined ? { durationMs: o.durationMs } : {}) },
  runId: o.runId ?? "r1",
  createdAt: at(),
});
const build = (messages: M[], o: Partial<BuildInput> = {}) => buildTurns({ messages, running: false, partial: "", tools: {}, approvals: [], notices: [], error: null, label, ...o });

/** 截图那一次：多段过程话（每句后面跟命令）、执行环境被回收后恢复、最后发布、最终回答 */
const screenshotRun = (): M[] => [
  user("图谱还是空白的，修一下"),
  asst("我先看看图谱为什么是空白的。", [
    { id: "tt", name: "set_task_title", args: { doing: "正在修「图谱浏览器」", done: "修好了「图谱浏览器」" } },
    { id: "c1", name: "bash", args: { command: "npm ls sigma" } },
  ]),
  result("tt", "set_task_title"),
  result("c1", "bash", "sigma@3", { durationMs: 17000 }),
  asst("确认新版本的用法。", [{ id: "c2", name: "read", args: { path: "node_modules/sigma/README.md" } }]),
  result("c2", "read", "...", { durationMs: 1000 }),
  asst("恢复应用源码。", [{ id: "c3", name: "bash", args: { command: "git checkout ." } }, { id: "c4", name: "bash", args: { command: "npm i" } }]),
  result("c3", "bash", "ok", { durationMs: 800 }),
  result("c4", "bash", "ok", { durationMs: 1200 }),
  asst(null, [{ id: "c5", name: "bash", args: { command: "npm run build" } }]),
  result("c5", "bash", "built", { durationMs: 48000 }),
  asst("图谱现在能正常显示了，已发布为 v5。\n\n原因是原来的图形组件在部分电脑上画不出来；我换成了更稳的画法。"),
];

test("多段过程话 + 工具 + 最终回答：过程收进一张卡片，正文只有最终回答，操作只挂一次", () => {
  const [turn] = build(screenshotRun());
  assert.deepEqual(turn.task, { doing: "正在修「图谱浏览器」", done: "修好了「图谱浏览器」" });
  // 任务标题不是步骤
  assert.ok(!turn.items.some((i) => i.type === "steps" && i.steps.some((s) => s.toolName === "set_task_title")));
  const l = workLayout(turn);
  assert.ok(l.card);
  assert.equal(l.card!.state, "done");
  assert.deepEqual(
    l.card!.rows.map((r) => r.text),
    ["我先看看图谱为什么是空白的。", "确认新版本的用法。", "恢复应用源码。"],
  );
  // 没有过程话的命令挂在前一句下面（直到下一句为止）
  assert.deepEqual(l.card!.rows.map((r) => r.steps.map((s) => s.id)), [["c1"], ["c2"], ["c3", "c4", "c5"]]);
  assert.equal(l.card!.rows[2].durationMs, 800 + 1200 + 48000);
  // 正文：卡片位置 + 步骤产出占位 + 最终回答（一段）
  const texts = l.body.filter((i) => i.type === "text");
  assert.equal(texts.length, 1);
  assert.match((texts[0] as any).markdown, /^图谱现在能正常显示了/);
  assert.equal(l.body[0].type, "work");
  assert.deepEqual(l.answerIds, [texts[0].id]);
  assert.match(l.answerMarkdown, /已发布为 v5/);
  assert.ok(!/我先看看/.test(l.answerMarkdown));
});

test("开头没有过程话的工具各自一行（用步骤的人话标签）；纯文字回答没有卡片", () => {
  const [turn] = build([user("查一下"), asst(null, [{ id: "c1", name: "bash" }, { id: "c2", name: "read" }]), result("c1", "bash"), result("c2", "read"), asst("结论：一切正常。")]);
  const l = workLayout(turn);
  assert.deepEqual(l.card!.rows.map((r) => [r.text, r.steps.length]), [[null, 1], [null, 1]]);
  const plain = workLayout(build([user("你好"), asst("你好！")])[0]);
  assert.equal(plain.card, null);
  assert.equal(plain.answerIds.length, 1);
  // 只出卡片（show_card 不是取数）也没有工作卡片
  const onlyCard = workLayout(build([user("出张卡"), asst("上周是赚的。", [{ id: "s1", name: "show_card", args: { card: {} } }]), result("s1", "show_card")])[0]);
  assert.equal(onlyCard.card, null);
});

test("回答写完后再记偏好 / 结束搭建：回答不被当成过程话；长段落不进卡片", () => {
  const [turn] = build([
    user("算一下"),
    asst("我先取数。", [{ id: "c1", name: "compute_metric" }]),
    result("c1", "compute_metric"),
    asst("上周整体是赚的：ROAS 2.3。", [{ id: "m1", name: "remember", args: { title: "x" } }]),
    result("m1", "remember"),
  ]);
  const l = workLayout(turn);
  // remember 收进卡片（自己一行：它前面的结论在正文里），但它前面的结论是回答
  assert.deepEqual(l.card!.rows.map((r) => [r.text, r.steps.map((s) => s.toolName)]), [["我先取数。", ["compute_metric"]], [null, ["remember"]]]);
  assert.match(l.answerMarkdown, /ROAS 2\.3/);
  // 过程区里的长段落（列表）留在正文
  const [t2] = build([user("分析"), asst("原因有三个：\n\n- 甲\n- 乙", [{ id: "c1", name: "bash" }]), result("c1", "bash"), asst("改好了。")]);
  const l2 = workLayout(t2);
  assert.equal(l2.card!.rows.length, 1);
  assert.equal(l2.card!.rows[0].text, null);
  assert.equal(l2.body.filter((i) => i.type === "text").length, 2);
  assert.deepEqual(l2.answerIds.length, 1);
  assert.equal(l2.answerMarkdown, "改好了。");
});

test("运行中：当前一步高亮；还在写的短句先作为当前一行；第 N 步", () => {
  const msgs = screenshotRun().slice(0, 7); // 到「恢复应用源码」的调用发出、还没结果
  const [turn] = build(msgs, { running: true });
  const l = workLayout(turn);
  assert.equal(l.card!.state, "running");
  assert.equal(l.card!.current, 2);
  assert.equal(l.card!.rows[2].status, "running");
  assert.equal(workStepNumber(l.card!), 3);
  assert.equal(l.answerIds.length, 0);
  // 两步之间、正在写下一句
  const msgs2 = screenshotRun().slice(0, 6);
  const [t2] = build(msgs2, { running: true, partial: "恢复应用源码。" });
  const l2 = workLayout(t2);
  assert.equal(l2.card!.rows.at(-1)!.text, "恢复应用源码。");
  assert.equal(l2.card!.rows.at(-1)!.streaming, true);
  assert.equal(l2.body.filter((i) => i.type === "text").length, 0);
  // 写长了（像回答）就在正文里流式显示
  const [t3] = build(msgs2, { running: true, partial: "图谱好了。\n\n原因是……" });
  const l3 = workLayout(t3);
  assert.equal(l3.body.filter((i) => i.type === "text").length, 1);
});

test("中途等你确认 / 回答：卡片保持展开（waiting），确认卡 / 提问卡在卡片下方正文里", () => {
  const msgs = [user("暂停那个活动"), asst("先找到这个活动。", [{ id: "c1", name: "resolve_entity" }]), result("c1", "resolve_entity"), asst(null, [{ id: "w1", name: "onto_pause", args: { id: "x" } }])];
  const [turn] = build(msgs, { running: true, approvals: [{ actionId: "a1", name: "暂停", tool: "onto_pause", agentId: "k", args: { id: "x" } }] });
  const l = workLayout(turn);
  assert.equal(l.card!.state, "waiting");
  const workAt = l.body.findIndex((i) => i.type === "work");
  const apprAt = l.body.findIndex((i) => i.type === "approvals");
  assert.ok(workAt >= 0 && apprAt > workAt);
  assert.equal(l.card!.rows.at(-1)!.status, "awaiting");
  // 提问（ask_user）是正文里的提问卡，不进卡片
  const q = [user("建个应用"), asst("先看看已有的数据。", [{ id: "c1", name: "describe_ontology" }]), result("c1", "describe_ontology"), asst(null, [{ id: "q1", name: "ask_user", args: { title: "用哪个？", form: { type: "object", properties: {} } } }])];
  const [tq] = build(q, { running: true, questions: [{ actionId: "qa", toolCallId: "q1", name: "提问", agentId: "k", title: "用哪个？", form: { type: "object", properties: {} } as any, allowSkip: true }] });
  const lq = workLayout(tq);
  assert.equal(lq.card!.state, "waiting");
  const qi = lq.body.findIndex((i) => i.type === "question");
  assert.ok(qi > lq.body.findIndex((i) => i.type === "work"));
});

test("失败：没做完 + 原因（报错项仍在正文，可重试）；已完成的步骤保留", () => {
  const msgs = [user("修一下"), asst("先看看。", [{ id: "c1", name: "bash" }]), result("c1", "bash"), asst("再试一次构建。", [{ id: "c2", name: "bash" }])];
  const [turn] = build(msgs, { lastRun: { status: "failed", error: "模型服务暂时不可用。请稍后重试" } });
  const l = workLayout(turn, "failed");
  assert.equal(l.card!.state, "failed");
  assert.equal(l.card!.reason, "模型服务暂时不可用。请稍后重试");
  assert.deepEqual(l.card!.rows.map((r) => r.status), ["done", "stopped"]);
  assert.ok(l.body.some((i) => i.type === "error"));
  assert.equal(l.answerIds.length, 0);
});

test("停止：停止提示成为标题里的原因（不再单独一行）；中断：原因是中断说明、「继续」仍在正文", () => {
  const msgs = [user("修一下"), asst("先看看。", [{ id: "c1", name: "bash" }]), result("c1", "bash"), asst("开始改。", [{ id: "c2", name: "bash" }])];
  const [turn] = build(msgs, { lastRun: { status: "cancelled", error: "用户停止了运行" } });
  const l = workLayout(turn, "stopped");
  assert.equal(l.card!.state, "stopped");
  assert.equal(l.card!.reason, "用户停止了运行");
  assert.ok(!l.body.some((i) => i.type === "notice"));
  const [ti] = build(msgs, { lastRun: { status: "interrupted", error: null } });
  const li = workLayout(ti);
  assert.equal(li.card!.state, "stopped");
  assert.ok(li.card!.reason);
  assert.ok(li.body.some((i) => i.type === "interrupted"));
});

test("信息类运行提示以小字附在当时那一步下；警告提示留在正文", () => {
  const msgs = [user("修一下"), asst("先看看。", [{ id: "c1", name: "bash" }])];
  const [turn] = build(msgs, { running: true, notices: [{ id: "n1", tone: "info", text: "对话较长，已整理早先的内容" }, { id: "n2", tone: "warn", text: "沙箱暂时不可用" }] });
  const l = workLayout(turn);
  assert.deepEqual(l.card!.rows[0].notes, ["对话较长，已整理早先的内容"]);
  assert.ok(l.body.some((i) => i.type === "notice" && i.id === "n2"));
});

test("子 Agent（call_agent）与并行调用：委派是一行，子步骤在它下面；同一条消息里的几个调用挂在同一句下", () => {
  const msgs = [
    user("分析投放"),
    asst("请投放分析员看看。", [{ id: "s1", name: "call_agent", args: { agent: "投放分析员", input: "看看" } }, { id: "c2", name: "read_reference" }]),
    result("s1", "call_agent", "分析完了"),
    result("c2", "read_reference"),
    asst("投放整体正常。"),
  ];
  const sub = { id: "sr", parentToolCallId: "s1", agentId: "x", status: "completed", messages: [asst(null, [{ id: "x1", name: "compute_metric" }, { id: "tt2", name: "set_task_title", args: { doing: "子任务" } }], "sub"), result("x1", "compute_metric", "1", { runId: "sub" })] };
  const [turn] = build(msgs, { subRuns: [sub as any] });
  const l = workLayout(turn);
  assert.equal(l.card!.rows.length, 1);
  assert.deepEqual(l.card!.rows[0].steps.map((s) => s.toolName), ["call_agent", "read_reference"]);
  // 子 Agent 自己的任务标题不是子步骤
  assert.deepEqual(l.card!.rows[0].steps[0].children.map((c) => c.toolName), ["compute_metric"]);
  assert.equal(l.answerMarkdown, "投放整体正常。");
});

test("事件重放（durable 续跑）：重复的事件不改变分组", () => {
  let id = 0;
  const ev = (type: string, data: any): RunEvent => ({ id: ++id, type, data, createdAt: 5000 + id });
  const msgs = screenshotRun();
  const events: RunEvent[] = [ev("run_started", {}), ...msgs.map((m) => ev("message_saved", m))];
  const play = (es: RunEvent[]): LiveState => {
    let s = liveReducer(initialLive([], null), { type: "sent", runId: "r1", input: "图谱还是空白的，修一下" });
    for (const e of es) s = liveReducer(s, { type: "event", event: e, epoch: s.epoch });
    return s;
  };
  const once = play(events);
  const twice = play([...events, ...events.slice(1)]);
  const lay = (s: LiveState) => workLayout(build(s.messages, { running: s.running })[0]);
  assert.deepEqual(lay(twice).card!.rows.map((r) => [r.text, r.steps.map((x) => x.id)]), lay(once).card!.rows.map((r) => [r.text, r.steps.map((x) => x.id)]));
  assert.equal(lay(twice).answerMarkdown, lay(once).answerMarkdown);
});

test("旧会话（没有 runId、没有耗时、没有任务标题）照样分组", () => {
  const strip = (m: M) => {
    const { runId: _r, ...rest } = m;
    return rest;
  };
  const msgs = screenshotRun().filter((m) => !(m.role === "toolResult" && m.data.toolCallId === "tt")).map(strip);
  for (const m of msgs) if (m.role === "assistant") m.data.content = m.data.content.filter((b: any) => b.name !== "set_task_title");
  const [turn] = build(msgs);
  assert.equal(turn.task, undefined);
  const l = workLayout(turn);
  assert.equal(l.card!.rows.length, 3);
  assert.equal(l.card!.state, "done");
});

test("stabilizeTurns：任务标题变了也换新对象", () => {
  const a = build(screenshotRun().slice(0, 1).concat([asst(null, [{ id: "c1", name: "bash" }])]), { running: true });
  const b = build(screenshotRun().slice(0, 1).concat([asst(null, [{ id: "tt", name: "set_task_title", args: { doing: "正在修" } }, { id: "c1", name: "bash" }])]), { running: true });
  // 两次的条目 id 不同（消息 id 自增），这里只看 task 被带上
  const out = stabilizeTurns(a, b);
  assert.deepEqual(out[0].task, { doing: "正在修" });
});

test("isProcessText：一句话是过程话；分段、列表、表格、太长的不是", () => {
  assert.ok(isProcessText("我先看一眼文档。"));
  assert.ok(!isProcessText("第一段。\n\n第二段。"));
  assert.ok(!isProcessText("- 甲\n- 乙"));
  assert.ok(!isProcessText("| a | b |\n|---|---|"));
  assert.ok(!isProcessText("长".repeat(300)));
});

test("服务端的最终回答：最后一次取数之后的文字；任务标题、卡片、记偏好不算取数", () => {
  const msgs = screenshotRun();
  assert.match(finalAnswerText(msgs), /^图谱现在能正常显示了/);
  assert.ok(!/我先看看/.test(finalAnswerText(msgs)));
  // 评估的回答与它一致（文字部分）
  assert.equal(answerTextOf(msgs), finalAnswerText(msgs));
  const byMsg = finalAnswerByMessage(msgs);
  const process = msgs.find((m) => m.content === "确认新版本的用法。")!;
  assert.equal(byMsg.get(process.id), "");
  assert.match(byMsg.get(msgs.at(-1).id)!, /v5/);
  // 两次运行各算各的
  const two = [...msgs, user("再改一下", "r2"), asst("好的，我改一下。", [{ id: "d1", name: "bash" }], "r2"), result("d1", "bash", "ok", { runId: "r2" }), asst("改好了。", [], "r2")];
  const m2 = finalAnswerByMessage(two);
  assert.match(m2.get(msgs.at(-1).id)!, /v5/);
  assert.equal(m2.get(two.at(-1).id), "改好了。");
  assert.equal(m2.get(two.at(-3).id), "");
  assert.deepEqual(taskTitleOf({ doing: " 正在修 ", done: "" }), { doing: "正在修" });
  assert.equal(taskTitleOf({}), null);
});

test("过程话露了实现细节（工具名、路径、端口…）：卡片上写步骤的人话标签，原话收进详情（复用 shared/implementation-leak.ts）", () => {
  const [turn] = build([user("修一下"), asst("我先用 compute_metric 看一下 /home/user/projects 下的配置。", [{ id: "c1", name: "bash", args: { command: "ls" } }]), result("c1", "bash"), asst("好了。")]);
  const r = workLayout(turn).card!.rows[0];
  assert.equal(r.raw, "我先用 compute_metric 看一下 /home/user/projects 下的配置。");
  assert.equal(r.text, r.steps[0].name);
  assert.ok(!/compute_metric/.test(r.text!));
  // 人话的过程话照原样
  const [ok] = build([user("修一下"), asst("我先看看配置。", [{ id: "c1", name: "bash" }]), result("c1", "bash"), asst("好了。")]);
  assert.equal(workLayout(ok).card!.rows[0].raw, undefined);
});
