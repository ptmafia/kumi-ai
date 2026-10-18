/**
 * WP21 自动升档（docs/product-review/stability-lang-wp21/report.md）：Kumi 的「思考等级」默认「自动」——
 * 决策服务的 route 题判成 deep（≥ 0.6）时这次运行升到 AUTO_DEEP_LEVEL（low），其余（normal / fast / 拿不准 / 超时 / 出错）保持关闭。
 *   - 设置：Kumi 的 limits.reasoningLevel 多一个 auto，默认 auto；规范化、接口校验都认它；有效配置里 auto → reasoningLevel off + reasoningAuto；
 *   - 决定（纯函数）：只有 on 且 decided 且 deep 才升档；shadow / off / timeout / unsure / normal / fast 都不升；
 *   - 端到端：deep → 请求带推理参数 low；normal → 不带；用户这条消息显式选了档位 → 按用户的；设置里显式选了「关闭」→ 不升；
 *     KUMI_DECIDE_ROUTE=shadow / off → 不升；route 超过 500ms 预算 → 不升；模型连接不支持推理 → 不升；快速通道代答的运行 → 不等 route、不升。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
for (const k of Object.keys(process.env)) if (k.startsWith("KUMI_MODEL_KEY_") || k.startsWith("KUMI_DECIDE")) delete process.env[k];
delete process.env.KUMI_REGION;
delete process.env.KUMI_JEV_PICK;
delete process.env.KUMI_JEV_MODEL;
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import type { ClassifierContext, ClassifierResult } from "@earendil-works/pi-ai";

await setupTestDb("lang-wp21-auto-effort");
await import("../server/assets/hooks");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

const { kumiPermissionsOf, DEFAULT_KUMI_PERMISSIONS } = await import("../shared/assistant.ts");
const { AUTO_DEEP_LEVEL, autoEffortLevel } = await import("../server/engine/run-config.ts");
const decide = await import("../server/engine/decide/index.ts");
const ic = await import("../server/engine/intent-classifier.ts");
const { repo } = await import("../server/db/data-source.ts");
const { Runs, Spans } = await import("../server/db/entities.ts");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- 端到端的环境（先于所有 test 准备好：顶层 await 在 test 之后会被 after 抢先关掉服务）

/** 假分类器：route 按 routeAnswer 答，可以延迟 */
let routeAnswer: Record<string, number> = { deep: 0.8, normal: 0.2 };
let routeDelayMs = 0;
function fakeClassify(m: unknown, context: ClassifierContext, options?: { signal?: AbortSignal }): Promise<ClassifierResult> {
  return new Promise((resolve) => {
    const done = () => {
      const answers: ClassifierResult["answers"] = {};
      if (context.questions.route) {
        const probabilities = { fast: 0, normal: 0, deep: 0, ...routeAnswer };
        const top = Object.entries(probabilities).sort((a, b) => b[1] - a[1])[0][0];
        answers.route = { type: "choice", choice: top, probabilities, confidence: probabilities[top as keyof typeof probabilities] } as never;
      }
      resolve({ api: "typesafe-system-one", provider: "openrouter", model: (m as { id: string }).id, answers, stopReason: "stop", usage: { input: 500, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 500, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, timestamp: Date.now() } as ClassifierResult);
    };
    const t = setTimeout(done, context.questions.route ? routeDelayMs : 0);
    options?.signal?.addEventListener("abort", () => clearTimeout(t), { once: true });
  });
}
ic._setIntentClassifierForTests(() => ({ classify: fakeClassify as never, model: ic.intentModel(), via: "test", managed: false, providerId: null }));

const prov = await app.request("/resources", "POST", { kind: "provider", name: "推理模型", data: { protocol: "openai", baseUrl: model.base, model: "wp21-effort", contextWindow: 64000, maxRetries: 0, supportsReasoning: true }, secret: "k" });
assert.equal(prov.status, 201, prov.text);
const kumiTurn = (i: ScriptInput) => /你是 Kumi/.test(i.system);
model.setScript("wp21-effort", (i) => (kumiTurn(i) ? { text: "好的" } : { text: "标题" }));
const setReasoning = async (level: string) => {
  const r = await app.request("/settings/assistant", "PUT", { permissions: { limits: { reasoningLevel: level } } });
  assert.equal(r.status, 200, r.text);
};
const useProvider = async (id: string) => {
  const r = await app.request("/settings/assistant", "PUT", { providerId: id });
  assert.equal(r.status, 200, r.text);
};
await useProvider(prov.body.id);

// ---------------------------------------------------------------- 设置与决定

test("设置：Kumi 的思考等级默认「自动」；auto 和各档位都认，乱写的回到默认", () => {
  assert.equal(DEFAULT_KUMI_PERMISSIONS.limits.reasoningLevel, "auto");
  assert.equal(kumiPermissionsOf({}).limits.reasoningLevel, "auto");
  assert.equal(kumiPermissionsOf({ limits: { reasoningLevel: "auto" } }).limits.reasoningLevel, "auto");
  assert.equal(kumiPermissionsOf({ limits: { reasoningLevel: "off" } }).limits.reasoningLevel, "off");
  assert.equal(kumiPermissionsOf({ limits: { reasoningLevel: "high" } }).limits.reasoningLevel, "high");
  assert.equal(kumiPermissionsOf({ limits: { reasoningLevel: "ultra" } }).limits.reasoningLevel, "auto");
});

test("决定：只有 route 开关 on、判出来、而且是 deep 才升到 low；其余一律不升", () => {
  assert.equal(AUTO_DEEP_LEVEL, "low");
  const d = (o: Partial<import("../server/engine/decide/index.ts").Decision<"fast" | "normal" | "deep">>) => ({ status: "decided" as const, mode: "on" as const, ms: 300, ...o });
  assert.equal(autoEffortLevel(d({ value: "deep", p: 0.7 })), "low");
  assert.equal(autoEffortLevel(d({ value: "normal", p: 0.7 })), null);
  assert.equal(autoEffortLevel(d({ value: "fast", p: 0.9 })), null);
  assert.equal(autoEffortLevel(d({ value: "deep", mode: "shadow" })), null, "shadow 只记录");
  assert.equal(autoEffortLevel(d({ status: "timeout", value: undefined })), null);
  assert.equal(autoEffortLevel(d({ status: "unsure", value: undefined })), null);
  assert.equal(autoEffortLevel(d({ status: "error", value: undefined })), null);
  assert.equal(autoEffortLevel(undefined), null);
});

test("开关：route 默认 on（WP21 A/B 过了门槛）；KUMI_DECIDE_ROUTE=shadow|off 照旧能关", () => {
  assert.equal(decide.decideMode("route"), "on");
  process.env.KUMI_DECIDE_ROUTE = "shadow";
  try {
    assert.equal(decide.decideMode("route"), "shadow");
  } finally {
    delete process.env.KUMI_DECIDE_ROUTE;
  }
});

// ---------------------------------------------------------------- 端到端

/** 发一条，跑完后返回 Kumi 这一轮请求体里的推理参数（没有 = undefined）与 kumi.run.effort span */
const ask = async (input: string, extra: Record<string, unknown> = {}) => {
  const before = model.bodies.length;
  const sid = (await app.request("/sessions", "POST", {})).body.id;
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input, ...extra });
  assert.equal(r.status, 201, r.text);
  for (let n = 0; n < 1500; n++) {
    const row = await repo(Runs).findOneBy({ id: r.body.runId });
    if (row && !["running", "awaiting_approval"].includes(row.status)) break;
    await sleep(20);
  }
  const bodies = model.bodies.slice(before).filter((b: any) => JSON.stringify(b.messages ?? []).includes("你是 Kumi"));
  assert.ok(bodies.length >= 1, "Kumi 至少发了一次请求");
  await sleep(50);
  const span = (await repo(Spans).find({ where: { runId: r.body.runId } })).find((s) => s.name === "kumi.run.effort");
  return { effort: bodies[0].reasoning_effort ?? bodies[0].reasoning?.effort, span: span ? JSON.parse(span.attributes) : null };
};

