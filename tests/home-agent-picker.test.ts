// 首页 Agent 选择器（规模化审查第 5 节）：分组 最近用过 / 团队常用 / 全部 / 内置助手 / 我的草稿，同一个 Agent 不重复；
// 第二行是描述（不是模型 ID），模型放悬停；「草稿」「新」「模型不可用」标记；8 个以内不分组。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };
const { agentPickerOptions } = await import("../src/features/home/agentPickerModel.tsx");
const { AgentPicker, AgentPickerPanel } = await import("../src/features/home/AgentPicker.tsx");

const DAY = 86400_000;
const NOW = Date.UTC(2026, 9, 8);
const agent = (id: string, o: { name?: string; status?: string; description?: string; providerId?: string; createdAt?: number; model?: string } = {}) =>
  ({ id, kind: "agent", name: o.name ?? id, createdAt: o.createdAt ?? NOW - 60 * DAY, updatedAt: 0, permission: "edit", data: { status: o.status ?? "ready", description: o.description ?? "", providerId: o.providerId ?? "p1", model: o.model ?? "fake-1", skillIds: ["s1", "s2"], toolIds: ["t1"], color: "blue" } }) as any;
const provider = { id: "p1", kind: "provider", name: "P", data: { model: "fake-1" } } as any;

function fixture(n = 20) {
  const agents = Array.from({ length: n }, (_, i) => agent("a" + i, { name: ["周报助手", "客服助手", "安全审查", "Zeta", "営業アシスタント"][i % 5] + " " + i, description: i % 2 ? "描述 " + i : "" }));
  agents.push(agent("d1", { name: "我的草稿 A", status: "draft" }), agent("b1", { name: "应用构建助手" }), agent("n1", { name: "新来的", createdAt: NOW - DAY }));
  return agents;
}
const ids = (opts: any[], group: string) => opts.filter((o) => o.group === group).map((o) => o.value);

test("agentPickerOptions：分组顺序 最近用过 → 团队常用 → 全部 → 内置助手 → 我的草稿；同一个 Agent 只出现一次", () => {
  const agents = fixture();
  const { options, groups } = agentPickerOptions(agents, { recentIds: ["a3", "d1", "a5"], popularIds: ["a3", "a7", "a9"], builderIds: ["b1"], resources: [provider, ...agents], now: NOW });
  assert.deepEqual(groups.map((g) => g.key), ["recent", "popular", "all", "builtin", "drafts"]);
  assert.deepEqual(ids(options, "recent"), ["a3", "a5"], "草稿不进最近用过（只在我的草稿里）");
  assert.deepEqual(ids(options, "popular"), ["a7", "a9"], "团队常用排除已在最近用过里的");
  assert.ok(!ids(options, "all").some((id) => ["a3", "a5", "a7", "a9", "b1", "d1"].includes(id)), "全部里不重复");
  assert.deepEqual(ids(options, "builtin"), ["b1"]);
  assert.deepEqual(ids(options, "drafts"), ["d1"]);
  assert.equal(new Set(options.map((o) => o.value)).size, options.length);
  assert.equal(options.length, agents.length);
  const all = options.filter((o) => o.group === "all").map((o) => o.label);
  assert.deepEqual(all, [...all].sort((a, b) => a.localeCompare(b, "zh", { numeric: true, sensitivity: "base" })), "全部按名称排");
});

test("agentPickerOptions：第二行是描述（没有描述时写能力），不是模型 ID；模型放在悬停提示里；草稿 / 新 / 模型不可用标记", () => {
  const agents = [...fixture(), agent("x1", { name: "坏连接", providerId: "gone" })];
  const { options } = agentPickerOptions(agents, { recentIds: [], popularIds: [], builderIds: ["b1"], resources: [provider, ...agents], now: NOW });
  const by = (id: string) => options.find((o) => o.value === id)!;
  assert.equal(by("a1").description, "描述 1");
  assert.match(by("a0").description!, /2 个技能/);
  assert.ok(options.every((o) => !/fake-1/.test(o.description ?? "")), "第二行不出现模型 ID");
  assert.match(by("a0").title!, /fake-1/);
  const tags = (id: string) => renderToStaticMarkup(h("span", null, by(id).tags));
  assert.match(tags("d1"), /草稿/);
  assert.match(tags("n1"), /新/);
  assert.doesNotMatch(tags("a0"), /新|草稿/);
  assert.match(tags("x1"), /模型不可用/);
});

test("agentPickerOptions：8 个以内不分组，直接平铺", () => {
  const agents = fixture(5);
  const { groups, options } = agentPickerOptions(agents, { recentIds: ["a1"], popularIds: [], builderIds: ["b1"], resources: [provider], now: NOW });
  assert.deepEqual(groups, []);
  assert.ok(options.every((o) => !o.group));
});

test("AgentPicker：触发器是胶囊（名称带悬停全名），当前是草稿时带「草稿」标签", () => {
  const agents = fixture();
  const html = renderToStaticMarkup(h(AgentPicker, { agents, value: agents.find((a: any) => a.id === "d1"), resources: [provider], onChange: () => {}, recentIds: [], popularIds: [], builderIds: [], canCreate: true } as any));
  assert.match(html, /aria-label="选择 Agent"/);
  assert.match(html, /title="我的草稿 A"/);
  assert.match(html, /草稿/);
});

test("AgentPickerPanel：搜索框占位、分组标题、底部「共 n 个 Agent」与「管理 Agent」、能新建时有「新建 Agent」；没有结果时给出路", () => {
  const agents = fixture();
  const props = { agents, value: agents[0], resources: [provider], onChange: () => {}, recentIds: ["a3"], popularIds: ["a7"], builderIds: ["b1"], canCreate: true, now: NOW };
  const html = renderToStaticMarkup(h(AgentPickerPanel, { ...props, query: "", onQuery: () => {} } as any));
  assert.match(html, /搜索 Agent（名称、描述、拼音）/);
  for (const g of ["最近用过", "团队常用", "全部 Agent（", "内置助手", "我的草稿"]) assert.match(html, new RegExp(g));
  assert.match(html, /共 23 个 Agent/);
  assert.match(html, /管理 Agent/);
  assert.match(html, /新建 Agent/);
  const none = renderToStaticMarkup(h(AgentPickerPanel, { ...props, query: "不存在的", onQuery: () => {} } as any));
  assert.match(none, /没有匹配「不存在的」的 Agent/);
  assert.match(none, /去 Agent 页新建/);
});
