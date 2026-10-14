/**
 * 门槛 G07（设计 docs/superpowers/specs/2026-10-13-reliability-coherence-share-trust-design.md §1.5）：重启后搭建模式还在——
 * 「搭建第 3 步重启」：页头仍是第 3/5 步，搭建工具仍可用。
 * Kumi 会话进入本体搭建，同一次运行里 update_build_progress 到页头第 3 大步（模板路第 4 步「套模板」），下一次模型请求进行到一半时服务重启
 * （进程内模拟：suspendDurableHost 停机交接 + settleInterruptedRunsAtStartup 启动接管，与 tests/durable-recovery.test.ts 同一条路）。
 * 断言：重启后续跑的那次模型请求里仍有搭建工具、系统提示词仍是「## 搭建模式：本体」；运行续完；
 * 会话标记仍是进行中、第 3 步，页头标签（buildBadge）是「正在搭建本体 · 第 3/5 步」；重启后的下一次运行也仍有搭建工具。
 * sqlite / pg 都跑。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";

await setupTestDb("gate-build-restart");
await import("../server/assets/hooks");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Runs } = await import("../server/db/entities.ts");
const { whenRunSettles } = await import("../server/engine/wiring.ts");
const { settleInterruptedRunsAtStartup } = await import("../server/engine/recovery.ts");
const { suspendDurableHost } = await import("../server/engine/durable/kumi-run.ts");
const { buildBadge } = await import("../src/features/conversation/buildBadge.ts");

const p = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "gate-build-restart", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(p.status, 201, p.text);

const BUILDER_TOOLS = ["update_build_progress", "save_ontology"];
const turns: ScriptInput[] = [];
let hang = true;
model.setScript("gate-build-restart", (i) => {
  if (!/你是 Kumi/.test(i.system)) return { text: "标题" };
  turns.push(i);
  if (/接着搭/.test(i.lastUser)) {
    const n = i.toolResults.length;
    if (n === 0) return { calls: [{ id: "p1", name: "update_build_progress", args: { step: 2, name: "DTC 投放" } }] };
    // 模板路第 4 步（套模板）= 页头第 3 大步（shared/ontology/build/progress.ts phaseOf）
    if (n === 1) return { calls: [{ id: "p2", name: "update_build_progress", args: { step: 4 } }] };
    // 第 3 步开始后的这次请求：先挂住（重启发生在这里），重启后正常回答
    if (hang) return { text: "（被打断）", delayMs: 3000 };
    return { text: "第 3 步：我们来看数据长出的对象。" };
  }
  return { text: "好的，接着第 3 步。" };
});

const waitRow = async (runId: string, ok: (status: string) => boolean, ms = 30_000) => {
  const deadline = Date.now() + ms;
  for (;;) {
    const row = await repo(Runs).findOneBy({ id: runId });
    if (row && ok(row.status)) return row;
    if (Date.now() > deadline) throw new Error(`运行没有到达预期状态（${row?.status}）`);
    await new Promise((r) => setTimeout(r, 20));
  }
};
const buildOf = async (sid: string) => (await app.request(`/sessions/${sid}`)).body.session.build;

test("G07：本体搭建第 3 步时服务重启——续跑仍在搭建模式、搭建工具可用；页头仍是「第 3/5 步」；下一次运行也仍有搭建工具", async () => {
  const s = await app.request("/sessions", "POST", { build: { kind: "ontology" } });
  assert.equal(s.status, 201, s.text);
  const sid = s.body.id as string;
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input: "接着搭" });
  assert.equal(r.status, 201, r.text);
  const runId = r.body.runId as string;
  // 等到第 3 步之后的那次请求（挂着）
  const deadline = Date.now() + 15_000;
  while (!turns.some((t) => t.toolResults.length >= 2)) {
    if (Date.now() > deadline) throw new Error("没走到第 3 步");
    await new Promise((res) => setTimeout(res, 20));
  }
  const beforeRestart = turns.length;
  assert.equal((await buildOf(sid)).step, 3, "重启前已到第 3 步");

  // 重启：停机交接（不收尾）→ 启动接管
  hang = false;
  await suspendDurableHost();
  await whenRunSettles(runId);
  const resumed = await settleInterruptedRunsAtStartup();
  assert.ok(resumed.resumed >= 1, `启动接管续跑了这次运行：${JSON.stringify(resumed)}`);
  const done = await waitRow(runId, (st) => !["running", "suspended", "awaiting_approval", "awaiting_input"].includes(st));
  assert.equal(done.status, "completed", JSON.stringify(done));

  // 续跑的模型请求：仍在搭建模式
  const after = turns.slice(beforeRestart);
  assert.ok(after.length, "重启后有续跑的模型请求");
  for (const t of after) {
    for (const tool of BUILDER_TOOLS) assert.ok(t.tools.includes(tool), `重启后续跑应有 ${tool}：${t.tools.join(",")}`);
    assert.match(t.system, /## 搭建模式：本体/);
  }
  // 页头：会话标记仍是进行中、第 3 步
  const b = await buildOf(sid);
  assert.equal(b.kind, "ontology");
  assert.equal(b.active, true);
  assert.equal(b.step, 3);
  assert.equal(buildBadge(b)?.text, "正在搭建本体 · 第 3/5 步");

  // 重启后的下一次运行：开始就有搭建工具
  const n = turns.length;
  const r2 = await app.request(`/sessions/${sid}/runs`, "POST", { input: "继续" });
  assert.equal(r2.status, 201, r2.text);
  assert.equal((await waitRow(r2.body.runId, (st) => st !== "running")).status, "completed");
  const next = turns[n];
  for (const tool of BUILDER_TOOLS) assert.ok(next.tools.includes(tool), `下一次运行应有 ${tool}`);
  assert.equal((await buildOf(sid)).step, 3);
});
