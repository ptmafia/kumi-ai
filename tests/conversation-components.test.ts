import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { UserMessage, AssistantText } from "../src/features/conversation/Messages.tsx";
import { StepGroup } from "../src/features/conversation/Steps.tsx";
import { ApprovalCard, approvalOrigin, splitApprovalName } from "../src/features/conversation/ApprovalCard.tsx";
import { Transcript } from "../src/features/conversation/Transcript.tsx";
import { RunErrorItem } from "../src/features/conversation/Notices.tsx";
import { ArtifactCard } from "../src/features/conversation/ArtifactCard.tsx";

const step = (over: any = {}) => ({ id: "s", kind: "tool", kindLabel: "工具", name: "示例营销指标", toolName: "tool_x", args: {}, argsSummary: "range: 7d", status: "done", durationMs: 600, children: [], ...over });
const noop = async () => {};

test("UserMessage 用用户气泡底色，保留换行", () => {
  const html = renderToStaticMarkup(h(UserMessage, { text: "第一行\n第二行", createdAt: 0 }));
  assert.match(html, /bg-user-bubble/);
  assert.match(html, /whitespace-pre-wrap/);
});

test("回答里的表格：长文字格子（商品名）标 data-long 可以换行，短的（状态、数字）不标；样式里有对应规则（演示走查：长商品名把表格右侧挤出可见范围）", () => {
  const md = "| 排名 | 商品 | 状态 | 可售 |\n|---|---|---|---|\n| 1 | VIVAIA Regina Pro 尖头平底鞋（经典黑 · 防水再生材料 · 软底） | 在售 | 128 |";
  const html = renderToStaticMarkup(h(AssistantText, { markdown: md, streaming: false, createdAt: 0, showTokens: false }));
  const cells = [...html.matchAll(/<td([^>]*)>([^<]*)<\/td>/g)].map((m) => ({ attrs: m[1], text: m[2] }));
  assert.equal(cells.length, 4, html);
  assert.match(cells.find((c) => c.text.startsWith("VIVAIA"))!.attrs, /data-long/);
  for (const c of cells.filter((c) => !c.text.startsWith("VIVAIA"))) assert.doesNotMatch(c.attrs, /data-long/, c.text);
  const css = readFileSync(new URL("../src/styles/base.css", import.meta.url), "utf8");
  assert.match(css, /\.prose-chat td\[data-long\][^{]*\{[^}]*white-space: normal/);
});

test("AssistantText 渲染 Markdown 表格；流式中没有竖线光标、文字按块淡入，操作行占位但不可见、不显示复制按钮", () => {
  const html = renderToStaticMarkup(h(AssistantText, { markdown: "| a |\n|---|\n| 1 |", streaming: false, createdAt: 0, showTokens: false }));
  assert.match(html, /<table>/);
  assert.doesNotMatch(html, /chunk-in/, "落库后的消息不切块");
  const streaming = renderToStaticMarkup(h(AssistantText, { markdown: "你好\n\n| a |\n|---|\n| 1 |", streaming: true, createdAt: 0, showTokens: false }));
  assert.doesNotMatch(streaming, /animate-pulse/);
  assert.match(streaming, /<p><span class="chunk-in">你好<\/span><\/p>/);
  assert.doesNotMatch(streaming, /<tr><span/, "表格结构里的空白不包 span");
  assert.match(streaming, /data-message-actions="reserved"[^>]*aria-hidden="true"/);
  assert.match(streaming, /class="mt-0.5 flex h-8[^"]*invisible/);
  assert.doesNotMatch(streaming, /复制/);
  const done = renderToStaticMarkup(h(AssistantText, { markdown: "你好", streaming: false, createdAt: 0, showTokens: false, durationMs: 14200 }));
  assert.match(done, /class="mt-0.5 flex h-8/, "完成后操作行与占位同高");
  assert.match(done, /用时 14 秒/);
});

test("AssistantText：外链图片不自动加载，改成新标签页打开的链接；data:/blob: 图片照常显示（I3）", () => {
  const md = [
    "![诊断](https://evil.example/p.png?d=secret)",
    "![](https://cdn.example.com/x.png)",
    "![内嵌](data:image/png;base64,iVBORw0KGgo=)",
    "![本地](blob:http://127.0.0.1/abc)",
  ].join("\n\n");
  const html = renderToStaticMarkup(h(AssistantText, { markdown: md, streaming: false, createdAt: 0, showTokens: false }));
  assert.doesNotMatch(html, /<img[^>]*src="http/, "外链图片不能渲染成 <img>，否则浏览器会立刻请求它");
  assert.doesNotMatch(html, /<link[^>]*rel="preload"[^>]*href="http/, "也不能留下外链图片的预加载（React 19 会给 <img> 自动加）");
  assert.match(html, /<a[^>]*href="https:\/\/evil\.example\/p\.png\?d=secret"[^>]*>外部图片 · 诊断<\/a>/);
  assert.match(html, /<a[^>]*href="https:\/\/cdn\.example\.com\/x\.png"[^>]*>外部图片 · cdn\.example\.com<\/a>/, "没有 alt 时写域名");
  for (const a of html.match(/<a [^>]*>外部图片[^<]*<\/a>/g) ?? []) {
    assert.match(a, /target="_blank"/);
    assert.match(a, /rel="noopener noreferrer"/);
  }
  assert.match(html, /<img[^>]*src="data:image\/png;base64,iVBORw0KGgo="[^>]*alt="内嵌"|<img[^>]*alt="内嵌"[^>]*src="data:image\/png;base64,iVBORw0KGgo="/);
  assert.match(html, /<img[^>]*src="blob:http:\/\/127\.0\.0\.1\/abc"/);
});

test("AssistantText：http(s) 链接在新标签页打开，站内 #/ 链接保持原样（M1）", () => {
  const md = "[报告](https://example.com/r) · [会话](#/c/abc) · [坏](javascript:alert(1))";
  const html = renderToStaticMarkup(h(AssistantText, { markdown: md, streaming: false, createdAt: 0, showTokens: false }));
  assert.match(html, /<a href="https:\/\/example\.com\/r" target="_blank" rel="noopener noreferrer">报告<\/a>/);
  assert.match(html, /<a href="#\/c\/abc">会话<\/a>/);
  assert.doesNotMatch(html, /javascript:/, "javascript: 链接仍然被清掉");
});

test("StepGroup：已结束的步骤折叠成一行摘要", () => {
  const html = renderToStaticMarkup(h(StepGroup, { steps: [step({ kind: "skill", kindLabel: "技能", name: "landing", durationMs: 400 }), step()], settled: true }));
  assert.match(html, /完成 2 个步骤 · 技能 landing、工具 示例营销指标 · 1\.0 秒/);
  // 摘要所在的折叠区展开、步骤列表所在的收起（两段都在 DOM 里，靠 grid-rows 过渡，不跳）
  assert.match(html, /data-collapse="open"[\s\S]*完成 2 个步骤[\s\S]*data-collapse="closed"[^>]*inert[\s\S]*range: 7d/);
});

test("StepGroup：运行中自动展开，显示每一步的参数摘要，等待确认的步骤带提示；运行中的步骤是静态点、不转圈", () => {
  const html = renderToStaticMarkup(h(StepGroup, { steps: [step({ status: "running", durationMs: undefined }), step({ id: "b", status: "awaiting" })], settled: false }));
  assert.match(html, /data-collapse="closed"[\s\S]*data-collapse="open"[\s\S]*range: 7d/);
  assert.doesNotMatch(html, /animate-spin/);
  assert.match(html, /aria-label="进行中"/);
  assert.match(html, /等待你确认/);
});

test("StepGroup：有失败或未完成的步骤时，摘要写出数量", () => {
  const html = renderToStaticMarkup(h(StepGroup, { steps: [step({ status: "error" }), step({ id: "b", status: "stopped", durationMs: undefined })], settled: true }));
  assert.match(html, /2 个步骤/);
  assert.match(html, /1 个失败/);
  assert.match(html, /1 个未完成/);
});

test("splitApprovalName 拆出子 Agent 来源", () => {
  assert.deepEqual(splitApprovalName("投放执行员 · ads / update_bid"), { source: "投放执行员", name: "ads / update_bid" });
  assert.deepEqual(splitApprovalName("示例营销指标"), { source: null, name: "示例营销指标" });
});

const approval = { actionId: "a1", name: "投放执行员 · ads / update_bid", tool: "mcp_x", agentId: "ag", args: { campaign_id: "cmp_1", bid_change: "-10%" } };
const forwarded = { source: "投放执行员", label: "ads / update_bid" };

// I1：来源用数据判断（approval_required.agentId 就是实际执行工具的 Agent，server/engine/approval.ts），不从名字里猜
const agentNames: Record<string, string> = { main: "落地页诊断助手", sub: "投放 · 执行员" };
const nameOf = (id: string) => agentNames[id];

test("approvalOrigin（I1）：名字里含「 · 」的顶层工具——是本会话 Agent 自己的调用，不拆名字、不标来源", () => {
  const top = { ...approval, name: "Ptengine · 查询指标", agentId: "main" };
  assert.deepEqual(approvalOrigin(top, "main", nameOf), { source: null, label: "Ptengine · 查询指标" });
});

test("approvalOrigin（I1）：名字里含「 · 」的子 Agent——按 agentId 找到 Agent 名，只去掉这一段前缀", () => {
  const fwd = { ...approval, name: "投放 · 执行员 · ads / update_bid", agentId: "sub" };
  assert.deepEqual(approvalOrigin(fwd, "main", nameOf), { source: "投放 · 执行员", label: "ads / update_bid" });
});

test("approvalOrigin：找不到对应的 Agent（例如已被删除）时才退回按名字拆", () => {
  const gone = { ...approval, name: "旧助手 · 查询", agentId: "deleted" };
  assert.deepEqual(approvalOrigin(gone, "main", nameOf), { source: "旧助手", label: "查询" });
});

test("ApprovalCard：标题、来源标签、参数收进「查看详情」（认不出的工具不默认摊开原始参数，稳定性反馈 I10）、以后自动执行、允许执行按钮", () => {
  const html = renderToStaticMarkup(h(ApprovalCard, { approval, ...forwarded, timeoutSeconds: 300, canEdit: true, onDecide: noop }));
  assert.match(html, /需要你确认：ads \/ update_bid/);
  assert.match(html, /来自子 Agent · 投放执行员/);
  assert.doesNotMatch(html, /campaign_id/);
  assert.match(html, /查看详情/);
  assert.match(html, /以后自动执行/);
  assert.match(html, /允许执行/);
  assert.match(html, /5 分钟内未处理将自动拒绝/);
});

test("ApprovalCard（I1）：来源由调用方给出——顶层工具名字里的「 · 」原样显示，不标「来自子 Agent」", () => {
  const top = { ...approval, name: "Ptengine · 查询指标", agentId: "main" };
  const html = renderToStaticMarkup(h(ApprovalCard, { approval: top, source: null, label: "Ptengine · 查询指标", timeoutSeconds: 300, canEdit: true, onDecide: noop }));
  assert.match(html, /需要你确认：Ptengine · 查询指标/);
  assert.match(html, /以后自动执行「Ptengine · 查询指标」/);
  assert.doesNotMatch(html, /来自子 Agent/);
});

test("ApprovalCard retry_after_interrupt 变体：红色提示、换一个标题、不提供自动允许、确认按钮换文案", () => {
  const html = renderToStaticMarkup(h(ApprovalCard, { approval: { ...approval, reason: "retry_after_interrupt" }, ...forwarded, timeoutSeconds: 300, canEdit: true, onDecide: noop }));
  assert.match(html, /上次执行结果未知，确认再执行一次？/);
  assert.match(html, /可能已经生效/);
  assert.doesNotMatch(html, /以后自动执行/);
  assert.match(html, /确认再执行一次/);
});

test("ApprovalCard：查看者只能看，没有按钮", () => {
  const html = renderToStaticMarkup(h(ApprovalCard, { approval, ...forwarded, timeoutSeconds: 300, canEdit: false, onDecide: noop }));
  assert.match(html, /查看者无法处理审批/);
  assert.doesNotMatch(html, /允许执行/);
});

test("RunErrorItem：有 onRetry 时显示重试按钮", () => {
  assert.match(renderToStaticMarkup(h(RunErrorItem, { message: "模型服务返回 429", onRetry: () => {} })), /重试/);
  assert.doesNotMatch(renderToStaticMarkup(h(RunErrorItem, { message: "x" })), /重试/);
});

test("ArtifactCard：显示大小和保存状态", () => {
  const html = renderToStaticMarkup(h(ArtifactCard, { title: "落地页诊断报告", bytes: 12 * 1024, saved: false, onOpen: () => {} }));
  assert.match(html, /HTML 页面 · 12 KB · 未保存/);
});

// ---- Transcript：消息轮次、步骤、审批卡、资产卡片的渲染（从 ConversationPage 抽出，M2 窄栏复用）----
const agentRes = { id: "main", kind: "agent", name: "落地页诊断助手", data: { color: "blue", description: "分析转化漏斗" } } as any;
const noArtifacts = { sessionArtifacts: [], byId: new Map(), inText: new Map(), orphans: [] };
const transcript = (over: any = {}) =>
  renderToStaticMarkup(
    h(Transcript, {
      variant: "page",
      turns: [],
      agent: agentRes,
      canEdit: true,
      running: false,
      busy: false,
      artifacts: noArtifacts,
      liveStepIds: new Set<string>(),
      approvalView: () => ({ source: null, label: "工具", timeoutSeconds: 300 }),
      onDecide: noop,
      onReconnect: () => {},
      onOpenArtifact: () => {},
      ...over,
    }),
  );
const artifactStep = {
  type: "steps",
  id: "steps-1",
  steps: [step({ id: "c9", kind: "artifact", kindLabel: "资产", name: "报告", toolName: "create_artifact", artifactId: "art_1" })],
};
const turnWith = (...items: any[]) => ({ id: "t1", user: { id: "u1", text: "诊断一下", createdAt: 0 }, items, running: false });

test("Transcript：variant 控制宽度与留白——page 居中限宽 720px，panel 随父容器", () => {
  const page = transcript({ variant: "page" });
  const panel = transcript({ variant: "panel" });
  assert.match(page, /^<div class="[^"]*max-w-\[720px\][^"]*px-6/);
  assert.doesNotMatch(panel, /max-w-\[720px\]/);
  assert.match(panel, /^<div class="[^"]*px-4/);
});

test("Transcript：没有轮次也不在运行时显示空状态；运行中的最后一轮立刻有署名与状态行（没有第一个字也有）", () => {
  assert.match(transcript(), /和 落地页诊断助手 开始会话/);
  const think = { kind: "think", text: "正在思考…", key: "think", since: null, waiting: false };
  const live = transcript({ turns: [{ ...turnWith(), running: true }], running: true, liveRun: { activity: think, reasoningMs: 0 } });
  assert.match(live, /data-agent-byline="main" data-live=""[\s\S]*落地页诊断助手[\s\S]*run-shimmer[^>]*>正在思考…/);
  assert.match(live, /run-breathe/);
  // 等你确认：不呼吸、不光扫，警示色
  const wait = transcript({ turns: [{ ...turnWith(), running: true }], running: true, liveRun: { activity: { ...think, kind: "approval", text: "等待你确认", key: "approval", waiting: true }, reasoningMs: 0 } });
  assert.doesNotMatch(wait, /run-breathe|run-shimmer/);
  assert.match(wait, /text-warn-fg[\s\S]*等待你确认/);
  // 没有运行时不再画「正在思考」
  assert.doesNotMatch(transcript({ turns: [turnWith()] }), /正在思考/);
});

test("Transcript：失败 / 停止的运行在署名后写「没能完成 / 已停止 · 用时」，推理过的写「思考了 N 秒」，完成的总用时在最后一段回复", () => {
  const text = { type: "text", id: "x1", markdown: "答", streaming: false, createdAt: 0 };
  const turn = { ...turnWith(text), runId: "r1" };
  const html = (status: string) => transcript({ turns: [turn], runInfo: () => ({ status, durationMs: 4000, reasoningMs: 9200 }) });
  assert.match(html("failed"), /data-run-ended="failed"[\s\S]*没能完成 · 用时 4 秒/);
  assert.match(html("cancelled"), /data-run-ended="stopped"[\s\S]*已停止 · 用时 4 秒/);
  assert.match(html("completed"), /思考了 9 秒/);
  assert.match(html("completed"), /用时 4\.0 秒/);
  assert.doesNotMatch(html("completed"), /data-run-ended/);
});

test("Transcript（M5）：步骤产出的资产还没载入时，只有运行中或刚在本页实时创建的才写「正在载入」", () => {
  const turns = [turnWith(artifactStep)];
  assert.match(transcript({ turns }), /资产已删除或不可用/);
  assert.doesNotMatch(transcript({ turns }), /正在载入/);
  assert.match(transcript({ turns, running: true }), /资产已创建，正在载入…/);
  assert.match(transcript({ turns, liveStepIds: new Set(["c9"]) }), /资产已创建，正在载入…/);
});

test("Transcript：步骤产出的资产已载入时显示资产卡片，正在查看的那张标「正在查看」", () => {
  const art = { id: "art_1", kind: "artifact", name: "诊断报告", data: { content: "<html></html>" } } as any;
  const artifacts = { ...noArtifacts, sessionArtifacts: [art], byId: new Map([["art_1", art]]) };
  const html = transcript({ turns: [turnWith(artifactStep)], artifacts, activeArtifact: "<html></html>" });
  assert.match(html, /诊断报告/);
  assert.match(html, /正在查看/);
});

test("Transcript（I1）：审批卡的来源与名称来自 approvalView，不从名字里拆", () => {
  const a = { actionId: "act1", name: "Ptengine · 查询指标", tool: "mcp_x", agentId: "main", args: {} };
  const html = transcript({
    turns: [turnWith({ type: "approvals", id: "approvals-1", approvals: [a] })],
    approvalView: () => ({ source: null, label: "Ptengine · 查询指标", timeoutSeconds: 120 }),
  });
  assert.match(html, /需要你确认：Ptengine · 查询指标/);
  assert.doesNotMatch(html, /来自子 Agent/);
  assert.match(html, /2 分钟内未处理将自动拒绝/);
});

test("Transcript：重试只挂在最后一轮的运行错误上；连接中断的错误给「重新连接」", () => {
  const err = (id: string, kind?: string) => ({ type: "error", id, message: `错误 ${id}`, ...(kind ? { kind } : {}) });
  const turns = [
    { ...turnWith(err("e1", "run")), id: "t1" },
    { ...turnWith(err("e2", "run")), id: "t2" },
  ];
  assert.equal((transcript({ turns, onRetry: () => {} }).match(/重试/g) ?? []).length, 1);
  assert.match(transcript({ turns: [turnWith(err("e3", "stream"))], onRetry: () => {} }), /重新连接/);
});

test("Transcript（F1）：事件连接自动重连期间显示一行安静的「重新连接中…」（role=status），不是错误、没有按钮", () => {
  const html = transcript({ turns: [turnWith()], running: true, busy: true, reconnecting: true });
  assert.match(html, /role="status"[^>]*>[^<]*重新连接中…/);
  assert.doesNotMatch(html, /role="alert"/);
  assert.doesNotMatch(transcript({ turns: [turnWith()], running: true, busy: true }), /重新连接中/);
});

test("F8 Transcript：被中断的运行显示「服务升级中断了这次运行」与「继续」——只在最后一轮、给了 onContinue 时有按钮", async () => {
  const { InterruptedItem } = await import("../src/features/conversation/Notices.tsx");
  const item = { type: "interrupted", id: "intr", text: "服务升级中断了这次运行" };
  const html = transcript({ turns: [turnWith(item)], onContinue: () => {} });
  assert.match(html, /服务升级中断了这次运行/);
  assert.match(html, />继续<\/button>/);
  assert.doesNotMatch(transcript({ turns: [turnWith(item)] }), />继续</, "查看者 / 运行中没有 onContinue：不给按钮");
  const two = transcript({ turns: [{ ...turnWith(item), id: "t0" }, turnWith()], onContinue: () => {} });
  assert.doesNotMatch(two, />继续</, "更早轮次里的中断不给按钮");
  assert.match(renderToStaticMarkup(h(InterruptedItem, { text: "x" })), /role="note"/);
});

test("AssistantText：协议相对的 //host 链接也按外链处理，在新标签页打开", () => {
  const html = renderToStaticMarkup(h(AssistantText, { markdown: "[外站](//evil.example/x)", streaming: false, createdAt: 0, showTokens: false }));
  assert.match(html, /<a href="\/\/evil\.example\/x" target="_blank" rel="noopener noreferrer">外站<\/a>/);
});

test("QueuePanel：按类别标注排队项并给每项一个取消按钮；空列表不渲染", async () => {
  const { QueuePanel } = await import("../src/features/conversation/QueuePanel.tsx");
  const items = [
    { entryId: "e1", kind: "steer" as const, text: "插进本轮" },
    { entryId: "e2", kind: "followUp" as const, text: "收尾后追问" },
    { entryId: "e3", kind: "nextRun" as const, text: "下一轮再问" },
  ];
  const html = renderToStaticMarkup(h(QueuePanel, { items, onCancel: noop }));
  assert.match(html, /插话/);
  assert.match(html, /排队/);
  assert.match(html, /下一轮/);
  assert.match(html, /收尾后追问/);
  assert.equal((html.match(/aria-label="取消排队"/g) || []).length, 3);
  // 空列表不渲染列表；读屏的播报区一直挂着（插话成功不再弹提示，新的一条出现时由它播报）
  assert.equal(renderToStaticMarkup(h(QueuePanel, { items: [], onCancel: noop })), '<div aria-live="polite" aria-relevant="additions" data-queue-panel="true"></div>');
});

test("/ 选择列表：列出命令（名字、说明），按模板与技能分组，高亮当前项", async () => {
  const { SlashPickerView, slashRows } = await import("../src/features/conversation/SlashPicker.tsx");
  const { items, groups } = slashRows(
    [
      { kind: "template", group: "template", name: "weekly", description: "周报" },
      { kind: "skill", group: "bound", name: "campaign-analysis", description: "分析营销活动表现" },
    ],
    "",
  );
  const html = renderToStaticMarkup(h(SlashPickerView, { inline: true, query: "", items, groups, activeIndex: 1, none: false, title: "使用技能或模板", onPick: noop, onHover: noop }));
  assert.match(html, /\/weekly/);
  assert.match(html, /周报/);
  assert.match(html, />模板</);
  assert.match(html, />技能</);
  assert.match(html, /campaign-analysis/);
  assert.match(html, /aria-selected="true"/);
});

test("UserMessage：有兄弟分支时渲染 1/2 与上一/下一分支按钮，有标签时渲染角标；没有则都不渲染", () => {
  const withSiblings = renderToStaticMarkup(
    h(UserMessage, {
      text: "第二问",
      createdAt: 0,
      siblings: { index: 0, total: 2, targets: ["leaf-a", "leaf-b"] },
      label: "起点",
      onSwitch: noop,
      onEdit: noop,
      onLabel: noop,
    }),
  );
  assert.match(withSiblings, /<span>1 \/ 2<\/span>/);
  assert.match(withSiblings, /aria-label="上一个分支"/);
  assert.match(withSiblings, /aria-label="下一个分支"/);
  assert.match(withSiblings, /起点/);
  assert.match(withSiblings, /编辑重发/);
  const plain = renderToStaticMarkup(h(UserMessage, { text: "第一问", createdAt: 0, siblings: { index: 0, total: 1, targets: ["x"] }, onEdit: noop }));
  assert.doesNotMatch(plain, /上一个分支/);
  assert.doesNotMatch(plain, /<span>1 \/ 1<\/span>/);
});

test("Transcript：最后一轮在空闲且可编辑时显示「重新生成」；运行中或查看者不显示", () => {
  const base = {
    agent: { id: "a", kind: "agent", name: "助手", data: { color: "blue" } } as any,
    canEdit: true,
    running: false,
    busy: false,
    artifacts: { sessionArtifacts: [], byId: new Map(), inText: new Map(), orphans: [] },
    liveStepIds: new Set<string>(),
    approvalView: () => ({ source: null, label: "", timeoutSeconds: 300 }),
    onDecide: noop,
    onReconnect: () => {},
    onOpenArtifact: () => {},
    variant: "page" as const,
    onRegenerate: () => {},
  };
  const turns = [
    { id: "u1", user: { id: "u1", text: "第一问", createdAt: 1 }, items: [{ type: "text", id: "t1", markdown: "回复1", streaming: false, createdAt: 2 }], running: false },
    { id: "u2", user: { id: "u2", text: "第二问", createdAt: 3 }, items: [{ type: "text", id: "t2", markdown: "回复2", streaming: false, createdAt: 4 }], running: false },
  ] as any;
  const idle = renderToStaticMarkup(h(Transcript, { ...base, turns }));
  assert.equal((idle.match(/重新生成/g) || []).length, 1, "只有最后一轮有重新生成");
  const running = renderToStaticMarkup(h(Transcript, { ...base, turns, running: true }));
  assert.doesNotMatch(running, /重新生成/);
  const viewer = renderToStaticMarkup(h(Transcript, { ...base, turns, canEdit: false }));
  assert.doesNotMatch(viewer, /重新生成/);
});

test("RunTraceList：按父子关系缩进列出 span，显示名字、耗时与状态；空列表给提示", async () => {
  const { RunTraceList } = await import("../src/features/conversation/RunTraceList.tsx");
  const spans = [
    { id: "s1", parentId: null, name: "kumi.run", attributes: { status: "completed" }, startedAt: 1000, endedAt: 3500, status: "ok", error: null },
    { id: "s2", parentId: "s1", name: "pi.harness.hook", attributes: { hook: "before_tool" }, startedAt: 1200, endedAt: 1300, status: "ok", error: null },
    { id: "s3", parentId: "s1", name: "pi.harness.hook", attributes: { hook: "before_payload" }, startedAt: 1400, endedAt: 2400, status: "error", error: "boom" },
  ];
  const html = renderToStaticMarkup(h(RunTraceList, { spans }));
  assert.match(html, /kumi\.run/);
  assert.equal((html.match(/pi\.harness\.hook/g) || []).length, 2);
  assert.match(html, /aria-level="1"/);
  assert.match(html, /aria-level="2"/);
  assert.match(html, /2\.5 秒/);
  assert.match(html, /boom/);
  const empty = renderToStaticMarkup(h(RunTraceList, { spans: [] }));
  assert.match(empty, /没有追踪记录/);
});

test("UserMessage：带图片时渲染图片占位（alt 含序号），并通过回调取图片地址", () => {
  const html = renderToStaticMarkup(
    h(UserMessage, { text: "看图", createdAt: 0, images: [{ index: 1, mimeType: "image/png" }], imageSrc: (i: number) => `blob:img-${i}` }),
  );
  assert.match(html, /<img[^>]*src="blob:img-1"/);
  assert.match(html, /alt="图片 1"/);
});

test("Composer：有附件时显示缩略图与移除按钮；「+」菜单存在（里面有上传附件）", async () => {
  const { Composer } = await import("../src/features/conversation/Composer.tsx");
  const html = renderToStaticMarkup(
    h(Composer, {
      value: "",
      onChange: () => {},
      mode: "idle",
      placeholder: "回复…",
      onSend: () => {},
      onSteer: () => {},
      onStop: () => {},
      attachments: [{ id: "a1", name: "shot.png", mimeType: "image/png", size: 4, previewUrl: "blob:shot", status: "done", uploadId: "up_0123456789abcdef0123" }],
      onAttach: () => {},
      onRemoveAttachment: () => {},
    }),
  );
  assert.match(html, /aria-label="移除附件 shot\.png"/);
  assert.match(html, /aria-label="添加附件、引用资产、使用技能或模板"/);
  assert.match(html, /<img[^>]*src="blob:shot"/);
});

test("Composer：非图片附件显示为文件卡（名称与大小），不渲染 <img>；附件选择器接受任意文件", async () => {
  const { Composer } = await import("../src/features/conversation/Composer.tsx");
  const html = renderToStaticMarkup(
    h(Composer, {
      value: "",
      onChange: () => {},
      mode: "idle",
      placeholder: "回复…",
      onSend: () => {},
      onSteer: () => {},
      onStop: () => {},
      attachments: [{ id: "a2", name: "报表.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", size: 3 * 1024, status: "done", uploadId: "up_0123456789abcdef0125" }],
      onAttach: () => {},
      onRemoveAttachment: () => {},
    }),
  );
  assert.match(html, /报表\.xlsx/);
  assert.match(html, /3\.0 KB/);
  assert.doesNotMatch(html, /<img[^>]*报表/);
  assert.match(html, /aria-label="添加附件、引用资产、使用技能或模板"/);
  assert.doesNotMatch(html, /accept="image/);
});

test("UserMessage：图片附件显示缩略图（地址由 fileSrc 给出，可点开大图），非图片附件显示文件卡；有图片附件时不重复显示图片块", () => {
  const files = [
    { id: "up_0123456789abcdef0123", name: "shot.png", mimeType: "image/png", size: 2048 },
    { id: "up_0123456789abcdef0124", name: "说明.pdf", mimeType: "application/pdf", size: 4096 },
  ];
  const html = renderToStaticMarkup(
    h(UserMessage, { text: "看图", createdAt: 0, files, images: [{ index: 1, mimeType: "image/png" }], imageSrc: () => "blob:block", fileSrc: (id: string) => (id.endsWith("23") ? "blob:local-shot" : undefined), onDownloadFile: () => {} }),
  );
  assert.match(html, /<img[^>]*src="blob:local-shot"[^>]*alt="shot\.png"|<img[^>]*alt="shot\.png"[^>]*src="blob:local-shot"/);
  assert.match(html, /aria-label="查看大图 shot\.png"/);
  assert.match(html, /aria-label="下载附件 说明\.pdf"/);
  assert.doesNotMatch(html, /blob:block/, "图片附件已显示缩略图，不再重复显示图片块");
  // 地址还没取到：显示占位，不是空白
  const loading = renderToStaticMarkup(h(UserMessage, { text: "看图", createdAt: 0, files: files.slice(0, 1), fileSrc: () => undefined }));
  assert.match(loading, /data-attachment-loading/);
});

test("UserMessage：带文件附件时渲染下载按钮（aria-label 含文件名）", () => {
  const html = renderToStaticMarkup(h(UserMessage, { text: "读一下", createdAt: 0, files: [{ id: "up_1", name: "说明.pdf", mimeType: "application/pdf", size: 2048 }], onDownloadFile: () => {} }));
  assert.match(html, /aria-label="下载附件 说明\.pdf"/);
  assert.match(html, /2\.0 KB/);
});

test("FileArtifactCard：会话里保存到资产库的文件显示名称、类型与大小，并有「查看」「下载」", async () => {
  const { FileArtifactCard } = await import("../src/features/conversation/ArtifactCard.tsx");
  const html = renderToStaticMarkup(h(FileArtifactCard, { name: "todo-app.zip", kindLabel: "项目包", size: 12 * 1024, onOpen: () => {}, onDownload: () => {} }));
  assert.match(html, /todo-app\.zip/);
  assert.match(html, /项目包 · 12\.0 KB · 已保存到资产库/);
  assert.match(html, />查看</);
  assert.match(html, /aria-label="下载 todo-app\.zip"/);
});

test("PreviewCard：显示标题，不显示内部预览地址（UX 审查 #22）；「打开预览」「新窗口」；打开后换成「已在上方 / 右侧打开」+「关闭预览」（#21）", async () => {
  const { PreviewCard } = await import("../src/features/conversation/ArtifactCard.tsx");
  const html = renderToStaticMarkup(h(PreviewCard, { title: "待办应用", url: "https://8000-x.preview.kumi.example/", active: false, onOpen: () => {} }));
  assert.match(html, /待办应用/);
  assert.doesNotMatch(html, />[^<]*8000-x\.preview\.kumi\.example[^<]*</, "地址不作为文字显示");
  assert.match(html, />应用预览</);
  assert.match(html, />打开预览</);
  assert.match(html, /href="https:\/\/8000-x\.preview\.kumi\.example\/"[^>]*target="_blank"[^>]*rel="noopener noreferrer"/);
  const on = renderToStaticMarkup(h(PreviewCard, { title: "待办应用", url: "https://8000-x.preview.kumi.example/", active: true, onOpen: () => {}, onClose: () => {} }));
  assert.match(on, /<span class="md:hidden">已在上方打开<\/span><span class="hidden md:inline">已在右侧打开<\/span>/);
  assert.match(on, /data-preview-close[^>]*>关闭预览</);
  assert.doesNotMatch(on, /data-preview-open/);
});

test("ArtifactSplit：预览类（url）用 PreviewFrame 嵌入，不出现「代码」切换与「保存到资产库」", async () => {
  const { ArtifactSplit } = await import("../src/features/conversation/ArtifactSplit.tsx");
  const { setPreviewHosts } = await import("../src/components/PreviewFrame.tsx");
  setPreviewHosts(["preview.kumi.example"]);
  const html = renderToStaticMarkup(h(ArtifactSplit, { artifact: { title: "待办应用", content: "", url: "https://8000-x.preview.kumi.example/" }, onClose: () => {}, onSave: () => {} }));
  assert.match(html, /<object[^>]*data="https:\/\/8000-x\.preview\.kumi\.example\/"/);
  assert.doesNotMatch(html, />代码</);
  assert.doesNotMatch(html, /保存到资产库/);
  setPreviewHosts([]);
});

test("Composer：选定的斜杠命令显示成标签（技能 / 模板 + 名字 + 移除），输入框里只剩补充文本，选择列表收起", async () => {
  const { Composer } = await import("../src/features/conversation/Composer.tsx");
  const base = { onChange: () => {}, mode: "idle" as const, placeholder: "回复…", onSend: () => {}, onSteer: () => {}, onStop: () => {} };
  const commands = [{ kind: "skill" as const, group: "bound" as const, name: "app-creator", description: "创建应用" }];
  const html = renderToStaticMarkup(h(Composer, { ...base, value: "/app-creator 做个待办", commands }));
  assert.match(html, /data-slash-chip="skill"/);
  assert.match(html, /\/app-creator/);
  assert.match(html, /aria-label="移除技能 app-creator"/);
  assert.match(html, /<textarea[^>]*>做个待办<\/textarea>/, "输入框里不再出现 /app-creator");
  assert.doesNotMatch(html, /role="listbox"/, "选定后菜单收起");
  // 还在输入名字时不是标签（选择列表由输入事件唤起，见 scripts/composer-walkthrough.mjs）
  const typing = renderToStaticMarkup(h(Composer, { ...base, value: "/app", commands }));
  assert.doesNotMatch(typing, /data-slash-chip/);
});

test("UserMessage：调用技能的消息把技能名显示成标签，气泡里只剩补充要求", () => {
  const html = renderToStaticMarkup(h(UserMessage, { text: "/app-creator 做个待办", skill: "app-creator", createdAt: 0 }));
  assert.match(html, /data-skill-chip="app-creator"/);
  assert.match(html, /做个待办/);
  assert.doesNotMatch(html, />\/app-creator 做个待办</);
  const plain = renderToStaticMarkup(h(UserMessage, { text: "/etc/hosts 怎么改", createdAt: 0 }));
  assert.doesNotMatch(plain, /data-skill-chip/);
});

test("Transcript（跨分支：集成卡片 × 成员角色）：成员能看集成卡片、去连接，但没有「发布…」；能改配置的人有；谁都没有「绑定到 Agent…」（S1-4：发布后 Kumi 就能用）", () => {
  const integ = (status: string) => ({
    type: "steps",
    id: "steps-i",
    steps: [step({ id: "c7", kind: "tool", kindLabel: "工具", name: "试调用", toolName: "test_integration", integration: { id: "integration_1", name: "Google Sheets", status, connected: true } })],
  });
  const member = (status: string) => transcript({ turns: [turnWith(integ(status))], canEdit: true, canConfigure: false });
  const editor = (status: string) => transcript({ turns: [turnWith(integ(status))], canEdit: true, canConfigure: true });
  assert.match(member("draft"), /Google Sheets/);
  assert.doesNotMatch(member("draft"), /发布…/);
  assert.doesNotMatch(member("ready"), /绑定到 Agent…/);
  assert.match(editor("draft"), /发布…/);
  assert.doesNotMatch(editor("ready"), /绑定/);
});

test("Transcript（运行保护）：达到上限后收尾轮给出了总结 → 「已达到上限 · 已给出总结 · 用时」；runs.guard 的提示重新打开后补上、已有同样的提示不重复", () => {
  const text = { type: "text", id: "x1", markdown: "总结", streaming: false, createdAt: 0 };
  const turn = { ...turnWith(text), runId: "r1" };
  const guard = { repeats: 6, reused: 6, reminded: true, wrapUp: "max_turns", summarized: true };
  const html = transcript({ turns: [turn], runInfo: () => ({ status: "completed", durationMs: 4000, reasoningMs: 0, guard }) });
  assert.match(html, /data-run-ended="limited"[\s\S]*已达到上限 · 已给出总结 · 用时 4 秒/);
  // 主语写回答者；提醒收尾是平台内部机制，不进转录（UX 审查 #7）
  assert.doesNotMatch(html, /提醒 落地页诊断助手 收尾|已提醒收尾/);
  assert.match(html, /步骤数到了上限，落地页诊断助手 先用现有结果给出总结/);
  // 收尾没给出总结（被停止）：照旧「已停止」
  const stopped = transcript({ turns: [turn], runInfo: () => ({ status: "cancelled", durationMs: 4000, reasoningMs: 0, guard: { ...guard, summarized: false } }) });
  assert.match(stopped, /data-run-ended="stopped"/);
  // 实时事件流里已经有同一条提示：不重复
  const live = { ...turnWith(text, { type: "notice", id: "n1", tone: "info", text: "已达到最大轮数，最后一轮请 Agent 写出总结" }), runId: "r1" };
  const once = transcript({ turns: [live], runInfo: () => ({ status: "completed", durationMs: 4000, reasoningMs: 0, guard }) });
  assert.equal(once.match(/步骤数到了上限/g)?.length, 1);
});

test("StepGroup（运行保护）：复用之前结果的步骤标「重复调用，已复用结果」，摘要写复用了几个", () => {
  const html = renderToStaticMarkup(h(StepGroup, { steps: [step({ id: "a" }), step({ id: "b", reused: 1 })] as any, settled: true }));
  assert.match(html, /2 个重复调用已复用结果|1 个重复调用已复用结果/);
  const open = renderToStaticMarkup(h(StepGroup, { steps: [step({ id: "b", reused: 1 })] as any, settled: false }));
  assert.match(open, /data-step-reused="1"[^>]*>重复调用，已复用结果/);
});

test("AssistantText：行内代码里的站内地址渲染成能点的链接（走查 8：助手把 #/connections/… 写成代码）", () => {
  const html = renderToStaticMarkup(h(AssistantText, { markdown: "Meta：`#/connections/integrations?id=integration_1`，权限 `ads_read`", streaming: false, createdAt: 0, showTokens: false }));
  assert.match(html, /<a href="#\/connections\/integrations\?id=integration_1"[^>]*data-in-app-link/);
  assert.match(html, /<code>ads_read<\/code>/);
});

test("QueuePanel：取消中的那一项按钮立即禁用、显示转圈并标 aria-busy，其他项照常可点", async () => {
  const { QueueList } = await import("../src/features/conversation/QueuePanel.tsx");
  const items = [
    { entryId: "58", kind: "steer" as const, text: "顺便加急" },
    { entryId: "59", kind: "followUp" as const, text: "再看看" },
  ];
  const html = renderToStaticMarkup(h(QueueList, { items, pending: new Set(["58"]), onCancel: noop }));
  const rows = html.split("<li").slice(1);
  assert.match(rows[0], /aria-busy="true"/);
  assert.match(rows[0], /disabled=""/);
  assert.match(rows[0], /animate-spin/);
  assert.match(rows[0], /aria-label="正在取消"/);
  assert.doesNotMatch(rows[1], /disabled=""|aria-busy="true"|animate-spin/);
  assert.match(rows[1], /aria-label="取消排队"/);
});
