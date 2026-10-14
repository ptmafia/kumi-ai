/**
 * 「新建 Agent」搭建的界面部分（2026-10-14 用户反馈）：
 *   - 输入框「+」：编辑者以上有「新建 Agent」，成员 / 查看者没有（与「连接与能力 → Agent」的「让 Kumi 新建」同一条权限）；选上后标签与占位；
 *   - 页头：新建时「正在新建 Agent」，改已有的「正在修改「X」」（动作不截断、名字截断），发布收尾「Agent 已发布」；会话列表「搭建 · X」；
 *   - 确认卡（save_agent，服务端预览 agent_save）：名字、说明、模型、能力按类、确认方式、谁能用、发布；上限收紧与同名有警示；指令折叠；
 *   - 结果卡：「已新建 Agent：X」+ 怎么 @ 它 +「打开 Agent」；草稿写「发布后才能 @」；
 *   - 工作卡片的过程话、任务标题不露 Markdown 标记（用户截图：`**ptengine 客户分析应用**`）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Composer } from "../src/features/conversation/Composer.tsx";
import { buildChip, buildIntentHint, buildOptionsFor, kumiLanding } from "../src/features/home/kumiBuild.ts";
import { buildBadge, buildListLabel } from "../src/features/conversation/buildBadge.ts";
import { summarizeApproval } from "../src/features/conversation/approvalSummary.ts";
import { AgentSavedCard, parseSavedAgent, savedAgentText } from "../src/features/agents/AgentSavedCard.tsx";
import { buildTurns, type BuildInput } from "../src/features/conversation/model.ts";
import { createLabeler } from "../src/features/conversation/labels.ts";
import { workLayout } from "../src/features/conversation/workLayout.ts";
import { taskTitleOf } from "../shared/final-answer.ts";
import { runEventEffect } from "../src/features/conversation/runEvents.ts";

const noop = () => {};

test("「+」：编辑者以上有「新建 Agent」，成员 / 查看者没有；选上后标签、占位、默认预填", () => {
  assert.ok(buildOptionsFor("owner").some((o) => o.id === "agent" && o.label === "新建 Agent"));
  assert.ok(buildOptionsFor("editor").some((o) => o.id === "agent"));
  assert.ok(!buildOptionsFor("member").some((o) => o.id === "agent"));
  assert.ok(!buildOptionsFor("viewer").some((o) => o.id === "agent"));
  const html = renderToStaticMarkup(h(Composer, { value: "", onChange: noop, placeholder: "问 Kumi…", onSend: noop, onSteer: noop, onStop: noop, mode: "idle", build: { options: buildOptionsFor("owner"), value: "agent", onChange: noop } } as any));
  assert.match(html, /data-build-capability="agent"[\s\S]*?新建 Agent/);
  assert.match(html, /aria-label="取消「新建 Agent」"/);
  assert.equal(buildIntentHint({ kind: "agent" }), "告诉 Kumi 这个 Agent 做什么、给谁用，它会一步步问你");
  assert.equal(buildChip({ kind: "agent" }).label, "新建 Agent");
  assert.equal(kumiLanding("w", "", { kind: "agent" }).draft?.text, "帮我新建一个 Agent，用来");
  assert.equal(buildChip({ kind: "agent", target: { id: "a1", name: "投放日报" } }).title, "修改 Agent「投放日报」 · 告诉 Kumi 你要改什么，它会一步步问你");
});

test("页头：新建「正在新建 Agent」；改已有的「正在修改「X」」（动作与名字分两段）；发布收尾「Agent 已发布」；列表「搭建 · X」", () => {
  const fresh = buildBadge({ kind: "agent", active: true, target: { name: "ptengine 客户行为分析" } } as any)!;
  assert.equal(fresh.text, "正在新建 Agent");
  assert.equal(fresh.name, undefined);
  assert.equal(fresh.endLabel, "结束搭建");
  const edit = buildBadge({ kind: "agent", active: true, target: { id: "a1", name: "投放日报" } } as any)!;
  assert.equal(edit.text, "正在修改「投放日报」");
  assert.equal(edit.action, "正在修改");
  assert.equal(edit.name, "「投放日报」");
  const done = buildBadge({ kind: "agent", active: false, outcome: "published", target: { id: "a1", name: "投放日报" } } as any)!;
  assert.equal(done.text, "Agent 已发布");
  assert.equal(done.tone, "ok");
  assert.equal(done.canEnd, false);
  assert.equal(buildListLabel({ kind: "agent", active: false, target: { name: "投放日报" } } as any), "搭建 · 投放日报");
});

test("确认卡：save_agent 写成摘要——能力按类、确认方式、谁能用、发布；上限收紧与同名有警示；指令折叠", () => {
  const preview = {
    component: "agent_save",
    data: {
      mode: "create",
      name: "ptengine 客户行为分析",
      description: "分析 ptengine 的访问与转化",
      instructions: Array.from({ length: 12 }, (_, i) => `- 第 ${i + 1} 条`).join("\n"),
      model: "Kumi 模型 · 标准",
      capabilities: { skills: [], tools: [], mcps: ["Ptengine"], integrations: [], ontologies: ["公共本体"], agents: [] },
      approval: "ask",
      capped: true,
      visibility: "workspace",
      publish: true,
      sameName: true,
    },
    impact: [],
    editable: [],
    schema: {},
    fields: {},
  } as any;
  const s = summarizeApproval("save_agent", { name: "ptengine 客户行为分析" }, [], preview)!;
  assert.equal(s.title, "新建 Agent「ptengine 客户行为分析」");
  assert.ok(s.facts.includes("本体：公共本体"), s.facts.join(" | "));
  assert.ok(s.facts.includes("MCP 服务：Ptengine"));
  assert.ok(s.facts.includes("模型：Kumi 模型 · 标准"));
  assert.ok(s.facts.includes("确认方式：始终询问"));
  assert.ok(s.facts.includes("谁能用：团队都能用"));
  assert.ok(s.facts.some((f) => /@「ptengine 客户行为分析」/.test(f)));
  assert.equal(s.confirm, "保存并发布");
  assert.equal(s.warnings?.length, 2);
  assert.equal(s.code[0].collapsed, true, "指令长时默认折叠");
  // 改已有、只有对话：标题写现在的名字，能力写「只用对话和指令」
  const upd = summarizeApproval("save_agent", {}, [], { ...preview, data: { ...preview.data, mode: "update", currentName: "旧名字", capabilities: { skills: [], tools: [], mcps: [], integrations: [], ontologies: [], agents: [] }, capped: false, sameName: false, publish: false, visibility: "private" } })!;
  assert.equal(upd.title, "修改 Agent「旧名字」");
  assert.ok(upd.facts.includes("能力：只用对话和指令，不连数据"));
  assert.ok(upd.facts.includes("谁能用：只有我"));
  assert.ok(upd.facts.includes("改名为「ptengine 客户行为分析」"));
  assert.equal(upd.confirm, "保存");
  assert.equal(upd.warnings, undefined);
});

test("结果卡：已新建 + 怎么 @ 它 +「打开 Agent」；草稿写发布后才能 @；坏结果不挂卡", () => {
  const text = `[step:c2]\n${JSON.stringify({ saved: true, created: true, agent: { id: "a1", name: "ptengine 客户行为分析", status: "published", visibility: "workspace", url: "#/agents/a1" } })}`;
  const a = parseSavedAgent(text)!;
  assert.deepEqual(a, { id: "a1", name: "ptengine 客户行为分析", status: "published", visibility: "workspace", created: true });
  const html = renderToStaticMarkup(h(AgentSavedCard, { agent: a }));
  assert.match(html, /已新建 Agent：ptengine 客户行为分析/);
  assert.match(html, /输入 @，选「ptengine 客户行为分析」就由它回答/);
  assert.match(html, /打开 Agent/);
  assert.match(savedAgentText({ ...a, status: "draft" }).hint, /发布/);
  assert.equal(parseSavedAgent(JSON.stringify({ ok: false, note: "没有动" })), undefined);
  assert.equal(parseSavedAgent("<harness>error</harness>"), undefined);
  // 保存后刷新资源：@ 选择器里马上就有它（回放时不重复）
  assert.deepEqual(runEventEffect({ id: 9, type: "agent_saved", data: { id: "a1" }, createdAt: Date.now() } as any, { afterId: 5, replaySince: null }), { type: "artifactCreated" });
});

test("工作卡片：过程话与任务标题不露 Markdown 标记", () => {
  assert.deepEqual(taskTitleOf({ doing: "正在做 **ptengine 客户分析应用**", done: "做好了 `ptengine`" }), { doing: "正在做 ptengine 客户分析应用", done: "做好了 ptengine" });
  const label = createLabeler([] as any, new Map());
  const messages: any[] = [
    { id: "u1", role: "user", content: "x", data: { role: "user", content: [{ type: "text", text: "我想建一个 Agent" }] }, runId: "r1", createdAt: 1 },
    { id: "a1", role: "assistant", content: "", data: { role: "assistant", content: [{ type: "text", text: "好，开始搭 **ptengine 客户分析应用**。" }, { type: "toolCall", id: "c1", name: "list_agent_options", arguments: {} }], stopReason: "toolUse", timestamp: 2 }, runId: "r1", createdAt: 2 },
    { id: "t1", role: "toolResult", content: "{}", data: { role: "toolResult", toolCallId: "c1", toolName: "list_agent_options", content: [{ type: "text", text: "{}" }], isError: false, timestamp: 3 }, runId: "r1", createdAt: 3 },
    { id: "a2", role: "assistant", content: "", data: { role: "assistant", content: [{ type: "text", text: "建好了。" }], stopReason: "stop", timestamp: 4 }, runId: "r1", createdAt: 4 },
  ];
  const [turn] = buildTurns({ messages, running: false, partial: "", tools: {}, approvals: [], notices: [], error: null, label } as BuildInput);
  const l = workLayout(turn);
  assert.equal(l.card!.rows[0].text, "好，开始搭 ptengine 客户分析应用。");
  // 步骤的人话标签
  assert.equal(l.card!.rows[0].steps[0].name, "查看可以给 Agent 用的能力");
});
