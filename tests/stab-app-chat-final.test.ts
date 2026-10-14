/**
 * 应用 SDK 的回答（稳定性反馈 2026-10-14 C3）：agents.chat 返回的 text 与 Kumi 界面同一口径——只取最终回答（取数前的过程话不算），
 * 当文字写出的调用标记、思考、步骤标记去掉；流式时过程话推过就撤回（reset 带当前全文）；运行错误给人话，原文另给 errorDetail。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";

await setupTestDb("stab-app-chat-final");
const model = await startScriptedModel();
const { startAppsPlatform, publishTestApp } = await import("./helpers/apps.ts");
const platform = await startAppsPlatform();
after(async () => {
  await platform.close();
  await model.close();
  await teardownTestDb();
});
const apps = await import("../server/engine/apps/installs");
const { invokeCapability } = await import("../server/engine/apps/capabilities");
const { addResource } = await import("../server/store");
const { defaultAgent } = await import("../shared/types");

const { ctx } = await seedWorkspace({ workspaceId: "ws_stab_chat", userId: "u_stab_chat", name: "Chat" });
const owner = { ...ctx, role: "owner" as const };
const provider = await addResource(owner, "provider" as any, "Scripted", { protocol: "openai", baseUrl: model.base, model: "app-chat", contextWindow: 16000, maxRetries: 0 }, "k");
const writer = (await addResource(owner, "agent", "写作助手", { ...defaultAgent, providerId: provider.id, model: "app-chat", memoryEnabled: false })).id;
const metrics = await addResource(owner, "tool" as any, "示例营销指标", { description: "示例指标", type: "builtin", builtin: "metrics_demo", url: "", method: "POST", schema: { type: "object", properties: { period: { type: "string" } } }, headers: {}, approval: false, enabled: true });
const { updateResource } = await import("../server/store");
await updateResource(owner, writer, "写作助手", { ...defaultAgent, providerId: provider.id, model: "app-chat", memoryEnabled: false, toolIds: [metrics.id] });

const app = await publishTestApp(owner, "chat-final", { agents: { writer: { description: "写周报" } }, permissions: ["agents.chat:writer"] });
const ref = apps.refOf(app.id);
await apps.autoInstallForCreator(owner, ref, { writer });

let script: (i: ScriptInput) => any = () => ({ text: "好的" });
model.setScript("app-chat", (i) => script(i));

test("text 只取最终回答、去掉调用标记 / 思考 / 步骤标记；流式里过程话推过后有 reset 撤回；正文里用户要的代码照留", async () => {
  script = (i) => {
    if (!i.toolResults.length) return { text: "我先看一下数据，", calls: [{ id: "m1", name: (tools: string[]) => tools.find((t) => t.startsWith("tool_")), args: { period: "7d" } }] };
    return { text: "<think>想一下</think>上周花费稳定 [step:m1]。\n\n```js\nconst a_b = 1\n```\n\napp\" string=\"true\">artifact_8c347125ae6341bd9d1c64f173bb78bf" };
  };
  const chunks: any[] = [];
  const out: any = await invokeCapability(owner, ref, "agents.chat", { slot: "writer", input: "写周报" }, (c) => chunks.push(c));
  assert.equal(out.status, "completed", JSON.stringify(out));
  assert.match(out.text, /^上周花费稳定 。/);
  assert.match(out.text, /const a_b = 1/);
  assert.doesNotMatch(out.text, /我先看一下数据|think|想一下|\[step:|string="|artifact_/);
  // 流式：增量里没有标记；过程话之后有一次撤回（reset），按 SDK 的做法拼出来的全文就是最终回答
  const streamed = chunks.filter((c) => c.kind === "delta").map((c) => c.text).join("");
  assert.doesNotMatch(streamed, /string="|artifact_|\[step:|<think>/);
  assert.ok(chunks.some((c) => c.kind === "reset"), "过程话推过后撤回");
  let answer = "";
  for (const c of chunks) {
    if (c.kind === "delta") answer += c.text;
    if (c.kind === "reset") answer = c.text;
  }
  assert.equal(answer.trim(), out.text.trim());
});

test("运行错误：error 是人话，errorDetail 是原文（模型服务回 400 原文）", async () => {
  const { createServer } = await import("node:http");
  const srv = createServer((_req, res) => {
    res.writeHead(400, { "content-type": "application/json" });
    res.end(JSON.stringify({ message: "DeepSeek is not a valid model ID", code: 400 }));
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  const port = (srv.address() as { port: number }).port;
  try {
    const bad = await addResource(owner, "provider" as any, "Bad", { protocol: "openai", baseUrl: `http://127.0.0.1:${port}/v1`, model: "app-chat", contextWindow: 16000, maxRetries: 0 }, "k");
    await updateResource(owner, writer, "写作助手", { ...defaultAgent, providerId: bad.id, model: "app-chat", memoryEnabled: false });
    const out: any = await invokeCapability(owner, ref, "agents.chat", { slot: "writer", input: "写周报" }, () => {});
    assert.equal(out.status, "failed", JSON.stringify(out));
    assert.match(out.errorDetail, /not a valid model/);
    assert.equal(out.error, "模型设置有误：模型服务不认这个模型，请工作空间管理员检查模型设置");
  } finally {
    srv.close();
  }
});
