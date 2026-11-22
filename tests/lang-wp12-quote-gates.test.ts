// WP12 服务端闸改原话引证（语言无关设计 3.1「userQuote 匹配」）：
// - 搭建里建自动化 / 规则（#17）：不再按「发给 / 提醒 / send」认用户要没要，模型在 userQuote 里照抄用户的原话，服务端核对；
//   西语「Envíame cada lunes el informe」带原话就出确认卡，没带 / 原话对不上退回原因码；
// - 地区（#83）、起草 Agent 的 needs / 名字（#33 #140）、本体推荐（#141）、残留说法（#75）、上传标识（#116）、应用名（#134）、
//   MCP 推荐（#142）、编辑背景条目（#115）的纯函数部分见 tests/lang-wp12-checkers.ts（E-repro）。sqlite / pg 都跑。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { automationHintPlan, automationRefusedInBuild } from "../shared/automation-intent.ts";

test("闸（纯函数）：搭建里按原话放行，与语言无关；没写 missing、对不上 quote_not_found；不在搭建里不拦", () => {
  for (const [say, quote] of [
    ["Envíame cada lunes el informe", "Envíame cada lunes el informe"],
    ["매주 월요일 보내줘", "매주 월요일 보내줘"],
    ["Schick mir jeden Montag den Bericht", "schick mir jeden montag"],
    ["每周一把复盘发给我", "发给我"],
  ]) {
    assert.equal(automationRefusedInBuild(quote, [say], "ontology"), null, say);
    assert.equal(automationRefusedInBuild(undefined, [say], "app")?.code, "missing", say);
    assert.equal(automationRefusedInBuild("Send it to me every Monday", [say], "agent")?.code, "quote_not_found", say);
    assert.equal(automationRefusedInBuild(undefined, [say], null), null, say);
  }
  assert.equal(automationRefusedInBuild("我", ["我要每天发给我"], "ontology")?.code, "quote_not_found", "少于 2 个字素不算");
});

test("搭建提示不再按关键词分两种：都写「用户明确要了才搭完再建，userQuote 照抄原话」，没要就不建", () => {
  for (const s of ["我要每天盯 Meta 投放，钱花得值不值", "Envíame cada lunes el informe de Meta"]) {
    const p = automationHintPlan("每天 9 点把投放复盘发给我", { explicitBuild: null, activeBuild: "ontology", hasRuleTools: true });
    assert.match(p.automation!, /userQuote 照抄用户提这个要求的原话/, s);
    assert.match(p.automation!, /不要调用 create_automation/, s);
  }
  const src = readFileSync(new URL("../shared/automation-intent.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /const ASKED\b/, "旧的关键词闸已删");
});

await setupTestDb("lang-wp12-quote-gates");
await import("../server/assets/hooks");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});
const pr = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "wp12", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(pr.status, 201, pr.text);
let script: (i: ScriptInput) => any = () => ({ text: "好" });
model.setScript("wp12", (i) => (/你是 Kumi/.test(i.system) ? script(i) : { text: "会话" }));
const ARGS = { title: "Informe de los lunes", instruction: "Calcula el gasto y el ROAS de la semana pasada por canal y resume lo mejor y lo peor", schedule: { freq: "weekly", days: [1], time: "09:00" }, recipients: ["me"], writes: false };

test("搭建里（「+ → 新建本体」）说西语「Envíame cada lunes el informe」：没带原话退回；原话不在用户的话里退回；带上原话出确认卡", async () => {
  const results: string[] = [];
  script = (i) => {
    const got = (id: string) => i.toolResults.find((x) => x.id === id)?.content;
    // 本体搭建里自动化工具按需（load_integration「自动规则、自动化与界面」，deferred-tools.ts ONTOLOGY_BUILD_GROUPS）
    if (!got("l0")) return { calls: [{ id: "l0", name: "load_integration", args: { name: "自动规则、自动化与界面" } }] };
    if (!got("a0")) return { calls: [{ id: "a0", name: "create_automation", args: ARGS }] };
    if (!got("a1")) return { calls: [{ id: "a1", name: "create_automation", args: { ...ARGS, userQuote: "Send me the report every Monday" } }] };
    if (!results.length) results.push(got("a0")!, got("a1")!);
    if (!got("a2")) return { calls: [{ id: "a2", name: "create_automation", args: { ...ARGS, userQuote: "envíame cada lunes el informe" } }] };
    return { text: "Listo." };
  };
    const s = await app.request("/sessions", "POST", { build: { kind: "ontology" } });
  assert.equal(s.status, 201, s.text);
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "Envíame cada lunes el informe de Meta" });
  assert.equal(r.status, 201, r.text);
  const w = await app.waitRun(r.body.runId, (x: any) => x.status !== "running", 60_000);
  assert.equal(w.status, "awaiting_approval", w.error);
  assert.match(results[0], /userQuote \(missing\)/);
  assert.match(results[1], /userQuote \(quote_not_found\)/);
  assert.equal(w.actions.length, 1, "只有带对原话的那次出卡");
  assert.equal(w.actions[0].preview.component, "automation");
  await app.request(`/actions/${w.actions[0].id}/decision`, "POST", { approved: false, reason: "luego" });
  await app.waitRun(r.body.runId);
});
