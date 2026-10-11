// 从真实提问补基准题（本体 P1 E5，设计 §12.5）：asked 行（E1 的 recordAsked 写；这里直接插行当测试替身）
// - ≥ 2 个人问过才补；能编辑本体的人自己问过 ≥ 3 次也补；成员一个人问再多也不补；30 天前的不补；
// - 每周最多 3 道；同键不重复；题库满 30 道时只补新话题；
// - 原话只在决定补这道题时读，且核对哈希；补的题 origin = history。三库都跑。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel } from "./helpers/scripted-model.ts";

await setupTestDb("ontology-benchmark-history");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships, OntoGaps } = await import("../server/db/entities.ts");
const { getOntology } = await import("../server/ontology/defs.ts");
const { getEvalSet } = await import("../server/evals/service.ts");
const bench = await import("../server/ontology/benchmark.ts");
const { supplementBenchmark, readRunInput } = await import("../server/ontology/benchmark-history.ts");
const { gapKey } = await import("../shared/ontology/gaps.ts");
const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" });
const owner = ownerRow!.userId;
const ctx = { workspaceId: ws, userId: owner, role: "owner" as const };
await app.addMember("member");
const member = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "member" }))!.userId;
const core = await getOntology(ctx, "core");
const DAY = 86_400_000;
const NOW = Date.now();

// 真实的顶层运行（脚本模型只回一句话），原话从运行记录里取
const provider = (await app.request("/resources", "POST", { kind: "provider", name: "S", data: { protocol: "openai", baseUrl: model.base, model: "hist-model", contextWindow: 32000, maxRetries: 0 }, secret: "k" })).body;
const agent = (await app.request("/resources", "POST", { kind: "agent", name: "A", data: { prompt: "p", providerId: provider.id, model: "hist-model", memoryEnabled: false, status: "draft" } })).body;
model.setScript("hist-model", () => ({ text: "好的" }));
const ask = async (input: string) => {
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input });
  await app.waitRun(r.body.runId);
  return r.body.runId as string;
};

let n = 0;
const asked = async (input: string, o: { users: string[]; count: number; metrics?: string[]; lastSeenAt?: number; runIds?: string[] }) => {
  const runId = o.runIds ? null : await ask(input);
  await repo(OntoGaps).insert({
    id: `gap_t${++n}`,
    workspaceId: ws,
    ontologyId: core.id,
    kind: "asked",
    key: gapKey("asked", input),
    term: "",
    count: o.count,
    users: JSON.stringify(o.users),
    detail: JSON.stringify({ runIds: o.runIds ?? [runId], ...(o.metrics ? { metrics: o.metrics } : {}) }),
    status: "open",
    firstSeenAt: (o.lastSeenAt ?? NOW) - DAY,
    lastSeenAt: o.lastSeenAt ?? NOW,
    processedAt: null,
    proposal: null,
    changeIds: null,
  });
  return `gap_t${n}`;
};
const reads: string[] = [];
const counting = async (c: Parameters<typeof readRunInput>[0], runId: string) => {
  reads.push(runId);
  return readRunInput(c, runId);
};
const cases = async () => {
  const id = (await getOntology(ctx, core.id)).data.settings?.benchmarkSetId;
  return id ? ((await getEvalSet(ctx, id)).data.cases as { id: string; input: string; origin?: string; ontologyRefs?: { metrics: string[] } }[]) : [];
};
const clear = async () => {
  await repo(OntoGaps).delete({ workspaceId: ws });
  await bench.saveBenchmarkQuestions(ctx, core.id, [{ input: "上周花了多少钱", ontologyRefs: { types: [], metrics: ["spend"] } }], "zh", { origin: "user" });
  reads.length = 0;
};

