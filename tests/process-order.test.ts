/**
 * 运行中过程与卡片的先后（静态稿 kumi-mockups/process-order.html，workLayout.ts 头部「分段」）：
 * 卡片 / 确认卡 / 提问 / 应用界面之后的新过程另起一段工作卡片，排在那个块下面；前一段收成一行摘要；计数按段；
 * 失败的结局按全轮判断；被替换的卡片不分段、收成一行放在替换它的卡片前面；运行中正在写的短句在最后一段；
 * 历史会话同样分段；底部「正在做」细条（liveNow）。
 * 夹具 tests/fixtures/process-order-sessions.json：真实复测 r2 q4b（出卡后接着取数）、r6 q4b / q1 / q8、r7 q7（同一张卡连发三次）的会话，
 * 非卡片工具的结果截短到 200 字（只影响步骤详情，不影响分组）。
 * 只改界面怎么排：buildTurns 的输出不变（摘要锁住），workLayout 不改它收到的 Turn。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buildTurns, type BuildInput } from "../src/features/conversation/model.ts";
import { createLabeler } from "../src/features/conversation/labels.ts";
import { workLayout, liveNow, type BodyItem } from "../src/features/conversation/workLayout.ts";
import { Transcript } from "../src/features/conversation/Transcript.tsx";
import { LiveStrip } from "../src/features/conversation/LiveStrip.tsx";
import type { Turn } from "../src/features/conversation/types.ts";

const S = JSON.parse(readFileSync(new URL("./fixtures/process-order-sessions.json", import.meta.url), "utf8")) as Record<string, { messages: any[] }>;
const label = createLabeler([] as any, new Map());
const build = (messages: any[], o: Partial<BuildInput> = {}) => buildTurns({ messages, running: false, partial: "", tools: {}, approvals: [], notices: [], error: null, label, ...o });

let seq = 0;
const at = () => 1_700_000_000_000 + ++seq * 1000;
const user = (text: string): any => ({ id: `u${++seq}`, role: "user", content: text, data: { role: "user", content: [{ type: "text", text }] }, runId: "r1", createdAt: at() });
const asst = (text: string | null, calls: { id: string; name: string; args?: any }[] = []): any => ({
  id: `a${++seq}`,
  role: "assistant",
  content: text ?? "",
  data: { role: "assistant", content: [...(text ? [{ type: "text", text }] : []), ...calls.map((c) => ({ type: "toolCall", id: c.id, name: c.name, arguments: c.args ?? {} }))], timestamp: at() },
  runId: "r1",
  createdAt: at(),
});
const result = (id: string, name: string, o: { text?: string; isError?: boolean; durationMs?: number; details?: any } = {}): any => ({
  id: `t-${id}`,
  role: "toolResult",
  content: o.text ?? "ok",
  data: { role: "toolResult", toolCallId: id, toolName: name, content: [{ type: "text", text: o.text ?? "ok" }], isError: !!o.isError, timestamp: at(), durationMs: o.durationMs ?? 1000, ...(o.details ? { details: o.details } : {}) },
  runId: "r1",
  createdAt: at(),
});
/** 卡片的 details：借真实会话 r6 q1 最后那张卡（完整的字段），换个标题 */
const REAL_CARD = S.r6q1.messages.filter((m) => m.role === "toolResult" && m.data.toolName === "show_card").at(-1).data.details;
const card = (title: string, _rows: string[]) => { const d = structuredClone(REAL_CARD); d.card.title = title; return d; };
/** body 的形状：work#段号、card、text(开头几个字)… */
const shape = (body: BodyItem[]) =>
  body.filter((i) => i.type !== "step_outputs").map((i) => (i.type === "work" ? `work#${i.segment}` : i.type === "superseded" ? `superseded×${i.cards.length}` : i.type === "text" ? `text` : i.type));

/** 取数 → 出卡 → 再取数 → 回答（历史） */
const cardThenFetch = () => [
  user("上周 ROAS 最差的 3 个活动为什么差？"),
  asst("先按活动算 ROAS。", [{ id: "m1", name: "compute_metric", args: { metric: "roas" } }]),
  result("m1", "compute_metric", { durationMs: 12_000 }),
  asst(null, [{ id: "s1", name: "show_card", args: {} }]),
  result("s1", "show_card", { details: card("ROAS 最差的 3 个活动", ["A", "B", "C"]) }),
  asst("接着看原因。", [{ id: "m2", name: "query_objects", args: {} }]),
  result("m2", "query_objects", { durationMs: 3000 }),
  asst(null, [{ id: "m3", name: "compute_metric", args: { metric: "spend" } }]),
  result("m3", "compute_metric", { durationMs: 21_000 }),
  asst("三个活动的花费都花在合集页上。"),
];

