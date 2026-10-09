/**
 * 起草推荐能力的规则（第四轮真实模型走查后，docs/superpowers/specs/2026-10-09-agent-create-design.md §3.5），模型是脚本化的：
 *   - 默认只推荐只读能力：有写操作的系统集成、创建技能、其他 Agent 在描述没提到对应需要时挪进「可以再加」（optional），不丢；
 *     描述里写了「写进表格」才选上；
 *   - 产出资产、长期记忆不默认开，模型推荐了才开；交互卡片照旧默认开；
 *   - 指令与能力一致：提到没选的能力、被挪进「可以再加」的能力、没接入的系统 → 带原因重试；
 *   - 绝对说法（「所有数字都用 X 核算」）→ 带原因重试；最后一次仍不合格照收；
 *   - 提示词写明只读优先、[writes] 标记与「需要时调用，拿到结果后直接给答案」。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";
import { startApp, startScriptedModel, stripReminder, type ScriptInput } from "./helpers/scripted-model.ts";

await setupTestDb("agent-draft-capabilities");
const model = await startScriptedModel();
const app = await startApp();
const { resetDraftLimits, requestedNeeds, normalizeSubmission, buildCatalog, DRAFT_TOOL, MAX_ATTEMPTS } = await import("../server/engine/agent-draft.ts");
const { allowedCapabilities } = await import("../shared/agent-draft.ts");
after(async () => {
  await app.close();
  await model.close();
  await teardownTestDb();
});

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const action = (name: string, effect: "read" | "write") => ({
  name,
  title: name,
  description: "",
  method: effect === "read" ? "GET" : "POST",
  path: `/${name}`,
  input: { type: "object", properties: {} },
  effect,
});
const integration = (slug: string, actions: unknown[]) => ({ slug, description: `${slug} 的数据`, baseUrl: "http://127.0.0.1:9/v1", auth: { type: "none" }, credentialScope: "workspace", headers: {}, actions, status: "ready" });

const provider = await created("provider", "起草模型", { protocol: "openai", baseUrl: model.base, model: "caps-model", contextWindow: 64000, maxRetries: 0 }, "sk-test");
const calculator = await created("tool", "指标计算器", { description: "算转化率、变化率", type: "builtin", builtin: "calculator", url: "", method: "POST", schema: { type: "object", properties: {} }, headers: {}, approval: false, enabled: true });
// 只读的 GA 与能写的 Sheets（有一个写操作就算会写）
const ga = await created("integration", "Google Analytics", integration("ga", [action("get_report", "read")]));
const sheets = await created("integration", "Google Sheets", integration("sheets", [action("read_rows", "read"), action("append_rows", "write")]));
const helper = await created("agent", "落地页诊断", { prompt: "你负责诊断落地页的转化问题。", providerId: provider.id, description: "定位转化下降的页面和环节" });
assert.equal((await app.request(`/agents/${helper.id}/publish`, "POST", {})).status, 200);

type Submission = Record<string, unknown>;
const INSTRUCTIONS =
  "你负责帮市场团队策划营销活动。\n先问清活动目标、目标人群、预算和时间；信息不全时用表单一次问完。\n需要时调用指标计算器算转化率和预算拆分，拿到结果后直接给答案。\n方案要包含：活动主题、时间线、渠道组合、预算拆分。\n数据和假设分开写；拿不到的数据直说，不编。";
const base = (o: Submission = {}): Submission => ({
  name: "活动策划助手",
  description: "根据目标和预算产出活动方案",
  instructions: INSTRUCTIONS,
  emoji: "📣",
  color: "blue",
  capabilities: [],
  starters: ["帮我策划双 11 大促"],
  interactiveCards: true,
  suggestions: [],
  ...o,
});
const call = (args: unknown) => ({ calls: [{ id: `call_${Math.random().toString(36).slice(2, 8)}`, name: DRAFT_TOOL, args }] });
let replies: ((i: ScriptInput) => any)[] = [];
const seen: ScriptInput[] = [];
model.setScript("caps-model", (i) => {
  seen.push(i);
  return (replies.shift() ?? (() => call(base())))(i);
});
const draft = (description: string) => app.request("/agents/draft", "POST", { description });
const handleOf = (system: string, name: string) => new RegExp(`([A-Z]\\d+) ${name}`).exec(system)?.[1];
/** 先跑一次拿到目录编号（编号按最近更新排，测试里不写死） */
const handles = async () => {
  resetDraftLimits();
  seen.length = 0;
  replies = [];
  await draft("帮我策划营销活动");
  const sys = seen[0].system;
  return {
    calc: handleOf(sys, "指标计算器")!,
    ga: handleOf(sys, "Google Analytics")!,
    sheets: handleOf(sys, "Google Sheets")!,
    helper: handleOf(sys, "落地页诊断")!,
    artifact: handleOf(sys, "产出资产")!,
    memory: handleOf(sys, "长期记忆")!,
    skillCreator: handleOf(sys, "创建技能")!,
    sys,
  };
};
const H = await handles();

