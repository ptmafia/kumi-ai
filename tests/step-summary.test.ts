// 会话里的调试信息（feat/sidebar 第 6 条）：工具步骤展开后先一句人话摘要，原始参数与返回折叠在「查看原始数据」里；
// HTTP 错误把常见状态码翻译成人话；MCP 工具的标题写「服务名 · 工具名」。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createHash } from "node:crypto";
import { parseHttpFailure, stepSummary } from "../src/features/conversation/stepSummary.ts";
import { summarizeSteps } from "../src/features/conversation/model.ts";
import { StepGroup } from "../src/features/conversation/Steps.tsx";
import { buildMcpNameMap, createLabeler } from "../src/features/conversation/labels.ts";

const RAW = '「Google Sheets」返回了 HTTP 404：{"error":{"code":404,"message":"Requested entity was not found.","status":"NOT_FOUND"}}';
const step = (o: any = {}) => ({ id: "s1", kind: "tool", kindLabel: "系统集成", name: "Google Sheets · 读取表格", toolName: "int_x_read", args: { sheet: "A" }, argsSummary: "", status: "done", children: [], ...o });

test("parseHttpFailure：认得系统集成与 HTTP 工具的非 2xx 返回，取出状态码与平台自己的说明", () => {
  assert.deepEqual(parseHttpFailure(RAW), { status: 404, platformMessage: "Requested entity was not found." });
  assert.deepEqual(parseHttpFailure("工具请求失败（HTTP 503）：<html>busy</html>"), { status: 503, platformMessage: null });
  assert.deepEqual(parseHttpFailure('「Slack」返回了 HTTP 401：{"ok":false,"error":"invalid_auth"}'), { status: 401, platformMessage: "invalid_auth" });
  assert.equal(parseHttpFailure("沙箱路径无效：/x 不存在"), null);
  assert.equal(parseHttpFailure(undefined), null);
});

test("stepSummary：常见状态码翻成人话（401 / 403 / 404 / 429 / 5xx），其余写「请求失败」", () => {
  const sum = (status: number) => stepSummary(step({ status: "error", result: `「Google Sheets」返回了 HTTP ${status}：{}` }));
  assert.equal(sum(404), "Google Sheets · 读取表格：找不到这个对象（404）");
  assert.equal(sum(401), "Google Sheets · 读取表格：凭据无效或已过期（401）");
  assert.equal(sum(403), "Google Sheets · 读取表格：没有权限（403）");
  assert.equal(sum(429), "Google Sheets · 读取表格：请求太频繁，请稍后重试（429）");
  assert.equal(sum(502), "Google Sheets · 读取表格：平台出错，请稍后重试（502）");
  assert.equal(sum(418), "Google Sheets · 读取表格：请求失败（418）");
});

test("stepSummary：成功、未完成、等待确认、非 HTTP 的失败", () => {
  assert.equal(stepSummary(step({ name: "Ptengine · Get Current Account", status: "done", result: "{}" })), "Ptengine · Get Current Account：成功");
  assert.equal(stepSummary(step({ status: "stopped" })), "Google Sheets · 读取表格：未完成");
  assert.equal(stepSummary(step({ status: "awaiting" })), "Google Sheets · 读取表格：等待你确认");
  assert.equal(stepSummary(step({ status: "error", result: "沙箱路径无效：/x 不存在。请确认目录。" })), "Google Sheets · 读取表格失败：沙箱路径无效：/x 不存在。");
});

test("收起的步骤组：失败原因也用人话（不再把原始 JSON 摆出来）", () => {
  assert.deepEqual(summarizeSteps([step({ status: "error", result: RAW })]).firstError, { name: "Google Sheets · 读取表格", reason: "找不到这个对象（404）" });
  const html = renderToStaticMarkup(h(StepGroup, { steps: [step({ status: "error", result: RAW })], settled: true }));
  assert.match(html, /Google Sheets · 读取表格失败：找不到这个对象（404）/);
  assert.doesNotMatch(html, /NOT_FOUND/);
});

test("展开的步骤：先一句摘要和平台的说明，原始参数与返回折叠在「查看原始数据」里", async () => {
  const { StepRow } = await import("../src/features/conversation/Steps.tsx");
  const html = renderToStaticMarkup(h("ul", null, h(StepRow, { step: step({ status: "error", result: RAW }), defaultOpen: true })));
  assert.match(html, /Google Sheets · 读取表格：找不到这个对象（404）/);
  assert.match(html, /平台说明：Requested entity was not found\./);
  assert.match(html, /查看原始数据/);
  assert.doesNotMatch(html, /NOT_FOUND/, "原始返回默认折叠");
  const raw = renderToStaticMarkup(h("ul", null, h(StepRow, { step: step({ status: "error", result: RAW }), defaultOpen: true, defaultRaw: true })));
  assert.match(raw, /NOT_FOUND/);
  assert.match(raw, /font-mono/);
  assert.match(raw, /复制/);
});

test("MCP 工具的标题：「服务名 · 工具名」，有工具标题用标题，没有就把 Get-Current-Account 写成 Get Current Account；不用等宽字", async () => {
  const resources: any[] = [
    { id: "mcp_resource_12345678", kind: "mcp", name: "ptengine", data: { tools: [{ name: "Get-Current-Account" }, { name: "list_pages", title: "列出页面" }, { name: "x_y", annotations: { title: "读取报告" } }] } },
  ];
  const map = await buildMcpNameMap(resources);
  const key = (n: string) => "mcp_12345678_" + createHash("sha256").update(n).digest("hex").slice(0, 8);
  assert.equal(map.get(key("Get-Current-Account")), "ptengine · Get Current Account");
  assert.equal(map.get(key("list_pages")), "ptengine · 列出页面");
  assert.equal(map.get(key("x_y")), "ptengine · 读取报告");
  // 名字还没算出来（或工具已不在列表里）：先显示服务名，不显示内部名
  assert.equal(createLabeler(resources)("mcp_12345678_deadbeef", {}).name, "ptengine");
  const html = renderToStaticMarkup(h(StepGroup, { steps: [step({ kind: "mcp", kindLabel: "MCP", name: "ptengine · Get Current Account" })], settled: false }));
  assert.doesNotMatch(html, /font-mono[^"]*"[^>]*title="ptengine/);
});
