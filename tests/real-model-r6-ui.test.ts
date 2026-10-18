/** 第六轮真实模型走查的界面与纯函数部分：3. 创建应用的会话名；5. 运行状态栏的「已自行处理」。脚本模型部分见 real-model-r6.test.ts。 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as sessionTitle from "../shared/session-title.ts";
const { appBuildTitle, APP_BUILD_TITLE_MAX } = sessionTitle;

// ---------------------------------------------------------------- 3. 会话名

test("3. 创建应用的会话名：对话框里填的应用名优先，否则按词组截到 24 字；描述里说的应用名不按句式认，由 start_build 的 name 给（WP12 #134）", () => {
  assert.ok(!("appNameIn" in sessionTitle), "不再按句式从描述里认应用名");
  assert.equal(appBuildTitle("una app llamada «Ventas» para registrar pedidos", "Ventas"), "Ventas", "start_build / 对话框给的名字");
  assert.match(readFileSync(new URL("../server/engine/apps/builds.ts", import.meta.url), "utf8"), /b\.target\?\.name \|\|/, "「制作中」的名字先用搭建目标（start_build 的 name）");
  assert.equal(appBuildTitle("随便描述", "  报名  助手 "), "报名 助手", "对话框里填的应用名优先");
  const zh = appBuildTitle("活动报名表：填写姓名、邮箱、场次，同一邮箱同一场次不能重复报名，顶部按场次统计人数");
  assert.ok(Array.from(zh).length <= APP_BUILD_TITLE_MAX && zh.endsWith("…"), zh);
  assert.equal(appBuildTitle("## 做一个报销申请表单\n要有金额"), "做一个报销申请表单", "第一行、去掉 Markdown");
  const en = appBuildTitle("Build a signup form for our launch event, with sessions, a capacity limit and a waitlist");
  assert.ok(Array.from(en).length <= APP_BUILD_TITLE_MAX && en.endsWith("…") && !en.includes("  "), en);
  const ja = appBuildTitle("イベントの申込フォームを作って、セッションごとの定員と人数の集計も表示したい");
  assert.ok(Array.from(ja).length <= APP_BUILD_TITLE_MAX, ja);
});

// ---------------------------------------------------------------- 5. 运行状态栏

test("5. 状态栏：失败后同一个工具又成功了 → 「已自行处理」，不算失败；步骤本身仍标失败", async () => {
  const { runStatusCounts } = await import("../src/features/conversation/RunStatus.tsx");
  const step = (id: string, name: string, status: string, extra: Record<string, unknown> = {}) => ({ id, toolName: name, name, status, args: {}, children: [], ...extra }) as any;
  // 走查里的样子：读错路径失败 → 换路径读成功 → 继续做完
  const recovered = [step("a", "read", "error"), step("b", "read", "done"), step("c", "bash", "done")];
  assert.deepEqual(runStatusCounts(recovered, 1), { running: 0, failed: 0, recovered: 1, awaiting: 1, questions: 0 });
  assert.equal(recovered[0].status, "error", "步骤列表照实标失败");
  // 之后没有再成功：仍是失败；换了别的工具成功不算
  assert.deepEqual(runStatusCounts([step("a", "read", "error"), step("b", "bash", "done")], 0), { running: 0, failed: 1, recovered: 0, awaiting: 0, questions: 0 });
  // 成功在失败之前：不算处理了这次失败
  assert.deepEqual(runStatusCounts([step("b", "read", "done"), step("a", "read", "error")], 0), { running: 0, failed: 1, recovered: 0, awaiting: 0, questions: 0 });
  // 同一工具失败两次、后来成功一次：两次都算已处理
  assert.deepEqual(runStatusCounts([step("a", "read", "error"), step("b", "read", "error"), step("c", "read", "done")], 0), { running: 0, failed: 0, recovered: 2, awaiting: 0, questions: 0 });
  // 子 Agent 里的步骤也按同一规则（按出现顺序）
  assert.deepEqual(runStatusCounts([step("p", "call_agent", "done", { children: [step("x", "web_fetch", "error"), step("y", "web_fetch", "done")] })], 0), { running: 0, failed: 0, recovered: 1, awaiting: 0, questions: 0 });
  // 底栏：「1 个已自行处理」灰色、不可点，不出现「失败」
  const { RunStatusBar } = await import("../src/features/conversation/RunStatus.tsx");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { createElement } = await import("react");
  const html = renderToStaticMarkup(createElement(RunStatusBar, { running: true, counts: runStatusCounts(recovered, 1), startedAt: Date.now() - 5000, scrollRoot: null }));
  assert.match(html, /1 个已自行处理/);
  assert.doesNotMatch(html, /个失败/);
  assert.equal((html.match(/<button/g) ?? []).length, 1, "只有「等你处理」能点");
  // 还在跑的同名工具不算成功
  assert.deepEqual(runStatusCounts([step("a", "read", "error"), step("b", "read", "running")], 0), { running: 1, failed: 1, recovered: 0, awaiting: 0, questions: 0 });
});

