/**
 * 回答来源行「学到的」（设计 §5）：学一下写进的背景信息被查背景信息用到时，这次运行的出处里有一条 kind learned
 * （名字是条目、带原文名 / 原文资产 / 原话）；撤回后不再出现；来源面板写出处与「打开原文」。sqlite / pg 都跑。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };
import { createElement } from "react";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { learnSetup, MINUTES } from "./helpers/learn-setup.ts";

await setupTestDb("learn-sources");
const model = await startScriptedModel();
const env = await learnSetup();
after(async () => {
  await stopInflightRuns();
  await env.close();
  await model.close();
  await teardownTestDb();
});
const { planLearning } = await import("../server/learn/plan.ts");
const S = await import("../server/learn/service.ts");
const app = env.app;
await app.request("/resources", "POST", { kind: "provider", name: "Scripted", data: { protocol: "openai", baseUrl: model.base, model: "src-model", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
model.setScript("src-model", (i: ScriptInput) => {
  if (!/你是 Kumi/.test(i.system)) return { text: "标题" };
  if (!i.toolResults.length) return { calls: [{ id: "f1", name: "find_context", args: { period: { from: "2026-11-01", to: "2026-11-11" }, types: ["策略与原则"] } }] };
  return { text: "按团队双 11 的原则，Meta 这 11 天最多 70%。" };
});
async function ask(): Promise<any[]> {
  const sessionId = (await app.request("/sessions", "POST", {})).body.id;
  const r = await app.request(`/sessions/${sessionId}/runs`, "POST", { input: "双 11 这十天预算怎么分？" });
  await app.waitRun(r.body.runId);
  const d = await app.request(`/sessions/${sessionId}`);
  return d.body.runs.find((x: any) => x.id === r.body.runId)?.sources ?? [];
}

let batchId = "";
test("查背景信息用到学来的原则：出处里一条「学到的」，带原文名、原文资产、原话", async () => {
  const tc = env.tcFor(env.owner, { userText: MINUTES, sessionId: "" });
  const plan = await planLearning(tc, { title: "双 11 复盘会纪要", source: { kind: "conversation" }, items: [{ kind: "strategy", title: "双 11 期间 Meta 不超过 70%", after: "11/1–11/11 Meta 花费占比不超过 70%", usage: "这 11 天按 70% 算", quote: "双 11 这十天 Meta 放到七成", start: "2026-11-01", end: "2026-11-11" }] as never });
  const r = await S.applyLearning(tc, plan, new Set());
  batchId = r.batchId;
  const src = await ask();
  const l = src.find((s: any) => s.kind === "learned");
  assert.ok(l, JSON.stringify(src));
  assert.equal(l.name, "双 11 期间 Meta 不超过 70%");
  assert.equal(l.learn.kind, "strategy");
  assert.equal(l.learn.source, "双 11 复盘会纪要");
  assert.equal(l.learn.assetId, r.assetId);
  assert.equal(l.learn.quote, "双 11 这十天 Meta 放到七成");
  assert.equal(l.learn.paragraph, 2);
});

test("撤回后再问：不再有「学到的」", async () => {
  await S.revertBatch(env.owner, batchId);
  const src = await ask();
  assert.ok(!src.some((s: any) => s.kind === "learned"), JSON.stringify(src));
});

test("来源行与面板：「学到的·…」标签；面板写去处、原文名、日期、原话，有「打开原文」", async () => {
  const { SourcesPanel, chipLabel } = await import("../src/features/conversation/SourcesLine.tsx");
  const { sourceChips } = await import("../shared/sources.ts");
  const ref = { kind: "learned" as const, id: "li_1", name: "双 11 期间 Meta 不超过 70%", learn: { kind: "strategy", source: "双 11 复盘会纪要", assetId: "artifact_1", quote: "双 11 这十天 Meta 放到七成", paragraph: 3, at: Date.parse("2026-10-26T02:00:00Z") } };
  assert.equal(chipLabel(sourceChips([ref])[0]), "学到的·双 11 期间 Meta 不超过 70%");
  const html = renderToStaticMarkup(createElement(SourcesPanel, { sources: [ref], onOpen: () => {} }));
  assert.match(html, /学到的 · 双 11 期间 Meta 不超过 70%/);
  assert.match(html, /策略与原则 · 来自「双 11 复盘会纪要」/);
  assert.match(html, /第 3 段：「双 11 这十天 Meta 放到七成」/);
  assert.match(html, /打开原文/);
  const noAsset = renderToStaticMarkup(createElement(SourcesPanel, { sources: [{ ...ref, learn: { ...ref.learn, assetId: undefined } }], onOpen: () => {} }));
  assert.doesNotMatch(noAsset, /打开原文/);
});
