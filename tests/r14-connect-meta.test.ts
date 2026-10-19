/**
 * 验收前真实复测 r14 路径 3（rec/p3-ask.json，新空间「[走查] 验收 10-19」）：新空间问「昨天 Meta 花了多少」——
 *   - 新空间沿用别的空间的模型，没有意图判断可用（没有 OpenRouter 连接、没有平台分类器）：先接后答不走，交给模型；
 *     模型照 integration-creator 参考文件抄标准 Meta 集成（参数带 description、required 挪到了动作上），严格比对不过，弹「保存『Meta 广告』」确认卡；
 *   - 点回答下面的「连接 Meta」只是又发一句「帮我接入 Meta 的数据」，同样没有意图判断，模型再现写一遍集成。
 * 现在：
 *   - 发来的正是上一轮「连接 X」按钮替用户说的那句（服务端写好的 prompt，逐字一样）→ 不等意图判断，直接先接后答（内置模板、不出确认卡、停在填令牌）；
 *   - 模型自己照参考文件抄的标准 Meta 集成也算内置模板：不出确认卡，存成模板原样。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { useFakeIntent } from "./helpers/fake-intent.ts";

await setupTestDb("r14-connect-meta");
await import("../server/assets/hooks");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});
// 没有意图判断可用：这里一句都不答（r14 新空间的样子）
await useFakeIntent();
const SAVE_ARGS = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures/r14/meta-save-args.json"), "utf8"));
const { standardIntegration } = await import("../shared/connect-first.ts");

const pv = await app.request("/resources", "POST", { kind: "provider", name: "m", data: { protocol: "openai", baseUrl: model.base, model: "kumi-r14", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(pv.status, 201, pv.text);
const kumiCalls: ScriptInput[] = [];
// 真实模型在 r14 里的做法：进入接入模式 → 照参考文件抄的标准 Meta 集成 save_integration → 一句话
model.setScript("kumi-r14", (i) => {
  if (!/你是 Kumi/.test(i.system)) return { text: "标题" };
  kumiCalls.push(i);
  if (!i.toolResults.length) return i.tools.includes("start_build") ? { calls: [{ id: "sb", name: "start_build", args: { kind: "integration", name: "Meta 广告" } }] } : { text: "没有 start_build" };
  if (i.toolResults.length === 1) return { calls: [{ id: "si", name: "save_integration", args: SAVE_ARGS }] };
  return { text: "Meta 的集成建好了，去连接填令牌就能查。" };
});
const awaitRun = async (runId: string) => {
  let r: any;
  for (let n = 0; n < 400; n++) {
    r = (await app.request(`/runs/${runId}`)).body;
    if (r?.status && r.status !== "running") return r;
    await new Promise((res) => setTimeout(res, 20));
  }
  return r;
};
const send = async (sid: string, input: string) => {
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  return { runId: r.body.runId as string, run: await awaitRun(r.body.runId) };
};
const metaIntegrations = async () => ((await app.request("/resources?kind=integration")).body as { kind: string; id: string; data: { slug: string; actions: unknown[] } }[]).filter((x) => x.kind === "integration" && x.data.slug === "meta-ads");

test("r14-6：没有意图判断时问 Meta → 交给模型；模型照参考文件抄的标准 Meta 集成不出确认卡，存成模板原样", async () => {
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  const a = await send(sid, "昨天 Meta 花了多少");
  assert.ok(kumiCalls.length > 0, "没有意图判断：交给模型");
  assert.equal(a.run.status, "completed", JSON.stringify(a.run).slice(0, 500));
  assert.ok(!(a.run.actions ?? []).some((x: { tool?: string }) => x.tool === "save_integration"), "没有「保存集成」确认卡");
  const list = await metaIntegrations();
  assert.equal(list.length, 1);
  const full = (await app.request(`/resources/${list[0].id}`)).body as { data: { actions: { input: unknown }[] } };
  assert.deepEqual(full.data.actions.map((x) => JSON.stringify(x.input)), standardIntegration("meta")!.actions.map((x) => JSON.stringify(x.input)), "存的是模板原样");
});

test("r14-6：点上一轮的「连接 Meta」（逐字是按钮那句）→ 不等意图判断，直接先接后答，不问模型；自己打一句别的话照旧交给模型", async () => {
  // 新会话、新空间状态：先把上一条测试建的集成删掉，回到「Meta 没接」
  for (const x of await metaIntegrations()) await app.request(`/resources/${x.id}`, "DELETE");
  // 第一次问（不走先接后答：交给模型；模型这次只答一句，不建集成）
  model.setScript("kumi-r14", (i) => {
    if (!/你是 Kumi/.test(i.system)) return { text: "标题" };
    kumiCalls.push(i);
    return { text: "这个空间还没接 Meta。" };
  });
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  const a = await send(sid, "昨天 Meta 花了多少");
  const offer = (await app.request(`/sessions/${sid}`)).body.runs.find((x: { id: string }) => x.id === a.runId).connectOffer;
  const prompt = offer?.offers?.find((o: { key: string }) => o.key === "meta")?.prompt as string;
  assert.equal(prompt, "帮我接入 Meta 的数据", JSON.stringify(offer));
  // 点按钮：替用户发的就是这句
  kumiCalls.length = 0;
  const b = await send(sid, prompt);
  assert.equal(b.run.status, "completed", JSON.stringify(b.run).slice(0, 500));
  assert.equal(kumiCalls.length, 0, "先接后答：不问模型");
  assert.ok(!(b.run.actions ?? []).some((x: { tool?: string }) => x.tool === "save_integration"), "内置模板不出确认卡");
  assert.equal((await metaIntegrations()).length, 1, "按内置模板建好");
  const d = (await app.request(`/sessions/${sid}`)).body;
  const text = [...d.messages].reverse().find((m: { role: string; content: string }) => m.role === "assistant" && m.content?.trim())?.content as string;
  assert.match(text, /去连接/);
  // 别的会话里自己打同一句（不是点按钮：这个会话上一轮没有按钮）——照旧交给模型
  for (const x of await metaIntegrations()) await app.request(`/resources/${x.id}`, "DELETE");
  const s2 = (await app.request("/sessions", "POST", {})).body.id as string;
  kumiCalls.length = 0;
  await send(s2, prompt);
  assert.ok(kumiCalls.length > 0, "不是点按钮：交给模型");
});
