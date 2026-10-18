/**
 * WP9 场景闸改看结构（语言无关设计 §4 #19 #77 #78 #79；计划 WP9）：
 *   - #19：取数的期间是相对今天的预设（today、last_week、last_N_days……）就当「当下」，服务端场景闸不拦——看 compute_metric / query_objects 的 period，不看原话；
 *   - #77：一条消息开始时不按原话认「写操作」：只有意图判断按整句话判定「几个都可能」才先问场景；改在投广告的说明写在本体动作工具上；
 *   - #78：问资产里写的标准时，compute_metric 声明 basisAsset，服务端核对本轮读过那份资产，读过就按资产的口径算、不问场景和口径；
 *   - #79：泛指「大促」不靠词表：意图判断判定几个都可能（分摊概率）时，促销复盘类场景（kind: "promo"）一起列；只有关键词时按目录内容认独有 / 共有的叫法；
 *   - 多语言基线 ML-rank：意图判断超时把候选交给模型时，提示里写明「相对今天的期间用公共本体」（不再只在中英日原话命中时才写），
 *     场景还没定时口径卡只问公共本体的口径（不再出「ROAS（双 11 投放）」把模型带到双 11）。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
for (const k of Object.keys(process.env)) if (k.startsWith("KUMI_MODEL_KEY_")) delete process.env[k];
delete process.env.KUMI_REGION;
delete process.env.KUMI_JEV_PICK;
process.env.KUMI_DECIDE_INTENT = "off";
process.env.KUMI_DECIDE_ROUTE = "off";
// 回答写完后的 d2（WP15）也会问一次 leak；这里的假分类器只认选场景那道题
process.env.KUMI_DECIDE_LEAK = "off";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { startFakePlatforms } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore, promoScenario } from "./helpers/ontology-live.ts";
import type { ClassifierContext, ClassifierResult } from "@earendil-works/pi-ai";

await setupTestDb("lang-wp9-scene-gate");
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

const scene = await import("../server/ontology/scene-ask.ts");
const { checkBasisAsset } = await import("../server/ontology/fetch-declared.ts");
const { LIVE_WRITE_NOTE } = await import("../server/ontology/action-tools.ts");
const { NO_ONTOLOGY } = await import("../server/engine/durable/classifier.ts");
const ic = await import("../server/engine/intent-classifier.ts");
type RankedEntry = import("../server/ontology/kumi-scope.ts").RankedEntry;

// ---------------------------------------------------------------- 准备（先于全部 test：test 一注册就会开始跑）

const { repo } = await import("../server/db/data-source.ts");
const { Memberships } = await import("../server/db/entities.ts");
type Ctx = import("../server/store.ts").Context;
const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneByOrFail({ workspaceId: ws, role: "owner" });
const owner: Ctx = { workspaceId: ws, userId: ownerRow.userId, role: "owner" };
await addFakeIntegrations(owner, fake);
await publishDtcCore(owner, (def) => {
  const pr = def.metrics.find((m: any) => m.name === "platform_roas") as any;
  def.metrics.push({ ...pr, name: "attributed_roas", title: "ROAS（归因口径）", synonyms: ["归因 ROAS"], description: "按最后点击归因后的金额 ÷ 花费。", perspective: "ours", counterpart: "platform_roas" } as never);
});
{
  const { saveDraft, createScenario, getOntology } = await import("../server/ontology/defs.ts");
  const { publish } = await import("../server/ontology/publish.ts");
  for (const [name, slug] of [["黑五投放", "bf"], ["年货节投放", "cny"]]) {
    const def = { ...promoScenario(), description: `${name}的复盘。`, extends: {}, guidance: [{ name: "scope", text: `${name}只看相关的广告活动。`, triggers: ["大促"] }], metrics: [{ reuse: "spend" }] };
    const a = await createScenario(owner, { name, slug, uses: def.uses });
    const cur = await getOntology(owner, a.id);
    await saveDraft(owner, a.id, { definition: def as never, expectedDraftHash: cur.data.draftHash });
    await publish(owner, a.id);
  }
}
const p = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "wp9", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(p.status, 201, p.text);

// 假分类器：按 fakeProbs 回答（delayMs 超过预算 = 超时）
let fakeProbs: Record<string, number> = {};
let fakeDelay = 0;
function fakeClassify(m: unknown, context: ClassifierContext, options?: { signal?: AbortSignal }): Promise<ClassifierResult> {
  return new Promise((resolve) => {
    const t = setTimeout(() => {
      const crit = Object.keys((context.questions.ontology as { criteria: Record<string, string> }).criteria);
      const probabilities = Object.fromEntries(crit.map((k) => [k, fakeProbs[k] ?? 0]));
      const top = Object.entries(probabilities).sort((a, b) => b[1] - a[1])[0][0];
      resolve({ api: "typesafe-system-one", provider: "openrouter", model: (m as { id: string }).id, answers: { ontology: { type: "choice", choice: top, probabilities, confidence: 0.9 } }, stopReason: "stop", usage: { input: 1000, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 1000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, timestamp: Date.now() } as ClassifierResult);
    }, fakeDelay);
    options?.signal?.addEventListener("abort", () => clearTimeout(t), { once: true });
  });
}
ic._setIntentClassifierForTests(() => ({ classify: fakeClassify as never, model: ic.intentModel(), via: "test", managed: true, providerId: null }));

// ---------------------------------------------------------------- 纯函数

const entry = (slug: string, title: string, description: string, triggers: string[] = [], words: string[] = [], o: Partial<RankedEntry> = {}): RankedEntry => ({
  id: "onto_" + slug,
  slug,
  layer: "scenario",
  title,
  v: 1,
  description,
  types: 2,
  triggers,
  terms: [[title, 3], [slug, 3], ...triggers.map((w) => [w, 2] as [string, number]), ...words.map((w) => [w, 1] as [string, number])],
  score: 1,
  ...o,
});
const D11 = entry("double11", "双 11 投放", "2025 年双 11 大促（11 月 1 日至 11 日）的广告投放复盘。", ["双 11", "双11", "大促"], ["ROAS", "广告活动"]);
const P618 = entry("promo618", "618 投放", "2026 年 618 大促（6 月 1 日至 18 日）的广告投放复盘。", ["618", "年中大促"], ["ROAS", "广告活动"]);
const POINTS = entry("points", "会员积分", "会员积分的发放与兑换。", ["积分兑换量"], ["会员"]);
const tcOf = (userText: string, relevant: RankedEntry[], o: { applied?: boolean; handoff?: RankedEntry[]; entries?: RankedEntry[]; inUse?: string[] } = {}) =>
  ({
    userText,
    askUser: "on",
    ontologyInUse: new Set(o.inUse ?? []),
    ontology: { core: { id: "onto_core" } },
    ontologyCatalog: { entries: o.entries ?? [D11, P618, POINTS], relevant, scopes: new Map(), ...(o.applied || o.handoff ? { pick: { applied: o.applied, handoff: o.handoff, keyword: relevant } } : {}) },
  }) as never;

test("#19：期间是相对今天的预设就当「当下」，场景闸不拦（任何语言）；具体日期照旧拦；看参数不看原话", () => {
  for (const text of ["지난주 Meta ROAS", "ROAS de la semana pasada", "ROAS letzte Woche", "上周 ROAS", "Quelles sont les 3 campagnes avec le pire ROAS la semaine dernière ?"]) {
    const tc = tcOf(text, [D11, P618]);
    for (const period of ["last_week", "today", "yesterday", "this_month", "last_month", "last_7_days", "last_45_days"]) assert.equal(scene.needsSceneAsk(tc, [], { period }), null, `${text} ${period}`);
    assert.ok(scene.needsSceneAsk(tc, [], { period: { from: "2025-11-01", to: "2025-11-11" } }), `${text}：具体日期照旧问`);
    assert.ok(scene.relativePeriod("last_week") && !scene.relativePeriod({ from: "2025-11-01", to: "2025-11-11" }) && !scene.relativePeriod(undefined));
  }
});

test("#77：一条消息开始时只在意图判断判定「几个都可能」时先问场景；只有关键词、拿不准时交给模型（写操作不再按原话认）", () => {
  for (const text of ["광고 일시 중지해줘", "pausa la campaña", "Kampagne pausieren", "把 ROAS 低于 1 的活动都暂停"]) {
    assert.equal(scene.submitSceneAsk(tcOf(text, [D11, P618]), []), null, `${text}：只有关键词，不预判`);
    assert.equal(scene.submitSceneAsk(tcOf(text, [], { handoff: [D11, P618] }), []), null, `${text}：拿不准交给模型`);
  }
  assert.deepEqual(scene.submitSceneAsk(tcOf("¿cuál promoción funcionó mejor?", [D11, P618], { applied: true }), [])?.map((e) => e.slug), ["double11", "promo618"], "意图判断判定几个都可能：先问");
  assert.match(LIVE_WRITE_NOTE, /公共本体[\s\S]*不用问用哪个大促场景[\s\S]*确认卡/);
});

test("#78：basisAsset 只认本轮读过的资产；声明后场景闸不拦", () => {
  assert.equal(checkBasisAsset("asset_1", new Set(["asset_1"])), null);
  assert.equal(checkBasisAsset("asset_1", new Set())?.code, "ref_unresolved");
  assert.equal(checkBasisAsset("asset_1", undefined)?.code, "ref_unresolved");
  assert.equal(checkBasisAsset("", new Set(["asset_1"]))?.code, "missing");
  assert.equal(scene.needsSceneAsk(tcOf("según el informe, ¿cuál es el umbral?", [D11, P618]), [], { asset: true }), null);
  assert.ok(scene.needsSceneAsk(tcOf("según el informe, ¿cuál es el umbral?", [D11, P618]), []), "没声明：照旧（服务端不读原话）");
});

test("#79：意图判断判定几个都可能、其中有促销复盘（kind: promo）时，其余促销复盘一起列；只有关键词时按目录内容认独有 / 共有的叫法（不靠词表）", () => {
  const bf = entry("bf", "黑五投放", "黑五的复盘。", [], [], { kind: "promo" });
  const cny = entry("cny", "年货节投放", "年货节的复盘。", [], [], { kind: "promo" });
  const entries = [bf, cny, POINTS, P618];
  // Jev 把概率分摊在黑五和会员积分上（泛指「프로모션」）：年货节同是促销复盘，一起列；积分不是
  assert.deepEqual(scene.candidateScenes(tcOf("프로모션 성과", [bf, POINTS], { applied: true, entries })).map((e) => e.slug), ["bf", "points", "cny"]);
  assert.deepEqual(scene.candidateScenes(tcOf("¿cómo fueron las promociones?", [bf], { applied: true, entries })).map((e) => e.slug), ["bf"], "判定了一个：照它");
  // 促销复盘只按结构标记 kind 认（WP17 #99：模板「大促复盘」与门槛种子自带 kind，不再认标识 promo）
  assert.ok(scene.isPromoScene({ kind: "promo" }));
  assert.equal(scene.isPromoScene({ slug: "promo" } as never), false);
  // 只有关键词：「大促」两个场景的说明里都有 → 不算点名、两个都列；「双11」只有双 11 有 → 点名
  const all = [D11, P618, POINTS];
  assert.equal(scene.sceneNamed(D11, "大促一共花了多少", all), false);
  assert.equal(scene.sceneNamed(D11, "双11 一共花了多少", all), true);
  assert.deepEqual(scene.candidateScenes(tcOf("大促一共花了多少", [D11])).map((e) => e.slug), ["double11", "promo618"]);
  assert.deepEqual(scene.candidateScenes(tcOf("双11 一共花了多少", [D11])).map((e) => e.slug), ["double11"]);
  assert.equal(scene.needsSceneAsk(tcOf("双11 和 618 比一比", [D11, P618]), []), null, "几个都点了名：不问");
});

test("ML-rank：场景还没定时口径只看公共本体；定了（只剩一个、在用、意图判断给出的几个）才加上场景", () => {
  assert.deepEqual([...scene.basisScopeIds(tcOf("Welche 3 Kampagnen hatten letzte Woche den schlechtesten ROAS?", [], { handoff: [D11, P618] }))!], ["onto_core"]);
  assert.deepEqual([...scene.basisScopeIds(tcOf("ROAS", [D11, P618]))!], ["onto_core"], "只有关键词、几个：没定");
  assert.deepEqual([...scene.basisScopeIds(tcOf("双11 的 ROAS", [D11]))!].sort(), ["onto_core", "onto_double11"]);
  assert.deepEqual([...scene.basisScopeIds(tcOf("哪个大促最好", [D11, P618], { applied: true }))!].sort(), ["onto_core", "onto_double11", "onto_promo618"]);
  assert.deepEqual([...scene.basisScopeIds(tcOf("那 Google 呢", [D11, P618], { inUse: ["onto_promo618"] }))!].sort(), ["onto_core", "onto_promo618"]);
});

// ---------------------------------------------------------------- 端到端

const kumiTurn = (i: ScriptInput) => /你是 Kumi/.test(i.system);
const jsonOf = (c: string) => JSON.parse(c.slice(c.indexOf("{")));
const hintOf = (i: ScriptInput | undefined) => /<ontology_hint>[\s\S]*?<\/ontology_hint>/.exec(JSON.stringify(i?.messages ?? []).replace(/\\n/g, "\n").replace(/\\"/g, '"'))?.[0] ?? "";
async function run(input: string, calls: (i: ScriptInput, step: number) => { calls?: { id: string; name: string; args: Record<string, unknown> }[]; text?: string }): Promise<ScriptInput[]> {
  const seen: ScriptInput[] = [];
  let step = 0;
  model.setScript("wp9", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    seen.push(i);
    return calls(i, step++) as never;
  });
  const sid = (await app.request("/sessions", "POST", {})).body.id;
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  await app.waitRun(r.body.runId);
  return seen;
}

test("端到端 ML-rank / #19：意图判断超时、候选交给模型时，任何语言的提示都写明相对今天的期间用公共本体；口径卡只问公共本体的口径", async () => {
  fakeDelay = 3000;
  fakeProbs = { bf: 0.9 };
  for (const input of ["Welche 3 Kampagnen hatten letzte Woche den schlechtesten ROAS im 大促?", "지난주 大促 ROAS가 가장 낮은 캠페인 3개"]) {
    const seen = await run(input, () => ({ text: "好" }));
    const hint = hintOf(seen[0]);
    assert.match(hint, /系统没能确定是哪一个。候选：[\s\S]*黑五投放[\s\S]*年货节投放/, hint);
    assert.match(hint, /相对今天的一段时间[\s\S]*公共本体（core，实时数据），不用问场景/, "不按原话认「上周」：规则写给模型");
    assert.doesNotMatch(hint, /可能和多个场景本体有关/, "不强制先问场景");
    assert.doesNotMatch(hint, /ROAS 的口径（(黑五|年货节)/, "场景没定，口径卡不问场景里的口径");
  }
  fakeDelay = 0;
});

test("端到端 #77：只有关键词命中几个（意图判断关着）时不强制先问场景，把候选与规则交给模型（动作工具上的说明见 tests/ontology-integration-actions.test.ts）", async () => {
  process.env.KUMI_DECIDE_ONTOLOGY_PICK = "off";
  try {
    const seen = await run("大促的广告活动 pausa la campaña", () => ({ text: "好" }));
    const hint = hintOf(seen[0]);
    assert.doesNotMatch(hint, /可能和多个场景本体有关/, hint);
    assert.match(hint, /系统没能确定是哪一个[\s\S]*改在投广告/, hint);
  } finally {
    delete process.env.KUMI_DECIDE_ONTOLOGY_PICK;
  }
});

test("端到端 #78：basisAsset 没读过退回（先读再算）；读过就按资产的口径算，不问口径", async () => {
  const { createAsset } = await import("../server/assets/repo.ts");
  const report = await createAsset(owner, "page", "Informe semanal", { content: "<p>Umbral de ROAS (plataforma): 2.0</p>", description: "" }, { parentId: null });
  const args = { metric: "platform_roas", period: "last_week", basisAsset: report.id };
  // 没读：退回 ref_unresolved
  let seen = await run("según el informe, ¿cuál es el umbral de ROAS?", (_i, step) => (step === 0 ? { calls: [{ id: "m1", name: "compute_metric", args }] } : { text: "好" }));
  assert.match(seen.at(-1)!.toolResults.at(-1)!.content, /ref_unresolved[\s\S]*basisAsset|basisAsset[\s\S]*ref_unresolved/);
  // 先读再算：不问口径，按资产（族里的默认口径）算并写进「替你做的选择」
  seen = await run("según el informe, ¿cuál es el umbral de ROAS?", (_i, step) =>
    step === 0 ? { calls: [{ id: "r1", name: "read_reference", args: { id: report.id } }] } : step === 1 ? { calls: [{ id: "m2", name: "compute_metric", args }] } : { text: "好" },
  );
  const out = jsonOf(seen.at(-1)!.toolResults.at(-1)!.content);
  assert.ok(!out.needsBasis && !out.needsScene, JSON.stringify(out).slice(0, 300));
  assert.ok(out.metric?.name, JSON.stringify(out).slice(0, 300));
  assert.match(out.answerNotes.join("\n"), /资产里写明的口径/);
});

test("端到端 #19：意图判断判定「都不相关」时提示用公共本体，不看原话是不是中英日的「当下」", async () => {
  fakeProbs = { [NO_ONTOLOGY]: 0.95 };
  const seen = await run("¿Cuánto gastamos la semana pasada en 大促?", () => ({ text: "好" }));
  assert.match(hintOf(seen[0]), /这一条不用场景本体：要取数就用公共本体/);
});