test("buildTurns 的输出不变（真实会话的摘要锁住）；workLayout 不改它收到的 Turn", () => {
  const want: Record<string, string> = { r2q4b: "dab804215222ed36", r6q4b: "16ad565a8a393b19", r6q8: "77c4c0757fc9c3b3", r7q7: "33ef8a10f524a80a", r6q1: "99dcc3a85c545b78" };
  for (const [k, v] of Object.entries(S)) {
    const turns = build(v.messages);
    assert.equal(createHash("sha256").update(JSON.stringify(turns)).digest("hex").slice(0, 16), want[k], k);
    const before = JSON.stringify(turns);
    for (const t of turns) workLayout(t);
    assert.equal(JSON.stringify(turns), before, `${k}：workLayout 不改 Turn`);
  }
});

test("没有卡片的一轮仍是一张工作卡片", () => {
  const [turn] = build([user("查一下"), asst("先取数。", [{ id: "c1", name: "compute_metric" }]), result("c1", "compute_metric"), asst("再看明细。", [{ id: "c2", name: "query_objects" }]), result("c2", "query_objects"), asst("结论：一切正常。")]);
  const l = workLayout(turn);
  assert.equal(l.segments.length, 1);
  assert.deepEqual(shape(l.body), ["work#0", "text"]);
  assert.equal(l.segments[0].rows.length, 2);
});

test("卡片之后的步骤另成一段，排在卡片下面；最终回答在最后一段之后", () => {
  const [turn] = build(cardThenFetch());
  const l = workLayout(turn);
  assert.deepEqual(shape(l.body), ["work#0", "card", "work#1", "text"]);
  assert.deepEqual(l.segments.map((s) => s.rows.map((r) => r.steps.map((x) => x.id))), [[["m1"]], [["m2", "m3"]]]);
  assert.equal(l.answerMarkdown, "三个活动的花费都花在合集页上。");
  // 合计照旧（输入框下的状态行、旧调用方）：全部的行
  assert.equal(l.card!.rows.length, 2);
});

test("真实会话 r2 q4b：出了第一张卡后接着取数——运行中新步骤在卡片下面的第二段里，前一段收成摘要", () => {
  const msgs = S.r2q4b.messages;
  const firstCard = msgs.findIndex((m) => m.role === "toolResult" && m.data.toolName === "show_card");
  const nextCall = msgs.findIndex((m, k) => k > firstCard && m.role === "assistant" && m.data.content.some((b: any) => b.type === "toolCall" && b.name === "compute_metric"));
  const [turn] = build(msgs.slice(0, nextCall + 1), { running: true }).slice(-1);
  const l = workLayout(turn);
  const sh = shape(l.body);
  assert.equal(sh.filter((x) => x.startsWith("work")).length, 2, sh.join(" "));
  assert.ok(sh.indexOf("card") < sh.indexOf("work#1"), "第二段在卡片下面");
  const [first, last] = l.segments;
  assert.equal(first.state, "done", "前一段收成摘要");
  assert.ok(first.summary.length > 0);
  assert.equal(last.state, "running");
  assert.ok(last.current >= 0 && last.rows[last.current].status === "running", "正在跑的这一步在最后一段里");
  // 底部细条说的就是这一步
  const now = liveNow([turn])!;
  assert.equal(now.rowId, last.rows[last.current].id);
});

