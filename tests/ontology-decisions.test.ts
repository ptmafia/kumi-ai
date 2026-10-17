// 本体构建的选择题规则（计划 M2-6，设计 §3.5）：
// - decisionFormProblems：开放式填空被拒、超过 3 题被拒、没有推荐项 / 理由 / 数字依据被拒、建模术语被拒；第 1 步可以有一个可选的开放题；
// - 端到端（脚本化模型）：开了本体构建的 Agent 用 ask_user 问不合规的表单 → 工具错误写清改法；合规的表单照常提问；
//   回答里「先按推荐，之后再看」的题值换成推荐值、模型拿到 pending；没开本体构建的 Agent 不受规则限制。三库都跑。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { decisionFormProblems, decisionProblemsText } from "../shared/ontology/decisions.ts";
import type { FormSchema } from "../shared/schema-form.ts";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";

/** 口径的一题：收入基数三选一，带数字、推荐项和理由（数字用小整数：金额、百分比要出自本会话的试算，见 ontology-r9-decisions） */
const revenueField = {
  type: "string" as const,
  title: "收入按哪种算？",
  "x-kumi-kind": "metric" as const,
  default: "net",
  "x-kumi-reason": "和你上传的周报一致",
  oneOf: [
    { const: "gross", title: "实付含税", description: "上个月 412 笔" },
    { const: "net", title: "不含税、不含运费", description: "上个月 398 笔", "x-kumi-recommended": true as const },
    { const: "refund", title: "再扣掉退款", description: "上个月 376 笔" },
  ],
};
const good: FormSchema = { type: "object", "x-kumi-accept-recommended": true, "x-kumi-step": 6, properties: { revenue: revenueField }, required: ["revenue"] };
const problems = (f: FormSchema) => decisionFormProblems(f).map((p) => p.problem);

test("合规的选择题：没有问题", () => {
  assert.deepEqual(decisionFormProblems(good), []);
});

test("开放式填空被拒（「请定义 ROAS」），改法写清要改成选择题", () => {
  const f: FormSchema = { ...good, properties: { ...good.properties, roas: { type: "string", title: "请定义 ROAS", "x-kumi-widget": "textarea" } } };
  const p = decisionFormProblems(f);
  assert.equal(p.length, 1);
  assert.match(p[0].problem, /「请定义 ROAS」（roas）不是选择题/);
  assert.match(p[0].fix, /选项的单选/);
  // 数字输入也算填空
  assert.match(problems({ ...good, properties: { n: { type: "number", title: "退款率" } } }).join(), /不是选择题/);
});

test("超过 3 题被拒（门槛 A07：一张提问卡 ≤ 3 题）；没开「全部按推荐」被拒", () => {
  const many = Object.fromEntries(Array.from({ length: 4 }, (_, i) => [`q${i}`, revenueField]));
  assert.match(problems({ ...good, properties: many }).join(), /一次问了 4 题，超过 3 题/);
  const three = Object.fromEntries(Array.from({ length: 3 }, (_, i) => [`q${i}`, revenueField]));
  assert.ok(!problems({ ...good, properties: three }).some((x) => /超过/.test(x)), "3 题不拦");
  assert.match(problems({ ...good, "x-kumi-accept-recommended": undefined }).join(), /全部按推荐/);
});

test("没有推荐项、没写理由、选项没有数字依据、选项太多：逐条列出", () => {
  const { default: _d, "x-kumi-reason": _r, ...bare } = revenueField;
  const noRec = { ...bare, oneOf: revenueField.oneOf.map(({ "x-kumi-recommended": _x, ...o }: any) => o) };
  const p = problems({ ...good, properties: { revenue: noRec } });
  assert.ok(p.some((x) => /没有推荐项/.test(x)));
  assert.ok(p.some((x) => /没写推荐理由/.test(x)));
  const noNum = { ...revenueField, oneOf: revenueField.oneOf.map((o) => ({ ...o, description: "按实付算" })) };
  assert.match(problems({ ...good, properties: { revenue: noNum } }).join(), /没有数字依据/);
  const seven = { ...revenueField, oneOf: [...revenueField.oneOf, ...["a", "b", "c", "d"].map((c) => ({ const: c, title: c, description: "1 单" }))] };
  assert.match(problems({ ...good, properties: { revenue: seven } }).join(), /有 7 个选项/);
});

