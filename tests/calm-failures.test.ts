/**
 * 中途失败不吓人（2026-10-14 用户反馈：应用搭建里两次「发布」标红「失败」、下面两张红底大卡「应用没有发布成功」，
 * 可 Kumi 随后自己修好并发布了；「执行命令」连续重复十几行）：
 * - workLayout.failureOutcomes：失败的一步后来怎样了（已重试 / 换了做法 / 还在处理 / 最终没做成），只有最终没做成的算失败；
 * - 目标（发布应用）运行结束时仍没达成才在正文末尾出一条轻量说明（人话原因 + 再试一次），不露实现细节；
 * - 相邻的同一种步骤合成一行「构建应用 ×3 · 共 N」，过程话不合并；
 * - 「执行命令」按命令认出意图（安装依赖 / 构建应用 / 检查类型 / 启动预览…），认不出的仍是「执行命令」；
 * - 运行中底栏不写红字「N 个失败」。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buildTurns, type BuildInput } from "../src/features/conversation/model.ts";
import { createLabeler } from "../src/features/conversation/labels.ts";
import { Transcript } from "../src/features/conversation/Transcript.tsx";
import { WorkCard } from "../src/features/conversation/WorkCard.tsx";
import { RunStatusBar } from "../src/features/conversation/RunStatus.tsx";
import { StepDetail } from "../src/features/conversation/Steps.tsx";
import { PublishFailedCard, withName } from "../src/features/conversation/Notices.tsx";
import { failureOutcomes, groupSteps, mergeRows, turnStepsInOrder, workLayout } from "../src/features/conversation/workLayout.ts";
import { commandIntent, commandStepName } from "../src/features/conversation/commandIntent.ts";
import { publishFailureReason } from "../src/features/conversation/publishFailure.ts";
import { DICTS } from "../shared/i18n/locales/index.ts";

const en = DICTS.en as Record<string, string>;
const ja = DICTS.ja as Record<string, string>;

const label = createLabeler([] as any, new Map());
let seq = 0;
const at = () => 1_700_000_000_000 + ++seq * 1000;
type M = any;
const user = (text: string): M => ({ id: `u${++seq}`, role: "user", content: text, data: { role: "user", content: [{ type: "text", text }] }, runId: "r1", createdAt: at() });
const asst = (text: string | null, calls: { id: string; name: string; args?: any }[] = []): M => ({
  id: `a${++seq}`,
  role: "assistant",
  content: text ?? "",
  data: { role: "assistant", content: [...(text ? [{ type: "text", text }] : []), ...calls.map((c) => ({ type: "toolCall", id: c.id, name: c.name, arguments: c.args ?? {} }))], stopReason: calls.length ? "toolUse" : "stop", timestamp: at() },
  runId: "r1",
  createdAt: at(),
});
const result = (callId: string, name: string, text = "ok", o: { isError?: boolean; durationMs?: number } = {}): M => ({
  id: `t-${callId}`,
  role: "toolResult",
  content: text,
  data: { role: "toolResult", toolCallId: callId, toolName: name, content: [{ type: "text", text }], isError: !!o.isError, timestamp: at(), durationMs: o.durationMs ?? 1000 },
  runId: "r1",
  createdAt: at(),
});
const build = (messages: M[], o: Partial<BuildInput> = {}) => buildTurns({ messages, running: false, partial: "", tools: {}, approvals: [], notices: [], error: null, label, ...o });

const PERM_ERR = "应用用到的权限还没申请：「保存你自己的数据」。把这些权限（data.user）加进 kumi-app.json 的 permissions、重新构建后再发布（不加的话使用者打开应用会报「没有获得权限」）";
const DIST_ERR = "沙箱里没有目录 /home/user/projects/ontology-atlas/dist";
const pub = { name: "Ontology Atlas", path: "/home/user/projects/ontology-atlas/dist" };

/** 截图那一次：准备项目、几次命令、两次发布失败（权限没申请、产物目录不在）、修好后第三次发布成功 */
const head = (): M[] => [
  user("做一个本体图谱浏览应用"),
  asst(null, [
    { id: "tt", name: "set_task_title", args: { doing: "正在搭建「Ontology Atlas」", done: "搭建了「Ontology Atlas」" } },
    { id: "c1", name: "bash", args: { command: "cd /home/user/projects/ontology-atlas && npm install" } },
  ]),
  result("tt", "set_task_title"),
  result("c1", "bash", "added 120 packages", { durationMs: 40_000 }),
  asst(null, [{ id: "c2", name: "bash", args: { command: "node scripts/gen-graph.mjs" } }]),
  result("c2", "bash", "ok", { durationMs: 2000 }),
  asst(null, [{ id: "c3", name: "bash", args: { command: "node scripts/gen-graph.mjs --check" } }]),
  result("c3", "bash", "ok", { durationMs: 3000 }),
  asst(null, [{ id: "c4", name: "bash", args: { command: "node scripts/gen-graph.mjs --stats" } }]),
  result("c4", "bash", "ok", { durationMs: 5000 }),
  asst(null, [{ id: "p1", name: "publish_app", args: pub }]),
  result("p1", "publish_app", PERM_ERR, { isError: true }),
  asst(null, [{ id: "e1", name: "edit", args: { path: "kumi-app.json" } }]),
  result("e1", "edit"),
  asst(null, [{ id: "p2", name: "publish_app", args: pub }]),
  result("p2", "publish_app", DIST_ERR, { isError: true }),
];
const success = (): M[] => [
  ...head(),
  asst(null, [{ id: "c5", name: "bash", args: { command: "npm run build" } }]),
  result("c5", "bash", "built", { durationMs: 30_000 }),
  asst(null, [{ id: "p3", name: "publish_app", args: pub }]),
  result("p3", "publish_app", '{"id":"app_1","name":"Ontology Atlas"}'),
  asst("「Ontology Atlas」已经发布了，打开就能用。"),
];
const finalFail = (): M[] => [...head(), asst("这次没能发布成功，构建没有产出页面文件。")];

