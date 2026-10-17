/**
 * 工作卡片的渲染（WorkCard.tsx + Transcript）：进行中 / 完成后 / 完成后展开过程三种状态，操作行一轮只出现一次，
 * 复制的是最终回答，标题按状态写（没做完：原因），键盘可达的展开 / 收起控件（button + aria-expanded + aria-controls），
 * 不引入新动效（没有 spin / pulse，收起展开走 Collapse），输入框下的状态行写任务标题与第几步。
 * 浏览器里的真实点击、Tab / Enter、减少动态效果、420 / 1280 几何由 scripts/work-card-walkthrough.mjs 走查。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buildTurns, type BuildInput } from "../src/features/conversation/model.ts";
import { createLabeler } from "../src/features/conversation/labels.ts";
import { Transcript } from "../src/features/conversation/Transcript.tsx";
import { WorkCard, liveWorkStatus, workTitle } from "../src/features/conversation/WorkCard.tsx";
import { RunStatusBar } from "../src/features/conversation/RunStatus.tsx";
import { workLayout } from "../src/features/conversation/workLayout.ts";
import en from "../shared/i18n/locales/en/conversation.ts";
import ja from "../shared/i18n/locales/ja/conversation.ts";

const label = createLabeler([] as any, new Map());
let seq = 0;
const at = () => 1_700_000_000_000 + ++seq * 1000;
const user = (text: string): any => ({ id: `u${++seq}`, role: "user", content: text, data: { role: "user", content: [{ type: "text", text }] }, runId: "r1", createdAt: at() });
const asst = (text: string | null, calls: { id: string; name: string; args?: any }[] = []): any => ({
  id: `a${++seq}`,
  role: "assistant",
  content: text ?? "",
  data: { role: "assistant", content: [...(text ? [{ type: "text", text }] : []), ...calls.map((c) => ({ type: "toolCall", id: c.id, name: c.name, arguments: c.args ?? {} }))], timestamp: at() },
  runId: "r1",
  createdAt: at(),
});
const result = (id: string, name: string, durationMs = 1000): any => ({ id: `t-${id}`, role: "toolResult", content: "ok", data: { role: "toolResult", toolCallId: id, toolName: name, content: [{ type: "text", text: "ok" }], isError: false, timestamp: at(), durationMs }, runId: "r1", createdAt: at() });

const run = [
  user("图谱还是空白的，修一下"),
  asst("找到原因：图形组件在这个环境里画不出来。", [
    { id: "tt", name: "set_task_title", args: { doing: "正在修「图谱浏览器」", done: "修好了「图谱浏览器」" } },
    { id: "c1", name: "bash", args: { command: "npm ls sigma" } },
  ]),
  result("tt", "set_task_title"),
  result("c1", "bash", 17000),
  asst("确认新版本的用法。", [{ id: "c2", name: "read", args: { path: "README.md" } }]),
  result("c2", "read"),
  asst("恢复应用源码。", [{ id: "c3", name: "bash", args: { command: "git checkout ." } }]),
  result("c3", "bash", 2000),
  asst("图谱现在能正常显示了，已发布为 v5。\n\n打开应用看看效果。"),
];
const build = (messages: any[], o: Partial<BuildInput> = {}) => buildTurns({ messages, running: false, partial: "", tools: {}, approvals: [], notices: [], error: null, label, ...o });

const transcript = (turns: any[], o: Record<string, unknown> = {}) =>
  renderToStaticMarkup(
    h(Transcript as any, {
      turns,
      agent: { id: "a", kind: "agent", name: "Kumi", data: { color: "blue", system: "kumi" } },
      canEdit: true,
      running: false,
      artifacts: { sessionArtifacts: [], byId: new Map(), inText: new Map(), orphans: [] },
      liveStepIds: new Set<string>(),
      approvalView: () => ({ source: null, label: "", timeoutSeconds: 300 }),
      onDecide: async () => {},
      onReconnect: () => {},
      onOpenArtifact: () => {},
      onSaveMessage: () => {},
      onRegenerate: () => {},
      onEvalRun: () => {},
      variant: "page",
      runInfo: () => ({ status: "completed", durationMs: 160_000, reasoningMs: 0 }),
      ...o,
    }),
  );
const count = (html: string, re: RegExp) => (html.match(re) ?? []).length;

test("完成后：卡片收成一行「修好了… · N 步 · 用时」，过程话不在正文，操作行只出现一次（复制 / 存到资产库 / 重新生成）", () => {
  const html = transcript(build(run));
  assert.match(html, /data-work-state="done"/);
  assert.match(html, /修好了「图谱浏览器」/);
  assert.match(html, /3 步 · 2 分 40 秒/);
  // 收起：列表在 inert 的折叠区里
  assert.match(html, /data-work-toggle[^>]*aria-expanded="false"|aria-expanded="false"[^>]*data-work-toggle/);
  // 过程话只在卡片里（折叠区），不作为回答渲染
  assert.equal(count(html, /prose-chat/g), 1);
  assert.equal(count(html, /data-message-actions/g), 1);
  assert.equal(count(html, />存到资产库</g), 1);
  assert.equal(count(html, />重新生成</g), 1);
  // 「加入评估集」收进「…」菜单（乔布斯评审）：操作行里一个「…」
  assert.equal(count(html, /data-message-more/g), 1);
  // 回答下面不再重复写用时（在卡片上）
  assert.doesNotMatch(html, /data-run-duration/);
  // 任务标题不是步骤
  assert.doesNotMatch(html, /set_task_title|任务标题/);
});

test("进行中：卡片展开，标题是正在做的事，「第 N 步」，当前一步加深；署名后不再另写状态行；没有回答的操作行", () => {
  const turns = build(run.slice(0, 7), { running: true });
  const html = transcript(turns, {
    running: true,
    liveRun: { activity: { kind: "tool", text: "正在调用 执行命令…", key: "tool:c3", since: null, waiting: false }, reasoningMs: 0, startedAt: Date.now() - 72_000, waitedMs: 0, waitingSince: null },
    runInfo: () => undefined,
  });
  assert.match(html, /data-work-state="running"/);
  assert.match(html, /正在修「图谱浏览器」/);
  assert.match(html, /第 3 步/);
  assert.match(html, /1 分 1\d 秒/);
  assert.match(html, /data-work-toggle[^>]*aria-expanded="true"|aria-expanded="true"[^>]*data-work-toggle/);
  assert.match(html, /data-work-current/);
  assert.match(html, /data-collapse="open"/);
  assert.doesNotMatch(html, /data-run-activity="tool"/);
  assert.equal(count(html, /data-message-actions="true"/g), 0);
  // 不引入新的循环动效
  assert.doesNotMatch(html, /animate-spin|animate-pulse/);
});

test("两步之间在想下一步：卡片末尾一行「正在思考…」", () => {
  const turns = build(run.slice(0, 6), { running: true });
  const html = transcript(turns, { running: true, liveRun: { activity: { kind: "think", text: "正在思考…", key: "think", since: null, waiting: false }, reasoningMs: 0, startedAt: Date.now(), waitedMs: 0, waitingSince: null }, runInfo: () => undefined });
  assert.match(html, /data-work-thinking[^>]*>|data-run-activity="think"/);
  assert.match(html, /正在思考…/);
});

test("完成后展开过程：每步一行，有步骤的行可再展开（button + aria-expanded + aria-controls）", () => {
  const [turn] = build(run);
  const card = workLayout(turn).card!;
  const html = renderToStaticMarkup(h(WorkCard, { card, task: turn.task, durationMs: 160_000, defaultExpanded: true }));
  assert.match(html, /data-collapse="open"/);
  assert.equal(count(html, /data-work-row=/g), 3);
  assert.match(html, /找到原因：图形组件在这个环境里画不出来。/);
  assert.match(html, /17 秒|17\.0 秒|17s/);
  const rowButtons = html.match(/<button[^>]*aria-expanded="false"[^>]*aria-controls="[^"]+"/g) ?? [];
  assert.ok(rowButtons.length >= 3, "每一行都是可用键盘展开的按钮");
  // 技术细节不铺在正文：命令只在步骤详情（再点开）里
  assert.doesNotMatch(html, /npm ls sigma|git checkout/);
});

test("没做完：标题「没做完：原因」，已完成的步骤保留；停止原因不再单独一行", () => {
  const turns = build(run.slice(0, 7), { lastRun: { status: "cancelled", error: "用户停止了运行" } });
  const html = transcript(turns, { runInfo: () => ({ status: "cancelled", durationMs: 50_000, reasoningMs: 0 }) });
  assert.match(html, /data-work-state="stopped"/);
  assert.match(html, /没做完：用户停止了运行/);
  assert.doesNotMatch(html, /data-run-ended/);
  const failed = build(run.slice(0, 7), { lastRun: { status: "failed", error: "模型服务暂时不可用。请稍后重试" } });
  const fh = transcript(failed, { runInfo: () => ({ status: "failed", durationMs: 50_000, reasoningMs: 0 }), onRetry: () => {} });
  assert.match(fh, /没做完：模型服务暂时不可用/);
  assert.match(fh, /data-work-state="failed"/);
  assert.match(fh, /重试/);
});

test("没有任务标题时的兜底标题；三语字典齐全", () => {
  assert.equal(workTitle({ state: "running", reason: null }, undefined), "正在处理");
  assert.equal(workTitle({ state: "done", reason: null }, undefined), "已完成");
  assert.equal(workTitle({ state: "failed", reason: null }, undefined), "没做完");
  for (const k of ["第 {n} 步", "正在处理", "没做完：{reason}", "没做完", "1 步", "{n} 步", "已达到上限，先给出了总结"]) {
    assert.ok((en as Record<string, string>)[k], `en: ${k}`);
    assert.ok((ja as Record<string, string>)[k], `ja: ${k}`);
  }
});

test("输入框下的状态行：正在做的事 · 第 N 步 · 用时；窄处只写第几步", () => {
  const turns = build(run.slice(0, 7), { running: true });
  const task = liveWorkStatus(turns);
  assert.deepEqual(task, { title: "正在修「图谱浏览器」", step: 3 });
  const html = renderToStaticMarkup(h(RunStatusBar, { running: true, counts: { running: 1, failed: 0, awaiting: 0 }, startedAt: Date.now() - 5000, scrollRoot: null, task }));
  assert.match(html, /正在修「图谱浏览器」 · 第 3 步 · \d 秒/);
  assert.match(html, /data-run-status-short[^>]*>第 3 步 · \d 秒/);
  // 没有卡片的运行照旧「运行中」
  assert.equal(liveWorkStatus(build([user("你好")], { running: true })), null);
});

test("轻量样式：没有外框 / 白底 / 圆角卡片 / 分隔线；标题浅色常规字重；步骤不挂图标；细线串起；用 tokens", () => {
  const [turn] = build(run);
  const card = workLayout(turn).card!;
  const html = renderToStaticMarkup(h(WorkCard, { card, task: turn.task, durationMs: 160_000, defaultExpanded: true }));
  const root = html.match(/<div data-work-card[^>]*>/)![0];
  assert.doesNotMatch(root, /\bborder\b|bg-surface|rounded-lg/);
  assert.doesNotMatch(html, /border-t\b|border-b\b|bg-surface/);
  // 标题：14px（text-body）、ink-3、悬停 ink-2，不加粗；元信息 13px ink-4
  const titleEl = html.match(/<span data-work-title[^>]*>/)![0];
  assert.match(titleEl, /text-ink-3/);
  assert.match(titleEl, /group-hover:text-ink-2/);
  assert.doesNotMatch(titleEl, /font-medium|font-semibold|font-bold|text-ink[\s"]/);
  assert.match(html, /data-work-toggle[^>]*text-body|text-body[^>]*data-work-toggle/);
  assert.match(html, /<span data-work-meta[^>]*text-ui[^>]*text-ink-4/);
  // 完成：标题前一个低饱和 ✓（ok-mark token）；步骤行没有对勾图标（整个卡片只有标题前那一个）
  assert.match(html, /data-work-mark="done"[^>]*>|text-ok-mark/);
  assert.equal(count(html, /lucide-check/g), 1);
  assert.doesNotMatch(html, /bg-ok-bg/);
  // 细线串起（1px 左边线），步骤 13px ink-3，用时 12px ink-4
  assert.match(html, /border-l border-border-strong/);
  assert.match(html, /data-work-row[^>]*>[\s\S]*?text-ui[\s\S]*?text-ink-3/);
  assert.match(html, /text-caption tabular-nums text-ink-4">17/);
  // 不写死色值
  assert.doesNotMatch(html, /#[0-9a-f]{3,8}\b|rgb\(/i);
});

test("进行中：标题前是静态小点（不加动效），当前一步 ink-2 不加粗、右侧「进行中」", () => {
  const turns = build(run.slice(0, 7), { running: true });
  const card = workLayout(turns[0]).card!;
  const html = renderToStaticMarkup(h(WorkCard, { card, task: turns[0].task, liveStartedAt: Date.now() - 32_000 }));
  assert.match(html, /data-work-mark="running"/);
  assert.match(html, /size-1\.5 rounded-full bg-ink-4/);
  assert.doesNotMatch(html, /animate-/);
  const cur = html.match(/<li[^>]*data-work-current[^>]*>[\s\S]*?<\/li>/)![0];
  assert.match(cur, /text-ink-2/);
  assert.doesNotMatch(cur, /font-medium/);
  assert.match(cur, />进行中</);
  assert.match(html, /· <!-- -->第 3 步|· 第 3 步/);
});

test("步骤详情默认收起：「查看文件列表：成功」「查看原始数据」只在点开那一步后出现；每步是按钮（aria-expanded + aria-controls）", () => {
  const msgs = [
    user("看看数据"),
    asst(null, [{ id: "b1", name: "bash", args: { command: "ls /tmp" } }]),
    result("b1", "bash", 1200),
    asst("看完了。"),
  ];
  const [turn] = build(msgs);
  const card = workLayout(turn).card!;
  const html = renderToStaticMarkup(h(WorkCard, { card, durationMs: 2000, defaultExpanded: true }));
  assert.match(html, /data-work-step="b1"/);
  assert.doesNotMatch(html, /查看原始数据|data-step-detail/);
  assert.match(html, /<button[^>]*aria-expanded="false"[^>]*aria-controls="[^"]+"[^>]*>[\s\S]*?查看文件列表/);
  // 标题行：键盘可达的按钮，收起 / 展开状态写在 aria-expanded 上，控制列表
  assert.match(html, /<button type="button" aria-expanded="true" aria-controls="([^"]+)"[^>]*data-work-toggle/);
});

test("模型没给任务标题：用服务端的兜底标题（不写「正在处理」）；模型给了的以模型为准", async () => {
  const { autoTaskText } = await import("../src/features/conversation/autoTask.ts");
  const msgs = [user("图谱还是空白的"), asst("我看一下。", [{ id: "x1", name: "bash", args: {} }]), result("x1", "bash")];
  const autoTasks = new Map([["r1", autoTaskText({ kind: "fix", target: "图谱浏览器" })]]);
  const turns = build(msgs, { running: true, autoTasks });
  assert.deepEqual(liveWorkStatus(turns), { title: "正在修「图谱浏览器」", step: 1 });
  const done = build([...msgs, asst("修好了。")], { autoTasks });
  assert.equal(workTitle(workLayout(done[0]).card!, done[0].task), "修好了「图谱浏览器」");
  // 模型调了 set_task_title：用模型的
  const own = build(run, { autoTasks: new Map([["r1", autoTaskText({ kind: "request", text: "随便" })]]) });
  assert.equal(own[0].task?.doing, "正在修「图谱浏览器」");
  for (const k of ["正在修「{name}」", "修好了「{name}」", "正在搭建「{name}」", "搭建了「{name}」", "正在接入「{name}」", "接入了「{name}」"]) {
    assert.ok((en as Record<string, string>)[k], `en: ${k}`);
    assert.ok((ja as Record<string, string>)[k], `ja: ${k}`);
  }
});

test("用户截图那种过程话（sigma / WebGL / SVG 兜底 / 沙箱 / tmp）：卡片上写步骤的人话标签，原话收进详情", () => {
  const msgs = [
    user("图谱浏览器是空白的，修一下"),
    asst("找到原因了：sigma 在这个环境里 WebGL 画不出来，改用 SVG 兜底。", [{ id: "s1", name: "bash", args: { command: "npm i sigma" } }]),
    result("s1", "bash", 16000),
    asst("沙箱被回收了，我把 /tmp 里的项目目录恢复一下。", [{ id: "s2", name: "bash", args: { command: "cp -r /tmp/app ." } }]),
    result("s2", "bash", 2000),
    asst("图形组件在部分电脑上画不出来，换成更稳的画法。", [{ id: "s3", name: "bash", args: {} }]),
    result("s3", "bash", 3000),
    asst("图谱现在能正常显示了。"),
  ];
  const [turn] = build(msgs);
  const card = workLayout(turn).card!;
  // 步骤的人话标签按命令意图（npm i → 安装依赖、cp → 整理文件）
  assert.deepEqual(card.rows.map((r) => r.text), ["安装依赖", "整理文件", "图形组件在部分电脑上画不出来，换成更稳的画法。"]);
  assert.match(card.rows[0].raw!, /sigma/);
  const html = renderToStaticMarkup(h(WorkCard, { card, durationMs: 21_000, defaultExpanded: true }));
  assert.doesNotMatch(html, /sigma|WebGL|沙箱|\/tmp/);
});
