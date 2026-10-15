/**
 * 运行保护误判与重写后的元叙述（fix/guard-misfire-1016，真实复测 2026-10-16，会话 session_ad88c4ec…）：
 *   - 全新会话只问「上周 ROAS 最差的 3 个活动」，第一稿末尾一句提议「（真要停投或改预算，我会把动作准备好、由你在确认卡上点确认。）」
 *     被 phantomCard 当成「声称有确认卡」→ 补了一轮重写提醒 → 重写稿开头写「我上一条说「…」，但这一轮我还没有发起任何操作」。
 *   - 修法：提议 / 条件句（真要…、要的话…、我会把…准备好）不算声称已经出卡；重写提醒写明直接给出改好的回答、不提之前的版本；
 *     重写稿还带元叙述（「我上一条说」）时不用它：保留原回答，只删掉声称出卡的那句（会话详情与运行中一致）。
 * 夹具是那次的真实回答文本。sqlite / pg 都跑。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns, eventsOfRun } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { TOOL_REMINDERS } from "../shared/run-guard.ts";

/** 真实复测的第一稿（被误判的那段） */
const DRAFT =
  "这 3 个只是排名里的前 3 名——值为 0 的活动实际共有 39 个（同值按花费从大到小取），另有 69 个无花费的活动不参与排名，所以「最差」这一档其实还有一批同分的活动。\n\n从数字上看，这三个的共同点是有花费、转化价值为 0（合计 819.12 USD），和上周整体 ROAS（平台口径）2.45 差得很远。\n\n需要的话我可以接着做两件事：\n1. 按天拆开这三个活动，看花费是集中在某几天还是全程没起量；\n2. 把 39 个零转化活动按花费排一遍，选出值得先处理的那批。\n\n要不要我先做哪个？（真要停投或改预算，我会把动作准备好、由你在确认卡上点确认。）";
/** 真实复测的重写稿（带元叙述） */
const REWRITE =
  "我上一条说「我会把动作准备好、由你在确认卡上点确认」，但这一轮我还没有发起任何操作——如果你要停投或改预算，告诉我具体哪个活动、怎么调，我再去调动作、系统会弹出确认卡让你确认。\n\n回到上周的结果：ROAS 最差的 3 个活动是那三个转化价值为 0 的（合计花费 819.12 USD，ROAS（平台口径）0，10/5–10/11，平台口径 v1，截至 10/16 06:47 实时查询，只含 Meta；平台数据可能还在更新）。同分的零转化活动一共有 39 个，另有 69 个无花费的不参与排名。\n\n下一步我可以做：按天拆开这三个活动看花费集中在哪几天，或者把 39 个零转化活动按花费排一遍挑出先处理的那批。要哪个？";

await setupTestDb("guard-misfire-1016");
const lg = await import("../server/engine/loop-guard.ts");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
let script: (i: ScriptInput) => any = () => ({ text: "好" });
model.setScript("mf-model", (i) => (i.tools.length ? script(i) : { text: "会话" }));
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "mf-model", contextWindow: 32000, maxRetries: 0 }, "k");
const agent = await created("agent", "助手", { prompt: "你是一名营销助手。", providerId: provider.id, model: "mf-model", memoryEnabled: false });
assert.equal((await app.request(`/agents/${agent.id}/publish`, "POST", {})).status, 200);
const textOf = (m: any) => (typeof m?.content === "string" ? m.content : (m?.content ?? []).map((b: any) => b.text ?? "").join(""));

test("提议 / 条件句不算声称已经出卡：真实第一稿不触发 phantomCard；真的声称有卡照样认", () => {
  assert.equal(lg.claimsConfirmCard(DRAFT), false);
  assert.equal(lg.claimsConfirmCard("要的话我可以把暂停准备好，到时候你在确认卡上点确认就行。"), false);
  assert.equal(lg.claimsConfirmCard("如果要删，下面会出一张确认卡。"), false);
  assert.equal(lg.claimsConfirmCard("If you want, I can prepare it and you'd click Allow on the card below."), false);
  assert.ok(lg.claimsConfirmCard("好的，下面这张确认卡里列出来要删的旧条目，你点允许就行。"));
  assert.ok(lg.claimsConfirmCard("要删的两条都在这张确认卡里列出来了"));
  assert.ok(lg.claimsConfirmCard("Please review the confirmation card below."));
  const rec = { runId: "r-misfire", tc: { labels: new Map([["onto_pause_campaign", "x"]]), approvalPolicy: new Map([["onto_pause_campaign", () => true]]), showCard: true, askUser: "on" }, locale: "zh" } as never;
  const n = lg.askNudgeFor(rec, [{ role: "user", content: "上周 ROAS 最差的 3 个活动" }, { role: "assistant", content: [{ type: "text", text: DRAFT }], stopReason: "stop" }] as never);
  assert.notEqual(n?.kind, "phantomCard");
});