// ---------- 纯函数：失败后来怎样了 ----------

test("两次发布失败后成功：两次都是「已重试」，不算失败；没有正文末尾的说明", () => {
  const [turn] = build(success());
  const l = workLayout(turn);
  const o = l.card!.outcomes;
  assert.equal(o.get("p1"), "retried");
  assert.equal(o.get("p2"), "retried");
  assert.equal(l.card!.failed, 0);
  assert.ok(l.card!.rows.every((r) => r.status !== "error"));
  assert.deepEqual(l.unresolved, []);
});

test("运行中：最新那次发布失败是「还在处理」，之前那次「已重试」；都不算失败、没有说明", () => {
  const [turn] = build(head(), { running: true });
  const l = workLayout(turn);
  assert.equal(l.card!.outcomes.get("p1"), "retried");
  assert.equal(l.card!.outcomes.get("p2"), "pending");
  assert.equal(l.card!.failed, 0);
  assert.ok(l.card!.rows.every((r) => r.status !== "error"));
  assert.deepEqual(l.unresolved, []);
});

test("最终失败：运行结束时最后一次发布仍失败 → 那一步 final、计入失败，正文末尾给说明；之前那次仍是「已重试」", () => {
  const [turn] = build(finalFail());
  const l = workLayout(turn);
  assert.equal(l.card!.outcomes.get("p1"), "retried");
  assert.equal(l.card!.outcomes.get("p2"), "final");
  assert.equal(l.card!.failed, 1);
  assert.deepEqual(l.unresolved.map((s) => s.id), ["p2"]);
  // 发布后面还有别的步骤（目标类工具）也算最终没做成
  const [t2] = build([...head(), asst(null, [{ id: "x", name: "bash", args: { command: "ls" } }]), result("x", "bash"), asst("没能发布。")]);
  assert.equal(workLayout(t2).card!.outcomes.get("p2"), "final");
  // 运行出错 / 被停止：原因已在卡片标题与正文里，不再另给发布说明
  const [t3] = build(head(), { lastRun: { status: "failed", error: "模型服务暂时不可用" } });
  assert.deepEqual(workLayout(t3, "failed").unresolved, []);
});

