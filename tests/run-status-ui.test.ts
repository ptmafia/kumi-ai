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

test("卡片占位：与卡片同一个外壳，标题先出来，静态骨架（图表按图的高度，没有结构的按类型的固定高度）；aria-busy", () => {
  const html = renderToStaticMarkup(h(CardPlaceholder, { stepId: "c1", args: { type: "chart", title: "本周 PV 趋势" } }));
  assert.match(html, /data-step-id="c1"/);
  assert.match(html, /aria-busy="true"/);
  assert.match(html, /本周 PV 趋势/);
  assert.match(html, /height:240px/);
  assert.match(html, /数字核对后显示/);
  assert.doesNotMatch(html, /animate-pulse/);
  assert.match(renderToStaticMarkup(h(CardPlaceholder, { stepId: "c2", args: { type: "email", title: "邮件" } })), /height:360px/);
  assert.doesNotMatch(renderToStaticMarkup(h(CardPlaceholder, { stepId: "c2", args: { type: "email", title: "邮件" } })), /数字核对后显示/, "没有数字的卡片不写核对");
  assert.equal(cardPlaceholderHeight("nope"), 200);
});

test("卡片骨架：表格先出列名与行名，数字位是灰条（参数里的数字、引用都不显示）；指标卡出指标名", () => {
  const args = { type: "table", title: "Top 3", subtitle: "上周", data: { columns: [{ key: "n", label: "商品", type: "text" }, { key: "r", label: "收入", type: "currency" }], rows: [{ n: "A 款", r: 98765 }, { n: "B 款", r: { $ref: "s1#/rows/1/r" } }] } };
  const html = renderToStaticMarkup(h(CardPlaceholder, { stepId: "c3", args }));
  assert.match(html, /商品/);
  assert.match(html, /A 款/);
  assert.match(html, /B 款/);
  assert.match(html, /上周/);
  assert.doesNotMatch(html, /98765|98,765|\$ref/);
  assert.equal((html.match(/data-skeleton-value/g) ?? []).length, 2);
  const kpi = renderToStaticMarkup(h(CardPlaceholder, { stepId: "c4", args: { type: "kpi", title: "近 7 天", data: { items: [{ label: "花费", value: 1234 }] } } }));
  assert.match(kpi, /花费/);
  assert.doesNotMatch(kpi, /1234|1,234/);
});

test("发送瞬间的署名：上一次运行的回答者清掉，这一条按自己的点名（没有就是主 Agent）", () => {
  let s = initialLive([], "run_1");
  s = liveReducer(s, { type: "event", epoch: s.epoch, event: { id: 1, type: "run_started", data: { agentId: "main", agentName: "分析助手" }, createdAt: 1 } });
  assert.equal(s.runAgent?.agentName, "分析助手");
  s = liveReducer(s, { type: "sending", input: "首屏标题", mention: { id: "y", name: "文案助手" } });
  assert.equal(s.runAgent, null);
  assert.deepEqual(s.pendingMention, { id: "y", name: "文案助手" });
});

// ---- 第四轮真实模型走查后的修复
test("计时不算等你的时间：workingMs 等你时停在开始等的那一刻，处理完接着走；「另等你 N」", async () => {
  const { workingMs, waitedText } = await import("../src/features/conversation/runActivity.ts");
  assert.equal(workingMs({ startedAt: 0, now: 10_000, waitedMs: 0, waitingSince: null }), 10_000);
  assert.equal(workingMs({ startedAt: 0, now: 70_000, waitedMs: 0, waitingSince: 10_000 }), 10_000, "等你的 60 秒不算");
  assert.equal(workingMs({ startedAt: 0, now: 75_000, waitedMs: 60_000, waitingSince: null }), 15_000, "处理完接着走");
  assert.equal(waitedText(500), null);
  assert.equal(waitedText(61_000), "另等你 1 分 01 秒");
});

test("run_wait 事件：等你时记下开始等的时刻（事件没到前先用提问 / 确认的时间），处理完记累计；新运行清零；重放结果一样", () => {
  const run = () => {
    let s = initialLive([], "run_1");
    const ev = (id: number, type: string, data: any, createdAt = id * 1000) => (s = liveReducer(s, { type: "event", epoch: s.epoch, event: { id, type, data, createdAt } }));
    ev(1, "run_started", {});
    ev(5, "input_required", { actionId: "q1", name: "补充信息" });
    assert.equal(s.waitingSince, 5000, "run_wait 没到前先停在提问出现的时刻");
    ev(6, "run_wait", { waitedMs: 0, waitingSince: 4900 });
    assert.deepEqual([s.waitedMs, s.waitingSince], [0, 4900]);
    ev(30, "input_answered", { actionId: "q1" });
    ev(31, "run_wait", { waitedMs: 25_100, waitingSince: null });
    assert.deepEqual([s.waitedMs, s.waitingSince], [25_100, null]);
    return s;
  };
  const a = run();
  const b = run();
  assert.deepEqual([a.waitedMs, a.waitingSince], [b.waitedMs, b.waitingSince], "刷新后重放同样的事件，结果一样");
  const next = liveReducer(a, { type: "sending", input: "再来" });
  assert.deepEqual([next.waitedMs, next.waitingSince], [0, null]);
});

