// 缺什么自己提（流 g）：独立代码复核的修复，每条先红后绿。
//   C1 搭建会话里的免确认：只一次、参数要对得上（同一个集成且只多了标准写动作 / 新看板 / 不覆盖已有技能）、只认顶层运行；
//   I1 开不了工退回原状态；停在半路 3 天记成没建成；
//   I3 动作类撤回只拿掉新加的标准写动作，别人的改动保留；
//   I4 报告第一次运行没成功：停下这条自动化；再试复用它，不多建；
//   I5 撤回「先不」只在还是先不时才动；
//   I6 补上了的东西没了（自动化删了）再碰到：从头算；
//   I8 看板条件不够时对话里不给「现在补上」；
//   I9 两处同时点「补上」只有一个开工；M5 之后又点过一次补上，撤回旧回执不动新的。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel } from "./helpers/scripted-model.ts";
import { startFakePlatforms } from "./helpers/fake-ad-platforms.ts";
import { useFakeIntent } from "./helpers/fake-intent.ts";

await setupTestDb("suggestions-review");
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
await useFakeIntent();
const { repo } = await import("../server/db/data-source.ts");
const { Automations, Memberships, Runs, Sessions, Suggestions } = await import("../server/db/entities.ts");
const { runHooksSettled } = await import("../server/engine/run-hooks.ts");
const { addResource, resource } = await import("../server/store.ts");
const S = await import("../server/suggestions/service.ts");
const F = await import("../server/suggestions/fill.ts");
const D = await import("../server/decisions/service.ts");
type Ctx = import("../server/store.ts").Context;