test("非目标工具：后面换了做法 → worked_around；最后一步就失败、运行结束 → final", () => {
  const steps = [
    { id: "a", toolName: "read", name: "读取 a.md", status: "error", children: [] },
    { id: "b", toolName: "bash", name: "查看文件列表", status: "done", children: [] },
    { id: "c", toolName: "web_fetch", name: "打开网页", status: "error", children: [] },
  ] as any[];
  const done = failureOutcomes(steps, false);
  assert.equal(done.get("a"), "worked_around");
  assert.equal(done.get("c"), "final");
  const live = failureOutcomes(steps, true);
  assert.equal(live.get("a"), "worked_around");
  assert.equal(live.get("c"), "pending");
  // 同一件事又做了一次、做成了：已重试（同工具同标签）；又做了一次也失败：两次都算失败（真实复测 r4 q4b，如实计数）
  const r = failureOutcomes([{ id: "x", toolName: "bash", name: "构建应用", status: "error", children: [] }, { id: "y", toolName: "bash", name: "构建应用", status: "done", children: [] }] as any[], false);
  assert.equal(r.get("x"), "retried");
  const both = failureOutcomes([{ id: "x", toolName: "bash", name: "构建应用", status: "error", children: [] }, { id: "y", toolName: "bash", name: "构建应用", status: "error", children: [] }] as any[], false);
  assert.equal(both.get("x"), "final");
  assert.equal(both.get("y"), "final");
});

test("turnStepsInOrder：子步骤跟在父步骤后面", () => {
  const turn = { items: [{ type: "steps", id: "g", steps: [{ id: "p", children: [{ id: "c", children: [] }] }, { id: "q", children: [] }] }] } as any;
  assert.deepEqual(turnStepsInOrder(turn).map((s) => s.id), ["p", "c", "q"]);
});

// ---------- 纯函数：合并 ----------

test("连续同类步骤合成一行（含中途失败已重试的那次）；过程话不合并；不同的事不合并", () => {
  const [turn] = build(success());
  const rows = workLayout(turn).card!.rows;
  // 安装依赖 + 运行脚本 ×3 + 发布 + 编辑 + 发布 + 构建 + 发布
  assert.deepEqual(rows.map((r) => [r.steps[0].name, r.steps.length]), [["安装依赖", 1], ["运行脚本", 3], ["发布「Ontology Atlas」", 1], ["编辑 kumi-app.json", 1], ["发布「Ontology Atlas」", 1], ["构建应用", 1], ["发布「Ontology Atlas」", 1]]);
  const merged = rows.find((r) => r.merged)!;
  assert.equal(merged.steps.length, 3);
  assert.equal(merged.steps[0].name, "运行脚本");
  assert.equal(merged.durationMs, 10_000);
  assert.equal(rows.filter((r) => r.merged).length, 1);
  // 失败后立刻又做同一件事：合成一行，计 2 次，这一行不算失败
  const [t2] = build([
    user("构建一下"),
    asst(null, [{ id: "b1", name: "bash", args: { command: "npm run build" } }]),
    result("b1", "bash", "error TS2304", { isError: true }),
    asst(null, [{ id: "b2", name: "bash", args: { command: "npm run build" } }]),
    result("b2", "bash", "built"),
    asst("构建好了。"),
  ]);
  const l2 = workLayout(t2).card!;
  assert.equal(l2.rows.length, 1);
  assert.equal(l2.rows[0].merged, true);
  assert.equal(l2.rows[0].steps.length, 2);
  assert.equal(l2.rows[0].status, "done");
  assert.equal(l2.outcomes.get(l2.rows[0].steps[0].id), "retried");
  // 过程话的行不合并（即使下面挂的是同样的步骤）
  const s = (id: string) => ({ id, toolName: "bash", name: "执行命令", status: "done", children: [] }) as any;
  const sentence = [
    { id: "r1", text: "我先看看。", steps: [s("1")], status: "done", notes: [] },
    { id: "r2", text: "再确认一下。", steps: [s("2")], status: "done", notes: [] },
    { id: "r3", text: null, steps: [s("3")], status: "done", notes: [] },
    { id: "r4", text: null, steps: [s("4")], status: "done", notes: [] },
  ] as any[];
  const m = mergeRows(sentence);
  assert.deepEqual(m.map((r) => [r.id, r.steps.length]), [["r1", 1], ["r2", 1], ["r3", 2]]);
});

