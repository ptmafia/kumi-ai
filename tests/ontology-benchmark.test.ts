// 基准问题评估集与发布门槛（计划 M2-6，设计 §3.2 / §9 Q11、Q17）：
// - 可答性：类型 / 指标在不在、能不能算；「同意存储后可答」（标了 needsStored，或指标只差存储同意）不计入分母；
// - ensureBenchmarkSet：建「{本体名} · 基准问题」评估集，settings.benchmarkSetId 指向它，幂等；
// - 发布门槛：公共本体 75% 时发布被拦并列出没过的题（业务话 + 下一步）；场景 75% 时只提醒；没有基准问题时提醒下一步；
// - 跑一遍（脚本化模型）：评估任务带 ontology 配置，跑在草稿上——系统提示词只有规则和 <ontology>（含草稿才有的指标），
//   工具只有本体读工具与 show_card / ask_user；「同意存储后可答」的题不跑；期望数值确定性判分。三库都跑。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { addFakeIntegrations, dtcCore, promoScenario } from "./helpers/ontology-live.ts";
import { startFakePlatforms } from "./helpers/fake-ad-platforms.ts";
import { answerability } from "../shared/ontology/answerability.ts";
import { expectedMetricsScore, observeUi } from "../shared/eval-ui.ts";

await setupTestDb("ontology-benchmark");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const model = await startScriptedModel();
const app = await startApp();
const fake = await startFakePlatforms();
const evals = await import("../server/evals/service");
const { fakeCompleter } = await import("../server/evals/deepeval");
evals._setCompleterForTests(async () => fakeCompleter);
const stopRunner = evals.startEvalRunner();
const bench = await import("../server/ontology/benchmark.ts");
after(async () => {
  stopRunner();
  evals._setCompleterForTests(undefined);
  bench.setBenchmarkAgentResolver(null);
  await stopInflightRuns();
  await app.close();
  await model.close();
  await fake.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships } = await import("../server/db/entities.ts");
const { saveDraft, getOntology, createScenario } = await import("../server/ontology/defs.ts");
const { publish, publishCheck } = await import("../server/ontology/publish.ts");
const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" });
const ctx = { workspaceId: ws, userId: ownerRow!.userId, role: "owner" as const };
await addFakeIntegrations(ctx, fake);

const q = (input: string, metrics: string[], o: Record<string, unknown> = {}) => ({ input, ontologyRefs: { types: [], metrics }, ...o });
/** 3 道能答 + 1 道缺指标 + 1 道只差存储同意（roas 是自有口径）+ 1 道标了同意存储后可答 → 3 / 4 = 75% */
const SEVENTY_FIVE = [
  q("双 11 各渠道 ROAS（平台口径）", ["platform_roas"]),
  q("上周各平台花了多少钱", ["spend"]),
  q("这个月订单数", ["orders"]),
  q("上个月的获客成本", ["cac"]),
  q("各渠道 ROAS（自有口径）", ["roas"]),
  q("新客 90 天的生命周期价值", [], { needsStored: true }),
];

test("可答性：缺的指标写成业务话、给回到第几步；自有口径 ROAS 与标了 needsStored 的不计入分母", async () => {
  const { checkAnswerability } = bench;
  const cases = SEVENTY_FIVE.map((c, i) => ({ id: `c${i}`, ...c }));
  const r = checkAnswerability(dtcCore(), { layer: "core", slug: "core", core: null }, cases);
  assert.equal(r.answerable, 3);
  assert.equal(r.total, 4);
  assert.equal(r.excluded, 2);
  assert.equal(r.rate, 0.75);
  const bad = r.cases.find((c) => c.status === "unanswerable")!;
  assert.equal(bad.step, 6);
  assert.equal(bad.reasons[0].message, "「{question}」答不了：还没有「{name}」这个指标");
  assert.deepEqual(bad.reasons[0].params, { question: "上个月的获客成本", name: "cac" });
  // 没写要用什么：答不了，回到第 8 步
  const none = answerability(dtcCore(), { layer: "core", slug: "core" }, [{ id: "x", input: "随便问问" }], {});
  assert.equal(none.cases[0].step, 8);
  assert.equal(none.rate, 0);
  // 都是同意存储后可答：分母 0，可答率 null
  assert.equal(answerability(dtcCore(), { layer: "core", slug: "core" }, [{ id: "y", input: "LTV", needsStored: true }], {}).rate, null);
});

test("ensureBenchmarkSet：建「公共本体 · 基准问题」评估集并记进设置；再调一次还是它", async () => {
  const cur = await getOntology(ctx, "core");
  await saveDraft(ctx, "core", { definition: dtcCore(), expectedDraftHash: cur.data.draftHash });
  const setId = await bench.ensureBenchmarkSet(ctx, "core");
  const again = await bench.ensureBenchmarkSet(ctx, "core");
  assert.equal(again, setId);
  const o = await getOntology(ctx, "core");
  assert.equal(o.data.settings.benchmarkSetId, setId);
  const set = await app.request(`/evals/sets/${setId}`);
  assert.equal(set.status, 200);
  assert.equal(set.body.name, "公共本体 · 基准问题");
});

test("发布门槛：没有基准问题时提醒下一步；公共本体 75% 时拦住并列出没过的题；补上后可以发布", async () => {
  const empty = await publishCheck(ctx, "core");
  assert.ok(empty.warnings.some((w) => w.code === "benchmark_none" && /让 Kumi 写 10–20 道/.test(w.message)));
  const put = await app.request("/ontology/core/benchmark", "PUT", { cases: SEVENTY_FIVE });
  assert.equal(put.status, 200, put.text);
  assert.equal(put.body.count, 6);
  const check = await publishCheck(ctx, "core");
  assert.equal(check.ok, false);
  const head = check.problems.find((p) => p.code === "benchmark_gate")!;
  assert.ok(head, JSON.stringify(check.problems));
  assert.deepEqual(head.params, { answerable: 3, total: 4, rate: "75%", gate: "80%" });
  assert.match(head.message, /下一步/);
  const cases = check.problems.filter((p) => p.code === "benchmark_case");
  assert.equal(cases.length, 1);
  assert.equal(cases[0].params!.question, "上个月的获客成本");
  assert.ok(check.warnings.some((w) => w.code === "benchmark_excluded" && w.params?.n === 2));
  const r = await app.request("/ontology/core/publish", "POST", { expectedDraftHash: check.draftHash });
  assert.equal(r.status, 409);
  assert.equal(r.body.code, "publish_blocked");
  // 接口：草稿的可答率
  const st = await app.request("/ontology/core/benchmark?draft=1");
  assert.equal(st.status, 200, st.text);
  assert.equal(st.body.answerability.rate, 0.75);
  assert.equal(st.body.questions.length, 6);
  // 删掉答不了的题 → 3 / 3，可以发布
  await app.request("/ontology/core/benchmark", "PUT", { cases: SEVENTY_FIVE.filter((c) => c.input !== "上个月的获客成本") });
  const ok = await publishCheck(ctx, "core");
  assert.equal(ok.ok, true, JSON.stringify(ok.problems));
  await publish(ctx, "core");
});

test("场景 75% 时只提醒，可以发布", async () => {
  const def = promoScenario();
  const a = await createScenario(ctx, { name: "大促复盘", slug: "promo", uses: def.uses });
  const cur = await getOntology(ctx, a.id);
  await saveDraft(ctx, a.id, { definition: def, expectedDraftHash: cur.data.draftHash });
  const put = await app.request(`/ontology/${a.id}/benchmark`, "PUT", { cases: [q("双 11 ROAS", ["platform_roas"]), q("双 11 花费", ["spend"]), q("双 11 订单", ["orders"]), q("双 11 拒付", ["chargebacks"])] });
  assert.equal(put.status, 200, put.text);
  const check = await publishCheck(ctx, a.id);
  assert.equal(check.ok, true, JSON.stringify(check.problems));
  const w = check.warnings.find((x) => x.code === "benchmark_gate")!;
  assert.ok(w);
  assert.equal(w.severity, "warn");
  assert.match(w.message, /可以照样发布/);
  assert.ok(check.warnings.some((x) => x.code === "benchmark_case" && x.params?.name === "chargebacks"));
  const set = await app.request(`/evals/sets/${(await getOntology(ctx, a.id)).data.settings.benchmarkSetId}`);
  assert.equal(set.body.name, "大促复盘 · 基准问题");
  await publish(ctx, a.id);
});

test("期望数值：compute_metric 算出的数在容差内才算对（确定性）", () => {
  const msgs = [
    { role: "toolResult", data: { toolName: "compute_metric", content: [{ type: "text", text: "[step:c1] " + JSON.stringify({ metric: { name: "spend", title: "花费" }, total: { value: 1000 }, rows: [{ value: 600 }, { value: 400 }] }) }] } },
  ];
  const ui = observeUi(msgs, { preview: false });
  assert.deepEqual(ui.metricValues, [{ name: "spend", numbers: [600, 400, 1000], title: "花费" }]);
  assert.deepEqual(expectedMetricsScore([{ metric: "spend", value: 1010, period: "上周" }], ui), { score: 1, matched: 1, wanted: 1 });
  assert.deepEqual(expectedMetricsScore([{ metric: "core.spend", value: 1100 }, { metric: "spend", value: 600, tolerance: 0 }], ui), { score: 0.5, matched: 1, wanted: 2 });
  assert.equal(expectedMetricsScore(undefined, ui), null);
});

test("跑一遍基准问题：跑在草稿上，只有本体读工具，提示词只有规则与 <ontology>；同意存储后可答的不跑；期望数值判分", async () => {
  const provider = (await app.request("/resources", "POST", { kind: "provider", name: "Scripted", data: { protocol: "openai", baseUrl: model.base, model: "bench-model", contextWindow: 32000, maxRetries: 0 }, secret: "k" })).body;
  const agent = (await app.request("/resources", "POST", { kind: "agent", name: "构建助手（测试）", data: { prompt: "AGENT_OWN_PROMPT", providerId: provider.id, model: "bench-model", memoryEnabled: false, status: "draft", timeoutSeconds: 60 } })).body;
  bench.setBenchmarkAgentResolver(async () => agent.id);
  // 草稿里加一个还没发布的指标：评估的 <ontology> 里要看得到它
  const cur = await getOntology(ctx, "core");
  const def = dtcCore();
  def.metrics.push({ name: "draft_only_aov", title: "草稿里的客单价", description: "订单金额 ÷ 订单数", type: "ratio", numerator: "net_sales", denominator: "orders", dimensions: ["date"], grains: ["day"], timezone: "Asia/Shanghai", perspective: "ours", format: "currency" } as never);
  await saveDraft(ctx, "core", { definition: def, expectedDraftHash: cur.data.draftHash });
  await app.request("/ontology/core/benchmark", "PUT", {
    cases: [q("上周花了多少钱", ["spend"], { expectedMetrics: [{ metric: "spend", period: "上周", value: 1000 }] }), q("LTV", [], { needsStored: true })],
  });
  const seen: { system: string; tools: string[] }[] = [];
  model.setScript("bench-model", (i: ScriptInput) => {
    seen.push({ system: i.system, tools: i.tools });
    return { text: "上周花费 1,000 元（平台口径）。" };
  });
  const r = await app.request("/ontology/core/benchmark/run", "POST", { draft: true });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.answerability.total, 1);
  await evals._drainEvals(60_000);
  const run = (await app.request(`/evals/runs/${r.body.evalRunId}`)).body;
  assert.equal(run.status, "completed");
  assert.equal(run.config.ontology.draft, true);
  assert.equal(run.results.length, 1, "同意存储后可答的题不跑");
  const res = run.results[0];
  assert.equal(res.status, "done", res.error ?? "");
  const em = res.scores.find((m: any) => m.id === "expected_metrics");
  assert.equal(em.score, 0, "没调 compute_metric：期望数值没对上");
  assert.deepEqual(em.facts, { matched: 0, wanted: 1 });
  assert.ok(seen.length >= 1);
  const s = seen[0];
  assert.match(s.system, /基准问题/);
  assert.match(s.system, /草稿里的客单价/);
  assert.doesNotMatch(s.system, /AGENT_OWN_PROMPT/);
  assert.ok(s.tools.length > 0);
  for (const t of s.tools) assert.ok(["describe_ontology", "resolve_entity", "query_objects", "compute_metric", "show_card", "ask_user"].includes(t), `多出的工具 ${t}`);
  // 最近一次运行写进状态
  const st = await app.request("/ontology/core/benchmark?draft=1");
  assert.equal(st.body.lastRun.id, r.body.evalRunId);
  assert.equal(st.body.lastRun.draft, true);
});

