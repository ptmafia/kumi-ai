// 真实模型走查 9（构建助手这一侧，R9-1）：用走查的三份样例数据各走一遍脚本化模型的从零搭建，三库都跑。
// 前提：公共本体里已经有别的业务（达人，已发布、绑了一个 Agent、有 3 道基准问题）。
// A 门店活动：公共本体有别的业务 → 第 1 步先建场景（不建场景时从表格长类型被拒）；进度、基准问题按场景存（追加，不覆盖公共本体的题；
//   整套替换要确认、确认卡写「会删掉 N 道」）；门店还没保存就长门店活动，linkTo 写刚上传的文件也算得出覆盖率；
//   选项里的数字要出自 preview_metric（自编的被退回）；只有自己能发布时不发起评审；收尾给本体页 / 待处理 / 发布的链接，
//   「已发布，现在就可以问」+ 建议问题（单一主助手 S1-4：不再绑定 Agent）；概览「限定使用它的 Agent」只列范围里有这个场景的。
// B B2B 线索：另一个会话、另一个场景，进度互不覆盖；联系人标个人信息、列名没有 field_N；商机对线索的覆盖率（线索没保存也算）；
//   用户选了「排除」后只写验证规则被退回、check 恒真被拒，带 filter 的度量才通过；确认卡依据里自编的数标「未核对」。
// C 私域社群：「本周」列没有日期 → 提示加周期日期；数据没导入不出带数字的口径题；试算漏写分母、按类型自己拆给出正确写法。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";

await setupTestDb("ontology-r9-walk");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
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
const { growType } = await import("../shared/ontology/build/grow-type.ts");
const { saveBenchmarkQuestions } = await import("../server/ontology/benchmark.ts");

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
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "r9-model", contextWindow: 64000, maxRetries: 0 }, "k");
// 本体搭建在 Kumi 的搭建模式里（S2-2）：Kumi 用这个模型连接，会话带 build 进入本体搭建
assert.equal((await app.request("/settings/assistant", "PUT", { providerId: provider.id })).status, 200);
const agentId = await (await import("../server/engine/kumi.ts")).kumiAgentId({ workspaceId: app.workspace });

// ---- 脚本：每次运行一串步骤，第 n 步看前面的工具结果 ----
type Step = (r: Record<string, any>, i: ScriptInput) => any;
let steps: Step[] = [];
let seen: Record<string, any> = {};
const errors: Record<string, string> = {};
const jsonOf = (content: string) => {
  try {
    return JSON.parse(content.replace(/^\s*\[step:[^\]]+\]\s*/, "").replace(/^[^{]*/, ""));
  } catch {
    return { raw: content };
  }
};
model.setScript("r9-model", (i) => {
  const r: Record<string, any> = {};
  for (const x of i.toolResults) {
    r[x.id] = jsonOf(x.content);
    errors[x.id] = x.content;
  }
  Object.assign(seen, r);
  seen.tools = i.tools;
  const step = steps[i.toolResults.length] ?? (() => ({ text: "好的。" }));
  return step(r, i);
});
const call = (id: string, name: string, args: unknown) => ({ calls: [{ id, name, args }] });

