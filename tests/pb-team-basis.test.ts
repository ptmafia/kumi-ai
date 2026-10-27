/**
 * 纠正即沉淀之后，所有回答路径都按团队口径算（本体实测 2026-10-27 P0-2：Sonnet 把「ROAS（Shopify 实收）」连同「ROAS」这个叫法发布了，
 * 新会话问「上周 ROAS 多少？」，快速通道仍直接按平台口径答 2.38）。
 *   - 要先同步才能算的口径（自有口径 ROAS、MER）同步好以后就是一个口径（以前一律不算，「ROAS」看起来只有平台口径一个）；没同步时照旧不算；
 *   - 团队把族的叫法（「ROAS」）原样登记成某一个口径的叫法（同义词，或标题就是它）：这就是团队定的口径——口径闸、快速通道都直接按它算、不再问；
 *     几个口径都登记了：按最近认证的；分不出来就先问；
 *   - 用户自己点名了口径（「平台 ROAS」）照旧按用户说的。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { startFakePlatforms } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore, withStoreMetrics } from "./helpers/ontology-live.ts";

await setupTestDb("pb-team-basis");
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
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const basis = await import("../server/ontology/basis.ts");
const { fastBasisOf } = await import("../server/engine/fast-answer.ts");
const sync = await import("../server/ontology/sync.ts");
const { invalidateLiveCache } = await import("../server/ontology/live-cache.ts");
const { addDays } = await import("../shared/ontology/time.ts");
const { dateInZone } = await import("../shared/ontology/expr.ts");
const { saveDraft, getOntology } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
type Ctx = import("../server/store.ts").Context;

const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneByOrFail({ workspaceId: ws, role: "owner" });
const owner: Ctx = { workspaceId: ws, userId: ownerRow.userId, role: "owner" };
await addFakeIntegrations(owner, fake);
// 和数据包一样：自有口径的 ROAS 带括注（「ROAS（自有口径）」），MER 单独一个
await publishDtcCore(owner, (d) => {
  withStoreMetrics(d);
  const roas = d.metrics.find((m) => "name" in m && m.name === "roas") as { title: string; synonyms: string[] };
  roas.title = "ROAS（自有口径）";
  roas.synonyms = ["我方 ROAS", "真实 ROAS"];
});
sync._setSyncHooks({ continue: async () => {}, notify: async () => {} });
const rtNow = () => loadRuntime(owner, { ids: ["core"] });

/** 发布一版：改公共本体草稿里的指标（团队纠正口径后发布的那一版） */
async function republish(edit: (metrics: any[]) => void) {
  const cur = await getOntology(owner, "core");
  const def = structuredClone(cur.data.draft);
  edit(def.metrics as any[]);
  await saveDraft(owner, "core", { definition: def, expectedDraftHash: cur.data.draftHash });
  await publish(owner, "core");
}

test("要先同步的口径：没同步时不算一个口径（「ROAS」只有平台口径）；同步好以后算，没人认领时先问", async () => {
  const before = await rtNow();
  assert.equal(basis.familyOf(before, "platform_roas"), null, "没同步：自有口径暂不可算，不成族");
  const today = dateInZone(Date.now(), "Asia/Shanghai");
  await sync.startSync(owner, { types: ["order", "ad_spend_daily"], since: addDays(today, -40) });
  await sync.runSyncUntilIdle(ws, "order");
  await sync.runSyncUntilIdle(ws, "ad_spend_daily");
  const rt = await rtNow();
  const f = basis.familyOf(rt, "platform_roas");
  assert.ok(f, "同步好以后自有口径算一个口径");
  assert.deepEqual(f!.variants.map((v) => v.name).sort(), ["platform_roas", "roas"]);
  assert.equal(basis.teamBasis(rt, f!), null, "没有哪个口径认领「ROAS」这个叫法");
  assert.equal(basis.resolveBasis(rt, f!, { questions: [], memories: [] }), null, "先问");
});