test("底栏运行状态：等你确认时只写「等你确认」、不显示停住的计时（UX 审查 #23）；用时与「另等你 N」在悬停里；运行中有短写法、各段不截断", async () => {
  const { RunStatusBar } = await import("../src/features/conversation/RunStatus.tsx");
  const startedAt = Date.now() - 90_000;
  const html = renderToStaticMarkup(
    h(RunStatusBar, { running: true, counts: { running: 0, failed: 1, awaiting: 1 }, startedAt, waitedMs: 0, waitingSince: startedAt + 63_000, scrollRoot: null }),
  );
  assert.doesNotMatch(html, />[^<]*1 分 03 秒[^<]*</, "等你时不显示计时");
  assert.match(html, /data-run-status-part="awaiting"[\s\S]*等你确认/);
  assert.match(html, /data-waiting="true"/);
  // 运行还在继续时的失败都是中途的（Kumi 会接着处理）：底栏不写「N 个失败」（2026-10-14 用户反馈「失败样式太重」）
  assert.match(html, /title="运行中 · 1 分 03 秒 · 等你确认 · 另等你 \d+ 秒"/);
  assert.doesNotMatch(html, /个失败/);
  const two = renderToStaticMarkup(h(RunStatusBar, { running: true, counts: { running: 0, failed: 0, awaiting: 2 }, startedAt, waitedMs: 0, waitingSince: startedAt + 63_000, scrollRoot: null }));
  assert.match(two, /2 项等你确认/);
  // 运行中（没在等）：照旧「运行中 · 用时」，窄处短写法
  const busy = renderToStaticMarkup(h(RunStatusBar, { running: true, counts: { running: 1, failed: 0, awaiting: 0 }, startedAt, waitedMs: 0, waitingSince: null, scrollRoot: null }));
  assert.match(busy, /运行中 · 1 分 30 秒/);
  assert.match(busy, /data-run-status-short="true">1 分 30 秒</);
  assert.doesNotMatch(busy, /truncate/, "不截断：放不下时用短写法");
  assert.match(busy, /@min-\[520px\]:hidden/);
});

test("15 / 60 秒说明：看得见的一行（不是只给读屏），在输入框上方；等你、输出文字时没有", async () => {
  const { LiveHint } = await import("../src/features/conversation/RunStatus.tsx");
  const act = (o: any) => ({ kind: "think", text: "正在思考…", key: `k${Math.random()}`, since: Date.now() - 16_000, waiting: false, ...o });
  const slow = renderToStaticMarkup(h(LiveHint, { activity: act({}) }));
  assert.match(slow, /data-run-hint="slow"/);
  assert.match(slow, /这一步比较慢/);
  assert.doesNotMatch(slow, /sr-only|aria-live/);
  assert.match(renderToStaticMarkup(h(LiveHint, { activity: act({ since: Date.now() - 61_000 }) })), /data-run-hint="long"[^]*1 分多钟/);
  assert.equal(renderToStaticMarkup(h(LiveHint, { activity: act({ since: Date.now() - 5_000 }) })), "");
  assert.equal(renderToStaticMarkup(h(LiveHint, { activity: act({ kind: "question", waiting: true }) })), "");
  assert.equal(renderToStaticMarkup(h(LiveHint, { activity: null })), "");
});

test("收起的图标栏：有新结果时出现一个带墨靛点的按钮，名字里写数量；点了去最新的那个（正在看的、等你处理的不算）", async () => {
  const { nextUnreadSession } = await import("../src/app/unread.ts");
  const b = {
    unreadSessions: 2,
    recentSessions: [
      { id: "old", unread: true, updatedAt: 1 },
      { id: "new", unread: true, updatedAt: 3 },
      { id: "wait", unread: true, updatedAt: 9, activeRun: "r", activeRunStatus: "awaiting_approval" },
    ],
    activeSessions: [{ id: "wait", activeRun: "r", activeRunStatus: "awaiting_approval" }],
  } as any;
  assert.equal(nextUnreadSession(b, null)?.id, "new");
  assert.equal(nextUnreadSession(b, "new")?.id, "old");
  assert.equal(nextUnreadSession({ recentSessions: [] }, null), null);
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../src/app/SidebarRail.tsx", import.meta.url), "utf8");
  assert.match(src, /label=\{t\("\{n\} 个新结果", \{ n: unread \}\)\}/);
  assert.match(src, /data-rail-unread[^>]*bg-accent-ink/);
});

