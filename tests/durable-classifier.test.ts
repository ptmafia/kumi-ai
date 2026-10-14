/**
 * R9 分类器评估的独立实验（server/engine/durable/classifier.ts，不接入运行路径）：
 *   - 三个意图路由写成分类问题、读回成和关键词做法同形状的决定；
 *   - 经 Models.classify（脚本化 provider）与 openai-decisions 适配器（脚本化 fetch）各走一遍；
 *   - 预算：超时 / 出错退回 null；成本按目录价折积分；关键词基线在同一组标注样例上的准确率。
 * 不调真实模型、不读 .env。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createModels, createProvider, type ClassifierContext, type ClassifierModel, type ClassifierOptions, type ClassifierResult } from "@earendil-works/pi-ai";
import { getBuiltinClassifierModel } from "@earendil-works/pi-ai/providers/all";
import { classify as decisionsClassify } from "@earendil-works/pi-ai/api/openai-decisions";
import {
  accuracy,
  assetRerankContext,
  buildIntentContext,
  classifierCredits,
  classifyWithBudget,
  estimateCredits,
  INTENT_MAX_CREDITS,
  keywordOntologyPick,
  NO_ONTOLOGY,
  ontologyPickContext,
  readAssetRerank,
  readBuildIntent,
  readOntologyPick,
  type OntologyPick,
} from "../server/engine/durable/classifier.ts";
import type { CatalogEntry } from "../server/ontology/summary.ts";

// ---- 脚本化 provider：按问题名回答，记录收到的 context ----
type Script = (context: ClassifierContext, options?: ClassifierOptions) => Promise<Record<string, any>> | Record<string, any>;
const FAUX_MODEL: ClassifierModel<"faux-classify"> = {
  type: "classifier",
  id: "faux-cls",
  name: "Faux classifier",
  api: "faux-classify",
  provider: "faux-cls",
  baseUrl: "http://127.0.0.1:9",
  input: ["text"],
  cost: { input: 0.1, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 32000,
} as ClassifierModel<"faux-classify">;
function fauxModels(script: Script) {
  const seen: ClassifierContext[] = [];
  const models = createModels();
  models.setProvider(
    createProvider({
      id: "faux-cls",
      auth: { apiKey: { name: "faux", async resolve() { return { auth: { apiKey: "faux" } }; } } },
      models: [FAUX_MODEL],
      classifiers: {
        "faux-classify": {
          async classify(model, context, options): Promise<ClassifierResult> {
            seen.push(context);
            const base = { api: model.api, provider: model.provider, model: model.id, timestamp: Date.now() };
            try {
              return { ...base, answers: (await script(context, options)) as ClassifierResult["answers"], stopReason: "stop" };
            } catch (e) {
              return { ...base, answers: {}, stopReason: options?.signal?.aborted ? "aborted" : "error", errorMessage: String(e) };
            }
          },
        },
      },
    }),
  );
  return { models, seen };
}
const choice = (probs: Record<string, number>) => {
  const [top, p] = Object.entries(probs).sort((a, b) => b[1] - a[1])[0];
  return { type: "choice", choice: top, probabilities: probs, confidence: p };
};

// ---------------------------------------------------------------- 1. 搭建模式

test("搭建模式：一个 choice 问题四个选项；高置信给结论，低置信 / 出错退回 null", async () => {
  const ctx = buildIntentContext("帮我搭一个双 11 投放的业务模型".repeat(50), ["上一句"]);
  assert.deepEqual(Object.keys((ctx.questions.build as any).criteria), ["none", "ontology", "app", "integration"]);
  assert.equal((ctx.state.message as string).length, 500, "用户的话截到 500 字");
  assert.deepEqual(ctx.state.recentMessages, ["上一句"]);

  const { models, seen } = fauxModels(() => ({ build: choice({ none: 0.04, ontology: 0.92, app: 0.02, integration: 0.02 }) }));
  const { result } = await classifyWithBudget(models.classify.bind(models), FAUX_MODEL, ctx);
  assert.equal(seen.length, 1);
  assert.equal(readBuildIntent(result), "ontology");

  const low = fauxModels(() => ({ build: choice({ none: 0.4, ontology: 0.45, app: 0.1, integration: 0.05 }) }));
  assert.equal(readBuildIntent((await classifyWithBudget(low.models.classify.bind(low.models), FAUX_MODEL, ctx)).result), null);

  const bad = fauxModels(() => {
    throw new Error("upstream 500");
  });
  const r = await classifyWithBudget(bad.models.classify.bind(bad.models), FAUX_MODEL, ctx);
  assert.equal(r.result, null);
  assert.equal(r.reason, "error");
  assert.equal(readBuildIntent(r.result), null);
});

// ---------------------------------------------------------------- 2. 本体选择

const entry = (slug: string, title: string, triggers: string[], extra: string[] = []): CatalogEntry => ({
  id: "o_" + slug,
  slug,
  layer: "scenario",
  title,
  v: 1,
  description: "",
  types: 3,
  triggers,
  terms: [[title, 3], ...triggers.map((t) => [t, 2] as [string, number]), ...extra.map((t) => [t, 1] as [string, number])],
});
const CATALOG: CatalogEntry[] = [
  { id: "o_core", slug: "core", layer: "core", title: "公共本体", v: 1, description: "", types: 5, triggers: [], terms: [] },
  entry("d11", "双 11 投放", ["双11", "大促"], ["ROI", "花费"]),
  entry("s618", "618 投放", ["618"], ["ROI", "花费"]),
  entry("member", "会员复购", ["复购", "会员"], ["复购率", "客单价"]),
  entry("live", "直播带货", ["直播", "主播"], ["GMV"]),
];

test("本体选择：选项是场景标识 + 都不相关；读成 one / ask / none / null", async () => {
  const ctx = ontologyPickContext("上次大促 ROI", CATALOG.filter((e) => e.layer === "scenario"));
  const crit = (ctx.questions.ontology as any).criteria as Record<string, string>;
  assert.deepEqual(Object.keys(crit), ["d11", "s618", "member", "live", NO_ONTOLOGY]);
  assert.match(crit.d11, /双 11 投放 — keywords: 双11, 大促/);

  const ask = (probs: Record<string, number>) =>
    readOntologyPick({ api: "x", provider: "x", model: "x", answers: { ontology: choice(probs) as any }, stopReason: "stop", timestamp: 0 });
  assert.deepEqual(ask({ d11: 0.85, s618: 0.1, [NO_ONTOLOGY]: 0.05 }), { kind: "one", slug: "d11" });
  assert.deepEqual(ask({ d11: 0.45, s618: 0.4, [NO_ONTOLOGY]: 0.15 }), { kind: "ask", slugs: ["d11", "s618"] });
  assert.deepEqual(ask({ d11: 0.1, [NO_ONTOLOGY]: 0.9 }), { kind: "none" });
  assert.equal(ask({ d11: 0.5, member: 0.15, [NO_ONTOLOGY]: 0.35 }), null, "拿不准：退回关键词");
});

/** 标注样例：人会怎么判。关键词基线在这组上的成绩就是分类器要超过的线（接真实模型时用同一组、同一个 accuracy） */
const ONTOLOGY_CASES: { input: string; expect: OntologyPick }[] = [
  { input: "双 11 投放的 ROI 怎么样", expect: { kind: "one", slug: "d11" } },
  { input: "上次大促花了多少钱", expect: { kind: "one", slug: "d11" } },
  { input: "ROI 最高的是哪次活动", expect: { kind: "ask", slugs: ["d11", "s618"] } },
  { input: "主播带货的 GMV", expect: { kind: "one", slug: "live" } },
  { input: "会员复购率", expect: { kind: "one", slug: "member" } },
  { input: "今天天气怎么样", expect: { kind: "none" } },
  // 同义 / 隐含说法：关键词接不住
  { input: "十一月那波活动的转化", expect: { kind: "one", slug: "d11" } },
  { input: "老客回购的情况", expect: { kind: "one", slug: "member" } },
  { input: "年中大促的投放效果", expect: { kind: "one", slug: "s618" } },
];
const samePick = (a: OntologyPick, b: OntologyPick) =>
  a.kind === b.kind && (a.kind !== "one" || a.slug === (b as any).slug) && (a.kind !== "ask" || [...a.slugs].sort().join() === [...(b as any).slugs].sort().join());

