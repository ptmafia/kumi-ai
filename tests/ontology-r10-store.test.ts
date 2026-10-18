// 真实模型走查 10（R10-2，场景与公共本体的衔接）：用走查的门店数据走一遍脚本化模型，三库都跑。
// 前提：公共本体里已经有「门店」「门店活动」和单客成本等指标（走查 9 建的），还没有数据；时区上海、币种人民币。
// - 场景标识和公共类型同名（store_event）被拒，换一个标识才建；场景默认时区 / 币种跟公共本体（不是 UTC / USD）；
// - 场景从表格长「门店活动」：公共本体已有同名类型 → 不再建一份，改为引用公共类型，数据直接导入公共类型；硬要 save_ontology 建一份同名的被拒；
// - 基准题引用公共本体指标：检查说能答，绑定这个场景的 Agent 真的算得出单客成本（与运行时同一套范围）；
// - 场景里改公共指标：拆成公共本体变更，结果写清去公共本体的「待处理」（给链接），场景详情给「有 N 项改动在公共本体里」；
// - 概览 / Agent 指令里类型名不重复；场景设置里改时区被拒（用公共本体的）。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";

await setupTestDb("ontology-r10-store");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
await import("../server/ontology/change-review.ts");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships } = await import("../server/db/entities.ts");
const { getOntology, patchOntology, saveDraft } = await import("../server/ontology/defs.ts");
const { growType, linkTargetFromTable } = await import("../shared/ontology/build/grow-type.ts");
const { loadRuntime } = await import("../server/ontology/runtime.ts");

const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" });
const owner = { workspaceId: ws, userId: ownerRow!.userId, role: "owner" as const };
await getOntology(owner, "core");
await patchOntology(owner, "core", { settings: { timezone: "Asia/Shanghai", currency: "CNY" } as never });

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "r10s", contextWindow: 64000, maxRetries: 0 }, "k");
// 本体搭建在 Kumi 的搭建模式里（S2-2）：Kumi 用这个模型连接，会话带 build 进入本体搭建
assert.equal((await app.request("/settings/assistant", "PUT", { providerId: provider.id })).status, 200);
const agentId = await (await import("../server/engine/kumi.ts")).kumiAgentId({ workspaceId: app.workspace });

type Step = (r: Record<string, any>, i: ScriptInput) => any;
let steps: Step[] = [];
const seen: Record<string, any> = {};
const errors: Record<string, string> = {};
const jsonOf = (content: string) => {
  try {
    return JSON.parse(content.replace(/^\s*\[step:[^\]]+\]\s*/, "").replace(/^[^{]*/, ""));
  } catch {
    return { raw: content };
  }
};
model.setScript("r10s", (i) => {
  if (!i.tools.length) return { text: "会话标题" };
  const r: Record<string, any> = {};
  for (const x of i.toolResults) {
    r[x.id] = jsonOf(x.content);
    errors[x.id] = x.content;
  }
  Object.assign(seen, r);
  seen.system = i.system;
  const step = steps[i.toolResults.length] ?? (() => ({ text: "好的。" }));
  return step(r, i);
});
const call = (id: string, name: string, args: unknown) => ({ calls: [{ id, name, args }] });

