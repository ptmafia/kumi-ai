/**
 * 卡片流式骨架（feat/card-speed，OpenUI 调研第 2 项）：
 *   - cardSkeleton：只带类型、标题、列名、行名这类文字，数字一个都不带（核对前不露数）；
 *   - 事件映射：show_card 的参数在生成时（toolcall_start / toolcall_delta / block）发 card_partial，结构变了立刻发、文字变了限频；
 *     别的工具不发；文字先于卡片；
 *   - 界面：card_partial 进运行状态，转录里在流式文字后面先放一张骨架卡片；调用落库后同一个位置换成步骤（同一个 key）；
 *     运行结束 / 重新发送时清掉。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { cardSkeleton } from "../shared/cards/skeleton.ts";
import { createDurableEventMapper, CARD_PARTIAL_EVENT, CARD_PARTIAL_INTERVAL_MS } from "../server/engine/durable/events-map.ts";

test("骨架：表格只带列与文字格，数字、$ref、$calc 都不带；整行引用标出来", () => {
  const sk = cardSkeleton({
    type: "table",
    title: "Top 3",
    subtitle: "10/5–10/11",
    data: {
      columns: [{ key: "name", label: "商品", type: "text" }, { key: "rev", label: "收入", type: "currency" }, { key: "d", label: "日期", type: "date" }],
      rows: [{ name: "A 款", rev: 1234, d: { $ref: "s1#/rows/0/date" } }, { name: "B 款", rev: { $ref: "s1#/rows/1/rev" }, d: "2026-10-05" }, { name: "C" }],
    },
    sources: [{ stepId: "s1" }],
  });
  assert.deepEqual(sk, {
    type: "table",
    title: "Top 3",
    subtitle: "10/5–10/11",
    columns: [{ key: "name", label: "商品", type: "text" }, { key: "rev", label: "收入", type: "currency" }, { key: "d", label: "日期", type: "date" }],
    rows: [{ name: "A 款" }, { name: "B 款", d: "2026-10-05" }, { name: "C" }],
  });
  assert.doesNotMatch(JSON.stringify(sk), /1234|\$ref/);
  assert.equal(cardSkeleton({ type: "table", title: "t", data: { columns: [], rows: { $ref: "s1#/rows", map: {} } } })?.rowsRef, true);
});

test("骨架：指标卡只带指标名，图表带横轴、系列与横轴文字；没有类型或标题、类型不认识时不显示", () => {
  assert.deepEqual(cardSkeleton({ type: "kpi", title: "近 7 天", data: { items: [{ label: "花费", value: 100, compare: { value: 90, label: "前 7 天" } }, { label: "RO" }] } }), { type: "kpi", title: "近 7 天", items: [{ label: "花费" }, { label: "RO" }] });
  const chart = cardSkeleton({ type: "chart", title: "走势", data: { kind: "line", x: { key: "day", label: "日期", type: "time" }, series: [{ key: "s", label: "花费", unit: "currency:CNY" }], rows: [{ day: "10/5", s: 3 }, { day: { $ref: "s1#/rows/1/day" }, s: 4 }] } });
  assert.deepEqual(chart, { type: "chart", title: "走势", kind: "line", x: { key: "day", label: "日期", type: "time" }, series: [{ key: "s", label: "花费" }], rows: [{ day: "10/5" }, {}] });
  assert.equal(cardSkeleton({ type: "kpi" }), null);
  assert.equal(cardSkeleton({ title: "x" }), null);
  assert.equal(cardSkeleton({ type: "nope", title: "x" }), null);
  assert.deepEqual(cardSkeleton({ type: "checklist", title: "清单", data: { items: [{ id: "1", text: "x" }] } }), { type: "checklist", title: "清单" });
});

// ---------------------------------------------------------------- 事件映射

function mapper() {
  let now = 1000;
  const m = createDurableEventMapper({ runId: "run_1", now: () => now });
  m.attach({ type: "snapshot", entries: [], tools: [], compactions: [], inbox: [], agent: {}, usage: {} } as never);
  return { m, tick: (ms: number) => (now += ms) };
}
const cards = (evs: { type: string; data: any }[]) => evs.filter((e) => e.type === CARD_PARTIAL_EVENT).map((e) => e.data);

test("事件映射：show_card 参数生成中发 card_partial（toolcall_start / block / toolcall_delta），结构变了立刻发、文字变化限频；别的工具不发", () => {
  const { m, tick } = mapper();
  const out: { type: string; data: any }[] = [];
  out.push(...m.map([{ type: "message_start", message: { role: "assistant", content: [] } } as never]));
  out.push(...m.map([{ type: "message_update", changes: [{ type: "text_start", contentIndex: 0, block: { type: "text", text: "看一下：" } }] } as never]));
  // 别的工具：不发
  out.push(...m.map([{ type: "message_update", changes: [{ type: "toolcall_start", contentIndex: 1, block: { type: "toolCall", id: "c0", name: "compute_metric", arguments: { metric: "roas" } } }] } as never]));
  // 只有类型：不发
  out.push(...m.map([{ type: "message_update", changes: [{ type: "toolcall_start", contentIndex: 2, block: { type: "toolCall", id: "c1", name: "show_card", arguments: { type: "table" } } }] } as never]));
  assert.equal(cards(out).length, 0);
  // 标题出现：发
  out.push(...m.map([{ type: "message_update", changes: [{ type: "block", contentIndex: 2, block: { type: "toolCall", id: "c1", name: "show_card", arguments: { type: "table", title: "Top" } } }] } as never]));
  assert.deepEqual(cards(out).at(-1), { callId: "c1", card: { type: "table", title: "Top" } });
  // 文字（toolcall_delta）在限频间隔内：不发
  tick(50);
  out.push(...m.map([{ type: "message_update", changes: [{ type: "toolcall_delta", contentIndex: 2, path: ["title"], delta: " 3" }] } as never]));
  assert.equal(cards(out).length, 1);
  // 多了列：结构变了，立刻发（带上前面攒的标题文字）
  tick(10);
  out.push(...m.map([{ type: "message_update", changes: [{ type: "block", contentIndex: 2, block: { type: "toolCall", id: "c1", name: "show_card", arguments: { type: "table", title: "Top 3", data: { columns: [{ key: "n", label: "商品", type: "text" }] } } } }] } as never]));
  assert.deepEqual(cards(out).at(-1).card, { type: "table", title: "Top 3", columns: [{ key: "n", label: "商品", type: "text" }] });
  // 间隔到了，文字变化照发
  tick(CARD_PARTIAL_INTERVAL_MS);
  out.push(...m.map([{ type: "message_update", changes: [{ type: "toolcall_delta", contentIndex: 2, path: ["data", "columns", 0, "label"], delta: "名" }] } as never]));
  assert.equal(cards(out).at(-1).card.columns[0].label, "商品名");
  // 文字在卡片之前
  const firstText = out.findIndex((e) => e.type === "text_delta");
  const firstCard = out.findIndex((e) => e.type === CARD_PARTIAL_EVENT);
  assert.ok(firstText >= 0 && firstText < firstCard, JSON.stringify(out.map((e) => e.type)));
  assert.doesNotMatch(JSON.stringify(cards(out)), /compute_metric|roas/);
});

// ---------------------------------------------------------------- 界面

test("界面：card_partial 进运行状态；转录里在流式文字后面放骨架卡片，调用落库后同一个 key 换成步骤；运行结束清掉", async () => {
  const { liveReducer, initialLive } = await import("../src/features/conversation/runState.ts");
  const { buildTurns } = await import("../src/features/conversation/model.ts");
  let s = initialLive([{ id: "u1", role: "user", content: "看看", createdAt: 1 } as never], "run_1");
  const ev = (type: string, data: unknown, id: number) => ({ type: "event" as const, epoch: s.epoch, event: { id, type, data, createdAt: 2 } });
  s = liveReducer(s, ev("text_delta", { delta: "看一下：" }, 1));
  s = liveReducer(s, ev("card_partial", { callId: "c1", card: { type: "table", title: "Top 3", columns: [{ key: "n", label: "商品", type: "text" }], rows: [{ n: "A" }] } }, 2));
  assert.equal(s.cardDrafts.c1.title, "Top 3");
  const label = (name: string) => ({ name, kind: "tool" as const, kindLabel: "工具" });
  const turnsOf = () => buildTurns({ messages: s.messages, running: s.running, partial: s.partial, tools: s.tools, approvals: [], notices: [], error: null, label: label as never, cardDrafts: s.cardDrafts });
  let items = turnsOf().at(-1)!.items;
  assert.deepEqual(items.map((i) => i.type), ["text", "card"]);
  assert.equal(items[1].id, "card-c1");
  assert.equal((items[1] as any).step.status, "running");
  assert.equal((items[1] as any).step.args.title, "Top 3");
  // 调用落库：同一个 key，换成消息里的步骤（参数是完整的），不重复
  s = liveReducer(s, ev("message_saved", { id: "a1", role: "assistant", content: "看一下：", data: { role: "assistant", content: [{ type: "text", text: "看一下：" }, { type: "toolCall", id: "c1", name: "show_card", arguments: { type: "table", title: "Top 3", data: { columns: [], rows: [] } } }] }, runId: "run_1", createdAt: 3 }, 3));
  items = turnsOf().at(-1)!.items;
  assert.equal(items.filter((i) => i.type === "card").length, 1);
  assert.equal(items.find((i) => i.type === "card")!.id, "card-c1");
  s = liveReducer(s, ev("run_finished", { status: "completed" }, 4));
  assert.deepEqual(s.cardDrafts, {});
});
