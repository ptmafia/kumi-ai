/** K-37：工具失败在会话里要醒目——摘要行用错误色并写出第一个失败原因；这一轮结束后提示失败步骤数（以界面为准）；发布失败给失败卡片 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { failedPublishes, failureNotice, summarizeSteps } from "../src/features/conversation/model.ts";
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

test("failureNotice：运行结束后有失败步骤（不算「需要连接」的）时提示以界面为准；运行中不提示", () => {
  const turn = (steps: any[], running = false) => ({ id: "t", user: null, running, items: [{ type: "steps", id: "x", steps }, { type: "text", id: "r", markdown: "已经发布好了", streaming: false, createdAt: 0 }] }) as any;
  assert.equal(failureNotice(turn([step(), failed])), "这次运行有 1 个步骤失败，回答里说的结果以上面的步骤为准。");
  assert.equal(failureNotice(turn([failed, step({ status: "error", result: "x" })])), "这次运行有 2 个步骤失败，回答里说的结果以上面的步骤为准。");
  assert.equal(failureNotice(turn([step({ status: "error", needsConnection: "connect", integrationTool: { id: "i", name: "S" } })])), null);
  assert.equal(failureNotice(turn([failed], true)), null);
  assert.equal(failureNotice(turn([step()])), null);
  assert.deepEqual(failedPublishes(turn([failed])).map((s) => s.id), [failed.id]);
});

test("PublishFailedCard：写明没有发布成功与原因，可以重试", () => {
  const html = renderToStaticMarkup(h(PublishFailedCard, { reason: "沙箱路径无效", onRetry: () => {} }));
  assert.match(html, /应用没有发布成功/);
  assert.match(html, /沙箱路径无效/);
  assert.match(html, /重试/);
});