const csv = (file: string) => readFileSync(new URL(`./fixtures/ontology/real-walk-9/${file}`, import.meta.url), "utf8");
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
/** 放行确认卡、按给的值回答提问卡，直到运行结束；返回确认过的动作（带预览） */
async function drive(runId: string, answers: Record<string, Record<string, unknown>> = {}): Promise<{ run: any; approved: any[]; asked: string[] }> {
  const approved: any[] = [];
  const asked: string[] = [];
  for (let k = 0; k < 30; k++) {
    const run = await app.waitRun(runId, pausedOrDone);
    if (run.status !== "awaiting_approval") return { run, approved, asked };
    for (const a of run.actions ?? []) {
      if (a.status !== "awaiting_approval" && a.status !== "awaiting_input") continue;
      if (a.kind === "question") {
        asked.push(a.toolCallId);
        const r = await app.request(`/actions/${a.id}/answer`, "POST", { values: answers[a.toolCallId] ?? {} });
        assert.equal(r.status, 200, r.text);
      } else {
        approved.push(a);
        const r = await app.request(`/actions/${a.id}/decision`, "POST", { approved: true });
        assert.equal(r.status, 200, r.text);
      }
    }
  }
  throw new Error("运行没结束");
}
/** 人要做的：所有者同意个人信息、在「待处理」里全部通过、发布 */
async function ownerPublish(ref: string, consentTypes: string[] = []) {
  for (const type of consentTypes) {
    const c = await app.request("/ontology/consents", "POST", { ontology: ref, type });
    assert.equal(c.status, 201, c.text);
  }
  const list = (await app.request(`/ontology/${ref}/changes`)).body;
  const ids = list.groups.flatMap((g: any) => g.items).filter((x: any) => x.mustReview && x.review?.verdict !== "approve").map((x: any) => x.id);
  if (ids.length) assert.equal((await app.request(`/ontology/${ref}/changes/decide`, "POST", { ids, verdict: "approve" })).status, 200);
  const cur = (await app.request(`/ontology/${ref}`)).body;
  const p = await app.request(`/ontology/${ref}/publish`, "POST", { expectedDraftHash: cur.data.draftHash });
  assert.equal(p.status, 200, p.text);
  return p.body;
}
const draftOf = async (ref: string) => (await getOntology(owner, ref)).data.draft as any;
const benchOf = async (ref: string) => (await app.request(`/ontology/${ref}/benchmark`)).body;

// ---- 前提：公共本体已经有「达人」（已发布）、3 道基准问题、绑了一个 Agent ----
const KOLS = { columns: ["昵称", "平台", "粉丝数"], rows: [{ 昵称: "小美", 平台: "小红书", 粉丝数: "120000" }, { 昵称: "阿强", 平台: "抖音", 粉丝数: "350000" }, { 昵称: "桃子", 平台: "小红书", 粉丝数: "56000" }] };
const kol = growType({ table: KOLS as never, name: "influencer", title: "达人", sourceLabel: "达人名单.csv", locale: "zh" });
await saveDraft(owner, "core", { changes: kol.changes });
await ownerPublish("core");
const coreId = (await getOntology(owner, "core")).id;
await saveBenchmarkQuestions(owner, "core", [
  { input: "粉丝最多的达人是谁", ontologyRefs: { types: ["influencer"], metrics: [] } },
  { input: "小红书上有几个达人", ontologyRefs: { types: ["influencer"], metrics: [] } },
  { input: "抖音达人的粉丝数", ontologyRefs: { types: ["influencer"], metrics: [] } },
]);
const coreAgent = await created("agent", "走查 8 · 营销数据助手", { prompt: "回答达人问题", providerId: provider.id, model: "r9-model", memoryEnabled: false, status: "draft", ontology: { ids: [coreId], actions: [] } });

const scope = (extra: Record<string, unknown> = {}) => ({
  title: "先定范围",
  form: {
    type: "object",
    properties: {
      // 走查 9 的原样写法：时区排第一、选项没写说明、单选没写 type、步骤写在题上
      timezone: { title: "报表时区", "x-kumi-step": 1, default: "Asia/Shanghai", oneOf: [{ const: "Asia/Shanghai", title: "北京（Asia/Shanghai）" }, { const: "Asia/Tokyo", title: "东京（Asia/Tokyo）" }] },
      scenario: { title: "这块业务放进哪个场景", "x-kumi-step": 1, default: "new", oneOf: [{ const: "new", title: "新建场景（推荐）", description: "和达人营销分开，基准问题、进度各管各的" }, { const: "core", title: "放进公共本体", description: "和达人营销混在一起" }] },
      ...extra,
    },
  },
});

let sA = "";
let scenarioA = "";

