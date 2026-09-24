// 接线测试：createStudioModels() 编译出的 Models 是否真的把
// withMandatoryReasoningRetry 接在了四个 provider 的 stream/streamSimple 外层
// （server/studio/models.ts），而不只是 withMandatoryReasoningRetry 这个函数本身
// 逻辑正确（那部分由 tests/mandatory-reasoning.test.ts 白盒覆盖）。
//
// 已验证的缺口：`git stash` 掉 server/studio/models.ts 里的接线代码之后，
// tests/mandatory-reasoning.test.ts 仍然全绿——它测的是函数实现，不是"新运行时
// 有没有调用这个函数"。这正是这个 bug 能在 harness 路径上复活而不被发现的原因：
// 函数本身没坏，只是没人接。这里用行为断言（fixture 收到几次请求、第二次请求体
// 有没有 reasoning 字段）而不是白盒断言（不去检查 stream 是不是某个可识别的包装
// 对象），这样重构 models.ts 的内部实现也不会绕开这条测试。
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type Server } from "node:http";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "pi-studio-models-retry-"));
// fixture 服务器跑在 127.0.0.1 上，需要显式允许私有地址（与
// tests/studio-harness.test.ts 的做法一致）。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";

const { now, addResource } = await import("../server/store");
const { legacyDb: db } = await import("./helpers/db.ts");
// store 不再在 import 时建连接（ORM 迁移 Task 6-8），先 initDb 再碰任何表
await (await import("../server/db/data-source.ts")).initDb();
const { createStudioModels } = await import("../server/studio/models");
import type { Context } from "../server/store";

const workspaceId = "ws_studio_models_retry_fixture";
(await db.prepare("INSERT INTO workspaces(id,name,createdAt) VALUES(?,?,?)").run(
  workspaceId,
  "Studio Models Retry Fixture",
  now(),
));
const ctx: Context = { workspaceId, userId: "u_fixture", role: "owner" };

// ---- fixture HTTP 服务器 ----
// baseUrl 必须包含字面量 "openrouter.ai" 子串——pi-ai 的 detectCompat() 用
// `model.provider === "openrouter" || baseUrl.includes("openrouter.ai")` 判定要不要
// 走会强塞 reasoning 字段的 "openrouter" thinkingFormat 分支；而 models.ts 把
// model.provider 覆盖成了 provider 资源 id（硬约束 1），所以只能靠 baseUrl 里的
// 这段子串触发，路径本身不影响 safeFetch 的私网校验（它只看 hostname）。
let fixture: Server;
let fixtureBase = "";
let requestBodies: any[] = [];

before(async () => {
  fixture = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    requestBodies.push(body);
    if (body.reasoning) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          error: {
            message:
              "Reasoning is mandatory for this endpoint and cannot be disabled.",
            code: 400,
            metadata: { provider_name: null },
          },
        }),
      );
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta: any, finish: any = null) =>
      res.write(
        "data: " +
          JSON.stringify({
            id: "chatcmpl-fixture",
            object: "chat.completion.chunk",
            created: 1,
            model: body.model,
            choices: [{ index: 0, delta, finish_reason: finish }],
          }) +
          "\n\n",
      );
    chunk({ role: "assistant" });
    chunk({ content: "最近网站表现不错" });
    chunk({}, "stop");
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((r) => fixture.listen(0, "127.0.0.1", r));
  fixtureBase = "http://127.0.0.1:" + (fixture.address() as any).port;
});

after(async () => {
  await new Promise<void>((r) => fixture.close(() => r()));
});

test("createStudioModels 编译出的 Models 在强制推理端点上会自动重试一次，且重试请求不带 reasoning 字段", async () => {
  requestBodies = [];
  const provider = await addResource(
    ctx,
    "provider",
    "强制推理 fixture",
    {
      protocol: "openai",
      baseUrl: fixtureBase + "/openrouter.ai/v1",
      model: "reasoning-fixture-model",
      contextWindow: 16000,
      supportsReasoning: true,
      maxRetries: 0,
    },
    "fixture-only-key",
  );

  const models = await createStudioModels(ctx);
  const model = models.getModel(provider.id, "reasoning-fixture-model");
  assert.ok(model, "模型应已注册");

  const result = await models.completeSimple(
    model!,
    {
      systemPrompt: "",
      messages: [
        { role: "user", content: "最近网站表现如何", timestamp: Date.now() },
      ],
    } as any,
    { maxTokens: 64 },
  );

  assert.equal(
    requestBodies.length,
    2,
    "第一次请求被强制推理拒绝后，接线应当让 withMandatoryReasoningRetry 自动重发一次；" +
      "只收到 1 次说明 models.ts 没有真的把重试包在 stream/streamSimple 外层",
  );
  assert.equal(
    "reasoning" in requestBodies[0],
    true,
    "第一次请求仍是 pi-ai 对 openrouter 端点的原生行为，应当带 reasoning 字段",
  );
  assert.equal(
    "reasoning" in requestBodies[1],
    false,
    "重发的请求里不能再带 reasoning 字段",
  );
  assert.equal(result.stopReason, "stop", "整轮对调用方来说应当是成功的");
});
