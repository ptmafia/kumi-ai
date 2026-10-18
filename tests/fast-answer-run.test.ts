/**
 * 单指标问数快速通道的端到端（server/engine/fast-answer.ts）：脚本化的假模型 + 假广告平台 + DTC 公共本体（加一个归因口径的 ROAS，
 * 让「ROAS」有两个口径）。
 *   - 认出来的：模型的第一次请求里已经有系统代答的 compute_metric 与 show_card 两次结果；数字与原路径（模型自己调 compute_metric、
 *     同样的参数）一致；卡片照常核对（verified）、「怎么算的」照常；fast_answer 事件与会话详情 runs[].fast 带首张卡片的时间和 2–3 个下一步；
 *     运行速度 span 记了首张卡片 / 完成时间；
 *   - 正文数字核对照常：回答里写了结果里没有的数，照样被要求重写；
 *   - 有歧义的退回原路径：ROAS 两个口径（先问）、多个指标、分组、两个时间——第一次请求里没有代答的结果；
 *   - 英文、日文的问法同样认，卡片与下一步按提问的语言。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { startFakePlatforms } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore } from "./helpers/ontology-live.ts";

await setupTestDb("fast-answer-run");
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
const { Memberships, Events, Spans } = await import("../server/db/entities.ts");
const { invalidateLiveCache } = await import("../server/ontology/live-cache.ts");
const { GROUND_REMINDERS } = await import("../shared/run-guard.ts");
const { FAST_ANSWER_EVENT } = await import("../shared/fast-answer.ts");
type Ctx = import("../server/store.ts").Context;
const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneByOrFail({ workspaceId: ws, role: "owner" });
const owner: Ctx = { workspaceId: ws, userId: ownerRow.userId, role: "owner" };
await addFakeIntegrations(owner, fake);
// 最近 60 天（含今天，按上海时区）每天的数：Meta 两个活动、Google 一个活动，花费按天变化、都有转化价值
{
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date());
  const day = (n: number) => new Date(Date.parse(today + "T00:00:00Z") - n * 86_400_000).toISOString().slice(0, 10);
  fake.meta.campaigns.splice(0, Infinity, { id: "238500000001", name: "秋冬靴 · 再营销", status: "ACTIVE" }, { id: "238500000002", name: "乐福鞋 · 兴趣", status: "ACTIVE" });
  fake.meta.insights.splice(0, Infinity);
  fake.google.campaigns.splice(0, Infinity, { campaign: { id: "90001", name: "品牌词", status: "ENABLED" } });
  fake.google.rows.splice(0, Infinity);
  for (let n = 0; n < 60; n++) {
    const d = day(n);
    fake.meta.insights.push({ campaign_id: "238500000001", campaign_name: "秋冬靴 · 再营销", date_start: d, spend: String(100 + n), account_currency: "CNY", action_values: [{ action_type: "purchase", value: String(300 + n) }] });
    fake.meta.insights.push({ campaign_id: "238500000002", campaign_name: "乐福鞋 · 兴趣", date_start: d, spend: String(50 + (n % 7)), account_currency: "CNY", action_values: [{ action_type: "purchase", value: String(80) }] });
    fake.google.rows.push({ campaign: { id: "90001", name: "品牌词" }, segments: { date: d }, metrics: { costMicros: String((30 + n) * 1_000_000), conversionsValue: 90 }, customer: { currencyCode: "CNY" } });
  }
}
await publishDtcCore(owner, (def) => {
  const pr = def.metrics.find((m: any) => m.name === "platform_roas") as any;
  def.metrics.push({ ...pr, name: "attributed_roas", title: "ROAS（归因口径）", synonyms: ["归因 ROAS"], description: "按最后点击归因后的金额 ÷ 花费。", perspective: "ours", counterpart: "platform_roas" } as never);
});
const p = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "kumi-fast", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(p.status, 201, p.text);
const kumiTurn = (i: ScriptInput) => /你是 Kumi/.test(i.system);
const jsonOf = (c: string) => JSON.parse(c.slice(c.indexOf("{")));

async function ask(input: string, script: (i: ScriptInput, n: number) => ReturnType<Parameters<typeof model.setScript>[1]>, locale?: "zh" | "en" | "ja") {
  const seen: ScriptInput[] = [];
  model.setScript("kumi-fast", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    seen.push(i);
    return script(i, seen.length - 1);
  });
  invalidateLiveCache(ws);
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input }, locale ? { headers: { "x-locale": locale } } : undefined);
  assert.equal(r.status, 201, r.text);
  const done = await app.waitRun(r.body.runId);
  assert.equal(done.status, "completed", JSON.stringify(done).slice(0, 600));
  const detail = (await app.request(`/sessions/${sid}`)).body;
  return { seen, runId: r.body.runId as string, sessionId: sid, detail, messages: detail.messages as any[] };
}

const fastText = "上周 Meta 的花费按结果写。";
/** 运行速度 span（运行结束的钩子里异步写）：等它落库 */
async function speedSpan(runId: string) {
  for (let i = 0; i < 50; i++) {
    const hit = (await repo(Spans).find({ where: { runId } })).find((s: any) => s.name === "kumi.run.speed");
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 100));
  }
  return undefined;
}

