/**
 * 带着工具调用却报 stop 的回答（3008 上手「接上数据」，会话 session_437c8973…，运行 run_1eab8ae3…）：
 *   用户自配的 gemini-2.5-flash（openai-completions）回了「好的，已经开始帮你接入 Ptengine 的数据了」+ start_build {kind:"mcp", name:"Ptengine"}，
 *   但 finish_reason 是 "stop"。pi-ai 原样映射成 stopReason stop，pi-durable 只在 toolUse 时执行工具——这一轮被当成最终回答结束，
 *   工具一次都没跑，工作卡片挂着「开始接入 MCP：未完成」，上手又弹回「接上数据」。
 * 这里用脚本化的假模型重放「tool_calls + finish_reason stop」，断言工具真的执行了、运行接着走到下一轮。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import {
  startApp,
  startScriptedModel,
  type ScriptInput,
} from "./helpers/scripted-model.ts";

await setupTestDb("toolcall-stop-reason");
await import("../server/assets/hooks");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Runs } = await import("../server/db/entities.ts");
const { readSessionBuild } = await import("../server/engine/build-modes.ts");

const p = await app.request("/resources", "POST", {
  kind: "provider",
  name: "测试模型",
  data: {
    protocol: "openai",
    baseUrl: model.base,
    model: "gemini-stop",
    contextWindow: 64000,
    maxRetries: 0,
  },
  secret: "k",
});
assert.equal(p.status, 201, p.text);

const waitRunRow = async (runId: string) => {
  for (let n = 0; n < 1500; n++) {
    const row = await repo(Runs).findOneBy({ id: runId });
    if (row && !["running", "awaiting_approval"].includes(row.status))
      return row;
    await new Promise((res) => setTimeout(res, 20));
  }
  throw new Error("运行没有结束");
};
const kumiTurn = (i: ScriptInput) => /你是 Kumi/.test(i.system);

test("回答里有工具调用、finish_reason 却是 stop（Gemini 的 OpenAI 兼容接口）：照样执行工具，运行接着走到下一轮", async () => {
  const turns: ScriptInput[] = [];
  model.setScript("gemini-stop", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    turns.push(i);
    if (!i.toolResults.some((r) => r.id === "sb1"))
      return {
        text: "好的，已经开始帮你接入 Ptengine 的数据了。",
        calls: [
          {
            id: "sb1",
            name: "start_build",
            args: { kind: "mcp", name: "Ptengine" },
          },
        ],
        finishReason: "stop",
      };
    return { text: "已经进入接入模式。" };
  });
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  const r = await app.request(`/sessions/${sid}/runs`, "POST", {
    input: "帮我接入 Ptengine 的数据",
  });
  assert.equal(r.status, 201, r.text);
  const row = await waitRunRow(r.body.runId as string);
  assert.equal(row.status, "completed", JSON.stringify(row));
  assert.equal(row.toolCalls, 1, "start_build 执行了一次");
  assert.equal(turns.length, 2, "工具结果回给了模型、运行走到下一轮");
  const res = turns[1].toolResults.find((x) => x.id === "sb1");
  assert.ok(res, "第二轮请求里有 start_build 的结果");
  const build = await readSessionBuild(row.workspaceId, sid);
  assert.equal(build?.active, true, "进入了接入模式");
  assert.equal(build?.kind, "mcp");
  // 会话里记下的这条回答按调工具记（stopReason toolUse），工具结果紧跟着
  const msgs = (await app.request(`/sessions/${sid}`)).body.messages as any[];
  const asst = msgs.find(
    (m) =>
      m.role === "assistant" &&
      Array.isArray(m.data?.content) &&
      m.data.content.some((b: any) => b.type === "toolCall" && b.id === "sb1"),
  );
  assert.equal(asst?.data?.stopReason, "toolUse");
  assert.ok(
    msgs.some(
      (m) =>
        m.role === "toolResult" &&
        m.data?.toolCallId === "sb1" &&
        !m.data?.isError,
    ),
    "start_build 有结果、没出错",
  );
});

test("只有文字、finish_reason stop：照常是最终回答（不受影响）", async () => {
  model.setScript("gemini-stop", (i) =>
    kumiTurn(i) ? { text: "你好，我是 Kumi。" } : { text: "标题" },
  );
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  const r = await app.request(`/sessions/${sid}/runs`, "POST", {
    input: "你好",
  });
  const row = await waitRunRow(r.body.runId as string);
  assert.equal(row.status, "completed", JSON.stringify(row));
  assert.equal(row.toolCalls, 0);
  const msgs = (await app.request(`/sessions/${sid}`)).body.messages as any[];
  assert.equal(
    msgs.filter((m) => m.role === "assistant").at(-1)?.data?.stopReason,
    "stop",
  );
});

test("子 Agent 也一样：临时子任务（两件）的回答带工具调用、finish_reason stop，工具照样执行、子任务接着交回结果", async () => {
  const t = await app.request("/resources", "POST", {
    kind: "tool",
    name: "当前时间",
    data: {
      description: "当前时间",
      type: "builtin",
      builtin: "current_time",
      url: "",
      method: "POST",
      schema: { type: "object", properties: {} },
      headers: {},
      approval: false,
      enabled: true,
    },
  });
  assert.equal(t.status, 201, t.text);
  const TIME = "tool_" + String(t.body.id).slice(-12);
  const isChild = (i: ScriptInput) => /临时派出的子任务助手/.test(i.system);
  let result = "";
  model.setScript("gemini-stop", (i) => {
    if (isChild(i)) {
      if (!i.toolResults.length)
        return {
          calls: [{ id: "ct1", name: TIME, args: {} }],
          finishReason: "stop",
        };
      return { text: "结果：现在的时间已经查到" };
    }
    if (!kumiTurn(i)) return { text: "标题" };
    if (i.toolResults.length) {
      result = i.toolResults[0].content;
      return { text: "汇总好了" };
    }
    return {
      calls: [
        {
          id: "rs1",
          name: "run_subtasks",
          args: {
            tasks: [
              { title: "查时间", goal: "查一下现在的时间", tools: [TIME] },
              { title: "再查时间", goal: "再查一下现在的时间", tools: [TIME] },
            ],
          },
        },
      ],
    };
  });
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  const r = await app.request(`/sessions/${sid}/runs`, "POST", {
    input: "派个子任务查一下现在的时间",
  });
  const row = await waitRunRow(r.body.runId as string);
  assert.equal(row.status, "completed", JSON.stringify(row));
  const kids = await repo(Runs).findBy({ parentRunId: row.id });
  assert.equal(kids.length, 2, "result=" + result);
  assert.deepEqual(
    kids.map((k) => k.toolCalls),
    [1, 1],
    "子任务里的工具执行了",
  );
  assert.match(result, /结果：现在的时间已经查到/, result);
});