test("目录：会写的标 [writes]（能写的集成、其他 Agent、创建技能），只读的不标；提示词写明只读优先与工具用法", () => {
  assert.match(H.sys, new RegExp(`${H.sheets} Google Sheets \\[writes\\]`));
  assert.match(H.sys, new RegExp(`${H.ga} Google Analytics —`), "只读集成不标");
  assert.match(H.sys, new RegExp(`${H.helper} 落地页诊断 \\[writes\\]`));
  assert.match(H.sys, new RegExp(`${H.skillCreator} 创建技能 \\[writes\\]`));
  assert.match(H.sys, new RegExp(`${H.calc} 指标计算器 —`));
  assert.ok(H.artifact && H.memory, "产出资产、长期记忆进目录，由模型按场景推荐");
  assert.match(H.sys, /Read-only by default/);
  assert.match(H.sys, /once you have the result, give the answer directly/);
  assert.match(H.sys, /Every step in the instructions must be doable/);
});

test("描述没提到写：能写的 Sheets、创建技能、其他 Agent 挪进「可以再加」；只读的 GA、计算器照选；产出资产、长期记忆按推荐开", async () => {
  resetDraftLimits();
  seen.length = 0;
  replies = [
    () =>
      call(
        base({
          capabilities: [
            { handle: H.calc, reason: "算预算" },
            { handle: H.ga, reason: "看历史转化" },
            { handle: H.sheets, reason: "把预算表写进表格" },
            { handle: H.skillCreator, reason: "沉淀做法" },
            { handle: H.helper, reason: "诊断落地页" },
            { handle: H.memory, reason: "记住品牌背景" },
          ],
        }),
      ),
  ];
  const r = await draft("帮我策划营销活动：先问清目标、人群、预算和时间，再给出主题、时间线、渠道组合和预算拆分，预算拆分做成表格。");
  assert.equal(r.status, 200, r.text);
  const d = r.body.draft;
  assert.deepEqual(d.capabilities, [
    { kind: "tool", id: calculator.id },
    { kind: "integration", id: ga.id },
    { kind: "builtin", id: "memoryEnabled" },
    { kind: "builtin", id: "interactiveUi" },
  ]);
  assert.deepEqual(d.optional, [
    { kind: "integration", id: sheets.id },
    { kind: "builtin", id: "skillCreator" },
    { kind: "agent", id: helper.id },
  ]);
  assert.equal(d.reasons[`integration:${sheets.id}`], "把预算表写进表格", "挪进「可以再加」的也带理由");
  assert.equal(r.body.dropped, 0, "挪走不算丢弃");
  assert.equal(d.capabilities.some((c: any) => c.id === "artifactEnabled"), false, "产出资产没推荐就不开");
  assert.equal(seen.length, 1);
});

test("描述里写了「写进表格」「交给落地页诊断」：Sheets、其他 Agent 选上；没提沉淀技能，创建技能仍在「可以再加」", async () => {
  resetDraftLimits();
  replies = [
    () =>
      call(
        base({
          instructions: INSTRUCTIONS + "\n方案定稿后把预算表写进 Google Sheets；落地页的问题交给落地页诊断。",
          capabilities: [
            { handle: H.sheets, reason: "写预算表" },
            { handle: H.skillCreator, reason: "沉淀做法" },
            { handle: H.helper, reason: "诊断落地页" },
            { handle: H.calc, reason: "算预算" },
          ],
        }),
      ),
  ];
  const r = await draft("帮我策划营销活动，预算拆分写进 Google Sheets，落地页的问题交给落地页诊断。");
  assert.equal(r.status, 200, r.text);
  const keys = r.body.draft.capabilities.map((c: any) => `${c.kind}:${c.id}`);
  assert.ok(keys.includes(`integration:${sheets.id}`));
  assert.ok(keys.includes(`agent:${helper.id}`));
  assert.deepEqual(r.body.draft.optional, [{ kind: "builtin", id: "skillCreator" }]);
});

test("指令提到了被挪进「可以再加」的 Sheets：带原因重试，第二次去掉那一步就通过", async () => {
  resetDraftLimits();
  seen.length = 0;
  replies = [
    () => call(base({ instructions: INSTRUCTIONS + "\n最后把预算拆分写进 Google Sheets。", capabilities: [{ handle: H.sheets, reason: "写表" }, { handle: H.calc, reason: "算" }] })),
    () => call(base({ capabilities: [{ handle: H.calc, reason: "算" }] })),
  ];
  const r = await draft("帮我策划营销活动，预算拆分做成表格");
  assert.equal(r.status, 200, r.text);
  assert.equal(seen.length, 2);
  const retry = stripReminder(seen[1].lastUser);
  assert.match(retry, /rejected/);
  assert.match(retry, /"Google Sheets" writes to an outside system/);
  assert.equal(r.body.draft.prompt.includes("Google Sheets"), false);
});