test("认出来的单指标问题：头两轮系统代答（compute_metric → show_card），数字与原路径一致、卡片照常核对，事件与会话详情带首张卡片时间和下一步", async () => {
  const fast = await ask("上周 Meta 花费", () => ({ text: fastText }));
  const first = fast.seen[0];
  assert.equal(first.toolResults.length, 2, "模型第一次被问到时，系统已经算好、出了卡片");
  // 系统代写的卡片参数在模型看来也是短步骤编号（feat/card-speed：和结果开头的 [step:s1] 同一套，模型不会自己拼长编号）
  const cardCall = first.messages.flatMap((m: any) => m.tool_calls ?? []).find((c: any) => c.function?.name === "show_card");
  assert.ok(cardCall, "历史里有系统代写的卡片调用");
  assert.match(cardCall.function.arguments, /"s\d+#\//);
  assert.doesNotMatch(cardCall.function.arguments, /call_kf/);
  const computed = jsonOf(first.toolResults[0].content);
  assert.equal(computed.metric.name, "spend");
  assert.equal(computed.period.from <= computed.period.to, true);
  assert.match(first.toolResults[1].content, /已展示卡片/);
  assert.match(JSON.stringify(first.messages), /单指标问数/, "隐藏提示说明前两轮是系统做的");

  // 原路径：模型自己用同样的参数调 compute_metric
  const slow = await ask("上周 Meta 的花费是多少？用一个数回答，不用卡片", (i) =>
    i.toolResults.length ? { text: "好" } : { calls: [{ id: "m0", name: "compute_metric", args: { metric: "spend", periodKind: "calendar", period: "last_week", filters: { platform: "meta" } } }] },
  );
  assert.equal(slow.seen[0].toolResults.length, 0, "原路径没有代答");
  const base = jsonOf(slow.seen.at(-1)!.toolResults[0].content);
  assert.equal(computed.total.value, base.total.value, "快速通道的数和原路径一致");
  assert.deepEqual(computed.period, base.period);
  assert.ok(typeof computed.total.value === "number" && computed.total.value > 0, JSON.stringify(computed.total));

  // 卡片：kpi、$ref 引用这次结果、核对通过；「怎么算的」照常（compute_metric 的 details）
  const card = fast.messages.find((m) => m.role === "toolResult" && m.data?.toolName === "show_card");
  assert.equal(card.data.details.kind, "card");
  assert.equal(card.data.details.card.type, "kpi");
  assert.equal(card.data.details.verification.status, "verified", JSON.stringify(card.data.details.verification));
  assert.match(card.data.details.card.title, /花费 · Meta/);
  assert.match(card.data.details.card.subtitle, /^上周 · \d+\/\d+–\d+\/\d+$/);
  const metricStep = fast.messages.find((m) => m.role === "toolResult" && m.data?.toolName === "compute_metric");
  assert.equal(metricStep.data.details?.kind, "metric_trust", "「我替你做了这些选择」「怎么算的」照常");

  // 事件与会话详情
  const ev = await repo(Events).find({ where: { workspaceId: ws, runId: fast.runId, type: FAST_ANSWER_EVENT } });
  assert.equal(ev.length, 1);
  const info = JSON.parse(ev[0].data);
  assert.ok(info.firstCardMs >= 0 && info.firstCardMs < 30_000, String(info.firstCardMs));
  assert.deepEqual(info.nextSteps.map((s: any) => s.label), ["按广告活动拆开", "每天的走势", "和上上周比"]);
  assert.equal(info.nextSteps[0].prompt, "把上周的 Meta 花费按广告活动拆开看看");
  const run = fast.detail.runs.find((r: any) => r.id === fast.runId);
  assert.deepEqual(run.fast, info, "会话详情 runs[].fast");
  // 运行速度 span
  const speed = await speedSpan(fast.runId);
  assert.ok(speed, "运行速度 span");
  const attrs = JSON.parse(speed!.attributes);
  assert.equal(attrs.fast, true);
  assert.equal(attrs.fastCard, true);
  assert.ok(attrs.firstCardMs <= attrs.totalMs, JSON.stringify(attrs));
  // 首个看得见的卡片元素（骨架 / 占位 / 卡片本身取最早的，feat/card-speed）不晚于首张完整卡片
  assert.ok(typeof attrs.firstCardVisibleMs === "number" && attrs.firstCardVisibleMs <= attrs.firstCardMs, JSON.stringify(attrs));
  const slowSpan = await speedSpan(slow.runId);
  assert.equal(JSON.parse(slowSpan!.attributes).fast, false, "原路径也记速度");
});

test("正文数字核对照常生效：回答里写了结果里没有的数，照样被要求重写", async () => {
  const r = await ask("今天花了多少", (i, n) => (n === 0 ? { text: "今天花了 123,456.78，比平时多。" } : { text: "今天的花费见卡片。" }));
  assert.equal(r.seen[0].toolResults.length, 2, "走了快速通道");
  const nudged = r.seen.slice(1).some((s) => s.lastUser.includes(GROUND_REMINDERS.en.head.slice(0, 12)) || JSON.stringify(s.messages).includes(GROUND_REMINDERS.en.head.slice(0, 12)));
  assert.ok(nudged, "被要求按结果重写：" + r.seen.map((s) => s.lastUser.slice(0, 80)).join(" | "));
});

test("有歧义的退回原路径：ROAS 两个口径要先问、几个指标、分组、两个时间", async () => {
  for (const input of ["本月 ROAS", "最近 7 天每天的花费和 ROAS", "上周各渠道的花费", "今天和昨天各花了多少"]) {
    const r = await ask(input, () => ({ text: "好" }));
    assert.equal(r.seen[0].toolResults.length, 0, `${input}：不该代答`);
    const ev = await repo(Events).find({ where: { workspaceId: ws, runId: r.runId, type: FAST_ANSWER_EVENT } });
    assert.equal(ev.length, 0, input);
  }
  // 说了口径就不算歧义
  const said = await ask("本月平台 ROAS", () => ({ text: "好" }));
  assert.equal(said.seen[0].toolResults.length, 2, "说了平台口径：走快速通道");
  assert.equal(jsonOf(said.seen[0].toolResults[0].content).metric.name, "platform_roas");
});

test("英文、日文界面：卡片与下一步按界面语言（服务端渲染给人看的文字不猜输入语言，fix/reply-language）", async () => {
  const en = await ask("How much did we spend yesterday?", () => ({ text: "Here it is." }), "en");
  assert.equal(en.seen[0].toolResults.length, 2);
  const enCard = en.messages.find((m) => m.role === "toolResult" && m.data?.toolName === "show_card").data.details.card;
  assert.match(enCard.subtitle, /^Yesterday · \d+\/\d+$/);
  assert.match(enCard.title, /^[A-Z]/, "英文标题句首大写");
  assert.doesNotMatch(enCard.title, /[一-鿿]/, enCard.title);
  const enRun = en.detail.runs.find((r: any) => r.id === en.runId);
  assert.ok(enRun.fast.nextSteps.some((s: any) => s.label === "Last 7 days trend"), JSON.stringify(enRun.fast));
  const ja = await ask("先週の広告費は？", () => ({ text: "こちらです。" }), "ja");
  assert.equal(ja.seen[0].toolResults.length, 2);
  const jaRun = ja.detail.runs.find((r: any) => r.id === ja.runId);
  assert.ok(jaRun.fast.nextSteps.some((s: any) => s.label === "日別の推移"), JSON.stringify(jaRun.fast));
});

test("真实空间配置的回归（r13）：发起人带着演示空间的 84 条个人记忆，这几句照样走快速通道，隐藏提示里没有把「花费」当成记忆里定义过的叫法", async () => {
  const { readFileSync } = await import("node:fs");
  const { UserMemories } = await import("../server/db/entities.ts");
  const memories: string[] = JSON.parse(readFileSync(new URL("./fixtures/fast-answer/demo-memories.json", import.meta.url), "utf8")).memories;
  const now = Date.now();
  await repo(UserMemories).insert(memories.map((content, i) => ({ id: `um_r13_${i}`, workspaceId: ws, userId: owner.userId!, content, category: "fact", sourceSessionId: null, origin: "auto", confidence: 80, createdAt: now - i, confirmedAt: now - i, updatedAt: now - i })) as never);
  try {
    for (const q of ["今天花了多少", "上周 Meta 花费", "昨天花了多少钱", "How much did we spend yesterday?", "先週の Meta の広告費は？"]) {
      const r = await ask(q, () => ({ text: "好" }));
      assert.equal(r.seen[0].toolResults.length, 2, `${q}：要走快速通道`);
      assert.doesNotMatch(JSON.stringify(r.seen[0].messages), /用户的记忆里定义过「花费」/, q);
    }
  } finally {
    await repo(UserMemories).delete({ workspaceId: ws, userId: owner.userId! });
  }
});

test("关掉开关（KUMI_FAST_ANSWER=off）：照原路径", async () => {
  process.env.KUMI_FAST_ANSWER = "off";
  try {
    const r = await ask("上周 Meta 花费", () => ({ text: "好" }));
    assert.equal(r.seen[0].toolResults.length, 0);
  } finally {
    delete process.env.KUMI_FAST_ANSWER;
  }
});
