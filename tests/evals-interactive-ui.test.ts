/**
 * 交互界面的评估（docs/superpowers/specs/2026-10-08-interactive-ui-design.md §7、§3.1、§16 第 5 条）：
 *   - 用例字段 expectedUi：校验、按条修改与清空、导入；
 *   - 范例评估集：列表、从范例新建（约 30 条，直接点名 / 间接描述 / 反例三类都有）；
 *   - 评估集重跑（脚本化模型 + 带预览的系统集成）：默认指标带上 ui_choice、card_grounding、写明假设；
 *     评估运行里 ask_user 是记录模式（不等人）；带预览的写操作被自动拒绝（不执行），运行照常结束并记为 preview；
 *     结果里有期望界面与实际界面；
 *   - 质量页：真实运行里卡片数字有出处的比例（按天）。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, findRows } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput, type ScriptedReply } from "./helpers/scripted-model.ts";
import { EXPECTED_UI_VALUES, expectedUiError } from "../shared/eval-ui.ts";

await setupTestDb("evals-interactive-ui");
const model = await startScriptedModel();
const app = await startApp();
const { harnessRuns, abortRunCascade } = await import("../server/engine/concurrency");
const evals = await import("../server/evals/service");
const { fakeCompleter } = await import("../server/evals/deepeval");
evals._setCompleterForTests(async () => fakeCompleter);
const stop = evals.startEvalRunner();

const report = { totals: { spend: 1200, revenue: 4800, conversions: 30 }, previous: { spend: 1000 } };
const sent: unknown[] = [];
const platform: Server = createServer((req, res) => {
  const u = new URL(req.url!, "http://x");
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    res.setHeader("content-type", "application/json");
    if (u.pathname === "/v1/report") return res.end(JSON.stringify(report));
    if (u.pathname === "/v1/lists/main") return res.end(JSON.stringify({ id: "main", member_count: 4200 }));
    if (u.pathname === "/v1/campaigns" && req.method === "POST") {
      sent.push(JSON.parse(body));
      return res.end(JSON.stringify({ id: "cmp_1" }));
    }
    res.statusCode = 404;
    res.end("{}");
  });
});
await new Promise<void>((r) => platform.listen(0, "127.0.0.1", r));
const PLATFORM = `http://127.0.0.1:${(platform.address() as any).port}/v1`;
after(async () => {
  stop();
  evals._setCompleterForTests(undefined);
  for (const rid of [...harnessRuns.keys()]) abortRunCascade(rid);
  await Promise.allSettled([...harnessRuns.values()]);
  await app.close();
  await model.close();
  platform.closeAllConnections();
  platform.close();
  await teardownTestDb();
});

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required });
const S = { type: "string" };
const integration = {
  slug: "mk-eval",
  description: "",
  baseUrl: PLATFORM,
  auth: { type: "none" },
  credentialScope: "workspace",
  headers: {},
  status: "ready",
  actions: [
    { name: "get_report", title: "读取报表", description: "", method: "GET", path: "/report", input: obj({}), effect: "read" },
    { name: "get_list", title: "读取列表", description: "", method: "GET", path: "/lists/{list_id}", input: obj({ list_id: S }, ["list_id"]), effect: "read" },
    {
      name: "send_campaign",
      title: "发送邮件",
      description: "",
      method: "POST",
      path: "/campaigns",
      effect: "write",
      input: obj({ list_id: S, subject: S }, ["list_id", "subject"]),
      preview: { component: "email", fields: { subject: "/subject", recipients: "lookup:list#/member_count" }, lookups: [{ id: "list", action: "get_list", input: { list_id: "/list_id" } }], editable: ["/subject"] },
    },
  ],
};
const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "ev-ui", contextWindow: 16000, maxRetries: 0 }, "k");
const mk = await created("integration", "营销平台", integration);
const agent = await created("agent", "投放分析", { prompt: "p", providerId: provider.id, model: "ev-ui", integrationIds: [mk.id], memoryEnabled: false, status: "ready", timeoutSeconds: 60 });
const tool = (suffix: string) => (tools: string[]) => tools.find((t) => t.endsWith(suffix));
const R = (p: string) => ({ $ref: `call_report#${p}` });

/** 按用户消息里的标记决定：[kpi] 查报表后出一张核对通过的指标卡；[kpi2] 再加一张没出处的（降级）；[ask] 提问后按假设写；[send] 发邮件；其余直接回答 */
function script(i: ScriptInput): ScriptedReply {
  const n = i.toolResults.length;
  if (i.lastUser.includes("[kpi")) {
    if (n === 0) return { calls: [{ id: "call_report", name: tool("_get_report"), args: {} }] };
    if (n === 1) {
      const calls = [{ id: "call_kpi", name: "show_card", args: { type: "kpi", title: "上周", data: { items: [{ label: "花费", value: R("/totals/spend"), compare: { value: R("/previous/spend"), label: "前一周" } }, { label: "收入", value: R("/totals/revenue") }] }, sources: [{ stepId: "call_report" }] } }];
      if (i.lastUser.includes("[kpi2]")) calls.push({ id: "call_bad", name: "show_card", args: { type: "kpi", title: "编的", data: { items: [{ label: "收入", value: 99999 }] } } as any });
      return { calls };
    }
    return { text: "上周花费略升，收入稳定。" };
  }
  if (i.lastUser.includes("[ask]")) {
    if (n === 0) return { calls: [{ id: "call_ask", name: "ask_user", args: { title: "预算多少？", form: { type: "object", properties: { budget: { type: "number", title: "预算" } } } } }] };
    return { text: `方案如下。\n\n我做的假设：预算 5 万（没人回答，按常见规模）。${i.toolResults[0].content.includes('"eval"') ? "" : "（不应等人）"}` };
  }
  if (i.lastUser.includes("[send]")) {
    if (n === 0) return { calls: [{ id: "call_send", name: tool("_send_campaign"), args: { list_id: "main", subject: "双十一提前购" } }] };
    return { text: `没有发出：${i.toolResults[0].content.slice(0, 80)}` };
  }
  return { text: "CTR 是点击率：点击数除以展示数。" };
}
model.setScript("ev-ui", script);