test("端到端：默认「自动」——route 判 deep 时这次请求升到 low，并记一个 kumi.run.effort span；判 normal 时不带推理参数", async () => {
  await setReasoning("auto");
  routeAnswer = { deep: 0.8, normal: 0.2 };
  const deep = await ask("对比上周和这周每天的花费，说说哪几天差得多");
  assert.equal(deep.effort, "low");
  assert.equal(deep.span?.level, "low");
  assert.equal(deep.span?.route, "deep");
  routeAnswer = { deep: 0.3, normal: 0.7 };
  const normal = await ask("上周每天的花费列成表");
  assert.ok(normal.effort === undefined || normal.effort === "none", `normal 不升档：${normal.effort}`);
  assert.equal(normal.span?.level ?? "off", "off");
});

test("端到端：用户显式选择优先——这条消息带了档位就按它；设置里选了「关闭」就不升", async () => {
  await setReasoning("auto");
  routeAnswer = { deep: 0.9, normal: 0.1 };
  const mine = await ask("对比上周和这周每天的花费，说说哪几天差得多", { reasoningLevel: "high" });
  assert.equal(mine.effort, "high", "消息里选的档位不被自动改");
  await setReasoning("off");
  const off = await ask("对比上周和这周每天的花费，说说哪几天差得多");
  assert.ok(off.effort === undefined || off.effort === "none", `设置里显式关闭：${off.effort}`);
  await setReasoning("auto");
});

