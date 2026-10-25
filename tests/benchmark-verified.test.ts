// 团队确认答对的真实问题（T 可信与可控，设计 §3）：「答对了，存为基准问题」——
// 新题记 origin history + verified；同一句话已有的只补 verified；撤回分两种；题库满 30 道且是重复话题时说满了；
// 改口径后的前后对比优先挑团队确认过的题，结果逐题标出、摘要行写其中几道。三库都跑。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { coreDef } from "./helpers/ontology-defs.ts";
import { pickDiverse, type BenchmarkCase } from "../shared/ontology/answerability.ts";
import { compareLine, type CompareRecord } from "../shared/ontology/compare.ts";

await setupTestDb("benchmark-verified");
after(teardownTestDb);
await import("../server/assets/hooks");
await import("../server/ontology/benchmark.ts");
const { addResource } = await import("../server/store");
const { addMember } = await import("./helpers/apps.ts");
const { saveDraft, getOntology } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const { verifyBenchmarkQuestion, unverifyBenchmarkQuestion, saveBenchmarkQuestions, storedBenchmarkCases } = await import("../server/ontology/benchmark.ts");

const ws = "ws_bench_verified";
const { ctx: owner } = await seedWorkspace({ workspaceId: ws, userId: "u_bv_owner", name: "BV" });
const viewer = await addMember(ws, "u_bv_viewer", "viewer");
await addResource(owner, "integration", "Meta Ads", { slug: "meta-ads", status: "ready", actions: [{ name: "list_campaigns" }, { name: "get_insights" }] });
await saveDraft(owner, "core", { definition: coreDef(), expectedDraftHash: (await getOntology(owner, "core")).data.draftHash });
await publish(owner, "core");
const cases = async () => (await storedBenchmarkCases(owner, "core")).cases as (BenchmarkCase & { verified?: { by: string; at: number } })[];

test("新题：原话 + 用到的指标，记 origin history + verified（谁、何时）", async () => {
  const r = await verifyBenchmarkQuestion(owner, "core", { input: "上周 Meta 的 ROAS 多少？", metrics: ["platform_roas"] });
  assert.ok("caseId" in r && r.added === true, JSON.stringify(r));
  const c = (await cases()).find((x) => x.id === (r as { caseId: string }).caseId)!;
  assert.equal(c.input, "上周 Meta 的 ROAS 多少？");
  assert.equal(c.origin, "history");
  assert.deepEqual(c.ontologyRefs?.metrics, ["platform_roas"]);
  assert.equal(c.verified?.by, "u_bv_owner");
  assert.ok((c.verified?.at ?? 0) > 0);
});

test("同一句话已经在题库里：只补 verified，不重复加；撤回只去掉标记", async () => {
  await saveBenchmarkQuestions(owner, "core", [...(await cases()), { input: "昨天花了多少", ontologyRefs: { types: [], metrics: ["spend"] } }]);
  const before = (await cases()).length;
  const r = await verifyBenchmarkQuestion(owner, "core", { input: "昨天花了多少？", metrics: ["spend"] });
  assert.ok("caseId" in r && r.added === false);
  assert.equal((await cases()).length, before);
  assert.ok((await cases()).find((x) => x.input === "昨天花了多少")?.verified);
  await unverifyBenchmarkQuestion(owner, "core", { caseId: (r as { caseId: string }).caseId, added: false });
  const c = (await cases()).find((x) => x.input === "昨天花了多少")!;
  assert.equal(c.verified, undefined);
  assert.equal((await cases()).length, before);
});

test("撤回新加的题：删掉这道题", async () => {
  const r = (await verifyBenchmarkQuestion(owner, "core", { input: "这个月花费多少", metrics: ["spend"] })) as { caseId: string; added: boolean };
  assert.equal(r.added, true);
  await unverifyBenchmarkQuestion(owner, "core", r);
  assert.equal((await cases()).some((x) => x.id === r.caseId), false);
});

test("题库满 30 道：不存、不挤掉已有的题，返回 full；已经在题库里的照样能补标记", async () => {
  const filler = Array.from({ length: 30 }, (_, i) => ({ input: `花费问题 ${i}`, ontologyRefs: { types: [], metrics: ["spend"] } }));
  await saveBenchmarkQuestions(owner, "core", filler);
  const r = await verifyBenchmarkQuestion(owner, "core", { input: "又一道花费问题", metrics: ["spend"] });
  assert.deepEqual(r, { full: true });
  assert.equal((await cases()).length, 30);
  assert.ok((await cases()).every((c) => c.input.startsWith("花费问题")), "已有的题一道没少");
  const again = await verifyBenchmarkQuestion(owner, "core", { input: "花费问题 3", metrics: ["spend"] });
  assert.ok("caseId" in again && again.added === false);
});