test("groupSteps：过程话下面的步骤里，相邻同一种合成一组", () => {
  const s = (id: string, name: string, toolName = "bash") => ({ id, toolName, name, status: "done", children: [] }) as any;
  assert.deepEqual(groupSteps([s("1", "a"), s("2", "a"), s("3", "b"), s("4", "a"), s("5", "a", "read")]).map((g) => g.map((x) => x.id)), [["1", "2"], ["3"], ["4"], ["5"]]);
});

// ---------- 命令意图 ----------

test("命令意图：常见模式写人话，认不出写「执行命令」", () => {
  const cases: [string, string | null][] = [
    ["npm install", "install"],
    ["pnpm i", "install"],
    ["cd /home/user/projects/x && npm install && npm run build", "build"],
    ["npm run build 2>&1 | tail -20", "build"],
    ["npx vite build", "build"],
    ["npx tsc --noEmit", "typecheck"],
    ["npm run check", "typecheck"],
    ["npx vite preview --port 4173 &", "preview"],
    ["npm run dev", "preview"],
    ["npm test", "test"],
    ["ls -la dist", "list"],
    ["find . -name '*.tsx'", "list"],
    ["cat src/App.tsx", "read"],
    ["sed -n 1,40p src/main.ts", "read"],
    ["sed -i 's/a/b/' src/main.ts", "write"],
    ["grep -rn sigma src", "search"],
    ["cat > src/data.json <<'EOF'\n{\"a\": 1}\nEOF", "write"],
    ["mkdir -p dist && cp -r public/* dist/", "files"],
    ["curl -s localhost:4173", "fetch"],
    ["node scripts/gen.mjs", "script"],
    ["git status", "git"],
    ["npm ls sigma", "deps"],
    ["CI=1 timeout 120 npm run build", "build"],
    ["echo hello", null],
    ["./weird-binary --flag", null],
  ];
  for (const [cmd, want] of cases) assert.equal(commandIntent(cmd), want, cmd);
  assert.equal(commandStepName("npm install"), "安装依赖");
  assert.equal(commandStepName("npm run build"), "构建应用");
  assert.equal(commandStepName("./weird-binary"), "执行命令");
  assert.equal(commandStepName(undefined), "执行命令");
  // 步骤名：labels 用意图；类型仍是执行环境，命令原文只在详情的原始数据里
  assert.deepEqual(label("bash", { command: "npx tsc --noEmit" }), { kind: "script", kindLabel: "执行环境", name: "检查类型" });
  for (const k of ["构建应用", "运行测试", "检查类型", "检查代码规范", "启动预览", "安装依赖", "查看依赖", "运行脚本", "访问网址", "查看运行状态", "结束进程", "管理代码版本", "解压文件", "写入文件", "整理文件", "搜索代码", "查看文件内容", "查看文件列表"]) {
    assert.ok((en as Record<string, string>)[k], `en: ${k}`);
    assert.ok((ja as Record<string, string>)[k], `ja: ${k}`);
  }
});

// ---------- 发布失败的人话原因 ----------

test("发布失败的原因写人话，不露权限标识、沙箱路径、目录名", () => {
  assert.equal(publishFailureReason(DIST_ERR), "应用页面还没生成好");
  assert.equal(publishFailureReason(PERM_ERR), "应用用到的权限还没申请");
  assert.equal(publishFailureReason("资产文件不能超过 20 MB"), "应用文件太大");
  assert.equal(publishFailureReason("应用发布配置已被移除"), "工作空间没有开通应用发布");
  assert.equal(publishFailureReason("奇怪的错误 /home/user/x data.read"), "发布时出了问题");
  for (const r of [DIST_ERR, PERM_ERR, "x"]) assert.doesNotMatch(publishFailureReason(r), /\/home|dist|data\.|permissions|kumi-app|沙箱|构建产物/);
  for (const k of ["应用页面还没生成好", "应用用到的权限还没申请", "应用文件太大", "工作空间没有开通应用发布", "发布服务暂时没响应", "发布时出了问题", "应用还没发布：{reason}", "新版本还没发布：{reason}", "{what}，可以让{who}再试一次", "让{who}再试一次", "没成功，已重试", "没成功，换了做法", "没成功，正在处理", "没成功", "共 {time}"]) {
    assert.ok((en as Record<string, string>)[k], `en: ${k}`);
    assert.ok((ja as Record<string, string>)[k], `ja: ${k}`);
  }
});