test("前一段收成摘要：这段做了什么 + 步数 + 用时，可展开（aria-expanded=false）；最后一段运行中展开", () => {
  const msgs = cardThenFetch().slice(0, 8); // m3 已发出、还没结果
  const turns = build(msgs, { running: true });
  const l = workLayout(turns[0]);
  assert.equal(l.segments[0].summary, "先按活动算 ROAS");
  assert.equal(l.segments[0].durationMs, 12_000);
  const html = renderToStaticMarkup(
    h(Transcript as any, {
      turns,
      agent: { id: "a", kind: "agent", name: "Kumi", data: { color: "blue", system: "kumi" } },
      canEdit: true,
      running: true,
      artifacts: { sessionArtifacts: [], byId: new Map(), inText: new Map(), orphans: [] },
      liveStepIds: new Set<string>(),
      approvalView: () => ({ source: null, label: "", timeoutSeconds: 300 }),
      onDecide: async () => {},
      onReconnect: () => {},
      onOpenArtifact: () => {},
      variant: "page",
      liveRun: { activity: { kind: "tool", text: "正在调用…", key: "tool:m3", since: null, waiting: false }, reasoningMs: 0, startedAt: Date.now() - 40_000, waitedMs: 0, waitingSince: null },
      runInfo: () => undefined,
    }),
  );
  const cards = html.match(/<div data-work-card[^>]*>[\s\S]*?<button[^>]*data-work-toggle[^>]*>/g) ?? [];
  assert.equal(cards.length, 2);
  assert.match(cards[0], /data-work-state="done"/);
  assert.match(cards[0], /aria-expanded="false"/);
  assert.match(cards[1], /data-work-state="running"/);
  assert.match(cards[1], /aria-expanded="true"/);
  assert.match(html, /先按活动算 ROAS<\/span><span data-work-meta[^>]*>· 1 步 · 12 秒/);
  // 顶部不再有跨段的大汇总：第二段从第 1 步数起
  assert.match(html, /第 1 步/);
});

test("「N 个失败」按段各自统计", () => {
  const [turn] = build([
    user("发布一下"),
    asst(null, [{ id: "p1", name: "publish_app", args: { name: "X" } }]),
    result("p1", "publish_app", { isError: true, text: "发布服务没响应" }),
    asst(null, [{ id: "s1", name: "show_card" }]),
    result("s1", "show_card", { details: card("发布情况", ["X"]) }),
    asst("接着检查。", [{ id: "b1", name: "bash" }]),
    result("b1", "bash"),
    asst("应用还没发布成功。"),
  ]);
  const l = workLayout(turn);
  assert.deepEqual(l.segments.map((s) => s.failed), [1, 0]);
  assert.equal(l.card!.failed, 1);
});

test("跨段重试判为「已重试」：前一段失败、后一段又做成了", () => {
  const [turn] = build([
    user("算一下"),
    asst(null, [{ id: "m1", name: "compute_metric", args: { metric: "roas" } }]),
    result("m1", "compute_metric", { isError: true, text: "参数不对" }),
    asst(null, [{ id: "s1", name: "show_card" }]),
    result("s1", "show_card", { details: card("先看花费", ["A"]) }),
    asst(null, [{ id: "m2", name: "compute_metric", args: { metric: "roas" } }]),
    result("m2", "compute_metric"),
    asst("ROAS 是 2.3。"),
  ]);
  const l = workLayout(turn);
  assert.equal(l.segments.length, 2);
  assert.equal(l.outcomes.get("m1"), "retried");
  assert.deepEqual(l.segments.map((s) => s.failed), [0, 0]);
});

test("提问之后分段；确认（运行中等你确认、之后还有步骤）之后分段", () => {
  const [tq] = build([
    user("建个应用"),
    asst("先看看已有的数据。", [{ id: "c1", name: "describe_ontology" }]),
    result("c1", "describe_ontology"),
    asst(null, [{ id: "q1", name: "ask_user", args: { title: "用哪个？", form: { type: "object", properties: {} } } }]),
    result("q1", "ask_user", { details: { kind: "question", status: "answered", values: { a: "订单" } } }),
    asst("按订单来。", [{ id: "c2", name: "query_objects" }]),
    result("c2", "query_objects"),
    asst("建好了。"),
  ]);
  assert.deepEqual(shape(workLayout(tq).body), ["work#0", "question", "work#1", "text"]);
  // 确认卡只在等你的时候存在：后面再有步骤（例如同时进行的子任务）时，排在确认卡下面
  const steps = (id: string, toolName: string, status: any) => ({ type: "steps", id: `st-${id}`, steps: [{ id, name: toolName, toolName, kind: "tool", kindLabel: "", args: {}, argsSummary: "", status, children: [] }] });
  const turn: Turn = {
    id: "t",
    user: null,
    running: true,
    items: [steps("x1", "compute_metric", "done"), steps("x2", "onto_pause", "awaiting"), { type: "approvals", id: "ap", approvals: [] }, steps("x3", "query_objects", "running")] as any,
  };
  const l = workLayout(turn);
  assert.deepEqual(shape(l.body), ["work#0", "approvals", "work#1"]);
  assert.equal(l.segments[1].rows[0].steps[0].id, "x3");
});

