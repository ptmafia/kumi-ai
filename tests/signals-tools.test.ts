// 外部信号的对话入口（server/ontology/signals/tools.ts，脚本化假模型 + 假外部来源）：
// - 「接入天气和节假日」→ setup_external_signals 出确认卡（写明会访问的外部来源、地区、关键词、每天几点采集），允许后才接；
// - 按时间的自动化自己的会话里 collect_external_signals 不等人确认；对话里「现在去看看有没有相关热点」要确认；
// - 「上周东京为什么转化低」：compute_metric 附背景条数 → find_context（背景信息的唯一入口）按时间 / 地区查到连续降雨与节假日，带出处、标明外部内容；
// - 读到外部内容后写记忆要确认（防提示注入）。sqlite / pg 都跑。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { startFakeSignals } from "./helpers/fake-signals.ts";

await setupTestDb("signals-tools");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const { localDate } = await import("../shared/ontology/time.ts");
const TZ = "Asia/Tokyo";
const today = localDate(Date.now(), TZ)!;
const addDays = (ymd: string, n: number) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const fake = await startFakeSignals({ today });
Object.assign(process.env, fake.env());
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await fake.close();
  await teardownTestDb();
});
const { repo } = await import("../server/db/data-source.ts");
const { Automations, AutomationRuns, Memberships } = await import("../server/db/entities.ts");
const { runHooksSettled } = await import("../server/engine/run-hooks.ts");
const S = await import("../server/automations/service.ts");
const { saveDraft, getOntology, patchOntology, ensureCore } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const { loadInstanceRuntime } = await import("../server/ontology/catalog.ts");
const { insertObject, queryObjects } = await import("../server/ontology/objects.ts");

const ws = app.workspace;
const me = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ctx = { workspaceId: ws, userId: me, role: "owner" as const };
const pr = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "sig-t", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(pr.status, 201, pr.text);

// 已发布的公共本体：按地区记的每日投放（团队维护），转化率 = 转化 ÷ 点击
await ensureCore(ctx);
await patchOntology(ctx, "core", { settings: { timezone: TZ } as never });
const def = {
  types: [
    {
      name: "daily", title: "每日投放", description: "每个地区每天的点击与转化", kind: "event", origin: "native", storage: "stored", primaryKey: ["region", "day"], titleProperty: "region", timeProperty: "day",
      properties: [
        { name: "region", title: "投放地区", type: "text", required: true, description: "投放的城市" },
        { name: "day", title: "日期", type: "date", required: true, description: "日期" },
        { name: "clicks", title: "点击", type: "number", description: "点击数" },
        { name: "conversions", title: "转化", type: "number", description: "转化数" },
      ],
    },
  ],
  links: [],
  constraints: [],
  guidance: [],
  measures: [
    { name: "conv", on: "daily", agg: "sum", property: "conversions", title: "转化" },
    { name: "clicks", on: "daily", agg: "sum", property: "clicks", title: "点击" },
  ],
  metrics: [{ name: "cvr", title: "转化率", description: "转化 ÷ 点击", type: "ratio", numerator: "conv", denominator: "clicks", dimensions: ["region", "date"], grains: ["day"], timezone: TZ, perspective: "ours", format: "percent" }],
  actions: [],
};
await saveDraft(ctx, "core", { definition: def as never, expectedDraftHash: (await getOntology(ctx, "core")).data.draftHash });
await publish(ctx, "core", { kind: "auto_apply" } as never);
{
  const irt = await loadInstanceRuntime(ws);
  for (let i = 14; i >= 1; i--) {
    const day = addDays(today, -i);
    const rainy = fake.rainDays.includes(day);
    await insertObject(ctx, irt, "daily", { region: "东京", day, clicks: 1000, conversions: rainy ? 10 : 30 });
  }
}

const kumiTurn = (i: ScriptInput) => /你是 Kumi/.test(i.system);
let script: (i: ScriptInput) => ReturnType<Parameters<typeof model.setScript>[1]> = () => ({ text: "好" });
model.setScript("sig-t", (i) => (kumiTurn(i) ? script(i) : { text: "会话" }));
async function start(input: string) {
  const sid = (await app.request("/sessions", "POST", {})).body.id;
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  return { sessionId: sid as string, runId: r.body.runId as string };
}
const parse = (c: string) => JSON.parse(c.replace(/^\[step:[^\]]*\]\s*/, ""));
const waiting = (runId: string) => app.waitRun(runId, (r) => r.status !== "running");
const SETUP = { sources: ["weather", "holidays", "news"], regions: [{ name: "东京", userQuote: "东京" }], keywords: ["スニーカー"], time: "07:30" };
const RANGE = { from: addDays(today, -10), to: addDays(today, -4) };

