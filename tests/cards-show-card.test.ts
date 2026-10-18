/**
 * show_card 端到端（spec §3.4、§3.5、§13.2）：脚本化模型先调示例指标工具，再用 show_card 引用它的结果。
 *   - 每个工具结果开头有 [step:<toolCallId>]（after_tool 钩子），模型看得到、能拿来引用；
 *   - 核对通过与降级两条路径的 content / details；刷新（读会话详情）后 details 还在；
 *   - 结构错误是工具错误（模型能看到原因再改）；一次运行最多 8 张；
 *   - 可用性：关了交互卡片的 Agent、API Key 与应用发起的运行没有 show_card；评估运行有。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";

await setupTestDb("cards-show-card");
const model = await startScriptedModel();
const app = await startApp();
const { harnessRuns, abortRunCascade } = await import("../server/engine/concurrency");
after(async () => {
  // 停掉还在途的运行并等它们落定（用 requestRunCancel，见 stopInflightRuns 的说明），否则会让测试进程挂住
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "cards-model", contextWindow: 16000, maxRetries: 0 }, "k");
const metrics = await created("tool", "示例营销指标", { description: "示例指标", type: "builtin", builtin: "metrics_demo", url: "", method: "POST", schema: { type: "object", properties: { period: { type: "string" } } }, headers: {}, approval: false, enabled: true });
const agentOf = async (name: string, over: Record<string, unknown> = {}) =>
  created("agent", name, { prompt: "你是投放分析助手", providerId: provider.id, model: "cards-model", toolIds: [metrics.id], memoryEnabled: false, status: "draft", ...over });
const agent = await agentOf("投放分析");

const metricsTool = (tools: string[]) => tools.find((t) => t.startsWith("tool_"));
let script: (i: ScriptInput) => any = () => ({ text: "好的" });
model.setScript("cards-model", (i) => script(i));

async function run(agentId: string, input: string) {
  const s = await app.request("/sessions", "POST", { agentId });
  assert.equal(s.status, 201, s.text);
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  const done = await app.waitRun(r.body.runId);
  const detail = await app.request(`/sessions/${s.body.id}`);
  return { sessionId: s.body.id, run: done, messages: detail.body.messages as any[] };
}
const resultOf = (messages: any[], callId: string) => messages.find((m) => m.role === "toolResult" && m.data.toolCallId === callId)?.data;
const textOf = (data: any) => (data?.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text);

test("核对通过：$ref / $calc 引用前一步的结果；结果文本带 [step:id]；details 刷新后还在", async () => {
  script = (i) => {
    if (!i.toolResults.length) return { calls: [{ id: "call_m1", name: metricsTool, args: { period: "7d" } }] };
    if (i.toolResults.length === 1)
      return {
        calls: [
          {
            id: "call_c1",
            name: "show_card",
            args: {
              type: "kpi",
              title: "近 7 天",
              subtitle: "对比前 7 天",
              data: {
                items: [
                  { label: "访问", value: { $ref: "call_m1#/current/sessions" }, compare: { value: { $ref: "call_m1#/previous/sessions" }, label: "前 7 天" }, goodWhen: "up" },
                  { label: "转化率", value: { $calc: { op: "ratio", args: [{ $ref: "call_m1#/current/conversions" }, { $ref: "call_m1#/current/sessions" }] } }, unit: "percent" },
                ],
              },
              actions: [{ id: "deep", label: "按设备拆开看", kind: "reply" }],
            },
          },
        ],
      };
    return { text: "访问涨了，转化率降了。" };
  };
  const { run: done, messages } = await run(agent.id, "上周投放怎么样");
  assert.equal(done.status, "completed", done.error);
  // 模型在第二轮看到的第一个工具结果带着短步骤编号 [step:s1]（feat/card-speed；卡片引用写真实调用号 call_m1 也照样认）
  const second = model.bodies.at(-2);
  const toolMsg = second.messages.find((m: any) => m.role === "tool" && m.tool_call_id === "call_m1");
  assert.match(JSON.stringify(toolMsg.content), /\[step:s1\]/);
  const metricsResult = resultOf(messages, "call_m1");
  assert.equal(textOf(metricsResult)[0], "[step:s1]");
  const card = resultOf(messages, "call_c1");
  assert.equal(card.isError, false);
  assert.match(textOf(card).join("\n"), /^已展示卡片「近 7 天」（kpi）\[step:s2\]；数字核对：3 个全部有出处/);
  assert.equal(card.details.kind, "card");
  assert.equal(card.details.verification.status, "verified");
  assert.deepEqual(card.details.card.data.items.map((x: any) => x.value), [12000, 300 / 12000]);
  assert.equal(card.details.card.data.items[0].compare.value, 10000);
  assert.deepEqual(card.details.card.sources, [{ stepId: "call_m1", label: "示例营销指标" }]);
  assert.deepEqual(card.details.card.actions, [{ id: "deep", label: "按设备拆开看", kind: "reply" }]);
});

test("降级：直接写的数字找不到出处，结果告诉模型哪些没核对上、怎么改", async () => {
  script = (i) => {
    if (!i.toolResults.length) return { calls: [{ id: "call_m2", name: metricsTool, args: {} }] };
    if (i.toolResults.length === 1)
      return { calls: [{ id: "call_c2", name: "show_card", args: { type: "kpi", title: "编的数", sources: [{ stepId: "call_m2" }], data: { items: [{ label: "访问", value: 12000 }, { label: "收入", value: 99999 }] } } }] };
    return { text: "好" };
  };
  const { messages } = await run(agent.id, "看看");
  const card = resultOf(messages, "call_c2");
  assert.equal(card.details.verification.status, "degraded");
  assert.deepEqual(card.details.verification.unverified, ["data/items/1/value"]);
  assert.match(textOf(card).join("\n"), /1 个数字没有找到出处，已改用文字显示：data\/items\/1\/value。部分数字未核对，请用同一个标题、用 \$ref 重新调用 show_card（引用工具结果里的值，或在 sources 里补上出处），新卡片会替换这张/);
});

test("结构不对是工具错误（模型看得到原因）；字符串化的 data 被 prepareArguments 救回来", async () => {
  script = (i) => {
    if (!i.toolResults.length)
      return {
        calls: [
          { id: "call_bad", name: "show_card", args: { type: "kpi", title: "x", data: { items: [] } } },
          { id: "call_str", name: "show_card", args: { type: "checklist", title: "清单", data: JSON.stringify({ items: [{ id: "1", text: "缺 H1" }] }) } },
        ],
      };
    return { text: "好" };
  };
  const { messages } = await run(agent.id, "做张卡");
  const bad = resultOf(messages, "call_bad");
  assert.equal(bad.isError, true);
  assert.match(textOf(bad).join(""), /data\.items：至少 1 项/);
  const str = resultOf(messages, "call_str");
  assert.equal(str.isError, false);
  assert.equal(str.details.verification.status, "no_numbers");
});

test("一次运行最多 8 张卡片：第 9 张返回错误", async () => {
  script = (i) => {
    if (!i.toolResults.length)
      return { calls: Array.from({ length: 9 }, (_, n) => ({ id: `call_n${n}`, name: "show_card", args: { type: "checklist", title: `第 ${n + 1} 张`, data: { items: [{ id: "1", text: "x" }] } } })) };
    return { text: "好" };
  };
  const { messages } = await run(agent.id, "多来几张");
  assert.equal(resultOf(messages, "call_n7").isError, false);
  const ninth = resultOf(messages, "call_n8");
  assert.equal(ninth.isError, true);
  assert.match(textOf(ninth).join(""), /这次已经展示了 8 张卡片，把内容合并进已有卡片，或用文字说明/);
});

test("关了交互卡片的 Agent 没有 show_card", async () => {
  const off = await agentOf("不用卡片", { interactiveUi: false });
  script = () => ({ text: "好" });
  await run(off.id, "hi");
  assert.ok(!model.bodies.at(-1).tools?.some((t: any) => t.function.name === "show_card"));
  await run(agent.id, "hi");
  assert.ok(model.bodies.at(-1).tools.some((t: any) => t.function.name === "show_card"));
});

test("可用性：API Key、应用发起的运行没有 show_card；评估、调试会话有", async () => {
  const { uiAvailability } = await import("../server/engine/interactive.ts");
  const { repo } = await import("../server/db/data-source.ts");
  const { Sessions } = await import("../server/db/entities.ts");
  const ws = app.workspace;
  const owner = (await repo(Sessions).findOne({ where: { workspaceId: ws } }))!;
  const ctx = { workspaceId: ws, userId: "u", role: "owner" as const };
  const cfg = { interactiveUi: true } as any;
  const withKind = async (kind: string) => {
    await repo(Sessions).update({ id: owner.id }, { kind });
    return uiAvailability({ ctx, sessionId: owner.id, agentId: agent.id }, cfg);
  };
  assert.equal((await withKind("conversation")).showCard, true);
  assert.equal((await withKind("debug")).showCard, true);
  assert.equal((await withKind("eval")).showCard, true);
  assert.equal((await withKind("api")).showCard, false);
  assert.equal((await withKind("app")).showCard, false);
  await repo(Sessions).update({ id: owner.id }, { kind: "conversation" });
  assert.equal((await uiAvailability({ ctx: { ...ctx, apiKeyId: "key_1" }, sessionId: owner.id, agentId: agent.id }, cfg)).showCard, false);
  assert.equal((await uiAvailability({ ctx, sessionId: owner.id, agentId: agent.id }, { interactiveUi: false } as any)).showCard, false);
});

test("本体变更清单卡片展示过的运行里，show_card 不再接受「采纳 / 忽略」清单卡片（走查 8：模型又自做一张重复清单）", async () => {
  const { showCardTool, markChangesCardShown, DUPLICATE_CHANGES_CARD } = await import("../server/engine/cards/show-card.ts");
  const { BACKGROUND_CONTEXT } = await import("../server/engine/agent-types.ts");
  const tool = showCardTool();
  const tc = { runId: "run_dup_changes", sessionId: "s", ctx: { workspaceId: app.workspace, userId: "u", role: "owner" } } as any;
  markChangesCardShown("run_dup_changes");
  const spec = { type: "checklist", title: "要采纳的变更", data: { items: [{ id: "a", text: "加时区" }] } };
  await assert.rejects(tool.execute("call_dup", spec as any, () => {}, tc, {} as any, BACKGROUND_CONTEXT as any), (e: Error) => e.message === DUPLICATE_CHANGES_CARD);
});

test("本体变更清单展示过之后，只读的检查结果清单照常展示（走查 10：检查结果被误拦）", async () => {
  const { showCardTool, markChangesCardShown, looksLikeChangeList } = await import("../server/engine/cards/show-card.ts");
  const { BACKGROUND_CONTEXT } = await import("../server/engine/agent-types.ts");
  const tool = showCardTool();
  const tc = { runId: "run_checks_after_changes", sessionId: "s", ctx: { workspaceId: app.workspace, userId: "u", role: "owner" } } as any;
  markChangesCardShown("run_checks_after_changes");
  const spec = { type: "checklist", title: "检查结果", data: { items: [{ id: "a", text: "结构与说明：都齐了" }, { id: "b", text: "基准问题：12 / 12 道能回答" }] } };
  assert.equal(looksLikeChangeList(spec), false);
  const r: any = await tool.execute("call_checks", spec as any, () => {}, tc, {} as any, BACKGROUND_CONTEXT as any);
  assert.ok(r.details, "展示了");
  assert.equal(looksLikeChangeList({ title: "这些要不要改", data: { items: [] }, actions: [{ kind: "reply", requires: "selection" }] }), true);
});
