// 运行中与等待（docs/ui-patterns.md「运行中与等待」）的纯逻辑：当前阶段、长等待说明、读屏限流、分块淡入、未读点与标题规则
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import { announcementOf, formatElapsed, reasonedText, runActivity, waitHint } from "../src/features/conversation/runActivity.ts";
import { createAnnouncer } from "../src/features/conversation/RunStatus.tsx";
import { commitChunk, newChunkState, rehypeChunks } from "../src/features/conversation/chunkFade.ts";
import { applyRead, showUnread, titleWith, unreadForTitle } from "../src/app/unread.ts";
import { sessionBadges } from "../src/app/sessions.ts";
import { initialLive, liveReducer } from "../src/features/conversation/runState.ts";
import { CardPlaceholder, cardPlaceholderHeight } from "../src/features/cards/CardPlaceholder.tsx";

const step = (o: any = {}) => ({ id: "s1", kind: "tool", kindLabel: "工具", name: "Google Analytics · 查询报表", toolName: "int_x_q", args: {}, argsSummary: "", status: "running", children: [], ...o });
const base = { running: true, approvals: 0, questions: 0, phase: null, reasoning: null, steps: [], streaming: false };

test("runActivity：思考 → 准备运行环境 → 推理 → 调用（集成写集成名）→ 子 Agent → 输出文字 → 等你；没在运行时为 null", () => {
  assert.equal(runActivity({ ...base, running: false }), null);
  assert.equal(runActivity({ ...base, running: false, sending: true })?.text, "正在思考…", "发送的瞬间就是正在思考");
  assert.equal(runActivity(base)?.kind, "think");
  assert.equal(runActivity({ ...base, phase: "sandbox" })?.text, "正在准备运行环境…");
  const r = runActivity({ ...base, reasoning: { since: 100 } })!;
  assert.deepEqual([r.kind, r.text, r.since], ["reason", "正在深入思考…", 100]);
  const tool = runActivity({ ...base, steps: [step({ integrationTool: { id: "i", name: "Google Analytics" } })], toolStartedAt: () => 42 })!;
  assert.deepEqual([tool.kind, tool.text, tool.since, tool.key], ["tool", "正在调用 Google Analytics…", 42, "tool:s1"]);
  assert.equal(runActivity({ ...base, steps: [step({ toolName: "show_card" })] })?.text, "正在生成卡片…");
  const sub = step({ id: "sa", kind: "subagent", name: "文案助手", children: [step({ id: "c1", name: "检索记忆", kind: "memory" })] });
  assert.equal(runActivity({ ...base, steps: [sub] })?.text, "文案助手正在调用 检索记忆…");
  assert.equal(runActivity({ ...base, steps: [{ ...sub, children: [] }] })?.text, "文案助手正在工作…");
  assert.equal(runActivity({ ...base, streaming: true })?.kind, "answer");
  const wait = runActivity({ ...base, approvals: 1, steps: [step()] })!;
  assert.deepEqual([wait.kind, wait.text, wait.waiting], ["approval", "等待你确认", true]);
  assert.equal(runActivity({ ...base, questions: 1 })?.text, "等待你回答");
  assert.equal(runActivity({ ...base, steps: [step({ status: "awaiting" })] })?.kind, "approval");
});

test("长等待：15 秒一行说明（写明完成后侧栏会标出来），60 秒换一句；计时与思考时长的写法", () => {
  assert.equal(waitHint(14_999), null);
  assert.match(waitHint(15_000)!, /完成后侧栏会标出来/);
  assert.match(waitHint(61_000)!, /1 分多钟/);
  assert.equal(formatElapsed(17_400), "17 秒");
  assert.equal(formatElapsed(63_000), "1 分 03 秒");
  assert.equal(reasonedText(300), "思考了 1 秒");
  assert.equal(reasonedText(9_200), "思考了 9 秒");
});

test("读屏：只播阶段变化；两条之间至少 2 秒、排队只留最新；短于 1 秒的工具不播；输出文字不播", () => {
  let now = 0;
  const timers: { at: number; fn: () => void; id: number }[] = [];
  let id = 0;
  const clock = {
    now: () => now,
    setTimeout: (fn: () => void, ms: number) => (timers.push({ at: now + ms, fn, id: ++id }), id),
    clearTimeout: (h: unknown) => {
      const i = timers.findIndex((x) => x.id === h);
      if (i >= 0) timers.splice(i, 1);
    },
  };
  const advance = (ms: number) => {
    const end = now + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const t = timers[0];
      if (!t || t.at > end) break;
      timers.shift();
      now = t.at;
      t.fn();
    }
    now = end;
  };
  const out: [number, string][] = [];
  const a = createAnnouncer((m) => out.push([now, m]), clock);
  a.say("助手正在思考");
  advance(500);
  a.say("正在调用 A", { delayMs: 1000, still: () => false }); // 0.8 秒就结束的工具
  advance(1000);
  a.say("需要你确认");
  a.say("需要你回答"); // 2 秒内又来一条：只留最新
  advance(3000);
  assert.deepEqual(out, [
    [0, "助手正在思考"],
    [2000, "需要你回答"],
  ]);
  assert.equal(announcementOf({ kind: "answer", text: "", key: "answer", since: null, waiting: false }, "助手"), null);
  assert.equal(announcementOf({ kind: "tool", text: "正在调用 GA…", key: "t", since: null, waiting: false }, "助手"), "正在调用 GA");
});