test("团队把「ROAS」定成「ROAS（Shopify 实收）」并发布：口径闸、快速通道都按它算；用户点名平台口径时照旧按平台口径", async () => {
  // Sonnet 实测的那一版：MER 的公式不动，改名「ROAS（Shopify 实收）」、叫法里加上「ROAS」
  await republish((ms) => {
    const mer = ms.find((m) => m.name === "mer");
    mer.title = "ROAS（Shopify 实收）";
    mer.synonyms = ["ROAS", "实收 ROAS", "MER"];
  });
  const rt = await rtNow();
  const f = basis.familyOf(rt, "platform_roas")!;
  assert.deepEqual(f.variants.map((v) => v.name).sort(), ["mer", "platform_roas", "roas"]);
  assert.equal(f.term, "ROAS");
  assert.equal(basis.teamBasis(rt, f), "mer");
  assert.deepEqual(basis.resolveBasis(rt, f, { questions: [], memories: [] }), { kind: "team", metric: "mer" });
  // 用户在这个会话里选过别的口径、或者说了「平台」：照用户的
  const form = basis.basisQuestion([f], "zh").form;
  assert.deepEqual(basis.resolveBasis(rt, f, { questions: [{ status: "answered", form, values: { basis: "platform_roas" }, at: 1 }], memories: [] }), { kind: "answered", metric: "platform_roas" });
  // 快路：族的叫法本身不算用户点名了哪个口径；「平台 ROAS」是平台口径自己的叫法（不被「ROAS」吞掉）
  assert.equal(fastBasisOf("上周 ROAS 多少？", f, rt), null);
  assert.equal(fastBasisOf("上周平台 ROAS 多少？", f, rt)?.metric, "platform_roas");
  // 首页「今天」的关键指标：ROAS 换成团队口径（同步好了，能按天算）
  const { headlineMetrics } = await import("../server/today/detect.ts");
  const picked = (await headlineMetrics(rt, [])).map((x) => x.name);
  assert.equal(picked[0], "mer", picked.join(","));
  assert.ok(!picked.includes("platform_roas"), picked.join(","));
});

test("几个口径都登记了「ROAS」：按最近认证的那个；认证时间一样（分不出来）就先问", async () => {
  const rt = await rtNow();
  const f = basis.familyOf(rt, "platform_roas")!;
  const roas = rt.metrics.get("roas")!;
  const mer = rt.metrics.get("mer")!;
  // 运行时里的定义是缓存里那一份：换成副本再改，不动缓存
  const saved = { roas: roas.def, mer: mer.def };
  try {
    roas.def = { ...saved.roas, synonyms: [...(saved.roas.synonyms ?? []), "ROAS"], certified: { by: owner.userId!, at: 2000 } };
    mer.def = { ...saved.mer, certified: { by: owner.userId!, at: 1000 } };
    assert.equal(basis.teamBasis(rt, f), "roas", "最近认证的");
    mer.def = { ...saved.mer, certified: { by: owner.userId!, at: 2000 } };
    assert.equal(basis.teamBasis(rt, f), null, "分不出来");
    assert.equal(basis.resolveBasis(rt, f, { questions: [], memories: [] }), null, "先问");
  } finally {
    roas.def = saved.roas;
    mer.def = saved.mer;
  }
});

// ---------------------------------------------------------------- 端到端：新会话问「上周 ROAS 多少？」

const p = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "kumi-pb", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(p.status, 201, p.text);
const kumiTurn = (i: ScriptInput) => /你是 Kumi/.test(i.system);
const jsonOf = (c: string) => JSON.parse(c.slice(c.indexOf("{")));

async function ask(input: string, script: (i: ScriptInput, n: number) => ReturnType<Parameters<typeof model.setScript>[1]>) {
  const seen: ScriptInput[] = [];
  model.setScript("kumi-pb", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    seen.push(i);
    return script(i, seen.length - 1);
  });
  invalidateLiveCache(ws);
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  const done = await app.waitRun(r.body.runId);
  assert.equal(done.status, "completed", JSON.stringify(done).slice(0, 600));
  const detail = (await app.request(`/sessions/${sid}`)).body;
  return { seen, messages: detail.messages as any[] };
}

