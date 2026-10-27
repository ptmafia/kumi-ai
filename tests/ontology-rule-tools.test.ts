// 自动规则的对话入口（本体 P1 计划 N7，设计 §4.2、§4.7）：脚本化模型 + 假平台 + 测试时钟，端到端——
// 一句话「ROAS 连续 3 天低于 1.5 提醒我」→ create_rule 确认卡（一句话、试跑「过去 30 天会提醒 2 次」、现在符合的 1 个不补发）→ 允许 →
// 规则建成 → 测试时钟到第二天 9:00 检查 → 通知 → 抽屉 / 通知 / 会话页头的接口停掉。另测：修改后执行（改阈值）生效、
// 成员只能建只提醒自己的、自动执行要动作可自动执行、评估运行没有规则工具、抽屉分组与即改即存、segmentUsage 的规则数。三库都跑。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { startFakePlatforms, metaCampaignId, type MetaInsight } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore } from "./helpers/ontology-live.ts";

await setupTestDb("ontology-rule-tools");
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
const { Memberships, Notifications, OntoRules, OntoRuleRuns, Audit } = await import("../server/db/entities.ts");
const sched = await import("../server/engine/scheduler.ts");
const R = await import("../server/ontology/rules.ts");
const { objectId } = await import("../shared/ontology/ids.ts");

const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" });
const me = ownerRow!.userId;
const ctx = { workspaceId: ws, userId: me, role: "owner" as const };
await addFakeIntegrations(ctx, fake);
const coreId = await publishDtcCore(ctx, (d) => {
  d.segments = [{ name: "ungrouped", title: "未归组的活动", on: "campaign", where: "!exists(link.initiative_campaigns)" }];
  d.actions = [{ name: "rename_campaign", title: "改名", on: "marketing_initiative", kind: "internal", op: "update", parameters: { type: "object", properties: { name: { type: "string" } } } }] as never;
});

