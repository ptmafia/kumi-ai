import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "pi-studio-models-"));

const { now, addResource } = await import("../server/store");
const { legacyDb: db } = await import("./helpers/db.ts");
// store 不再在 import 时建连接（ORM 迁移 Task 6-8），先 initDb 再碰任何表
await (await import("../server/db/data-source.ts")).initDb();
const { createStudioModels } = await import("../server/studio/models");
import type { Context } from "../server/store";
import type { Kind } from "../shared/types";

// 单一共享工作空间：跟 tests/integration.test.ts 的写法一致，各测试的资源在同一
// 工作空间里累积，断言用 find()/includes() 而不是精确计数。
const workspaceId = "ws_studio_models_fixture";
await db.prepare("INSERT INTO workspaces(id,name,createdAt) VALUES(?,?,?)").run(
  workspaceId,
  "Studio Models Fixture",
  now(),
);
const ctx: Context = { workspaceId, userId: "u_fixture", role: "owner" };

// 从不实际发出网络请求：下面的测试要么只读 Models 的静态目录（不 stream），
// 要么故意验证私有地址会被 safeFetch 拦截——都不需要真的有服务在监听。
const remote = "http://127.0.0.1:38173";

async function resource(kind: Kind, name: string, data: any, secret?: string) {
  return await addResource(ctx, kind, name, data, secret);
}

test("StudioModels 把 provider 资源解析成可用的 Model", async () => {
  await resource(
    "provider",
    "Fixture provider",
    {
      protocol: "openai",
      baseUrl: remote + "/v1",
      model: "fixture-model",
      contextWindow: 16000,
      inputCost: 3,
    },
    "fixture-only-key",
  );
  const models = await createStudioModels(ctx);
  const m = models.getModels().find((x) => x.id === "fixture-model");
  assert.ok(m, "已配置的 provider 应出现在模型列表里");
  assert.equal(m.baseUrl, remote + "/v1");
  assert.equal(m.cost.input, 3, "单价应来自 provider 配置");
});

test("StudioModels 不把 apiKey 暴露在模型对象上", async () => {
  const models = await createStudioModels(ctx);
  const dumped = JSON.stringify(models.getModels());
  assert.ok(
    !dumped.includes("fixture-only-key"),
    "密钥不得出现在模型定义中",
  );
});

test("demo provider 不进入模型列表", async () => {
  const models = await createStudioModels(ctx);
  assert.equal(
    models.getModels().some((x) => x.provider === "studio-demo"),
    false,
  );
});

test("两个同协议的 provider 不会互相覆盖（spike 实测的真实故障）", async () => {
  // 用户同时配 OpenRouter 与自建 vLLM 都是 openai 协议，
  // 若用协议名做注册表主键，其中一个会不可用。
  const a = await resource(
    "provider",
    "端点甲",
    {
      protocol: "openai",
      baseUrl: remote + "/v1",
      model: "m-a",
      contextWindow: 16000,
    },
    "key-a",
  );
  const b = await resource(
    "provider",
    "端点乙",
    {
      protocol: "openai",
      baseUrl: remote + "/v1",
      model: "m-b",
      contextWindow: 16000,
    },
    "key-b",
  );
  const models = await createStudioModels(ctx);
  const ids = models.getModels().map((m) => m.provider);
  assert.ok(ids.includes(a.id), "端点甲应以资源 id 注册");
  assert.ok(ids.includes(b.id), "端点乙应以资源 id 注册");
});

// ---- 额外测试：spike 明确警告"违反会在运行时报错，且单测未必抓得到" ----
// 上面四个测试都不会真的发起网络请求，覆盖不到"safeFetch 是否真的烘焙进了
// Provider 自己的 stream/streamSimple 闭包"这一条硬约束。这里故意打一个私有
// 地址（本文件没有设置 ALLOW_PRIVATE_INTEGRATIONS），如果 safeFetch 真的生效，
// 请求应该在到达网络之前就被拒绝；如果实现绕开 safeFetch 直接用了全局 fetch，
// 这条会挂在网络层的连接失败上，而不是 safeFetch 特有的中文错误文案上。
// 两个协议分支（openai-completions / anthropic-messages）的 stream/streamSimple
// 闭包是各自独立写的（models.ts 里 isAnthropic 的三元分支），safeFetch 要在两条
// 分支里分别烘焙进去，缺一个都不会被上面已有的测试发现——因为整个测试套件此前
// 只用过 protocol: "openai" 的 fixture，anthropic 分支的闭包从未被实际调用过。
// 所以这里对两个协议各跑一遍同样的校验。
for (const protocol of ["openai", "anthropic"] as const) {
  test(
    `provider 的请求把 safeFetch 烘焙进了闭包（私有地址请求根本不会打到网络上，protocol=${protocol}）`,
    async () => {
      // 不依赖 openai SDK 对错误信息的包装（它会把任何 fetch 失败原因都抹成通用的
      // "Connection error."），改成直接验证效果：safeFetch 在发起 socket 连接之前
      // 就会因为私有地址被拒绝，所以下面这台本地 fixture 服务器应该完全收不到请求；
      // 如果实现绕开 safeFetch 直接用了全局 fetch，请求会真的打过去，计数就不是 0。
      const { createServer } = await import("node:http");
      let requestCount = 0;
      const fixture = createServer((_req, res) => {
        requestCount++;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ choices: [] }));
      });
      await new Promise<void>((r) => fixture.listen(0, "127.0.0.1", r));
      const fixtureBaseUrl =
        "http://127.0.0.1:" + (fixture.address() as any).port;
      const modelName = `safe-fetch-check-${protocol}`;
      try {
        const p = await resource(
          "provider",
          `受限地址-${protocol}`,
          {
            protocol,
            baseUrl: fixtureBaseUrl + "/v1",
            model: modelName,
            contextWindow: 4096,
          },
          "some-key",
        );
        const models = await createStudioModels(ctx);
        const model = models.getModel(p.id, modelName);
        assert.ok(model, "模型应已注册");
        const reply = await models.completeSimple(
          model!,
          {
            systemPrompt: "",
            messages: [{ role: "user", content: "hi", timestamp: Date.now() }],
          } as any,
          { maxTokens: 16 },
        );
        assert.equal(reply.stopReason, "error", "本地私有地址应当请求失败");
        assert.equal(
          requestCount,
          0,
          "safeFetch 应在建立连接前就拦截私有地址；命中这台 fixture 服务器说明用的是未经改造的全局 fetch",
        );
      } finally {
        fixture.closeAllConnections();
        await new Promise<void>((r) => fixture.close(() => r()));
      }
    },
  );
}