const raw = (file: string) => readFileSync(new URL(`./fixtures/ontology/real-walk-9/${file}`, import.meta.url), "utf8");
const table = (file: string) => {
  const [head, ...lines] = raw(file).trim().split(/\r?\n/);
  const columns = head.split(",");
  return { columns, rows: lines.map((l) => Object.fromEntries(l.split(",").map((v, k) => [columns[k], v]))) };
};
async function upload(sessionId: string, name: string, body: string): Promise<string> {
  const up = await fetch(app.base + `/api/sessions/${sessionId}/uploads?name=${encodeURIComponent(name)}`, {
    method: "POST",
    headers: { cookie: app.cookie, "x-workspace-id": ws, "content-type": "text/csv", origin: app.base },
    body,
  });
  assert.equal(up.status, 201, await up.clone().text());
  return (await up.json()).id;
}
async function send(sessionId: string, input: string, attachments: string[] = []) {
  const r = await app.request(`/sessions/${sessionId}/runs`, "POST", { input, attachments });
  assert.equal(r.status, 201, r.text);
  return r.body.runId as string;
}
const pausedOrDone = (x: any) => x.status === "awaiting_approval" || !["running"].includes(x.status);
async function drive(runId: string): Promise<{ run: any; approved: any[] }> {
  const approved: any[] = [];
  for (let k = 0; k < 30; k++) {
    const run = await app.waitRun(runId, pausedOrDone);
    if (run.status !== "awaiting_approval") return { run, approved };
    for (const a of run.actions ?? []) {
      if (a.status !== "awaiting_approval") continue;
      approved.push(a);
      const r = await app.request(`/actions/${a.id}/decision`, "POST", { approved: true });
      assert.equal(r.status, 200, r.text);
    }
  }
  throw new Error("运行没结束");
}
async function ownerPublish(ref: string, consentTypes: string[] = []) {
  for (const type of consentTypes) {
    const c = await app.request("/ontology/consents", "POST", { ontology: ref, type });
    assert.equal(c.status, 201, c.text);
  }
  const list = (await app.request(`/ontology/${ref}/changes`)).body;
  assert.ok(list.groups, JSON.stringify(list).slice(0, 500));
  const ids = list.groups.flatMap((g: any) => g.items).filter((x: any) => x.mustReview && x.review?.verdict !== "approve").map((x: any) => x.id);
  if (ids.length) assert.equal((await app.request(`/ontology/${ref}/changes/decide`, "POST", { ids, verdict: "approve" })).status, 200);
  const cur = (await app.request(`/ontology/${ref}`)).body;
  const p = await app.request(`/ontology/${ref}/publish`, "POST", { expectedDraftHash: cur.data.draftHash });
  assert.equal(p.status, 200, p.text);
  return p.body;
}

// ---- 前提：公共本体已有门店、门店活动（走查 9 建的）和单客成本，没有数据 ----
const stores = table("stores.csv");
const events = table("store-events.csv");
const gStore = growType({ table: stores, name: "store", title: "门店", sourceLabel: "走查9-门店.csv", locale: "zh" });
const storeKey = gStore.type.primaryKey[0];
const gEvent = growType({
  table: events,
  name: "store_event",
  title: "门店活动",
  sourceLabel: "走查9-门店活动.csv",
  locale: "zh",
  currency: "CNY",
  linkTargets: [linkTargetFromTable(stores, { type: "store", title: "门店", key: storeKey, keyTitle: "门店名", primaryKey: [storeKey], column: "门店名" })],
  base: { types: [gStore.type], links: [], measures: [], metrics: [], constraints: [], guidance: [], actions: [] } as never,
});
const col = (g: typeof gEvent, c: string) => g.mapping[c]!;
const timeProp = col(gEvent, "日期");
const measures = [
  { name: "event_cost", title: "活动费用", description: "门店活动花的钱", on: "store_event", agg: "sum", property: col(gEvent, "活动费用"), time: timeProp },
  { name: "event_visitors", title: "到店人数", description: "门店活动来了多少人", on: "store_event", agg: "sum", property: col(gEvent, "到店人数"), time: timeProp },
];
const cpv = { name: "cost_per_visitor", title: "单客成本", synonyms: ["每位到店成本"], description: "活动费用 ÷ 到店人数：拉一个人进店花多少钱", type: "ratio", numerator: "event_cost", denominator: "event_visitors", dimensions: ["store", "store.city", "date"], grains: ["day", "month"], timezone: "Asia/Shanghai", currency: "CNY", perspective: "ours", format: "currency" };
await saveDraft(owner, "core", {
  changes: [
    ...gStore.changes,
    ...gEvent.changes,
    ...measures.map((m) => ({ op: "add", kind: "measure", name: m.name, value: m })),
    { op: "add", kind: "metric", name: cpv.name, value: cpv },
  ] as never,
});
await ownerPublish("core", ["store"]);
const coreId = (await getOntology(owner, "core")).id;
const linkName = (await getOntology(owner, "core")).data.published.links.find((l: any) => l.from === "store_event")?.name;
assert.ok(linkName, "门店活动 → 门店 的关系");

let session = "";
let scenarioId = "";

