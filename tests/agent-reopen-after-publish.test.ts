/**
 * 发布收尾后接着改这个对话自己的 Agent（与 tests/app-reopen-after-publish.test.ts 同一条规则，build-modes.ts reopenableAgent）：
 *   save_agent 发布即收尾（outcome published），下一条消息起搭建工具撤掉；用户接着说「再让它看看周末」，模型直接调 get_agent / save_agent。
 *   修法：这个对话建过的 Agent（标记 kind=agent、带 id、不是用户点「结束搭建」结束的），搭建结束后 get_agent / save_agent 仍然编译，
 *   改本会话的 Agent（或用户这一轮点名的）时自动重新进入 Agent 搭建；别的 Agent 照样退回；用户自己结束的不给；搭建外不能借此新建。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns, updateRows } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";

await setupTestDb("agent-reopen-after-publish");
await import("../server/assets/hooks");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

const p = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "kumi-agent", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(p.status, 201, p.text);
const providerId = p.body.id as string;

const kumiTurn = (i: ScriptInput) => /你是 Kumi/.test(i.system);
const bodyOf = (content: string) => content.replace(/^\[step:[^\]]*\]\n/, "");
const resultOf = (i: ScriptInput, n: number) => JSON.parse(bodyOf(i.toolResults[n].content));

const waitRun = async (runId: string, done: (r: any) => boolean) => {
  for (let n = 0; n < 1500; n++) {
    const r = await app.request("/runs/" + runId, "GET");
    assert.equal(r.status, 200, r.text);
    if (done(r.body)) return r.body;
    await new Promise((res) => setTimeout(res, 20));
  }
  throw new Error("运行没有到达预期状态");
};
/** 发一条消息，遇到确认就同意，直到运行结束；返回确认卡 */
const send = async (sid: string, input: string) => {
  const cards: any[] = [];
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  const runId = r.body.runId as string;
  for (;;) {
    const run = await waitRun(runId, (x) => x.status !== "running");
    if (run.status !== "awaiting_approval") {
      assert.equal(run.status, "completed", JSON.stringify(run));
      return cards;
    }
    const action = run.actions.find((a: any) => a.status === "pending") ?? run.actions[run.actions.length - 1];
    cards.push(action);
    const d = await app.request(`/actions/${action.id}/decision`, "POST", { approved: true });
    assert.equal(d.status, 200, d.text);
    await waitRun(runId, (x) => x.status !== "awaiting_approval" || x.actions.every((a: any) => a.id !== action.id || a.status !== "pending"));
  }
};
const buildOf = async (sid: string) => (await app.request(`/sessions/${sid}`)).body.session.build;
const mk = async (name: string) => {
  const r = await app.request("/resources", "POST", { kind: "agent", name, data: { prompt: `你是${name}。`, providerId, description: `${name}的说明` } });
  assert.equal(r.status, 201, r.text);
  const pub = await app.request(`/agents/${r.body.id}/publish`, "POST", {});
  assert.equal(pub.status, 200, pub.text);
  return r.body.id as string;
};
/** 一个已经发布收尾的 Agent 搭建会话（与 save_agent 发布后的标记一样） */
const endedSession = async (id: string, name: string, o: { endedBy?: "user" } = {}) => {
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  await updateRows("sessions", { id: sid }, { build: JSON.stringify({ kind: "agent", target: { id, name }, active: false, startedAt: 1, skillGiven: true, outcome: o.endedBy ? "ended" : "published", endedAt: 2, ...o }) });
  return sid;
};

const dailyId = await mk("投放日报");
const otherId = await mk("竞品监控");

