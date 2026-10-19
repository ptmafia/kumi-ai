/**
 * WP13 意图判断与常驻信息（计划 docs/superpowers/plans/2026-10-17-language-agnostic-understanding-plan.md WP13，审计 #18 #44 #45 #46 #53 #89 #108 #129 #130）：
 *   - 意图判断 intent 默认 on；每类阈值按 E-decide-intent（results/decide-jev.jsonl）调到每种写法都过门槛，过不了的类（build:app、chat）不判；
 *   - 先接后答看意图判断：问数 + 按专名点名了没接好的标准平台，或 connect_platform ≥ 0.85（「¿Vamos bien con la meta de ROAS?」不再代答接入）；
 *   - 常驻的「已接 / 未接平台」每条消息都带；问到没接的平台（按专名认，任何语言写法）时回答下面服务端给「X 的数据还没接入 · 连接 X」，
 *     要不要给看意图判断（判成问定义、写文案时不给；拿不准照给），不再按中英日的词认「在问数」；
 *   - 搭建 / 自动化 / 子任务 / 今天 / 愿望的强提示：中英日快路，没命中时看意图判断；意图判断关着时没有强提示，但功能照常（today_brief 一直在）。
 * 不调真实模型：意图判断换成假的（tests/helpers/fake-intent.ts），回答模型是脚本。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { useFakeIntent } from "./helpers/fake-intent.ts";
import { intentGate, loadIntentRows } from "../server/evals/multilingual/intent-gate.ts";
import { INTENT_THRESHOLDS, intentThreshold, OFF } from "../server/engine/decide/kinds/intent.ts";
import { namedPlatforms, looselyNamedStandard } from "../shared/platform-names.ts";
import { intentKindsOf } from "../server/engine/intent-hints.ts";
import { PLATFORM_NAMES } from "../shared/platform-names.ts";

await setupTestDb("lang-wp13-intent");
await import("../server/assets/hooks");
const model = await startScriptedModel();
const app = await startApp();
const intent = await useFakeIntent();
after(async () => {
  intent.uninstall();
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

const pv = await app.request("/resources", "POST", { kind: "provider", name: "m", data: { protocol: "openai", baseUrl: model.base, model: "kumi-wp13", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(pv.status, 201, pv.text);
const kumiCalls: ScriptInput[] = [];
model.setScript("kumi-wp13", (i) => {
  if (!/你是 Kumi/.test(i.system)) return { text: "标题" };
  kumiCalls.push(i);
  return { text: "好的。" };
});
const awaitRun = async (runId: string) => {
  let r: any;
  for (let n = 0; n < 400; n++) {
    r = (await app.request(`/runs/${runId}`)).body;
    if (r?.status && r.status !== "running") return r;
    await new Promise((res) => setTimeout(res, 20));
  }
  return r;
};
/** 发一句，返回模型第一次看到的消息（含隐藏提示）、工具和回答下面的连接按钮 */
const say = async (input: string) => {
  kumiCalls.length = 0;
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  await awaitRun(r.body.runId);
  const run = (await app.request(`/sessions/${sid}`)).body.runs.find((x: { id: string }) => x.id === r.body.runId);
  const first = kumiCalls[0];
  return { hint: JSON.stringify(first?.messages ?? []), tools: first?.tools ?? [], offers: (run?.connectOffer?.offers ?? []).map((o: { key: string }) => o.key) as string[] };
};

// ---------------------------------------------------------------- 评估门槛（离线：读 Jev 的逐条结果，按线上的阈值与用法判）

test("E-decide-intent：每类按阈值判出来的，每种写法的精确率都过门槛（connect_platform ≥ 98%，其余 ≥ 90%）；chat 不判", () => {
  const gates = intentGate(loadIntentRows());
  const bad = gates.filter((g) => !g.pass).map((g) => `${g.cls}：${g.worst?.lang} ${g.worst?.ok}/${g.worst?.n}`);
  assert.deepEqual(bad, []);
  assert.equal(INTENT_THRESHOLDS.chat, OFF);
  assert.equal(intentThreshold("connect_platform:meta"), 0.85);
  // 门槛不是靠什么都不判换来的：代答、搭建、自动化、写文案、今天这几类在评估集里都判出了大半
  const by = new Map(gates.map((g) => [g.cls, g]));
  // 改写提问后（WP13）搭建几类精确率 100%，「建一个每天盯花费的场景」判成 build:ontology（原来判成应用 / 自动化）
  assert.ok(by.get("build:ontology")!.recall.hit / by.get("build:ontology")!.recall.gold >= 0.7, JSON.stringify(by.get("build:ontology")));
  for (const s of loadIntentRows().filter((r) => r.spec === "intent:i16")) assert.ok(s.pred === "build:ontology" || (s.p ?? 0) < intentThreshold(String(s.pred)), `${s.lang} 判成 ${s.pred}`);
  for (const c of ["connect_platform:meta", "ask_data", "automation:condition", "copywriting", "today", "parallel"]) assert.ok(by.get(c)!.recall.hit / by.get(c)!.recall.gold >= 0.3, `${c} 召回 ${JSON.stringify(by.get(c)!.recall)}`);
});

