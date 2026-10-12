// 本体构建助手的只读工具（计划 M2-4）：脚本化模型端到端，三库都跑。
// 构建会话：记进度 → 盘点（缺 Meta：交接给集成构建）→ load_skill integration-creator → save_integration 按标准读动作建（确认）
// → 用户连接、发布（这里用 API 代替）→ 回到本体：盘点确认已就绪 → 取样画像（画像写进草稿、只有统计）→ 试算 → 对账 → 读草稿看进度。
// 另外：开关关掉后不再编译、运行中关掉拒绝执行；只读 / 免确认 / 幂等的登记；暂定项与对账进检查卡和发布门槛。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { startFakePlatforms, seedDouble11 } from "./helpers/fake-ad-platforms.ts";
import { dtcCore, DTC_SETTINGS } from "./helpers/ontology-live.ts";

await setupTestDb("ontology-builder-tools");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const fake = await startFakePlatforms();
seedDouble11(fake);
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
const { saveDraft, getOntology, patchOntology } = await import("../server/ontology/defs.ts");
const { setCredential } = await import("../server/integrations/credentials.ts");
const { ONTOLOGY_BUILDER_TOOLS } = await import("../server/ontology/builder-tools.ts");

const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" });
const owner = { workspaceId: ws, userId: ownerRow!.userId, role: "owner" as const };

// 公共本体的草稿：DTC 公共本体（还没发布）+ 设置
const core = await getOntology(owner, "core");
await saveDraft(owner, "core", { definition: dtcCore(), expectedDraftHash: core.data.draftHash });
await patchOntology(owner, "core", { settings: { values: DTC_SETTINGS, timezone: "Asia/Shanghai", currency: "CNY" } as never });

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "build-model", contextWindow: 64000, maxRetries: 0 }, "k");
// 本体构建助手（ensureOntologyAssistant 建的那个），换成脚本模型
const { agentId } = (await app.request("/ontology/assistant", "POST", {})).body;
const assistant = (await app.request(`/resources/${agentId}`)).body;
assert.equal((await app.request(`/resources/${agentId}`, "PUT", { kind: "agent", name: assistant.name, data: { ...assistant.data, providerId: provider.id, model: "build-model" } })).status, 200);

let script: (i: ScriptInput) => any = () => ({ text: "好" });
model.setScript("build-model", (i) => script(i));
const jsonOf = (content: string) => JSON.parse(content.replace(/^\s*\[step:[^\]]+\]\s*/, "").replace(/^[^{]*/, ""));
const metaDef = (() => {
  const { status: _s, ...data } = fake.integrations().meta.data as Record<string, unknown>;
  return data;
})();

const connectQuestion = {
  title: "接上 Meta",
  form: {
    type: "object",
    "x-kumi-accept-recommended": true,
    "x-kumi-step": 1,
    properties: {
      connected: {
        type: "string",
        title: "Meta 广告账号连好了吗？",
        "x-kumi-reason": "连好后我接着取样",
        default: "done",
        oneOf: [
          { const: "done", title: "已经连好", description: "回到本体构建继续", "x-kumi-recommended": true },
          { const: "later", title: "稍后再连", description: "先用别的平台往下走" },
        ],
      },
    },
    required: ["connected"],
  },
};