// ---------- 渲染 ----------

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
      variant: "page",
      runInfo: () => ({ status: "completed", durationMs: 200_000, reasoningMs: 0 }),
      ...o,
    }),
  );
const RED = /err-fg|err-surface|err-border|bg-err|text-red|bg-red/;

test("运行中、两次发布失败：卡片里没有红色，右侧「没成功，已重试 / 正在处理」；没有「应用没有发布成功」大卡；没有「N 个失败」", () => {
  const turns = build(head(), { running: true });
  const html = transcript(turns, {
    running: true,
    liveRun: { activity: { kind: "think", text: "正在思考…", key: "think", since: null, waiting: false }, reasoningMs: 0, startedAt: Date.now() - 90_000, waitedMs: 0, waitingSince: null },
    runInfo: () => undefined,
  });
  assert.doesNotMatch(html, RED);
  assert.doesNotMatch(html, /应用没有发布成功|data-publish-unresolved|个失败/);
  assert.match(html, /没成功，已重试/);
  assert.match(html, /没成功，正在处理/);
  assert.doesNotMatch(html, /\/home\/user|data\.read/);
  // 底栏也不写红字「N 个失败」
  const bar = renderToStaticMarkup(h(RunStatusBar, { running: true, counts: { running: 0, failed: 2, recovered: 0, awaiting: 0 }, startedAt: Date.now() - 5000, scrollRoot: null }));
  assert.doesNotMatch(bar, /个失败|err-fg/);
});

test("完成后（失败后成功）：没有红色、没有说明；收起一行不写「失败」；展开后中途失败的那步写「没成功，已重试」", () => {
  const turns = build(success());
  const html = transcript(turns);
  assert.doesNotMatch(html, RED);
  assert.doesNotMatch(html, /应用没有发布成功|应用还没发布|data-publish-unresolved|个失败/);
  const card = workLayout(turns[0]).card!;
  const open = renderToStaticMarkup(h(WorkCard, { card, task: turns[0].task, durationMs: 200_000, defaultExpanded: true }));
  assert.doesNotMatch(open, RED);
  assert.equal((open.match(/没成功，已重试/g) ?? []).length, 2);
  assert.match(open, /data-step-outcome="retried"/);
  // 合并的那一行：「运行脚本 ×3」，右侧「共 10 秒」，是可展开的按钮
  assert.match(open, /运行脚本<span[^>]*data-work-repeat="3"[^>]*> (<!-- -->)?×3/);
  assert.match(open, /共 10 秒/);
  assert.match(open, /<li[^>]*data-work-merged="3"[\s\S]*?<button[^>]*aria-expanded="false"[^>]*aria-controls=/);
  // 命令意图：安装依赖 / 构建应用；没有空泛的「执行命令」
  assert.match(open, /构建应用/);
  assert.doesNotMatch(open, />执行命令</);
});