test("本体选择：关键词基线在标注样例上 6 / 9（同义、隐含说法接不住，「年中大促」还会选错）", () => {
  const r = accuracy(ONTOLOGY_CASES, (m) => keywordOntologyPick(CATALOG, m), samePick);
  assert.equal(r.correct, 6);
  assert.deepEqual(r.misses, ["十一月那波活动的转化", "老客回购的情况", "年中大促的投放效果"]);
  assert.deepEqual(keywordOntologyPick(CATALOG, "年中大促的投放效果"), { kind: "one", slug: "d11" }, "选错比不选更糟");
});

test("本体选择：分类器结果拿不准时退回关键词，组合决定不比关键词差", async () => {
  // 脚本：前 6 条照标注答（高置信），后 3 条有 2 条答对、1 条拿不准
  const scripted: Record<string, Record<string, number>> = {
    "十一月那波活动的转化": { d11: 0.8, s618: 0.1, [NO_ONTOLOGY]: 0.1 },
    "老客回购的情况": { member: 0.9, [NO_ONTOLOGY]: 0.1 },
    "年中大促的投放效果": { d11: 0.5, s618: 0.45, [NO_ONTOLOGY]: 0.05 },
  };
  const { models } = fauxModels((ctx) => {
    const m = ctx.state.message as string;
    const c = ONTOLOGY_CASES.find((x) => x.input === m)!;
    const exp = c.expect;
    const probs =
      scripted[m] ??
      (exp.kind === "one" ? { [exp.slug]: 0.9, [NO_ONTOLOGY]: 0.1 } : exp.kind === "none" ? { [NO_ONTOLOGY]: 0.95, d11: 0.05 } : { d11: 0.45, s618: 0.45, [NO_ONTOLOGY]: 0.1 });
    return { ontology: choice(probs) };
  });
  const scen = CATALOG.filter((e) => e.layer === "scenario");
  const decided: Record<string, OntologyPick> = {};
  for (const c of ONTOLOGY_CASES) {
    const { result } = await classifyWithBudget(models.classify.bind(models), FAUX_MODEL, ontologyPickContext(c.input, scen));
    decided[c.input] = readOntologyPick(result) ?? keywordOntologyPick(CATALOG, c.input);
  }
  const r = accuracy(ONTOLOGY_CASES, (m) => decided[m], samePick);
  assert.equal(r.correct, 8);
  assert.deepEqual(decided["年中大促的投放效果"], { kind: "ask", slugs: ["d11", "s618"] }, "两个都可能：让用户选，而不是选错");
});

