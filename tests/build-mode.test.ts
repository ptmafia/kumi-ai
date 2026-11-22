/**
 * 搭建模式（单一主助手设计 §3.3；计划 S2-1）。脚本化模型、Kumi 会话：
 *   - 日常问答：首轮没有搭建工具（update_build_progress / save_ontology），系统提示词只有一行「## 搭建」说明，有 start_build；
 *   - 同一次运行里 start_build(ontology) 之后下一轮就能调搭建工具、系统提示词换成「## 搭建模式：本体」，会话标记 active、第 1/5 步，
 *     有 build_mode 与 skill_loaded 事件，结果里带 SKILL.md；
 *   - 下一次运行开始就有搭建工具；end_build 之后下一轮撤掉、系统提示词没有搭建节；标记留着（active=false，outcome=ended）；
 *   - POST /sessions 带 build：首轮就是搭建模式；会话列表带 build；POST /sessions/:id/build/end 退出；成员不能进；
 *   - 计量来源：会话在搭建里记 builder；空闲 24 小时退出（纯函数 + 定时任务 + 下次发言前）。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns, eventsOfRun } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";

await setupTestDb("build-mode");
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
const { Runs, Sessions } = await import("../server/db/entities.ts");
const BM = await import("../server/engine/build-modes.ts");
const { sourceOfRun } = await import("../server/billing/meter.ts");

const p = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "kumi-build", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(p.status, 201, p.text);

const waitRunRow = async (runId: string) => {
  for (let n = 0; n < 1500; n++) {
    const row = await repo(Runs).findOneBy({ id: runId });
    if (row && !["running", "awaiting_approval"].includes(row.status)) return row;
    await new Promise((res) => setTimeout(res, 20));
  }
  throw new Error("运行没有结束");
};
const kumiTurn = (i: ScriptInput) => /你是 Kumi/.test(i.system);
const send = async (sessionId: string, input: string) => {
  const r = await app.request(`/sessions/${sessionId}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  const row = await waitRunRow(r.body.runId);
  assert.equal(row.status, "completed", JSON.stringify(row));
  return r.body.runId as string;
};
// 本体搭建的标记工具（接入数据的 save_integration 在本体搭建里跟着 load_skill integration-creator 才有，deferred-tools.ts ONTOLOGY_BUILD_SKILL_TOOLS）
const BUILDER_TOOLS = ["update_build_progress", "save_ontology"];
const buildOf = async (sid: string) => (await app.request(`/sessions/${sid}`)).body.session.build;

test("同一次运行里 start_build 后下一轮能调搭建工具；下一次运行开始就有；end_build 后撤掉", async () => {
  const turns: ScriptInput[] = [];
  model.setScript("kumi-build", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    turns.push(i);
    if (/帮我搭/.test(i.lastUser)) {
      if (!i.toolResults.length) return { calls: [{ id: "s1", name: "start_build", args: { kind: "ontology", name: "DTC 投放" } }] };
      return { text: "好，我们分 5 步搭。" };
    }
    if (/先到这/.test(i.lastUser)) {
      if (!i.toolResults.length) return { calls: [{ id: "e1", name: "end_build", args: { summary: "搭到第 1 步" } }] };
      return { text: "好的，先到这。" };
    }
    return { text: "收到" };
  });
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  const runId = await send(sid, "帮我搭一个分析投放的本体");
  // 第一轮：日常问答，没有搭建工具；系统提示词只有一行怎么进入
  const first = turns[0];
  assert.ok(first.tools.includes("start_build"), first.tools.join(","));
  for (const t of BUILDER_TOOLS) assert.ok(!first.tools.includes(t), `日常问答不该有 ${t}`);
  assert.match(first.system, /## 搭建\n用户要新建或完善本体/);
  assert.doesNotMatch(first.system, /## 搭建模式/);
  // 第二轮（start_build 之后）：同一次运行里就有搭建工具，系统提示词换成搭建模式
  const second = turns[1];
  for (const t of BUILDER_TOOLS) assert.ok(second.tools.includes(t), `start_build 后该有 ${t}：${second.tools.join(",")}`);
  assert.match(second.system, /## 搭建模式：本体\n这个对话现在在搭建本体「DTC 投放」/);
  assert.match(second.toolResults[0].content, /"instructions"/, "start_build 的结果带 SKILL.md");
  const b = await buildOf(sid);
  assert.deepEqual({ kind: b.kind, active: b.active, step: b.step, total: b.total, name: b.target?.name }, { kind: "ontology", active: true, step: 1, total: 5, name: "DTC 投放" });
  assert.ok((await eventsOfRun(runId, "build_mode")).length >= 1, "有 build_mode 事件");
  assert.ok((await eventsOfRun(runId, "skill_loaded")).some((e) => /ontology-builder/.test(e.data)), "预加载了 ontology-builder");
  // 会话列表：带 build（「搭建 · DTC 投放」）
  const list = await app.request("/sessions");
  assert.equal(list.body.items.find((s: any) => s.id === sid)?.build?.target?.name, "DTC 投放");

  // 下一次运行：一开始就是搭建模式
  turns.length = 0;
  const run2 = await send(sid, "先到这吧");
  assert.ok(turns[0].tools.includes("update_build_progress"), "下一次运行首轮就有搭建工具");
  assert.match(turns[0].system, /## 搭建模式：本体/);
  // end_build 之后的下一轮：撤掉、系统提示词回到日常
  for (const t of BUILDER_TOOLS) assert.ok(!turns[1].tools.includes(t), `end_build 后不该有 ${t}`);
  assert.doesNotMatch(turns[1].system, /## 搭建模式/);
  const ended = await buildOf(sid);
  assert.deepEqual({ active: ended.active, outcome: ended.outcome, name: ended.target?.name }, { active: false, outcome: "ended", name: "DTC 投放" });
  assert.ok((await eventsOfRun(run2, "build_mode")).length >= 1);

  // 再下一次运行：日常问答
  turns.length = 0;
  await send(sid, "上周花了多少");
  for (const t of BUILDER_TOOLS) assert.ok(!turns[0].tools.includes(t));
});

test("POST /sessions 带 build：首轮就是搭建模式；POST /sessions/:id/build/end 退出；成员不能进", async () => {
  const turns: ScriptInput[] = [];
  model.setScript("kumi-build", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    turns.push(i);
    return { text: "好" };
  });
  const r = await app.request("/sessions", "POST", { build: { kind: "integration", target: { name: "Shopify" } } });
  assert.equal(r.status, 201, r.text);
  assert.deepEqual({ kind: r.body.build.kind, active: r.body.build.active, name: r.body.build.target.name }, { kind: "integration", active: true, name: "Shopify" });
  assert.equal(r.body.build.total, undefined, "接入不分步");
  await send(r.body.id, "帮我接入数据：Shopify");
  assert.ok(turns[0].tools.includes("save_integration"), turns[0].tools.join(","));
  assert.ok(!turns[0].tools.includes("update_build_progress"), "接入模式没有本体搭建工具");
  assert.match(turns[0].system, /## 搭建模式：接入数据\n这个对话现在在搭建「Shopify」的数据/);

  const end = await app.request(`/sessions/${r.body.id}/build/end`, "POST", {});
  assert.equal(end.status, 200, end.text);
  assert.equal(end.body.build.active, false);
  assert.equal(end.body.build.outcome, "ended");
  turns.length = 0;
  await send(r.body.id, "好了");
  assert.ok(!turns[0].tools.includes("save_integration"));

  // 成员：建会话时带 build 被拒，不留会话
  const member = await app.addMember("member");
  const before = await repo(Sessions).count();
  const m = await app.request("/sessions", "POST", { build: { kind: "ontology" } }, member);
  assert.equal(m.status, 403, m.text);
  assert.equal(await repo(Sessions).count(), before);
  // 非 Kumi 会话不能带 build
  const bad = await app.request("/sessions", "POST", { agentId: "agent_nope", build: { kind: "ontology" } });
  assert.notEqual(bad.status, 201);
});

test("计量来源：会话在搭建里记 builder", () => {
  assert.equal(sourceOfRun("conversation", JSON.stringify({ kind: "ontology", active: true })), "builder");
  assert.equal(sourceOfRun("conversation", JSON.stringify({ kind: "ontology", active: false })), "conversation");
  assert.equal(sourceOfRun("conversation", null), "conversation");
  assert.equal(sourceOfRun("automation", JSON.stringify({ kind: "ontology", active: true })), "rule");
});

test("空闲 24 小时退出：纯函数、定时任务、下次发言前", async () => {
  const at = Date.now();
  const b = { kind: "ontology" as const, active: true, step: 2, total: 5 };
  assert.equal(BM.expireIdleBuild(b, at - BM.BUILD_IDLE_MS + 1000, at), null);
  assert.deepEqual(BM.expireIdleBuild(b, at - BM.BUILD_IDLE_MS - 1, at), { ...b, active: false, outcome: "idle" });
  assert.equal(BM.expireIdleBuild({ ...b, active: false }, 0, at), null);

  // 定时任务
  const s1 = (await app.request("/sessions", "POST", { build: { kind: "ontology" } })).body.id as string;
  await repo(Sessions).update({ id: s1 }, { updatedAt: at - BM.BUILD_IDLE_MS - 60_000 });
  assert.ok((await BM.expireIdleBuilds(at)) >= 1);
  assert.equal((await buildOf(s1)).outcome, "idle");

  // 下次发言前：updatedAt 很久以前 → 这次运行就是日常问答
  const turns: ScriptInput[] = [];
  model.setScript("kumi-build", (i) => {
    if (kumiTurn(i)) turns.push(i);
    return { text: "好" };
  });
  const s2 = (await app.request("/sessions", "POST", { build: { kind: "ontology" } })).body.id as string;
  await repo(Sessions).update({ id: s2 }, { updatedAt: at - BM.BUILD_IDLE_MS - 60_000 });
  await send(s2, "继续");
  assert.ok(!turns[0].tools.includes("update_build_progress"));
  assert.equal((await buildOf(s2)).active, false);
});

test("POST /sessions/:id/build/start（输入框「+ → 让 Kumi 搭」）：进入搭建，下一条消息就是搭建模式；成员 403", async () => {
  const turns: ScriptInput[] = [];
  model.setScript("kumi-build", (i) => {
    if (kumiTurn(i)) turns.push(i);
    return { text: "好" };
  });
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  const r = await app.request(`/sessions/${sid}/build/start`, "POST", { kind: "integration" });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual({ kind: r.body.build.kind, active: r.body.build.active }, { kind: "integration", active: true });
  await send(sid, "接 Shopify");
  assert.ok(turns[0].tools.includes("save_integration"), "这条消息就在接入模式里");
  const member = await app.addMember("member");
  const msid = (await app.request("/sessions", "POST", {}, member)).body.id as string;
  assert.equal((await app.request(`/sessions/${msid}/build/start`, "POST", { kind: "ontology" }, member)).status, 403);
  assert.equal((await app.request(`/sessions/${sid}/build/start`, "POST", { kind: "nope" })).status, 400);
});

test("做应用的前置条件没满足：报错是能看懂的说明（与「新建应用」同一份），不露出内部键", async () => {
  const r = await app.request("/sessions", "POST", { build: { kind: "app" } });
  assert.equal(r.status, 400, r.text);
  assert.equal(r.body.code, "app_not_ready");
  assert.doesNotMatch(r.body.error, /sandbox_missing|publish_unavailable|publish_disabled|missing/);
  assert.match(r.body.error, /应用发布|执行服务/);
});