// ---------------------------------------------------------------- 平台的专名写法

test("平台名：拉丁字母与中日韩泰的音译都认；同时是普通词的 meta / x / line 只认专名写法（审计 #108）", () => {
  const keys = (t: string) => namedPlatforms(t).map((p) => p.key);
  assert.deepEqual(keys("지난달 더우인 광고에 얼마를 썼나요?"), ["douyin"]);
  assert.deepEqual(keys("¿Cuánto gastamos en publicidad en Douyin el mes pasado?"), ["douyin"]);
  assert.deepEqual(keys("틱톡 광고 성과는?"), ["tiktok"]);
  assert.deepEqual(keys("ผลโฆษณา LINE เป็นยังไง"), ["line_ads"]);
  assert.deepEqual(keys("上周 X 的广告花费"), ["x"]);
  assert.deepEqual(keys("¿cuánto gastamos en Meta ayer?"), ["meta"]);
  for (const t of ["¿Vamos bien con la meta de ROAS?", "Bati a meta de CPA?", "ROAS x campaña", "3x ROAS", "online sales", "用折线图（line chart）画花费"]) assert.deepEqual(keys(t), [], t);
  assert.deepEqual(keys("online sales Shopify"), ["shopify"]);
  // 宽松写法（含小写 meta）只用来决定先接后答等不等意图判断
  assert.deepEqual(looselyNamedStandard("conecta la cuenta de meta"), ["meta"]);
});

test("意图的种类：中英日快路优先；没命中看意图判断；意图判断没有结论时什么都不给", () => {
  const I = (value: string, p = 0.95, probs?: Record<string, number>) => ({ value, p, ...(probs ? { probs } : {}) });
  assert.equal(intentKindsOf("Erstelle einen Agenten", I("build:agent")).build, "agent");
  assert.equal(intentKindsOf("Erstelle einen Agenten", null).build, null);
  assert.equal(intentKindsOf("帮我建一个 Agent，专门分析投放", I("build:ontology")).build, "agent", "快路命中即确定");
  assert.equal(intentKindsOf("Préviens-moi quand le ROAS passe sous 1", I("automation:condition")).automation, "condition");
  assert.deepEqual(intentKindsOf("Analiza por separado Meta, Google y Shopify", I("parallel")).subtask, { parts: [] });
  assert.equal(intentKindsOf("¿Qué debo vigilar hoy?", I("today")).today, true);
  // 要接一个还没接的平台 = 接入数据（带平台名）；接好了就不提示
  const tk = intentKindsOf("conecta mi cuenta de TikTok", I("connect_platform:tiktok_ads"), { missing: PLATFORM_NAMES });
  assert.equal(tk.build, "integration");
  assert.equal(tk.buildName, "TikTok");
  assert.equal(intentKindsOf("conecta mi cuenta de TikTok", I("connect_platform:tiktok_ads"), { missing: [] }).build, null);
  // 愿望：推荐各搭建类里概率最高的那个
  assert.deepEqual(intentKindsOf("Ojalá Kumi pudiera ver nuestros pedidos", I("wish", 0.85, { wish: 0.85, "build:integration": 0.1, "build:app": 0.05 })).wish, { recommend: "integration" });
});

// ---------------------------------------------------------------- 端到端（假意图判断 + 脚本模型）

test("西语的 meta（目标）：不代答接入、不给「连接 Meta」；常驻信息：点名了平台或意图判断没把握时带，有把握地判成问数又没点名平台时省掉（审计 #18 #46 #108）", async () => {
  const q = "¿Vamos bien con la meta de ROAS?";
  intent.set(q, { ask_data: 0.97 });
  const r = await say(q);
  assert.ok(kumiCalls.length > 0, "交给主模型（没有代答 start_build）");
  assert.deepEqual(r.offers, []);
  assert.doesNotMatch(r.hint, /数据平台的接入状态/, "问数、没点名平台：省掉");
  // 意图判断没答（拿不准）：带上，由模型按整句话判断
  const u = await say("¿Y la meta del trimestre?");
  assert.match(u.hint, /数据平台的接入状态/);
  assert.match(u.hint, /还没接：[^。]*Meta/);
  // 点名了平台：带上
  intent.set("¿Cuánto gastamos en TikTok?", { ask_data: 0.97 });
  assert.match((await say("¿Cuánto gastamos en TikTok?")).hint, /数据平台的接入状态/);
});

