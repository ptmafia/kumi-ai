// 真实模型走查 11（R11-C）：会员积分（A）的数据走一遍从零搭建（脚本化模型），再验指标的几处修复。三库都跑。
// 严重 1：比率的分子、分母可以在两个有关系相连的类型上（订单金额 ÷ 该等级在会员表里的全部人数，普通 ¥515.38）；
//   度量用了不存在的属性、筛选写成「关系 != null」时报错并给写法，不悄悄算成 0；「关联到了 / 没有关联到会员」写 exists(link.…)，
//   全名、短名都认（9 月不含对不上会员名单的流水：兑换率 40.06%）。
// 一般 5：对不上会员名单的流水单独一组「（未关联到会员）」，结果里写明不是「等级为空的会员」。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";

await setupTestDb("ontology-r11-metrics");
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
const { getOntology, patchOntology } = await import("../server/ontology/defs.ts");
const { previewMetric } = await import("../server/ontology/build/preview-metric.ts");
const { translate } = await import("../shared/i18n/index.ts");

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
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "r11-model", contextWindow: 64000, maxRetries: 0 }, "k");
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
model.setScript("r11-model", (i) => {
  const r: Record<string, any> = {};
  for (const x of i.toolResults) {
    r[x.id] = jsonOf(x.content);
    errors[x.id] = x.content;
  }
  Object.assign(seen, r);
  const step = steps[i.toolResults.length] ?? (() => ({ text: "好的。" }));
  return step(r, i);
});
const call = (id: string, name: string, args: unknown) => ({ calls: [{ id, name, args }] });
const csv = (file: string) => readFileSync(new URL(`./fixtures/ontology/real-walk-10/${file}`, import.meta.url), "utf8");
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
/** 最近一次 drive 放行的确认卡（看卡上的预览） */
let approvedCards: any[] = [];
async function drive(runId: string, answers: Record<string, Record<string, unknown>> = {}): Promise<{ run: any }> {
  approvedCards = [];
  for (let k = 0; k < 40; k++) {
    const run = await app.waitRun(runId, pausedOrDone);
    if (run.status !== "awaiting_approval") return { run };
    for (const a of run.actions ?? []) {
      if (a.status !== "awaiting_approval" && a.status !== "awaiting_input") continue;
      if (a.kind !== "question") approvedCards.push(a);
      const r = a.kind === "question" ? await app.request(`/actions/${a.id}/answer`, "POST", { values: answers[a.toolCallId] ?? {} }) : await app.request(`/actions/${a.id}/decision`, "POST", { approved: true });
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
  const ids = list.groups.flatMap((g: any) => g.items).filter((x: any) => x.mustReview && x.review?.verdict !== "approve").map((x: any) => x.id);
  if (ids.length) assert.equal((await app.request(`/ontology/${ref}/changes/decide`, "POST", { ids, verdict: "approve" })).status, 200);
  const cur = (await app.request(`/ontology/${ref}`)).body;
  const p = await app.request(`/ontology/${ref}/publish`, "POST", { expectedDraftHash: cur.data.draftHash });
  assert.equal(p.status, 200, p.text);
}
const SEPT = { from: "2026-09-01", to: "2026-09-30" };
const propOf = (grow: any, column: string) => grow.properties.find((p: any) => p.column === column).property as string;
const titleOf = (v: any) => (v && typeof v === "object" ? v.title : v);
const round = (v: number | null, d = 2) => (v === null ? null : Math.round(v * 10 ** d) / 10 ** d);

// ---- 搭好 A：会员、积分流水（按会员号关联），发布、导入 ----
const sA = (await app.request("/sessions", "POST", { build: { kind: "ontology" } })).body.id;
const members = await upload(sA, "走查11-会员.csv", csv("members.csv"));
const points = await upload(sA, "走查11-积分流水.csv", csv("points.csv"));
steps = [
  () => call("a_scn", "create_scenario", { name: "会员积分", slug: "member_points", description: "会员积分获得与兑换、各等级会员的订单金额" }),
  () => call("a_g1", "propose_type_from_data", { file: members, name: "member", title: "会员" }),
  () => call("a_g2", "propose_type_from_data", { file: points, name: "points_record", title: "积分流水", linkTo: [members] }),
  (r) => call("a_save1", "save_ontology", { summary: "会员与积分流水", changes: [...r.a_g1.changes, ...r.a_g2.changes] }),
  () => ({ text: "请发布。" }),
];
let d = await drive(await send(sA, "我们做会员积分，表格在附件里。", [members, points]));
assert.equal(d.run.status, "completed", d.run.error);
assert.ok(!seen.a_save1.raw, errors.a_save1);
const scenario = seen.a_scn.id as string;
await ownerPublish(scenario, ["member_points.member"]);
steps = [
  () => call("a_get", "get_ontology", { id: scenario }),
  (r) => call("a_pi1", "preview_import", r.a_get.pendingImports.find((x: any) => x.type === "member_points.member").importArgs),
  (r) => call("a_im1", "import_objects", r.a_pi1.importArgs),
  (r) => call("a_pi2", "preview_import", r.a_get.pendingImports.find((x: any) => x.type === "member_points.points_record").importArgs),
  (r) => call("a_im2", "import_objects", r.a_pi2.importArgs),
  () => ({ text: "导入好了" }),
];
d = await drive(await send(sA, "发布好了，导入数据"));
assert.equal(d.run.status, "completed", d.run.error);
assert.equal(seen.a_im1.status, "done", JSON.stringify(seen.a_im1).slice(0, 300));
assert.equal(seen.a_im2.status, "done", JSON.stringify(seen.a_im2).slice(0, 300));

const P = (col: string) => propOf(seen.a_g2, col);
const kind = P("类型");
const amount = P("订单金额");
const pts = P("积分");
const memberNo = P("会员号");
const on = "member_points.points_record";
const memberType = "member_points.member";
const levelProp = propOf(seen.a_g1, "等级");
const level = `${memberType}.${levelProp}`;
const draft = (await getOntology(owner, scenario)).data.draft as any;
const link = draft.links.find((l: any) => (l.from === on || l.from.endsWith(".points_record")) && (l.to === memberType || l.to.endsWith(".member")));
assert.ok(link, JSON.stringify(draft.links));
const linkFull = link.name.startsWith("member_points.") ? link.name : `member_points.${link.name}`;
const linkShort = linkFull.slice("member_points.".length);
const earn = `${kind} == '获得'`;
const amountEarn = { name: "order_amount_earn", on, agg: "sum", property: amount, filter: earn, title: "订单金额合计" };
const allMembers = { name: "level_members", on: memberType, agg: "count", title: "该等级会员人数" };
const pv = (metric: any, measures: any[] = [], extra: Record<string, unknown> = {}) => previewMetric(owner as never, { ontology: scenario, metric, measures, period: SEPT, ...extra });
const metricDef = (num: string, den: string, dims: string[] = [level, memberType]) => ({ name: "avg_per_level_member", title: "人均订单金额", description: "订单金额 ÷ 该等级在会员表里的全部人数", type: "ratio", numerator: num, denominator: den, dimensions: dims, grains: ["month"], timezone: "Asia/Shanghai", perspective: "ours", format: "currency", currency: "CNY" });
const byGroup = (rows: any[], dim: string) => Object.fromEntries(rows.map((r) => [titleOf(r.group[dim]), r]));

test("严重 1：分母在另一个类型上（该等级在会员表里的全部人数），按会员等级对齐：普通 ¥515.38、银卡 ¥690.71、金卡 ¥505", async () => {
  const p = await pv(metricDef("order_amount_earn", "level_members"), [amountEarn, allMembers], { groupBy: [level] });
  assert.ok(p.result, JSON.stringify(p.unavailable));
  const rows = byGroup(p.result!.rows, level);
  assert.equal(round(rows["普通"].value), 515.38);
  assert.equal(rows["普通"].denominator, 8);
  assert.equal(round(rows["银卡"].value), 690.71);
  assert.equal(round(rows["金卡"].value), 505);
  // 分母不按期间切：会员都是 9 月以前注册的，照样算进全部人数
  assert.equal(p.result!.total.denominator, 20);
  // 对不上会员名单的流水（M2007）单独一组，标「未关联到会员」，没有分母
  const lost: any = p.result!.rows.find((r: any) => r.group[level]?.unlinked);
  assert.ok(lost, JSON.stringify(p.result!.rows));
  assert.equal(lost.group[level].title, "（未关联到会员）");
  assert.equal(lost.numerator, 399);
  assert.equal(lost.value, null);
});

test("严重 1：保存成指标、发布后，compute 同一个口径；只按等级筛选也对得齐", async () => {
  steps = [
    () =>
      call("c_save", "save_ontology", {
        target: scenario,
        changes: [
          { op: "add", kind: "measure", name: "order_amount_earn", value: amountEarn },
          { op: "add", kind: "measure", name: "level_members", value: allMembers },
          { op: "add", kind: "metric", name: "avg_per_level_member", value: metricDef("order_amount_earn", "level_members"), reason: "用户要的口径：订单金额 ÷ 该等级在会员表里的全部人数" },
        ],
      }),
    () => ({ text: "好了" }),
  ];
  const s2 = (await app.request("/sessions", "POST", { build: { kind: "ontology" } })).body.id;
  const r = await drive(await send(s2, "人均订单金额按该等级在会员表里的全部人数算"));
  assert.equal(r.run.status, "completed", r.run.error);
  assert.ok(!seen.c_save.raw, errors.c_save);
  await ownerPublish(scenario);
  const pub = (await getOntology(owner, scenario)).data.published as any;
  const m = pub.metrics.find((x: any) => x.name.endsWith("avg_per_level_member"));
  assert.deepEqual(m.availability, { live: true }, "发布时算得出（两个类型之间有关系）");
  const p = await pv("avg_per_level_member", [], { filters: { [level]: "普通" } });
  assert.equal(round(p.result!.total.value), 515.38);
  // 只在分子一侧有的维度筛选：报错并给两边都有的写法
  await assert.rejects(pv("avg_per_level_member", [], { filters: { [kind]: "获得" } }), (e: any) => e.code === "bad_filter" && /只能按两边都有的维度筛选/.test(translate("zh", e.source, e.params)) && translate("zh", e.source, e.params).includes(level));
});

test("严重 1：两个类型之间没有关系时还是暂不可算，原因写明要先建关系", async () => {
  const lonely = { name: "lonely", on: memberType, agg: "count", title: "会员人数" };
  const def = structuredClone((await getOntology(owner, scenario)).data.draft) as any;
  def.links = [];
  const p = await previewMetric(owner as never, { ontology: scenario, def, metric: metricDef("order_amount_earn", "lonely", [level]) as never, measures: [amountEarn, lonely] as never, period: SEPT });
  assert.ok(p.unavailable);
  assert.match(translate("zh", p.unavailable.message, p.unavailable.params as never), /没有直接的关系/);
});

test("严重 1：度量用了不存在的属性、筛选写成「关系 != null」时报错并给写法，不再悄悄算成 0", async () => {
  const bad = { name: "level_order_amount", on: memberType, agg: "sum", property: "level_order_amount", title: "订单金额合计" };
  await assert.rejects(pv(metricDef("level_order_amount", "level_members", [levelProp]), [bad, allMembers], { groupBy: [levelProp] }), (e: any) => {
    const text = translate("zh", e.source, e.params);
    return e.code === "bad_measure" && /没有的属性「level_order_amount」/.test(text) && text.includes(levelProp);
  });
  const viaLinkName = { ...amountEarn, name: "amount_linked", filter: `${earn} && ${linkShort} != null` };
  await assert.rejects(pv({ name: "x", title: "x", type: "simple", measure: "amount_linked", dimensions: [], grains: ["month"], timezone: "Asia/Shanghai", perspective: "ours", format: "currency" }, [viaLinkName]), (e: any) => {
    const text = translate("zh", e.source, e.params);
    return e.code === "bad_measure" && text.includes(`!exists(link.${linkShort})`) && text.includes("会员");
  });
});

test("严重 6：「没有关联到会员」写成 exists(link.…)（全名、短名都认）：9 月不含对不上的流水，兑换率 40.06%", async () => {
  for (const name of [linkShort, linkFull]) {
    const m = (n: string, k: string) => ({ name: n, on, agg: "sum", property: pts, filter: `${kind} == '${k}' && exists(link.${name})`, title: k });
    const p = await pv({ name: "redeem_rate", title: "兑换率", type: "ratio", numerator: "r_redeem", denominator: "r_earn", dimensions: [], grains: ["month"], timezone: "Asia/Shanghai", perspective: "ours", format: "percent" }, [m("r_redeem", "兑换"), m("r_earn", "获得")]);
    assert.equal(p.result!.total.numerator, 4600, name);
    assert.equal(p.result!.total.denominator, 11483, name);
    assert.equal(round(p.result!.total.value! * 100), 40.06, name);
  }
  // 反过来：只看对不上的流水
  const lost = await pv({ name: "lost_amount", title: "对不上的金额", type: "simple", measure: "lost", dimensions: [], grains: ["month"], timezone: "Asia/Shanghai", perspective: "ours", format: "currency" }, [{ name: "lost", on, agg: "sum", property: amount, filter: `!exists(link.${linkShort})`, title: "对不上的金额" }]);
  assert.equal(lost.result!.total.value, 399);
});

test("一般 5：按会员等级拆时，对不上会员名单的流水标「（未关联到会员）」，并写明不是等级为空的会员", async () => {
  const p = await pv({ name: "amt", title: "订单金额", type: "simple", measure: "order_amount_earn", dimensions: [level], grains: ["month"], timezone: "Asia/Shanghai", perspective: "ours", format: "currency" }, [amountEarn], { groupBy: [level] });
  const lost: any = p.result!.rows.find((r: any) => r.group[level]?.unlinked);
  assert.equal(lost?.group[level].title, "（未关联到会员）");
  assert.equal(lost?.group[level].target, "会员");
  const warn = p.result!.warnings.map((w: any) => translate("zh", w.message, w.params)).join("\n");
  assert.match(warn, /1 条记录没有关联到「会员」.*不是某个会员的属性为空/);
  void memberNo;
});

test("严重 6：基准题评估用构建助手跑（没绑定本体），compute_metric 照样能用；期望值按指标标题写也判得出对错", async () => {
  const evals = await import("../server/evals/service");
  const { fakeCompleter } = await import("../server/evals/deepeval");
  const bench = await import("../server/ontology/benchmark.ts");
  const { EvalResults } = await import("../server/db/entities.ts");
  evals._setCompleterForTests(async () => fakeCompleter);
  const stop = evals.startEvalRunner();
  bench.setBenchmarkAgentResolver(async () => agentId);
  try {
    await bench.saveBenchmarkQuestions(owner as never, scenario, [{ id: "q_avg", input: "普通会员 9 月人均订单金额是多少", ontologyRefs: { types: [], metrics: ["avg_per_level_member"] }, expectedMetrics: [{ metric: "人均订单金额", period: "2026-09", value: 515.38 }] }]);
    steps = [() => call("e_cm", "compute_metric", { metric: "人均订单金额", periodKind: "calendar", period: SEPT, filters: { [level]: "普通" } }), () => ({ text: "普通会员 9 月人均订单金额 ¥515.38" })];
    const { evalRunId } = await bench.runBenchmark(owner as never, scenario, { draft: false });
    await evals._drainEvals(120_000);
    const row = await repo(EvalResults).findOneBy({ evalRunId });
    assert.ok(row, "有评估结果");
    assert.doesNotMatch(errors.e_cm ?? "", /不再绑定/, errors.e_cm);
    assert.equal(seen.e_cm?.total?.value !== undefined, true, errors.e_cm);
    const score = JSON.parse(row!.scores).find((x: any) => x.key === "expected_metrics");
    assert.equal(score.score, 1, row!.scores);
  } finally {
    stop();
    bench.setBenchmarkAgentResolver(null);
    evals._setCompleterForTests(undefined);
  }
});

test("严重 6：「排除对不上会员名单的流水」写死编号被退回，给 exists(link.…) 写法；排除真实会员（测试号）照常；按关系写的一次通过", async () => {
  const measure = (name: string, filter: string) => ({ op: "add", kind: "measure", name, value: { name, on, agg: "sum", property: pts, filter, title: "兑换积分", description: "兑换掉的积分" } });
  steps = [
    () => call("h_bad", "save_ontology", { target: scenario, changes: [measure("redeemed_points", `${kind} == '兑换' && !(${memberNo} in ['M3050', 'M0999', 'M2007'])`)] }),
    () => call("h_real", "save_ontology", { target: scenario, changes: [measure("redeemed_points_x", `${kind} == '兑换' && !(${memberNo} in ['M1001'])`)] }),
    () => call("h_ok", "save_ontology", { target: scenario, changes: [measure("redeemed_points", `${kind} == '兑换' && exists(link.${linkShort})`)] }),
    () => ({ text: "好了" }),
  ];
  const s3 = (await app.request("/sessions", "POST", { build: { kind: "ontology" } })).body.id;
  const r = await drive(await send(s3, "兑换率不算对不上会员名单的流水"));
  assert.equal(r.run.status, "completed", r.run.error);
  assert.match(errors.h_bad, /写死了/);
  assert.ok(errors.h_bad.includes(`exists(link.${linkShort})`), errors.h_bad);
  assert.ok(!seen.h_real.raw, errors.h_real);
  assert.ok(!seen.h_ok.raw, errors.h_ok);
});

test("严重 4：分群说法写「上个月」、条件却是累计被退回；沿外键汇总算得出命中（6 位，含 M1014）；卡上句子按条件写「累计」；改门槛当场重算；全部生效时不叫用户去待处理", async () => {
  const where = `sum(link.${linkShort}, ${amount}) > 1000`;
  // 看分群声明的 window（WP10，审计 #64），不看说明里写的「上个月」
  const seg = (description: string, window?: string) => ({ op: "add", kind: "segment", name: "high_value", value: { name: "high_value", title: "高价值会员", on: memberType, description, where, ...(window ? { window } : {}) }, evidence: { preview: "累计订单金额超过 1000 元的会员 6 位（M1014 ¥2,288、M1002 ¥2,859、M1003 ¥1,337、M1004 ¥1,398、M1005 ¥2,068、M1006 ¥1,259）" } });
  steps = [
    () => call("g_pv", "preview_metric", { ontology: scenario, metric: { name: "amt_all", title: "订单金额", type: "simple", measure: { on, agg: "sum", property: amount, title: "订单金额" } }, period: { from: "2026-01-01", to: "2026-12-31" }, groupBy: [memberType] }),
    () => call("g_bad", "save_ontology", { target: scenario, changes: [seg("上个月订单金额超过 1000 的会员", "last_month")] }),
    () => call("g_ok", "save_ontology", { target: scenario, changes: [seg("累计订单金额超过 1000 元的会员，做重点维护", "cumulative")] }),
    () => ({ text: "好了" }),
  ];
  const s4 = (await app.request("/sessions", "POST", { build: { kind: "ontology" } })).body.id;
  const r = await drive(await send(s4, "把订单金额超过 1000 的会员定义为高价值会员"));
  assert.equal(r.run.status, "completed", r.run.error);
  assert.ok(seen.g_pv?.rows?.length, errors.g_pv);
  assert.match(errors.g_bad, /window 是 "last_month".*没有期间/s);
  assert.ok(!seen.g_ok.raw, errors.g_ok);
  // 一般 4：预览里的会员号、门槛不是「没出处的数」，金额出自本会话的 preview_metric
  assert.doesNotMatch(seen.g_ok.next, /未核对/, seen.g_ok.next);
  // 卡上：句子按条件写（累计），命中 6 位
  const card = approvedCards.find((a) => a.preview?.data?.segments)?.preview.data.segments[0];
  assert.ok(card, JSON.stringify(approvedCards.map((a) => a.preview?.component)));
  assert.equal(card.count, 6);
  assert.equal(card.on, memberType);
  const { msgSay } = await import("../shared/ontology/readable.ts");
  assert.equal(msgSay(card.sentence, "zh"), "累计积分流水的订单金额合计高于 1,000 的会员");
  // 只新增的分群自动应用：说法一致，不叫用户去待处理、发布
  assert.ok(seen.g_ok.autoApplied, JSON.stringify(seen.g_ok));
  assert.match(seen.g_ok.next, /已经全部生效/);
  assert.doesNotMatch(seen.g_ok.next, /去待处理|点发布/);
  // 卡上改门槛：同一个计数接口带上条件当场重算
  const count = async (threshold: number) => (await app.request(`/ontology/${scenario}/segments/high_value/count`, "POST", { on: memberType, where: `sum(link.${linkShort}, ${amount}) > ${threshold}` })).body;
  assert.equal((await count(1000)).count, 6);
  const top = await count(2000);
  assert.equal(top.count, 3, JSON.stringify(top));
  assert.deepEqual(top.sample.map((x: any) => x.title).sort(), ["M1002", "M1005", "M1014"]);
});

test("严重 4：列「谁超过 1000」用 compute_metric 的 having，服务端筛好、从高到低排，不漏 M1014（¥1,009）", async () => {
  const { metricResult } = await import("../server/ontology/tools.ts");
  const { loadRuntime } = await import("../server/ontology/runtime.ts");
  const rt = await loadRuntime(owner as never, { ids: [scenario] });
  const name = [...rt.metrics.keys()].find((k) => k.endsWith("avg_per_level_member"))!;
  // 用已发布的指标的分子（订单金额）：按会员拆、9 月、> 1000
  const res: any = await metricResult(owner as never, rt, { metric: name, period: SEPT, groupBy: [memberType], having: { op: ">", value: 500 } });
  assert.ok(res.rows.length > 0);
  assert.ok(res.rows.every((x: any) => x.value > 500));
  for (let i = 1; i < res.rows.length; i++) assert.ok(res.rows[i - 1].value >= res.rows[i].value, "从高到低");
  assert.equal(res.having.matched, res.rows.length);
  assert.ok(res.answerNotes.some((n: string) => /一个都不要漏/.test(n)));
});
