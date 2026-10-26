/**
 * 学一下的 Kumi 工具 save_learnings（server/learn/tool.ts）：脚本化模型调它 → 确认卡（预览组件 learn，学到的 N 条）→
 * 勾掉一条后确认（修改后执行，args.skip）→ 只写勾着的；结果 details 带批次号；原话对不上不出卡、原因交回模型；
 * 每次都要确认（不给「以后自动执行」）。sqlite / pg 都跑。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns, eventsOfRun } from "./helpers/db.ts";
import { startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { learnSetup, MINUTES } from "./helpers/learn-setup.ts";

await setupTestDb("learn-tool");
const model = await startScriptedModel();
const env = await learnSetup();
after(async () => {
  await stopInflightRuns();
  await env.close();
  await model.close();
  await teardownTestDb();
});
const { repo } = await import("../server/db/data-source.ts");
const { LearnItems } = await import("../server/db/entities.ts");
const app = env.app;

const pr = await app.request("/resources", "POST", { kind: "provider", name: "Scripted", data: { protocol: "openai", baseUrl: model.base, model: "learn-model", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(pr.status, 201, pr.text);
let steps: ((i: ScriptInput) => any)[] = [];
let seenTools: string[] = [];
model.setScript("learn-model", (i) => {
  if (!/你是 Kumi/.test(i.system)) return { text: "标题" };
  seenTools = i.tools;
  const f = steps[i.toolResults.length];
  return f ? f(i) : { text: "记好了。" };
});
const call = (id: string, name: string, args: unknown) => () => ({ calls: [{ id, name, args }] });
const ARGS = {
  title: "双 11 复盘会纪要",
  source: { kind: "conversation" },
  same: 3,
  items: [
    { kind: "note", title: "文案不写「最低价」", after: "广告和落地页文案不写「最低价」「全网最低」", usage: "写文案时避开", quote: "文案不写最低价" },
    { kind: "preference", title: "周报按周日开始", after: "我的周报按周日开始算", usage: "只影响你的周报", quote: "我自己的周报按周日开始算" },
  ],
};

async function run(input: string, s: ((i: ScriptInput) => any)[], decide?: (act: any) => Record<string, unknown>) {
  steps = s;
  const sessionId = (await app.request("/sessions", "POST", {})).body.id;
  const r = await app.request(`/sessions/${sessionId}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  const acts: any[] = [];
  for (let n = 0; n < 5; n++) {
    const w = await app.waitRun(r.body.runId, (x: any) => x.status === "awaiting_approval" || x.status !== "running");
    if (w.status !== "awaiting_approval") break;
    for (const act of w.actions.filter((a: any) => a.status === "awaiting_approval" && !acts.some((x) => x.id === a.id))) {
      acts.push(act);
      const d = await app.request(`/actions/${act.id}/decision`, "POST", decide ? decide(act) : { approved: true });
      assert.equal(d.status, 200, d.text);
    }
  }
  const done = await app.waitRun(r.body.runId);
  const messages = (await app.request(`/sessions/${sessionId}`)).body.messages as any[];
  return { sessionId, runId: r.body.runId as string, acts, done, messages };
}

test("确认卡是「学到的 N 条」；勾掉一条后确认只写勾着的；结果 details 带批次号；每次都要确认", async () => {
  const r = await run(`学一下：\n${MINUTES}`, [call("l1", "save_learnings", ARGS)], (act) => ({ approved: true, args: { ...act.args, skip: [1] } }));
  assert.ok(seenTools.includes("save_learnings"), seenTools.join(","));
  assert.equal(r.acts.length, 1);
  const p = r.acts[0].preview;
  assert.equal(p.component, "learn");
  assert.equal(p.data.source, "双 11 复盘会纪要");
  assert.equal(p.data.same, 3);
  assert.deepEqual(p.data.items.map((x: any) => [x.kind, x.route, x.paragraph]), [["note", "team", 5], ["preference", "personal", 8]], "第 1 段是「学一下：」这一行");
  assert.deepEqual(p.editable, ["/skip"]);
  const ev = (await eventsOfRun(r.runId, "approval_required")).map((e: any) => JSON.parse(e.data));
  assert.equal(ev[0].alwaysAsk, true, "不给「以后自动执行」");
  const res = r.messages.find((m) => m.role === "toolResult" && m.data.toolCallId === "l1");
  assert.equal(res.data.details.kind, "learned");
  const rows = await repo(LearnItems).find({ where: { workspaceId: env.ws, batchId: res.data.details.batchId } });
  assert.deepEqual(rows.map((x) => x.kind), ["note"], "勾掉的偏好没写");
});

test("原话对不上：不出卡，原因交回模型（模型改好再调）", async () => {
  const bad = { ...ARGS, items: [{ ...ARGS.items[0], quote: "这句原文里根本没有" }] };
  const r = await run(`学一下：\n${MINUTES}`, [call("l2", "save_learnings", bad)]);
  assert.equal(r.acts.length, 0);
  const res = r.messages.find((m) => m.role === "toolResult" && m.data.toolCallId === "l2");
  assert.match(JSON.stringify(res.data.content), /quote 在原文里找不到/);
});

test("首轮工具满了：这个对话里还没有材料时学一下让位；贴了材料（多行文字 / 链接）的那一轮就有", async () => {
  const { _setFirstRoundToolsForTests } = await import("../server/engine/tools.ts");
  _setFirstRoundToolsForTests(10);
  try {
    await run("学一下", []);
    assert.ok(!seenTools.includes("save_learnings"), seenTools.join(","));
    await run("学一下 https://www.notion.so/team/q4-plan", []);
    assert.ok(seenTools.includes("save_learnings"));
    await run(`学一下：\n${MINUTES}`, []);
    assert.ok(seenTools.includes("save_learnings"));
  } finally {
    _setFirstRoundToolsForTests(null);
  }
});