// ── 假数据：三个 Meta 广告活动，2026-09-20 起每天的花费与转化价值（ROAS = 价值 ÷ 花费） ──
// A：10-14..10-16、10-28..10-30 ROAS 1.0（两次连续 3 天低于 1.5）；B：11-09..11-11 ROAS 1.0（现在符合）；C：一直 3.0，后面造一次跌破
const DAY = 86_400_000;
const day = (s: string, n: number) => new Date(Date.parse(`${s}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const IDS = { A: "m1", B: "m2", C: "m3" } as const;
const NAME = { A: "春季拉新 A", B: "品牌词 B", C: "新品测试 C" } as const;
const low: Record<string, Set<string>> = { A: new Set(["2026-10-14", "2026-10-15", "2026-10-16", "2026-10-28", "2026-10-29", "2026-10-30"]), B: new Set(["2026-11-09", "2026-11-10", "2026-11-11"]), C: new Set() };
function seed() {
  fake.meta.campaigns.splice(0, Infinity, ...(["A", "B", "C"] as const).map((k) => ({ id: metaCampaignId(IDS[k]), name: NAME[k], status: "ACTIVE" })));
  const rows: MetaInsight[] = [];
  for (let i = 0; i < 60; i++) {
    const d = day("2026-09-20", i);
    for (const k of ["A", "B", "C"] as const) rows.push({ campaign_id: metaCampaignId(IDS[k]), campaign_name: NAME[k], date_start: d, spend: "100", account_currency: "CNY", action_values: [{ action_type: "purchase", value: low[k].has(d) ? "100" : "300" }] });
  }
  fake.meta.insights.splice(0, Infinity, ...rows);
  fake.google.campaigns.splice(0, Infinity);
  fake.google.rows.splice(0, Infinity);
}
seed();
const oid = (k: keyof typeof IDS) => objectId(ws, "campaign", `meta|${metaCampaignId(IDS[k])}`);

// 2026-11-12 08:00 Asia/Shanghai（今天 9:00 的检查还没到）
const H = 3_600_000;
const T0 = Date.parse("2026-11-12T00:00:00Z");
let clock = T0;
sched._setSchedulerClock(() => clock);

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "rule-model", contextWindow: 32000, maxRetries: 0 }, "k");
const agent = await created("agent", "投放分析", { prompt: "你是投放分析助手", providerId: provider.id, model: "rule-model", memoryEnabled: false, status: "draft", ontology: { ids: [coreId], actions: [] } });

let script: (i: ScriptInput) => any = () => ({ text: "好的" });
model.setScript("rule-model", (i) => script(i));
const WHERE = "daysInRow('platform_roas', '<', 1.5) >= 3";

async function start(input: string, as?: { cookie?: string }) {
  const s = await app.request("/sessions", "POST", { agentId: agent.id }, as);
  assert.equal(s.status, 201, s.text);
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input }, as);
  assert.equal(r.status, 201, r.text);
  return { sessionId: s.body.id as string, runId: r.body.runId as string };
}
const waiting = (runId: string) => app.waitRun(runId, (r) => r.status === "awaiting_approval" || !["running"].includes(r.status));
const toolText = (i: ScriptInput, n: number) => i.toolResults[n]?.content ?? "";

test("一句话建规则：确认卡带一句话、试跑「过去 30 天会提醒 2 次」、现在符合的 1 个下一次检查就提醒；允许后建成，第二天 9:00 检查提醒当时符合的（按状态，已经在里面的也提醒），停掉后不再检查", async () => {
  let tools: string[] = [];
  let system = "";
  script = (i) => {
    if (!i.toolResults.length) {
      tools = i.tools;
      system = i.system;
      return { calls: [{ id: "c_rule", name: "create_rule", args: { title: "ROAS 连续走低", when: { type: "campaign", where: WHERE }, then: [{ notify: ["me"] }] } }] };
    }
    return { text: "规则建好了。" };
  };
  const { sessionId, runId } = await start("ROAS 连续 3 天低于 1.5 提醒我");
  const w = await waiting(runId);
  assert.equal(w.status, "awaiting_approval", w.error);
  assert.ok(["create_rule", "update_rule", "pause_rule", "list_rules"].every((t) => tools.includes(t)), tools.join(","));
  assert.match(system, /create_rule/, "系统提示词的本体规则里有一句「想被提醒时用 create_rule」");
  const act = w.actions[0];
  assert.equal(act.preview.component, "ontology_rule");
  const d = act.preview.data;
  assert.equal(d.op, "create");
  // 句子与能改的数字标签是结构（N9a-2）：确认卡按界面语言显示，切换语言跟着变
  const { msgSay } = await import("../shared/ontology/readable.ts");
  assert.equal(msgSay(d.sentence, "zh"), "每天 09:00 检查：当出现 ROAS（平台口径）连续 3 天低于 1.5 的广告活动时，通知我。");
  assert.match(msgSay(d.sentence, "en"), /^Checked daily at 09:00: /);
  assert.deepEqual(d.knobs.slice(0, 2).map((k: any) => msgSay(k.label, "en")), ["ROAS（平台口径）", "Days in a row"]);
  assert.doesNotMatch(msgSay(d.knobs[2].label, "en"), /检查/);
  // 试跑：A 两次（10-17、10-31），B 在 11-11 还只有 2 天
  assert.equal(d.backtest.count, 2, JSON.stringify(d.backtest));
  assert.deepEqual(d.backtest.fires.map((f: any) => [f.day, f.objects.map((o: any) => o.title)]), [["2026-10-31", [NAME.A]], ["2026-10-17", [NAME.A]]]);
  assert.deepEqual(d.current, { count: 1, titles: [NAME.B], truncated: false, byState: true }, "按状态提醒：现在符合的下一次检查就提醒");
  assert.deepEqual(d.knobs.map((k: any) => [k.key, k.value]), [["where:0", 1.5], ["where:1", 3], ["time", "09:00"]]);
  assert.deepEqual(d.sources, { platforms: ["Meta", "Google Ads"], calls: 2 }, "广告活动来自 Meta 与 Google Ads：每次检查约 2 次调用");
  assert.equal(d.recipients.canOthers, true);
  assert.equal(d.agent.name, "投放分析", "没开分析时卡上可以打开：默认请自己");
  assert.equal(d.agent.on, false);
  assert.deepEqual(act.preview.editable, ["/when", "/check", "/then"]);
  // 允许
  const r = await app.request(`/actions/${act.id}/decision`, "POST", { approved: true });
  assert.equal(r.status, 200, r.text);
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  const rules = (await repo(OntoRules).find({ where: { workspaceId: ws } })).map(R.ruleRecordOf);
  assert.equal(rules.length, 1);
  const rule = rules[0];
  assert.equal(rule.title, "ROAS 连续走低");
  assert.deepEqual(rule.then, [{ notify: ["creator"] }]);
  assert.equal(rule.lastCheckAt, clock, "确认时记了基线");
  const audit = await repo(Audit).findOne({ where: { workspaceId: ws, action: "ontology.rule.create" } });
  assert.equal(JSON.parse(audit!.detail).via, "tool");

  // 第二天：C 在 11-10..11-12 跌破、B 还在里面 → 11-13 09:00 检查两个都提醒（按状态：已经在里面的 B 也提醒，本体实测 2026-10-27 卡点 6）
  for (const x of ["2026-11-10", "2026-11-11", "2026-11-12"]) low.C.add(x);
  low.B.add("2026-11-12");
  seed();
  clock = Date.parse("2026-11-13T01:00:00Z");
  const res = await R.checkDueRules({ workspaceId: ws, userId: "system", role: "owner", system: true }, coreId, clock);
  assert.equal(res.fired, 2);
  const notes = (await repo(Notifications).find({ where: { workspaceId: ws, userId: me, kind: "ontology_rule" } })).map((n) => JSON.parse(n.data));
  assert.equal(notes.length, 1);
  // 对象编号连同这次的数一起存（首页「今天」与对话复用，fix/jobs-today）
  assert.deepEqual(
    [...notes[0].items].sort((a: any, b: any) => a.title.localeCompare(b.title)),
    [
      { oid: oid("B"), title: NAME.B, values: { "daysInRow:platform_roas<1.5": 4 } },
      { oid: oid("C"), title: NAME.C, values: { "daysInRow:platform_roas<1.5": 3 } },
    ].sort((a, b) => a.title.localeCompare(b.title)),
  );

  // 抽屉：我建的一条，今天提醒 1 次；句子里能改的数字
  const ov = await app.request(`/ontology/core/rules`, "GET");
  assert.equal(ov.status, 200, ov.text);
  assert.equal(ov.body.rules.length, 1);
  assert.equal(ov.body.rules[0].group, "mine");
  assert.equal(ov.body.rules[0].todayFired, 1, "今天提醒了 1 次（一次检查）");
  assert.equal(ov.body.rules[0].canManage, true);
  assert.equal(ov.body.editAgent.name, "Kumi", "在会话里修改交给 Kumi（S1-4）");
  const runs = await app.request(`/ontology/rules/${rule.id}/runs`, "GET");
  assert.equal(runs.body.runs[0].count, 2);
  assert.deepEqual([...runs.body.runs[0].objects].map((o: any) => o.title).sort(), [NAME.B, NAME.C].sort());

  // 停掉（抽屉开关 / 会话页头同一个接口）：到点不检查，运行记录写一条「已暂停」（计划 M.2 第 7 段）
  const p = await app.request(`/ontology/rules/${rule.id}`, "PATCH", { status: "paused" });
  assert.equal(p.status, 200, p.text);
  assert.equal(p.body.status, "paused");
  clock = Date.parse("2026-11-14T01:00:00Z");
  await repo(OntoRules).update({ id: rule.id }, { nextCheckAt: clock });
  const before = await repo(OntoRuleRuns).count({ where: { workspaceId: ws, ruleId: rule.id } });
  const res2 = await R.checkDueRules({ workspaceId: ws, userId: "system", role: "owner", system: true }, coreId, clock);
  assert.equal(res2.checked, 0);
  assert.equal(await repo(OntoRuleRuns).count({ where: { workspaceId: ws, ruleId: rule.id } }), before + 1);
  const pausedRuns = await app.request(`/ontology/rules/${rule.id}/runs`, "GET");
  assert.equal(pausedRuns.body.runs[0].status, "paused");
  void sessionId;
});

test("修改后执行：卡上把阈值改成 1.2、检查时间改成 10:00，建成的规则用改后的", async () => {
  clock = T0;
  script = (i) => (i.toolResults.length ? { text: "好" } : { calls: [{ id: "c_rule2", name: "create_rule", args: { title: "ROAS 很低", when: { type: "campaign", where: WHERE }, then: [{ notify: ["creator"] }] } }] });
  const { runId } = await start("ROAS 连续 3 天低于 1.5 提醒我");
  const w = await waiting(runId);
  const act = w.actions[0];
  const args = JSON.parse(JSON.stringify(act.args));
  args.when.where = "daysInRow('platform_roas', '<', 1.2) >= 3";
  args.check = "daily@10:00";
  const r = await app.request(`/actions/${act.id}/decision`, "POST", { approved: true, args });
  assert.equal(r.status, 200, r.text);
  assert.equal((await app.waitRun(runId)).status, "completed");
  const rule = (await repo(OntoRules).find({ where: { workspaceId: ws, title: "ROAS 很低" } })).map(R.ruleRecordOf)[0];
  assert.deepEqual(rule.when, { type: "campaign", where: "daysInRow('platform_roas', '<', 1.2) >= 3" });
  assert.equal(rule.check, "daily@10:00");
  // 抽屉里即改即存：阈值改回 1.5、检查时间 08:30
  const p = await app.request(`/ontology/rules/${rule.id}`, "PATCH", { numbers: { "where:0": 1.5, time: "08:30" } });
  assert.equal(p.status, 200, p.text);
  const after1 = R.ruleRecordOf((await repo(OntoRules).findOneBy({ id: rule.id }))!);
  assert.equal((after1.when as { where: string }).where, WHERE);
  assert.equal(after1.check, "daily@08:30");
  assert.equal((await app.request(`/ontology/rules/${rule.id}`, "PATCH", { numbers: { time: "25:00" } })).status, 400);
  // 静默 7 天、删除
  assert.equal((await app.request(`/ontology/rules/${rule.id}`, "PATCH", { snooze: { days: 7 } })).body.status, "snoozed");
  assert.equal((await app.request(`/ontology/rules/${rule.id}`, "DELETE")).status, 200);
  assert.equal(await repo(OntoRules).countBy({ id: rule.id }), 0);
});

test("规则标题：用户给的标题照用（titleFromUser，标题里的数字和条件对不上也不改写）；没给时按条件生成，不在「09:00」的冒号处截断（走查 P2-6）", async () => {
  clock = T0;
  let def: any = null;
  let system = "";
  const build = async (args: Record<string, unknown>) => {
    script = (i) => {
      if (i.toolResults.length) return { text: "好" };
      def = i.toolDefs.find((t: any) => (t.function?.name ?? t.name) === "create_rule");
      system = i.system;
      return { calls: [{ id: `c_t${Math.random().toString(36).slice(2, 8)}`, name: "create_rule", args: { when: { type: "campaign", where: WHERE }, then: [{ notify: ["creator"] }], ...args } }] };
    };
    const { runId } = await start("ROAS 连续 3 天低于 1.5 提醒我");
    const w = await waiting(runId);
    assert.equal(w.status, "awaiting_approval", w.error);
    const before = new Set((await repo(OntoRules).find({ where: { workspaceId: ws } })).map((x) => x.id));
    const r = await app.request(`/actions/${w.actions[0].id}/decision`, "POST", { approved: true });
    assert.equal(r.status, 200, r.text);
    assert.equal((await app.waitRun(runId)).status, "completed");
    const fresh = (await repo(OntoRules).find({ where: { workspaceId: ws } })).filter((x) => !before.has(x.id)).map(R.ruleRecordOf);
    assert.equal(fresh.length, 1);
    return fresh[0];
  };
  // 用户说「这条规则的标题叫「[走查] ROAS 预警 7」」：7 不在条件里，旧逻辑当成过时标题换掉了
  const named = await build({ title: "[走查] ROAS 预警 7", titleFromUser: true });
  assert.equal(named.title, "[走查] ROAS 预警 7");
  // 参数、工具描述、系统提示词都写清：用户给了标题就照用
  const fn = def?.function ?? def;
  assert.ok(fn?.parameters?.properties?.titleFromUser, JSON.stringify(fn?.parameters?.properties ?? {}));
  assert.match(fn.description, /用户给了.*标题/);
  assert.match(system, /titleFromUser/);
  // 没给标题：按条件生成，开头不是「00 检查：」
  const auto = await build({});
  assert.doesNotMatch(auto.title, /^00|检查/, auto.title);
  assert.match(auto.title, /^当出现 ROAS/);
  // 模型自己写的、数字和条件对不上的标题（没标 titleFromUser）照旧按条件改写
  const stale = await build({ title: "ROAS 连续 5 天走低" });
  assert.match(stale.title, /^当出现 ROAS/);
  for (const x of [named, auto, stale]) await R.deleteRule(ctx, x.id);
});

test("建不了的规则不发确认卡，原因交给模型：自动执行要动作标了可自动执行；成员只能建只提醒自己的", async () => {
  let refusal = "";
  script = (i) => {
    if (!i.toolResults.length) return { calls: [{ id: "c_auto", name: "create_rule", args: { when: { segment: "ungrouped", on: "enter" }, then: [{ notify: ["creator"] }, { action: "rename_campaign", mode: "auto" }] } }] };
    refusal = toolText(i, 0);
    return { text: "这条建不了。" };
  };
  const { runId } = await start("出现没归组的活动时自动改名");
  const w = await app.waitRun(runId);
  assert.equal(w.status, "completed", w.error);
  assert.equal(w.actions.length, 0, "没有确认卡");
  assert.match(refusal, /可在自动规则里自动执行/);
  // 成员：只能提醒自己（服务层同一套检查）
  const member = await app.addMember("member");
  const memberId = (await repo(Memberships).find({ where: { workspaceId: ws, role: "member" } }))[0].userId;
  const mctx = { workspaceId: ws, userId: memberId, role: "member" as const };
  await assert.rejects(R.checkRuleDraft(mctx, coreId, { when: { segment: "ungrouped", on: "enter" }, then: [{ notify: ["owner"] }] }), (e: any) => e.status === 403);
  const ok = await R.checkRuleDraft(mctx, coreId, { when: { segment: "ungrouped", on: "enter" }, then: [{ notify: ["creator"] }] });
  assert.equal(ok.level, "view");
  void member;
});

test("评估运行（基准问题评估）没有规则工具；分群的用量写真实的规则数", async () => {
  const { compileOntologyRuleTools } = await import("../server/ontology/rule-tools.ts");
  const kit = { check: async () => {}, markReadOnly: () => {}, markIdempotent: () => {}, textResult: (x: unknown) => x } as never;
  assert.deepEqual(await compileOntologyRuleTools({ ctx, agentId: agent.id, ontologyEval: { id: coreId, draft: false } } as never, kit), []);
  const { segmentUsage } = await import("../server/ontology/segments.ts");
  assert.equal((await segmentUsage(ctx, coreId, "ungrouped")).rules, 0);
  const r = await R.createRule(ctx, coreId, { when: { segment: "ungrouped", on: "enter" }, then: [{ notify: ["creator"] }] });
  await R.createRule(ctx, coreId, { when: { metric: { name: "spend", period: "today", op: ">", value: 1, segment: "ungrouped" } }, then: [{ notify: ["creator"] }] });
  assert.equal((await segmentUsage(ctx, coreId, "ungrouped")).rules, 2);
  await R.deleteRule(ctx, r.id);
});

test("automation 会话的页头：哪条规则、这次为什么触发；看不到的人没有", async () => {
  const { automationInfo } = await import("../server/ontology/rule-routes.ts");
  const rule = await R.createRule(ctx, coreId, { title: "大促提醒", when: { segment: "ungrouped", on: "enter" }, then: [{ notify: ["creator"] }] });
  await repo(OntoRuleRuns).insert({ id: "rrun_x", workspaceId: ws, ruleId: rule.id, at: clock, status: "ok", hits: 2, fired: JSON.stringify({ objects: [{ oid: oid("A"), title: NAME.A }, { oid: oid("B"), title: NAME.B }], count: 2, debounced: 0, recipients: {}, notes: [] }), actions: "[]", sessionId: "sess_auto", reviewIds: null, error: null, cost: null });
  const info = await automationInfo(ctx, "sess_auto");
  assert.deepEqual(info, { ruleId: rule.id, ontologyId: coreId, title: "大促提醒", status: "active", canManage: true, why: { count: 2, titles: [NAME.A, NAME.B] } });
  assert.equal(await automationInfo(ctx, "sess_none"), null);
});

test("单一主助手 S1-4：「交给 AI 分析」不依赖绑定——没有 Agent 绑定这个本体时默认请 Kumi；有绑定的专用 Agent 时照旧请它", async () => {
  const { defaultAgent } = await import("../server/ontology/rule-tools.ts");
  const { kumiAgentId } = await import("../server/engine/kumi.ts");
  const kumi = await kumiAgentId(ctx);
  const kumiCfg = { system: "kumi", ontology: { ids: [coreId], actions: [] } } as never;
  assert.deepEqual(await defaultAgent({ ctx, agentId: kumi } as never, kumiCfg, "ontology_unbound"), { id: kumi, name: "Kumi" });
  assert.equal((await defaultAgent({ ctx, agentId: kumi } as never, kumiCfg, coreId))?.id, agent.id);
});

test("只在刚跌破时提醒要用户亲口说过（本体实测 2026-10-27 卡点 6）：crossing 没带原话退回，带了对得上的原话出卡、句子写「新出现」，建成后按跨越提醒", async () => {
  const when = { metric: { name: "platform_roas", period: "yesterday", op: "<", value: 1.5, of: "campaign", crossing: true } };
  let refusal = "";
  script = (i) => {
    if (!i.toolResults.length) return { calls: [{ id: "c_x1", name: "create_rule", args: { when, then: [{ notify: ["creator"] }] } }] };
    refusal = toolText(i, 0);
    return { text: "改一下。" };
  };
  const a = await start("每天早上告诉我 ROAS 低于 1.5 的活动");
  const wa = await app.waitRun(a.runId);
  assert.equal(wa.actions.length, 0, "没带原话：不出卡");
  assert.match(refusal, /crossingQuote/);
  assert.match(refusal, /默认按状态提醒/);
  // 用户确实说了「刚跌破」：带上原话就出卡
  script = (i) => (!i.toolResults.length ? { calls: [{ id: "c_x2", name: "create_rule", args: { when, crossingQuote: "刚跌破 1.5 的时候提醒我", then: [{ notify: ["creator"] }] } }] } : { text: "好" });
  const b = await start("ROAS 刚跌破 1.5 的时候提醒我，已经在下面的不用每天说");
  const wb = await waiting(b.runId);
  assert.equal(wb.status, "awaiting_approval", wb.error);
  const { msgSay } = await import("../shared/ontology/readable.ts");
  const d = wb.actions[0].preview.data;
  assert.match(msgSay(d.sentence, "zh"), /当新出现昨天 ROAS（平台口径）低于 1\.5 的广告活动时/);
  assert.equal(d.current?.byState, undefined, "按跨越：现在符合的不补发");
  const r = await app.request(`/actions/${wb.actions[0].id}/decision`, "POST", { approved: false });
  assert.equal(r.status, 200, r.text);
  await app.waitRun(b.runId);
});
