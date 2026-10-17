// 真实模型走查 12（R12-A）：口径题和指标（会员积分 A、门店活动 C 的数据）。三库都跑。
// N1（阻断）：用户选「订单金额 ÷ 会员表里该等级的全部人数」，分母写在会员上计数（跨对象比率）是对的，不能因为没选的那一项写了「会员人数」被退回；
//   本会话同样算法的试算算出了所选选项的数 → 一致；退回文字列出包括跨对象比率在内的所有写法。
// N7：「有订单的会员人数」不写 filter 时把只兑换、没下单的人也算进分母——试算结果提醒，并给 filter 写法（普通会员 824.60）。
// N6：compute_metric 的分组名按统一规则认（短名 member.level、自己的属性 level），按自身属性分组能用（会员人数按等级）。
// N11：选项里用户可调的阈值（「低于 1.5 的活动」）不当成试算数退回。
// N12：第 1 步定范围的选项里写「16 场活动」这类数，要出自读文件的结果（read_attachment 的 totalRows），不能自己数。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { backedFormulas, choiceMismatches, choiceMismatchText, metricFormula, resolveOptionFormulas } from "../shared/ontology/build/choice-check.ts";
import { checkedNumbers, collectNumbers, optionNumberIssues, unbackedNumbers } from "../shared/ontology/build/number-provenance.ts";
import type { OntologyDef } from "../shared/ontology/types.ts";

await setupTestDb("ontology-r12a");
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