test("构建会话：盘点缺 Meta → 同一个对话里用集成构建按标准读动作接通 → 回到本体：盘点、取样画像、试算、对账、进度", async () => {
  const seen: Record<string, any> = {};
  let tools: string[] = [];
  script = (i) => {
    const n = i.toolResults.length;
    const last = n ? i.toolResults[n - 1].content : "";
    if (n === 0) {
      tools = i.tools;
      return { calls: [{ id: "c_prog", name: "update_build_progress", args: { step: 2, decisions: [{ id: "business", title: "业务形态", choice: "DTC 电商", recommended: "DTC 电商" }, { id: "revenue_basis", title: "收入按哪种口径算", recommended: "不含税不含运费" }] } }] };
    }
    if (n === 1) {
      seen.progress = jsonOf(last);
      return { calls: [{ id: "c_list1", name: "list_sources", args: {} }] };
    }
    if (n === 2) {
      seen.list1 = jsonOf(last);
      return { calls: [{ id: "c_skill", name: "load_skill", args: { name: "integration-creator" } }] };
    }
    if (n === 3) {
      seen.skill = last;
      return { calls: [{ id: "c_save", name: "save_integration", args: { name: "Meta 广告", ...metaDef } }] };
    }
    if (n === 4) {
      seen.saved = jsonOf(last);
      return { calls: [{ id: "c_ask", name: "ask_user", args: connectQuestion }] };
    }
    if (n === 5) return { calls: [{ id: "c_list2", name: "list_sources", args: {} }] };
    if (n === 6) {
      seen.list2 = jsonOf(last);
      return { calls: [{ id: "c_sample", name: "sample_source", args: { integration: "meta-ads", action: "get_insights", type: "ad_spend_daily", range: { from: "2026-11-01", to: "2026-11-11" } } }] };
    }
    if (n === 7) {
      seen.sample = jsonOf(last);
      return { calls: [{ id: "c_prev", name: "preview_metric", args: { metric: "spend", period: { from: "2026-11-01", to: "2026-11-11" } } }] };
    }
    if (n === 8) {
      seen.preview = jsonOf(last);
      return { calls: [{ id: "c_rec", name: "reconcile_totals", args: { platforms: ["meta"], period: { from: "2026-11-01", to: "2026-11-11" } } }] };
    }
    if (n === 9) {
      seen.reconcile = jsonOf(last);
      return { calls: [{ id: "c_get", name: "get_ontology", args: {} }] };
    }
    seen.get = jsonOf(last);
    return { text: "Meta 已接通，花费和平台对得上。" };
  };
  const s = await app.request("/sessions", "POST", { agentId });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "我们投 Meta 广告，帮我搭本体" });
  assert.equal(r.status, 201, r.text);
  const runId = r.body.runId as string;

  // save_integration 要确认
  let run = await app.waitRun(runId, (x) => x.status === "awaiting_approval" || !["running"].includes(x.status));
  assert.equal(run.status, "awaiting_approval", run.error);
  for (const t of ONTOLOGY_BUILDER_TOOLS) assert.ok(tools.includes(t), `有 ${t}`);
  for (const t of ["save_integration", "get_integration", "test_integration", "load_skill", "run_ontology_checks", "save_benchmark_questions"]) assert.ok(tools.includes(t), `有 ${t}`);
  for (const t of ["publish_ontology", "grant_consent"]) assert.ok(!tools.includes(t), `没有 ${t}`);
  // 进度：第 2 步 · 盘点 · 已决定 1 / 约 2
  assert.equal(seen.progress.line, "第 2 步 · 盘点 · 已决定 1 / 约 2");
  // 页头按界面语言渲染：工具结果带结构化进度（步骤号、步骤键、已决定、预计、暂定）
  assert.deepEqual(seen.progress.progress, { step: 2, stepKey: "build-step::盘点", decided: 1, total: 2, pending: 0 });
  assert.deepEqual(seen.progress.pendingTitles, []);
  // 盘点：Meta 缺集成，交接做法是 load_skill integration-creator、按标准读动作建
  const meta1 = seen.list1.platforms.find((p: any) => p.platform === "meta");
  assert.equal(meta1.ready, false);
  assert.equal(meta1.problems[0].code, "integration_missing");
  assert.equal(meta1.problems[0].next.kind, "build_integration");
  assert.match(meta1.problems[0].handoff, /load_skill integration-creator/);
  assert.match(meta1.problems[0].handoff, /get_insights、list_ad_accounts、list_campaigns/);
  assert.match(seen.skill, /本体标准读动作/, "集成构建技能在同一个对话里加载");
  const save = run.actions.find((a: any) => a.toolName === "save_integration" || a.tool === "save_integration") ?? run.actions[0];
  assert.equal((await app.request(`/actions/${save.id}/decision`, "POST", { approved: true })).status, 200);

  // 用户在集成页面连接账号、发布（这里用 API 代替）；然后回答提问卡
  run = await app.waitRun(runId, (x) => (x.status === "awaiting_approval" && x.actions?.some((a: any) => a.kind === "question")) || !["running", "awaiting_approval"].includes(x.status));
  assert.equal(run.status, "awaiting_approval", run.error + JSON.stringify(seen.saved));
  const integrationId = seen.saved.id as string;
  assert.ok(integrationId, JSON.stringify(seen.saved));
  await setCredential(owner, integrationId, "workspace", JSON.parse(fake.integrations().meta.secret));
  const integ = (await app.request(`/resources/${integrationId}`)).body;
  const pub = await app.request(`/resources/${integrationId}`, "PUT", { kind: "integration", name: integ.name, data: { ...integ.data, status: "ready" } });
  assert.equal(pub.status, 200, pub.text);
  const q = run.actions.find((a: any) => a.kind === "question");
  assert.ok(q, "提问卡");
  assert.equal((await app.request(`/actions/${q.id}/answer`, "POST", { values: { connected: "done" } })).status, 200);

  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  // 回到本体：Meta 已就绪
  const meta2 = seen.list2.platforms.find((p: any) => p.platform === "meta");
  assert.equal(meta2.ready, true, JSON.stringify(meta2.problems));
  assert.equal(meta2.integration.id, integrationId);
  // 取样：按类型的来源映射画像，样本行打码只在会话里，画像写进草稿
  assert.equal(seen.sample.count > 0, true);
  assert.equal(seen.sample.profileSaved, "meta-ads:get_insights");
  assert.ok(seen.sample.fields.some((f: any) => f.field === "spend"), JSON.stringify(seen.sample.fields.map((f: any) => f.field)));
  const draft = (await getOntology(owner, "core")).data.draft;
  const stored = JSON.stringify(draft.profiles);
  assert.ok(draft.profiles?.["meta-ads:get_insights"], "画像存进草稿");
  assert.doesNotMatch(stored, /双11|日常拉新|238500000/, "草稿里只有统计，没有样本原值");
  // 试算：Meta 的花费（Google 没接：只含 Meta）
  assert.equal(seen.preview.total.value, 14960);
  // 对账：Meta 花费在 ±1% 内，结果记进草稿
  assert.equal(seen.reconcile.allWithin, true, JSON.stringify(seen.reconcile));
  assert.match(seen.reconcile.line, /都在容差内/);
  assert.ok((draft.build as any).reconcile, "对账结果记进草稿 build.reconcile");
  // 读草稿：进度与对账都在
  assert.equal(seen.get.build.step, 2);
  assert.equal(seen.get.build.line, "第 2 步 · 盘点 · 已决定 1 / 约 2");
  assert.deepEqual(Object.keys(seen.get.build)[0], "progress", "结构化进度放在 build 最前面（结果太长被截断时页头也读得到）");
  assert.deepEqual(seen.get.build.progress, { step: 2, stepKey: "build-step::盘点", decided: 1, total: 2, pending: 0 });
  assert.ok(seen.get.reconcile);
  assert.ok(Array.isArray(seen.get.needsDescription));
  assert.ok(seen.get.definition.types.length > 0);
});