test("A 门店活动：先建场景；门店没保存也能算覆盖率；选项数字要有出处；基准问题追加、整套替换要确认；只有自己能发布不发起评审；收尾「现在就可以问」", async () => {
  sA = (await app.request("/sessions", "POST", { build: { kind: "ontology" } })).body.id;
  const stores = await upload(sA, "走查9-门店.csv", csv("stores.csv"));
  const events = await upload(sA, "走查9-门店活动.csv", csv("store-events.csv"));

  steps = [
    () => call("a_get", "get_ontology", {}),
    // 不建场景就从表格长类型：公共本体里已经有别的业务，被拒
    () => call("a_grow0", "propose_type_from_data", { file: stores, name: "store", title: "门店" }),
    () => call("a_scope", "ask_user", scope()),
    () => call("a_scn", "create_scenario", { name: "门店活动", slug: "store_ops", description: "各城市门店活动花了多少钱、带来多少成交" }),
    () => call("a_prog1", "update_build_progress", { step: 1, path: "scratch", decisions: [{ id: "scope", title: "主要回答什么", choice: "门店活动投入产出" }] }),
    () => call("a_grow1", "propose_type_from_data", { file: stores, name: "store", title: "门店" }),
    // 门店还没保存，就长门店活动：linkTo 写刚上传的门店文件
    () => call("a_grow2", "propose_type_from_data", { file: events, name: "store_event", title: "门店活动", linkTo: [stores] }),
    (r) => call("a_save1", "save_ontology", { summary: "门店与门店活动", changes: [...r.a_grow1.changes, ...r.a_grow2.changes] }),
    () => ({ text: "门店和门店活动都放进了「门店活动」场景。请在待处理里同意店长这一列的个人信息、通过并发布。" }),
  ];
  let runId = await send(sA, "我们是线下门店，想看各城市门店活动花了多少钱、带来多少成交。表格在附件里。", [stores, events]);
  let d = await drive(runId, { a_scope: { timezone: "Asia/Shanghai", scenario: "new" } });
  assert.equal(d.run.status, "completed", d.run.error);
  assert.match(seen.a_get.next, /先用选择题请用户确认场景名.*create_scenario/);
  assert.deepEqual(seen.a_get.otherBusiness, ["达人"]);
  assert.match(errors.a_grow0, /公共本体里已经有别的业务（「达人」）/);
  assert.deepEqual(d.asked, ["a_scope"], "第 1 步的题一次问出去（缺 type、缺说明、步骤写在题上都自动补上）");
  scenarioA = seen.a_scn.id;
  assert.ok(scenarioA, JSON.stringify(seen.a_scn));
  assert.equal(seen.a_scn.links.publish, `#/ontology/${scenarioA}?open=publish`);
  assert.equal(seen.a_scn.links.bind, undefined);
  // 进度记在场景上，公共本体的进度不动
  assert.equal((await draftOf(scenarioA)).build.step, 1);
  assert.equal((await draftOf("core")).build?.step, undefined);
  // 不传 ontology：表格长出的类型放进这个会话建的场景
  assert.equal(seen.a_grow1.type.name, "store_ops.store");
  const ps = Object.fromEntries(seen.a_grow1.properties.map((p: any) => [p.column, p]));
  assert.equal(ps["店长"].personal, "personal");
  assert.equal(ps["店长"].type, "text");
  // 门店还没保存：linkTo 写文件也能算出覆盖率并提出关系
  const link = seen.a_grow2.links[0];
  assert.equal(link.to, "store_ops.store", JSON.stringify(seen.a_grow2.links));
  assert.ok(link.coverage >= 0.5 && link.proposed, JSON.stringify(link));
  const evProps = Object.fromEntries(seen.a_grow2.properties.map((p: any) => [p.column, p]));
  assert.equal(evProps["成交单数"].type, "number", "成交单数不是金额");
  assert.ok(!seen.a_save1.raw, errors.a_save1);
  assert.equal(seen.a_save1.ontology.id, scenarioA, "没写 target：写进这个会话的场景");
  const sd = await draftOf(scenarioA);
  assert.ok(sd.types.some((t: any) => t.name === "store_ops.store_event"));
  assert.ok(sd.links.some((l: any) => l.to === "store_ops.store"));
  assert.ok(!(await draftOf("core")).types.some((t: any) => t.name.includes("store")), "公共本体不动");
  // 只有所有者一个人能发布：结果里写「直接通过」，卡片上不给「发起评审」
  assert.match(seen.a_save1.next ?? "", /能发布「门店活动」的只有用户自己/);

  await ownerPublish(scenarioA, ["store_ops.store"]);

  // ── 导入、试算、口径题（数字要有出处）、基准问题、检查、收尾 ──
  const SEPT = { from: "2026-09-01", to: "2026-09-30" };
  const roi = { name: "event_roi", title: "活动投入产出比", type: "ratio", numerator: { name: "deal_amount_sum", on: "store_ops.store_event", agg: "sum", property: "deal_amount", time: "record_date", title: "成交金额" }, denominator: { name: "campaign_cost_sum", on: "store_ops.store_event", agg: "sum", property: "campaign_cost", time: "record_date", title: "活动费用" } };
  const revenue = { name: "deal_amount_total", title: "成交金额", type: "simple", measure: { name: "deal_amount_sum", on: "store_ops.store_event", agg: "sum", property: "deal_amount", time: "record_date", title: "成交金额" } };
  const ask = (desc: string) => ({
    title: "投入产出比怎么看",
    form: {
      type: "object",
      "x-kumi-step": 5,
      properties: {
        basis: { type: "string", title: "按什么算投入产出", "x-kumi-kind": "metric", default: "roi", oneOf: [{ const: "roi", title: "成交金额 ÷ 活动费用", description: desc, "x-kumi-recommended": true }, { const: "both", title: "两个都要", description: "投入产出比和成交金额都建", "x-kumi-option-role": "combo" }] },
      },
    },
  });
  steps = [
    () => call("a_get2", "get_ontology", { id: scenarioA }),
    (r) => call("a_pi1", "preview_import", r.a_get2.pendingImports.find((x: any) => x.type === "store_ops.store").importArgs),
    (r) => call("a_im1", "import_objects", r.a_pi1.importArgs),
    (r) => call("a_pi2", "preview_import", r.a_get2.pendingImports.find((x: any) => x.type === "store_ops.store_event").importArgs),
    (r) => call("a_im2", "import_objects", r.a_pi2.importArgs),
    () => call("a_pm1", "preview_metric", { ontology: scenarioA, metric: revenue, period: SEPT, groupBy: ["store_ops.store.city"] }),
    // 自编的数（preview 没算过）：退回
    () => call("a_ask_bad", "ask_user", ask("9 月 ¥1,187,000")),
    (r) => call("a_ask", "ask_user", ask(`9 月成交 ¥${Math.round(r.a_pm1.total.value).toLocaleString("en-US")}`)),
    () => call("a_b1", "save_benchmark_questions", { questions: [{ input: "上个月各城市门店活动的成交金额", types: ["store_ops.store_event"] }, { input: "哪家店的活动最多", types: ["store_ops.store_event", "store_ops.store"] }] }),
    () => call("a_b2", "save_benchmark_questions", { questions: [{ input: "9 月门店活动一共花了多少钱", types: ["store_ops.store_event"] }, { input: "哪家店的活动最多", types: ["store_ops.store", "store_ops.store_event"] }] }),
    () => call("a_b3", "save_benchmark_questions", { replace: true, questions: [{ input: "哪家店的活动最多", types: ["store_ops.store", "store_ops.store_event"] }] }),
    () => call("a_chk", "run_ontology_checks", {}),
    () => call("a_rev", "start_review", { stepId: "a_save1" }),
    () => call("a_prog7", "update_build_progress", { step: 7, path: "scratch" }),
    () => ({ text: "都做完了：[打开本体](#/)" }),
  ];
  runId = await send(sA, "发布好了，接着来");
  d = await drive(runId, { a_ask: { basis: "roi" } });
  assert.equal(d.run.status, "completed", d.run.error);
  assert.equal(seen.a_im2.status, "done", JSON.stringify(seen.a_im2).slice(0, 300));
  assert.match(errors.a_ask_bad, /选项「成交金额 ÷ 活动费用」里的 ¥1,187,000 在本会话的结果里找不到出处/);
  assert.ok(d.asked.includes("a_ask") && !d.asked.includes("a_ask_bad"), "数字出自试算的那张问出去了");
  // 基准问题：进场景自己的一套；追加不覆盖；同一句话是改那一道
  assert.equal(seen.a_b1.ontology.id, scenarioA);
  assert.equal(seen.a_b1.count, 2);
  assert.equal(seen.a_b2.count, 3, "追加：已有的 2 道还在，同一句话的那道是改");
  assert.equal(seen.a_b2.updated, 1);
  assert.equal((await benchOf(coreId)).questions.length, 3, "公共本体的基准问题不动");
  // 整套替换会删掉 2 道：要确认，确认卡写明
  const rep = d.approved.find((a) => a.toolCallId === "a_b3");
  assert.ok(rep, "整套替换要用户确认");
  assert.equal(rep.preview.component, "benchmark_save");
  assert.equal(rep.preview.data.removed.length, 2);
  assert.ok(!d.approved.some((a) => a.toolCallId === "a_b1" || a.toolCallId === "a_b2"), "追加不用确认");
  assert.equal(seen.a_b3.count, 1);
  // 检查：收尾链接（不再有绑定到 Agent），收尾说「已发布，现在就可以问」
  assert.equal(seen.a_chk.ontology.id, scenarioA);
  assert.equal(seen.a_chk.links.bind, undefined);
  assert.doesNotMatch(seen.a_chk.links.markdown, /绑定|open=bind/);
  assert.equal(seen.a_chk.boundAgents, undefined);
  assert.ok(Array.isArray(seen.a_chk.questions));
  if (seen.a_chk.ok) assert.match(seen.a_chk.next, /已发布，现在就可以问/);
  assert.doesNotMatch(seen.a_chk.next, /绑定/);
  // 只有自己能发布：不发起评审（不弹确认卡），告诉模型请用户在待处理里直接通过
  assert.match(errors.a_rev, /能发布「门店活动」的只有用户自己.*待处理/);
  assert.ok(!d.approved.some((a) => a.toolCallId === "a_rev"));
  assert.equal((await draftOf(scenarioA)).build.step, 7);

  // 「限定使用它的 Agent」：概览只列范围里有这个场景的
  const storeAgent = await created("agent", "门店活动助手", { prompt: "回答门店活动", providerId: provider.id, model: "r9-model", memoryEnabled: false, status: "draft", ontology: { ids: [scenarioA], actions: [] } });
  const sc = (await app.request(`/ontology/${scenarioA}`)).body;
  assert.deepEqual(sc.boundAgents.map((x: any) => x.id), [storeAgent.id]);
  assert.deepEqual((await app.request(`/ontology/core`)).body.boundAgents.map((x: any) => x.id), [coreAgent.id]);
});

