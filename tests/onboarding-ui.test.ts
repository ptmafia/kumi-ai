// 对话式上手在会话页里的样子（src/features/onboarding）：哪一条能点、「接着做」什么时候出、每一步的控件；
// 会话详情里的 kumi.onboarding 说明变成一条 Kumi 的话；首页不再有新用户卡。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { initialState, ONBOARDING_NOTE_TYPE, type OnboardingNoteDetails, type OnboardingState } from "../shared/onboarding.ts";
import { activeNoteId, resumeView, stepNumber } from "../src/features/onboarding/model.ts";
import { OnboardingNote } from "../src/features/onboarding/OnboardingNote.tsx";
import { OnboardingProvider, type OnboardingApi } from "../src/features/onboarding/OnboardingContext.tsx";
import { buildTurns } from "../src/features/conversation/model.ts";

const note = (id: string, data: Partial<OnboardingNoteDetails> & { step: OnboardingNoteDetails["step"] }) => ({ type: "onboarding", id, data: { v: 1, text: "…", ...data } as OnboardingNoteDetails });
const st = (o: Partial<OnboardingState>): OnboardingState => ({ ...initialState("owner"), ...o });
const api = (state: OnboardingState, activeId: string | null, o: Partial<OnboardingApi> = {}): OnboardingApi => ({ state, activeId, busy: null, focusNext: false, consumeFocus: () => {}, act: async () => true, resume: async () => {}, canSend: true, describing: null, describe: async () => true, ...o });
const render = (data: OnboardingNoteDetails, value: OnboardingApi | null, id = "n1") => renderToStaticMarkup(h(OnboardingProvider, { value, children: h(OnboardingNote, { id, data, onAsk: () => {} }) }));

test("能点的那一条：会话里最后一条、步骤等于当前步骤；之前问过的同一步只留文字", () => {
  const turns = [{ items: [note("a", { step: "role" }), note("b", { step: "connect" })] }, { items: [{ type: "text", id: "t" }, note("c", { step: "connect" })] }];
  assert.equal(activeNoteId(turns, st({ current: "connect" })), "c");
  assert.equal(activeNoteId(turns, st({ current: "today" })), null);
  assert.equal(activeNoteId(turns, st({ current: null })), null);
});

test("「接着做」：中途问了别的、上手停着时出；在等建规则 / 试一个那次运行、运行中、关掉过、走完了都不出", () => {
  const s = st({ current: "today", done: ["role", "connect", "answer"] });
  const atEnd = [{ items: [note("x", { step: "today" })] }];
  const typed = [{ items: [note("x", { step: "today" })] }, { items: [{ type: "text", id: "t" }] }];
  assert.equal(resumeView(atEnd, s, { dismissed: false, running: false }), null);
  assert.deepEqual(resumeView(typed, s, { dismissed: false, running: false }), { step: "today", left: 2, title: "以后不用你来问" });
  assert.equal(resumeView(typed, s, { dismissed: true, running: false }), null);
  assert.equal(resumeView(typed, s, { dismissed: false, running: true }), null);
  assert.equal(resumeView(typed, { ...s, await: { kind: "today", text: "x", at: 1, check: "daily@09:00" } }, { dismissed: false, running: false }), null);
  assert.equal(resumeView(typed, { ...s, current: null }, { dismissed: false, running: false }), null);
});

test("步骤编号按这条线算（① ② ③…），收尾那一句没有", () => {
  assert.equal(stepNumber(st({}), "role"), "①");
  assert.equal(stepNumber(st({}), "today"), "⑤");
  assert.equal(stepNumber({ track: "member" }, "try"), "④");
  assert.equal(stepNumber(st({}), "closing"), null);
});

test("角色这一步：能点时是一组快捷回复（含「直接开始」），之前的那条只留文字；用户点的显示在下一条上方", () => {
  const data = { v: 1, step: "role", text: "先问一句：你平时主要负责什么？", roles: ["ads", "ecommerce", "content", "lead"] } as OnboardingNoteDetails;
  const on = render(data, api(st({}), "n1"));
  assert.match(on, /role="group" aria-label="你平时主要负责什么"/);
  for (const x of ["广告投放", "电商运营", "内容 / 社媒", "管团队、看全局", "直接开始"]) assert.match(on, new RegExp(x));
  assert.match(on, /① 认识你/);
  const off = render(data, api(st({ current: "connect" }), "other"));
  assert.doesNotMatch(off, /data-onboarding-controls/);
  const next = render({ v: 1, step: "connect", text: "好。", reply: "广告投放", platforms: ["meta", "shopify", "ptengine"] }, api(st({ current: "connect" }), "n1"));
  assert.match(next, /data-onboarding-reply[^>]*>广告投放</);
  // 接数据：三个平台方块 + 上传表格，次要的「先用示例数据看看」「以后再接」
  for (const x of ["Meta", "Shopify", "Ptengine", "上传表格", "只读 · 填令牌", "只读 · 授权", "先用示例数据看看", "以后再接"]) assert.match(next, new RegExp(x));
});