test("跑基准问题用 Kumi（单一主助手 S1-4）：不建本体构建助手，评估运行的 Agent 是工作空间的 Kumi", async () => {
  bench.setBenchmarkAgentResolver(null);
  const r = await app.request("/ontology/core/benchmark/run", "POST", { draft: true });
  assert.equal(r.status, 201, r.text);
  const { Workspaces } = await import("../server/db/entities.ts");
  const w = await repo(Workspaces).findOneBy({ id: ctx.workspaceId });
  const settings = JSON.parse(w!.settings || "{}");
  assert.equal(settings.ontologyBuilder?.agentId, undefined, "不再为跑基准问题建本体构建助手");
  const run = (await app.request(`/evals/runs/${r.body.evalRunId}`)).body;
  assert.equal(run.agentId, settings.assistant?.agentId, "评估运行用的是 Kumi");
  await evals._drainEvals(60_000);
});

test("本体构建助手的工具：save_benchmark_questions 写基准问题、run_ontology_checks 给检查条目与卡片（缺什么、回到第几步）；没开本体构建的 Agent 没有这两个工具", async () => {
  const provider = (await app.request("/resources", "POST", { kind: "provider", name: "Scripted2", data: { protocol: "openai", baseUrl: model.base, model: "check-model", contextWindow: 32000, maxRetries: 0 }, secret: "k" })).body;
  const mk = async (name: string, over: Record<string, unknown>) => (await app.request("/resources", "POST", { kind: "agent", name, data: { prompt: "p", providerId: provider.id, model: "check-model", memoryEnabled: false, status: "draft", ...over } })).body;
  const builder = await mk("构建", { ontologyCreator: true });
  const plain = await mk("普通", {});
  const results: string[] = [];
  let tools: string[] = [];
  model.setScript("check-model", (i: ScriptInput) => {
    tools = i.tools;
    const n = i.toolResults.length;
    if (!i.tools.includes("save_benchmark_questions")) return { text: "没有这个工具" };
    if (n === 0) return { calls: [{ id: "call_save", name: "save_benchmark_questions", args: { questions: [{ input: "上周花了多少钱", metrics: ["spend"] }, { input: "上个月的获客成本", metrics: ["cac"] }, { input: "LTV", needsStored: true }] } }] };
    if (n === 1) return { calls: [{ id: "call_check", name: "run_ontology_checks", args: {} }] };
    results.push(...i.toolResults.map((r) => r.content));
    return { text: "检查完了" };
  });
  const run = async (agentId: string) => {
    const s = await app.request("/sessions", "POST", { agentId });
    const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "写基准问题并检查" });
    return app.waitRun(r.body.runId);
  };
  const done = await run(builder.id);
  assert.equal(done.status, "completed");
  const strip = (x: string) => JSON.parse(x.replace(/^\s*\[step:[^\]]+\]\s*/, ""));
  const saved = strip(results[0]);
  assert.equal(saved.count, 3);
  assert.equal(saved.removedDuplicates, 0);
  assert.equal(saved.note, "保存了 3 道基准问题");
  assert.ok(((await evals.getEvalSet(ctx, saved.setId)).data.cases as { origin?: string }[]).every((c) => c.origin === "generated"), "构建助手写的题记 generated");
  assert.deepEqual([saved.answerability.answerable, saved.answerability.total, saved.answerability.excluded], [1, 2, 1]);
  const checks = strip(results[1]);
  assert.equal(checks.card.type, "checklist");
  assert.equal(checks.benchmark.rate, 0.5);
  const bad = checks.items.find((x: any) => /获客成本/.test(x.text));
  assert.ok(bad, JSON.stringify(checks.items));
  assert.equal(bad.detail, "回到第 6 步：定口径");
  assert.ok(checks.items.some((x: any) => x.id === "benchmark" && /1 \/ 2/.test(x.text) && /至少 80%/.test(x.detail)));
  await run(plain.id);
  assert.ok(!tools.includes("run_ontology_checks") && !tools.includes("save_benchmark_questions"));
});