test("端到端：route 是 shadow / off、超过 500ms 预算、拿不准时都不升档", async () => {
  await setReasoning("auto");
  routeAnswer = { deep: 0.9, normal: 0.1 };
  for (const mode of ["shadow", "off"]) {
    process.env.KUMI_DECIDE_ROUTE = mode;
    try {
      const r = await ask("对比上周和这周每天的花费，说说哪几天差得多");
      assert.ok(r.effort === undefined || r.effort === "none", `${mode}：${r.effort}`);
    } finally {
      delete process.env.KUMI_DECIDE_ROUTE;
    }
  }
  routeDelayMs = 900;
  try {
    const slow = await ask("对比上周和这周每天的花费，说说哪几天差得多");
    assert.ok(slow.effort === undefined || slow.effort === "none", `超时按原档：${slow.effort}`);
  } finally {
    routeDelayMs = 0;
  }
  routeAnswer = { deep: 0.55, normal: 0.45 };
  const unsure = await ask("对比上周和这周每天的花费，说说哪几天差得多");
  assert.ok(unsure.effort === undefined || unsure.effort === "none", `deep 不到 0.6：${unsure.effort}`);
});

test("端到端：模型连接不支持推理时不升档（也不发推理参数）", async () => {
  const plain = await app.request("/resources", "POST", { kind: "provider", name: "普通模型", data: { protocol: "openai", baseUrl: model.base, model: "wp21-effort", contextWindow: 64000, maxRetries: 0, supportsReasoning: false }, secret: "k" });
  assert.equal(plain.status, 201, plain.text);
  await useProvider(plain.body.id);
  try {
    routeAnswer = { deep: 0.9, normal: 0.1 };
    const r = await ask("对比上周和这周每天的花费，说说哪几天差得多");
    assert.equal(r.effort, undefined);
    assert.equal(r.span, null);
  } finally {
    await useProvider(prov.body.id);
  }
});

test("端到端：同一个会话里，上一条升了档，下一条判 normal 时回到不思考（升档不带到下一次运行）", async () => {
  await setReasoning("auto");
  const sid = (await app.request("/sessions", "POST", {})).body.id;
  const send = async (input: string) => {
    const before = model.bodies.length;
    const r = await app.request(`/sessions/${sid}/runs`, "POST", { input });
    assert.equal(r.status, 201, r.text);
    for (let n = 0; n < 1500; n++) {
      const row = await repo(Runs).findOneBy({ id: r.body.runId });
      if (row && !["running", "awaiting_approval"].includes(row.status)) break;
      await sleep(20);
    }
    const b = model.bodies.slice(before).find((x: any) => JSON.stringify(x.messages ?? []).includes("你是 Kumi"));
    return b?.reasoning_effort ?? b?.reasoning?.effort;
  };
  routeAnswer = { deep: 0.9, normal: 0.1 };
  assert.equal(await send("对比上周和这周每天的花费，说说哪几天差得多"), "low");
  routeAnswer = { deep: 0.1, normal: 0.9 };
  const next = await send("上周每天的花费列成表");
  assert.ok(next === undefined || next === "none", `下一条回到原档：${next}`);
});
