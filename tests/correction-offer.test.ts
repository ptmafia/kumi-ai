// 纠正即沉淀（T 可信与可控，设计 §2）：
// - report_ontology_gap（kind = correction）的结果给模型的文字不变；只给界面的 details 带上叫法、期望的意思、本体、能不能改团队口径、记忆开没开；
// - POST /me/memory：存成我的记忆（来源是这个会话），记忆关着时 409；DELETE 撤回；
// - 界面：最后一轮回答下面一行「下次也按这个算？」，按权限出按钮；同一会话同一叫法只出一次。三库都跑。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { startFakePlatforms } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore } from "./helpers/ontology-live.ts";
import { CorrectionBarView, correctionOffer, correctionTeamPrompt, correctionMemoryText } from "../src/features/conversation/CorrectionBar.tsx";

await setupTestDb("correction-offer");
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
const { Memberships, UserMemories } = await import("../server/db/entities.ts");
const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" });
const ctx = { workspaceId: ws, userId: ownerRow!.userId, role: "owner" as const };
await addFakeIntegrations(ctx, fake);
const coreId = await publishDtcCore(ctx);

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "corr-model", contextWindow: 32000, maxRetries: 0 }, "k");
const agent = await created("agent", "投放分析", { prompt: "你是投放分析助手", providerId: provider.id, model: "corr-model", memoryEnabled: false, status: "draft", ontology: { ids: [coreId], actions: [] } });

let modelSaw = "";
model.setScript("corr-model", (i: ScriptInput) => {
  if (!i.toolResults.length) return { calls: [{ id: "c_gap", name: "report_ontology_gap", args: { kind: "correction", term: "ROAS", expected: "按自有口径算" } }] };
  modelSaw = String(i.toolResults[0].content);
  return { text: "好的，以后按自有口径算。" };
});

test("report_ontology_gap：给模型的文字不变；details 带叫法、意思、本体、能改团队口径、记忆开着", async () => {
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "不对，ROAS 要按我们自己的转化算" });
  const done = await app.waitRun(r.body.runId);
  assert.equal(done.status, "completed", JSON.stringify(done));
  assert.match(modelSaw, /"recorded": true/);
  assert.doesNotMatch(modelSaw, /canTeam|correction/);
  const detail = await app.request(`/sessions/${s.body.id}`);
  const tr = detail.body.messages.find((m: any) => m.role === "toolResult" && m.data.toolCallId === "c_gap");
  // 这套本体里 ROAS 只有平台口径一种能算：「按自有口径算」要新口径，记忆改不了算法 → 只能加进本体（define），不给存成记忆
  assert.deepEqual(tr.data.details, { kind: "correction", v: 1, term: "ROAS", expected: "按自有口径算", ontologyId: coreId, canTeam: true, canMemory: false, mode: "define" });
});

test("POST /me/memory：存成我的记忆（来源会话），DELETE 撤回；空内容 400；记忆关着 409", async () => {
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const r = await app.request("/me/memory", "POST", { content: "「ROAS」：按自有口径算", sessionId: s.body.id });
  assert.equal(r.status, 201, r.text);
  const row = await repo(UserMemories).findOneBy({ id: r.body.id });
  assert.equal(row?.content, "「ROAS」：按自有口径算");
  assert.equal(row?.sourceSessionId, s.body.id);
  assert.equal((await app.request("/me/memory", "POST", { content: "  " })).status, 400);
  assert.equal((await app.request(`/me/memory/${r.body.id}`, "DELETE")).status, 200);
  assert.equal(await repo(UserMemories).findOneBy({ id: r.body.id }), null);
  await app.request("/me/memory/settings", "PATCH", { memory: false });
  assert.equal((await app.request("/me/memory", "POST", { content: "x" })).status, 409);
  await app.request("/me/memory/settings", "PATCH", { memory: true });
});

// ---------------------------------------------------------------- 界面

const step = (id: string, details: unknown) => ({ id, toolName: "report_ontology_gap", status: "done", args: {}, details }) as never;
const turn = (id: string, steps: unknown[]) => ({ id, user: { id: "u" + id, text: "q", createdAt: 1 }, items: [{ type: "steps", id: "s" + id, steps }], running: false }) as never;
const corr = (term: string, extra: Record<string, unknown> = {}) => ({ kind: "correction", v: 1, term, expected: "按自有口径算", ontologyId: "o1", canTeam: true, canMemory: true, ...extra });

test("correctionOffer：最后一个纠正；前面某一轮已经出过同一个叫法的不再出；没有纠正时 null", () => {
  assert.deepEqual(correctionOffer([turn("1", [step("a", corr("ROAS"))])], 0), { term: "ROAS", expected: "按自有口径算", canTeam: true, canMemory: true, mode: "choose" });
  assert.equal(correctionOffer([turn("1", [step("a", corr("ROAS", { mode: "define", canTeam: false }))])], 0), null, "要新口径、又不能改本体：不出");
  assert.deepEqual(correctionOffer([turn("1", [step("a", corr("ROAS", { mode: "define" }))])], 0), { term: "ROAS", expected: "按自有口径算", canTeam: true, canMemory: false, mode: "define" });
  assert.equal(correctionOffer([turn("1", [step("a", corr("roas"))]), turn("2", [step("b", corr("ROAS"))])], 1), null);
  assert.equal(correctionOffer([turn("1", [step("a", { kind: "other" })])], 0), null);
  assert.equal(correctionOffer([turn("1", [step("a", corr("ROAS", { canTeam: false, canMemory: false }))])], 0), null, "两样都不行时不出");
});