test("第一个答案：卡片上的数、与前一周比、出处；示例数据标明，能回到接数据", () => {
  const answer = { kind: "result", title: "上周 · Meta", kpis: [{ label: "花费", value: 1400, format: "currency", currency: "USD", previous: 1400, change: 0 }, { label: "ROAS（平台口径）", value: 2.25, format: "ratio", previous: 2.9, change: -0.22, goodWhen: "up" }, { label: "最拖后腿", value: null, format: "text", previous: null, change: null, text: "秋季清仓 F" }], sentence: "接好了。", source: "花费 · 平台口径 · 默认口径 · 实时 · 只含 Meta", questions: ["上周哪个活动 ROAS 最低？"] } as any;
  const html = render({ v: 1, step: "answer", text: "接好了。", answer, connected: "Meta" } as OnboardingNoteDetails, api(st({ current: "today" }), null));
  assert.match(html, /Meta 已连接 · 只读/);
  assert.match(html, /data-onboarding-answer/);
  assert.match(html, /\$1,400/);
  assert.match(html, /秋季清仓 F/);
  assert.match(html, /text-err-fg[^>]*>比前一周 -22%/, "ROAS 跌了：标坏");
  assert.match(html, /来源：花费 · 平台口径/);
  assert.match(html, /上周哪个活动 ROAS 最低？/);
  const sample = render({ v: 1, step: "answer", text: "", answer: { ...answer, sample: true, questions: [] } } as OnboardingNoteDetails, api(st({ current: "invite", skipped: ["connect", "answer"] }), null));
  assert.match(sample, /示例数据/);
  assert.match(sample, /接上我的数据/);
});

