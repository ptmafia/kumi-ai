// UX 审查（2026-10-14）会话部分：步骤名写人话（#4、#6）、内置工具不跟原始参数（#5）、Kumi 自己重试过的失败不计入（#4）、
// 「模型回答」与平台内部提醒只在用户展开的运行详情里（#5、#7）、运行保护提示主语写回答者（#7）。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createLabeler } from "../src/features/conversation/labels.ts";
import { argsSummary, buildTurns, summarizeSteps } from "../src/features/conversation/model.ts";
import { StepGroup } from "../src/features/conversation/Steps.tsx";
import { Transcript } from "../src/features/conversation/Transcript.tsx";
import { isInternalNotice, serverText } from "../src/features/conversation/serverText.ts";
import { LOOP_STOP_REASON, NOTICE_ASK, NOTICE_FINAL_TURNS, NOTICE_REMIND } from "../shared/run-guard.ts";

const label = createLabeler([] as any, new Map());
const step = (o: any = {}) => ({ id: "s" + Math.random(), kind: "tool", kindLabel: "", name: "示例", toolName: "tool_x", args: {}, argsSummary: "", status: "done", children: [], ...o });

test("步骤名：提问、卡片、开始搭建都写人话，不露 ask_user / show_card / 进入搭建模式（#4、#6）", () => {
  assert.equal(label("ask_user", { title: "先确认三件事" }).name, "提问：先确认三件事");
  assert.equal(label("ask_user", {}).name, "向你提问");
  assert.equal(label("show_card", { title: "双 11 渠道对比" }).name, "整理成卡片：双 11 渠道对比");
  assert.equal(label("show_card", {}).name, "整理成卡片");
  assert.equal(label("start_build", { kind: "ontology" }).name, "开始新建本体");
  assert.equal(label("start_build", { kind: "integration" }).name, "开始接入数据");
  assert.equal(label("start_build", { kind: "app" }).name, "开始新建应用");
  assert.equal(label("start_build", { kind: "mcp" }).name, "开始接入 MCP");
  assert.equal(label("start_build", { kind: "skill" }).name, "开始新建技能");
  assert.equal(label("start_build", {}).name, "开始搭建");
  for (const tool of ["ask_user", "show_card", "start_build", "end_build"]) assert.doesNotMatch(JSON.stringify(label(tool, {})), /ask_user|show_card|搭建模式|kind::/);
  // 摘要不出现「搭建 进入搭建模式」这种类型 + 名字的重复
  assert.equal(summarizeSteps([step({ ...label("start_build", { kind: "ontology" }), toolName: "start_build" })] as any).names, "开始新建本体");
});

test("argsSummary：内置工具（执行命令、预览应用、提问…）不跟原始参数，只给人话步骤名；外部工具照旧（#5）", () => {
  assert.equal(argsSummary("bash", { command: "mkdir -p projects/weekly && cd projects/weekly" }), "");
  assert.equal(argsSummary("preview_app", { port: 8000, title: "周报看板", wait_seconds: 15 }), "");
  assert.equal(argsSummary("ask_user", { title: "x", form: {} }), "");
  assert.equal(argsSummary("create_artifact", { title: "报告", content: "<html>" }), "", "步骤名已经是标题");
  assert.equal(argsSummary("tool_x", { range: "7d" }), "range：7d", "自定义工具、集成动作的参数：键名转可读文字，不摊原始 key: value（稳定性反馈 M7）");
});

