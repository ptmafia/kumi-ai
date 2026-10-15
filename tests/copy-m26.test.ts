/** 稳定性反馈 2026-10-14 M26：「启用 0 个 MCP 工具」——0 个时换说法（是关掉全部工具）；参数还没传完时不写数量。 */
import test from "node:test";
import assert from "node:assert/strict";

test("步骤名：enable_mcp_tools 0 个写「关掉全部」、没带工具列表不写数量、有工具写个数", async () => {
  const { createLabeler } = await import("../src/features/conversation/labels.ts");
  const label = createLabeler([]);
  assert.equal(label("enable_mcp_tools", { tools: [] }).name, "关掉这个 MCP 服务的全部工具");
  assert.equal(label("enable_mcp_tools", {}).name, "启用 MCP 工具");
  assert.equal(label("enable_mcp_tools", { tools: ["a", "b"] }).name, "启用 2 个 MCP 工具");
});

test("确认卡标题：enable_mcp_tools 0 个写「关掉全部工具」", async () => {
  const { summarizeApproval } = await import("../src/features/conversation/approvalSummary.ts");
  const res = [{ id: "mcp_1", kind: "mcp", name: "飞书", data: {} }] as any;
  assert.equal(summarizeApproval("enable_mcp_tools", { id: "mcp_1", tools: [] }, res)?.title, "关掉「飞书」里的全部工具");
  assert.equal(summarizeApproval("enable_mcp_tools", { id: "mcp_1", tools: ["x"] }, res)?.title, "在「飞书」里启用 1 个工具");
});