test("「今天」这一步：推荐的那个是实心的「好，每天早上 09:00」，另有「换个时间」「先不用」；只讲清楚的那种没有按钮", () => {
  const html = render({ v: 1, step: "today", text: "要不要…", rule: { sentence: "x", time: "09:00" } }, api(st({ current: "today" }), "n1"));
  assert.match(html, /bg-ink[^"]*"[^>]*>(<[^>]+>)*<span>好，每天早上 09:00/);
  assert.match(html, /换个时间/);
  assert.match(html, /先不用/);
  const explain = render({ v: 1, step: "today", text: "以后每天早上…" }, api(st({ current: "today" }), "n1"));
  assert.doesNotMatch(explain, /data-onboarding-controls/);
});

test("团队口径：最多三条 +「看完整口径」；试一个：三个问题，运行中不能点", () => {
  const rules = render({ v: 1, step: "rules", text: "先说几件…", rules: ["ROAS、转化、花费用平台口径", "一周从周一开始"], ontologyId: "o1" }, api(st({ track: "member", current: "try" }), null));
  assert.match(rules, /aria-label="团队口径"/);
  assert.match(rules, /看完整口径/);
  const tryHtml = render({ v: 1, step: "try", text: "…", questions: ["a?", "b?", "c?"] }, api(st({ track: "member", current: "try" }), "n1", { canSend: false }));
  assert.equal((tryHtml.match(/disabled=""/g) ?? []).length, 3, "三个问题在运行中都不能点（「以后再说」照常）");
});

test("会话详情里的 kumi.onboarding 说明 → 一条 Kumi 的话（不是用户消息）", () => {
  const details: OnboardingNoteDetails = { v: 1, step: "role", text: "你好" };
  const turns = buildTurns({ messages: [{ id: "m1", role: "custom", content: "（上手引导）", data: { role: "custom", customType: ONBOARDING_NOTE_TYPE, details, display: true }, runId: "", createdAt: 1 }], running: false, partial: "", tools: [], approvals: [], notices: [] } as never);
  assert.equal(turns.length, 1);
  assert.equal(turns[0].user, null);
  assert.deepEqual(turns[0].items, [{ type: "onboarding", id: "m1", data: details }]);
});

test("首页：不再有新用户卡（上手改在对话里），第一次进来换到「开始使用 Kumi」；会话页挂着上手与「接着做」", () => {
  const home = readFileSync(new URL("../src/features/home/HomePage.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(home, /OnboardingCard|data-home-onboarding/);
  assert.match(home, /useOnboardingLanding\(ws/);
  const page = readFileSync(new URL("../src/features/conversation/ConversationPage.tsx", import.meta.url), "utf8");
  assert.match(page, /<OnboardingProvider value=\{onboarding\.api\}>/);
  assert.match(page, /<OnboardingResume /);
});

// ---------------------------------------------------------------- 孵化你的 Kumi（docs/superpowers/specs/2026-10-25-hatch-your-kumi-design.md）

const hatchNote = (): OnboardingNoteDetails =>
  ({
    v: 1,
    step: "hatch",
    text: "好，按广告投放的节奏，你的 Kumi 长出来了…",
    reply: "广告投放",
    hatch: { role: "ads", name: "增长小队", platform: "meta", config: { sidebar: { promoted: [{ kind: "nav", key: "automations" }, { kind: "nav", key: "connections" }] }, today: { sections: ["pending", "anomaly", "rule", "connection"] } } },
  }) as OnboardingNoteDetails;

test("孵化确认卡（能点）：第一行起名字（默认工作空间名）、迷你预览一块块长出来、每格写清现在有 / 接上后亮起；主按钮「就用这个，接上 Meta」和三个次要出口", () => {
  const html = render(hatchNote(), api(st({ current: "hatch", role: "ads" }), "n1"));
  assert.match(html, /② 长出你的 Kumi/);
  assert.match(html, /给它起个名字/);
  assert.match(html, /<input[^>]*value="增长小队"/);
  assert.match(html, /data-hatch-preview/);
  assert.ok((html.match(/hatch-grow/g) ?? []).length >= 6, "侧栏与四个板块逐块长出");
  for (const x of ["自动化", "连接与能力", "等你处理的事", "现在就有", "接上 Meta 后亮起", "建好第一条自动规则后亮起", "就用这个，接上 Meta", "改一改", "换个平台", "先用示例数据看看", "以后再接", "团队默认的界面（第 1 版）"]) assert.match(html, new RegExp(x), x);
  assert.match(html, /bg-ink[^"]*"[^>]*>(<[^>]+>)*<span>就用这个，接上 Meta/, "主按钮是实心的");
});

test("孵化确认卡（已经确认过）：显示确认时起的名字（不是卡片写下时的旧名字）", () => {
  const html = render({ ...hatchNote(), hatch: { ...hatchNote().hatch!, name: "Nathan的工作空间" } }, api(st({ current: "connect", role: "ads", hatch: { startedAt: 0, confirmedAt: 1, name: "增长小队" } }), "other"));
  assert.match(html, /<h3[^>]*>增长小队<\/h3>/);
  assert.doesNotMatch(html, /Nathan的工作空间/);
});

test("同一段对话里两张诞生记录：标题的 id 不重复", () => {
  const birth = { name: "x", start: 0, ms: 1000, items: [], next: [], cells: { ui: "lit", connection: "lit", ontology: "lit", rule: "waiting" } as const, skipped: [] };
  const one = render({ v: 1, step: "birth", text: "", birth } as OnboardingNoteDetails, api(st({ current: null }), null), "a");
  const two = render({ v: 1, step: "birth", text: "", birth } as OnboardingNoteDetails, api(st({ current: null }), null), "b");
  const id = (h: string) => h.match(/aria-labelledby="([^"]+)"/)![1];
  assert.notEqual(id(one), "hatch-birth-title");
  assert.ok(id(one).length > 0 && id(two).length > 0);
});

test("孵化确认卡（已经确认过）：名字只是文字，没有输入框、按钮，也不再播组装动画", () => {
  const html = render(hatchNote(), api(st({ current: "connect", role: "ads" }), "other"));
  assert.doesNotMatch(html, /<input/);
  assert.doesNotMatch(html, /data-onboarding-controls/);
  assert.doesNotMatch(html, /hatch-grow/);
  assert.match(html, /增长小队/);
});

test("诞生记录：「增长小队 从 0 到 1 用了 2 分 5 秒」、按时间列出长出来的资产（每项能点开，示例标明）、还能长出来的", () => {
  const birth = {
    name: "增长小队",
    start: 0,
    ms: 125_000,
    items: [
      { kind: "ui", at: 1000, label: "团队默认 v1", route: { name: "asset", assetId: "a1" } },
      { kind: "connection", at: 40_000, label: "Meta", route: { name: "connection", id: "i1" } },
      { kind: "answer", at: 60_000, label: "上周的数", sample: true, route: { name: "answer" } },
    ],
    next: [{ label: "接上真实数据", resume: true }, { label: "建第一条自动规则", send: "帮我建一条每天检查的自动规则" }],
    cells: { ui: "lit", connection: "lit", ontology: "waiting", rule: "waiting" },
    skipped: [],
  };
  const html = render({ v: 1, step: "birth", text: "这些都在资产库里…", birth } as OnboardingNoteDetails, api(st({ current: "invite", hatch: { startedAt: 0 } }), null));
  assert.match(html, /增长小队 已经长出 2\s\/ 4\s· 用了 2\s分 5\s秒/);
  assert.match(html, /data-hatch-birth/);
  assert.equal((html.match(/data-birth-item/g) ?? []).length, 3);
  for (const x of ["界面", "团队默认 v1", "连接", "Meta", "第一个答案", "（示例）", "还能长出来的", "接上真实数据", "建第一条自动规则"]) assert.match(html, new RegExp(x), x);
  assert.doesNotMatch(html, /[①②③④⑤⑥]/, "诞生记录没有编号");
});

test("成员的界面微调：现有的界面对比卡 +「只改我的」「不用了」", () => {
  const base = { sidebar: { promoted: [{ kind: "nav", key: "automations" }] }, today: { sections: ["pending", "connection"] } };
  const after = { ...base, sidebar: { promoted: [{ kind: "nav", key: "automations" }, { kind: "nav", key: "ontology" }] } };
  const html = render({ v: 1, step: "tune", text: "…", tune: { before: base, after, labels: {} } } as OnboardingNoteDetails, api(st({ track: "member", current: "tune" }), "n1"));
  assert.match(html, /data-ui-pane="sidebar-after"/);
  assert.match(html, /只改我的/);
  assert.match(html, /不用了/);
});
