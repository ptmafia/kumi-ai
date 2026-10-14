/**
 * 交互卡片第二轮真实模型走查（2026-10-09，/tmp/kumi-real-model-walk/r2-*）的前端修正：
 *   7. 侧栏与标签页标题统一成「等你处理」，数量是确认与提问的总数（与运行状态条同一个口径）；
 *   8. 运行中用量还是 0 时页头不显示「0 tokens」；
 *   9. 同一轮里被后面核对通过的卡片取代的降级卡片，收起成一行「已被下面的卡片取代」，可以展开；
 *   4. read_attachment 的步骤名与摘要（文件名、行数），不显示内部的附件 id。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buildTurns } from "../src/features/conversation/model.ts";
import { sessionStats, sessionStatsText } from "../src/features/conversation/stats.ts";
import { SupersededCard } from "../src/features/cards/SupersededCard.tsx";
import { referenceStepName, referenceStepSummary } from "../src/features/conversation/references.ts";
import { pendingApprovalCount, titleWithPending } from "../src/app/sessions.ts";

test("8. 真实模型运行刚开始、还没有用量时不显示「0 tokens」；有用量后照常显示", () => {
  const run = (o: Record<string, unknown>) => ({ id: "r", mode: "live", toolCalls: 0, inputTokens: 0, outputTokens: 0, cost: 0, ...o }) as any;
  assert.equal(sessionStats([run({})], [{ user: { id: "u" } as any }]).tokens, null);
  assert.doesNotMatch(sessionStatsText([run({})], [{ user: { id: "u" } as any }]), /tokens/);
  assert.match(sessionStatsText([run({ inputTokens: 900, outputTokens: 100 })], [{ user: { id: "u" } as any }]), /· 1\.0k tokens/);
});

test("7. 「等你处理」：数量 = 各个在等人的会话里确认与提问的总数；标签页标题同一个词", () => {
  const active = [
    { id: "a", activeRun: "r1", activeRunStatus: "awaiting_approval", pendingCount: 2 },
    { id: "b", activeRun: "r2", activeRunStatus: "awaiting_approval", pendingCount: 1 },
    { id: "c", activeRun: "r3", activeRunStatus: "running", pendingCount: 0 },
  ] as any;
  assert.equal(pendingApprovalCount(active), 3);
  assert.equal(titleWithPending("Kumi", 3), "（3 项等你处理）Kumi");
});

// ---- 9. 被取代的降级卡片 ----
const label = (name: string) => ({ kind: "tool" as const, kindLabel: "工具", name });
const card = (id: string, title: string, type: string, status: "verified" | "degraded", t: number) => [
  { id: `a${id}`, role: "assistant", content: "", data: { content: [{ type: "toolCall", id, name: "show_card", arguments: { type, title } }] }, runId: "r", createdAt: t },
  {
    id: `t${id}`,
    role: "toolResult",
    content: "",
    data: {
      toolCallId: id,
      content: [{ type: "text", text: "已展示卡片" }],
      details: { kind: "card", v: 1, card: { type, title, data: { items: [] }, sources: [], actions: [], warnings: [] }, verification: { status, checked: 1, unverified: status === "degraded" ? ["data/items/0/value"] : [], invalidSources: [] } },
    },
    runId: "r",
    createdAt: t + 1,
  },
];
const turnsOf = (messages: any[]) =>
  buildTurns({ messages: [{ id: "u1", role: "user", content: "看看", data: { content: "看看" }, runId: "r", createdAt: 0 }, ...messages], running: false, partial: "", tools: {}, approvals: [], notices: [], error: null, label: label as any });

test("9. 同一轮里降级的卡片后面又有同标题的（不论核对结果）或同类型、核对通过的卡片：前一张标成被取代；不同标题、不同类型的不收", () => {
  const items = turnsOf([
    ...card("c1", "上周总览", "kpi", "degraded", 1),
    ...card("c2", "渠道明细", "table", "degraded", 3),
    ...card("c3", "上周总览（已核对）", "kpi", "verified", 5),
    ...card("c4", "趋势", "chart", "degraded", 7),
    ...card("c5", "趋势", "chart", "degraded", 9),
  ])[0].items.filter((i) => i.type === "card") as any[];
  assert.deepEqual(
    items.map((i) => [i.step.id, !!i.superseded]),
    [["c1", true], ["c2", false], ["c3", false], ["c4", true], ["c5", false]],
    "c5 和 c4 同标题：模型按核对结果重新出的同一张卡（走查 8：同一张卡出现两次），即使仍有格子没出处也替换前一张",
  );
  // 同标题、不同类型也算取代
  const same = turnsOf([...card("d1", "总览", "kpi", "degraded", 1), ...card("d2", "总览", "table", "verified", 3)])[0].items.filter((i) => i.type === "card") as any[];
  assert.deepEqual(same.map((i) => !!i.superseded), [true, false]);
  // 数字都有出处（verified）、只是口径核对没过或缺一列又重发的同标题卡片：也只留最后一张（2026-10-14 走查：英文回答同一张卡片出现 3 次）
  const again = turnsOf([...card("e1", "按社群", "table", "verified", 1), ...card("e2", "按社群", "table", "verified", 3), ...card("e3", "按社群", "table", "verified", 5)])[0].items.filter((i) => i.type === "card") as any[];
  assert.deepEqual(again.map((i) => !!i.superseded), [true, true, false]);
});

test("9. 被取代的卡片默认收起成一行「已被下面的卡片取代」（带标题，可以展开），不渲染卡片正文", () => {
  const html = renderToStaticMarkup(h(SupersededCard, { title: "上周总览", children: h("div", { "data-card-body": "" }, "正文") }));
  assert.match(html, /data-superseded/);
  assert.match(html, /「上周总览」已被下面的卡片取代/);
  assert.match(html, /aria-expanded="false"/);
  assert.doesNotMatch(html, /data-card-body/);
});

test("4. read_attachment 的步骤名用文件名（不显示 up_ 开头的附件 id），摘要写读了几行", () => {
  assert.equal(referenceStepName("read_attachment", { id: "up_0123456789abcdef0123" }, undefined), "读取附件");
  assert.equal(referenceStepName("read_attachment", { id: "channels.csv" }, undefined), "读取「channels.csv」");
  const result = JSON.stringify({ id: "up_0123456789abcdef0123", name: "channels.csv", type: "table", columns: ["渠道"], rows: [{ 渠道: "Meta" }, { 渠道: "Google" }], totalRows: 2, offset: 0, truncated: false });
  assert.equal(referenceStepName("read_attachment", { id: "up_0123456789abcdef0123" }, result), "读取「channels.csv」");
  assert.equal(referenceStepSummary("read_attachment", result), "读取「channels.csv」：2 行");
  const page = JSON.stringify({ name: "big.csv", rows: new Array(200).fill({}), totalRows: 600, offset: 200 });
  assert.equal(referenceStepSummary("read_reference", page), "读取「big.csv」：第 201–400 行（共 600 行）");
});