test("最终失败：最终回答后面一条轻量说明（人话原因 + 再试一次），不是红底大卡、不露实现细节；收起一行写「1 个失败」", () => {
  const turns = build(finalFail());
  const html = transcript(turns, { onRetryConnected: () => {}, onRetryPublish: () => {} });
  const note = html.match(/<div role="note" data-publish-unresolved[\s\S]*?<\/div>/)![0];
  assert.match(note, /应用还没发布：应用页面还没生成好/);
  assert.match(note, /让 Kumi 再试一次/);
  assert.doesNotMatch(note, RED);
  assert.doesNotMatch(note, /\/home\/user|dist|data\.|permissions|沙箱|role="alert"/);
  assert.doesNotMatch(html, /应用没有发布成功/);
  assert.equal((html.match(/data-publish-unresolved/g) ?? []).length, 1);
  // 说明在最终回答之后
  assert.ok(html.indexOf("这次没能发布成功") < html.indexOf("data-publish-unresolved"));
  assert.match(html, /data-work-meta[^>]*>[^<]*(<!-- -->)?[^<]*1 个失败/);
  // 卡片里：最终没做成的那步「没成功」用错误色，之前那次「没成功，已重试」中性
  const card = workLayout(turns[0]).card!;
  const open = renderToStaticMarkup(h(WorkCard, { card, task: turns[0].task, defaultExpanded: true }));
  assert.match(open, /text-err-fg" data-step-outcome="final">没成功</);
  assert.match(open, /text-ink-4" data-step-outcome="retried">没成功，已重试</);
  // 没有重试入口时：句子里写下一步
  const plain = renderToStaticMarkup(h(PublishFailedCard, { reason: "应用页面还没生成好", who: "Kumi" }));
  assert.match(plain, /应用还没发布：应用页面还没生成好，可以让 Kumi 再试一次/);
  assert.doesNotMatch(plain, /<button/);
  // 名字按语言拼：中文名不加空格、半角名与汉字之间补空格（copy-style 第 9 条）
  assert.match(renderToStaticMarkup(h(PublishFailedCard, { reason: "应用页面还没生成好", who: "助手" })), /，可以让助手再试一次/);
  assert.equal(withName((s) => "让" + s + "再试一次", "助手"), "让助手再试一次");
  assert.equal(withName((s) => "让" + s + "再试一次", "Kumi"), "让 Kumi 再试一次");
  assert.equal(withName((s) => "x。" + s + "にもう一度試してもらえます", "Kumi"), "x。Kumi にもう一度試してもらえます");
  assert.equal(withName((s) => "x. You can ask " + s + " to try again", "Kumi"), "x. You can ask Kumi to try again");
  // 给已有应用发新版本
  assert.match(renderToStaticMarkup(h(PublishFailedCard, { reason: "x", version: true })), /新版本还没发布：x/);
});

test("中途失败那一步的详情：原始错误在详情里，但摘要不用错误色；最终没做成的仍是错误色", () => {
  const step = { id: "s", kind: "artifact", kindLabel: "应用", name: "发布「Ontology Atlas」", toolName: "publish_app", args: pub, argsSummary: "", status: "error", result: DIST_ERR, children: [] } as any;
  const calm = renderToStaticMarkup(h(StepDetail, { step, quiet: true, calm: true }));
  assert.doesNotMatch(calm, /err-fg/);
  assert.match(calm, /沙箱里没有目录/);
  assert.match(renderToStaticMarkup(h(StepDetail, { step, quiet: true })), /err-fg/);
});

// ---------- 被系统按规则退回、模型随即改正（复测走查：被退回的打开应用源码、提问卡记成「N 个失败」） ----------

test("被退回的提问随后又问了一次：收进工作卡片、写「没成功，已重试」，正文里不单独挂失败步骤；没有卡片的轮次直接不显示", () => {
  const ASK_ERR = "提问的选项里要有「新开场景」：补上后再问。";
  const msgs = [
    user("帮我看看上周投放"),
    asst(null, [{ id: "d1", name: "describe_ontology", args: {} }]),
    result("d1", "describe_ontology", "{}"),
    asst(null, [{ id: "q1", name: "ask_user", args: { title: "要看哪个场景？", form: { type: "object", properties: {} } } }]),
    result("q1", "ask_user", ASK_ERR, { isError: true }),
    asst(null, [{ id: "q2", name: "ask_user", args: { title: "要看哪个场景（或新开一个）？", form: { type: "object", properties: {} } } }]),
  ];
  const turns = build(msgs, { running: true });
  const l = workLayout(turns[0]);
  assert.equal(l.outcomes.get("q1"), "retried");
  assert.ok(l.card!.rows.some((r) => r.steps.some((s) => s.id === "q1")), "被退回的提问收进卡片");
  assert.ok(!l.body.some((i) => i.type === "question" && i.step?.id === "q1"));
  const html = transcript(turns, { running: true, runInfo: () => undefined });
  assert.doesNotMatch(html, RED);
  assert.doesNotMatch(html, /个失败/);
  assert.match(html, /没成功，已重试/);
  // 没有取数的轮次（没有工作卡片）：被退回、又问了一次的那个提问不单独显示
  const plain = build([msgs[0], ...msgs.slice(3)], { running: true });
  assert.equal(workLayout(plain[0]).card, null);
  const ph = transcript(plain, { running: true, runInfo: () => undefined });
  assert.doesNotMatch(ph, RED);
  assert.doesNotMatch(ph, /提问的选项里要有/);
});

test("被退回的打开应用源码（目标限制）随后改对了：已重试，不算失败", () => {
  const [turn] = build([
    user("改一下周报应用"),
    asst(null, [{ id: "o1", name: "open_app_project", args: { app: "别人的应用" } }]),
    result("o1", "open_app_project", "这个会话只能改本会话做的或你点名的应用。", { isError: true }),
    asst(null, [{ id: "o2", name: "open_app_project", args: { app: "周报" } }]),
    result("o2", "open_app_project", "ok"),
    asst("已经打开了。"),
  ]);
  const l = workLayout(turn);
  assert.equal(l.outcomes.get("o1"), "retried");
  assert.equal(l.card!.failed, 0);
});

test("底栏：运行没结束（在跑、或停在等你回答）时都不写「N 个失败」", () => {
  for (const running of [true, false]) {
    const bar = renderToStaticMarkup(h(RunStatusBar, { running, counts: { running: 0, failed: 2, recovered: 1, awaiting: 1 }, startedAt: Date.now() - 5000, scrollRoot: null }));
    assert.doesNotMatch(bar, /个失败|err-fg/);
    assert.match(bar, /等你(确认|处理)/);
  }
});

// ---------- 最终没做成时卡片标题不能还是「搭建了「X」✓」 ----------

test("最终没做成：卡片是未完成（unmet），标题「没做完：发布「Ontology Atlas」」、灰色 − 标记，不是 ✓；做成了仍是完成标题与 ✓", () => {
  const [turn] = build(finalFail());
  const card = workLayout(turn).card!;
  assert.equal(card.state, "unmet");
  assert.equal(card.reason, "发布「Ontology Atlas」");
  const html = renderToStaticMarkup(h(WorkCard, { card, task: turn.task, durationMs: 13_000 }));
  assert.match(html, /data-work-state="unmet"/);
  assert.match(html, /data-work-title[^>]*>没做完：发布「Ontology Atlas」</);
  assert.doesNotMatch(html, /搭建了「Ontology Atlas」/);
  assert.match(html, /data-work-mark="unmet"/);
  assert.match(html, /aria-label="未完成"/);
  assert.match(html, /lucide-minus/);
  assert.doesNotMatch(html, /lucide-check|text-ok-mark/);
  // 未完成不是出错：标题不用错误色（错误色只在最终没做成的那一步上）
  assert.doesNotMatch(html.match(/<span data-work-title[^>]*>/)![0], /err-fg/);
  // 英日文同一句式
  for (const k of ["没做完：{reason}", "未完成"]) {
    assert.ok(en[k], `en: ${k}`);
    assert.ok(ja[k], `ja: ${k}`);
  }
  // 两次失败后做成了：完成
  const [ok] = build(success());
  const okCard = workLayout(ok).card!;
  assert.equal(okCard.state, "done");
  assert.match(renderToStaticMarkup(h(WorkCard, { card: okCard, task: ok.task })), /data-work-mark="done"[\s\S]*搭建了「Ontology Atlas」/);
});

test("主要目标的判断：有发布时以最后一次发布为准（之前发布成功过、这次新版本没发上去也算没做完）；没有目标类工具时个别步骤最终失败不改标题", () => {
  const v2 = [
    user("改一下 Ontology Atlas 再发布"),
    asst(null, [{ id: "a1", name: "publish_app", args: pub }]),
    result("a1", "publish_app", '{"id":"app_1"}'),
    asst(null, [{ id: "a2", name: "publish_app", args: { ...pub, appId: "app_1" } }]),
    result("a2", "publish_app", DIST_ERR, { isError: true }),
    asst("新版本没发上去。"),
  ];
  const [t1] = build(v2);
  const c1 = workLayout(t1).card!;
  assert.equal(c1.state, "unmet");
  assert.equal(c1.reason, "发布「Ontology Atlas」");
  // 没有目标类工具：最后一步失败、运行正常结束 → 仍是完成，只计入「1 个失败」
  const [t2] = build([user("看看文件"), asst(null, [{ id: "r1", name: "read", args: { path: "a.md" } }]), result("r1", "read", "不存在", { isError: true }), asst("文件不在。")]);
  const c2 = workLayout(t2).card!;
  assert.equal(c2.state, "done");
  assert.equal(c2.failed, 1);
  // 运行出错：仍按出错（failed），原因是报错
  const [t3] = build(finalFail(), { lastRun: { status: "failed", error: "模型服务暂时不可用" } });
  assert.equal(workLayout(t3, "failed").card!.state, "failed");
});