test("答不了的原因写业务名称（类型标题 + 一句说明），不写技术名；只是平台没接入的题「接入 X 后可答」、不计入分母", async () => {
  const { checkAnswerability } = bench;
  const def = dtcCore();
  def.types = def.types.filter((t) => t.name !== "session_daily" && t.name !== "marketing_initiative");
  def.links = def.links.filter((l) => l.from !== "marketing_initiative" && l.to !== "marketing_initiative");
  const cases = [
    { id: "a", input: "上周的访问从哪来", ontologyRefs: { types: ["channel_visit_daily"], metrics: [] } },
    { id: "b", input: "双 11 各渠道 ROAS", ontologyRefs: { types: ["marketing_initiative"], metrics: ["platform_roas"] } },
    { id: "c", input: "上周花了多少钱", ontologyRefs: { types: [], metrics: ["spend"] } },
  ];
  const r = checkAnswerability(def, { layer: "core", slug: "core", core: null }, cases);
  const a = r.cases.find((c) => c.caseId === "a")!;
  assert.equal(a.status, "needs_platform");
  // 模板的网站分析是 Ptengine（2026-10-16 起取代 GA4）
  assert.deepEqual(a.platforms, ["Ptengine"]);
  assert.deepEqual(r.byPlatform, [{ platform: "Ptengine", n: 1 }]);
  assert.equal(r.awaitingPlatform, 1);
  assert.equal(r.total, 2);
  const b = r.cases.find((c) => c.caseId === "b")!;
  assert.equal(b.status, "unanswerable");
  const p = b.reasons[0].params;
  assert.notEqual(p.name, "marketing_initiative");
  assert.match(String(p.name), /营销活动/);
  assert.ok(String(p.description ?? "").length > 0);
  assert.doesNotMatch(JSON.stringify(r.cases.flatMap((c) => c.reasons)), /channel_visit_daily|marketing_initiative/);
  // 纯函数：不给提示时退回名字
  const plain = answerability(def, { layer: "core", slug: "core" }, [cases[0]], {});
  assert.deepEqual(plain.cases[0].reasons[0].params, { question: "上周的访问从哪来", name: "channel_visit_daily" });
});