test("只能查看的人不能存（403）", async () => {
  await assert.rejects(verifyBenchmarkQuestion(viewer, "core", { input: "x", metrics: ["spend"] }), (e: any) => e.status === 403);
});

test("复核 I2：两个人同时点「答对了」，两道题都在（加锁、在锁里重读）", async () => {
  await saveBenchmarkQuestions(owner, "core", [{ input: "基线题", ontologyRefs: { types: [], metrics: ["spend"] } }], "zh");
  const before = (await cases()).length;
  const [a, b] = await Promise.all([
    verifyBenchmarkQuestion(owner, "core", { input: "并发题 A", metrics: ["spend"] }),
    verifyBenchmarkQuestion(owner, "core", { input: "并发题 B", metrics: ["platform_roas"] }),
  ]);
  assert.ok("caseId" in a && "caseId" in b);
  const inputs = (await cases()).map((c) => c.input);
  assert.ok(inputs.includes("并发题 A") && inputs.includes("并发题 B"), inputs.join(" | "));
  assert.equal(inputs.length, before + 2);
});

test("复核 I4：整份写基准题（模型改同一道、补期望值）不冲掉团队确认过；新传进来的 verified 不收（不能伪造署名）", async () => {
  const cur = await cases();
  const a = cur.find((c) => c.input === "并发题 A")!;
  assert.ok(a.verified);
  await saveBenchmarkQuestions(owner, "core", [...cur.filter((c) => c.id !== a.id), { id: a.id, input: a.input, ontologyRefs: { types: [], metrics: ["spend"] }, expectedMetrics: [{ metric: "spend", value: 1 }] }], "zh");
  assert.deepEqual((await cases()).find((c) => c.id === a.id)?.verified, a.verified);
  await saveBenchmarkQuestions(owner, "core", [...(await cases()), { input: "伪造的题", ontologyRefs: { types: [], metrics: ["spend"] }, verified: { by: "someone", at: 1 } } as never], "zh");
  assert.equal((await cases()).find((c) => c.input === "伪造的题")?.verified, undefined);
});

test("复核 Minor：同一句话原来就确认过（之前那次），再点再撤回——恢复原来的确认，不一起去掉", async () => {
  const a = (await cases()).find((c) => c.input === "并发题 A")!;
  const r = (await verifyBenchmarkQuestion(owner, "core", { input: "并发题 A", metrics: ["spend"] })) as { caseId: string; added: boolean; prev?: unknown };
  assert.equal(r.added, false);
  assert.deepEqual(r.prev, a.verified);
  await unverifyBenchmarkQuestion(owner, "core", r as never);
  assert.deepEqual((await cases()).find((c) => c.id === a.id)?.verified, a.verified);
});

test("pickDiverse：同一话题里团队确认过的优先", () => {
  const mk = (id: string, verified?: boolean): BenchmarkCase => ({ id, input: id, ontologyRefs: { types: [], metrics: ["roas"] }, ...(verified ? { verified: { by: "u", at: 1 } } : {}) });
  const picked = pickDiverse([mk("a"), mk("b"), mk("c", true)], 1);
  assert.deepEqual(picked.map((x) => x.id), ["c"]);
});

test("compareLine：摘要写其中几道是团队确认答对的真实问题", () => {
  const rec = (cases: { outcome: "better" | "same"; verified?: true }[]): CompareRecord => ({
    draftHash: "h", baseV: 1, caseIds: [], runs: null, status: "done", startAt: 0, startedAt: 0, finishedAt: 1,
    result: { better: cases.filter((c) => c.outcome === "better").length, worse: 0, same: cases.filter((c) => c.outcome === "same").length, hard: 0, skipped: 0, cases: cases.map((c, i) => ({ caseId: String(i), input: "q", outcome: c.outcome, reason: { message: "" }, ...(c.verified ? { verified: true as const } : {}) })) },
  });
  assert.equal(compareLine(rec([{ outcome: "better", verified: true }, { outcome: "same", verified: true }, { outcome: "same" }]), "zh"), "前后对比：1 道变好 · 0 道退步 · 没有严重退步（含 2 道答案核对过的真实问题）");
  assert.equal(compareLine(rec([{ outcome: "better" }]), "zh"), "前后对比：1 道变好 · 0 道退步 · 没有严重退步");
  assert.match(compareLine(rec([{ outcome: "better", verified: true }, { outcome: "same", verified: true }]), "en"), /2 real questions with verified answers/);
});

