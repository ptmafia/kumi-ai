// 外部信号的演示走查缺陷（fix/ctx-demo-1016，2026-10-15）：
// - 天气接口正常、只是没有值得注意的天气：结果写明「取到了、没有值得注意的」，不和「没取到」混在一起；
// - 新闻各来源合计的条数比写入的多（演示：Google News 63 条只写入 56 条）：同一链接在几个关注词里都搜到，只记一次——结果里写明少了几条、为什么；
// - 投放地区不能超出用户说过的 / Meta 定向里的：用户只说了东京，模型自己加了「大阪」→ 不出卡，退回要先问。
// sqlite / pg 都跑。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { startFakeSignals } from "./helpers/fake-signals.ts";

await setupTestDb("ctx-demo-1016-signals");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const { localDate } = await import("../shared/ontology/time.ts");
const TZ = "Asia/Tokyo";
const today = localDate(Date.now(), TZ)!;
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
const { Memberships } = await import("../server/db/entities.ts");
const { getOntology, patchOntology, ensureCore, saveDraft } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const svc = await import("../server/ontology/signals/service.ts");
const tools = await import("../server/ontology/signals/tools.ts");
const providers = await import("../server/ontology/signals/providers.ts");

const ws = app.workspace;
const me = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ctx = { workspaceId: ws, userId: me, role: "owner" as const };
await ensureCore(ctx);
await patchOntology(ctx, "core", { settings: { timezone: TZ } as never });
const def = {
  types: [{ name: "note", title: "备注", description: "随手记", kind: "entity", origin: "native", storage: "stored", primaryKey: ["code"], titleProperty: "code", properties: [{ name: "code", title: "编号", type: "identifier", required: true, description: "编号" }] }],
  links: [],
  constraints: [],
  guidance: [],
  measures: [],
  metrics: [],
  actions: [],
};
await saveDraft(ctx, "core", { definition: def as never, expectedDraftHash: (await getOntology(ctx, "core")).data.draftHash });
await publish(ctx, "core", { kind: "auto_apply" } as never);

test("地名写法：东京 / 東京 / Tokyo 对成同一座城市（和 Meta 定向、之前的设置比）；用户说过没有看 userQuote 原话（WP12 #83）", () => {
  assert.equal(providers.regionKey("东京"), providers.regionKey("東京"));
  assert.equal(providers.regionKey("Tokyo"), "tokyo");
  const said = tools.regionsFromUser([{ name: "Tokyo", userQuote: "东京" }, { name: "東京", userQuote: "东京" }, { name: "大阪" }, { name: "Osaka", userQuote: "大阪" }], ["接入日本东京的天气"]);
  assert.deepEqual([...said], ["Tokyo", "東京"]);
});

test("天气取到了但没有值得注意的（大阪不下雨）：status ok、写明「取到了…没有值得注意的天气」，模型看到的是「取到了」；新闻同一链接在两个关注词里都搜到：只记一次，并写明少了几条、为什么", async () => {
  const r = await svc.setupSignals({ ...ctx, trusted: false } as any, { sources: ["weather", "news"], regions: ["大阪"], keywords: ["スニーカー", "运动鞋"], time: "07:30" });
  const c = r.collected!;
  const weather = c.sources.find((s) => s.source === "weather")!;
  assert.equal(weather.status, "ok");
  assert.equal(weather.events, 0);
  assert.match(weather.message ?? "", /天气取到了/);
  const news = c.sources.find((s) => s.source === "news")!;
  // 两个关注词各转出 1 条（同一篇），第二条是重复的
  assert.equal(news.events, 2);
  assert.equal(news.duplicates, 1);
  assert.equal(c.events.length, 1);
  const view = tools._test.collectView(c) as any;
  const w = view.sources.find((s: any) => s.source === "weather");
  assert.equal(w.fetched, "取到了");
  assert.match(w.note, /天气取到了（大阪，.* 共 18 天的日值），这段时间没有值得注意的天气/);
  assert.match(view.reading, /不是没取到/);
  const n = view.sources.find((s: any) => s.source === "news");
  assert.equal(n.written, 1);
  assert.ok(n.details.some((d: string) => /2 个关注词共读到 8 条/.test(d)), JSON.stringify(n.details));
  assert.ok(n.details.some((d: string) => /不在最近 7 天、或没有日期 \/ 链接、或同一链接重复的 6 条/.test(d)), JSON.stringify(n.details));
  assert.match(view.duplicatesNote, /各来源合计 2 条，其中 1 条和别的关注词 \/ 来源是同一篇（同一链接），只记一次；实际写入 1 条/);
});

// ---------------------------------------------------------------- 对话：地区不能超出用户说的

const pr = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "sig-demo", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(pr.status, 201, pr.text);
let script: (i: ScriptInput) => any = () => ({ text: "好" });
model.setScript("sig-demo", (i) => (/你是 Kumi/.test(i.system) ? script(i) : { text: "会话" }));

test("用户只说了日本 / 东京，模型自己加了京都：不出确认卡（之前设置过的大阪算已有的），退回写明「用户没说过」、要先问；只写东京就出卡", async () => {
  let refused = "";
  script = (i) => {
    if (!i.toolResults.length) return { calls: [{ id: "s1", name: "setup_external_signals", args: { sources: ["weather", "holidays"], regions: [{ name: "Tokyo", userQuote: "东京" }, { name: "京都" }], keywords: [] } }] };
    if (i.toolResults.length === 1) {
      refused = i.toolResults[0].content;
      return { calls: [{ id: "s2", name: "setup_external_signals", args: { sources: ["weather", "holidays"], regions: [{ name: "東京", userQuote: "东京" }], keywords: [] } }] };
    }
    return { text: "好了。" };
  };
  const sid = (await app.request("/sessions", "POST", {})).body.id;
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input: "我们在日本投放，主要是东京，把天气和节假日接进来" });
  assert.equal(r.status, 201, r.text);
  const w = await app.waitRun(r.body.runId, (x: any) => x.status !== "running");
  assert.equal(w.status, "awaiting_approval", w.error);
  assert.match(refused, /没出确认卡：地区「京都」找不到用户说过它的原话/);
  assert.match(refused, /ask_user/);
  assert.equal(w.actions.length, 1, "只出了一张卡（第二次）");
  assert.deepEqual(w.actions[0].preview.data.regions, ["東京"]);
  await app.request(`/actions/${w.actions[0].id}/decision`, "POST", { approved: false, reason: "先不接" });
  await app.waitRun(r.body.runId);
});