test("分块淡入：已显示过的文字成为旧块（同位置同元素），新到的成为新块；停顿时末尾一个呼吸点；表格结构不包 span", () => {
  const st = newChunkState();
  const render = (md: string) => renderToStaticMarkup(h(ReactMarkdown, { rehypePlugins: [rehypeChunks(st)] }, md));
  assert.equal(render("你好"), '<p><span class="chunk-in">你好</span></p>');
  commitChunk(st);
  assert.equal(render("你好，世界"), '<p><span class="chunk-in">你好</span><span class="chunk-in">，世界</span></p>');
  commitChunk(st);
  st.stall = true;
  assert.match(render("你好，世界\n\n- 一"), /<li><span class="chunk-in">一<\/span><i class="stall-dot" aria-hidden="true" data-stall-dot=""><\/i><\/li>/);
  st.stall = false;
  const table = render("你好，世界\n\n| a |\n|---|\n| 1 |");
  assert.doesNotMatch(table, /<(table|thead|tbody|tr)>\s*<span/);
});

test("运行状态：run_started 记开始时间；推理开始 / 结束；run_finished 记结果、清掉推理中", () => {
  let s = initialLive([], "run_1");
  const ev = (id: number, type: string, data: any, createdAt = id * 1000) => (s = liveReducer(s, { type: "event", epoch: s.epoch, event: { id, type, data, createdAt } }));
  ev(1, "run_started", {});
  assert.equal(s.runStartedAt, 1000);
  ev(2, "reasoning_started", {});
  assert.deepEqual(s.reasoning, { since: 2000 });
  ev(3, "reasoning_finished", { ms: 900, totalMs: 900 });
  assert.equal(s.reasoning, null);
  assert.equal(s.reasoningMs, 900);
  ev(4, "reasoning_started", {});
  ev(5, "run_finished", { status: "cancelled" });
  assert.equal(s.reasoning, null);
  assert.equal(s.finishedStatus, "cancelled");
  assert.equal(s.reasoningMs, 900, "结束后保留，署名下面还要写「思考了 N 秒」");
});

test("未读点：正在看的不显示，等你处理的显示时钟不叠加圆点；已读后「最近」与计数同步", () => {
  const s = { id: "a", unread: true, activeRun: null, activeRunStatus: null } as any;
  assert.equal(showUnread(s, null), true);
  assert.equal(showUnread(s, "a"), false);
  assert.equal(showUnread({ ...s, activeRun: "r", activeRunStatus: "awaiting_approval" }, null), false);
  assert.equal(sessionBadges({ ...s, kind: "conversation" }, null).unread, true);
  assert.equal(sessionBadges({ ...s, kind: "conversation" }, "a").unread, false);
  const b = { recentSessions: [s, { id: "b", unread: true }], unreadSessions: 2, activeSessions: [] } as any;
  const after = applyRead(b, "a");
  assert.equal(after.unreadSessions, 1);
  assert.equal(after.recentSessions[0].unread, undefined);
  assert.equal(applyRead(after, "a"), after, "已经读过的不再减");
});

test("标签标题规则：等你处理与新结果合在一个括号里；只有一种只写那一种；正在看的、等你处理的会话不算新结果", () => {
  assert.equal(titleWith("Kumi", 2, 3), "（2 项等你处理 · 3 个新结果）Kumi");
  assert.equal(titleWith("Kumi", 0, 1), "（1 个新结果）Kumi");
  assert.equal(titleWith("Kumi", 1, 0), "（1 项等你处理）Kumi");
  assert.equal(titleWith("Kumi", 0, 0), "Kumi");
  const b = {
    unreadSessions: 3,
    recentSessions: [{ id: "a", unread: true }, { id: "w", unread: true }, { id: "c", unread: true }],
    activeSessions: [{ id: "w", activeRun: "r", activeRunStatus: "awaiting_approval" }],
  } as any;
  assert.equal(unreadForTitle(b, "a"), 1);
  assert.equal(unreadForTitle(b, null), 2);
});

test("卡片占位：与卡片同一个外壳，标题先出来，按类型的固定高度静态骨架", () => {
  const html = renderToStaticMarkup(h(CardPlaceholder, { stepId: "c1", args: { type: "chart", title: "本周 PV 趋势" } }));
  assert.match(html, /data-step-id="c1"/);
  assert.match(html, /本周 PV 趋势/);
  assert.match(html, /height:264px/);
  assert.doesNotMatch(html, /animate-pulse/);
  assert.equal(cardPlaceholderHeight("nope"), 200);
});

test("发送瞬间的署名：上一次运行的回答者清掉，这一条按自己的点名（没有就是主 Agent）", () => {
  let s = initialLive([], "run_1");
  s = liveReducer(s, { type: "event", epoch: s.epoch, event: { id: 1, type: "run_started", data: { agentId: "main", agentName: "分析助手" }, createdAt: 1 } });
  assert.equal(s.runAgent?.agentName, "分析助手");
  s = liveReducer(s, { type: "sending", input: "首屏标题", mention: { id: "y", name: "文案助手" } });
  assert.equal(s.runAgent, null);
  assert.deepEqual(s.pendingMention, { id: "y", name: "文案助手" });
});