test("建模术语被拒（三语）", () => {
  assert.match(problems({ ...good, properties: { revenue: { ...revenueField, title: "订单的外键用哪个？" } } }).join(), /建模术语「外键」/);
  assert.match(problems({ ...good, properties: { revenue: { ...revenueField, title: "Which foreign key for orders?" } } }).join(), /foreign key/);
  assert.match(problems({ ...good, properties: { revenue: { ...revenueField, title: "注文の外部キーは？" } } }).join(), /外部キー/);
});

test("第 1 步定范围：选项可以没有数字，可以有一个可选的开放题；必填的开放题仍被拒", () => {
  const scope: FormSchema = {
    type: "object",
    "x-kumi-accept-recommended": true,
    "x-kumi-step": 1,
    properties: {
      business: {
        type: "string",
        title: "你们主要怎么卖？",
        default: "dtc",
        "x-kumi-reason": "你连了 Shopify",
        oneOf: [
          { const: "dtc", title: "自己的网店直接卖给消费者", description: "例如 Shopify 店铺", "x-kumi-recommended": true },
          { const: "b2b", title: "卖给企业客户", description: "有销售跟进、合同" },
        ],
      },
      questions: { type: "string", title: "你们最常问的 3 个问题", "x-kumi-widget": "textarea" },
    },
    required: ["business"],
  };
  assert.deepEqual(decisionFormProblems(scope), []);
  assert.match(problems({ ...scope, required: ["business", "questions"] }).join(), /不是选择题/);
});

test("给模型的错误：逐条写问题和改法", () => {
  const text = decisionProblemsText(decisionFormProblems({ ...good, properties: { roas: { type: "string", title: "请定义 ROAS" } } }));
  assert.match(text, /选择题规则/);
  assert.match(text, /1\. 「请定义 ROAS」（roas）不是选择题。改法：/);
});

// ── 端到端：ask_user 在本体构建助手里按规则检查 ──

await setupTestDb("ontology-decisions");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});
const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "dec-model", contextWindow: 16000, maxRetries: 0 }, "k");
const agentOf = (name: string, over: Record<string, unknown> = {}) => created("agent", name, { prompt: "你帮用户搭本体", providerId: provider.id, model: "dec-model", memoryEnabled: false, status: "draft", ...over });
const builder = await agentOf("本体构建", { ontologyCreator: true });
const plain = await agentOf("普通");
const open = { title: "ROAS 怎么算？", form: { type: "object", properties: { roas: { type: "string", title: "请定义 ROAS" } } } };
const choice = { title: "收入口径", form: good };
let script: (i: ScriptInput) => any = () => ({ text: "好" });
model.setScript("dec-model", (i) => script(i));

async function start(agentId: string) {
  const s = await app.request("/sessions", "POST", { agentId });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "帮我定口径" });
  assert.equal(r.status, 201, r.text);
  return r.body.runId as string;
}

test("本体构建助手：开放式提问被退回（工具错误写改法）；没开本体构建的 Agent 照常提问", async () => {
  let seen = "";
  script = (i) => (i.toolResults.length ? ((seen = i.toolResults.at(-1)!.content), { text: "改好再问" }) : { calls: [{ id: "call_open", name: "ask_user", args: open }] });
  const done = await app.waitRun(await start(builder.id));
  assert.equal(done.status, "completed");
  assert.match(seen, /选择题规则/);
  assert.match(seen, /「请定义 ROAS」（roas）不是选择题/);
  assert.ok(!done.actions.some((a: any) => a.kind === "question"), "没有向人提问");

  script = (i) => (i.toolResults.length ? { text: "收到" } : { calls: [{ id: "call_open2", name: "ask_user", args: open }] });
  const run = await app.waitRun(await start(plain.id), (r) => r.status === "awaiting_approval");
  const act = run.actions.find((a: any) => a.kind === "question");
  assert.ok(act, "普通 Agent 的开放题照常问");
  await app.request(`/actions/${act.id}/answer`, "POST", { skipped: true });
  await app.waitRun(run.id);
});

