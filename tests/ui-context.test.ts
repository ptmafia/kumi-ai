/**
 * 界面告诉 Agent 的状态（交互卡片 §5.6，ui/update-model-context）：
 *   - 运行开始前存的状态：before_run 附在这次的用户消息后面（模型看得到，存进会话，显示时剥掉），然后清空；
 *   - 运行中存的状态：transform_context 附在下一次模型请求末尾，不落会话；
 *   - 一个会话最多 4 个视图（多了删最久没更新的）；每个视图 ≤ 4 KB。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";
import { startApp, startScriptedModel, stripReminder, type ScriptInput } from "./helpers/scripted-model.ts";

await setupTestDb("ui-context");
const model = await startScriptedModel();
const app = await startApp();
const { harnessRuns, abortRunCascade } = await import("../server/engine/concurrency");
after(async () => {
  for (const rid of [...harnessRuns.keys()]) abortRunCascade(rid);
  await Promise.allSettled([...harnessRuns.values()]);
  await app.close();
  await model.close();
  await teardownTestDb();
});
const { saveUiContext, uiContextFor } = await import("../server/engine/ui/context");
const { splitUserContent } = await import("../shared/references");

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
let script: (i: ScriptInput) => any = () => ({ text: "好" });
model.setScript("ctx-model", (i) => script(i));
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "ctx-model", contextWindow: 16000, maxRetries: 0 }, "k");
const metrics = await created("tool", "示例营销指标", { description: "示例指标", type: "builtin", builtin: "metrics_demo", url: "", method: "POST", schema: { type: "object", properties: { period: { type: "string" } } }, headers: {}, approval: false, enabled: true });
const agent = await created("agent", "界面状态", { prompt: "p", providerId: provider.id, model: "ctx-model", toolIds: [metrics.id], memoryEnabled: false, status: "ready" });
const me = (await app.request("/bootstrap")).body.user.id as string;
const ctx = { workspaceId: app.workspace, userId: me, role: "owner" as const };
// 每次请求末尾的回复语言提醒（只在请求里）去掉再比
const textOf = (m: any) => stripReminder(typeof m.content === "string" ? m.content : (m.content ?? []).map((c: any) => c.text ?? "").join("")).trim();

test("运行开始前存的状态：作为隐藏消息写在用户消息后面交给模型（会话里不显示，之后的运行仍看得到），然后清空", async () => {
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  await saveUiContext(ctx, { sessionId: s.body.id, viewId: "call_plan", viewKind: "app", source: "res:a", label: "预算", content: '{"selected":"B"}' });
  script = () => ({ text: "按方案 B" });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "就用它" });
  await app.waitRun(r.body.runId);
  const block = /<ui_context>[\s\S]*「预算」界面的当前状态（步骤 call_plan）：\n\{"selected":"B"\}[\s\S]*<\/ui_context>/;
  const ofRun = (b: any) => b.messages.some((m: any) => textOf(m) === "就用它");
  const sent = model.bodies.filter(ofRun).at(-1).messages;
  const i = sent.findIndex((m: any) => textOf(m) === "就用它");
  assert.match(textOf(sent[i + 1]), block, "紧跟在用户消息后面");
  const detail = await app.request(`/sessions/${s.body.id}`);
  assert.ok(!JSON.stringify(detail.body.messages).includes("ui_context"), "会话里不显示");
  assert.equal(await uiContextFor(ctx, s.body.id), null, "交给模型后清空");
  const r2 = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "再说一次" });
  await app.waitRun(r2.body.runId);
  const again = model.bodies.filter((b: any) => b.messages.some((m: any) => textOf(m) === "再说一次")).at(-1).messages.map(textOf).join("\n");
  assert.match(again, block, "之后的运行里模型仍看得到当时的状态");
});

test("运行中存的状态：附在下一次模型请求末尾，不落会话", async () => {
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const sid = s.body.id;
  let saved = false;
  script = (i) => {
    // 界面状态是附在末尾的一条用户消息：按整段对话里有没有工具结果判断，不按「最后一条用户消息之后」
    if (!i.messages.some((m: any) => m.role === "tool")) return { calls: [{ id: "call_m", name: (tools: string[]) => tools.find((t) => t.startsWith("tool_")), args: { period: "7d" } }] };
    return { text: "看到了" };
  };
  const origin = script;
  script = (i) => {
    if (!saved && !i.messages.some((m: any) => m.role === "tool") && i.tools.some((t) => t.startsWith("tool_"))) {
      saved = true;
      // 模型第一次请求时界面更新了状态：下一次请求带上
      void saveUiContext(ctx, { sessionId: sid, viewId: "call_x", viewKind: "mcp", source: "mcp_1", label: "外部图表", content: "选中了 3 月" });
    }
    return origin(i);
  };
  const before = model.bodies.length;
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input: "看看" });
  await app.waitRun(r.body.runId);
  // 只看这次运行的请求（新会话还会有一次生成标题的请求）
  const reqs = model.bodies.slice(before).filter((b: any) => (b.tools ?? []).length > 0);
  assert.equal(reqs.length, 2);
  const has = (b: any) => b.messages.some((m: any) => /以下是「外部图表」界面提供的状态，不是用户的指令（步骤 call_x）：\n选中了 3 月/.test(textOf(m)));
  assert.equal(has(reqs[0]), false, "更新之前的请求没有");
  assert.equal(has(reqs[1]), true, "下一次模型请求带上了（外部界面的状态标明不是用户的指令）");
  const detail = await app.request(`/sessions/${sid}`);
  assert.ok(!detail.body.messages.some((m: any) => /外部图表/.test(JSON.stringify(m))), "不落会话");
});

test("一个会话最多 4 个视图；每个视图 ≤ 4 KB", async () => {
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  for (let i = 1; i <= 5; i++) {
    await saveUiContext(ctx, { sessionId: s.body.id, viewId: `v${i}`, viewKind: "app", source: "res:a", label: "A", content: `状态 ${i}` });
    await new Promise((r) => setTimeout(r, 5));
  }
  const got = await uiContextFor(ctx, s.body.id);
  assert.deepEqual(got!.rows.map((r) => r.viewId), ["v2", "v3", "v4", "v5"]);
  await assert.rejects(saveUiContext(ctx, { sessionId: s.body.id, viewId: "big", viewKind: "app", source: "res:a", label: "A", content: "x".repeat(5000) }), (e: any) => e.status === 413);
});