test("建场景：标识和公共类型同名被拒；默认时区 / 币种跟公共本体；从表格长门店活动改为引用公共类型、数据导进公共类型；检查说能答", async () => {
  session = (await app.request("/sessions", "POST", { build: { kind: "ontology" } })).body.id;
  const fStores = await upload(session, "走查9-门店.csv", raw("stores.csv"));
  const fEvents = await upload(session, "走查9-门店活动.csv", raw("store-events.csv"));
  steps = [
    () => call("s_bad", "create_scenario", { name: "门店活动", slug: "store_event", description: "各城市门店活动的单客成本", uses: ["store", "store_event"] }),
    () => call("s_ok", "create_scenario", { name: "门店活动", slug: "store_ops", description: "各城市门店活动的单客成本", uses: ["store", "store_event"] }),
    () => call("g_event", "propose_type_from_data", { file: fEvents, name: "store_event", title: "门店活动" }),
    // 硬要在场景里建一份同名的：被拒
    (r) => call("dup", "save_ontology", { target: r.s_ok.id, changes: [{ op: "add", kind: "type", name: "store_ops.store_event", value: { ...gEvent.type, name: "store_ops.store_event" } }] }),
    (r) => call("pi_ev", "preview_import", r.g_event.useCore.importArgs),
    (r) => call("im_ev", "import_objects", r.pi_ev.importArgs),
    () => call("g_store", "propose_type_from_data", { file: fStores, name: "shop", title: "门店" }),
    (r) => call("pi_st", "preview_import", r.g_store.useCore.importArgs),
    (r) => call("im_st", "import_objects", r.pi_st.importArgs),
    () => call("bench", "save_benchmark_questions", { questions: [{ input: "9 月各城市门店活动的单客成本", types: ["store_event"], metrics: ["单客成本"] }] }),
    () => call("chk", "run_ontology_checks", {}),
    () => ({ text: "场景建好了，引用了公共本体的门店和门店活动，数据也导进去了。" }),
  ];
  const runId = await send(session, "带我从零搭建门店活动的本体，表在附件里", [fStores, fEvents]);
  const d = await drive(runId);
  assert.equal(d.run.status, "completed", d.run.error);
  assert.match(errors.s_bad, /场景标识「store_event」和公共本体的类型「门店活动」同名/);
  scenarioId = seen.s_ok.id;
  assert.ok(scenarioId, errors.s_ok);
  const sc = await getOntology(owner, scenarioId);
  assert.equal(sc.data.settings.timezone, "Asia/Shanghai", "场景默认时区跟公共本体");
  assert.equal(sc.data.settings.currency, "CNY", "场景默认币种跟公共本体");
  // 公共本体已有门店活动：不建第二份
  assert.equal(seen.g_event.useCore?.type, "store_event", errors.g_event);
  assert.equal(seen.g_event.changes.length, 0, "已经引用了：没有要保存的变更");
  assert.equal(seen.g_store.useCore?.type, "store", "名字不同、主键相同也认得出是公共本体的门店");
  assert.match(errors.dup, /公共本体里已经有「门店活动」（store_event，/);
  assert.ok(!(await getOntology(owner, scenarioId)).data.draft.types.length, "场景里没有重复的类型");
  // 数据导进公共类型
  assert.equal(seen.im_ev.status, "done", JSON.stringify(seen.im_ev).slice(0, 300));
  assert.equal(seen.im_ev.type, "store_event");
  assert.equal(seen.im_ev.counts.create, events.rows.length);
  assert.equal(seen.im_st.counts.create, stores.rows.length);
  // 检查：用公共指标的题能答
  assert.equal(seen.chk.benchmark?.answerable ?? seen.chk.answerability?.answerable, 1, JSON.stringify(seen.chk).slice(0, 600));
});

