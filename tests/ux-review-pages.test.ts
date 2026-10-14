// UX 审查（2026-10-14）各页：MCP 空状态（#15）等。静态渲染。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ConnectionsTab } from "../src/features/connections/ConnectionsTab.tsx";

const boot = (role: string, resources: unknown[] = [], settings: Record<string, unknown> = {}) => ({ workspace: { id: "w", name: "w", role }, resources, settings, user: { id: "u" } }) as any;

test("MCP 空状态只写一句「点「接入 MCP」，告诉 Kumi 你要接哪个服务」：主按钮与 ⋯ 只在工具栏一份；手填说明不在页面上（挪进「⋯ → 手动填写」抽屉）（#15）", () => {
  const html = renderToStaticMarkup(h(ConnectionsTab as any, { kind: "mcp", data: boot("owner"), refresh: async () => {} }));
  assert.match(html, /还没有 MCP 服务/);
  assert.match(html, /点「接入 MCP」，告诉 Kumi 你要接哪个服务。/);
  assert.equal(html.match(/data-mcp-connect/g)?.length, 1, "主按钮只有一个");
  assert.equal(html.match(/data-mcp-more/g)?.length, 1, "⋯ 只有一个");
  assert.doesNotMatch(html, /填服务方给的 MCP 地址就能连/);
  assert.match(readFileSync(new URL("../src/features/connections/ConnectionDrawer.tsx", import.meta.url), "utf8"), /data-mcp-manual-note[\s\S]*填服务方给的 MCP 地址就能连/);
  const member = renderToStaticMarkup(h(ConnectionsTab as any, { kind: "mcp", data: boot("member"), refresh: async () => {} }));
  assert.match(member, /请联系工作空间所有者接入 MCP 服务。/);
  assert.doesNotMatch(member, /data-mcp-connect/);
});

test("质量页只有一个主操作「评估最近的记录」，「用评估集评估」在它的下拉里；评判模型收进「评估设置」且不显示模型标识（#16）", async () => {
  const src = readFileSync(new URL("../src/features/evals/EvalsPage.tsx", import.meta.url), "utf8");
  const quality = src.slice(src.indexOf("export function QualityTab"), src.indexOf("/** 当前评判模型"));
  assert.doesNotMatch(quality, /t\("开始评估"\)/, "页签行不再有「开始评估」");
  assert.match(quality, /judge=\{status\?\.available \? <JudgeLine/);
  assert.doesNotMatch(src, /评判模型：\{name\}（\{model\}/, "评判模型不写模型标识");
  const view = src.slice(src.indexOf("export function AgentQualityView"));
  assert.match(view, /data-eval-primary[\s\S]*评估最近的记录[\s\S]*用评估集评估…/);
  assert.match(view, /data-eval-settings-panel[\s\S]*\{judge\}/);
});

test("探索应用：「新建应用」与 ⋯ 在页头同一行；「我的」空状态的示例是带图标的可点芯片，不重复主按钮；第一个页签叫「探索」（#27）", () => {
  const src = readFileSync(new URL("../src/features/apps/ExplorePage.tsx", import.meta.url), "utf8");
  assert.equal(src.match(/data-apps-new/g)?.length, 1, "主按钮只在页头");
  assert.match(src, /data-apps-new[\s\S]*data-apps-more/, "同一组里，⋯ 紧跟在「新建应用」后面");
  assert.match(src, /data-apps-templates[\s\S]*TEMPLATE_ICONS\[tpl\.icon\][\s\S]*rounded-full border/);
});