test("试用会话按「工作空间 + 人 + Agent」记在本机：刷新后接回；换人、换 Agent 不串；重新开始清掉", async () => {
  const mem = new Map<string, string>();
  (globalThis as any).localStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
  try {
    const { readTrialSession, rememberTrialSession, forgetTrialSession } = await import("../src/features/agents/debug.ts");
    const me = { workspaceId: "ws", userId: "u1", agentId: "a1" };
    assert.equal(readTrialSession(me), null);
    rememberTrialSession(me, "session_1");
    assert.equal(readTrialSession(me), "session_1");
    assert.equal(readTrialSession({ ...me, userId: "u2" }), null, "别人不接回");
    assert.equal(readTrialSession({ ...me, agentId: "a2" }), null, "别的 Agent 不接回");
    forgetTrialSession(me);
    assert.equal(readTrialSession(me), null);
  } finally {
    delete (globalThis as any).localStorage;
  }
});

// ---- 走查偶发失败（fix/run-status-flaky）：署名计时与 15 秒说明各用各的 setInterval、各记各的阶段开始，
// 说明已经按自己的时钟到了 15 秒、署名的时钟还没走到 → 同一屏上「这一步比较慢」配「· 14 秒」。
test("同一阶段的计时与说明共用一个时钟：后挂上的也拿同一个 now、每一下同时走；对齐阶段开始的整秒；不在走时是当前时间", async () => {
  const { createTickers, formatElapsed, waitHint } = await import("../src/features/conversation/runActivity.ts");
  let t0 = 10_000;
  const timers = new Map<number, { at: number; fn: () => void }>();
  let seq = 0;
  const clock = {
    now: () => t0,
    setTimeout: (fn: () => void, ms: number) => (timers.set(++seq, { at: t0 + ms, fn }), seq),
    clearTimeout: (h: unknown) => void timers.delete(h as number),
  };
  // 把时间拨到 to，途中到点的定时器按时刻顺序触发
  const advance = (to: number) => {
    for (;;) {
      const due = [...timers.entries()].filter(([, x]) => x.at <= to).sort((x, y) => x[1].at - y[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      t0 = due[1].at;
      due[1].fn();
    }
    t0 = to;
  };
  const tickers = createTickers(clock);
  const start = 9_700; // 阶段开始（服务端时间），比挂上时早 0.3 秒
  const status: number[] = [];
  const hint: number[] = [];
  const offA = tickers.subscribe(start, (n) => status.push(n));
  advance(10_400); // 0.4 秒后说明那一行才挂上
  const offB = tickers.subscribe(start, (n) => hint.push(n));
  assert.equal(tickers.now(start), 10_000, "后挂上的拿到的是共用的 now，不是自己的当前时间");
  advance(start + 15_000);
  assert.deepEqual(status.slice(0, 2), [10_700, 11_700], "对齐阶段开始的整秒（start + 1 秒、+ 2 秒……）");
  assert.equal(status.at(-1), start + 15_000, "第 15 秒那一刻就更新");
  assert.deepEqual(hint, status, "每一下两边拿到同一个值");
  const n = hint.at(-1)! - start;
  assert.ok(waitHint(n) && formatElapsed(n) === "15 秒", "说明出现的那一刻，计时写 15 秒");
  offA();
  offB();
  assert.equal(timers.size, 0, "没人订阅就停");
  t0 = 99_000;
  assert.equal(tickers.now(start), 99_000, "不在走时是当前时间");
});

test("阶段开始时刻：同一阶段只定一次（之后 since 变了也不动）；换阶段重算；运行结束清掉，下一次同名阶段重新算", async () => {
  const { nextPhaseStart } = await import("../src/features/conversation/runActivity.ts");
  const act = (key: string, since: number | null) => ({ kind: "think" as const, text: "", key, since, waiting: false });
  let s = nextPhaseStart(null, act("think", null), 100);
  assert.deepEqual(s, { key: "think", at: 100 }, "不知道开始时间：用看到它的时刻");
  s = nextPhaseStart(s, act("think", 5_000), 200);
  assert.equal(s?.at, 100, "同一阶段不跟着 since 变");
  s = nextPhaseStart(s, act("tool:s1", 300), 400);
  assert.equal(s?.at, 300, "换阶段用服务端时间");
  s = nextPhaseStart(s, null, 500);
  assert.equal(s, null, "运行结束清掉");
  assert.equal(nextPhaseStart(s, act("think", 9_000), 600)?.at, 9_000, "下一次运行的「正在思考」不沿用上一次的开始时刻");
});