test("发布场景、绑定场景的 Agent：算得出各城市单客成本（检查说能答的，运行时真的调得到）；指令里类型不重复", async () => {
  await ownerPublish(scenarioId);
  const rt = await loadRuntime(owner, { ids: [scenarioId] });
  assert.ok(rt.metrics.has("cost_per_visitor"), "只绑场景：公共本体里度量落在引用类型上的指标看得到");
  const bench = (await app.request(`/ontology/${scenarioId}/benchmark`)).body;
  const answerable = bench.answerability.cases.filter((x: any) => x.status === "answerable");
  assert.equal(answerable.length, 1, JSON.stringify(bench.answerability));
  const { findMetric } = await import("../server/ontology/metrics.ts");
  for (const q of bench.questions) for (const m of ["单客成本"]) assert.equal(findMetric(rt, m).name, "cost_per_visitor", q.input);

  const storeAgent = await created("agent", "门店活动助手", { prompt: "回答门店活动", providerId: provider.id, model: "r10s", memoryEnabled: false, status: "draft", ontology: { ids: [scenarioId], actions: [] } });
  steps = [
    () => call("cm", "compute_metric", { metric: "单客成本", periodKind: "calendar", period: { from: "2026-09-01", to: "2026-09-30" }, groupBy: ["store.city"] }),
    () => ({ text: "各城市单客成本如上。" }),
  ];
  const s = (await app.request("/sessions", "POST", { agentId: storeAgent.id })).body.id;
  const d = await drive(await send(s, "各城市门店活动的单客成本"));
  assert.equal(d.run.status, "completed", d.run.error);
  assert.ok(!seen.cm.raw, errors.cm);
  const byCity = Object.fromEntries(seen.cm.rows.map((x: any) => [x.group["store.city"]?.title ?? x.group["store.city"], Math.round(x.value * 100) / 100]));
  assert.equal(byCity["上海"], 12.5, JSON.stringify(byCity));
  assert.equal(byCity["广州"], 51.65);
  // 指令里的本体摘要：门店、门店活动各出现一次
  const sys = seen.system as string;
  assert.ok(sys.includes("门店活动"), "摘要里有门店活动");
  assert.ok(!/门店、门店活动、门店、门店活动/.test(sys));
});

test("场景里改公共指标（稳定性 S3）：不随场景保存，给出照抄的写法；单独提交公共本体出「改公共本体（会影响所有场景）」卡，确认即评审通过，审计记在公共本体名下", async () => {
  // 场景发布后这个会话退出了本体搭建（发布收尾，S2-2）：要接着改，Kumi 先重新进入本体搭建
  assert.equal((await app.request(`/sessions/${session}`)).body.session.build.outcome, "published");
  const change = { op: "update", kind: "metric", name: "cost_per_visitor", value: { ...cpv, description: "活动费用 ÷ 到店人数（按城市比效率）" }, reason: "说明写清按城市比" };
  steps = [
    () => call("sb", "start_build", { kind: "ontology" }),
    () => call("sp", "save_ontology", { target: scenarioId, changes: [change] }),
    () => call("sb2", "start_build", { kind: "ontology", layer: "core" }),
    () => call("sc", "save_ontology", { changes: [change] }),
    () => ({ text: "好了" }),
  ];
  const d = await drive(await send(session, "单客成本的说明改一下"));
  assert.equal(d.run.status, "completed", d.run.error);
  assert.match(errors.sp, /改的是公共本体[\s\S]*会影响所有场景[\s\S]*不传 target[\s\S]*cost_per_visitor/, "场景这边不保存，告诉模型单独提交");
  assert.equal(d.approved.filter((a: any) => a.name === "保存本体变更").length, 1, JSON.stringify([d.approved.map((a: any) => [a.name, a.preview?.data?.layer]), errors.sc]).slice(0, 1500));
  const card = d.approved.find((a: any) => a.name === "保存本体变更");
  assert.equal(card.preview.data.layer, "core");
  assert.ok(card.preview.data.affectsScenarios >= 1, "卡上写明会影响所有场景");
  // 所有者能发布公共本体：确认即评审通过（单一主助手 §3.3「同一张卡，不叠加」），不用去待处理，发布公共本体就生效
  assert.match(seen.sc.next, /publish_ontology/);
  const { Audit } = await import("../server/db/entities.ts");
  const coreId = card.preview.data.ontologyId;
  const audits = await repo(Audit).find({ where: { action: "ontology.changes.save" } as never });
  assert.ok(audits.some((x: any) => x.target === coreId), "审计记在公共本体名下");
  assert.ok(!audits.some((x: any) => x.target === scenarioId && JSON.parse(x.detail ?? "{}").core > 0), "场景名下没有夹带公共本体的改动");
});

test("场景设置里改时区被拒：场景用公共本体的时区、币种", async () => {
  steps = [() => call("tz", "save_ontology", { target: scenarioId, changes: [{ op: "update", kind: "setting", name: "timezone", value: "UTC" }] }), () => ({ text: "好" })];
  const d = await drive(await send(session, "时区改成 UTC"));
  assert.equal(d.run.status, "completed", d.run.error);
  assert.match(errors.tz, /场景用公共本体的时区、币种/);
});