test("B B2B 线索：另一个会话、另一个场景，进度互不覆盖；商机对线索的覆盖率；选了「排除」必须有 filter；依据里自编的数标「未核对」", async () => {
  const sB = (await app.request("/sessions", "POST", { build: { kind: "ontology" } })).body.id;
  const leads = await upload(sB, "走查9-线索.csv", csv("leads.csv"));
  const opps = await upload(sB, "走查9-商机.csv", csv("opportunities.csv"));
  steps = [
    () => call("b_get", "get_ontology", {}),
    () => call("b_scn", "create_scenario", { name: "B2B 线索", slug: "b2b", description: "各渠道线索转商机、销售跟进效果" }),
    () => call("b_prog", "update_build_progress", { step: 3, path: "scratch" }),
    () => call("b_grow1", "propose_type_from_data", { file: leads, name: "lead", title: "线索" }),
    () => call("b_grow2", "propose_type_from_data", { file: opps, name: "opportunity", title: "商机", linkTo: ["b2b.lead"] }),
    (r) => call("b_save1", "save_ontology", { changes: [...r.b_grow1.changes, ...r.b_grow2.changes] }),
    () => ({ text: "线索和商机放进了「B2B 线索」场景，请同意个人信息、通过并发布。" }),
  ];
  let runId = await send(sB, "我们是 B2B，线索和商机都在表格里，帮我从零搭。", [leads, opps]);
  let d = await drive(runId);
  assert.equal(d.run.status, "completed", d.run.error);
  assert.deepEqual(seen.b_get.otherBusiness, ["达人"], "门店在场景 A 里，不算公共本体的业务");
  const scenarioB = seen.b_scn.id;
  // 进度：B 记在自己的场景上，A 的进度不动
  assert.equal((await draftOf(scenarioB)).build.step, 3);
  assert.equal((await draftOf(scenarioA)).build.step, 7, "另一个会话、另一个场景的进度不被覆盖");
  const lp = Object.fromEntries(seen.b_grow1.properties.map((p: any) => [p.column, p]));
  assert.equal(lp["联系人"].personal, "personal");
  assert.equal(lp["联系人"].type, "text");
  assert.equal(lp["公司"].property, "company");
  assert.ok(seen.b_grow1.properties.every((p: any) => !/^field_\d+$/.test(p.property)));
  const link = seen.b_grow2.links.find((l: any) => l.to === "b2b.lead");
  assert.ok(link?.proposed, JSON.stringify(seen.b_grow2.links));
  assert.equal(link.matched, 8, "10 条商机里 8 条对得上线索（华夏通信、东篱茶业对不上）");
  assert.equal(seen.b_save1.ontology.id, scenarioB);
  await ownerPublish(scenarioB, ["b2b.lead"]);

  const leadsMeasure = (filter?: string) => ({ name: filter ? "lead_count_clean" : "lead_count_all", on: "b2b.lead", agg: "count", time: "created_date", ...(filter ? { filter } : {}), title: "线索数" });
  const SEPT = { from: "2026-09-01", to: "2026-09-30" };
  steps = [
    () => call("b_get2", "get_ontology", { id: scenarioB }),
    (r) => call("b_pi1", "preview_import", r.b_get2.pendingImports.find((x: any) => x.type === "b2b.lead").importArgs),
    (r) => call("b_im1", "import_objects", r.b_pi1.importArgs),
    () => call("b_pm_all", "preview_metric", { ontology: scenarioB, metric: { name: "leads_all", type: "simple", measure: leadsMeasure() }, period: SEPT }),
    () => call("b_pm_clean", "preview_metric", { ontology: scenarioB, metric: { name: "leads_clean", type: "simple", measure: leadsMeasure("!(company in ['星河科技'])") }, period: SEPT }),
    (r) =>
      call("b_ask", "ask_user", {
        title: "测试线索怎么算",
        form: {
          type: "object",
          "x-kumi-step": 5,
          properties: {
            test_rows: { type: "string", title: "「星河科技」这类测试线索算不算进转化统计", "x-kumi-kind": "metric", default: "exclude", oneOf: [{ const: "exclude", title: "排除测试线索（不算进转化统计，记录保留）", description: `9 月 ${r.b_pm_clean.total.value} 条`, "x-kumi-recommended": true, "x-kumi-option-role": "exclude" }, { const: "keep", title: "都算", description: `9 月 ${r.b_pm_all.total.value} 条` }] },
          },
        },
      }),
    // check 恒真：拒绝
    () => call("b_c0", "save_ontology", { target: scenarioB, changes: [{ op: "add", kind: "constraint", name: "always", value: { name: "always", on: "b2b.lead", check: "true", severity: "warn", message: "无", description: "无" } }] }),
    // 只写录入时提醒的验证规则、没有带 filter 的度量：决定没生效，退回
    () => call("b_c1", "save_ontology", { target: scenarioB, changes: [{ op: "add", kind: "constraint", name: "no_test", value: { name: "no_test", on: "b2b.lead", check: "!(company in ['星河科技'])", severity: "warn", message: "这是测试线索", description: "录入测试线索时提醒" } }] }),
    // 带 filter 的度量 + 指标；依据里写了一个没算过的数
    () =>
      call("b_c2", "save_ontology", {
        target: scenarioB,
        changes: [
          { op: "add", kind: "measure", name: "lead_count", value: { ...leadsMeasure("!(company in ['星河科技'])"), name: "lead_count" } },
          { op: "add", kind: "metric", name: "leads", value: { name: "leads", title: "线索数", description: "不含测试线索的线索条数", type: "simple", measure: "lead_count", dimensions: ["source_channel"], perspective: "ours", format: "number" }, evidence: { preview: "9 月 = ¥1,187,000" } },
        ],
      }),
    () => ({ text: "好了" }),
  ];
  runId = await send(sB, "发布好了");
  d = await drive(runId, { b_ask: { test_rows: "exclude" } });
  assert.equal(d.run.status, "completed", d.run.error);
  assert.equal(seen.b_im1.status, "done", JSON.stringify(seen.b_im1).slice(0, 300));
  assert.ok(d.asked.includes("b_ask"), errors.b_ask);
  assert.match(errors.b_c0, /check「true」不检查任何数据/);
  assert.match(errors.b_c1, /选了「排除测试线索（不算进转化统计，记录保留）」.*没有带 filter 的度量/s);
  assert.ok(!seen.b_c2.raw, errors.b_c2);
  assert.match(seen.b_c2.next, /¥1,187,000.*未核对/);
  const card = ((await app.request(`/sessions/${sB}`)).body.messages as any[]).find((m) => m.role === "toolResult" && m.data.toolCallId === "b_c2");
  assert.match(JSON.stringify(card.data.details), /¥1,187,000（未核对）/);
  assert.ok((await draftOf(scenarioB)).measures.some((m: any) => m.filter));
});