test("指令提到没选的能力（GA）或没接入的系统（建议里的 Meta Ads）：带原因重试", async () => {
  resetDraftLimits();
  seen.length = 0;
  replies = [
    () => call(base({ instructions: INSTRUCTIONS + "\n用 Google Analytics 取各渠道花费。", capabilities: [{ handle: H.calc, reason: "算" }] })),
    () =>
      call(
        base({
          instructions: INSTRUCTIONS + "\n从 Meta Ads 拉投放消耗校准预算。",
          capabilities: [{ handle: H.calc, reason: "算" }],
          suggestions: [{ name: "Meta Ads", reason: "读真实消耗" }],
        }),
      ),
    () => call(base({ capabilities: [{ handle: H.calc, reason: "算" }], suggestions: [{ name: "Meta Ads", reason: "读真实消耗" }] })),
  ];
  const r = await draft("帮我策划营销活动");
  assert.equal(r.status, 200, r.text);
  assert.equal(seen.length, 3);
  assert.match(stripReminder(seen[1].lastUser), /"Google Analytics" is not among the picked capabilities/);
  assert.match(stripReminder(seen[2].lastUser), /"Meta Ads" is not connected/);
  assert.deepEqual(r.body.suggestions, [{ name: "Meta Ads", reason: "读真实消耗" }], "建议照留（卡片上「建议连接」）");
});

test("绝对说法「所有数字都用指标计算器核算」：带原因重试；三次都这样，最后一次照收", async () => {
  resetDraftLimits();
  seen.length = 0;
  const bad = () => call(base({ instructions: INSTRUCTIONS + "\n所有数字都用指标计算器核算。", capabilities: [{ handle: H.calc, reason: "算" }] }));
  replies = [bad, () => call(base({ capabilities: [{ handle: H.calc, reason: "算" }] }))];
  const ok = await draft("帮我策划营销活动");
  assert.equal(ok.status, 200, ok.text);
  assert.equal(seen.length, 2);
  assert.match(stripReminder(seen[1].lastUser), /absolute rule \("所有数字都/);
  assert.match(stripReminder(seen[1].lastUser), /give the answer directly/);

  seen.length = 0;
  replies = [bad, bad, bad];
  const last = await draft("帮我策划营销活动");
  assert.equal(last.status, 200, "最后一次只查硬性规则：措辞问题照收，卡片上可以改");
  assert.equal(seen.length, MAX_ATTEMPTS);
  assert.match(last.body.draft.prompt, /所有数字都用指标计算器核算/);
});

test("requestedNeeds：三语的写入 / 技能 / 集成 / 交给别人；「做成表格」不算写", () => {
  assert.equal(requestedNeeds("预算拆分做成表格").write, false);
  assert.equal(requestedNeeds("把结果写进表格").write, true);
  assert.equal(requestedNeeds("方案发到 Notion").write, true);
  assert.equal(requestedNeeds("Plan a campaign and make a budget table").write, false);
  assert.equal(requestedNeeds("post the summary to Slack").write, true);
  assert.equal(requestedNeeds("結果をスプレッドシートに書き込んで").write, true);
  assert.equal(requestedNeeds("把这套做法沉淀成技能").skill, true);
  assert.equal(requestedNeeds("帮我对接一个新系统的 API").integration, true);
  assert.equal(requestedNeeds("落地页问题交给诊断助手").delegate, true);
  assert.deepEqual(requestedNeeds("帮我写周报"), { write: false, skill: false, integration: false, delegate: false });
});

test("normalizeSubmission（纯函数）：英文绝对说法也拦；strict: false 不查一致性", () => {
  const catalog = buildCatalog(allowedCapabilities([{ id: "tool_1", kind: "tool", name: "Metric calculator", data: { enabled: true, description: "" } }]), "en");
  const sub = {
    name: "Campaign planner",
    instructions: "You plan campaigns.\nAll numbers must be calculated with Metric calculator.\nKeep data separate from assumptions and say so when data is missing.",
    capabilities: [{ handle: "T1", reason: "math" }],
  };
  assert.throws(() => normalizeSubmission(sub, catalog, "en"), /absolute rule/);
  assert.equal(normalizeSubmission(sub, catalog, "en", { strict: false }).draft.name, "Campaign planner");
});
