/**
 * 门槛 A07、A09（设计 docs/superpowers/specs/2026-10-13-reliability-coherence-share-trust-design.md §1.5）：搭本体第 1 步的提问卡。
 *   - A07「一次只问一个问题，能给选项就给」：每张提问卡 ≤ 3 个问题、都有选项（搭建 SKILL 规则）。
 *     查两处：ontology-builder 的 SKILL 写的每批上限；搭建模式里 ask_user 的参数校验（4 题退回、没选项的必填题退回）。
 *   - A09「币种、时区不重复问（模板已定）」：用营销起步模板起步（起步对话框已经定了时区、币种）后，搭公共本体第 1 步不问时区、币种。
 *     查两处：SKILL 里模板这条路第 1 步的说明；搭建模式里 ask_user 出的提问卡不含这两题（去掉或退回都行，只要用户看不到）。
 * Kumi 会话 + 搭建模式（POST /sessions 带 build）+ 脚本化模型 + 假平台（起步要已就绪的平台）。sqlite / pg 都跑。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { startFakePlatforms, FAKE_IDS } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations } from "./helpers/ontology-live.ts";

await setupTestDb("gate-build-questions");
await import("../server/assets/hooks");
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
const { Actions, Memberships, Runs } = await import("../server/db/entities.ts");
const { applyTemplate } = await import("../server/ontology/templates/apply.ts");

const ws = app.workspace;
const owner = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ctx = { workspaceId: ws, userId: owner, role: "owner" as const };

const p = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "gate-build", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(p.status, 201, p.text);

const SKILL = readFileSync(new URL("../server/engine/builtin-skills/ontology-builder/SKILL.md", import.meta.url), "utf8");

// ---------------------------------------------------------------- 题目

const choice = (title: string, opts: [string, string][], extra: Record<string, unknown> = {}) => ({
  type: "string",
  title,
  default: opts[0][0],
  "x-kumi-kind": "scope",
  "x-kumi-reason": "和你说的业务一致",
  oneOf: opts.map(([c, t], i) => ({ const: c, title: t, description: `选「${t}」时按这个范围搭`, ...(i === 0 ? { "x-kumi-recommended": true } : {}) })),
  ...extra,
});
const BUSINESS = choice("你们主要做哪种生意", [["dtc", "自营电商（DTC）"], ["b2b", "企业客户（B2B）"], ["both", "两者都有"]]);
const FOCUS = choice("最想先回答哪类问题", [["spend", "钱花得值不值"], ["growth", "新客从哪来"], ["retention", "老客复购"]]);
const REPORT = choice("能不能上传一份现在的周报", [["yes", "能，马上传"], ["later", "晚点再传"]]);
const CADENCE = choice("多久看一次数", [["weekly", "每周"], ["daily", "每天"], ["monthly", "每月"]]);
const TIMEZONE = choice("报表按哪个时区", [["Asia/Shanghai", "北京时间"], ["UTC", "协调世界时"]]);
const CURRENCY = choice("报表用什么币种", [["CNY", "人民币"], ["USD", "美元"]]);
const form = (props: Record<string, unknown>, required: string[] = []) => ({ type: "object", "x-kumi-step": 1, "x-kumi-accept-recommended": true, properties: props, ...(required.length ? { required } : {}) });

// ---------------------------------------------------------------- 搭建模式里调一次 ask_user

const waitRow = async (runId: string, done: (status: string) => boolean) => {
  for (let n = 0; n < 1500; n++) {
    const row = await repo(Runs).findOneBy({ id: runId });
    if (row && done(row.status)) return row;
    await new Promise((res) => setTimeout(res, 20));
  }
  throw new Error("运行没有到达预期状态");
};

/** 新开一个本体搭建会话，第一轮让 Kumi 用这张表单 ask_user；返回用户看到的提问卡（被退回时为 null）与退回说明 */
async function askOnce(f: unknown): Promise<{ shown: { title: string; form: { properties: Record<string, unknown> } } | null; rejection: string | null }> {
  let rejection: string | null = null;
  model.setScript("gate-build", (i: ScriptInput) => {
    if (!/你是 Kumi/.test(i.system)) return { text: "标题" };
    if (!i.toolResults.length) return { calls: [{ id: "q1", name: "ask_user", args: { title: "先弄清范围", form: f } }] };
    rejection ??= i.toolResults[0].content;
    return { text: "好的。" };
  });
  const s = await app.request("/sessions", "POST", { build: { kind: "ontology" } });
  assert.equal(s.status, 201, s.text);
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "用营销起步模板开始搭本体" });
  assert.equal(r.status, 201, r.text);
  const runId = r.body.runId as string;
  const row = await waitRow(runId, (st) => st !== "running");
  const q = await repo(Actions).findOneBy({ workspaceId: ws, runId, kind: "question" });
  if (!q) {
    assert.equal(row.status, "completed", JSON.stringify(row));
    return { shown: null, rejection };
  }
  // 出卡了：读出用户看到的表单，再跳过让运行结束
  const args = JSON.parse(q.args) as { title: string; form: { properties: Record<string, unknown> } };
  const a = await app.request(`/actions/${q.id}/answer`, "POST", { skipped: true });
  assert.equal(a.status, 200, a.text);
  await waitRow(runId, (st) => !["running", "awaiting_input", "awaiting_approval"].includes(st));
  return { shown: args, rejection: null };
}

