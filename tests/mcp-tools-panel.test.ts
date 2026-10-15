// MCP 详情「工具」页按工具的确认方式（走查 2026-10-15 P3-2）：「只读」标签、能编辑的人才有行尾下拉、草稿与保存请求体带 toolApproval。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };
const { McpToolsPanel } = await import("../src/features/connections/McpToolsPanel.tsx");
const { draftFromResource, setToolApproval, toConnectionPayload, isDraftDirty } = await import("../src/features/connections/form.ts");

const tools = [
  { name: "search_docs", description: "搜索", annotations: { readOnlyHint: true } },
  { name: "create_issue", description: "建 Issue" },
  { name: "purge_cache", description: "清缓存", annotations: { readOnlyHint: true, destructiveHint: true } },
];
const count = (html: string, s: string) => html.split(s).length - 1;

test("「只读」标签：服务声明只读（且没标破坏性）或所有者标了只读；所有者改回每次确认后不标", () => {
  const plain = renderToStaticMarkup(h(McpToolsPanel, { tools, enabled: [], onToggle: () => {}, readOnly: true }));
  assert.equal(count(plain, ">只读<"), 1, "只有 search_docs");
  const overridden = renderToStaticMarkup(h(McpToolsPanel, { tools, enabled: [], onToggle: () => {}, readOnly: true, approvals: { search_docs: "ask", create_issue: "read" } }));
  assert.equal(count(overridden, ">只读<"), 1, "只有 create_issue");
  assert.ok(overridden.indexOf(">只读<") > overridden.indexOf("create_issue"));
});

test("只读查看时没有确认方式下拉；能编辑时每个工具一个", () => {
  const ro = renderToStaticMarkup(h(McpToolsPanel, { tools, enabled: [], onToggle: () => {}, readOnly: true }));
  assert.equal(count(ro, 'role="combobox"'), 0);
  const rw = renderToStaticMarkup(h(McpToolsPanel, { tools, enabled: [], onToggle: () => {}, readOnly: false, onApproval: () => {} }));
  assert.equal(count(rw, 'role="combobox"'), 3);
  assert.match(rw, /按服务声明/);
});

test("草稿：setToolApproval 设 / 清一个工具的确认方式，保存请求体带上；改了算有改动", () => {
  const r = { id: "m", kind: "mcp", name: "m", data: { url: "https://x.example/mcp", auth: "none", enabledTools: [], approval: true, toolApproval: { a: "ask" } } } as never;
  const base = draftFromResource("mcp", r);
  assert.deepEqual(base.toolApproval, { a: "ask" });
  const d1 = setToolApproval(base, "b", "read");
  assert.deepEqual(d1.toolApproval, { a: "ask", b: "read" });
  assert.ok(isDraftDirty(d1, base));
  const d2 = setToolApproval(d1, "a", null);
  assert.deepEqual(d2.toolApproval, { b: "read" });
  assert.deepEqual((toConnectionPayload("mcp", d2, r).data as { toolApproval: unknown }).toolApproval, { b: "read" });
});