test("暂定项与对账进检查卡；对账超出容差时公共本体发布被拦", async () => {
  const { ontologyChecks } = await import("../server/ontology/checks.ts");
  const { writeBuildMeta } = await import("../server/ontology/builder-tools.ts");
  const { publishCheck } = await import("../server/ontology/publish.ts");
  await writeBuildMeta(owner, "core", (d) => ({
    build: { ...(d.build as any), step: 6, decisions: [{ id: "revenue_basis", title: "收入按哪种口径算", choice: "不含税不含运费", recommended: "不含税不含运费", pending: true }, { id: "refunds", title: "退款怎么算", choice: "扣除" }] },
  }));
  let chk = await ontologyChecks(owner, "core");
  const pending = chk.items.find((x) => x.id === "pending");
  assert.equal(pending?.text, "还有 1 项按推荐暂定，之后再看");
  assert.match(pending!.detail!, /收入按哪种口径算/);
  const rec = chk.items.find((x) => x.id === "reconcile");
  assert.match(rec!.text, /都在容差内/);
  assert.equal(rec!.severity, "low");

  // 对账超出容差（模拟记下的结果）：检查卡标红、发布被拦
  const cur = (await getOntology(owner, "core")).data;
  await writeBuildMeta(owner, "core", (d) => ({
    build: { ...(d.build as any), reconcile: { at: Date.now(), draftHash: cur.draftHash, period: { from: "2026-11-01", to: "2026-11-11" }, allWithin: false, results: [{ measure: "spend", title: "花费", platform: "Meta", diffPct: 0.05, within: false, tolerance: 0.01 }] } },
  }));
  chk = await ontologyChecks(owner, "core");
  const bad = chk.items.find((x) => x.id === "reconcile")!;
  assert.equal(bad.severity, "high");
  assert.match(bad.text, /花费（Meta）差 5%/);
  assert.match(bad.detail!, /不能发布/);
  const pc = await publishCheck(owner, (await getOntology(owner, "core")).id);
  assert.ok(pc.problems.some((p: any) => p.code === "reconcile_out"), JSON.stringify(pc.problems.map((p: any) => p.code)));
});

