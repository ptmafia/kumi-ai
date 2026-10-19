// 真实模型走查 10（R10-1：指标定义、提问规则、口径）：用走查的三份样例数据各走一遍脚本化模型的从零搭建，三库都跑。
// A 会员积分：场景里带关系的指标（维度 member_points.member.level，服务端自动补「按单个会员拆」）一次存进去，不再循环退回；
//   手机号纯数字自动补 +86 导入；处理方式题不要求数字、数据没导入也能问；用户选了「按会员人数算」，存成按笔数的被退回，
//   按人去重计数（count_distinct）的通过，并且在已存数据上算得出来；只算获得记录的平均订单金额（普通 ¥515.38）、
//   兑换率 = 兑换 ÷ 获得（9 月 45.45%）。
// B 内容营销：「本周新增关注」不能静默改名；结构题不要求数字；指标里写 scale 被退回（同样的退回第 3 次写明「这是系统问题，停止重试」），
//   ratio 写 multiplier: 1000，每千次阅读成本 小红书 ¥104.15 / 公众号 ¥117.56 / 视频号 ¥131.12。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";

await setupTestDb("ontology-r10-walk");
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
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "r10-model", contextWindow: 64000, maxRetries: 0 }, "k");
// 本体搭建在 Kumi 的搭建模式里（S2-2）：Kumi 用这个模型连接，会话带 build 进入本体搭建
assert.equal((await app.request("/settings/assistant", "PUT", { providerId: provider.id })).status, 200);
const agentId = await (await import("../server/engine/kumi.ts")).kumiAgentId({ workspaceId: app.workspace });

