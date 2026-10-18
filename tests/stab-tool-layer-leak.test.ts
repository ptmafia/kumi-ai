/**
 * 外露核对前移到工具层（稳定性反馈 2026-10-14 I1 / I2 / M4 / I7）与存消息成资产（C4）：脚本化模型端到端。
 *   - show_card 的标题 / 列名 / 文字格、ask_user 的提问文字、set_task_title 露了实现细节：当场退回（工具错误，第一句是人话），
 *     模型改好再调就过；不发运行保护的「重写回答」提醒（不占那一次名额）；
 *   - 误伤：用户数据里的 snake_case 活动名、「Core Pro」这类产品名、用户自己问到的词照常出卡片；
 *   - 存消息成资产：只存最终回答，过「给人看的文字」（调用标记、思考、步骤标记去掉）。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns, eventsOfRun } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { NOTICE_REWRITE } from "../shared/run-guard.ts";
import { unwrapToolError } from "../shared/tool-error.ts";

await setupTestDb("stab-tool-layer-leak");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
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
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "leak-model", contextWindow: 16000, maxRetries: 0 }, "k");
const agent = await created("agent", "投放分析", { prompt: "你是投放分析助手", providerId: provider.id, model: "leak-model", memoryEnabled: false, status: "draft", askUser: "on" });

let script: (i: ScriptInput) => any = () => ({ text: "好的" });
model.setScript("leak-model", (i) => script(i));

async function run(input: string) {
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  assert.equal(s.status, 201, s.text);
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  const done = await app.waitRun(r.body.runId, (x) => !["running"].includes(x.status));
  const detail = await app.request(`/sessions/${s.body.id}`);
  return { sessionId: s.body.id, runId: r.body.runId as string, run: done, messages: detail.body.messages as any[] };
}
const resultOf = (messages: any[], callId: string) => messages.find((m) => m.role === "toolResult" && m.data.toolCallId === callId)?.data;
const textOf = (data: any) => unwrapToolError((data?.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n"));
const dataOf = (e: any) => (typeof e.data === "string" ? JSON.parse(e.data) : e.data);
const notices = async (runId: string) => (await eventsOfRun(runId)).filter((e: any) => e.type === "run_notice").map((e: any) => dataOf(e).text);

const tableCard = (over: { label?: string; cell?: string; title?: string; key?: string } = {}) => {
  const k = over.key ?? "ch";
  return {
    type: "table",
    title: over.title ?? "渠道花费",
    data: { columns: [{ key: k, label: over.label ?? "渠道", type: "text" }, { key: "note", label: "备注", type: "text" }], rows: [{ [k]: "Meta", note: over.cell ?? "表现稳定" }] },
  };
};

test("show_card：列名是字段名、文字格是内部 id → 当场退回（第一句人话、不重复那些词），改好再调就出卡片；不发「重写回答」提醒", async () => {
  script = (i) => {
    if (!i.toolResults.length) return { calls: [{ id: "c1", name: "show_card", args: tableCard({ key: "store_city", label: "store_city", cell: "artifact_8c347125ae6341bd9d1c64f173bb78bf" }) }] };
    if (i.toolResults.length === 1) return { calls: [{ id: "c2", name: "show_card", args: tableCard() }] };
    return { text: "Meta 表现稳定。" };
  };
  const { messages, runId, run: r } = await run("看看各渠道");
  assert.equal(r.status, "completed");
  const first = resultOf(messages, "c1");
  assert.equal(first.isError, true);
  const t1 = textOf(first);
  assert.match(t1, /^卡片里有用户看不懂的说法，已退回改写。/);
  // 列名写成了它自己的列键（#32：英文标识只认已知的名字——列键、本体名、工具名）
  assert.match(t1, /store_city/);
  assert.match(t1, /artifact_8c347125ae63/);
  const second = resultOf(messages, "c2");
  assert.notEqual(second.isError, true, textOf(second));
  assert.equal(second.details?.card?.title, "渠道花费");
  assert.ok(!(await notices(runId)).includes(NOTICE_REWRITE), "工具层退回不占运行保护的提醒");
});

test("show_card 误伤：数据里的 snake_case 活动名、产品名「Core Pro」、用户问到的词照常出卡片；标题里的 Markdown 去掉", async () => {
  script = (i) => {
    if (!i.toolResults.length)
      return {
        calls: [
          {
            id: "k1",
            name: "show_card",
            args: {
              type: "table",
              title: "**活动** 花费",
              data: { columns: [{ key: "name", label: "活动", type: "text" }, { key: "p", label: "产品", type: "text" }], rows: [{ name: "summer_sale_2026", p: "Core Pro" }, { name: "spring.launch", p: "compute_metric 演示" }] },
            },
          },
        ],
      };
    return { text: "好了。" };
  };
  const { messages } = await run("compute_metric 演示活动的花费怎么样");
  const r = resultOf(messages, "k1");
  assert.notEqual(r.isError, true, textOf(r));
  assert.equal(r.details.card.title, "活动 花费");
});

test("ask_user：字段标题写键名 → 退回改写；用业务话再问就出提问卡（普通对话也查）", async () => {
  const form = (title: string) => ({ type: "object", properties: { cost_basis: { type: "string", title, oneOf: [{ const: "a", title: "按订单" }, { const: "b", title: "按会员" }] } }, required: ["cost_basis"] });
  script = (i) => {
    if (!i.toolResults.length) return { calls: [{ id: "q1", name: "ask_user", args: { title: "确认口径", form: form("cost_basis") } }] };
    if (i.toolResults.length === 1) return { calls: [{ id: "q2", name: "ask_user", args: { title: "确认口径", form: form("成本按哪种口径算") } }] };
    return { text: "好的。" };
  };
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "算一下单客成本" });
  // 第二次提问会等用户回答：等到出现 input_required
  for (let n = 0; n < 300; n++) {
    const ev = await eventsOfRun(r.body.runId);
    if (ev.some((e: any) => e.type === "input_required")) break;
    await new Promise((res) => setTimeout(res, 20));
  }
  const ev = await eventsOfRun(r.body.runId);
  const fin = ev.filter((e: any) => e.type === "tool_finished" && dataOf(e).callId === "q1").map(dataOf);
  assert.equal(fin[0]?.isError, true);
  assert.match(JSON.stringify(fin[0].result), /提问卡里有用户看不懂的说法，已退回改写/);
  assert.ok(ev.some((e: any) => e.type === "input_required"), "改好后出了提问卡");
  await app.request(`/runs/${r.body.runId}/cancel`, "POST", {});
});

test("set_task_title：标题写工具名 → 退回改写；改好就过", async () => {
  script = (i) => {
    if (!i.toolResults.length) return { calls: [{ id: "t1", name: "set_task_title", args: { doing: "正在用 compute_metric 取数", done: "取好了" } }] };
    if (i.toolResults.length === 1) return { calls: [{ id: "t2", name: "set_task_title", args: { doing: "正在查上周的投放", done: "查好了上周的投放" } }] };
    return { text: "查好了。" };
  };
  const { messages } = await run("查一下上周投放");
  assert.equal(resultOf(messages, "t1")?.isError, true);
  assert.match(textOf(resultOf(messages, "t1")), /^任务标题里有用户看不懂的说法/);
  assert.notEqual(resultOf(messages, "t2")?.isError, true);
});

test("C4：存消息成资产——只存最终回答，调用标记 / 思考 / 步骤标记去掉；正文里用户要的代码照留", async () => {
  script = (i) => {
    if (!i.toolResults.length) return { text: "我先看一下数据。", calls: [{ id: "s1", name: "show_card", args: tableCard() }] };
    return { text: "<think>先想想</think>结论：Meta 表现稳定 [step:s1]。\n\n```js\nconst a_b = 1\n```\n\napp\" string=\"true\">artifact_8c347125ae6341bd9d1c64f173bb78bf" };
  };
  const { sessionId, messages } = await run("总结一下");
  const answer = [...messages].reverse().find((m) => m.role === "assistant" && /结论/.test(JSON.stringify(m.data)));
  assert.ok(answer);
  const saved = await app.request("/assets/messages", "POST", { sessionId, entryId: answer.id });
  assert.equal(saved.status, 201, saved.text);
  const a = await app.request(`/assets/${saved.body.id}`);
  const content = String(a.body.data?.content ?? a.body.content ?? "");
  assert.match(content, /结论：Meta 表现稳定/);
  assert.match(content, /const a_b = 1/, "用户要的代码照留");
  assert.doesNotMatch(content, /think|先想想|\[step:|string="|artifact_|我先看一下数据/);
});
