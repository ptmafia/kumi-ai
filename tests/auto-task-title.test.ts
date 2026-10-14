// 任务标题的兜底（shared/auto-task-title.ts）：模型没调 set_task_title 时按用户请求规则化地给标题，不回落到「正在处理」
import test from "node:test";
import assert from "node:assert/strict";
import { autoTaskTitle, parseAutoTaskTitle, requestPhrase } from "../shared/auto-task-title.ts";

test("在搭建 / 修某个对象：按对象名写（修「图谱浏览器」/ 搭建 / 接入）", () => {
  const app = { kind: "app", active: true, target: { name: "图谱浏览器" } };
  assert.deepEqual(autoTaskTitle("图谱还是空白的，修一下", app), { kind: "fix", target: "图谱浏览器" });
  assert.deepEqual(autoTaskTitle("The graph is blank again", app), { kind: "fix", target: "图谱浏览器" });
  assert.deepEqual(autoTaskTitle("グラフが表示されない", app), { kind: "fix", target: "图谱浏览器" });
  assert.deepEqual(autoTaskTitle("加一个按周筛选", app), { kind: "build", target: "图谱浏览器" });
  assert.deepEqual(autoTaskTitle("接上小红书", { kind: "integration", active: true, target: { name: "小红书" } }), { kind: "connect", target: "小红书" });
  // 搭建已经结束：不按对象写
  assert.deepEqual(autoTaskTitle("看看上周的投放", { kind: "app", active: false, target: { name: "图谱浏览器" } }), { kind: "request", text: "看看上周的投放" });
});

test("没有搭建对象：截用户请求的第一句，去掉客套与语气词，太长截断", () => {
  assert.equal(requestPhrase("帮我查一下上周的投放效果"), "查一下上周的投放效果");
  assert.equal(requestPhrase("请你帮我看看双 11 各渠道的 ROAS 好吗？顺便给个建议"), "看看双 11 各渠道的 ROAS");
  assert.equal(requestPhrase("能不能把门店按城市拆开看看呢"), "把门店按城市拆开看看");
  assert.equal(requestPhrase("Can you check last week's spend by channel? Thanks"), "Check last week's spend by channel");
  assert.equal(requestPhrase("先週の広告費を確認してください"), "先週の広告費を確認");
  const long = requestPhrase("把过去十二个月所有渠道所有活动的花费收入转化和退款都拉出来对比一下");
  assert.ok([...long].length <= 18 && long.endsWith("…"), long);
  const en = requestPhrase("Please compare spend, revenue, conversions and refunds across every channel for the last twelve months");
  assert.ok(en.length <= 48 && en.endsWith("…") && !/\s…$/.test(en), en);
  // 只有客套 / 链接 / 代码：给不出标题
  assert.equal(requestPhrase("谢谢"), "");
  assert.equal(autoTaskTitle("https://example.com/x", null), null);
  assert.equal(autoTaskTitle("", null), null);
});

test("事件数据的解析：认得的形状才用", () => {
  assert.deepEqual(parseAutoTaskTitle({ kind: "fix", target: "图谱浏览器" }), { kind: "fix", target: "图谱浏览器" });
  assert.deepEqual(parseAutoTaskTitle({ kind: "request", text: "查一下" }), { kind: "request", text: "查一下" });
  assert.equal(parseAutoTaskTitle({ kind: "fix" }), null);
  assert.equal(parseAutoTaskTitle("x"), null);
  assert.equal(parseAutoTaskTitle(null), null);
});
