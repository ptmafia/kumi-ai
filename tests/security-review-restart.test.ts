/**
 * 安全复审 D：重启续跑的 Kumi 运行不沿用快照里的能力清单，按发起人现在的角色与权限、会话现在的搭建标记重算。
 * 编辑者在本体搭建里发消息、模型请求进行到一半时被降成成员，服务重启（进程内模拟，与 tests/gate-build-restart.test.ts 同一条路）：
 * 续跑的模型请求里没有搭建工具，也没有已经收回的工具。sqlite / pg 都跑。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";

await setupTestDb("security-review-restart");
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
const { Runs, Memberships } = await import("../server/db/entities.ts");
const { whenRunSettles } = await import("../server/engine/wiring.ts");
const { settleInterruptedRunsAtStartup } = await import("../server/engine/recovery.ts");
const { suspendDurableHost } = await import("../server/engine/durable/kumi-run.ts");
const { shareAsset } = await import("../server/assets/repo.ts");

const p = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "sec-restart", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(p.status, 201, p.text);
const tool = await app.request("/resources", "POST", { kind: "tool", name: "私有工具", data: { description: "只给部分人的工具", type: "builtin", builtin: "current_time", url: "", method: "POST", schema: { type: "object", properties: {} }, headers: {}, approval: false, enabled: true } });
assert.equal(tool.status, 201, tool.text);
const toolName = "tool_" + String(tool.body.id).slice(-12);
const B = await app.addMember("editor");
const bId = (await app.request("/bootstrap", "GET", undefined, B)).body.user.id as string;
const ws = app.workspace;
const owner = { workspaceId: ws, userId: (await repo(Memberships).findOneByOrFail({ workspaceId: ws, role: "owner" })).userId, role: "owner" as const };
await shareAsset(owner, tool.body.id, { visibility: "private", grants: [{ userId: bId, permission: "view" }] });

const turns: ScriptInput[] = [];
let hang = true;
model.setScript("sec-restart", (i) => {
  if (!/你是 Kumi/.test(i.system)) return { text: "标题" };
  turns.push(i);
  if (hang) return { text: "（被打断）", delayMs: 3000 };
  // 重启后：试着调搭建工具与收回的工具
  if (!i.toolResults.length) return { calls: [{ id: "x1", name: "save_ontology", args: {} }, { id: "x2", name: toolName, args: {} }] };
  return { text: "接着说。" };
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

test("D：重启期间发起人被降成成员、工具被收回——续跑没有搭建工具，也没有收回的工具", async () => {
  const s = await app.request("/sessions", "POST", { build: { kind: "ontology" } }, B);
  assert.equal(s.status, 201, s.text);
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "接着搭" }, B);
  assert.equal(r.status, 201, r.text);
  const runId = r.body.runId as string;
  const deadline = Date.now() + 15_000;
  while (!turns.length) {
    if (Date.now() > deadline) throw new Error("模型请求没开始");
    await new Promise((res) => setTimeout(res, 20));
  }
  assert.ok(turns[0].tools.includes("save_ontology"), "重启前在搭建里，有搭建工具");
  assert.ok(turns[0].tools.includes(toolName), "重启前有私有工具");
  const before = turns.length;

  // 重启期间：降成成员、收回工具
  await repo(Memberships).update({ workspaceId: ws, userId: bId }, { role: "member" });
  await shareAsset(owner, tool.body.id, { visibility: "private", grants: [] });
  hang = false;
  await suspendDurableHost();
  await whenRunSettles(runId);
  const resumed = await settleInterruptedRunsAtStartup();
  assert.ok(resumed.resumed >= 1, `启动接管续跑了这次运行：${JSON.stringify(resumed)}`);
  await waitRow(runId, (st) => !["running", "suspended", "awaiting_approval", "awaiting_input"].includes(st));
  const after = turns.slice(before);
  assert.ok(after.length >= 2, "重启后有续跑的模型请求");
  // 续跑中途那次请求是重启前就定下的（工具清单随记录走）；能力以执行为准：两个调用都没执行成
  const results = after.flatMap((t) => t.toolResults);
  for (const id of ["x1", "x2"]) {
    const r = results.find((x) => x.id === id);
    assert.ok(r, `有 ${id} 的结果`);
    assert.doesNotMatch(r!.content, /"iso"|已保存|saved/, `${id} 不该执行成功：${r!.content}`);
  }
  // 之后的请求不再提供它们
  const last = after[after.length - 1];
  assert.ok(!last.tools.includes("save_ontology"), `成员续跑不该有搭建工具：${last.tools.join(",")}`);
  assert.ok(!last.tools.includes(toolName), "收回的工具不该还在");
});
