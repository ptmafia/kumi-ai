/**
 * 乔布斯评审（kumi-research/2026-10-17-jobs-review.md）里接数据的三条：
 *   - P1-4：内置的标准只读模板原样保存（Meta 广告：只读的三个标准动作、系统用户令牌）不出「保存集成」确认卡——卡上是
 *     graph.facebook.com、三个动作、凭据这些技术细节，人能做的只是点「允许」；唯一的卡点是填凭据。
 *     安全不降：改过的定义（换了地址、多一个写动作、加了请求头、改已有集成）照旧要确认。
 *   - P1-3：问到没接的平台（例如 TikTok）时，回答下面给「连接 TikTok」「上传表格」两个按钮（运行事件 connect_offer / 会话详情
 *     runs[].connectOffer），不再是一段话加「要走哪条？」；不能接入的人只有「上传表格」；本身就在说「接入 X」时不给。
 *   - P0-6：拒绝接入（或没接上）时，工作卡片的标题与图标照实写「先不接「Meta」」「没接上「Meta」」，不是绿色的「接入了『Meta』」。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";

await setupTestDb("connect-jobs-review");
await import("../server/assets/hooks");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});
const { isStandardTemplateSave, standardIntegration, mentionedPlatforms, parseConnectOffer } = await import("../shared/connect-first.ts");

const meta = () => ({ ...standardIntegration("meta")!, name: "Meta 广告" });

// 模型自己走接入：start_build → save_integration（参数由用户那句话决定）→ 一句话收尾
const pv = await app.request("/resources", "POST", { kind: "provider", name: "m", data: { protocol: "openai", baseUrl: model.base, model: "kumi-jobs", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(pv.status, 201, pv.text);
const kumiCalls: ScriptInput[] = [];
model.setScript("kumi-jobs", (i) => {
  if (!/你是 Kumi/.test(i.system)) return { text: "标题" };
  kumiCalls.push(i);
  if (/^SAVE /.test(i.lastUser)) {
    if (!i.toolResults.length) return i.tools.includes("start_build") ? { calls: [{ id: "sb", name: "start_build", args: { kind: "integration", name: "Meta 广告" } }] } : { text: "没有 start_build" };
    if (i.toolResults.length === 1) {
      const m = meta();
      const args = i.lastUser.includes("WRITE") ? { ...m, slug: "meta-ads-w", actions: [...m.actions, { name: "pause_campaign", title: "暂停广告系列", description: "暂停广告系列", effect: "write", method: "POST", path: "/{campaign_id}", input: { type: "object", properties: { campaign_id: { type: "string" } }, required: ["campaign_id"] } }] } : m;
      return { calls: [{ id: "si", name: "save_integration", args }] };
    }
    return { text: "好了。" };
  }
  return { text: "TikTok 的数据还没接进来；Meta 上周花了 100 USD。" };
});
const awaitRun = async (runId: string, as?: { cookie?: string; headers?: Record<string, string> }) => {
  let r: any;
  for (let n = 0; n < 400; n++) {
    r = (await app.request(`/runs/${runId}`, "GET", undefined, as)).body;
    if (r?.status && r.status !== "running") return r;
    await new Promise((res) => setTimeout(res, 20));
  }
  return r;
};
const start = async (input: string, as?: { cookie?: string; headers?: Record<string, string> }) => {
  const sid = (await app.request("/sessions", "POST", {}, as)).body.id as string;
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input }, as);
  assert.equal(r.status, 201, r.text);
  return { sid, runId: r.body.runId as string, run: await awaitRun(r.body.runId, as) };
};

test("P1-4 模板判定：原样的标准只读模板算；改地址、加写动作、加请求头、改动作路径、改已有集成都不算", () => {
  assert.equal(isStandardTemplateSave(meta()), true);
  assert.equal(isStandardTemplateSave({ ...meta(), name: "随便起的名字" }), true, "名字不影响");
  assert.equal(isStandardTemplateSave({ ...meta(), baseUrl: "https://evil.example.com" }), false);
  assert.equal(isStandardTemplateSave({ ...meta(), id: "integration_x" }), false, "改已有集成照旧确认");
  assert.equal(isStandardTemplateSave({ ...meta(), headers: { "X-Debug": "1" } }), false);
  assert.equal(isStandardTemplateSave({ ...meta(), secretHeaders: ["X-Key"] }), false);
  const m = meta();
  assert.equal(isStandardTemplateSave({ ...m, actions: [...m.actions, { name: "pause_campaign", effect: "write", method: "POST", path: "/{id}", input: {} }] }), false);
  assert.equal(isStandardTemplateSave({ ...m, actions: m.actions.map((a, i) => (i ? a : { ...a, effect: "write" })) }), false);
  assert.equal(isStandardTemplateSave({ ...m, actions: m.actions.map((a, i) => (i ? a : { ...a, path: "/me/everything" })) }), false);
  assert.equal(isStandardTemplateSave({ ...m, actions: m.actions.slice(1) }), false);
  assert.equal(isStandardTemplateSave({ ...m, auth: { type: "header", header: "X-Token" } }), false);
  assert.equal(isStandardTemplateSave(null), false);
});

test("P1-4 运行里：模型按原样模板保存 Meta 集成——不出确认卡、直接建好；多一个写动作的——照旧出确认卡", async () => {
  const a = await start("SAVE 帮我把 Meta 广告接进来");
  assert.equal(a.run.status, "completed", JSON.stringify(a.run).slice(0, 400));
  assert.ok(!(a.run.actions ?? []).some((x: { tool?: string }) => x.tool === "save_integration"), "没有确认记录");
  const list = ((await app.request("/resources?kind=integration")).body as { kind: string; data: { slug: string } }[]).filter((x) => x.kind === "integration");
  assert.ok(list.some((x) => x.data.slug === "meta-ads"), "建好了");

  const b = await start("SAVE WRITE 帮我把 Meta 广告接进来，顺便能暂停广告");
  assert.equal(b.run.status, "awaiting_approval", JSON.stringify(b.run).slice(0, 400));
  const act = (b.run.actions ?? []).find((x: { status: string }) => x.status === "awaiting_approval");
  assert.ok(act, "带写动作的集成要人确认");
  await app.request(`/actions/${act.id}/decision`, "POST", { approved: false, reason: "" });
  await awaitRun(b.runId);
  // P0-6：还什么都没建、人点了「拒绝」——退出接入模式（顶栏不再挂「正在接入」、侧栏不再「搭建中」）
  let build: any;
  for (let n = 0; n < 100; n++) {
    build = (await app.request(`/sessions/${b.sid}`)).body.session.build;
    if (build && !build.active) break;
    await new Promise((res) => setTimeout(res, 20));
  }
  assert.equal(build?.active, false, JSON.stringify(build));
  assert.equal(build?.outcome, "ended");
  // 第一次建好、在等填凭据的那个会话不受影响（没有拒绝）
  assert.equal((await app.request(`/sessions/${a.sid}`)).body.session.build?.active, true);
});

test("P1-3 问到没接的平台：回答下面给「连接 TikTok」「上传表格」（runs[].connectOffer）；已接好的平台不列；本身在说接入时不给；成员只有上传", async () => {
  const { sid, runId } = await start("上周 TikTok 和 Shopify 各花了多少");
  const d = (await app.request(`/sessions/${sid}`)).body;
  const run = d.runs.find((r: { id: string }) => r.id === runId);
  assert.deepEqual(run.connectOffer?.offers.map((o: { key: string }) => o.key), ["shopify", "tiktok"], JSON.stringify(run.connectOffer));
  const tk = run.connectOffer.offers.find((o: { key: string }) => o.key === "tiktok");
  assert.equal(tk.label, "TikTok");
  assert.equal(tk.prompt, "帮我接入 TikTok 的数据");
  assert.equal(tk.canConnect, true);
  // 回答本身没有「要走哪条」（这里的假模型照提示词回；按钮由界面给）
  assert.doesNotMatch(kumiCalls.at(-1)!.system, /要走哪条？/);
  assert.match(kumiCalls.at(-1)!.system, /回答下面会自动出「连接 X」「上传表格」两个按钮/);

  // 点了「连接 TikTok」替用户说的那句：不再给按钮
  const again = await start("帮我接入 TikTok 的数据");
  const d2 = (await app.request(`/sessions/${again.sid}`)).body;
  assert.equal(d2.runs.find((r: { id: string }) => r.id === again.runId).connectOffer, undefined);

  // Meta 已有集成（上一个用例建的草稿没连上，也算没接好）→ 只问 Meta 时走先接后答，不在这里；不是问数：不给
  const chat = await start("TikTok 是什么平台");
  assert.equal((await app.request(`/sessions/${chat.sid}`)).body.runs.find((r: { id: string }) => r.id === chat.runId).connectOffer, undefined);

  // 成员不能接入：只给「上传表格」
  const member = await app.addMember("member");
  const m = await start("上周 TikTok 花了多少", member);
  const dm = (await app.request(`/sessions/${m.sid}`, "GET", undefined, member)).body;
  const om = dm.runs.find((r: { id: string }) => r.id === m.runId).connectOffer;
  assert.equal(om.offers[0].key, "tiktok");
  assert.equal(om.offers[0].canConnect, false);
});

test("P1-3 认平台与解析：只在问数时认；最多三个；坏数据丢掉", async () => {
  const { cjkTight } = await import("../server/engine/connect-first.ts");
  assert.deepEqual(mentionedPlatforms("上周 TikTok 花了多少").map((x) => x.key), ["tiktok"]);
  // 稳定性矩阵里真实模型那轮（Q6 问抖音）：替你说的话里中文平台名两边不留空格
  assert.equal(cjkTight("帮我接入 抖音 的数据"), "帮我接入抖音的数据");
  assert.equal(cjkTight("帮我接入 TikTok 的数据"), "帮我接入 TikTok 的数据");
  assert.deepEqual(mentionedPlatforms("TikTok 是什么"), []);
  assert.deepEqual(mentionedPlatforms("小红书和 Meta 的转化对比").map((x) => x.key), ["meta", "xiaohongshu"]);
  assert.equal(parseConnectOffer({ v: 1, offers: [{ key: "a", label: "A", prompt: "p" }, { bad: 1 }] })?.offers.length, 1);
  assert.equal(parseConnectOffer({ v: 2, offers: [] }), null);
});

test("P1-3 界面：两个按钮；不能接入时只有上传表格", async () => {
  const { ConnectOfferBar } = await import("../src/features/conversation/ConnectOfferBar.tsx");
  const html = renderToStaticMarkup(h(ConnectOfferBar, { offers: [{ key: "tiktok", label: "TikTok", prompt: "帮我接入 TikTok 的数据", canConnect: true }], onAsk: () => {} }));
  assert.match(html, /连接 TikTok/);
  assert.match(html, /上传表格/);
  assert.match(html, /data-connect-offer-platform="tiktok"/);
  const viewer = renderToStaticMarkup(h(ConnectOfferBar, { offers: [{ key: "tiktok", label: "TikTok", prompt: "p", canConnect: false }], onAsk: () => {} }));
  assert.doesNotMatch(viewer, /连接 TikTok/);
  assert.match(viewer, /上传表格/);
});

test("P0-6 拒绝 / 没接上：卡片标题照实写，不是「接入了」", async () => {
  const { notDoneOf, workTitle } = await import("../src/features/conversation/WorkCard.tsx");
  const { autoTaskText } = await import("../src/features/conversation/autoTask.ts");
  const task = autoTaskText({ kind: "connect", target: "Meta" } as never);
  const step = (result: string) => ({ steps: [{ status: "error", result }] }) as never;
  const denied = { state: "done" as const, reason: null, failed: 1, rows: [step("用户拒绝了本次工具调用")] };
  assert.equal(notDoneOf(denied, task), "先不接「Meta」");
  assert.equal(workTitle(denied, task), "先不接「Meta」");
  const failed = { state: "done" as const, reason: null, failed: 1, rows: [step("连接被拒绝：401")] };
  assert.equal(workTitle(failed, task), "没接上「Meta」");
  assert.equal(workTitle({ state: "done", reason: null, failed: 0, rows: [] }, task), "接入了「Meta」");
  // 建好了、但集成还没连上（等人填凭据）：「还差一步」，不是「接入了」
  const saved = (connected: boolean) => ({ steps: [{ status: "done", result: "{}", integration: { id: "i", name: "Meta 广告", status: "draft", connected } }] }) as never;
  assert.equal(workTitle({ state: "done", reason: null, failed: 0, rows: [saved(false)] }, task), "还差一步：连接「Meta」");
  assert.equal(workTitle({ state: "done", reason: null, failed: 0, rows: [saved(true)] }, task), "接入了「Meta」");
  // 别的任务（没有 declined / undone）不受影响
  assert.equal(notDoneOf(denied, { doing: "正在修", done: "修好了" }), null);
});
