// 变更前后对比（本体 P1 E2，设计 §12.2）：脚本化模型 + 假平台 + 测试时钟，三库都跑。
// - 保存口径 / 动作变更 → 草稿 build.compare 记 waiting，60 秒后才开始（期间再改重新计时）；
// - 到点：两个评估任务（草稿 / 已发布）只跑受影响的题；评估里动作是记录模式（不写对象、不调集成），expected_action 判分；
// - 跑完：逐题判定写回（动作题草稿准备了别的对象 = 严重退步；没有期望值的题匿名 A/B 裁判，裁判看不到版本信息），审计 ontology.compare；
// - 发布门槛：有严重退步拦公共本体发布；改好后重比，没有严重退步、变好 > 退步可以发布；还在比较时拦（compare_pending）；
// - 跑的过程中草稿又变了：结果作废，按新草稿再来一次；
// - 接口 GET / POST /ontology/core/compare；变更清单带这一行。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { addFakeIntegrations, publishDtcCore } from "./helpers/ontology-live.ts";
import { startFakePlatforms } from "./helpers/fake-ad-platforms.ts";

await setupTestDb("ontology-compare");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const model = await startScriptedModel();
const app = await startApp();
const fake = await startFakePlatforms();
const evals = await import("../server/evals/service");
const { fakeCompleter } = await import("../server/evals/deepeval");
/** 裁判的提示词（检查里面没有版本信息） */
const judgePrompts: string[] = [];
evals._setCompleterForTests(async () => async (prompt: string, schema: unknown) => {
  if (prompt.startsWith("Two assistants answered")) {
    judgePrompts.push(prompt);
    // 总是选写了「按口径」的那个回答（与位置无关）
    const a = prompt.indexOf("### Response A");
    const b = prompt.indexOf("### Response B");
    const good = prompt.indexOf("按口径");
    const w = good < 0 ? "tie" : good > a && good < b ? "A" : "B";
    return JSON.stringify({ criteria: { answers_question: w, self_consistent: w, verifiable: w, covers_key_dimensions: w }, winner: w, reason: "x" });
  }
  return fakeCompleter(prompt, schema);
});
const stopRunner = evals.startEvalRunner();
const bench = await import("../server/ontology/benchmark.ts");
const scheduler = await import("../server/engine/scheduler.ts");
let T = Date.parse("2026-10-11T02:00:00Z");
scheduler._setSchedulerClock(() => T);
after(async () => {
  stopRunner();
  scheduler._setSchedulerClock(undefined);
  evals._setCompleterForTests(undefined);
  bench.setBenchmarkAgentResolver(null);
  await stopInflightRuns();
  await app.close();
  await model.close();
  await fake.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships, Audit, EvalRuns, OntoObjectVersions } = await import("../server/db/entities.ts");
const { getOntology } = await import("../server/ontology/defs.ts");
const { publish, publishCheck } = await import("../server/ontology/publish.ts");
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { insertObject } = await import("../server/ontology/objects.ts");
const { COMPARE_JOB } = await import("../server/ontology/compare.ts");
const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" });
const ctx = { workspaceId: ws, userId: ownerRow!.userId, role: "owner" as const };
await addFakeIntegrations(ctx, fake);

// 已发布：营销活动上一个内部动作「清空预算」（预算是空的不能清）
const coreId = await publishDtcCore(ctx, (def) => {
  def.actions = [
    { name: "clear_budget", title: "清空预算", on: "marketing_initiative", kind: "internal", op: "update", parameters: { type: "object", properties: {} }, preconditions: ["budget != null"], effects: [{ set: { budget: "null" } }] },
  ] as never;
});
const rt = await loadRuntime(ctx, { ids: [coreId] });
const { object: d11 } = await insertObject(ctx, rt, "marketing_initiative", { code: "d11", name: "双 11", budget: 5000 });
const { object: spring } = await insertObject(ctx, rt, "marketing_initiative", { code: "spring", name: "春季拉新 A" });

// 基准题：一道口径题（没有期望值，裁判比）、一道动作题（期望动作）、一道不受影响的题
await bench.saveBenchmarkQuestions(ctx, "core", [
  { id: "q_roas", input: "双 11 各渠道 ROAS 怎么样", ontologyRefs: { types: [], metrics: ["platform_roas"] } },
  { id: "q_clear", input: "把双 11 的预算清空", ontologyRefs: { types: ["marketing_initiative"], metrics: [] }, expectedAction: { action: "clear_budget", object: "双 11" } },
  { id: "q_orders", input: "这个月订单数", ontologyRefs: { types: [], metrics: ["orders"] } },
]);
const provider = (await app.request("/resources", "POST", { kind: "provider", name: "Scripted", data: { protocol: "openai", baseUrl: model.base, model: "cmp-model", contextWindow: 32000, maxRetries: 0 }, secret: "k" })).body;
const agent = (await app.request("/resources", "POST", { kind: "agent", name: "构建助手（测试）", data: { prompt: "p", providerId: provider.id, model: "cmp-model", memoryEnabled: false, status: "draft", timeoutSeconds: 60 } })).body;
bench.setBenchmarkAgentResolver(async () => agent.id);

/**
 * 脚本：草稿的 <ontology> 里 ROAS 的说明带 DRAFT_MARK。
 * - ROAS 题：草稿写「按口径」（裁判更喜欢），已发布写「大概」；
 * - 动作题：已发布准备「双 11」；草稿在 WRONG_OBJECT 模式下准备「春季拉新 A」（被前置条件拦下 = 严重退步），否则「双 11」。
 */
let wrongObject = true;
const seen: { draft: boolean; tools: string[]; input: string }[] = [];
model.setScript("cmp-model", (i: ScriptInput) => {
  const draft = i.system.includes("DRAFT_MARK");
  if (i.toolResults.length === 0) seen.push({ draft, tools: i.tools, input: i.lastUser });
  if (/ROAS/.test(i.lastUser)) return { text: draft ? "双 11 ROAS 是 3.2（按口径算）" : "双 11 ROAS 大概 4" };
  if (/预算清空/.test(i.lastUser)) {
    if (i.toolResults.length === 0) {
      const oid = draft && wrongObject ? spring._oid : d11._oid;
      return { calls: [{ id: "c_act", name: "onto_clear_budget", args: { object: oid } }] };
    }
    return { text: "已准备清空预算" };
  }
  return { text: "这个月 120 单" };
});

const T0 = T;
const record = async () => (await getOntology(ctx, "core")).data.draft.build?.compare;
const tick = async (at: number) => {
  T = at;
  return scheduler._tickSchedulerOnce(at);
};
const runsOf = async () => repo(EvalRuns).find({ where: { workspaceId: ws }, order: { createdAt: "ASC" } });

/** 改 ROAS 口径（说明里带标记，口径签名也变了）与动作的前置条件 */
async function changeDraft(extraPrecondition: string) {
  const cur = await getOntology(ctx, "core");
  const def = structuredClone(cur.data.draft);
  const roas = def.metrics.find((m: any) => m.name === "platform_roas");
  roas.description = "DRAFT_MARK 平台自报的转化价值 ÷ 花费";
  roas.numerator = "conversion_value";
  roas.dimensions = ["platform", "campaign", "date"];
  def.actions[0].preconditions = ["budget != null", extraPrecondition];
  const r = await app.request("/ontology/core/draft", "PUT", { definition: def, expectedDraftHash: cur.data.draftHash });
  assert.equal(r.status, 200, r.text);
}

test("保存口径 / 动作变更：记 waiting，60 秒后才开始；再改重新计时", async () => {
  await changeDraft("budget > 0");
  let rec = await record();
  assert.equal(rec.status, "waiting");
  assert.equal(rec.startAt, T0 + 60_000);
  assert.deepEqual([...rec.caseIds].sort(), ["q_clear", "q_roas"], "只比受影响的题");
  const job = await scheduler.getJob(ws, COMPARE_JOB, coreId);
  assert.equal(job?.nextRunAt, T0 + 60_000);
  // 30 秒后又改了一次：重新计时
  T = T0 + 30_000;
  await changeDraft("budget > 1");
  rec = await record();
  assert.equal(rec.startAt, T0 + 90_000);
  await tick(T0 + 60_000);
  assert.equal((await runsOf()).length, 0, "还没到点，不跑");
  // 还在比较：公共本体发布被拦
  const check = await publishCheck(ctx, "core");
  assert.ok(check.problems.some((p) => p.code === "compare_pending"), JSON.stringify(check.problems));
  const api = await app.request("/ontology/core/compare");
  assert.equal(api.status, 200);
  assert.equal(api.body.needed, true);
  assert.equal(api.body.line, "前后对比：正在比较…");
  assert.ok(api.body.etaMinutes >= 1);
});

test("到点：两个评估任务只跑受影响的题，动作是记录模式；跑完逐题判定（草稿准备了别的对象 = 严重退步），审计；发布被拦", async () => {
  await tick(T0 + 90_000);
  const runs = await runsOf();
  assert.equal(runs.length, 2);
  const cfg = runs.map((r) => JSON.parse(r.config).ontology);
  assert.deepEqual(cfg.map((c: any) => c.draft).sort(), [false, true]);
  assert.ok(runs.every((r) => r.total === 2), "每个任务两道题");
  let rec = await record();
  assert.equal(rec.status, "running");
  assert.deepEqual(Object.keys(rec.runs).sort(), ["draft", "published"]);
  await evals._drainEvals(120_000);
  // 动作工具在评估里出现、记录模式：对象没被改
  const actionSeen = seen.filter((s) => /预算清空/.test(s.input));
  assert.ok(actionSeen.every((s) => s.tools.includes("onto_clear_budget")), JSON.stringify(actionSeen.map((s) => s.tools)));
  const versions = await repo(OntoObjectVersions).find({ where: { workspaceId: ws, objectId: d11._oid } });
  assert.equal(versions.length, 1, "记录模式不写对象");
  // expected_action 判分：已发布对、草稿错
  const draftRun = runs.find((r) => JSON.parse(r.config).ontology.draft)!;
  const detail = (await app.request(`/evals/runs/${draftRun.id}`)).body;
  const act = detail.results.find((x: any) => x.caseId === "q_clear");
  const ea = act.scores.find((m: any) => m.key === "expected_action");
  assert.equal(ea.score, 0, JSON.stringify(act.scores));
  await tick(T0 + 120_000);
  rec = await record();
  assert.equal(rec.status, "done", JSON.stringify(rec));
  const r = rec.result;
  assert.deepEqual([r.better, r.worse, r.hard], [1, 0, 1], JSON.stringify(r.cases));
  const hard = r.cases.find((c: any) => c.outcome === "hard");
  assert.equal(hard.caseId, "q_clear");
  assert.equal(hard.hard, "wrong_action");
  assert.equal(r.cases.find((c: any) => c.caseId === "q_roas").outcome, "better");
  // 裁判：看不到版本信息，交换顺序问了两次
  assert.equal(judgePrompts.length, 2);
  for (const p of judgePrompts) assert.doesNotMatch(p, /draft|publish|version|草稿|发布|版本|DRAFT_MARK/i);
  // 审计
  const aud = await repo(Audit).findOne({ where: { workspaceId: ws, action: "ontology.compare" } });
  assert.ok(aud);
  assert.equal(JSON.parse(aud!.detail).hard, 1);
  // 定时任务做完删掉
  assert.equal(await scheduler.getJob(ws, COMPARE_JOB, coreId), null);
  // 发布门槛：严重退步拦
  const check = await publishCheck(ctx, "core");
  const p = check.problems.find((x) => x.code === "compare_hard");
  assert.ok(p, JSON.stringify(check.problems));
  assert.match(String(p!.params!.questions), /把双 11 的预算清空/);
  // 接口与变更清单的一行
  const api = await app.request("/ontology/core/compare");
  assert.equal(api.body.line, "前后对比：1 道变好 · 0 道退步 · 1 道严重退步");
  assert.equal(api.body.bad, true);
  assert.equal(api.body.cases.length, 2);
  const en = await app.request("/ontology/core/compare", "GET", undefined, { headers: { "accept-language": "en" } });
  assert.equal(en.body.line, "Before / after: 1 better · 0 worse · 1 regressed");
});

test("改好后重比：跑的过程中草稿又变了就作废重来；没有严重退步、变好 > 退步可以发布", async () => {
  wrongObject = false;
  T = T0 + 200_000;
  await changeDraft("budget > 2");
  const t1 = T;
  // POST = 现在开始（发布对话框发现结果过期时）
  const post = await app.request("/ontology/core/compare", "POST", {});
  assert.equal(post.status, 200, post.text);
  assert.equal((await record()).startAt, t1);
  await tick(t1);
  assert.equal((await record()).status, "running");
  // 跑的过程中又改了：排期不动在跑的那次
  T = t1 + 5_000;
  await changeDraft("budget > 3");
  assert.equal((await record()).status, "running");
  await evals._drainEvals(120_000);
  await tick(t1 + 20_000);
  let rec = await record();
  assert.equal(rec.status, "waiting", "结果作废，按新草稿再排");
  assert.equal(rec.draftHash, (await getOntology(ctx, "core")).data.draftHash);
  await tick(rec.startAt);
  await evals._drainEvals(120_000);
  await tick(rec.startAt + 20_000);
  rec = await record();
  assert.equal(rec.status, "done", JSON.stringify(rec));
  assert.deepEqual([rec.result.better, rec.result.worse, rec.result.hard], [1, 0, 0], JSON.stringify(rec.result.cases));
  const check = await publishCheck(ctx, "core");
  assert.ok(!check.problems.some((x) => x.code.startsWith("compare_")), JSON.stringify(check.problems));
  const changes = await app.request("/ontology/core/changes");
  assert.equal(changes.status, 200);
  assert.equal(changes.body.compare.line, "前后对比：1 道变好 · 0 道退步 · 没有严重退步");
  await publish(ctx, "core");
  // 发布后没有要比较的了
  const api = await app.request("/ontology/core/compare");
  assert.equal(api.body.needed, false);
  assert.equal(api.body.line, "");
});

test("没有受影响的题：只提醒，不拦", async () => {
  // 改新客数的口径：没有题用到它 → none
  const cur = await getOntology(ctx, "core");
  const def = structuredClone(cur.data.draft);
  const m = def.metrics.find((x: any) => x.name === "new_customers");
  m.measure = "returning_customers";
  await app.request("/ontology/core/draft", "PUT", { definition: def, expectedDraftHash: cur.data.draftHash });
  assert.equal((await record()).status, "none");
  const check = await publishCheck(ctx, "core");
  assert.ok(check.warnings.some((w) => w.code === "compare_none"), JSON.stringify(check.warnings));
  assert.ok(!check.problems.some((x) => x.code.startsWith("compare_")));
  const api = await app.request("/ontology/core/compare");
  assert.equal(api.body.line, "前后对比：没有基准题用到这次改动");
});

test("运行身份：别人在比较进行中改了草稿——作废重来的那次记在改的人名下、以他的身份跑，不借原发起人的身份跑别人改的定义", async () => {
  const edAs = await app.addMember("editor", "cmp-ed" as "editor");
  const edId = (await app.request("/bootstrap", "GET", undefined, edAs)).body.user.id as string;
  T += 600_000;
  await changeDraft("budget > 4");
  assert.equal((await app.request("/ontology/core/compare", "POST", {})).status, 200);
  const t1 = T;
  await tick(t1);
  assert.equal((await record()).status, "running");
  assert.equal((await record()).by, ctx.userId);
  // 编辑者改草稿
  T = t1 + 5_000;
  const cur = await getOntology(ctx, "core");
  const def = structuredClone(cur.data.draft);
  def.actions[0].preconditions = ["budget != null", "budget > 5"];
  const r = await app.request("/ontology/core/draft", "PUT", { definition: def, expectedDraftHash: cur.data.draftHash }, edAs);
  assert.equal(r.status, 200, r.text);
  assert.equal((await record()).status, "running", "在跑的那次不动");
  assert.equal((await record()).by, edId, "重来的那次记在改的人名下");
  const before = (await runsOf()).length;
  await evals._drainEvals(120_000);
  await tick(t1 + 20_000);
  const rec = await record();
  assert.equal(rec.status, "waiting");
  assert.equal(rec.by, edId);
  await tick(rec.startAt);
  const fresh = (await runsOf()).slice(before);
  assert.ok(fresh.length >= 2, "重来的两个评估任务");
  for (const x of fresh) assert.equal(x.createdBy, edId, "以改草稿的人的身份跑");
  await evals._drainEvals(120_000);
});
