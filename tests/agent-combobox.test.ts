// 选 Agent 的单选下拉（新建评估、记忆、记忆筛选共用）与其他接入共用组合框的单选：审计操作人、集成试调用选动作。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };
const { agentOptions, AgentCombobox } = await import("../src/components/AgentCombobox.tsx");
const { comboRows } = await import("../src/components/Combobox.tsx");

const agent = (id: string, name: string, o: any = {}) => ({ id, kind: "agent", name, data: { status: o.status ?? "ready", description: o.description ?? "", color: "blue" } });

test("agentOptions：按名称排序；第二行描述；草稿带标记；描述也能搜到", () => {
  const opts = agentOptions([agent("a2", "周报助手", { description: "每周汇总" }), agent("a1", "安全审查"), agent("a3", "草稿 X", { status: "draft" })] as any);
  assert.deepEqual(opts.map((o) => o.value), ["a1", "a3", "a2"], "按拼音序：安全、草稿、周报");
  assert.equal(opts[2].description, "每周汇总");
  assert.match(renderToStaticMarkup(h("span", null, opts[1].tags)), /草稿/);
  assert.deepEqual(comboRows(opts, "汇总").items.map((o) => o.value), ["a2"]);
});

test("AgentCombobox：207 个 Agent 时是可搜索的组合框，触发器显示选中的名称", () => {
  const many = Array.from({ length: 207 }, (_, i) => agent("a" + i, "Agent " + i));
  const html = renderToStaticMarkup(h(AgentCombobox, { agents: many as any, value: "a9", onChange: () => {}, label: "Agent" }));
  assert.match(html, /data-combobox="search"/);
  assert.match(html, /Agent 9/);
});

test("StartEvalDialog 的选 Agent 用 AgentCombobox（记忆抽屉不再选 Agent）；审计操作人分组；试调用的动作第二行是方法与路径", async () => {
  const { readFileSync } = await import("node:fs");
  const src = (p: string) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
  assert.match(src("src/features/evals/parts.tsx"), /<AgentCombobox/);
  // 记忆抽屉不再选 Agent：从哪儿打开就记到哪儿（一致性审查附录 A-7）
  assert.doesNotMatch(src("src/features/connections/memory/MemoryDrawer.tsx"), /<AgentCombobox/);
  const { auditActorOptions } = await import("../src/features/settings/audit/AuditPage.tsx");
  const { options, groups } = auditActorOptions({ members: [{ id: "u1", name: "佐藤", email: "s@example.com" }], keys: [{ id: "k1", name: "CI" }], resources: [] } as any);
  assert.deepEqual(groups.map((g: any) => g.key), ["members", "keys"]);
  assert.equal(options[0].value, "all");
  assert.equal((options.find((o: any) => o.value === "u1") as any).description, "s@example.com");
  assert.equal((options.find((o: any) => o.value === "api-key:k1") as any).group, "keys");
  const { actionOptions } = await import("../src/features/connections/integrations/IntegrationActions.tsx");
  const [o] = actionOptions([{ name: "list_orders", title: "查订单", method: "GET", path: "/orders" }] as any);
  assert.deepEqual({ label: o.label, description: o.description }, { label: "查订单", description: "GET /orders" });
});