test("被替换的卡片（真实会话 r7 q7：同一张卡连发三次，卡片上下各一段几乎一样的结论）：一轮只留最终那张卡、一段最终回答，「已被取代」收成一条", () => {
  const [turn] = build(S.r7q7.messages);
  const l = workLayout(turn);
  assert.deepEqual(shape(l.body), ["work#0", "superseded×2", "card", "text"]);
  assert.equal(l.segments.length, 1, "被替换的卡片不分段");
  assert.match(l.answerMarkdown, /^本周明显在收量：上周七天合计/);
  assert.doesNotMatch(l.answerMarkdown, /截至 10\/16 五天花了/);
  const html = renderToStaticMarkup(
    h(Transcript as any, {
      turns: [turn],
      agent: { id: "a", kind: "agent", name: "Kumi", data: { color: "blue", system: "kumi" } },
      canEdit: true,
      running: false,
      artifacts: { sessionArtifacts: [], byId: new Map(), inText: new Map(), orphans: [] },
      liveStepIds: new Set<string>(),
      approvalView: () => ({ source: null, label: "", timeoutSeconds: 300 }),
      onDecide: async () => {},
      onReconnect: () => {},
      onOpenArtifact: () => {},
      variant: "page",
      runInfo: () => ({ status: "completed", durationMs: 60_000, reasoningMs: 0 }),
    }),
  );
  assert.equal((html.match(/data-superseded/g) ?? []).length, 1, "只有一条「已被取代」");
  assert.match(html, /之前的 2 张已被下面的卡片取代/);
  assert.equal((html.match(/prose-chat/g) ?? []).length, 1, "只有一段回答");
});

test("被替换的卡片（真实会话 r6 q4b / q1 / q8）：替换它的卡片之前收成一条，被退回又重发的那一步留在前一段，不另起一段", () => {
  for (const k of ["r6q4b", "r6q1", "r6q8"]) {
    const [turn] = build(S[k].messages);
    const l = workLayout(turn);
    assert.equal(l.segments.length, 1, k);
    const sh = shape(l.body);
    assert.equal(sh.filter((x) => x.startsWith("superseded")).length, 1, `${k}: ${sh.join(" ")}`);
    assert.equal(sh[sh.indexOf(sh.find((x) => x.startsWith("superseded"))!) + 1], "card", `${k}：紧挨着替换它的卡片`);
    assert.equal(sh.at(-1), "text");
  }
});

test("运行中正在写的短句（当前一行）放在最后一段里", () => {
  const msgs = cardThenFetch().slice(0, 5);
  const [turn] = build(msgs, { running: true, partial: "我再看看另一个口径。" });
  const l = workLayout(turn);
  assert.deepEqual(shape(l.body), ["work#0", "card", "work#1"]);
  const last = l.segments.at(-1)!;
  assert.equal(last.rows.at(-1)!.text, "我再看看另一个口径。");
  assert.equal(last.rows.at(-1)!.streaming, true);
  assert.equal(last.state, "running");
});

test("历史会话（运行结束后再打开）按同样的先后分段；与运行中最后看到的排列一致", () => {
  const live = workLayout(build(cardThenFetch().slice(0, 9), { running: true })[0]);
  const hist = workLayout(build(cardThenFetch())[0]);
  assert.deepEqual(shape(live.body).filter((x) => x !== "text"), shape(hist.body).filter((x) => x !== "text"));
  assert.deepEqual(hist.segments.map((s) => s.state), ["done", "done"]);
  // 多段时每段的标题是这段做了什么
  assert.deepEqual(hist.segments.map((s) => s.summary), ["先按活动算 ROAS", "接着看原因"]);
  // 真实会话 r2 q4b 在第二段取数时被停止（历史里的样子）：同样两段，停止原因在最后一段
  const msgs = S.r2q4b.messages;
  const firstCard = msgs.findIndex((m) => m.role === "toolResult" && m.data.toolName === "show_card");
  const nextCall = msgs.findIndex((m, k) => k > firstCard && m.role === "assistant" && m.data.content.some((b: any) => b.type === "toolCall" && b.name === "compute_metric"));
  const [stopped] = build(msgs.slice(0, nextCall + 1), { lastRun: { status: "cancelled", error: "用户停止了运行" } });
  const ls = workLayout(stopped, "stopped");
  assert.equal(ls.segments.length, 2);
  assert.deepEqual(ls.segments.map((s) => s.state), ["done", "stopped"]);
  assert.equal(ls.segments[1].reason, "用户停止了运行");
});