// ---------------------------------------------------------------- 集成：搭好 A（会员、积分流水），走真实的工具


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
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "r12a-model", contextWindow: 64000, maxRetries: 0 }, "k");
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
model.setScript("r12a-model", (i) => {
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
async function drive(runId: string, answers: Record<string, Record<string, unknown>> = {}): Promise<{ run: any }> {
  for (let k = 0; k < 40; k++) {
    const run = await app.waitRun(runId, pausedOrDone);
    if (run.status !== "awaiting_approval") return { run };
    for (const a of run.actions ?? []) {
      if (a.status !== "awaiting_approval" && a.status !== "awaiting_input") continue;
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

const sA = (await app.request("/sessions", "POST", { build: { kind: "ontology" } })).body.id;
const membersFile = await upload(sA, "走查12-会员.csv", csv("members.csv"));
const pointsFile = await upload(sA, "走查12-积分流水.csv", csv("points.csv"));
steps = [
  () => call("a_scn", "create_scenario", { name: "会员积分", slug: "member_points", description: "会员积分获得与兑换、各等级会员的订单金额" }),
  () => call("a_g1", "propose_type_from_data", { file: membersFile, name: "member", title: "会员" }),
  () => call("a_g2", "propose_type_from_data", { file: pointsFile, name: "points_record", title: "积分流水", linkTo: [membersFile] }),
  (r) => call("a_save1", "save_ontology", { summary: "会员与积分流水", changes: [...r.a_g1.changes, ...r.a_g2.changes] }),
  () => ({ text: "请发布。" }),
];
let d = await drive(await send(sA, "我们做会员积分，表格在附件里。", [membersFile, pointsFile]));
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
assert.equal(seen.a_im2.status, "done", JSON.stringify(seen.a_im2).slice(0, 300));

const P = (col: string) => propOf(seen.a_g2, col);
const amount = P("订单金额");
const memberNo = P("会员号");
const on = "member_points.points_record";
const memberType = "member_points.member";
const levelProp = propOf(seen.a_g1, "等级");
const level = `${memberType}.${levelProp}`;
const pv = (metric: any, measures: any[] = [], extra: Record<string, unknown> = {}) => previewMetric(owner as never, { ontology: scenario, metric, measures, period: SEPT, ...extra });
const byGroup = (rows: any[], dim: string) => Object.fromEntries(rows.map((r) => [titleOf(r.group[dim]), r]));
const warnText = (res: any) => (res.warnings ?? []).map((w: any) => translate("zh", w.message, w.params)).join("\n");

test("N7：「有订单的会员人数」不写 filter 时，把只兑换、没下单的人也算进分母——结果里提醒并给 filter 写法；写上 filter 普通会员 ¥824.60", async () => {
  const ratio = (den: any) => ({ name: "avg_buyer", title: "人均订单金额", type: "ratio", numerator: "amt", denominator: "buyers", dimensions: [level, memberType], grains: ["month"], timezone: "Asia/Shanghai", perspective: "ours", format: "currency", currency: "CNY", description: "x" });
  const amt = { name: "amt", on, agg: "sum", property: amount, title: "订单金额合计" };
  const loose = await pv(ratio(null), [amt, { name: "buyers", on, agg: "count_distinct", property: memberNo, title: "有订单的会员人数" }], { groupBy: [level] });
  const rows = byGroup(loose.result!.rows, level);
  assert.equal(round(rows["普通"].value), 687.17, "走查 12 shot 018 的数（分母 6 人，含只兑换的）");
  const warn = warnText(loose.result);
  assert.match(warn, /分母「有订单的会员人数」按「会员号」去重的 \d+ 个里，有 \d+ 个这段时间「订单金额」为空或 0/, warn);
  assert.ok(warn.includes(`${amount} > 0`), warn);
  const strict = await pv(ratio(null), [amt, { name: "buyers", on, agg: "count_distinct", property: memberNo, filter: `${amount} > 0`, title: "有订单的会员人数" }], { groupBy: [level] });
  const rows2 = byGroup(strict.result!.rows, level);
  assert.equal(round(rows2["普通"].value), 824.6);
  assert.equal(rows2["普通"].denominator, 5);
  assert.equal(round(rows2["银卡"].value), 967);
  assert.equal(round(rows2["金卡"].value), 841.67);
  assert.doesNotMatch(warnText(strict.result), /为空或 0/);
});

test("N6：分组名按统一规则认——短名 member.level、自己的属性 level、全名都行；「会员人数」（度量就在会员上）能按等级分组", async () => {
  const count = { name: "member_count", on: memberType, agg: "count", title: "会员人数" };
  const countMetric = { name: "member_count_metric", title: "会员人数", type: "simple", measure: "member_count", dimensions: [memberType, level], grains: ["month"], timezone: "Asia/Shanghai", perspective: "ours", format: "number", description: "x" };
  for (const g of [level, `member.${levelProp}`, levelProp]) {
    const p = await pv(countMetric, [count], { groupBy: [g] });
    assert.ok(p.result, `${g}: ${JSON.stringify(p.unavailable)}`);
    const rows = byGroup(p.result!.rows, level);
    assert.equal(rows["普通"]?.value, 8, `${g}: ${JSON.stringify(p.result!.rows)}`);
    assert.equal(rows["银卡"]?.value, 7, g);
    assert.equal(rows["金卡"]?.value, 5, g);
    assert.deepEqual(p.result!.groupBy, [level], "结果里的分组键换成声明的全名");
  }
  // 按每个会员拆（类型本身）也行
  const each = await pv(countMetric, [count], { groupBy: ["member"] });
  assert.equal(each.result!.rows.length, 20);
  // 分子在积分流水上：短名 member.level 沿关系取
  const amt = { name: "amt2", on, agg: "sum", property: amount, title: "订单金额合计" };
  const amtMetric = { name: "amt_metric", title: "订单金额合计", type: "simple", measure: "amt2", dimensions: [memberType, level], grains: ["month"], timezone: "Asia/Shanghai", perspective: "ours", format: "currency", description: "x" };
  const p = await pv(amtMetric, [amt], { groupBy: [`member.${levelProp}`] });
  assert.equal(byGroup(p.result!.rows, level)["普通"].value, 4123);
  // 真对不上的照样报「不能按…分组」
  await assert.rejects(pv(amtMetric, [amt], { groupBy: ["store.city"] }), (e: any) => e.code === "bad_group_by");
});

/** 第 6 步那道口径题：选项数字取自本会话的试算结果 */
const money = (v: number) => `¥${v.toFixed(2)}`;
const metricQuestion = (all: any, active: any) => ({
  title: "定一下口径",
  form: {
    type: "object",
    properties: {
      avg_order_basis: {
        type: "string",
        title: "人均订单金额按哪种口径算",
        "x-kumi-kind": "metric",
        default: "all_members",
        oneOf: [
          { const: "all_members", title: "订单金额合计 ÷ 会员名单里的全部人数", description: `分母算会员名单里的全部人（不管 9 月有没有下单）：整体 ${money(all.total.value)}/人（普通 ${money(byGroup(all.rows, level)["普通"].value)}）。`, "x-kumi-recommended": true, "x-kumi-binds": { previewRef: "n1_pv_all" } },
          { const: "active_only", title: "订单金额合计 ÷ 有订单的会员人数", description: `分母只算 9 月真有过订单的会员：整体 ${money(active.total.value)}/人（普通 ${money(byGroup(active.rows, level)["普通"].value)}）。`, "x-kumi-binds": { previewRef: "n1_pv_active" } },
        ],
      },
      low_roi: {
        type: "string",
        title: "算整体效果时算哪些流水",
        "x-kumi-kind": "metric",
        default: "all",
        oneOf: [
          { const: "all", title: "全部都算", description: `整体 ${money(all.total.value)}/人`, "x-kumi-recommended": true },
          { const: "exclude_small", title: "排除订单金额低于 1.5 元的流水", description: `排除订单金额低于 1.5 元的流水后普通 ${money(byGroup(active.rows, level)["普通"].value)}/人`, "x-kumi-threshold": { cmp: "lt", value: 1.5 } },
        ],
      },
    },
  },
});

test("N1 / N11：选「会员名单里的全部人数」、保存跨对象比率一次通过；选项里的阈值 1.5 不被当成试算数退回", async () => {
  const amt = { on, agg: "sum", property: amount, title: "订单金额合计" };
  const metric = (den: any) => ({ name: "avg_order_amount_per_member", title: "人均订单金额", type: "ratio", numerator: amt, denominator: den, dimensions: [memberType, level] });
  const allDen = { on: memberType, agg: "count", title: "会员人数" };
  const activeDen = { on, agg: "count_distinct", property: memberNo, filter: `${amount} > 0`, title: "有订单的会员人数" };
  steps = [
    () => call("n1_pv_all", "preview_metric", { ontology: scenario, metric: metric(allDen), period: SEPT, groupBy: [level] }),
    () => call("n1_pv_active", "preview_metric", { ontology: scenario, metric: metric(activeDen), period: SEPT, groupBy: [level] }),
    (r) => call("n1_ask", "ask_user", metricQuestion(r.n1_pv_all, r.n1_pv_active)),
    () =>
      call("n1_save", "save_ontology", {
        target: scenario,
        changes: [
          { op: "add", kind: "measure", name: "order_amount_total", value: { name: "order_amount_total", on, agg: "sum", property: amount, time: P("日期"), title: "订单金额合计", description: "订单金额合计" } },
          { op: "add", kind: "measure", name: "member_count", value: { name: "member_count", on: memberType, agg: "count", title: "会员人数", description: "会员名单里的全部人数" } },
          {
            op: "add",
            kind: "metric",
            name: "avg_order_amount_per_member",
            reason: "用户选的口径：订单金额合计 ÷ 会员名单里的全部人数",
            value: { name: "avg_order_amount_per_member", title: "人均订单金额", description: "订单金额合计 ÷ 会员名单里的全部人数", type: "ratio", numerator: "order_amount_total", denominator: "member_count", dimensions: [memberType, level], grains: ["month"], timezone: "Asia/Shanghai", perspective: "ours", format: "currency", currency: "CNY" },
          },
        ],
      }),
    () => ({ text: "好了" }),
  ];
  const s = (await app.request("/sessions", "POST", { build: { kind: "ontology" } })).body.id;
  const r = await drive(await send(s, "人均订单金额怎么算你问我"), { n1_ask: { avg_order_basis: "all_members", low_roi: "all" } });
  assert.equal(r.run.status, "completed", r.run.error);
  assert.equal(round(byGroup(seen.n1_pv_all.rows, level)["普通"].value), 515.38, errors.n1_pv_all);
  assert.equal(seen.n1_pv_all.formula, `sum(points_record.${amount})/count(member)`);
  assert.ok(!seen.n1_ask.raw, `阈值 1.5 不该被退回：${errors.n1_ask}`);
  assert.ok(!seen.n1_save.raw, `跨对象比率应一次通过：${errors.n1_save}`);
  assert.equal(seen.n1_save.saved, true, errors.n1_save);
  // 保存时读得到本会话的试算：所选那一项的数出自同样算法的那次试算
  const { sessionMetricChoices } = await import("../server/ontology/build/session-build.ts");
  const choices = await sessionMetricChoices(owner as never, s);
  const basis = choices.find((c) => c.question === "人均订单金额按哪种口径算");
  assert.deepEqual(basis?.picked.formulas, [seen.n1_pv_all.formula], JSON.stringify(choices));
  assert.deepEqual(basis?.others[0].formulas, [seen.n1_pv_active.formula], "没选的那一项也带上它绑定的那次试算的算法");
});

test("N12：第 1 步写「16 场」这类没读过文件的条数被退回、写明用 read_attachment；读过附件、按 totalRows 写就通过", async () => {
  const s = (await app.request("/sessions", "POST", { build: { kind: "ontology" } })).body.id;
  const file = await upload(s, "走查12-积分流水.csv", csv("points.csv"));
  const scope = (n: number) => ({
    title: "先定一下这次的范围",
    form: {
      type: "object",
      "x-kumi-step": 1,
      properties: {
        scope: {
          type: "string",
          title: "这套本体主要回答什么",
          default: "points",
          oneOf: [
            { const: "points", title: "各等级会员的积分兑换率", description: `你传的流水里有 ${n} 条记录，够算兑换率`, "x-kumi-recommended": true, "x-kumi-count": { ref: "n12_read", value: n } },
            { const: "growth", title: "会员增长", description: "重点放在会员本身" },
          ],
        },
      },
    },
  });
  steps = [
    () => call("n12_bad", "ask_user", scope(16)),
    () => call("n12_read", "read_attachment", { id: file }),
    (r) => call("n12_ok", "ask_user", scope(r.n12_read.totalRows)),
    () => ({ text: "好" }),
  ];
  const r = await drive(await send(s, "我们做会员积分", [file]), { n12_ok: { scope: "points" } });
  assert.equal(r.run.status, "completed", r.run.error);
  assert.match(errors.n12_bad, /定范围的选项里这些数没有出处/, errors.n12_bad);
  assert.match(errors.n12_bad, /x-kumi-count\.ref/, "还没读文件：引用对不上");
  assert.match(errors.n12_bad, /read_attachment/);
  assert.equal(seen.n12_read.totalRows, 40, errors.n12_read);
  assert.ok(!seen.n12_ok.raw, errors.n12_ok);
});

// ---------------------------------------------------------------- 纯函数：N1 用会话 session_ec8661e6… 的真实参数

/** 会话 session_ec8661e699bb46ac93c69bb1fd55d2a7 里「定一下这三个口径」那一题（原样） */
const REAL_CHOICE = {
  question: "人均订单金额按哪种口径算",
  picked: {
    const: "all_members",
    title: "订单金额合计 ÷ 会员名单里的全部人数",
    description: "分母算会员名单里的全部 20 人（不管 9 月有没有下单）：整体 ¥594.10/人（普通 ¥515.38、金卡 ¥505.00、银卡 ¥690.71）。",
    // WP10：选项声明分母（x-kumi-binds），不靠「全部 / 有订单」字眼
    binds: { on: "member_points_12.member", agg: "count" },
  },
  others: [
    {
      const: "active_only",
      title: "订单金额合计 ÷ 有订单的会员人数",
      description: "分母只算 9 月真有过订单的会员：整体 ¥698.94/人（普通 ¥687.17、金卡 ¥631.25、银卡 ¥967.00）。",
      binds: { on: "member_points_12.points_record", agg: "count_distinct", property: "member_no" },
    },
  ],
};

/** 那次 save_ontology（第 3 次提交，被退回）的度量和指标：分母 member_count 在会员上计数 */
function realDef(den: Record<string, unknown>): OntologyDef {
  return {
    types: [
      { name: "member_points_12.member", title: "会员", properties: [{ name: "member_no", title: "会员号", type: "text" }, { name: "level", title: "等级", type: "single_select" }] },
      { name: "member_points_12.points_record", title: "积分流水", properties: [{ name: "member_no", title: "会员号", type: "text" }, { name: "order_amount", title: "订单金额", type: "currency" }, { name: "record_type", title: "类型", type: "text" }] },
    ],
    links: [],
    measures: [
      { name: "order_amount_total", on: "member_points_12.points_record", agg: "sum", property: "order_amount", time: "record_date", title: "订单金额合计", description: "一段时间内积分流水里记下的订单金额合计（人民币元）。" },
      { name: "member_count", title: "会员人数", description: "会员名单里一共有多少人。", ...den },
    ],
    metrics: [
      {
        name: "avg_order_amount_per_member",
        title: "人均订单金额",
        type: "ratio",
        numerator: "order_amount_total",
        denominator: "member_count",
        dimensions: ["member_points_12.member", "member_points_12.member.level"],
        grains: ["day", "week", "month"],
        timezone: "Asia/Shanghai",
        perspective: "ours",
        format: "currency",
        currency: "CNY",
        description: "上个月每位会员平均贡献多少订单金额：订单金额合计 ÷ 会员名单里的全部人数（不管当月有没有下单）。",
      },
    ],
    constraints: [],
    actions: [],
  } as unknown as OntologyDef;
}

test("N1：用户选「会员名单里的全部人数」，分母写在会员上计数（跨对象）——一致，不退回（会话 session_ec8661e6… 原参数）", () => {
  const def = realDef({ on: "member_points_12.member", agg: "count" });
  assert.deepEqual(choiceMismatches([REAL_CHOICE], def, ["avg_order_amount_per_member"]), []);
});

test("N1：分母改成同一类型上按人去重（有记录的人数）——这才对应没选的那一项，退回；退回文字列出跨对象比率、按人去重带 filter、按笔数三种写法", () => {
  const def = realDef({ on: "member_points_12.points_record", agg: "count_distinct", property: "member_no" });
  const bad = choiceMismatches([REAL_CHOICE], def, ["avg_order_amount_per_member"]);
  assert.equal(bad.length, 1, JSON.stringify(bad));
  assert.equal(bad[0].matched.const, "active_only");
  const text = choiceMismatchText(bad);
  assert.match(text, /名单里的全部人数.*分母写在名单那个类型上 \{ on: 会员类型, agg: "count"/);
  assert.match(text, /跨对象比率/);
  assert.match(text, /count_distinct.*filter/);
  assert.match(text, /按笔数/);
  assert.match(text, /同样的 on \/ agg \/ property \/ filter/);
});

test("N1：本会话里同样算法的试算算出了所选选项的数——就是一致的，字面再像没选的那一项也不退", () => {
  const def = realDef({ on: "member_points_12.member", agg: "count" });
  const formula = metricFormula(def, "avg_order_amount_per_member")!;
  assert.equal(formula, "sum(points_record.order_amount)/count(member)");
  // 那次 preview_metric（call_01a12df1614a735f9e4d951c）的结果
  const preview = { metric: "avg_order_amount_per_member_all", formula, total: { value: 594.1, numerator: 11882, denominator: 20 }, rows: [{ value: 515.375, numerator: 4123, denominator: 8 }, { value: 505, numerator: 2525, denominator: 5 }, { value: 690.714285714, numerator: 4835, denominator: 7 }] };
  const other = { formula: "sum(points_record.order_amount)/count_distinct(points_record.member_no)", numbers: collectNumbers({ total: { value: 698.941176471 }, rows: [{ value: 687.166666667 }, { value: 631.25 }, { value: 967 }] }) };
  // 字面上没有结构词、反而更像另一项的选项（只靠试算认）
  const choice = {
    question: "人均订单金额按哪种口径算",
    picked: { const: "a", title: "方案一", description: "整体 ¥594.10/人（普通 ¥515.38、金卡 ¥505.00、银卡 ¥690.71）" },
    others: [{ const: "b", title: "方案二：订单金额合计 ÷ 会员人数", description: "整体 ¥698.94/人（普通 ¥687.17）" }],
  };
  const shapes = [{ id: "pv_all", formula, numbers: collectNumbers(preview) }, { id: "pv_active", ...other }];
  assert.deepEqual(backedFormulas(choice.picked, shapes), [formula]);
  const resolved = { ...choice, picked: { ...choice.picked, formulas: resolveOptionFormulas(choice.picked, shapes) }, others: choice.others.map((o) => ({ ...o, formulas: resolveOptionFormulas(o, shapes) })) };
  assert.deepEqual(choiceMismatches([resolved], def, ["avg_order_amount_per_member"]), []);
  // 同一题，保存的算法是没选的那一项的试算：退回
  const distinct = realDef({ on: "member_points_12.points_record", agg: "count_distinct", property: "member_no" });
  assert.equal(choiceMismatches([resolved], distinct, ["avg_order_amount_per_member"]).length, 1);
  // 声明了 previewRef：按那次试算的算法，不再按数字找
  assert.deepEqual(resolveOptionFormulas({ ...choice.picked, binds: { previewRef: "pv_active" } }, shapes), [other.formula]);
});

// ---------------------------------------------------------------- 纯函数：N11 阈值、N12 条数

test("N11：选项里用户可调的阈值（低于 1.5、超过 1000）声明在 x-kumi-threshold 就不当成试算数；算出来的数照常核", () => {
  const text = "把 9 月投入产出比低于 1.5 的 4 场活动排除后，整体投入产出比从 4.02 升到 5.87";
  assert.deepEqual(unbackedNumbers([text], [4.02, 5.87]), ["1.5"], "不声明阈值时 1.5 被当成没出处的数（走查 12 shot 055）");
  const unbacked = (t: string, thresholds: number[], values: number[]) => checkedNumbers(t, thresholds).filter((n) => unbackedNumbers([n.text], values).length > 0).map((n) => n.text);
  assert.deepEqual(unbacked(text, [1.5], [4.02, 5.87]), []);
  assert.deepEqual(unbacked("累计订单金额超过 ¥1,000 的会员 6 位，满 200 元以上的订单 ¥3,456", [1000, 200], [3456]), []);
  assert.deepEqual(unbacked("投入产出比低于 1.5 的活动整体 ¥75.7/人", [1.5], [4.02]), ["¥75.7"], "阈值以外算出来的数照常核");
});

test("N12：定范围选项里的条数（16 场活动）声明 x-kumi-count，要等于读文件的结果", () => {
  const facts = { values: [], fileValues: [8, 20], results: new Map([["ra", { tool: "read_attachment", value: { totalRows: 20, valueCounts: { store: Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`s${i}`, 1])) } } }]]), fileTools: ["read_attachment"] };
  const text = "你传的两份表里已经有 8 家门店、16 场活动，够算单客成本、到店转化率和投入产出";
  assert.deepEqual(optionNumberIssues({ title: "x", description: text, "x-kumi-count": { ref: "ra", value: 16 } }, "scope", facts).map((x) => x.kind), ["count_not_in_result"]);
  assert.deepEqual(optionNumberIssues({ title: "x", description: "8 家门店、20 场活动，单客成本 ¥18.82/人", "x-kumi-count": { ref: "ra", value: 20 } }, "scope", { ...facts, fileValues: [8, 20, 18.82] }), []);
  assert.deepEqual(optionNumberIssues({ title: "x", description: "8 家门店", "x-kumi-count": { ref: "ra", value: 8 } }, "scope", facts), [], "某一列不同取值的个数也算");
});