test("Kumi 自己改好又调成功的失败（内部重试）不计入用户可见的失败数；展开后那一步写「已自行处理」（#4，与底栏同一说法）", () => {
  const msgs = [
    { id: "u1", role: "user", content: "搭本体", data: { role: "user", content: [{ type: "text", text: "搭本体" }] }, createdAt: 1 },
    { id: "a1", role: "assistant", content: "", data: { role: "assistant", content: [{ type: "toolCall", id: "c1", name: "save_ontology", arguments: {} }] }, createdAt: 2 },
    { id: "r1", role: "toolResult", content: "", data: { role: "toolResult", toolCallId: "c1", toolName: "save_ontology", content: [{ type: "text", text: "参数不对：缺 title" }], isError: true }, createdAt: 3 },
    { id: "a2", role: "assistant", content: "", data: { role: "assistant", content: [{ type: "toolCall", id: "c2", name: "save_ontology", arguments: {} }] }, createdAt: 4 },
    { id: "r2", role: "toolResult", content: "", data: { role: "toolResult", toolCallId: "c2", toolName: "save_ontology", content: [{ type: "text", text: "ok" }], isError: false }, createdAt: 5 },
  ];
  const turns = buildTurns({ messages: msgs as any, running: false, partial: "", tools: {}, approvals: [], notices: [], error: null, label });
  const steps = turns.flatMap((t) => t.items.flatMap((i) => (i.type === "steps" ? i.steps : [])));
  assert.equal(steps.length, 2);
  assert.equal(steps[0].retried, true);
  assert.equal(summarizeSteps(steps).failed, 0);
  const html = renderToStaticMarkup(h(StepGroup, { steps, settled: true }));
  assert.doesNotMatch(html.split('data-collapse="closed"')[0], /失败/, "收起的摘要不写失败");
  assert.match(html, /完成 2 个步骤 · [^<]*1 个已自行处理/);
  assert.match(html, /data-step-retried[^>]*>已自行处理/);
  // 没有重试成功的失败照旧计入
  assert.equal(summarizeSteps([step({ status: "error" })] as any).failed, 1);
});

test("「思考」这一行只在用户展开的运行详情里出现：运行中自动展开的列表不显示（#5）", () => {
  const steps = [step({ modelMs: 1200, durationMs: 300 })] as any;
  assert.doesNotMatch(renderToStaticMarkup(h(StepGroup, { steps, settled: false })), /data-step-model/);
  assert.match(renderToStaticMarkup(h(StepGroup, { steps, settled: true, defaultExpanded: true })), /data-step-model[\s\S]*思考/);
});

test("运行保护提示：主语写回答者（Kumi / 子 Agent 名）；纯内部机制的提醒只在运行详情里（#7）", () => {
  assert.equal(serverText(NOTICE_FINAL_TURNS), "步骤数到了上限，Kumi 先用现有结果给出总结");
  assert.equal(serverText(LOOP_STOP_REASON, "Kumi"), "Kumi 一直在重复同样的操作，已停下");
  assert.equal(serverText(`算账员 · ${NOTICE_REMIND}`), "提醒 算账员 收尾：在重复同样的调用");
  assert.equal(isInternalNotice(NOTICE_ASK), true);
  assert.equal(isInternalNotice(`算账员 · ${NOTICE_REMIND}`), true);
  assert.equal(isInternalNotice(NOTICE_FINAL_TURNS), false);
  for (const s of [NOTICE_FINAL_TURNS, NOTICE_ASK, NOTICE_REMIND, LOOP_STOP_REASON]) assert.doesNotMatch(serverText(s), /Agent/);

  const turn = { id: "t1", runId: "r1", user: { id: "u1", text: "问", createdAt: 0 }, running: false, items: [{ type: "steps", id: "st", steps: [step()] }, { type: "notice", id: "n1", tone: "info", text: NOTICE_ASK }, { type: "text", id: "x1", markdown: "好的", streaming: false, createdAt: 0 }] };
  const html = renderToStaticMarkup(
    h(Transcript as any, {
      variant: "page",
      turns: [turn],
      agent: { id: "k", kind: "agent", name: "Kumi", data: { system: "kumi" } },
      canEdit: true,
      running: false,
      busy: false,
      artifacts: { sessionArtifacts: [], byId: new Map(), inText: new Map(), orphans: [] },
      liveStepIds: new Set<string>(),
      approvalView: () => ({ source: null, label: "工具", timeoutSeconds: 300 }),
      onDecide: async () => {},
      onReconnect: () => {},
      onOpenArtifact: () => {},
      runInfo: () => ({ status: "completed", durationMs: 1000, reasoningMs: 0, guard: { askNudged: true } }),
    }),
  );
  assert.doesNotMatch(html, /role="note"[^>]*>[^<]*提醒 Kumi 提问/, "不进转录正文");
  assert.doesNotMatch(html, /已提醒提问/);
  // 用户展开运行详情后才看得到
  const notes = [serverText(NOTICE_ASK, "Kumi")];
  assert.match(renderToStaticMarkup(h(StepGroup, { steps: [step()] as any, settled: true, defaultExpanded: true, notes })), /data-step-note[\s\S]*提醒 Kumi 提问/);
  assert.doesNotMatch(renderToStaticMarkup(h(StepGroup, { steps: [step()] as any, settled: false, notes })), /提醒 Kumi 提问/);
});