// ---------------------------------------------------------------- 3. 资产提示重排

test("资产重排：每个候选一个 bool；按概率排、去掉 < 0.5；任一题缺答退回 null", () => {
  const hints = [
    { id: "a1", kind: "table", name: "10 月投放表" },
    { id: "a2", kind: "doc", name: "投放复盘模板", description: "季度复盘用" },
    { id: "a3", kind: "table", name: "会员名单" },
  ];
  const ctx = assetRerankContext("10 月投放花了多少", hints);
  assert.deepEqual(Object.keys(ctx.questions), ["a0", "a1", "a2"]);
  assert.equal(ctx.questions.a1.type, "bool");
  const res = (answers: any): ClassifierResult => ({ api: "x", provider: "x", model: "x", answers, stopReason: "stop", timestamp: 0 });
  const b = (p: number) => ({ type: "bool", probability: p });
  assert.deepEqual(readAssetRerank(res({ a0: b(0.6), a1: b(0.9), a2: b(0.1) }), hints), ["a2", "a1"]);
  assert.equal(readAssetRerank(res({ a0: b(0.6), a1: b(0.9) }), hints), null);
});

// ---------------------------------------------------------------- 预算

test("预算：分类器不按时返回 → 300ms 左右放弃、result = null；不重试", async () => {
  let attempts = 0;
  let retries: number | undefined;
  const slow = fauxModels(
    (_ctx, options) =>
      new Promise((resolve) => {
        attempts++;
        retries = options?.maxRetries;
        setTimeout(() => resolve({ build: choice({ none: 1 }) }), 2000).unref();
      }),
  );
  const r = await classifyWithBudget(slow.models.classify.bind(slow.models), FAUX_MODEL, buildIntentContext("你好"), { budgetMs: 300 });
  assert.equal(r.result, null);
  assert.equal(r.reason, "timeout");
  assert.ok(r.durationMs >= 280 && r.durationMs < 600, `用时 ${r.durationMs}`);
  assert.equal(attempts, 1);
  assert.equal(retries, 0);
});

