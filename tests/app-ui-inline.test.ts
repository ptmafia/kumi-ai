/**
 * 应用工具界面进会话（交互卡片 §5.5）：前端纯逻辑。
 *   - 带 app_ui details 的步骤变成独立的 app 项（前后步骤各成一组）；同一会话里同一应用、同一工具只有最新的一个自动加载；
 *   - 路径形式发布（所有应用共用一个源）不内联；
 *   - 内联高度夹在 [120, min(560, 70vh)]；同时最多 4 个活的视图，超出时卸载最久没进过视口的。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { buildTurns } from "../src/features/conversation/model.ts";
import { clampInlineHeight, inlineSupported, pickEvictions, appUiOf } from "../src/features/ui-host/inline.ts";

const label = (name: string) => ({ kind: "tool" as const, kindLabel: "工具", name });
const call = (id: string, name = "app_budget_x__plan") => ({ type: "toolCall", id, name, arguments: { total: 100 } });
const appUi = (tool = "plan", appRef = "res:a") => ({ kind: "app_ui", v: 1, appRef, appVersion: 2, tool, entry: "/ui/plan.html", result: { content: [{ type: "text", text: "摘要" }], structuredContent: { rows: [] } } });
const build = (messages: any[]) => buildTurns({ messages, running: false, partial: "", tools: {}, approvals: [], notices: [], error: null, label: label as any } as any);

test("app_ui 步骤变成独立的 app 项；同一应用同一工具只有最新的自动加载，别的工具、别的应用不受影响", () => {
  const turns = build([
    { id: "u1", role: "user", content: "分预算", data: { content: "分预算" }, runId: "r1", createdAt: 1 },
    { id: "a1", role: "assistant", content: "", data: { content: [call("c1"), call("c2", "tool_x")] }, runId: "r1", createdAt: 2 },
    { id: "t1", role: "toolResult", content: "", data: { toolCallId: "c1", content: [{ type: "text", text: "[step:c1]" }, { type: "text", text: "摘要" }], details: appUi() }, runId: "r1", createdAt: 3 },
    { id: "t2", role: "toolResult", content: "", data: { toolCallId: "c2", content: [{ type: "text", text: "ok" }] }, runId: "r1", createdAt: 4 },
    { id: "u2", role: "user", content: "再分一次", data: { content: "再分一次" }, runId: "r2", createdAt: 5 },
    { id: "a2", role: "assistant", content: "", data: { content: [call("c3"), call("c4", "app_budget_x__other")] }, runId: "r2", createdAt: 6 },
    { id: "t3", role: "toolResult", content: "", data: { toolCallId: "c3", content: [{ type: "text", text: "摘要 2" }], details: appUi() }, runId: "r2", createdAt: 7 },
    { id: "t4", role: "toolResult", content: "", data: { toolCallId: "c4", content: [{ type: "text", text: "x" }], details: appUi("other") }, runId: "r2", createdAt: 8 },
  ]);
  assert.deepEqual(turns[0].items.map((i) => i.type), ["app", "steps"]);
  const first = turns[0].items[0] as any;
  assert.equal(first.autoLoad, false, "同一工具后来又有结果：之前的不自动加载");
  assert.equal(first.step.args.total, 100);
  assert.deepEqual(turns[1].items.map((i) => [i.type, (i as any).autoLoad]), [["app", true], ["app", true]]);
  assert.equal((appUiOf(first.step) as any).tool, "plan");
  // 失败的步骤、没有 app_ui 的步骤照常是步骤
  assert.equal(appUiOf({ status: "error", details: appUi() }), null);
});

test("路径形式发布不内联；只接受 https 且与 Kumi 不同源", () => {
  assert.equal(inlineSupported("https://a-1-weekly.apps.example.com/", "https://kumi.example.com"), true);
  assert.equal(inlineSupported("https://dispatch.example.workers.dev/a-1-weekly/", "https://kumi.example.com"), false);
  assert.equal(inlineSupported("http://a-1.apps.example.com/", "https://kumi.example.com"), false);
  assert.equal(inlineSupported("https://kumi.example.com/", "https://kumi.example.com"), false);
});

test("高度夹在 [120, min(560, 70vh)]", () => {
  assert.equal(clampInlineHeight(40, 900), 120);
  assert.equal(clampInlineHeight(420, 900), 420);
  assert.equal(clampInlineHeight(2000, 900), 560);
  assert.equal(clampInlineHeight(2000, 600), 420);
});

test("同时最多 4 个活的视图：超出时卸载最久没进过视口的（正在视口里的不卸）", () => {
  const live = [
    { id: "a", lastSeen: 10, visible: false },
    { id: "b", lastSeen: 50, visible: true },
    { id: "c", lastSeen: 30, visible: false },
    { id: "d", lastSeen: 40, visible: false },
    { id: "e", lastSeen: 60, visible: true },
    { id: "f", lastSeen: 5, visible: true },
  ];
  assert.deepEqual(pickEvictions(live, 4), ["a", "c"]);
  assert.deepEqual(pickEvictions(live.slice(0, 3), 4), []);
});