test("CorrectionBarView：问一句 + 两个按钮 + 不用；不能改团队口径时只有记忆；存好后可撤回", () => {
  const html = renderToStaticMarkup(h(CorrectionBarView, { offer: { term: "ROAS", expected: "按自有口径算", canTeam: true, canMemory: true, mode: "choose" as const }, state: { kind: "idle" }, onTeam: () => {}, onMemory: () => {}, onDismiss: () => {}, onUndo: () => {} }));
  assert.match(html, /下次也按这个算？/);
  assert.match(html, /「ROAS」：按自有口径算/);
  assert.match(html, />存成团队口径</);
  assert.match(html, />存成我的记忆</);
  assert.match(html, />不用</);
  const memOnly = renderToStaticMarkup(h(CorrectionBarView, { offer: { term: "ROAS", expected: "x", canTeam: false, canMemory: true, mode: "choose" as const }, state: { kind: "idle" }, onTeam: () => {}, onMemory: () => {}, onDismiss: () => {}, onUndo: () => {} }));
  assert.doesNotMatch(memOnly, /存成团队口径/);
  const saved = renderToStaticMarkup(h(CorrectionBarView, { offer: { term: "ROAS", expected: "x", canTeam: true, canMemory: true, mode: "choose" as const }, state: { kind: "saved", id: "m1" }, onTeam: () => {}, onMemory: () => {}, onDismiss: () => {}, onUndo: () => {} }));
  assert.match(saved, /已存进你的记忆：以后你问到「ROAS」都按这个算/);
  assert.match(saved, />撤回</);
  assert.match(saved, /管理记忆/);
});

test("替用户说的话与记忆内容", () => {
  assert.equal(correctionTeamPrompt("ROAS", "按自有口径算"), "把刚才的纠正存成团队口径：「ROAS」——按自有口径算");
  assert.equal(correctionMemoryText("ROAS", "按自有口径算"), "「ROAS」：按自有口径算");
  assert.equal(correctionTeamPrompt("ROAS", "按订单金额算", "define"), "把这个口径加进团队本体：「ROAS」——按订单金额算", "要新口径时说「加进团队本体」，和按钮一致");
});

test("复核 C2：memoryCanApply——不是指标的说法 true；几种口径里对得上一种 true；只有一种口径 / 要新口径 false", async () => {
  const { memoryCanApply } = await import("../server/ontology/basis.ts");
  const m = (name: string, title: string, perspective: "ours" | "platform", extra: Record<string, unknown> = {}) => [name, { name, ontologyId: "o", scope: "core", def: { name, title, perspective, description: "", synonyms: [], ...extra } }] as const;
  const two = { draft: false, core: { id: "o" }, metrics: new Map([m("platform_roas", "ROAS（平台口径）", "platform"), m("own_roas", "ROAS（自有口径）", "ours")]), settings: {} } as never;
  const one = { draft: false, core: { id: "o" }, metrics: new Map([m("platform_roas", "ROAS（平台口径）", "platform")]), settings: {} } as never;
  assert.equal(memoryCanApply(two, "ROAS", "按自有口径算"), true);
  assert.equal(memoryCanApply(two, "ROAS", "按订单金额 ÷ 花费算"), false);
  assert.equal(memoryCanApply(one, "ROAS", "按自有口径算"), false);
  assert.equal(memoryCanApply(two, "双 11", "还要算上预热期"), true);
});

test("复核 C2：要新口径（define）时问「要把这个口径加进团队本体吗？」，只有「交给 Kumi 加进本体」和「不用」；choose 时「存成我的记忆」是主按钮", () => {
  const view = (offer: Record<string, unknown>) => renderToStaticMarkup(h(CorrectionBarView, { offer: offer as never, state: { kind: "idle" }, onTeam: () => {}, onMemory: () => {}, onDismiss: () => {}, onUndo: () => {}, ...(offer.answerer ? { answerer: String(offer.answerer) } : {}) }));
  const d = view({ term: "ROAS", expected: "按订单金额 ÷ 花费算", canTeam: true, canMemory: false, mode: "define" });
  assert.match(d, /要把这个口径加进团队本体吗？/);
  assert.match(d, />交给 Kumi 加进本体</);
  assert.doesNotMatch(d, /存成我的记忆|下次也按这个算/);
  const c = view({ term: "ROAS", expected: "按自有口径算", canTeam: true, canMemory: true, mode: "choose" });
  assert.match(c, /data-correction-memory[^>]*class="[^"]*bg-ink/);
  assert.match(c, /团队口径会先给你确认、检查过再生效/);
  assert.match(view({ term: "ROAS", expected: "x", canTeam: true, canMemory: false, mode: "define", answerer: "投放助手" } as never), />交给投放助手加进本体</);
});