// ---------------------------------------------------------------- 上游适配器与成本

test("openai-decisions 适配器（脚本化 fetch）：choice / predicate 的线上形状，用量按目录价折积分", async () => {
  const luna = getBuiltinClassifierModel("openai", "gpt-6-luna");
  const sent: any[] = [];
  const fetch = (async (url: string, init: any) => {
    sent.push({ url: String(url), body: JSON.parse(init.body) });
    return new Response(
      JSON.stringify({
        answers: [
          { name: "a0", type: "predicate", probability: 0.82 },
          { name: "a1", type: "predicate", probability: 0.12 },
        ],
        usage: { input_tokens: 180 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof globalThis.fetch;
  const hints = [
    { id: "x", kind: "table", name: "10 月投放表" },
    { id: "y", kind: "doc", name: "会员名单" },
  ];
  const { result, durationMs } = await classifyWithBudget(decisionsClassify, luna, assetRerankContext("10 月投放花了多少", hints), { options: { apiKey: "test", fetch } });
  assert.ok(durationMs >= 0);
  assert.equal(sent[0].url, "https://api.openai.com/v1/decisions");
  assert.equal(sent[0].body.model, "gpt-6-luna");
  assert.equal(typeof sent[0].body.input, "string", "状态以 JSON 文本发送");
  assert.equal(sent[0].body.questions[0].type, "predicate");
  assert.match(sent[0].body.questions[0].instructions, /True means: Relevant/);
  assert.deepEqual(readAssetRerank(result, hints), ["x"]);
  // 180 tokens × $0.1 / 百万 = $0.000018 → × 1.3 ÷ $0.005 = 0.00468 积分
  assert.ok(Math.abs(classifierCredits(result!.usage) - 0.00468) < 1e-9);
});

test("成本估算：三个用途在 Luna / Jev 上的单次积分，对照 0.05 积分门槛", () => {
  const luna = getBuiltinClassifierModel("openai", "gpt-6-luna");
  const jev = getBuiltinClassifierModel("openrouter", "typesafe/jev-1.13");
  const msg = "帮我看看上次大促各渠道的 ROI，和 618 比一下哪个渠道更划算";
  const scen = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ slug: `scene${i}`, title: `场景 ${i} 投放分析`, description: "按渠道看投放花费、转化与 ROI 的场景本体，覆盖活动期与日常", triggers: ["投放", "ROI", `活动${i}`] }));
  const hints = Array.from({ length: 10 }, (_, i) => ({ id: `a${i}`, kind: "table", name: `2026 年 ${i + 1} 月投放明细表`, description: "各渠道每日花费与转化" }));
  const cost = {
    build: [estimateCredits(luna, buildIntentContext(msg)), estimateCredits(jev, buildIntentContext(msg))],
    ontology8: [estimateCredits(luna, ontologyPickContext(msg, scen(8))), estimateCredits(jev, ontologyPickContext(msg, scen(8)))],
    ontology40: [estimateCredits(luna, ontologyPickContext(msg, scen(40))), estimateCredits(jev, ontologyPickContext(msg, scen(40)))],
    assets10: [estimateCredits(luna, assetRerankContext(msg, hints)), estimateCredits(jev, assetRerankContext(msg, hints))],
  };
  // 记下数字（写进计划「R9 结论」），并守住门槛
  console.log("R9 估算积分 [Luna, Jev]:", JSON.stringify(cost, (_k, v) => (typeof v === "number" ? Number(v.toFixed(4)) : v)));
  for (const [k, [l, j]] of Object.entries(cost)) {
    assert.ok(j < INTENT_MAX_CREDITS, `${k} 在 Jev 上应低于门槛`);
    if (k !== "ontology40") assert.ok(l < INTENT_MAX_CREDITS, `${k} 在 Luna 上应低于门槛`);
  }
});