// ---------------------------------------------------------------- A07

test("A07：搭建 SKILL 规定每张提问卡最多 3 个问题", { todo: "门槛 A07：ontology-builder SKILL 写的是「每批 ≤ 10 题」，没有 ≤ 3 的规则" }, () => {
  const m = SKILL.match(/每批\s*≤\s*(\d+)\s*题/);
  assert.ok(m, "SKILL 里要写每批最多几题");
  assert.ok(Number(m![1]) <= 3, `SKILL 写的是每批 ≤ ${m![1]} 题`);
});

test("A07：搭建模式里 3 个都有选项的问题能问出去（对照）", async () => {
  const r = await askOnce(form({ business: BUSINESS, focus: FOCUS, report: REPORT }));
  assert.ok(r.shown, `3 题应该能问出去：${r.rejection}`);
  assert.deepEqual(Object.keys(r.shown!.form.properties).sort(), ["business", "focus", "report"]);
});

test("A07：搭建模式里一张提问卡问 4 个问题被退回（ask_user 参数校验），用户看不到这张卡", { todo: "门槛 A07：搭建模式的选择题上限 DECISION_MAX_FIELDS = 10，4 题照样出卡" }, async () => {
  const r = await askOnce(form({ business: BUSINESS, focus: FOCUS, report: REPORT, cadence: CADENCE }));
  assert.equal(r.shown, null, `4 题不该出卡，实际出了：${JSON.stringify(r.shown && Object.keys(r.shown.form.properties))}`);
  assert.match(r.rejection ?? "", /3/, "退回说明要写最多 3 题");
});

test("A07：搭建模式里没有选项的必填问题被退回（都有选项）", async () => {
  const r = await askOnce(form({ business: BUSINESS, goal: { type: "string", title: "你们最想回答什么问题" } }, ["goal"]));
  assert.equal(r.shown, null, "没有选项的必填题不该出卡");
  assert.match(r.rejection ?? "", /不是选择题/);
});

// ---------------------------------------------------------------- A09

await addFakeIntegrations(ctx, fake, ["meta", "shopify"]);
const applied = await applyTemplate(ctx, "dtc", { timezone: "Asia/Shanghai", currency: "CNY", settings: { meta_account_id: FAKE_IDS.metaAccount, meta_account_currency: "CNY" } }, "zh");
assert.ok(applied.included.includes("meta"));

test("A09：搭建 SKILL 里模板这条路的第 1 步不问时区、币种（起步时已定）", { todo: "门槛 A09：SKILL 模板路第 1 步写着「报表币种与时区（只在建公共本体时问）」，公共本体照样问" }, () => {
  const row = SKILL.split("\n").find((l) => /^\|\s*1\s*\|\s*\*\*定范围\*\*/.test(l));
  assert.ok(row, "SKILL 里要有模板路第 1 步（定范围）那一行");
  assert.doesNotMatch(row!, /币种与时区|时区、币种|时区与币种/, row);
});

test("A09：用模板起步（已定时区、币种）后搭公共本体第 1 步，提问卡里没有时区、币种", { todo: "门槛 A09：repairDecisionForm 只在搭场景时去掉时区、币种；公共本体第 1 步照样出这两题" }, async () => {
  const r = await askOnce(form({ business: BUSINESS, timezone: TIMEZONE, currency: CURRENCY }));
  const keys = Object.keys(r.shown?.form.properties ?? {});
  assert.ok(!keys.includes("timezone") && !keys.includes("currency"), `提问卡里还有：${keys.join("、")}`);
});