test("合规的选择题照常提问；「先按推荐，之后再看」：值换成推荐值，模型拿到 pending，刷新后的 details 也有", async () => {
  let seen = "";
  script = (i) => (i.toolResults.length ? ((seen = i.toolResults.at(-1)!.content), { text: "好的" }) : { calls: [{ id: "call_choice", name: "ask_user", args: choice }] });
  const runId = await start(builder.id);
  const run = await app.waitRun(runId, (r) => r.status === "awaiting_approval");
  const act = run.actions.find((a: any) => a.kind === "question");
  assert.ok(act);
  const r = await app.request(`/actions/${act.id}/answer`, "POST", { values: { revenue: "gross" }, pending: ["revenue"] });
  assert.equal(r.status, 200, r.text);
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed");
  const content = JSON.parse(seen.replace(/^\s*\[step:[^\]]+\]\s*/, ""));
  assert.deepEqual(content.values, { revenue: "net" });
  assert.deepEqual(content.pending, ["revenue"]);
  const s = await app.request(`/sessions/${done.sessionId}`);
  const msgs = JSON.stringify(s.body);
  assert.match(msgs, /"pending":\["revenue"\]/);
});

test("基准问题的题目：建模术语和字段名被认出来", async () => {
  const { questionJargon } = await import("../shared/ontology/decisions.ts");
  assert.equal(questionJargon("双 11 各渠道 ROAS（平台口径）"), null);
  assert.equal(questionJargon("Weekly spend by platform"), null);
  assert.equal(questionJargon("查 ad_spend_daily 的花费"), "ad_spend_daily");
  assert.equal(questionJargon("订单的主键是什么"), "主键");
});

test("同一题第 2 次被退回：错误里附按当前内容改好的完整表单；推荐写 false、只写 default 的不再退回（走查 8）", async () => {
  const seen: string[] = [];
  const bad = { title: "收入口径", form: { type: "object", properties: { revenue: { type: "string", title: "收入按哪种算？", oneOf: [{ const: "gross", title: "含税" }, { const: "net", title: "不含税" }] } } } };
  script = (i) => {
    if (i.toolResults.length) seen.push(i.toolResults.at(-1)!.content);
    return seen.length < 2 ? { calls: [{ id: `call_bad_${seen.length}`, name: "ask_user", args: bad }] } : { text: "改好再问" };
  };
  const done = await app.waitRun(await start(builder.id));
  assert.equal(done.status, "completed");
  assert.doesNotMatch(seen[0], /被退回不止一次/);
  assert.match(seen[1], /被退回不止一次/);
  assert.match(seen[1], /"x-kumi-accept-recommended":true/);
  assert.match(seen[1], /不要因为提问被退回就自己替用户定口径/);

  // x-kumi-recommended: false + 只写 default：修补后直接问出去
  const loose = { title: "收入口径 2", form: { type: "object", "x-kumi-step": 6, properties: { revenue: { ...revenueField, oneOf: revenueField.oneOf.map((o) => ({ ...o, "x-kumi-recommended": false })) } } } };
  script = (i) => (i.toolResults.length ? { text: "好" } : { calls: [{ id: "call_loose", name: "ask_user", args: loose }] });
  const runId = await start(builder.id);
  const run = await app.waitRun(runId, (r) => r.status === "awaiting_approval");
  const act = run.actions.find((a: any) => a.kind === "question");
  assert.ok(act, "问出去了");
  await app.request(`/actions/${act.id}/answer`, "POST", { skipped: true });
  await app.waitRun(runId);
});