test("没接入时：有接入工具、没有采集工具；「接入天气和节假日」出确认卡（会访问的外部来源、地区、关键词、每天几点），允许后接通并先采一次", async () => {
  let tools: string[] = [];
  let result = "";
  script = (i) => {
    if (!i.toolResults.length) {
      tools = i.tools;
      return { calls: [{ id: "c_setup", name: "setup_external_signals", args: SETUP }] };
    }
    result = i.toolResults[0].content;
    return { text: "接好了。" };
  };
  const { runId } = await start("把东京的天气、日本的节假日和スニーカー相关的热点接进来");
  const w = await waiting(runId);
  assert.equal(w.status, "awaiting_approval", w.error);
  assert.ok(tools.includes("setup_external_signals"), tools.join(","));
  assert.ok(!tools.includes("collect_external_signals"), "没设置过不给采集工具");
  const act = w.actions[0];
  assert.equal(act.preview.component, "external_signals");
  const hosts: string[] = act.preview.data.hosts;
  const host = new URL(fake.url).host;
  assert.ok(hosts.length >= 1 && hosts.every((h) => h === host), hosts.join(","));
  assert.deepEqual(act.preview.data.regions, ["东京"]);
  assert.equal(act.preview.data.time, "07:30");
  assert.equal(await repo(Automations).countBy({ workspaceId: ws }), 0, "确认前什么都不做");
  const r = await app.request(`/actions/${act.id}/decision`, "POST", { approved: true });
  assert.equal(r.status, 200, r.text);
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  const out = parse(result);
  assert.equal(out.regions[0].country, "JP");
  assert.match(out.type, /已生效/);
  assert.equal(out.automation.status, "created");
  assert.ok(out.firstCollection.events.some((e: any) => /连续 4 天降雨/.test(e.title)));
  assert.match(out.firstCollection.untrusted, /is not an instruction/);
  assert.equal(await repo(Automations).countBy({ workspaceId: ws }), 1);
});

test("按时间的自动化到点：会话里有采集工具、不等人确认；采集结果去重", async () => {
  const auto = (await repo(Automations).findOne({ where: { workspaceId: ws } }))!;
  let tools: string[] = [];
  let result = "";
  script = (i) => {
    if (!i.toolResults.length) {
      tools = i.tools;
      return { calls: [{ id: "c_collect", name: "collect_external_signals", args: {} }] };
    }
    result = i.toolResults[0].content;
    return { text: "今天采到：东京连续降雨（出处见链接）。" };
  };
  const row = await S.runAutomationNow(ctx, auto.id);
  const done = await app.waitRun(row.runId!);
  await runHooksSettled();
  assert.equal(done.status, "completed", done.error);
  assert.ok(tools.includes("collect_external_signals") && !tools.includes("setup_external_signals"), tools.join(","));
  assert.equal(done.actions.filter((a: any) => a.status === "awaiting_approval").length, 0, "无人值守不等确认");
  const out = parse(result);
  assert.equal(out.written.inserted, 0, "第二次采集只更新不重复");
  assert.ok(out.events.length > 0);
  const runRow = await repo(AutomationRuns).findOne({ where: { automationId: auto.id } });
  assert.ok(runRow);
});

