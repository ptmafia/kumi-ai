/**
 * K-37：工具失败在会话里要看得见——收起的摘要行用中性色写出失败数，展开后只有失败的那一步带失败标记、详情里写原因；发布失败给失败卡片。
 * 运行本身正常完成时，回答下方不再加运行级别的「N 个步骤失败」提示（用户反馈：会让人以为整个 Agent 运行失败了）；
 * 运行级别的错误只在运行失败 / 出错 / 超时时说明：有工作卡片时写在卡片标题「没做完：原因」（docs/ui-patterns.md「工作卡片」），没有卡片时署名后「没能完成」。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { failedPublishes, summarizeSteps } from "../src/features/conversation/model.ts";
import { Transcript } from "../src/features/conversation/Transcript.tsx";
import { StepGroup, StepRow } from "../src/features/conversation/Steps.tsx";
import { PublishFailedCard } from "../src/features/conversation/Notices.tsx";

const step = (o: any = {}) => ({ id: "s" + Math.random(), kind: "tool", kindLabel: "工具", name: "示例", toolName: "tool_x", args: {}, argsSummary: "", status: "done", children: [], ...o });
const failed = step({ name: "发布「活动报名」", toolName: "publish_app", status: "error", result: "沙箱路径无效：/home/user/x 不存在。请确认构建产物目录。" });

test("summarizeSteps：只给失败数，不再挑出「第一个失败原因」（原因留在展开后那一步的详情里）", () => {
  const s = summarizeSteps([step(), failed]);
  assert.equal(s.failed, 1);
  assert.equal("firstError" in s, false);
});

test("StepGroup（收起）：摘要统一中性色——「N 个失败」与其他计数同色同字重，没有红色，也没有红字失败原因", () => {
  // 收起时展开区（步骤列表）也在标记里，只是高度 0、inert；只看摘要那一块
  const html = renderToStaticMarkup(h(StepGroup, { steps: [step(), failed], settled: true })).split('data-collapse="closed"')[0];
  assert.match(html, /data-collapse="open"/);
  assert.match(html, /2 个步骤 · [^<]*1 个失败/);
  assert.doesNotMatch(html, /err-fg|err-bg/, "收起的摘要里不该有错误色");
  assert.doesNotMatch(html, /沙箱路径无效|失败：/, "失败原因不在摘要下面单独成行");
  // 「N 个失败」和其他计数在同一个 span 里，同色同字重
  assert.match(html, /<span class="truncate"[^>]*>[^<]*1 个失败<\/span>/);
});

test("StepGroup（展开）：只有失败的那一步带失败标记，整块不标红；原因在那一步的详情里", () => {
  const html = renderToStaticMarkup(h(StepGroup, { steps: [step(), failed], settled: false }));
  const rows = html.match(/<li[^>]*data-step-status="[^"]*"[\s\S]*?<\/li>/g) ?? [];
  assert.equal(rows.length, 2);
  assert.doesNotMatch(rows[0], /err-/, "成功的那一步没有错误色");
  assert.match(rows[1], /data-step-status="error"[\s\S]*aria-label="失败"/, "失败的那一步自己带失败标记");
  const outside = html.replace(/<li[\s\S]*?<\/li>/g, "");
  assert.doesNotMatch(outside, /err-fg|err-bg/, "步骤组本身不标红");
  const open = renderToStaticMarkup(h(StepRow, { step: failed, defaultOpen: true }));
  assert.match(open, /发布「活动报名」失败：沙箱路径无效：\/home\/user\/x 不存在。/);
});

const turn = (steps: any[], running = false) =>
  ({ id: "t", runId: "r1", user: { id: "u", text: "发布一下", createdAt: 0 }, running, items: [{ type: "steps", id: "x", steps }, { type: "text", id: "r", markdown: "已经发布好了", streaming: false, createdAt: 0 }] }) as any;
const render = (steps: any[], status: string) =>
  renderToStaticMarkup(
    h(Transcript, {
      variant: "page",
      turns: [turn(steps)],
      agent: { id: "main", kind: "agent", name: "助手", data: {} } as any,
      canEdit: true,
      running: false,
      busy: false,
      artifacts: { sessionArtifacts: [], byId: new Map(), inText: new Map(), orphans: [] } as any,
      liveStepIds: new Set<string>(),
      approvalView: () => ({ source: null, label: "工具", timeoutSeconds: 300 }),
      onDecide: () => {},
      onReconnect: () => {},
      onOpenArtifact: () => {},
      runInfo: () => ({ status, durationMs: 4000, reasoningMs: 0 }),
    } as any),
  );

test("运行正常完成、有回答时：回答下方不出现运行级别的「N 个步骤失败」提示；失败数只在步骤摘要里", () => {
  const html = render([step(), failed, step({ status: "error", result: "x" })], "completed");
  assert.doesNotMatch(html, /个步骤失败|以上面的步骤为准/);
  assert.doesNotMatch(html, /data-run-ended/);
  // 失败数在工作卡片收起的一行里（中性色），不是红色的运行级提示。最后一次发布没成功＝主要目标没达成：卡片是未完成（不是 ✓，calm-failures.test.ts）
  assert.match(html, /data-work-state="unmet"[\s\S]*没做完：发布「活动报名」[\s\S]*3 步 · 2 个失败/);
  // 没有发布这类目标时，个别步骤最终失败不改卡片状态（两步同工具同标签，合成一行）
  assert.match(render([step(), step({ status: "error", result: "x" })], "completed"), /data-work-state="done"[\s\S]*1 步 · 1 个失败/);
});

test("运行本身失败（出错、超时都记为 failed）：工作卡片写「没做完」（红色），署名后不重复", () => {
  const html = render([failed], "failed");
  assert.match(html, /data-work-state="failed"[\s\S]*没做完/);
  assert.doesNotMatch(html, /data-run-ended/);
});

test("failedPublishes：发布应用失败的步骤", () => {
  assert.deepEqual(failedPublishes(turn([failed])).map((s) => s.id), [failed.id]);
});

test("PublishFailedCard：轻量说明「应用还没发布：原因」+「让 Kumi 再试一次」，不是红底告警卡（细节见 calm-failures.test.ts）", () => {
  const html = renderToStaticMarkup(h(PublishFailedCard, { reason: "应用页面还没生成好", onRetry: () => {} }));
  assert.match(html, /应用还没发布：应用页面还没生成好/);
  assert.match(html, /让 Kumi 再试一次/);
  assert.doesNotMatch(html, /role="alert"|err-fg|err-surface|err-border/);
});