test("发布收尾后接着改本会话的 Agent：get_agent / save_agent 仍可调，自动重新进入 Agent 搭建，保存发布后再次收尾", async () => {
  const turns: ScriptInput[] = [];
  model.setScript("kumi-agent", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    turns.push(i);
    const n = i.toolResults.length;
    if (n === 0) return { calls: [{ id: "r1", name: "get_agent", args: { id: dailyId } }] };
    if (n === 1) return { calls: [{ id: "r2", name: "save_agent", args: { id: dailyId, instructions: "你是投放日报。周末也要看。" } }] };
    return { text: "改好了" };
  });
  const sid = await endedSession(dailyId, "投放日报");
  const cards = await send(sid, "再让它周末也看看");
  assert.ok(turns[0].tools.includes("get_agent") && turns[0].tools.includes("save_agent"), "搭建外照样有 get_agent / save_agent");
  assert.ok(!turns[0].tools.includes("list_agent_options"), "搭建外只给改已有的两个工具");
  const last = turns[turns.length - 1];
  const got = resultOf(last, 0);
  assert.match(got.reentered ?? "", /重新进入 Agent 搭建/);
  assert.equal(got.name, "投放日报");
  assert.ok(last.tools.includes("list_agent_options"), "重新进入后换上整套搭建工具");
  const saved = resultOf(last, 1);
  assert.equal(saved.saved, true);
  assert.equal(saved.agent.id, dailyId);
  assert.equal(cards.length, 1, "保存照样要确认");
  const b = await buildOf(sid);
  assert.equal(b.kind, "agent");
  assert.equal(b.active, false, "保存发布后再次收尾");
  assert.equal(b.outcome, "published");
  assert.equal(b.target.id, dailyId);
});

test("搭建结束后改别的 Agent（用户没点名）：照样退回，不重新进入", async () => {
  const turns: ScriptInput[] = [];
  model.setScript("kumi-agent", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    turns.push(i);
    const n = i.toolResults.length;
    if (n === 0) return { calls: [{ id: "o1", name: "get_agent", args: { id: otherId } }] };
    if (n === 1) return { calls: [{ id: "o2", name: "save_agent", args: { id: otherId, instructions: "被改了" } }] };
    return { text: "先问一下" };
  });
  const sid = await endedSession(dailyId, "投放日报");
  const cards = await send(sid, "把那个改成每天两次");
  const last = turns[turns.length - 1];
  assert.match(bodyOf(last.toolResults[0].content), /没有动「竞品监控」/);
  assert.match(bodyOf(last.toolResults[1].content), /没有动「竞品监控」/);
  assert.equal(cards.length, 0, "都不弹确认卡");
  assert.equal((await buildOf(sid)).active, false, "没有进入搭建");
  const other = (await app.request(`/resources/${otherId}`)).body;
  assert.equal(other.data.prompt, "你是竞品监控。");
});

test("搭建结束后不能借 save_agent 新建：退回要先 start_build", async () => {
  const turns: ScriptInput[] = [];
  model.setScript("kumi-agent", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    turns.push(i);
    if (i.toolResults.length === 0) return { calls: [{ id: "n1", name: "save_agent", args: { name: "新的", description: "x", instructions: "你是新的。" } }] };
    return { text: "好" };
  });
  const sid = await endedSession(dailyId, "投放日报");
  const before = (await app.request("/resources")).body.filter((x: any) => x.kind === "agent").length;
  await send(sid, "再建一个");
  assert.match(bodyOf(turns[1].toolResults[0].content), /start_build/);
  assert.equal((await app.request("/resources")).body.filter((x: any) => x.kind === "agent").length, before, "没有新建");
  assert.equal((await buildOf(sid)).active, false);
});

test("用户自己点了「结束搭建」：搭建外不给 get_agent / save_agent", async () => {
  const turns: ScriptInput[] = [];
  model.setScript("kumi-agent", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    turns.push(i);
    return { text: "好" };
  });
  const sid = await endedSession(dailyId, "投放日报", { endedBy: "user" });
  await send(sid, "看看");
  assert.ok(!turns[0].tools.includes("get_agent"));
  assert.ok(!turns[0].tools.includes("save_agent"));
});
