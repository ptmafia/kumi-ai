/**
 * 临时子 Agent 的纯函数（shared/subtasks.ts、server/engine/subtasks.ts）：
 *   - 什么时候提示用 run_subtasks（三语正反例）：要有「分别 / each / それぞれ」、每件都是要多步做的活（分析、复盘、取样、起草…）、
 *     列出两项以上或说了「三个渠道」；只是问几个数、只有一项、没有分配说法的都不提示；
 *   - 子任务能拿到哪些工具（交付、提问、搭建、编排一律不给）；计划校验（件数、标题去重、工具 = 声明 ∩ 可用 − 不给的）；
 *   - 子任务的指令与给模型的结果。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { subtaskIntent, subtaskIntentHint, subtaskToolAllowed, subtaskLimits, SUBTASK_DENIED } from "../shared/subtasks.ts";
import { planSubtasks, subtaskPrompt, subtaskResultFor } from "../server/engine/subtasks.ts";

test("意图：多平台 / 多模块分别做、每件要多步的——三语都提示，并列出各项", () => {
  const yes: [string, string[]][] = [
    ["分别分析 Meta、Google、Shopify 上周表现再出总复盘", ["Meta", "Google", "Shopify"]],
    ["帮我把 Meta 和 Google Ads 各自的数据取样核对一下", ["Meta", "Google Ads"]],
    ["把会员、订单、门店三个模块分别起草对象和指标", ["会员", "订单", "门店"]],
    ["Analyze last week's performance on Meta, Google and Shopify separately, then give me an overall recap", ["Meta", "Google", "Shopify"]],
    ["Please review each of the three channels in depth and draft a summary", []],
    ["Meta、Google、Shopify の先週の成果をそれぞれ分析して、最後に全体の振り返りをまとめて", ["Meta", "Google", "Shopify"]],
    ["3つの媒体をそれぞれ診断してください", []],
  ];
  for (const [text, parts] of yes) {
    const got = subtaskIntent(text);
    assert.ok(got, text);
    if (parts.length && parts.every((p) => /^[A-Za-z ]+$/.test(p))) assert.deepEqual(got!.parts, parts, text);
  }
  assert.match(subtaskIntentHint(subtaskIntent(yes[0][0])!), /「Meta」、「Google」、「Shopify」[\s\S]*run_subtasks[\s\S]*保存、发布、确认卡、提问都由你来做/);
  assert.deepEqual(subtaskIntent("把会员、订单、门店三个模块分别起草对象和指标")!.parts, ["会员", "订单", "门店"]);
});

test("意图：简单问题不提示——只问几个数、只有一项、没有「分别」、问是什么", () => {
  const no = [
    "Meta 和 Google 上周花费分别是多少",
    "上周 ROAS 是多少",
    "分析一下 Meta 上周表现",
    "对比 Meta 和 Google 的 ROAS",
    "各渠道上周的花费",
    "How much did we spend on Meta and Google each last week?",
    "What was ROAS on Meta last week?",
    "Compare Meta and Google ROAS",
    "Meta と Google の先週の費用はそれぞれいくら？",
    "先週の ROAS は？",
    "",
  ];
  for (const text of no) assert.equal(subtaskIntent(text), null, text);
});

test("能力：交付、提问、搭建、编排一律不给子任务；读取、本体动作、集成、MCP 照常", () => {
  for (const n of ["run_subtasks", "call_agent", "start_build", "end_build", "ask_user", "show_card", "set_task_title", "save_ontology", "publish_ontology", "publish_app", "save_integration", "save_agent", "create_automation", "create_rule", "remember", "update_memory", "forget_memory", "create_artifact", "import_objects", "update_build_progress", "write", "edit", "publish_whatever", "save_x"])
    assert.equal(subtaskToolAllowed(n), false, n);
  for (const n of ["compute_metric", "describe_ontology", "query_objects", "resolve_entity", "sample_source", "preview_metric", "reconcile_totals", "apply_platform_pack", "list_sources", "search_assets", "onto_pause_campaign", "int_meta_insights", "mcp_x_y", "tool_abc", "bash", "read"])
    assert.equal(subtaskToolAllowed(n), true, n);
  assert.ok(SUBTASK_DENIED.has("run_subtasks"), "子任务不能再拆（深度 1）");
});

test("计划：件数 2–上限；标题去重；工具 = 声明 ∩ 可用 − 不给的（写进 denied）；一件拿不到工具就整批不派", () => {
  const avail = new Set(["compute_metric", "describe_ontology", "save_ontology", "ask_user"]);
  assert.match(String(planSubtasks([{ title: "A", goal: "a", tools: ["compute_metric"] }], avail, 6)), /至少要两件/);
  assert.match(String(planSubtasks(Array.from({ length: 7 }, (_, i) => ({ title: "T" + i, goal: "g", tools: ["compute_metric"] })), avail, 6)), /最多 6 件/);
  const ok = planSubtasks(
    [
      { title: " Meta ", goal: "分析 Meta", tools: ["compute_metric", "save_ontology", "ask_user", "nope", "compute_metric"] },
      { title: "Meta", goal: "分析 Meta 2", tools: ["describe_ontology"], output: "一句结论" },
    ],
    avail,
    6,
  );
  assert.ok(Array.isArray(ok));
  assert.deepEqual(ok.map((p) => p.title), ["Meta", "Meta 2"]);
  assert.deepEqual(ok[0].tools, ["compute_metric"]);
  assert.deepEqual(ok[0].denied, ["save_ontology", "ask_user", "nope"]);
  assert.equal(ok[1].output, "一句结论");
  assert.match(String(planSubtasks([{ title: "A", goal: "a", tools: ["save_ontology"] }, { title: "B", goal: "b", tools: ["compute_metric"] }], avail, 6)), /子任务「A」声明的工具这次都不能给它/);
  assert.match(String(planSubtasks([{ title: "A", goal: " ", tools: ["compute_metric"] }, { title: "B", goal: "b", tools: ["compute_metric"] }], avail, 6)), /写清目标/);
});

test("上限：默认值与环境变量（夹到范围内）", () => {
  assert.deepEqual(subtaskLimits({}), { maxTasks: 6, maxTurns: 16, timeoutSeconds: 300, tokenBudget: 1_200_000 });
  assert.deepEqual(subtaskLimits({ KUMI_SUBTASK_MAX_TASKS: "99", KUMI_SUBTASK_MAX_TURNS: "1", KUMI_SUBTASK_TIMEOUT_SECONDS: "abc", KUMI_SUBTASK_TOKEN_BUDGET: "50000" }), { maxTasks: 12, maxTurns: 2, timeoutSeconds: 300, tokenBudget: 50000 });
});

test("指令与结果：子任务不提问、不保存发布、数字只来自工具；结果按件写状态、没做成的写原因与怎么汇总", () => {
  const p = subtaskPrompt({ title: "Meta 上周表现", output: "" }, { total: 3 });
  assert.match(p, /「Meta 上周表现」[\s\S]*一共 3 件/);
  assert.match(p, /不能向用户提问、不能出卡片、不能保存或发布/);
  assert.match(p, /数字只能来自工具结果/);
  const details = {
    subtasks: [
      { index: 0, title: "A", goal: "a", status: "completed" as const, tools: [] },
      { index: 1, title: "B", goal: "b", status: "failed" as const, tools: [], error: "模型出错" },
    ],
    parallel: 2,
    budget: { tokens: 100, used: 10 },
  };
  const out = JSON.parse(subtaskResultFor(details, new Map([[0, "A 的结论"]])));
  assert.equal(out.summary, "1/2");
  assert.deepEqual(out.subtasks, [{ title: "A", status: "completed", result: "A 的结论" }, { title: "B", status: "failed", reason: "模型出错" }]);
  assert.match(out.next, /没做成的如实说明/);
});

test("核对：子任务算出的指标数也记到父运行上（父运行的回答引用子任务交回的数时照样核对）", async () => {
  const { registerRun } = await import("../server/engine/run-context.ts");
  const { noteComputed, computedOfRun } = await import("../server/ontology/grounding.ts");
  const offP = registerRun({ runId: "run_gp_parent" } as never);
  const offC = registerRun({ runId: "run_gp_child", parentRunId: "run_gp_parent" } as never);
  try {
    noteComputed("run_gp_child", { metric: { name: "spend", title: "花费" }, rows: [{ group: "meta", value: 253200 }], total: { value: 253200 } });
    assert.ok(computedOfRun("run_gp_child").length === 1);
    assert.ok(computedOfRun("run_gp_parent").length === 1, "父运行也记下了");
    assert.equal(computedOfRun("run_gp_other").length, 0);
  } finally {
    offC();
    offP();
  }
});

test("交回的指标数：子任务里 compute_metric 成功的结果压成卡片能 $ref 的样子（指标、期间、分组、每行的值），失败与别的工具跳过", async () => {
  const { metricNumbersOf } = await import("../server/engine/subtasks.ts");
  const ok = { metric: { name: "spend", title: "花费" }, period: { from: "2026-10-05", to: "2026-10-11" }, groupBy: ["platform"], rows: [{ group: { platform: "meta" }, value: 253200, previous: 250000, numerator: 1 }], total: { value: 253200, previous: 250000, numerator: 9 } };
  const msgs = [
    { role: "toolResult", toolName: "describe_ontology", content: [{ type: "text", text: "{}" }] },
    { role: "toolResult", toolName: "compute_metric", content: [{ type: "text", text: "[step:x]" }, { type: "text", text: JSON.stringify(ok) }] },
    { role: "toolResult", toolName: "compute_metric", isError: true, content: [{ type: "text", text: JSON.stringify(ok) }] },
    { role: "toolResult", toolName: "compute_metric", content: "不是 JSON" },
  ];
  assert.deepEqual(metricNumbersOf(msgs), [{ metric: "花费", period: ok.period, groupBy: ["platform"], rows: [{ group: { platform: "meta" }, value: 253200, previous: 250000 }], total: { value: 253200, previous: 250000 } }]);
  const out = JSON.parse(subtaskResultFor({ subtasks: [{ index: 0, title: "A", goal: "a", status: "completed", tools: [] }], parallel: 1, budget: { tokens: 1, used: 0 } }, new Map([[0, "结论"]]), new Map([[0, metricNumbersOf(msgs)]])));
  assert.equal(out.subtasks[0].numbers[0].total.value, 253200);
  assert.match(out.next, /\$ref/);
});

// 集成：搭建 / 自动化 / 子任务三类提示的先后（明确搭建 > 自动化 > 子任务，server/engine/intent-hints.ts intentHintsByPriority）
test("三类提示的先后：明确搭建 > 自动化 > 子任务（中英）", async () => {
  const { intentHintsByPriority } = await import("../server/engine/intent-hints.ts");
  const { explicitBuildKind, buildIntentHint } = await import("../server/engine/build-modes.ts");
  const { automationHintPlan } = await import("../shared/automation-intent.ts");
  const hintsFor = (s: string) => {
    const plan = automationHintPlan(s, { explicitBuild: explicitBuildKind(s), hasRuleTools: true });
    const sub = subtaskIntent(s);
    return intentHintsByPriority({ build: plan.build ? buildIntentHint(s, { role: "owner" }) : null, automation: plan.automation, subtask: sub ? subtaskIntentHint(sub) : null }).join("\n");
  };
  const only = (s: string, re: RegExp, not: RegExp[]) => {
    const h = hintsFor(s);
    assert.match(h, re, s);
    for (const n of not) assert.doesNotMatch(h, n, s);
  };
  // 只像子任务：给子任务
  only("分别分析 Meta、Google、Shopify 上周表现再出总复盘", /run_subtasks/, [/start_build/, /create_automation/]);
  // 搭建 + 分别：只给搭建
  only("分别给 Meta、Google 和 Shopify 建一个复盘分析的场景本体", /start_build/, [/run_subtasks/]);
  only("新建一个 Agent，分别分析 Meta 和 Google 的投放", /kind: "agent"/, [/run_subtasks/]);
  // 定时 + 分别：只给自动化（到点再拆）
  only("每周一分别复盘 Meta、Google 和 Shopify 的投放，发给我", /第一步就调用 create_automation/, [/run_subtasks/, /start_build/]);
  only("Every Monday, analyze Meta and Google separately and send me a recap", /第一步就调用 create_automation/, [/run_subtasks/]);
  // 都不是：什么都不给
  assert.equal(hintsFor("上周 ROAS 最差的 3 个活动"), "");
});
