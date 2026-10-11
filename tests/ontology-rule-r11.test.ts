// 真实模型走查 11 严重 3：自动规则卡——
// ① 规则挂错类型（指标不能按这个类型逐个看）在出卡前退回，文案写显示名、改法写能挂的类型；
// ② 试跑报错（改得了的）不出卡，交给模型先改好；改不了的出卡但不能「开始运行」，原因里不露标识名；
// ③ 同一个对话里条件变了，卡上写「上一版」；标题里的数字和条件对不上时按条件重新生成；
// ④ 卡上写费用上限（这条规则每天最多分析几次、整个工作空间每天几次）。三库都跑。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { startFakePlatforms } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore } from "./helpers/ontology-live.ts";

await setupTestDb("ontology-rule-r11");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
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
const { Memberships } = await import("../server/db/entities.ts");
const R = await import("../server/ontology/rules.ts");
const { rulePreview } = await import("../server/ontology/rule-preview.ts");
const { staleTitle } = await import("../server/ontology/rule-tools.ts");
const { msgSay } = await import("../shared/ontology/readable.ts");

const ws = app.workspace;
const me = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ctx = { workspaceId: ws, userId: me, role: "owner" as const };
await addFakeIntegrations(ctx, fake);
const coreId = await publishDtcCore(ctx);

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "r11-model", contextWindow: 32000, maxRetries: 0 }, "k");
const agent = await created("agent", "投放分析", { prompt: "你是投放分析助手", providerId: provider.id, model: "r11-model", memoryEnabled: false, status: "draft", ontology: { ids: [coreId], actions: [] } });
let script: (i: ScriptInput) => any = () => ({ text: "好的" });
model.setScript("r11-model", (i) => script(i));
const toolText = (i: ScriptInput, n: number) => i.toolResults[n]?.content ?? "";
async function start(input: string, sessionId?: string) {
  const sid = sessionId ?? (await app.request("/sessions", "POST", { agentId: agent.id })).body.id;
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  return { sessionId: sid as string, runId: r.body.runId as string };
}
const waiting = (runId: string) => app.waitRun(runId, (r) => r.status === "awaiting_approval" || !["running"].includes(r.status));
const WHERE = (n: number) => `daysInRow('platform_roas', '<', 1.5) >= ${n}`;

test("挂错类型：指标不能按「每日花费」逐个看——不出卡，退回写显示名和能挂的类型；模型改成广告活动后出卡", async () => {
  // 服务层：错误文案只有显示名
  await assert.rejects(R.checkRuleDraft(ctx, coreId, { when: { type: "ad_spend_daily", where: WHERE(3) }, then: [{ notify: ["creator"] }] }), (e: any) => {
    assert.equal(e.code, "rule_type_mismatch");
    assert.doesNotMatch(e.message, /ad_spend_daily|platform_roas|marketing_initiative/, e.message);
    assert.match(e.message, /广告活动/);
    assert.deepEqual(e.details.types.map((x: any) => x.name).sort(), ["campaign", "marketing_initiative"]);
    return true;
  });
  let refusal = "";
  let calls = 0;
  script = (i) => {
    calls++;
    if (!i.toolResults.length) return { calls: [{ id: "c1", name: "create_rule", args: { title: "ROAS 连续走低", when: { type: "ad_spend_daily", where: WHERE(3) } } }] };
    if (i.toolResults.length === 1) {
      refusal = toolText(i, 0);
      return { calls: [{ id: "c2", name: "create_rule", args: { title: "ROAS 连续走低", when: { type: "campaign", where: WHERE(3) } } }] };
    }
    return { text: "好了" };
  };
  const { runId } = await start("ROAS 连续 3 天低于 1.5 时按广告活动逐个提醒我");
  const w = await waiting(runId);
  assert.equal(w.status, "awaiting_approval", w.error);
  assert.match(refusal, /type 写 "campaign"/, refusal);
  assert.equal(w.actions.length, 1, "只出了改好的那张卡");
  assert.equal(w.actions[0].args.when.type, "campaign");
  const d = w.actions[0].preview.data;
  assert.ok(!d.blocked, JSON.stringify(d.backtest));
  // ④ 费用上限：这条规则每天最多 3 次、工作空间每天默认 20 次
  assert.deepEqual(d.quota, { perRule: 3, workspace: 20 });
  assert.equal((await app.request(`/actions/${w.actions[0].id}/decision`, "POST", { approved: false })).status, 200);
  await app.waitRun(runId);
  void calls;
});