test("新会话「上周 ROAS 多少？」：快速通道按团队口径（ROAS（Shopify 实收））算，不再是平台口径；「我替你做了这些选择」写明按团队口径", async () => {
  const r = await ask("上周 ROAS 多少？", () => ({ text: "好" }));
  // 系统代答了 compute_metric（夹具的订单不一定落在上周，数可能是空的、不出卡片：这里只看按哪个口径算）
  assert.ok(r.seen[0].toolResults.length >= 1, "走快速通道（系统代答）");
  const computed = jsonOf(r.seen[0].toolResults[0].content);
  assert.equal(computed.metric.name, "mer", JSON.stringify(computed.metric));
  assert.ok((computed.answerNotes as string[]).some((n) => /团队/.test(n)), JSON.stringify(computed.answerNotes));
  const step = r.messages.find((m) => m.role === "toolResult" && m.data?.toolName === "compute_metric");
  assert.equal(step.data.details?.basis?.why, "team", JSON.stringify(step.data.details?.basis));
  assert.equal(step.data.details?.basis?.chosen?.name, "mer");
});

test("要按平台拆，而团队口径（MER）只能按日期看：不硬换，照旧先问口径（复核 I1）", async () => {
  const r = await ask("各平台上周的 ROAS", (i) => (i.toolResults.length ? { text: "好" } : { calls: [{ id: "c2", name: "compute_metric", args: { metric: "platform_roas", period: "last_week", groupBy: ["platform"] } }] }));
  const res = jsonOf(r.seen.flatMap((s) => s.toolResults)[0].content);
  assert.equal(res.needsBasis, true, JSON.stringify(res).slice(0, 300));
});

test("模型自己调 compute_metric（平台口径、没声明口径）：口径闸按团队口径算", async () => {
  const r = await ask("ROAS 现在怎么样，按上周算", (i) => (i.toolResults.length ? { text: "好" } : { calls: [{ id: "c1", name: "compute_metric", args: { metric: "platform_roas", period: "last_week" } }] }));
  const res = r.seen.flatMap((s) => s.toolResults).map((t) => jsonOf(t.content)).find((j) => j.metric);
  assert.equal(res.metric.name, "mer");
});

test("建规则「ROAS 低于 1.5 就告诉我」：没点名口径按团队口径建；用户点名「平台 ROAS」（模型声明 basisQuote）按平台口径", async () => {
  const { msgSay } = await import("../shared/ontology/readable.ts");
  const card = async (input: string, basisQuote?: string) => {
    model.setScript("kumi-pb", (i) => {
      if (!kumiTurn(i)) return { text: "标题" };
      return i.toolResults.length ? { text: "好" } : { calls: [{ id: "r1", name: "create_rule", args: { when: { metric: { name: "platform_roas", period: "yesterday", op: "<", value: 1.5 } }, then: [{ notify: ["creator"] }], ...(basisQuote ? { basisQuote } : {}) } }] };
    });
    const sid = (await app.request("/sessions", "POST", {})).body.id as string;
    const r = await app.request(`/sessions/${sid}/runs`, "POST", { input });
    const w = await app.waitRun(r.body.runId, (x: any) => x.status === "awaiting_approval" || x.status !== "running");
    assert.equal(w.status, "awaiting_approval", JSON.stringify(w).slice(0, 400));
    const s = msgSay(w.actions[0].preview.data.sentence, "zh");
    await app.request(`/actions/${w.actions[0].id}/decision`, "POST", { approved: false });
    await app.waitRun(r.body.runId);
    return s;
  };
  assert.match(await card("ROAS 低于 1.5 就告诉我"), /ROAS（Shopify 实收）/);
  assert.match(await card("平台 ROAS 低于 1.5 就告诉我", "平台 ROAS"), /ROAS（平台口径）/, "模型声明了用户点名的口径（原话对得上）");
  assert.match(await card("ROAS 低于 1.5 就告诉我", "平台 ROAS"), /ROAS（Shopify 实收）/, "原话对不上的声明不算");
});