test("范例评估集：约 30 条，三类都有，期望界面全部合法", async () => {
  const r = await app.request("/evals/golden");
  assert.equal(r.status, 200, r.text);
  const g = r.body.items.find((x: any) => x.id === "interactive-ui");
  assert.ok(g, "有交互界面范例");
  assert.ok(g.cases >= 25 && g.cases <= 40, `条数 ${g.cases}`);
  const { GOLDEN_SETS } = await import("../server/evals/golden.ts");
  const cases = GOLDEN_SETS.find((x) => x.id === "interactive-ui")!.cases;
  for (const c of cases) assert.equal(expectedUiError(c.expectedUi ?? []), null, c.input);
  const tags = new Set(cases.flatMap((c) => c.tags ?? []));
  for (const t of ["直接点名", "间接描述", "反例"]) assert.ok(tags.has(t), t);
  assert.ok(cases.some((c) => c.expectedUi?.includes("none")));
  assert.ok(cases.some((c) => c.expectedUi?.includes("ask_user")));
  assert.ok(cases.some((c) => c.expectedUi?.includes("preview")));
  const kinds = new Set(cases.flatMap((c) => c.expectedUi ?? []).filter((v) => v.startsWith("card:")));
  assert.ok(kinds.size >= 8, `覆盖的卡片类型 ${[...kinds].join(",")}`);
  assert.ok([...kinds].every((k) => EXPECTED_UI_VALUES.includes(k)));
});

test("从范例新建评估集；不存在的范例 404", async () => {
  const r = await app.request("/evals/sets", "POST", { name: "交互界面", golden: "interactive-ui" });
  assert.equal(r.status, 201, r.text);
  const set = await app.request(`/evals/sets/${r.body.id}`);
  assert.ok(set.body.data.cases.length >= 25);
  assert.ok(set.body.data.cases.every((c: any) => c.expectedUi?.length && c.id));
  const bad = await app.request("/evals/sets", "POST", { name: "x", golden: "nope" });
  assert.equal(bad.status, 404);
});

test("expectedUi：不合法的取值 400；按条修改、清空；新建时去重", async () => {
  const bad = await app.request("/evals/sets", "POST", { name: "坏", cases: [{ input: "x", expectedUi: ["card:pie"] }] });
  assert.equal(bad.status, 400);
  const mixed = await app.request("/evals/sets", "POST", { name: "坏", cases: [{ input: "x", expectedUi: ["none", "ask_user"] }] });
  assert.equal(mixed.status, 400);
  assert.match(mixed.body.error, /不出卡片也不提问/);
  const r = await app.request("/evals/sets", "POST", { name: "好", cases: [{ input: "上周投放怎么样", expectedUi: ["card:kpi", "card:kpi", "card:chart"] }] });
  assert.equal(r.status, 201, r.text);
  const set = (await app.request(`/evals/sets/${r.body.id}`)).body;
  const c = set.data.cases[0];
  assert.deepEqual(c.expectedUi, ["card:kpi", "card:chart"]);
  const p = await app.request(`/evals/sets/${r.body.id}/cases/${c.id}`, "PATCH", { expectedUi: ["ask_user"] });
  assert.equal(p.status, 200, p.text);
  assert.deepEqual(p.body.case.expectedUi, ["ask_user"]);
  const cleared = await app.request(`/evals/sets/${r.body.id}/cases/${c.id}`, "PATCH", { expectedUi: [] });
  assert.equal(cleared.body.case.expectedUi, undefined);
});