test("只读登记：全部免确认、幂等、只读；没开本体构建不编译；运行中关掉开关拒绝执行", async () => {
  const { compileTools, toolNeedsApproval, toolIsIdempotent } = await import("../server/engine/tools.ts");
  const { insertRow } = await import("./helpers/db.ts");
  const { now } = await import("../server/store");
  const tcOf = async (agent: string) => {
    const sessionId = "sess_bt_" + Math.random().toString(36).slice(2, 8);
    await insertRow("sessions", { id: sessionId, workspaceId: ws, agentId: agent, name: "s", createdAt: now(), updatedAt: now() });
    return { ctx: { ...owner, trusted: true }, agentId: agent, runId: "", sessionId, skills: [], activated: new Map(), labels: new Map(), approvalPolicy: new Map(), idempotent: new Map(), depth: 0, chain: [agent], mcpServers: [] } as any;
  };
  const tc = await tcOf(agentId);
  const tools = Object.fromEntries((await compileTools(tc)).map((t) => [t.name, t] as const));
  for (const name of ONTOLOGY_BUILDER_TOOLS) {
    assert.ok(tools[name], name);
    assert.equal(await toolNeedsApproval(tc, name, {}), false, `${name} 免确认`);
    assert.equal(toolIsIdempotent(tc, name), true, `${name} 幂等`);
    assert.ok(tc.readOnly?.has(name), `${name} 只读`);
    assert.ok(tc.labels.get(name), `${name} 有步骤名`);
  }
  const plain = await created("agent", "普通", { prompt: "p", providerId: provider.id, model: "build-model", memoryEnabled: false, status: "draft" });
  const plainTools = (await compileTools(await tcOf(plain.id))).map((t) => t.name);
  for (const name of ONTOLOGY_BUILDER_TOOLS) assert.ok(!plainTools.includes(name), `普通 Agent 没有 ${name}`);

  const cur = (await app.request(`/resources/${agentId}`)).body;
  await app.request(`/resources/${agentId}`, "PUT", { kind: "agent", name: cur.name, data: { ...cur.data, ontologyCreator: false } });
  const { BACKGROUND_CONTEXT } = await import("../server/engine/agent-types.ts");
  const inv = { invocationId: "inv", operationId: "op", turnId: "turn", getMemo: async () => undefined, setMemo: async () => {} };
  await assert.rejects((tools.get_ontology as any).execute("x", {}, () => {}, tc, inv, BACKGROUND_CONTEXT), /关了本体构建/);
  const off = (await compileTools(await tcOf(agentId))).map((t) => t.name);
  assert.ok(!off.includes("get_ontology"), "关掉后不再编译");
  // 再打开：ensureOntologyAssistant 补回来
  await app.request("/ontology/assistant", "POST", {});
  assert.equal((await app.request(`/resources/${agentId}`)).body.data.ontologyCreator, true);
});