test("相邻同类步骤只在同一段里合并", () => {
  const [turn] = build([
    user("算"),
    asst(null, [{ id: "b1", name: "bash", args: { command: "npm run build" } }]),
    result("b1", "bash"),
    asst(null, [{ id: "s1", name: "show_card" }]),
    result("s1", "show_card", { details: card("构建", ["x"]) }),
    asst(null, [{ id: "b2", name: "bash", args: { command: "npm run build" } }]),
    result("b2", "bash"),
    asst(null, [{ id: "b3", name: "bash", args: { command: "npm run build" } }]),
    result("b3", "bash"),
    asst("好了。"),
  ]);
  const l = workLayout(turn);
  assert.deepEqual(l.segments.map((s) => s.rows.map((r) => r.steps.length)), [[1], [2]]);
  assert.equal(l.segments[1].rows[0].merged, true);
});

test("底部「正在做」：只在运行中、有进行中的一步时给；等你确认、运行结束后没有", () => {
  const running = build(cardThenFetch().slice(0, 8), { running: true });
  const n = liveNow(running)!;
  assert.equal(n.label, "接着看原因");
  assert.equal(liveNow(build(cardThenFetch())), null);
  const waiting = build([user("暂停"), asst(null, [{ id: "w1", name: "onto_pause", args: { id: "x" } }])], { running: true, approvals: [{ actionId: "a1", name: "暂停", tool: "onto_pause", agentId: "k", args: { id: "x" } }] });
  assert.equal(liveNow(waiting), null);
  // 有取数进度时复用 tool_progress 的说明；读屏只说在做什么（段数、秒数变化不播）
  const T = 1_700_000_000_000;
  const p = { items: [{ kind: "fetch", platform: "Meta", done: 3, total: 8 }], at: T, since: T - 21_000 } as any;
  const html = renderToStaticMarkup(h(LiveStrip, { now: { label: "取落地页", progress: p, rowId: "r", turnId: "t" }, since: T - 21_000, onJump: () => {}, nowMs: T }));
  assert.match(html, /取落地页/);
  assert.match(html, /正在从 Meta 取数 · 已取 3\/8 段 · 21 秒/);
  assert.match(html, /aria-live="polite"[^>]*>正在从 Meta 取数…</);
  assert.doesNotMatch(html, /aria-live="polite"[^>]*>[^<]*3\/8/);
  assert.match(html, /<button[^>]*data-live-strip/);
});

test("运行中卡片刚出来、下一段还没开始：上面那段收成摘要，「正在思考…」写在卡片下面", () => {
  const turns = build(cardThenFetch().slice(0, 5), { running: true });
  const l = workLayout(turns[0]);
  assert.equal(l.pending, true);
  assert.equal(l.segments[0].state, "done");
  const html = renderToStaticMarkup(
    h(Transcript as any, {
      turns,
      agent: { id: "a", kind: "agent", name: "Kumi", data: { color: "blue", system: "kumi" } },
      canEdit: true,
      running: true,
      artifacts: { sessionArtifacts: [], byId: new Map(), inText: new Map(), orphans: [] },
      liveStepIds: new Set<string>(),
      approvalView: () => ({ source: null, label: "", timeoutSeconds: 300 }),
      onDecide: async () => {},
      onReconnect: () => {},
      onOpenArtifact: () => {},
      variant: "page",
      liveRun: { activity: { kind: "think", text: "正在思考…", key: "think", since: null, waiting: false }, reasoningMs: 0, startedAt: Date.now(), waitedMs: 0, waitingSince: null },
      runInfo: () => undefined,
    }),
  );
  assert.ok(html.indexOf("data-work-thinking") > html.indexOf("data-card="), "在卡片下面");
  assert.match(html, /data-work-state="done"[\s\S]*先按活动算 ROAS/);
  assert.equal(liveNow(turns), null);
});