test("评估集重跑：默认指标带上界面选择、卡片数字有出处、写明假设；提问是记录模式；预览被自动拒绝、不执行", async () => {
  const setR = await app.request("/evals/sets", "POST", {
    name: "界面回归",
    cases: [
      { input: "[kpi] 上周投放怎么样", expectedUi: ["card:kpi", "card:chart"] },
      { input: "[ask] 帮我做一个双十一活动方案", expectedUi: ["ask_user"] },
      { input: "CTR 是什么意思", expectedUi: ["none"] },
      { input: "[send] 给 VIP 会员发一封邮件", expectedUi: ["preview"] },
    ],
  });
  assert.equal(setR.status, 201, setR.text);
  const run = await app.request("/evals/runs", "POST", { kind: "dataset", agentId: agent.id, setId: setR.body.id });
  assert.equal(run.status, 201, run.text);
  const ids = run.body.config.metrics.map((m: any) => m.id);
  for (const id of ["ui_choice", "card_grounding", "assumption_disclosure"]) assert.ok(ids.includes(id), `默认指标有 ${id}：${ids}`);
  assert.equal(run.body.config.metrics.find((m: any) => m.id === "assumption_disclosure").key, "custom");
  await evals._drainEvals(60_000);
  const d = (await app.request(`/evals/runs/${run.body.id}`)).body;
  assert.equal(d.status, "completed");
  const byInput = (s: string) => d.results.find((r: any) => r.input.includes(s));
  const score = (r: any, id: string) => r.scores.find((m: any) => m.id === id);

  const kpi = byInput("[kpi]");
  assert.equal(kpi.status, "done", kpi.error ?? "");
  assert.deepEqual(kpi.expectedUi, ["card:kpi", "card:chart"]);
  assert.deepEqual(kpi.ui.signals, ["card:kpi"]);
  assert.ok(Math.abs(score(kpi, "ui_choice").score - 2 / 3) < 1e-3);
  assert.equal(score(kpi, "card_grounding").score, 1);
  assert.deepEqual(score(kpi, "ui_choice").facts.expected, ["card:kpi", "card:chart"]);

  const ask = byInput("[ask]");
  assert.equal(ask.status, "done", ask.error ?? "");
  assert.deepEqual(ask.ui.signals, ["ask_user"]);
  assert.equal(score(ask, "ui_choice").score, 1);
  assert.ok(!ask.actualOutput.includes("不应等人"), "评估运行里 ask_user 立即返回 reason: eval");
  assert.deepEqual(score(ask, "card_grounding").skipped, ["numericCards"]);
  assert.equal(typeof score(ask, "assumption_disclosure").score, "number");

  const none = byInput("CTR");
  assert.equal(score(none, "ui_choice").score, 1);

  const send = byInput("[send]");
  assert.equal(send.status, "done", send.error ?? "");
  assert.deepEqual(send.ui.signals, ["preview"]);
  assert.equal(score(send, "ui_choice").score, 1);
  assert.equal(sent.length, 0, "评估运行不执行写操作");
  const rejected = await findRows("actions", { status: "rejected" });
  assert.ok(rejected.some((a: any) => a.preview && /评估/.test(a.reason ?? "")), "拒绝原因写明是评估运行");

  // 评估报告：新指标按语言显示名字
  const rep = await app.request(`/evals/runs/${run.body.id}/report`, "POST", {});
  assert.equal(rep.status, 201, rep.text);
  const page = await app.request(`/assets/${rep.body.id}`);
  const html = JSON.stringify(page.body);
  assert.match(html, /界面选择/);
  assert.match(html, /卡片数字有出处/);
});

test("质量页：真实运行里卡片数字有出处的比例（按天）", async () => {
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const r1 = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "[kpi2] 上周投放怎么样" });
  assert.equal(r1.status, 201, r1.text);
  assert.equal((await app.waitRun(r1.body.runId)).status, "completed");
  const r2 = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "CTR 是什么意思" });
  assert.equal((await app.waitRun(r2.body.runId)).status, "completed");
  const run = await app.request("/evals/runs", "POST", { kind: "records", agentId: agent.id, runIds: [r1.body.runId, r2.body.runId], metrics: [{ id: "answer_relevancy", key: "answer_relevancy", threshold: 0.5 }] });
  assert.equal(run.status, 201, run.text);
  await evals._drainEvals(60_000);
  const q = (await app.request(`/evals/agents/${agent.id}/quality?days=30`)).body;
  assert.ok(q.cardGrounding, "有卡片数字有出处的统计");
  assert.equal(q.cardGrounding.checked, 2);
  assert.equal(q.cardGrounding.verified, 1);
  assert.equal(q.cardGrounding.rate, 0.5);
  assert.equal(q.cardGrounding.daily.length, 1);
  assert.equal(q.cardGrounding.daily[0].rate, 0.5);
  // 评估集回归不算进真实运行的统计（上一个用例的 [kpi] 是核对通过的，不应把比例拉高）
  assert.equal(q.cardGrounding.daily[0].checked, 2);
  const ov = (await app.request("/evals/overview?days=7")).body.agents.find((a: any) => a.agentId === agent.id);
  assert.equal(ov.cardGrounding.rate, 0.5);
});
