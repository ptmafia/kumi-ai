// 改进建议的工具与运行钩子（本体 P1 E1）：脚本化模型端到端。三库都跑。
// - report_ontology_gap：绑定了本体的运行里有、免确认；系统提示词规则写了它；记纠正（叫法 + 期望的意思），不记整句话；
// - compute_metric 报「没有这个指标」→ metric_missing；
// - compute_metric 成功的顶层运行结束 → asked 行（只有问题哈希、最近 runId、指标规范名）；
// - 调试会话里同样的调用一条都不记。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { startFakePlatforms, seedDouble11 } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore } from "./helpers/ontology-live.ts";

await setupTestDb("ontology-gaps-tool");
await import("../server/assets/hooks");
const model = await startScriptedModel();
const app = await startApp();
const fake = await startFakePlatforms();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await fake.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships, OntoGaps } = await import("../server/db/entities.ts");
const { runHooksSettled } = await import("../server/engine/run-hooks.ts");
const { gapKey } = await import("../shared/ontology/gaps.ts");

const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" });
const ctx = { workspaceId: ws, userId: ownerRow!.userId, role: "owner" as const };
await addFakeIntegrations(ctx, fake);
const coreId = await publishDtcCore(ctx);
seedDouble11(fake);

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "gap-model", contextWindow: 32000, maxRetries: 0 }, "k");
const agent = await created("agent", "投放分析", { prompt: "你是投放分析助手", providerId: provider.id, model: "gap-model", memoryEnabled: false, status: "draft", ontology: { ids: [coreId], actions: [] } });

let script: (i: ScriptInput) => any = () => ({ text: "好的" });
model.setScript("gap-model", (i) => script(i));
const NOV = { from: "2026-11-01", to: "2026-11-11" };
let lastResults: string[] = [];

async function run(input: string, calls: { id: string; name: string; args: Record<string, unknown> }[], kind?: string) {
  let system = "";
  let toolNames: string[] = [];
  script = (i) => {
    if (!i.toolResults.length) {
      system = i.system;
      toolNames = i.toolDefs.map((t: any) => t.function?.name ?? t.name);
      return { calls };
    }
    lastResults = i.toolResults.map((r: any) => String(r.content).slice(0, 300));
    return { text: "好的" };
  };
  const s = await app.request("/sessions", "POST", { agentId: agent.id, ...(kind ? { kind } : {}) });
  assert.equal(s.status, 201, s.text);
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  const done = await app.waitRun(r.body.runId);
  assert.equal(done.status, "completed", JSON.stringify(done));
  await runHooksSettled();
  return { system, toolNames, runId: r.body.runId as string, sessionId: s.body.id as string };
}
const rows = () => repo(OntoGaps).find({ where: { workspaceId: ws } });

test("report_ontology_gap 免确认、记纠正；没有这个指标记 metric_missing；成功的提问记 asked；都不存整句话", async () => {
  const input = "不对，双 11 还要算上预热期。顺便算一下 11 月的复购金额和 ROAS，我的私人备注：别外传";
  const { system, toolNames, runId } = await run(input, [
    { id: "c_gap", name: "report_ontology_gap", args: { kind: "correction", term: "双 11", expected: "还要算上预热期" } },
    { id: "c_bad", name: "compute_metric", args: { metric: "复购金额", periodKind: "calendar", period: NOV } },
    { id: "c_ok", name: "compute_metric", args: { metric: "platform_roas", periodKind: "calendar", period: NOV } },
  ]);
  assert.ok(toolNames.includes("report_ontology_gap"));
  assert.match(system, /report_ontology_gap/);
  const all = await rows();
  const corr = all.find((r) => r.kind === "correction");
  assert.equal(corr?.term, "双 11");
  assert.equal(JSON.parse(corr!.detail).expected, "还要算上预热期");
  const miss = all.find((r) => r.kind === "metric_missing");
  assert.equal(miss?.term, "复购金额");
  const asked = all.find((r) => r.kind === "asked");
  assert.ok(asked, "成功的提问：" + JSON.stringify(all.map((r) => [r.kind, r.term])) + JSON.stringify(lastResults));
  assert.equal(asked!.key, gapKey("asked", input));
  assert.equal(asked!.term, "");
  assert.deepEqual(JSON.parse(asked!.detail), { runIds: [runId], metrics: ["platform_roas"] });
  assert.ok(!JSON.stringify(all).includes("私人备注"), "onto_gaps 里没有整句话");
  // 免确认：运行没停下来等确认就跑完了（run() 里断言了 completed）
});

test("两个人问过同一个问题：补成基准题（原话只在这时读一次），「待处理」那份结果里多一条提醒", async () => {
  const { supplementAndReport, usageStatus } = await import("../server/ontology/gaps.ts");
  const { noteText } = await import("../shared/ontology/build/profile.ts");
  const asked = (await rows()).find((r) => r.kind === "asked")!;
  await repo(OntoGaps).update({ workspaceId: ws, id: asked.id }, { users: JSON.stringify([ctx.userId, "u_other"]) });
  const r = await supplementAndReport({ ...ctx, system: true }, coreId);
  assert.equal(r.added.length, 1);
  const u = await usageStatus(ctx, coreId);
  const item = u.report!.items.find((i) => i.kind === "benchmark_added")!;
  assert.equal(item.status, "info");
  assert.match(noteText(item.text, "zh"), /^从最近的对话补了 1 道基准题：「不对，双 11 还要算上预热期/);
});

test("调试会话：同样的调用一条都不记", async () => {
  await repo(OntoGaps).delete({ workspaceId: ws });
  await run("调试：算一下 11 月平台 ROAS", [
    { id: "d_gap", name: "report_ontology_gap", args: { kind: "missing_concept", term: "客单价" } },
    { id: "d_ok", name: "compute_metric", args: { metric: "platform_roas", periodKind: "calendar", period: NOV } },
  ], "debug");
  assert.equal((await rows()).length, 0);
});