const ws = app.workspace;
const owner: Ctx = { workspaceId: ws, userId: (await repo(Memberships).findOneByOrFail({ workspaceId: ws, role: "owner" })).userId, role: "owner" };
const pv = await app.request("/resources", "POST", { kind: "provider", name: "m", data: { protocol: "openai", baseUrl: model.base, model: "kumi-rev", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(pv.status, 201, pv.text);
model.setScript("kumi-rev", () => ({ text: "好的。" }));
let n = 0;
const hit = (userId = owner.userId) => ({ workspaceId: ws, userId, sessionId: "s_" + userId, runId: `r_${++n}` });

// 一个真实的会话 + 顶层运行（免确认要认会话、顶层、发起人）
const sid = (await app.request("/sessions", "POST", {})).body.id as string;
const runId = (await app.request(`/sessions/${sid}/runs`, "POST", { input: "你好" })).body.runId as string;
await app.waitRun(runId);
const meta = fake.integrations().meta;
const integ = await addResource(owner, "integration", "Meta 广告", meta.data, meta.secret);
const before = ((integ.data as { actions: { name: string }[] }).actions ?? []).map((a) => a.name);
const building = async (kind: string, result: object) => {
  const r = (await S.recordSuggestion(hit(), { kind: kind as never, term: `${kind} 测试 ${++n}`, wished: true, ...(kind === "action" ? { platform: "meta", integrationId: integ.id, integrationName: "Meta 广告", actionTitle: "调整日预算" } : {}) }))!;
  await repo(Suggestions).update({ id: r.id }, { status: "building", fillSessionId: sid, decidedBy: owner.userId, decidedAt: Date.now(), result: JSON.stringify(result) });
  return r.id;
};
const clear = (id: string) => repo(Suggestions).update({ id }, { status: "open", fillSessionId: null });

test("C1 免确认：参数要对得上、只一次", async () => {
  const id = await building("action", { integrationId: integ.id, beforeActions: before });
  const write = { name: "update_campaign_budget" };
  assert.equal(await F.fillToolAllowedForRun(ws, runId, "save_integration", { id: "integration_other", actions: [...before.map((x) => ({ name: x })), write] }), false, "别的集成");
  assert.equal(await F.fillToolAllowedForRun(ws, runId, "save_integration", { id: integ.id, actions: [...before.map((x) => ({ name: x })), { name: "delete_everything" }] }), false, "多了不是标准写动作的");
  assert.equal(await F.fillToolAllowedForRun(ws, runId, "publish_app", {}), false, "不是这一种的那一张");
  assert.equal(await F.fillToolAllowedForRun(ws, runId, "save_integration", { id: integ.id, actions: [...before.map((x) => ({ name: x })), write] }), true);
  assert.equal(await F.fillToolAllowedForRun(ws, runId, "save_integration", { id: integ.id, actions: [...before.map((x) => ({ name: x })), write] }), false, "只放行一次");
  await clear(id);
  const dash = await building("dashboard", {});
  assert.equal(await F.fillToolAllowedForRun(ws, runId, "publish_app", { appId: "app_existing" }), false, "不改已有应用");
  assert.equal(await F.fillToolAllowedForRun(ws, runId, "publish_app", {}), true);
  await clear(dash);
  const sk = await building("skill", {});
  assert.equal(await F.fillToolAllowedForRun(ws, runId, "create_skill", { replace_existing: true }), false, "不覆盖已有技能");
  await repo(Suggestions).update({ id: sk }, { decidedBy: "u_someone_else" });
  assert.equal(await F.fillToolAllowedForRun(ws, runId, "create_skill", {}), false, "不是拍板的人发起的运行");
  await clear(sk);
});

test("I1 开不了工：退回原来的状态；停在半路 3 天：记成没建成、回到清单", async () => {
  const r = (await S.recordSuggestion(hit(), { kind: "report", term: "开不了工的周报", wished: true }))!;
  process.env.AUTOMATIONS_PER_WORKSPACE = "0";
  try {
    await assert.rejects(D.decide(owner, `suggestion:${r.id}`, "fill"));
  } finally {
    delete process.env.AUTOMATIONS_PER_WORKSPACE;
  }
  const row = await repo(Suggestions).findOneByOrFail({ id: r.id });
  assert.equal(row.status, "open");
  assert.equal(row.receiptId, null);
  const stale = await building("skill", {});
  await repo(Suggestions).update({ id: stale }, { decidedAt: Date.now() - F.FILL_STALE_MS - 1000 });
  await F.reconcileSuggestions(ws);
  const s2 = await repo(Suggestions).findOneByOrFail({ id: stale });
  assert.equal(s2.status, "failed");
  assert.match(JSON.parse(s2.result!).reason.m, /停了 3 天/);
});

test("I3 动作类撤回：只拿掉新加的标准写动作，别人后来加的动作保留", async () => {
  const id = await building("action", { integrationId: integ.id, beforeActions: before });
  const cur = await resource(owner, integ.id, "integration");
  const actions = [...((cur.data as { actions: object[] }).actions ?? [])];
  const std = (await import("../shared/ontology/standard-actions.ts")).STANDARD_WRITE_ACTIONS.find((w) => w.platform === "meta")!;
  const { updateResource } = await import("../server/store.ts");
  await updateResource(owner, integ.id, cur.name, { ...(cur.data as object), actions: [...actions, { name: std.name, title: std.name, method: std.method, path: std.path, input: std.input, effect: "write" }, { name: "custom_report", title: "自定义报表", method: "GET", path: "/me", input: { type: "object" }, effect: "read" }] });
  await repo(Suggestions).update({ id }, { status: "done", receiptId: null });
  await F.stopOrUndoFill(owner, { suggestionId: id });
  const names = ((await resource(owner, integ.id, "integration")).data as { actions: { name: string }[] }).actions.map((a) => a.name);
  assert.ok(!names.includes(std.name), "补上的写动作拿掉了");
  assert.ok(names.includes("custom_report"), "别人后来加的保留");
  assert.equal((await repo(Suggestions).findOneByOrFail({ id })).status, "open");
});

test("I4 / I9 / M5：报告第一次没成功就停下自动化；再试复用；同时点只开一次工；旧回执撤回不动新的", async () => {
  const r = (await S.recordSuggestion(hit(), { kind: "report", term: "复用的周报", wished: true }))!;
  const [a, b] = await Promise.allSettled([F.startFill(owner, (await repo(Suggestions).findOneByOrFail({ id: r.id }))!, "fill", "dr_a"), F.startFill(owner, (await repo(Suggestions).findOneByOrFail({ id: r.id }))!, "fill", "dr_b")]);
  assert.equal([a, b].filter((x) => x.status === "fulfilled").length, 1, "只有一个开工");
  const first = JSON.parse((await repo(Suggestions).findOneByOrFail({ id: r.id })).result!).automationId as string;
  await runHooksSettled();
  // 第一次运行判成没成功
  const { AutomationRuns } = await import("../server/db/entities.ts");
  for (let i = 0; i < 40 && !(await repo(AutomationRuns).findOneBy({ automationId: first })); i++) await new Promise((res) => setTimeout(res, 100));
  await repo(AutomationRuns).update({ automationId: first }, { status: "failed" });
  await repo(Suggestions).update({ id: r.id }, { status: "building" });
  await F.reconcileSuggestions(ws);
  assert.equal((await repo(Suggestions).findOneByOrFail({ id: r.id })).status, "failed");
  assert.equal((await repo(Automations).findOneByOrFail({ id: first })).status, "paused", "没成功的报告先停下，不每周空跑");
  await F.startFill(owner, (await repo(Suggestions).findOneByOrFail({ id: r.id }))!, "fill", "dr_c");
  assert.equal(JSON.parse((await repo(Suggestions).findOneByOrFail({ id: r.id })).result!).automationId, first, "再试复用同一条");
  assert.equal(await repo(Automations).countBy({ workspaceId: ws, id: first }), 1);
  await assert.rejects(F.stopOrUndoFill(owner, { suggestionId: r.id, receiptId: "dr_a" }), /取代/);
  assert.equal((await repo(Suggestions).findOneByOrFail({ id: r.id })).status === "open", false, "旧回执不动新的这次");
});

test("I5 撤回「先不」：之后已经在设置里恢复、又补上了的不动", async () => {
  const r = (await S.recordSuggestion(hit(), { kind: "skill", term: "已经恢复的技能", wished: true }))!;
  const rc = await D.decide(owner, `suggestion:${r.id}`, "mute");
  await S.unmuteSuggestion(owner, r.id);
  await repo(Suggestions).update({ id: r.id }, { status: "building" });
  await D.revertDecision(owner, rc.id);
  assert.equal((await repo(Suggestions).findOneByOrFail({ id: r.id })).status, "building");
});

test("I6 补上了的东西没了（自动化删了）：再碰到从头算", async () => {
  const r = (await S.recordSuggestion(hit(), { kind: "report", term: "被删的周报", wished: true }))!;
  await repo(Suggestions).update({ id: r.id }, { status: "done", result: JSON.stringify({ automationId: "automation_gone" }) });
  const again = await S.recordSuggestion(hit("u_other"), { kind: "report", term: "被删的周报" });
  assert.ok(again);
  const row = await repo(Suggestions).findOneByOrFail({ id: r.id });
  assert.equal(row.status, "open");
  assert.equal(row.result, null);
});

test("I8 看板条件不够（测试环境没开应用发布）：对话里不给「现在补上」", async () => {
  const s2 = (await app.request("/sessions", "POST", {})).body.id as string;
  const r2 = (await app.request(`/sessions/${s2}/runs`, "POST", { input: "看板" })).body.runId as string;
  await app.waitRun(r2);
  await S.recordSuggestion({ workspaceId: ws, userId: owner.userId, sessionId: s2, runId: r2 }, { kind: "dashboard", term: "条件不够的看板", wished: true });
  const { readSessionDetail } = await import("../server/engine/session-read.ts");
  const line = (await readSessionDetail(owner, s2)).runs.find((x: { id: string }) => x.id === r2)?.suggestions?.[0];
  assert.equal(line.canFill, false);
  void Runs;
  void Sessions;
});