// ---------------------------------------------------------------- 界面
const { createElement: h } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { VerifyRowView, verifyTarget } = await import("../src/features/cards/ExplainPanel.tsx");
const { CompareLine } = await import("../src/features/ontology/CompareLine.tsx");

test("verifyTarget：第一套本体、去掉场景前缀、去重；没有本体指标时 null", () => {
  const m = (name: string, scope: string, ontologyId?: string) => ({ stepId: name, label: name, metric: { name, title: name, perspective: "ours" as const, version: 1, scope, mode: "live" as const, platforms: [], ...(ontologyId ? { ontologyId } : {}) } });
  assert.deepEqual(verifyTarget([m("d11.roas", "d11", "o2"), m("d11.roas", "d11", "o2"), m("spend", "core", "o1")]), { ontologyId: "o2", metrics: ["roas"] });
  assert.equal(verifyTarget([{ stepId: "s", label: "查询" }]), null);
});

test("VerifyRowView：按钮 + 说明；存好后可撤回；满了写清楚", () => {
  const idle = renderToStaticMarkup(h(VerifyRowView, { question: "上周 ROAS 多少", state: { kind: "idle" }, onVerify: () => {}, onUndo: () => {} }));
  assert.match(idle, /答对了，存为基准问题/);
  assert.match(idle, /存的题目是「上周 ROAS 多少」；以后改口径，会先拿它检查答案变没变/);
  const saved = renderToStaticMarkup(h(VerifyRowView, { question: "上周 ROAS 多少", state: { kind: "saved", caseId: "c1", added: true }, onVerify: () => {}, onUndo: () => {} }));
  assert.match(saved, /已存为基准问题/);
  assert.match(saved, />撤回</);
  assert.match(renderToStaticMarkup(h(VerifyRowView, { question: "上周 ROAS 多少", state: { kind: "full" }, onVerify: () => {}, onUndo: () => {} })), /基准问题满 30 道了/);
});

test("CompareLine：团队确认过的题在逐题列表里标出来", () => {
  const view = { needed: true, fresh: true, status: "done" as const, line: "前后对比：…", bad: false, etaMinutes: null, cases: [{ caseId: "1", input: "上周 ROAS", outcome: "same" as const, reason: "", verified: true as const }, { caseId: "2", input: "昨天花费", outcome: "same" as const, reason: "" }] };
  const html = renderToStaticMarkup(h(CompareLine, { view, defaultOpen: true }));
  assert.equal([...html.matchAll(/data-ontology-compare-verified/g)].length, 1);
  assert.match(html, /答案已核对/);
});

test("复核 I5：Kumi 替用户发的话（不，改成… / 存成团队口径 / 按这个重算）不给存成基准题", async () => {
  const { isGeneratedAsk } = await import("../src/features/cards/ExplainPanel.tsx");
  assert.equal(isGeneratedAsk("不，改成：改成 3000"), true);
  assert.equal(isGeneratedAsk("把刚才的纠正存成团队口径：「ROAS」——按订单金额算"), true);
  assert.equal(isGeneratedAsk("把时间范围换成「最近 30 天」，按这个重算"), true);
  assert.equal(isGeneratedAsk("把这个口径加进团队本体：「ROAS」——按订单金额算"), true);
  assert.equal(isGeneratedAsk("上周 Meta 的 ROAS 多少？"), false);
});

test("compareLine 英文单复数：1 道写单数", () => {
  const rec = { draftHash: "h", baseV: 1, caseIds: [], runs: null, status: "done", startAt: 0, startedAt: 0, finishedAt: 1, result: { better: 1, worse: 0, same: 0, hard: 0, skipped: 0, cases: [{ caseId: "1", input: "q", outcome: "better", reason: { message: "" }, verified: true }] } } as never;
  assert.match(compareLine(rec, "en"), /incl\. 1 real question with a verified answer\)$/);
});