test("元叙述：重写稿里「我上一条说…」「my previous answer」算；正常回答里的「你刚才在确认卡上允许了」不算", () => {
  assert.ok(lg.metaNarration(REWRITE));
  assert.ok(lg.metaNarration("As I said in my previous answer, the card is not shown yet."));
  assert.ok(lg.metaNarration("前の回答で書いたとおり、まだ操作はしていません。"));
  assert.ok(!lg.metaNarration("你刚才已经在确认卡上允许了，两条都删好了。"));
  assert.ok(!lg.metaNarration(DRAFT));
});

test("重写提醒写明：直接给出改好的回答，不要提到之前的版本（三语）", () => {
  for (const kind of ["phantomCard", "confirmedCard"] as const) {
    assert.match(TOOL_REMINDERS[kind].zh, /直接给出改好的回答/, kind);
    assert.match(TOOL_REMINDERS[kind].zh, /不要提到之前的版本/, kind);
    assert.match(TOOL_REMINDERS[kind].en, /do not mention the earlier version/i, kind);
    assert.match(TOOL_REMINDERS[kind].ja, /前の版には触れない/, kind);
  }
});

test("删掉声称出卡的那句：只删那一句，其余原样", () => {
  const text = "已经查好了三个活动。下面这张确认卡里列出来要删的旧条目，你点允许就行。需要的话我还可以按天拆开看。";
  assert.equal(lg.stripCardClaims(text), "已经查好了三个活动。需要的话我还可以按天拆开看。");
});

// ---------------------------------------------------------------- 端到端：重写稿还带元叙述 → 保留原回答，只删声称出卡的那句

test("真实第一稿：不补重写提醒，回答原样保留", async () => {
  let turn = 0;
  script = () => (++turn, { text: DRAFT });
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "上周 ROAS 最差的 3 个活动" });
  await app.waitRun(r.body.runId);
  assert.equal(turn, 1, "没有补一轮");
  const detail = await app.request(`/sessions/${s.body.id}`);
  assert.deepEqual(detail.body.messages.filter((m: any) => m.role === "assistant").map(textOf), [DRAFT]);
});

test("真的声称有卡、重写稿却带元叙述：保留原回答、只删声称出卡的那句；重写稿不显示（会话详情与运行中一致）", async () => {
  const original = "已经查好了三个活动，转化价值都是 0。下面这张确认卡里列出来要暂停的活动，你点允许就行。需要的话我还可以按天拆开看。";
  let turn = 0;
  script = () => (++turn === 1 ? { text: original } : { text: REWRITE });
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "上周 ROAS 最差的 3 个活动" });
  await app.waitRun(r.body.runId);
  assert.equal(turn, 2, "补了一轮重写");
  const detail = await app.request(`/sessions/${s.body.id}`);
  const answers = detail.body.messages.filter((m: any) => m.role === "assistant").map(textOf);
  assert.deepEqual(answers, ["已经查好了三个活动，转化价值都是 0。需要的话我还可以按天拆开看。"]);
  // 运行中：重写稿去掉，原回答（删了那句）重新显示
  const saved = (await eventsOfRun(r.body.runId, "message_saved")).map((e: any) => JSON.parse(e.data));
  const rewrite = saved.find((m: any) => m.role === "assistant" && /我上一条说/.test(textOf(m)));
  const restored = saved.filter((m: any) => m.role === "assistant" && textOf(m) === answers[0]);
  assert.ok(rewrite && restored.length === 1, JSON.stringify(saved.map((m: any) => [m.id, textOf(m).slice(0, 20)])));
  const hidden = (await eventsOfRun(r.body.runId, "message_hidden")).map((e: any) => JSON.parse(e.data));
  assert.ok(hidden.some((h: any) => h.id === rewrite.id), JSON.stringify(hidden));
});
