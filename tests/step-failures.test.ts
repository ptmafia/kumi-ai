/**
 * K-37：工具失败在会话里要看得见——摘要行写出失败数和第一个失败原因；发布失败给失败卡片。
 * 运行本身正常完成时，回答下方不再加运行级别的「N 个步骤失败」提示（用户反馈：会让人以为整个 Agent 运行失败了）；
 * 运行级别的错误只在运行失败 / 出错 / 超时时由署名后的「没能完成」说明。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { failedPublishes, summarizeSteps } from "../src/features/conversation/model.ts";
import { Transcript } from "../src/features/conversation/Transcript.tsx";
import { StepGroup } from "../src/features/conversation/Steps.tsx";
import { PublishFailedCard } from "../src/features/conversation/Notices.tsx";

const step = (o: any = {}) => ({ id: "s" + Math.random(), kind: "tool", kindLabel: "工具", name: "示例", toolName: "tool_x", args: {}, argsSummary: "", status: "done", children: [], ...o });
const failed = step({ name: "发布「活动报名」", toolName: "publish_app", status: "error", result: "沙箱路径无效：/home/user/x 不存在。请确认构建产物目录。" });

test("summarizeSteps：第一个失败步骤的名字与原因的第一句", () => {
  const s = summarizeSteps([step(), failed]);
  assert.equal(s.failed, 1);
  assert.deepEqual(s.firstError, { name: "发布「活动报名」", reason: "沙箱路径无效：/home/user/x 不存在。" });
});

test("StepGroup（收起）：有失败时摘要用错误色，下面写出失败原因", () => {
  const html = renderToStaticMarkup(h(StepGroup, { steps: [step(), failed], settled: true }));
  assert.match(html, /text-err-fg/);
  assert.match(html, /发布「活动报名」失败：沙箱路径无效：\/home\/user\/x 不存在。/);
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
  assert.match(html, /3 个步骤 · [^<]*2 个失败/);
});

test("运行本身失败（出错、超时都记为 failed）：署名后仍写「没能完成」", () => {
  assert.match(render([failed], "failed"), /data-run-ended="failed"[\s\S]*没能完成/);
});

test("failedPublishes：发布应用失败的步骤", () => {
  assert.deepEqual(failedPublishes(turn([failed])).map((s) => s.id), [failed.id]);
});

test("PublishFailedCard：写明没有发布成功与原因，可以重试", () => {
  const html = renderToStaticMarkup(h(PublishFailedCard, { reason: "沙箱路径无效", onRetry: () => {} }));
  assert.match(html, /应用没有发布成功/);
  assert.match(html, /沙箱路径无效/);
  assert.match(html, /重试/);
});