test("保存基准问题（P1 E5）：同键去重并报「去掉了几道重复的」；没写来源的按调用方记（构建助手 generated），同 id 的题保留原来源；评估集里改了题目或期望值记 user", async () => {
  const saved = await bench.saveBenchmarkQuestions(ctx, "core", [q("上周花了多少钱", ["spend"]), q("上周花了多少钱？", ["spend"]), q("这个月订单数", ["orders"])], "zh", { origin: "generated" });
  assert.equal(saved.count, 2);
  assert.equal(saved.removedDuplicates, 1);
  assert.deepEqual(saved.dropped, []);
  const set = async () => (await evals.getEvalSet(ctx, saved.setId)).data.cases as { id: string; input: string; origin?: string; expectedOutput?: string }[];
  let cases = await set();
  assert.deepEqual(cases.map((c) => [c.input, c.origin]), [["上周花了多少钱", "generated"], ["这个月订单数", "generated"]]);
  // 评估集界面按条改：题目变了 → user；只改标签不算
  const [spend, orders] = cases;
  await app.request(`/evals/sets/${saved.setId}/cases/${orders.id}`, "PATCH", { tags: ["常用"] });
  await app.request(`/evals/sets/${saved.setId}/cases/${spend.id}`, "PATCH", { input: "上周各平台一共花了多少钱" });
  cases = await set();
  assert.equal(cases.find((c) => c.id === orders.id)!.origin, "generated");
  assert.equal(cases.find((c) => c.id === spend.id)!.origin, "user");
  await app.request(`/evals/sets/${saved.setId}/cases/${orders.id}`, "PATCH", { expectedOutput: "120 单" });
  assert.equal((await set()).find((c) => c.id === orders.id)!.origin, "user");
  // 构建助手整份重写：带回原 id 的题保留 user；和人写的题重复的生成题被去掉（人写的赢，哪怕写在后面）
  const again = await bench.saveBenchmarkQuestions(
    ctx,
    "core",
    [q("上周各平台一共花了多少钱。", ["spend"]), { id: spend.id, ...q("上周各平台一共花了多少钱", ["spend"]) }, { id: orders.id, ...q("这个月订单数", ["orders"]) }],
    "zh",
    { origin: "generated" },
  );
  assert.equal(again.count, 2);
  assert.equal(again.removedDuplicates, 1);
  cases = await set();
  assert.deepEqual(cases.map((c) => [c.id, c.origin]), [[spend.id, "user"], [orders.id, "user"]]);
});

test("保存基准问题（P1 E5）：超过 30 道时按话题轮流挑 30 道，没进的题写进 dropped", async () => {
  const many = [
    ...Array.from({ length: 20 }, (_, i) => q(`第 ${i + 1} 周花了多少钱`, ["spend"])),
    ...Array.from({ length: 10 }, (_, i) => q(`第 ${i + 1} 周的订单数`, ["orders"])),
    ...Array.from({ length: 5 }, (_, i) => q(`第 ${i + 1} 周的 ROAS`, ["platform_roas"])),
  ];
  const saved = await bench.saveBenchmarkQuestions(ctx, "core", many, "zh", { origin: "generated" });
  assert.equal(saved.count, 30);
  assert.equal(saved.dropped.length, 5);
  assert.ok(saved.dropped.every((x) => /花了多少钱/.test(x)), JSON.stringify(saved.dropped));
  const cases = (await evals.getEvalSet(ctx, saved.setId)).data.cases as { ontologyRefs?: { metrics: string[] } }[];
  const per = (m: string) => cases.filter((c) => c.ontologyRefs?.metrics.includes(m)).length;
  assert.deepEqual([per("spend"), per("orders"), per("platform_roas")], [15, 10, 5]);
});