test("韩语 / 西语问到没接的平台：回答下面给「X 的数据还没接入 · 连接 X」，隐藏提示写明缺什么；判成问定义时不给（审计 #46）", async () => {
  const ko = "지난달 더우인 광고에 얼마를 썼나요?";
  intent.set(ko, { ask_data: 0.99 });
  const a = await say(ko);
  assert.deepEqual(a.offers, ["douyin"]);
  assert.match(a.hint, /用户问到的「抖音」还没有接入/);
  // 意图判断拿不准（没答）：点名了没接的平台照给
  const es = "¿Cuánto gastamos en publicidad en Douyin el mes pasado?";
  assert.deepEqual((await say(es)).offers, ["douyin"]);
  const what = "¿Qué es Douyin?";
  intent.set(what, { ask_definition: 0.96 });
  const w = await say(what);
  assert.deepEqual(w.offers, []);
  assert.doesNotMatch(w.hint, /用户问到的「抖音」还没有接入/);
});

test("意图判断判出搭建 / 自动化 / 今天 / 愿望 / 子任务：给第一步的强提示（任何语言）；today_brief 一直在（审计 #44 #45 #89 #129 #130）", async () => {
  intent.set("Erstelle einen Agenten", { "build:agent": 0.97 });
  assert.match((await say("Erstelle einen Agenten")).hint, /start_build（kind: \\"agent\\"）/);
  const es = "Con los datos de Meta Ads que ya conectamos, arma un escenario para seguir cada día el gasto y el ROAS de cada campaña";
  intent.set(es, { "build:ontology": 0.96 });
  assert.match((await say(es)).hint, /start_build（kind: \\"ontology\\"）/, "ML-build：场景是本体，不是应用 / 自动化 / 接入");
  intent.set("Préviens-moi quand le ROAS passe sous 1", { "automation:condition": 0.93 });
  assert.match((await say("Préviens-moi quand le ROAS passe sous 1")).hint, /create_rule/);
  intent.set("¿Qué debo vigilar hoy?", { today: 0.9 });
  const t = await say("¿Qué debo vigilar hoy?");
  assert.match(t.hint, /先调用 today_brief/);
  assert.ok(t.tools.includes("today_brief"));
  intent.set("Ojalá Kumi pudiera ver nuestros pedidos", { wish: 0.86, "build:integration": 0.1 });
  assert.match((await say("Ojalá Kumi pudiera ver nuestros pedidos")).hint, /第一步用 ask_user 问一次/);
  intent.set("Analiza por separado Meta, Google y Shopify", { parallel: 0.9 });
  assert.match((await say("Analiza por separado Meta, Google y Shopify")).hint, /run_subtasks/);
});

test("意图判断关着：没有强提示，但工具都在（today_brief、start_build），常驻信息照给", async () => {
  process.env.KUMI_DECIDE_INTENT = "off";
  try {
    const r = await say("Erstelle einen Agenten");
    assert.doesNotMatch(r.hint, /start_build（kind/);
    assert.ok(r.tools.includes("today_brief"));
    assert.ok(r.tools.includes("start_build"));
    assert.match(r.hint, /数据平台的接入状态/);
    // 中英日快路照旧
    assert.match((await say("帮我建一个 Agent，专门分析投放")).hint, /start_build（kind: \\"agent\\"）/);
  } finally {
    delete process.env.KUMI_DECIDE_INTENT;
  }
});

test("首轮工具满了：today_brief 先撤出首轮；意图判断判出「问今天」时第一次请求前装上（审计 #89；单一主助手设计首轮 ≤ 40）", async () => {
  const { _setFirstRoundToolsForTests } = await import("../server/engine/tools.ts");
  _setFirstRoundToolsForTests(5);
  try {
    const plain = await say("Erstelle einen Bericht über die Kampagnen");
    assert.ok(!plain.tools.includes("today_brief"), "首轮满了、不是问今天：撤下");
    intent.set("Was ist heute wichtig?", { today: 0.92 });
    const t = await say("Was ist heute wichtig?");
    assert.ok(t.tools.includes("today_brief"), `判出问今天：装上（${t.tools.join(",")}）`);
    assert.match(t.hint, /先调用 today_brief/);
  } finally {
    _setFirstRoundToolsForTests(null);
  }
});