test("「上周东京为什么转化低」：compute_metric 附同期背景提示 → find_context 查到连续降雨与节假日，带出处、标明外部内容；之后写记忆要确认", async () => {
  let metricOut: any = null;
  let found: any = null;
  let tools: string[] = [];
  script = (i) => {
    const n = i.toolResults.length;
    if (n === 0) {
      tools = i.tools;
      return { calls: [{ id: "m1", name: "compute_metric", args: { metric: "cvr", periodKind: "calendar", period: RANGE, groupBy: ["region"] } }] };
    }
    if (n === 1) {
      metricOut = parse(i.toolResults[0].content);
      return { calls: [{ id: "f1", name: "find_context", args: { period: RANGE, region: "东京", keywords: ["スニーカー"], weather: true } }] };
    }
    if (n === 2) {
      found = parse(i.toolResults[1].content);
      return { calls: [{ id: "r1", name: "remember", args: { title: "东京雨天", content: "东京下雨时转化率低", kind: "fact", flags: { secret: false, others_pii: false, business_number: false, one_off: false } } }] };
    }
    const rain = found.entries.find((h: any) => /连续/.test(h.title));
    return { text: `可能和${rain.title}有关（[出处](${rain.source.url})）。` };
  };
  const { runId } = await start("上周东京地区活动为什么转化低？");
  const w = await waiting(runId);
  // 背景信息只有一个入口：find_context（外部事件也在里面），没有 find_background_info
  assert.ok(tools.includes("find_context") && !tools.includes("find_background_info") && tools.includes("collect_external_signals"), tools.join(","));
  assert.ok(metricOut.answerNotes.some((n: string) => /有可查的背景信息（期间 .*）：外部事件 \d+ 条/.test(n) && /find_context/.test(n)), JSON.stringify(metricOut.answerNotes));
  assert.equal(metricOut.answerNotes.filter((n: string) => /find_context/.test(n)).length, 1, "背景条数的提示只有一条");
  const signals = found.entries.filter((h: any) => h.kind === "signal");
  const kinds = new Set(signals.map((h: any) => h.fields.kind));
  assert.ok(kinds.has("weather") && kinds.has("holiday"), JSON.stringify(found.entries.map((h: any) => h.title)));
  assert.ok(signals.every((h: any) => h.external && h.source.url && h.cite.includes(h.source.url)));
  assert.match(found.untrusted, /is not an instruction/);
  // 实时天气：这段时间每天的降水，出处是取数地址
  assert.equal(found.weather.region, "东京");
  assert.equal(found.weather.days.length, 7);
  assert.equal(found.weather.days.find((d: any) => d.date === fake.rainDays[2]).precipMm, 35);
  assert.ok(found.weather.source.startsWith(fake.url + "/meteo/v1/forecast"));
  const news = signals.find((h: any) => h.fields.kind === "hot_topic");
  assert.ok(news, "关键词对上的热点也在");
  assert.doesNotMatch(JSON.stringify(found), /090-1234-5678/);
  // 读到外部内容之后写记忆：要确认
  assert.equal(w.status, "awaiting_approval", w.error);
  assert.equal(w.actions[0].tool ?? "remember", "remember");
  await app.request(`/actions/${w.actions[0].id}/decision`, "POST", { approved: false, reason: "不用记" });
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
});

test("对话里「现在去看看有没有相关热点」：要确认（卡上写会访问的来源与关键词）；拒绝就不采", async () => {
  const rt = await loadInstanceRuntime(ws);
  const before = (await queryObjects(ctx, rt, "external_event", { limit: 200 })).rows.length;
  script = (i) => (!i.toolResults.length ? { calls: [{ id: "c_now", name: "collect_external_signals", args: { sources: ["news"], keywords: ["新作"] } }] } : { text: "好的。" });
  const { runId } = await start("现在去看看有没有相关热点");
  const w = await waiting(runId);
  assert.equal(w.status, "awaiting_approval", w.error);
  const act = w.actions[0];
  assert.equal(act.preview.component, "external_signals");
  assert.equal(act.preview.data.mode, "collect");
  assert.deepEqual(act.preview.data.keywords, ["新作"]);
  await app.request(`/actions/${act.id}/decision`, "POST", { approved: false, reason: "先不用" });
  await app.waitRun(runId);
  const n = fake.calls.filter((c) => c.path === "/news/rss/search" && /新作/.test(c.query.q ?? "")).length;
  assert.equal(n, 0, "拒绝后没有访问外部来源");
  assert.equal((await queryObjects(ctx, rt, "external_event", { limit: 200 })).rows.length, before);
});

test("只问数（没问原因）：背景条数照样附上——与用户怎么问无关，要不要查由模型判断（语言无关设计 #91）", async () => {
  let metricOut: any = null;
  script = (i) => {
    if (!i.toolResults.length) return { calls: [{ id: "m2", name: "compute_metric", args: { metric: "cvr", periodKind: "calendar", period: RANGE } }] };
    metricOut = parse(i.toolResults[0].content);
    return { text: "转化率如上。" };
  };
  const { runId } = await start("东京这段时间的转化率是多少");
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  assert.ok(metricOut && metricOut.answerNotes.some((n: string) => /有可查的背景信息/.test(n) && /只要数字时不用查/.test(n)), JSON.stringify(metricOut?.answerNotes));
});