test("同一个对话里条件变了：卡上写「上一版」；标题里的数字对不上条件时按条件重新生成", async () => {
  script = (i) => (i.toolResults.length ? { text: "好" } : { calls: [{ id: "c1", name: "create_rule", args: { title: "ROAS 连续 3 天低于 1.5", when: { type: "campaign", where: WHERE(3) } } }] });
  const first = await start("ROAS 连续 3 天低于 1.5 提醒我");
  const w1 = await waiting(first.runId);
  assert.equal(w1.status, "awaiting_approval", w1.error);
  assert.ok(!w1.actions[0].preview.data.previous, "第一张没有上一版");
  assert.equal(w1.actions[0].preview.data.title, "ROAS 连续 3 天低于 1.5");
  await app.request(`/actions/${w1.actions[0].id}/decision`, "POST", { approved: false });
  await app.waitRun(first.runId);
  // 第二版：模型把条件换成 5 天、标题没改
  script = (i) => (i.toolResults.length ? { text: "好" } : { calls: [{ id: "c2", name: "create_rule", args: { title: "ROAS 连续 3 天低于 1.5", when: { type: "campaign", where: WHERE(5) } } }] });
  const second = await start("再试一次", first.sessionId);
  const w2 = await waiting(second.runId);
  assert.equal(w2.status, "awaiting_approval", w2.error);
  const d = w2.actions[0].preview.data;
  assert.match(msgSay(d.previous, "zh"), /连续 3 天/);
  assert.match(msgSay(d.sentence, "zh"), /连续 5 天/);
  assert.match(d.title, /5/);
  assert.doesNotMatch(d.title, /\b3\b/);
  await app.request(`/actions/${w2.actions[0].id}/decision`, "POST", { approved: false });
  await app.waitRun(second.runId);
  assert.equal(staleTitle("单客成本连续 3 天高于 50", "最近 7 天单客成本高于 50 的门店"), true);
  assert.equal(staleTitle("单客成本连续走高", "单客成本连续 3 天高于 50"), false);
  assert.equal(staleTitle("花费超过 10,000", "花费高于 10000"), false);
});

test("试跑报错：卡上的原因写显示名（不露标识名），并标成不能开始运行；有 onFixable 时交给模型", async () => {
  const c = await R.checkRuleDraft(ctx, coreId, { when: { type: "campaign", where: WHERE(3) }, then: [{ notify: ["creator"] }] });
  // 绕过建规则的检查，直接让试跑按「每日花费」逐个算：指标不能按它分组
  const draft = { title: "x", when: { type: "ad_spend_daily", where: WHERE(3) }, then: [{ notify: ["creator"] }] } as any;
  const base = { op: "create" as const, ontologyId: coreId, ontologyName: "共享核心", draft, createdBy: me, level: c.level, tz: c.tz, rt: c.rt, locale: "zh" as const, agentName: () => undefined, sessionId: "s_x" };
  const view: any = await rulePreview(ctx, base);
  const d = view.data;
  assert.ok(d.blocked, "不能开始运行");
  const text = msgSay(d.backtest.failed, "zh");
  assert.match(text, /^试跑没能完成：/);
  assert.doesNotMatch(text, /ad_spend_daily|platform|campaign|marketing_initiative|store_event/, text);
  assert.match(text, /广告活动/);
  let handed = "";
  await assert.rejects(
    rulePreview(ctx, {
      ...base,
      onFixable: (_e, readable) => {
        handed = readable;
        throw new Error("refused");
      },
    }),
    /refused/,
  );
  assert.match(handed, /广告活动/);
});
