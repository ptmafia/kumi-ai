/**
 * 乔布斯评审（kumi-research/2026-10-17-jobs-review.md）的前端呈现修复，fix/jobs-ui：
 * P0-7 名次列显示成 1.00、P1-5 窄屏表格把行名收进「更多」与「我做的选择」截断排除说明、P1-9 问答卡叫法与互斥选项、
 * P1-10 侧栏同名 / 截断标题、P2-2 KPI 标签重复、P2-3/P2-4「怎么算的」的版本号与缓存说明、P2-5 快速通道的过程行、
 * P2-11 图标栏文字，以及「该砍掉的」：思考 / 确认方式芯片、发送键提示、加入评估集、「+」菜单分组、首页本体术语、过程里的技能名。
 * 浏览器里 1440 / 1024 / 390 的几何由 kumi-research/jobs-review/after-ui 截图核对。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { tableDigits } from "../src/features/cards/format.ts";
import { formatCell } from "../src/features/cards/format.ts";
import { nameColumnKey, visibleColumns } from "../src/features/cards/bodies/Table.tsx";
import { awaitingText, runStatusCounts } from "../src/features/conversation/RunStatus.tsx";
import { SchemaForm } from "../src/components/SchemaForm.tsx";
import { clipTitle } from "../shared/session-title.ts";
import { sanitizeTitle } from "../server/engine/session-title.ts";
import { sameNameHints } from "../src/app/sessions.ts";
import { KpiBody, kpiLabelRedundant } from "../src/features/cards/bodies/Kpi.tsx";
import { sourceLabel } from "../src/features/cards/sources.ts";
import { dataText, techLine } from "../src/features/cards/explain.ts";
import { metricSourceLabel } from "../shared/ontology/labels.ts";
import { buildTurns, type BuildInput } from "../src/features/conversation/model.ts";
import { createLabeler } from "../src/features/conversation/labels.ts";
import { workLayout, quietStep } from "../src/features/conversation/workLayout.ts";
import { WorkCard } from "../src/features/conversation/WorkCard.tsx";
import { composerSettingsSummary } from "../src/features/conversation/Composer.tsx";
import { COMPOSER_HINT } from "../src/features/conversation/composerMode.ts";
import { AssistantText } from "../src/features/conversation/Messages.tsx";
import { suggestionView } from "../src/features/home/homeModel.ts";
import * as homeModel from "../src/features/home/homeModel.ts";
import { Assumptions } from "../src/features/conversation/Assumptions.tsx";
import { turnAssumptions } from "../src/features/conversation/assumptionView.ts";

const NUMERIC = new Set(["number", "currency", "percent"]);

test("P0-7 名次：不带单位的整数列不跟 ROAS 一起拉成两位小数；带小数的同类列照旧统一", () => {
  const columns = [
    { key: "rank", type: "number" },
    { key: "name", type: "text" },
    { key: "roas", type: "number" },
    { key: "spend", type: "currency", unit: "currency:USD" },
  ];
  const rows = [
    { rank: 1, name: "a", roas: 0.26, spend: 92.91 },
    { rank: 2, name: "b", roas: 0.37, spend: 109.91 },
    { rank: 3, name: "c", roas: 0.7, spend: 216.34 },
  ];
  const d = tableDigits(columns, rows, (t) => NUMERIC.has(t));
  assert.equal(d.get("rank"), 0, "名次按整数");
  assert.equal(formatCell(1, "number", undefined, d.get("rank")), "1");
  assert.equal(d.get("roas"), 2);
  assert.equal(formatCell(0.7, "number", undefined, d.get("roas")), "0.70");
  // 两列都是带小数的同类列：照旧取最多的位数
  const two = tableDigits([{ key: "a", type: "number" }, { key: "b", type: "number" }], [{ a: 1.5, b: 2.25 }], () => true);
  assert.deepEqual([two.get("a"), two.get("b")], [2, 2]);
  // 次数一类的整数列和别的整数列：各自 0 位
  const counts = tableDigits([{ key: "n", type: "number" }, { key: "m", type: "number" }], [{ n: 3, m: 4 }], () => true);
  assert.deepEqual([counts.get("n"), counts.get("m")], [0, 0]);
});

test("P1-5 窄屏表格：行名那一列（第一个文字列）永远留着，priority 只决定数字列的去留", () => {
  const columns = [
    { key: "rank", label: "名次", type: "number" as const },
    { key: "name", label: "广告活动", type: "text" as const },
    { key: "roas", label: "ROAS", type: "number" as const, priority: 1 as const },
    { key: "spend", label: "花费", type: "currency" as const, priority: 1 as const },
    { key: "value", label: "转化价值", type: "currency" as const },
  ];
  assert.equal(nameColumnKey(columns), "name");
  // 390 宽的卡片里大约 310px：放两列
  const narrow = visibleColumns(columns, 310, false);
  assert.deepEqual(narrow.shown.map((c) => c.key), ["name", "roas"]);
  assert.ok(narrow.hidden.some((c) => c.key === "spend"));
  // 只有一列的位置也留行名
  assert.deepEqual(visibleColumns(columns, 120, false).shown.map((c) => c.key), ["name"]);
  // 宽处照旧都放得下
  assert.equal(visibleColumns(columns, 900, false).hidden.length, 0);
  // 没有文字列时第一列算行名
  assert.equal(nameColumnKey([{ key: "d", label: "日期", type: "date" as const }, { key: "v", label: "v", type: "number" as const }]), "d");
  assert.equal(nameColumnKey([{ key: "a", label: "a", type: "number" as const }]), "a");
});

const sampleSteps = () => {
  const sample = { threshold: 40, zeroNumerator: 39, belowThreshold: 3, kept: 133, of: 175, numerator: "转化价值", denominator: "花费", dimension: "广告活动" };
  const value = { metric: { name: "platform_roas" }, period: { from: "2026-10-05", to: "2026-10-11" }, timezone: "Asia/Shanghai", rows: [], total: { value: 2 } };
  const details = { kind: "metric_trust", v: 1, period: { arg: "last_week", applies: true, weekStart: "monday", tzSource: "metric" }, sample };
  return [{ id: "c1", toolName: "compute_metric", name: "计算了 ROAS", args: { metric: "platform_roas", periodKind: "calendar", period: "last_week", order: "asc", limit: 5 }, status: "done", children: [], result: JSON.stringify(value), details }] as any[];
};

test("P1-5「我做的选择」：排除了哪些是结论的一部分，窄处单独一行显示，不只给读屏", () => {
  const views = turnAssumptions(sampleSteps(), "zh");
  const sample = views.find((v) => v.source.kind === "sample")!;
  assert.ok(sample, JSON.stringify(views));
  assert.equal(sample.keepWhy, true);
  assert.match(sample.why, /39 个没有转化价值/);
  const html = renderToStaticMarkup(h(Assumptions, { items: [sample] }));
  // 窄处单独一行（block），不是 sr-only；宽处接在值后面
  const why = /<span data-assumption-why="true" class="([^"]*)"/.exec(html)![1];
  assert.ok(!why.split(/\s+/).includes("sr-only"), why);
  assert.ok(why.split(/\s+/).includes("block"));
  // 时间范围这类来源仍然窄处只给读屏
  const period = views.find((v) => v.source.kind === "period")!;
  assert.ok(period);
  assert.equal(period.keepWhy, undefined);
  assert.match(renderToStaticMarkup(h(Assumptions, { items: [period] })), /sr-only @md\/assume:not-sr-only/);
});

test("P1-9 状态行：只在等提问时写「等你回答」，只在等确认时写「等你确认」，两样都有写「N 项等你处理」", () => {
  const c = runStatusCounts([], 1, 1);
  assert.equal(c.questions, 1);
  assert.equal(awaitingText(c), "等你回答");
  assert.equal(awaitingText(runStatusCounts([], 2, 2)), "2 项等你回答");
  assert.equal(awaitingText(runStatusCounts([], 1)), "等你确认");
  assert.equal(awaitingText(runStatusCounts([], 3, 0)), "3 项等你确认");
  assert.equal(awaitingText(runStatusCounts([], 2, 1)), "2 项等你处理");
});

test("P1-9 互斥选项：最多选 1 项的数组用单选（radio），不是复选框；没限制的多选照旧复选框", () => {
  const items = { enum: ["名字唯一的先出确认", "全部先等编号"] };
  const single = renderToStaticMarkup(h(SchemaForm, { schema: { type: "object", properties: { fallback: { type: "array", title: "拿不到编号的话怎么处理", maxItems: 1, items } } } as never, value: {}, onChange: () => {}, idPrefix: "q" }));
  assert.match(single, /role="radiogroup"/);
  assert.match(single, /role="radio"/);
  assert.doesNotMatch(single, /role="checkbox"/);
  const multi = renderToStaticMarkup(h(SchemaForm, { schema: { type: "object", properties: { fallback: { type: "array", title: "渠道", items } } } as never, value: {}, onChange: () => {}, idPrefix: "q" }));
  assert.match(multi, /role="checkbox"/);
});

test("P1-10 标题截断：截在中日文中间时不退到空格处把中文全丢掉（「Regina Pro 短靴…」不再是「Regina Pro…」）；英文照旧不切半个词", () => {
  assert.equal(clipTitle("Regina Pro 短靴各颜色库存件数查询", 16), "Regina Pro 短靴各颜…");
  assert.equal(sanitizeTitle("Regina Pro 短靴各颜色库存件数查询"), "Regina Pro 短靴各颜…");
  assert.equal(clipTitle("Summarize the quarterly marketing report for the board", 32), "Summarize the quarterly…");
  // 标点断开照旧
  assert.equal(clipTitle("今週のランディングページの転換率を診断して、改善案を三つ、優先度順に提案してください。", 32), "今週のランディングページの転換率を診断して、改善案を三つ…");
});

test("P1-10 侧栏同名会话：各带开始时间（今天写时刻、更早写日期 + 时刻），不重名的不带", () => {
  const now = new Date(2026, 9, 17, 12, 0).getTime();
  const at = (d: number, hh: number, mm: number) => new Date(2026, 9, d, hh, mm).getTime();
  const hints = sameNameHints(
    [
      { id: "a", name: "主推商品库存现状", createdAt: at(17, 9, 38) },
      { id: "b", name: "主推商品库存现状", createdAt: at(16, 7, 24) },
      { id: "c", name: "Meta上周花费", createdAt: at(17, 8, 0) },
    ],
    now,
  );
  assert.equal(hints.get("a"), "09:38");
  assert.match(hints.get("b")!, /10\/16.*07:24/);
  assert.equal(hints.has("c"), false);
  // 同名又在同一分钟开始：精确到秒
  const same = sameNameHints([{ id: "x", name: "上周最差广告活动", createdAt: at(17, 11, 22) + 5_000 }, { id: "y", name: "上周最差广告活动", createdAt: at(17, 11, 22) + 41_000 }], now);
  assert.deepEqual([same.get("x"), same.get("y")], ["11:22:05", "11:22:41"]);
});

test("P2-2 KPI：只有一项、标签就是卡片标题（或标题第一段）时不再写一遍标签（读屏照旧有）", () => {
  assert.equal(kpiLabelRedundant([{ label: "花费" }], "花费 · Meta"), true);
  assert.equal(kpiLabelRedundant([{ label: "花费" }], "花费"), true);
  assert.equal(kpiLabelRedundant([{ label: "ROAS（平台口径）" }], "ROAS (平台口径) · Meta"), true);
  assert.equal(kpiLabelRedundant([{ label: "花费" }, { label: "ROAS" }], "花费 · Meta"), false);
  assert.equal(kpiLabelRedundant([{ label: "转化价值" }], "花费 · Meta"), false);
  const card = { type: "kpi", title: "花费 · Meta", data: { items: [{ label: "花费", value: 10968, unit: "currency:USD" }] }, actions: [] } as any;
  const html = renderToStaticMarkup(h(KpiBody, { card, degraded: false, state: {}, setState: () => {}, readOnly: true }));
  assert.match(html, /<span data-kpi-label="true" class="sr-only">花费<\/span>/);
});

const metric = {
  name: "spend",
  title: "花费",
  version: 1,
  ontologyV: 13,
  perspective: "platform",
  scope: "core",
  mode: "live",
  platforms: ["Meta"],
  explain: { cacheAgeSeconds: 19, complete: true, timezone: "Asia/Shanghai" },
} as any;

test("P2-3 卡片「来源：」不写版本号（版本只在技术细节里）；给模型的出处也不带版本（fix/jobs-answer-text：免得回答里念出「平台口径 v1」），要版本时 versions: true", () => {
  const label = sourceLabel({ label: "计算指标", metric } as any, "zh");
  assert.doesNotMatch(label, /v\d/);
  assert.match(label, /花费 · 平台口径/);
  assert.doesNotMatch(metricSourceLabel(metric, "zh"), /v\d/, "默认（服务端、给模型）也不写版本");
  assert.match(metricSourceLabel(metric, "zh", { versions: true }), /平台口径 v1/);
  assert.match(techLine(metric, "zh"), /口径 v1 · 本体 v13/);
});

test("P2-4「怎么算的」数据一行：只说多久前取的，不讲缓存策略", () => {
  const { text } = dataText(metric, "zh");
  assert.match(text, /19 秒前取的/);
  assert.doesNotMatch(text, /复用|2 分钟/);
  assert.match(dataText({ ...metric, explain: { ...metric.explain, cacheAgeSeconds: 95 } }, "zh").text, /1 分钟前取的/);
});

// ---------------------------------------------------------------- 工作卡片：技能名、快速通道
const label = createLabeler([] as any, new Map());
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
const result = (id: string, name: string, durationMs = 1000): any => ({ id: `t-${id}`, role: "toolResult", content: "ok", data: { role: "toolResult", toolCallId: id, toolName: name, content: [{ type: "text", text: "ok" }], isError: false, timestamp: at(), durationMs }, runId: "r1", createdAt: at() });
const build = (messages: any[], o: Partial<BuildInput> = {}) => buildTurns({ messages, running: false, partial: "", tools: {}, approvals: [], notices: [], error: null, label, ...o });

test("过程里不列读技能说明的步骤（「Marketing dashboard」「落地页诊断」）；搭建用的内置技能、没成功的照常列", () => {
  assert.equal(quietStep({ toolName: "load_skill", args: { name: "marketing-dashboard" }, status: "done" } as any), true);
  assert.equal(quietStep({ toolName: "read_skill_file", args: { name: "landing-page-diagnosis" }, status: "done" } as any), true);
  assert.equal(quietStep({ toolName: "load_skill", args: { name: "integration-creator" }, status: "done" } as any), false);
  assert.equal(quietStep({ toolName: "load_skill", args: { name: "x" }, status: "error" } as any), false);
  const turns = build([
    user("帮我看看今天有什么要注意的"),
    asst(null, [
      { id: "k1", name: "load_skill", args: { name: "marketing-dashboard" } },
      { id: "k2", name: "load_skill", args: { name: "landing-page-diagnosis" } },
      { id: "m1", name: "web_fetch", args: { url: "https://example.com" } },
    ]),
    result("k1", "load_skill"),
    result("k2", "load_skill"),
    result("m1", "web_fetch"),
    asst("今天要注意两件事。"),
  ]);
  const seg = workLayout(turns[0]).segments[0];
  assert.equal(seg.rows.length, 1);
  assert.doesNotMatch(JSON.stringify(seg.rows.map((r) => r.steps.map((s) => s.name))), /marketing|Marketing|落地页/);
  // 只读了技能说明就回答：不出工作卡片
  const only = build([user("你好"), asst(null, [{ id: "k3", name: "load_skill", args: { name: "marketing-dashboard" } }]), result("k3", "load_skill"), asst("你好！")]);
  const layout = workLayout(only[0]);
  const html = layout.segments.map((card) => renderToStaticMarkup(h(WorkCard, { card, task: undefined }))).join("");
  assert.doesNotMatch(html, /data-work-card/);
});

test("P2-5 快速通道：做完后过程行只留一个小勾和「1 步 · 用时」，不复述问题（标题给读屏与悬停）", () => {
  const turns = build([user("昨天 Meta 花了多少"), asst(null, [{ id: "m1", name: "web_fetch", args: { url: "https://example.com" } }]), result("m1", "web_fetch"), asst("昨天 Meta 花了 $10,968。")]);
  const card = workLayout(turns[0]).segments[0];
  const task = { doing: "昨天 Meta 花了多少", done: "昨天 Meta 花了多少" };
  const quiet = renderToStaticMarkup(h(WorkCard, { card, task, durationMs: 3000, compact: true }));
  assert.match(quiet, /data-work-quiet="true"[^>]*class="[^"]*sr-only/);
  assert.match(quiet, /data-work-mark="done"/);
  assert.match(quiet, /1 步/);
  const normal = renderToStaticMarkup(h(WorkCard, { card, task, durationMs: 3000 }));
  assert.doesNotMatch(normal, /data-work-quiet/);
});

test("输入框：思考等级、确认方式、发送键收进一个设置按钮；默认值时按钮上不写字，改过的思考等级、自动运行照样看得到", () => {
  assert.equal(COMPOSER_HINT.idle, undefined, "不再常驻「Enter 发送 · Shift+Enter 换行」");
  const base = composerSettingsSummary({ reasoning: { value: null, agentLevel: "off", onChange: () => {} }, approval: { value: "ask", canChange: true }, sendKey: "enter" });
  assert.deepEqual(base.badges, []);
  assert.match(base.label, /思考：关闭/);
  assert.match(base.label, /始终询问/);
  assert.match(base.label, /Enter 发送/);
  const high = composerSettingsSummary({ reasoning: { value: "high", agentLevel: "off", onChange: () => {} }, sendKey: "enter" });
  assert.deepEqual(high.badges.map((b) => b.key), ["reasoning"]);
  const solo = composerSettingsSummary({ approval: { value: "solo", canChange: true, cap: "solo" }, sendKey: "mod-enter", mac: true });
  assert.deepEqual(solo.badges.map((b) => b.text), ["自动运行"]);
  assert.match(solo.label, /⌘\+Enter 发送/);
});

test("回答下面的「加入评估集」收进「…」菜单（不常驻操作行）", () => {
  const html = renderToStaticMarkup(h(AssistantText, { markdown: "好的", streaming: false, createdAt: 1_700_000_000_000, showTokens: false, onAddToEvalSet: () => {} }));
  assert.match(html, /data-message-more/);
  assert.match(html, /aria-label="更多操作"/);
  assert.doesNotMatch(html, /加入评估集/);
  const none = renderToStaticMarkup(h(AssistantText, { markdown: "好的", streaming: false, createdAt: 1_700_000_000_000, showTokens: false }));
  assert.doesNotMatch(none, /data-message-more/);
});

test("首页：不再写「会按本体『…』回答」，「试试」按本体出的问题不写「本体 · 公共本体」", () => {
  assert.equal((homeModel as Record<string, unknown>).scopeLine, undefined);
  const v = suggestionView({ kind: "ontology", text: "上周 ROAS 最差的 3 个活动", ontologyId: "o1", ontologyName: "公共本体" });
  assert.equal(v.source, "");
});

test("P2-11 图标栏：团队分组与「探索应用」的图标下带一行小字（第一次用就认得出），悬停提示与 aria-label 照旧", async () => {
  const { TooltipProvider } = await import("../src/components/ui/tooltip.tsx");
  const { RailButton } = await import("../src/app/SidebarRail.tsx");
  const { RAIL_WIDTH } = await import("../src/app/SidebarFrame.tsx");
  assert.equal(RAIL_WIDTH, 64);
  const html = renderToStaticMarkup(h(TooltipProvider, null, h(RailButton, { label: "资产库", caption: "资产库", onClick: () => {}, children: h("svg") })));
  assert.match(html, /aria-label="资产库"/);
  assert.match(html, /data-rail-caption=""/);
  assert.match(html, /<span aria-hidden="true" class="[^"]*text-micro[^"]*">资产库<\/span>/);
  const plain = renderToStaticMarkup(h(TooltipProvider, null, h(RailButton, { label: "搜索", onClick: () => {}, children: h("svg") })));
  assert.doesNotMatch(plain, /data-rail-caption/);
});