test("纯函数：进度一句话、合并决定、暂定项；缺业务说明的条目（含属性）", async () => {
  const { buildStateOf, mergeBuildState, progressLine, pendingLine, undescribed } = await import("../shared/ontology/build/progress.ts");
  const s1 = mergeBuildState(null, { step: 6, decisions: Array.from({ length: 22 }, (_, i) => ({ id: "d" + i, title: "题 " + i, ...(i < 12 ? { choice: "a" } : {}) })) }, { at: 1 });
  assert.equal(progressLine(s1), "第 6 步 · 口径 · 已决定 12 / 约 22");
  assert.equal(progressLine(s1, "en"), "Step 6 · Definitions · 12 of about 22 decided");
  const s2 = mergeBuildState(s1, { step: 7, decisions: [{ id: "d0", title: "题 0", choice: "b", pending: true }] }, { at: 2 });
  assert.equal(s2.decisions.length, 22, "按 id 覆盖");
  assert.equal(s2.decisions[0].choice, "b");
  assert.equal(pendingLine(s2), "还有 1 项按推荐暂定，之后再看");
  const s3 = mergeBuildState(s2, { step: 7, decisions: [{ id: "d0", title: "题 0", choice: "b" }] }, { at: 3 });
  assert.equal(pendingLine(s3), null, "重新答了就不再暂定");
  assert.equal(buildStateOf({ step: 99 }), null);
  assert.equal(progressLine(mergeBuildState(null, { step: 1 }, { at: 1 })), "第 1 步 · 定范围");
  const def = dtcCore();
  const items = undescribed(def);
  assert.ok(items.some((x) => x.kind === "property"), "属性也要有说明");
  const described = undescribed({ types: [{ name: "x", title: "X", description: "一个东西", properties: [{ name: "a", title: "A", type: "text", description: "说明" }] } as any], links: [], metrics: [], constraints: [] });
  assert.deepEqual(described, []);
});

test("已有的构建助手补上新的内置开场问题：只补缺的内置那几条，用户改过、加过、删过的不动（M2-12）", async () => {
  const { Workspaces } = await import("../server/db/entities.ts");
  const { SCRATCH_STARTER } = await import("../server/ontology/assistant.ts");
  const { translate } = await import("../shared/i18n/index.ts");
  const starters = async () => (await app.request(`/resources/${agentId}`)).body.data.starters as string[];
  const setStarters = async (list: string[]) => {
    const cur = (await app.request(`/resources/${agentId}`)).body;
    assert.equal((await app.request(`/resources/${agentId}`, "PUT", { kind: "agent", name: cur.name, data: { ...cur.data, starters: list } })).status, 200);
  };
  // 模拟 M2-11 之前建的助手：只有三条开场问题，工作空间设置里也没有「给过哪些内置开场问题」的记录
  const wsRow = await repo(Workspaces).findOneBy({ id: ws });
  const settings = JSON.parse(wsRow!.settings || "{}");
  await repo(Workspaces).update({ id: ws }, { settings: JSON.stringify({ ...settings, ontologyBuilder: { agentId } }) });
  const old = ["用营销起步模板（DTC 电商）搭建本体", "我们投 Meta 和 Google 广告，店铺在 Shopify，帮我搭本体", "检查本体还缺什么，能不能发布"];
  await setStarters(old);
  assert.equal((await app.request("/ontology/assistant", "POST", {})).body.agentId, agentId);
  assert.deepEqual(await starters(), [old[0], old[1], SCRATCH_STARTER, old[2]], "补在内置顺序里该在的位置");
  // 再调一次不重复
  await app.request("/ontology/assistant", "POST", {});
  assert.deepEqual(await starters(), [old[0], old[1], SCRATCH_STARTER, old[2]]);

  // 用户删掉一条内置的、改了一条、加了一条自己的：都不动，删掉的不补回来
  const mine = ["用营销起步模板搭本体（我们是 DTC）", SCRATCH_STARTER, "帮我看看达人数据"];
  await setStarters(mine);
  await app.request("/ontology/assistant", "POST", {});
  assert.deepEqual(await starters(), mine);

  // 英文界面建的助手：已有英文的那条就算有，不再补中文的
  const en = [translate("en", old[0]), translate("en", old[1]), translate("en", SCRATCH_STARTER)];
  await repo(Workspaces).update({ id: ws }, { settings: JSON.stringify({ ...settings, ontologyBuilder: { agentId } }) });
  await setStarters(en);
  await app.request("/ontology/assistant", "POST", {});
  assert.deepEqual(await starters(), [...en, "检查本体还缺什么，能不能发布"], "缺的按调用者的语言补（测试请求是中文）");

  // 已满 4 条（用户自己的）：不挤掉用户的
  const full = ["a 问题", "b 问题", "c 问题", "d 问题"];
  await repo(Workspaces).update({ id: ws }, { settings: JSON.stringify({ ...settings, ontologyBuilder: { agentId } }) });
  await setStarters(full);
  await app.request("/ontology/assistant", "POST", {});
  assert.deepEqual(await starters(), full);
});