test("门槛：≥ 2 个人问过才补；编辑者自己问 3 次也补；成员一个人问 5 次不补；编辑者问 2 次不补；30 天前的不补；同键不重复且不读原话", async () => {
  await clear();
  const two = await asked("双 11 各渠道 ROAS 多少？", { users: [owner, member], count: 2, metrics: ["platform_roas"] });
  const self3 = await asked("这个月新客有多少", { users: [owner], count: 3, metrics: ["new_customers"] });
  await asked("上周退款多少", { users: [member], count: 5, metrics: ["refunds"] });
  await asked("昨天的 GMV", { users: [owner], count: 2, metrics: ["gmv"] });
  await asked("去年双 11 的订单", { users: [owner, member], count: 4, lastSeenAt: NOW - 31 * DAY });
  await asked("上周花了多少钱？", { users: [owner, member], count: 9, runIds: ["run_missing"] });
  const r = await supplementBenchmark(ctx, core.id, NOW, { readInput: counting });
  assert.deepEqual(r.added.map((x) => x.input).sort(), ["双 11 各渠道 ROAS 多少？", "这个月新客有多少"].sort());
  assert.equal(reads.length, 2, "原话只在补题时读：没过门槛、已有同键的题都不读");
  const list = await cases();
  const roas = list.find((c) => c.input === "双 11 各渠道 ROAS 多少？")!;
  assert.equal(roas.origin, "history");
  assert.deepEqual(roas.ontologyRefs?.metrics, ["platform_roas"]);
  assert.equal(list.find((c) => c.input === "上周花了多少钱")!.origin, "user");
  const rows = await repo(OntoGaps).findBy({ workspaceId: ws });
  for (const id of [two, self3]) {
    const row = rows.find((x) => x.id === id)!;
    assert.equal(row.status, "applied");
    assert.equal(Number(row.processedAt), NOW);
  }
  assert.ok(rows.filter((x) => ![two, self3].includes(x.id)).every((x) => x.status === "open"));
  // 再跑一次：同键不重复
  assert.deepEqual((await supplementBenchmark(ctx, core.id, NOW + 1000)).added, []);
  assert.equal((await cases()).length, 3);
});

test("每周最多 3 道：一次最多补 3 道，同一周再跑不补；过了 7 天再补", async () => {
  await clear();
  for (let i = 1; i <= 5; i++) await asked(`第 ${i} 个渠道的花费`, { users: [owner, member], count: 2 + i, metrics: ["spend"] });
  const first = await supplementBenchmark(ctx, core.id, NOW);
  assert.equal(first.added.length, 3);
  assert.deepEqual(first.added.map((x) => x.input).sort(), ["第 3 个渠道的花费", "第 4 个渠道的花费", "第 5 个渠道的花费"], "次数多的先补");
  assert.equal((await supplementBenchmark(ctx, core.id, NOW + 3 * DAY)).added.length, 0);
  const later = await supplementBenchmark(ctx, core.id, NOW + 8 * DAY);
  assert.deepEqual(later.added.map((x) => x.input).sort(), ["第 1 个渠道的花费", "第 2 个渠道的花费"]);
});

test("题库满 30 道时只补新话题；原话和问题哈希对不上的不用", async () => {
  await clear();
  const full = Array.from({ length: 30 }, (_, i) => ({ input: `第 ${i + 1} 周花了多少钱`, ontologyRefs: { types: [], metrics: ["spend"] } }));
  await bench.saveBenchmarkQuestions(ctx, core.id, full, "zh", { origin: "generated" });
  await asked("上个月各渠道的花费", { users: [owner, member], count: 4, metrics: ["spend"] });
  await asked("上个月的退款率", { users: [owner, member], count: 3, metrics: ["refund_rate"] });
  await asked("说不清是什么的问题", { users: [owner, member], count: 3 });
  const other = await ask("完全是另一句话");
  await asked("哈希对不上的问题", { users: [owner, member], count: 3, metrics: ["aov"], runIds: [other] });
  reads.length = 0;
  const r = await supplementBenchmark(ctx, core.id, NOW, { readInput: counting });
  assert.deepEqual(r.added.map((x) => x.input), ["上个月的退款率"]);
  assert.equal(reads.length, 2, "旧话题与没有指标的题不读原话；新话题的读（含哈希对不上的那道）");
  const list = await cases();
  assert.equal(list.length, 30);
  assert.ok(list.some((c) => c.input === "上个月的退款率" && c.origin === "history"));
});