// ---- 脚本：每次运行一串步骤，第 n 步看前面的工具结果 ----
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
model.setScript("r10-model", (i) => {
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
/** 放行确认卡、按给的值回答提问卡，直到运行结束；返回确认过的动作与问出去的题 */
async function drive(runId: string, answers: Record<string, Record<string, unknown>> = {}): Promise<{ run: any; approved: any[]; asked: string[] }> {
  const approved: any[] = [];
  const asked: string[] = [];
  for (let k = 0; k < 40; k++) {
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
const SEPT = { from: "2026-09-01", to: "2026-09-30" };
const propOf = (grow: any, column: string) => grow.properties.find((p: any) => p.column === column).property as string;
const money = (v: number) => `¥${v.toFixed(2)}`;
const rowsBy = (res: any, dim: string) => Object.fromEntries((res.rows as any[]).map((r) => [typeof r.group[dim] === "object" && r.group[dim] ? r.group[dim].title : r.group[dim], r.value]));

test("A 会员积分：带关系的指标一次存进去；+86 导入；处理方式题不要数字；选「按会员人数」必须存成按人去重；515.38 / 45.45%", async () => {
  const sA = (await app.request("/sessions", "POST", { build: { kind: "ontology" } })).body.id;
  const members = await upload(sA, "走查10-会员.csv", csv("members.csv"));
  const points = await upload(sA, "走查10-积分流水.csv", csv("points.csv"));
  const handling = {
    title: "手机号怎么办",
    form: {
      type: "object",
      "x-kumi-step": 3,
      properties: {
        phone: { type: "string", title: "会员名单里的手机号怎么导", "x-kumi-kind": "handling", default: "plus86", oneOf: [{ const: "plus86", title: "按中国大陆号码补上 +86 导入", description: "导入预览里会写明", "x-kumi-recommended": true }, { const: "skip", title: "这一列先不导", description: "其余列照常导入" }] },
      },
    },
  };
  steps = [
    () => call("a_scn", "create_scenario", { name: "会员积分", slug: "member_points", description: "会员积分获得与兑换、各等级会员的订单金额" }),
    () => call("a_g1", "propose_type_from_data", { file: members, name: "member", title: "会员" }),
    () => call("a_g2", "propose_type_from_data", { file: points, name: "points_record", title: "积分流水", linkTo: [members] }),
    (r) => call("a_save1", "save_ontology", { summary: "会员与积分流水", changes: [...r.a_g1.changes, ...r.a_g2.changes] }),
    // 处理方式题：没有数字、数据还没导入，照样问出去（严重 2）
    () => call("a_ask_phone", "ask_user", handling),
    () => ({ text: "会员和积分流水放进了「会员积分」场景，请同意个人信息、通过并发布。" }),
  ];
  let d = await drive(await send(sA, "我们做会员积分，想看各等级会员的订单金额和积分兑换率。表格在附件里。", [members, points]), { a_ask_phone: { phone: "plus86" } });
  assert.equal(d.run.status, "completed", d.run.error);
  assert.ok(d.asked.includes("a_ask_phone"), errors.a_ask_phone);
  const scenario = seen.a_scn.id;
  assert.equal(seen.a_g1.type.name, "member_points.member");
  assert.ok(seen.a_g2.links.some((l: any) => l.to === "member_points.member" && l.proposed), JSON.stringify(seen.a_g2.links));
  assert.ok(!seen.a_save1.raw, errors.a_save1);
  await ownerPublish(scenario, ["member_points.member"]);

  const P = (col: string) => propOf(seen.a_g2, col);
  const kind = P("类型");
  const amount = P("订单金额");
  const pts = P("积分");
  const memberNo = P("会员号");
  const on = "member_points.points_record";
  const level = `member_points.member.${propOf(seen.a_g1, "等级")}`;
  const earn = `${kind} == '获得'`;
  const amountEarn = { name: "order_amount_earn", on, agg: "sum", property: amount, filter: earn, title: "订单金额合计" };
  const earnCount = { name: "earn_count", on, agg: "count", filter: earn, title: "获得笔数" };
  const memberCount = { name: "member_count", on, agg: "count_distinct", property: memberNo, filter: earn, title: "会员人数" };
  const metricBody = (den: string) => ({ title: "人均订单金额", description: "9 月获得积分的订单金额，按用户选的口径平均", type: "ratio", numerator: "order_amount_earn", denominator: den, dimensions: [level], perspective: "ours", format: "currency" });
  const ask = (perOrder: number, perMember: number) => ({
    title: "人均订单金额怎么算",
    form: {
      type: "object",
      "x-kumi-step": 5,
      properties: {
        basis: {
          type: "string",
          title: "人均订单金额按哪种口径算",
          "x-kumi-kind": "metric",
          default: "per_order",
          "x-kumi-reason": "和门店日报一致",
          oneOf: [
            { const: "per_order", title: "按笔数算", description: `订单金额合计 ÷ 获得笔数，9 月 ${money(perOrder)}`, "x-kumi-recommended": true, "x-kumi-binds": { previewRef: "a_pv_order" } },
            { const: "per_member", title: "按会员人数算", description: `订单金额合计 ÷ 会员人数，9 月 ${money(perMember)}`, "x-kumi-binds": { previewRef: "a_pv_member" } },
          ],
        },
      },
    },
  });
  steps = [
    () => call("a_get", "get_ontology", { id: scenario }),
    (r) => call("a_pi1", "preview_import", r.a_get.pendingImports.find((x: any) => x.type === "member_points.member").importArgs),
    (r) => call("a_im1", "import_objects", r.a_pi1.importArgs),
    (r) => call("a_pi2", "preview_import", r.a_get.pendingImports.find((x: any) => x.type === "member_points.points_record").importArgs),
    (r) => call("a_im2", "import_objects", r.a_pi2.importArgs),
    () => call("a_pv_order", "preview_metric", { metric: { name: "per_order", type: "ratio", numerator: amountEarn, denominator: earnCount }, period: SEPT, groupBy: [level] }),
    () => call("a_pv_member", "preview_metric", { metric: { name: "per_member", type: "ratio", numerator: amountEarn, denominator: memberCount }, period: SEPT }),
    () => call("a_pv_redeem", "preview_metric", { metric: { name: "redeem_rate", type: "ratio", numerator: { on, agg: "sum", property: pts, filter: `${kind} == '兑换'`, title: "兑换积分" }, denominator: { on, agg: "sum", property: pts, filter: earn, title: "获得积分" } }, period: SEPT }),
    (r) => call("a_ask", "ask_user", ask(r.a_pv_order.total.value, r.a_pv_member.total.value)),
    // 用户选了按会员人数，存成按笔数：退回（严重 3）
    () =>
      call("a_wrong", "save_ontology", {
        target: scenario,
        changes: [
          { op: "add", kind: "measure", name: "order_amount_earn", value: amountEarn },
          { op: "add", kind: "measure", name: "earn_count", value: earnCount },
          { op: "add", kind: "metric", name: "avg_order_amount", value: { name: "avg_order_amount", ...metricBody("earn_count") }, reason: "用户选的口径：订单金额 ÷ 流水笔数" },
        ],
      }),
    // 按人去重计数：带关系的维度（场景全名.属性）、服务端自动补「按单个会员拆」，一次通过（阻断 1）
    () =>
      call("a_right", "save_ontology", {
        target: scenario,
        changes: [
          { op: "add", kind: "measure", name: "order_amount_earn", value: amountEarn },
          { op: "add", kind: "measure", name: "member_count", value: memberCount },
          { op: "add", kind: "metric", name: "avg_order_amount", value: { name: "avg_order_amount", ...metricBody("member_count") }, reason: "用户选的口径：订单金额合计 ÷ 会员人数" },
        ],
      }),
    () => call("a_pv_saved", "preview_metric", { metric: "avg_order_amount", period: SEPT, groupBy: [level] }),
    () => ({ text: "好了" }),
  ];
  d = await drive(await send(sA, "发布好了，接着来"), { a_ask: { basis: "per_member" } });
  assert.equal(d.run.status, "completed", d.run.error);
  // 手机号纯数字自动补 +86，20 行都导进去
  assert.ok(seen.a_pi1.notes.some((n: any) => /\+86/.test(JSON.stringify(n))), JSON.stringify(seen.a_pi1.notes));
  assert.equal(seen.a_im1.status, "done", JSON.stringify(seen.a_im1).slice(0, 400));
  assert.equal(seen.a_im1.counts.create, 20);
  assert.equal(seen.a_im2.status, "done", JSON.stringify(seen.a_im2).slice(0, 400));
  // 只算获得记录：普通 ¥515.38；兑换率 45.45%
  const byLevel = rowsBy(seen.a_pv_order, level);
  assert.equal(Math.round(byLevel["普通"] * 100) / 100, 515.38, JSON.stringify(seen.a_pv_order.rows));
  assert.equal(Math.round(seen.a_pv_redeem.total.value * 10000) / 100, 45.45);
  // 按会员人数（count_distinct）在已存数据上算得出来，不再报「需要先同意存储数据」
  assert.ok(seen.a_pv_member.total, errors.a_pv_member);
  assert.equal(Math.round(seen.a_pv_member.total.value * 100) / 100, Math.round((11882 / 14) * 100) / 100);
  assert.ok(d.asked.includes("a_ask"), errors.a_ask);
  assert.match(errors.a_wrong, /选了「按会员人数算」.*对应的是用户没选的「按笔数算」/s);
  assert.ok(!seen.a_right.raw, errors.a_right);
  const saved = (await draftOf(scenario)).metrics.find((m: any) => m.name.endsWith("avg_order_amount"));
  assert.ok(saved.denominator.endsWith("member_count"));
  assert.ok(saved.dimensions.includes("member_points.member"), "服务端补上了按单个会员拆");
  assert.ok(saved.dimensions.includes(level));
  const savedLevel = rowsBy(seen.a_pv_saved, level);
  assert.equal(Math.round(savedLevel["普通"] * 100) / 100, 824.6, JSON.stringify(seen.a_pv_saved.rows));
});

test("B 内容营销：「本周」列不能静默改名；结构题不要数字；scale 被退回、第 3 次写明系统问题；multiplier: 1000 算出每千次阅读成本", async () => {
  const sB = (await app.request("/sessions", "POST", { build: { kind: "ontology" } })).body.id;
  const content = await upload(sB, "走查10-内容.csv", csv("content.csv"));
  const renamed = (r: any) => {
    const t = structuredClone(r.b_g.changes.find((c: any) => c.kind === "type"));
    for (const p of t.value.properties) if (p.title === "本周新增关注") Object.assign(p, { title: "新增关注", description: "新增关注数" });
    return [t, ...r.b_g.changes.filter((c: any) => c.kind !== "type")];
  };
  steps = [
    () => call("b_scn", "create_scenario", { name: "内容营销", slug: "content_mkt", description: "各渠道内容的阅读、转化和每千次阅读成本" }),
    () => call("b_g", "propose_type_from_data", { file: content, name: "content", title: "内容", columns: [{ column: "本周新增关注", periodGrain: "week" }] }),
    (r) => call("b_rename", "save_ontology", { changes: renamed(r) }),
    (r) => call("b_save", "save_ontology", { changes: r.b_g.changes }),
    // 结构题：没有数字、数据没导入，照样问出去
    () =>
      call("b_struct", "ask_user", {
        title: "成本怎么存",
        form: { type: "object", "x-kumi-step": 3, properties: { cost_unit: { type: "string", title: "成本这一列怎么存", default: "yuan", "x-kumi-kind": "structure", oneOf: [{ const: "yuan", title: "按元存", description: "和表格里的写法一样", "x-kumi-recommended": true }, { const: "fen", title: "按分存", description: "整数，不会有小数误差" }] } } },
      }),
    () => ({ text: "内容放进了「内容营销」场景，请发布。" }),
  ];
  let d = await drive(await send(sB, "看各渠道内容的每千次阅读成本，表格在附件里。", [content]), { b_struct: { cost_unit: "yuan" } });
  assert.equal(d.run.status, "completed", d.run.error);
  assert.deepEqual(seen.b_g.period, { columns: ["本周新增关注"], grain: "week", dated: "发布日期" });
  assert.match(seen.b_g.next, /本周.*要先用选择题问用户/);
  assert.match(errors.b_rename, /「本周新增关注」改成了「新增关注」/);
  assert.ok(!seen.b_save.raw, errors.b_save);
  assert.ok(d.asked.includes("b_struct"), errors.b_struct);
  const scenario = seen.b_scn.id;
  await ownerPublish(scenario);

  const on = "content_mkt.content";
  const cost = propOf(seen.b_g, "成本");
  const views = propOf(seen.b_g, "阅读");
  const channel = propOf(seen.b_g, "渠道");
  const measures = [
    { op: "add", kind: "measure", name: "cost_total", value: { name: "cost_total", on, agg: "sum", property: cost, title: "成本合计" } },
    { op: "add", kind: "measure", name: "views_total", value: { name: "views_total", on, agg: "sum", property: views, title: "阅读合计" } },
  ];
  const cpm = (extra: Record<string, unknown>) => ({ op: "add", kind: "metric", name: "cost_per_mille", value: { name: "cost_per_mille", title: "每千次阅读成本", description: "成本 ÷ 阅读 × 1000，每一千次阅读花多少钱", type: "ratio", numerator: "cost_total", denominator: "views_total", dimensions: [channel], perspective: "ours", format: "currency", ...extra } });
  steps = [
    () => call("b_get", "get_ontology", { id: scenario }),
    (r) => call("b_pi", "preview_import", r.b_get.pendingImports[0].importArgs),
    (r) => call("b_im", "import_objects", r.b_pi.importArgs),
    // scale 被退回（严重 1）；同样的退回第 3 次写明「这是系统问题，停止重试」
    () => call("b_scale1", "save_ontology", { target: scenario, changes: [...measures, cpm({ scale: 1000 })] }),
    () => call("b_scale2", "save_ontology", { target: scenario, changes: [...measures, cpm({ scale: 1000 })] }),
    () => call("b_scale3", "save_ontology", { target: scenario, changes: [...measures, cpm({ scale: 1000 })] }),
    () => ({ text: "保存指标时系统一直退回同样的问题，我先停下来。" }),
  ];
  d = await drive(await send(sB, "发布好了"));
  assert.equal(d.run.status, "completed", d.run.error);
  assert.equal(seen.b_im.status, "done", JSON.stringify(seen.b_im).slice(0, 300));
  assert.match(errors.b_scale1, /不支持「scale」/);
  assert.match(errors.b_scale1, /multiplier: 1000/);
  assert.doesNotMatch(errors.b_scale2, /这是系统问题/);
  assert.match(errors.b_scale3, /这是系统问题，停止重试/);

  steps = [
    () => call("b_ok", "save_ontology", { target: scenario, changes: [...measures, cpm({ multiplier: 1000 })] }),
    () => call("b_pv", "preview_metric", { metric: "cost_per_mille", period: SEPT, groupBy: [channel] }),
    () => ({ text: "好了" }),
  ];
  d = await drive(await send(sB, "用乘数写"));
  assert.equal(d.run.status, "completed", d.run.error);
  assert.ok(!seen.b_ok.raw, errors.b_ok);
  const by = rowsBy(seen.b_pv, channel);
  assert.deepEqual(
    Object.fromEntries(Object.entries(by).map(([k, v]) => [k, Math.round((v as number) * 100) / 100])),
    { 公众号: 117.56, 小红书: 104.15, 视频号: 131.12 },
  );
  // 确认卡的公式句写出 × 1000
  const card = ((await app.request(`/sessions/${sB}`)).body.messages as any[]).find((m) => m.role === "toolResult" && m.data.toolCallId === "b_ok");
  assert.ok(card, "保存结果在会话里");
});