test("C 私域社群：「本周」列没有日期要提示；数据没导入不出带数字的口径题；试算漏写分母、按类型自己拆都给出正确写法", async () => {
  const sC = (await app.request("/sessions", "POST", { build: { kind: "ontology" } })).body.id;
  const groups = await upload(sC, "走查9-社群.csv", csv("communities.csv"));
  steps = [
    () => call("c_scn", "create_scenario", { name: "私域社群", slug: "community", description: "哪个群的下单转化最好" }),
    () => call("c_grow", "propose_type_from_data", { file: groups, name: "group", title: "社群", columns: [{ column: "本周发言数", periodGrain: "week" }, { column: "本周下单数", periodGrain: "week" }] }),
    (r) => call("c_save", "save_ontology", { changes: r.c_grow.changes }),
    () =>
      call("c_ask", "ask_user", {
        title: "下单转化率怎么算",
        form: { type: "object", "x-kumi-step": 5, properties: { basis: { type: "string", title: "按什么算", "x-kumi-kind": "metric", default: "member", oneOf: [{ const: "member", title: "下单数 ÷ 成员数", description: "新品尝鲜群 25.2%", "x-kumi-recommended": true }, { const: "active", title: "下单数 ÷ 发言数", description: "新品尝鲜群 3.1%" }] } } },
      }),
    () => call("c_pm1", "preview_metric", { metric: { name: "conv", type: "ratio", numerator: { on: "community.group", agg: "sum", property: "weekly_orders", title: "下单数" } }, period: "this_month" }),
    () => call("c_pm2", "preview_metric", { metric: { name: "orders", type: "simple", measure: { on: "community.group", agg: "sum", property: "weekly_orders", title: "下单数" } }, period: "this_month", groupBy: ["community.group"] }),
    () => ({ text: "好了" }),
  ];
  const runId = await send(sC, "看哪个群的下单转化最好", [groups]);
  const d = await drive(runId);
  assert.equal(d.run.status, "completed", d.run.error);
  assert.deepEqual(seen.c_grow.period, { columns: ["本周发言数", "本周下单数"], grain: "week" });
  assert.match(seen.c_grow.next, /要不要加一个「周」日期/);
  assert.match(errors.c_ask, /「社群」的数据还没导入：现在还不能出带数字的口径题/);
  assert.ok(!d.asked.includes("c_ask"));
  assert.match(errors.c_pm1, /正确写法/);
  assert.match(errors.c_pm1, /"denominator"/);
  assert.match(errors.c_pm2, /不能当它自己的维度.*"groupBy": \["community_name"\]/s);
});
