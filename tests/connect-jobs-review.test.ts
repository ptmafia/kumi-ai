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
const { isStandardTemplateSave, standardIntegration, parseConnectOffer } = await import("../shared/connect-first.ts");
const { namedPlatforms } = await import("../shared/platform-names.ts");
const { useFakeIntent } = await import("./helpers/fake-intent.ts");
// 意图判断（WP13）：「TikTok 是什么平台」判成问定义——不是在要数，不给按钮；别的句子不答（拿不准：点名了没接的平台就照给）
const intent = await useFakeIntent();
intent.set("TikTok 是什么平台", { ask_definition: 0.97 });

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

  // 意图判断判成问定义（不是在要数）：不给
  const chat = await start("TikTok 是什么平台");
  assert.equal((await app.request(`/sessions/${chat.sid}`)).body.runs.find((r: { id: string }) => r.id === chat.runId).connectOffer, undefined);

  // 只在隐藏提示的平台表里、没有数据包的平台（微博）：服务端同样补上「连接 微博」，界面固定写一行「微博 的数据还没接入」（不靠模型写）
  const wb = await start("上周微博投放花了多少");
  const owb = (await app.request(`/sessions/${wb.sid}`)).body.runs.find((r: { id: string }) => r.id === wb.runId).connectOffer;
  assert.deepEqual(owb?.offers.map((o: { label: string }) => o.label), ["微博"], JSON.stringify(owb));
  assert.equal(owb.offers[0].prompt, "帮我接入微博的数据");

  // 成员不能接入：只给「上传表格」
  const member = await app.addMember("member");
  const m = await start("上周 TikTok 花了多少", member);
  const dm = (await app.request(`/sessions/${m.sid}`, "GET", undefined, member)).body;
  const om = dm.runs.find((r: { id: string }) => r.id === m.runId).connectOffer;
  assert.equal(om.offers[0].key, "tiktok");
  assert.equal(om.offers[0].canConnect, false);
});

test("P1-3 认平台与解析：按专名认平台（要不要给看意图判断）；最多三个；坏数据丢掉", async () => {
  const { cjkTight, notAskingData } = await import("../server/engine/connect-first.ts");
  assert.deepEqual(namedPlatforms("上周 TikTok 花了多少").map((x) => x.key), ["tiktok"]);
  // 稳定性矩阵里真实模型那轮（Q6 问抖音）：替你说的话里中文平台名两边不留空格
  assert.equal(cjkTight("帮我接入 抖音 的数据"), "帮我接入抖音的数据");
  assert.equal(cjkTight("帮我接入 TikTok 的数据"), "帮我接入 TikTok 的数据");
  assert.equal(notAskingData({ value: "ask_definition", p: 0.95 }), true, "问「TikTok 是什么」不给");
  assert.equal(notAskingData(null), false, "拿不准时照给");
  assert.deepEqual(namedPlatforms("小红书和 Meta 的转化对比").map((x) => x.key), ["meta", "xiaohongshu"]);
  assert.deepEqual(namedPlatforms("지난달 더우인 광고에 얼마를 썼나요?").map((x) => x.key), ["douyin"], "韩语的音译也认");
  assert.equal(parseConnectOffer({ v: 1, offers: [{ key: "a", label: "A", prompt: "p" }, { bad: 1 }] })?.offers.length, 1);
  assert.equal(parseConnectOffer({ v: 2, offers: [] }), null);
});

test("P1-3 界面：两个按钮；不能接入时只有上传表格", async () => {
  const { ConnectOfferBar } = await import("../src/features/conversation/ConnectOfferBar.tsx");
  const html = renderToStaticMarkup(h(ConnectOfferBar, { offers: [{ key: "tiktok", label: "TikTok", prompt: "帮我接入 TikTok 的数据", canConnect: true }], onAsk: () => {} }));
  assert.match(html, /TikTok 的数据还没接入/);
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
  // 模型自己起的标题（没有 declined / undone）：拒绝了也不显示成完成
  assert.equal(notDoneOf({ ...denied, rows: [{ steps: [{ status: "error", result: "用户拒绝了本次工具调用", name: "保存系统集成" }] }] as never }, { doing: "正在修", done: "修好了" }), "没继续：你拒绝了「保存系统集成」");
});

// ---------------------------------------------------------------- 收尾：拒绝不算失败；模型自己起了标题时状态也照实写
const { buildTurns } = await import("../src/features/conversation/model.ts");
const { createLabeler } = await import("../src/features/conversation/labels.ts");
const { workLayout } = await import("../src/features/conversation/workLayout.ts");
const { WorkCard } = await import("../src/features/conversation/WorkCard.tsx");
const { runStatusCounts } = await import("../src/features/conversation/RunStatus.tsx");
let seqT = 0;
const atT = () => 1_700_000_000_000 + ++seqT * 1000;
const uMsg = (text: string): any => ({ id: `u${++seqT}`, role: "user", content: text, data: { role: "user", content: [{ type: "text", text }] }, runId: "r1", createdAt: atT() });
const aMsg = (text: string | null, calls: { id: string; name: string; args?: any }[] = []): any => ({
  id: `a${++seqT}`,
  role: "assistant",
  content: text ?? "",
  data: { role: "assistant", content: [...(text ? [{ type: "text", text }] : []), ...calls.map((c) => ({ type: "toolCall", id: c.id, name: c.name, arguments: c.args ?? {} }))], timestamp: atT() },
  runId: "r1",
  createdAt: atT(),
});
const rMsg = (id: string, name: string, text: string, isError = false): any => ({ id: `t-${id}`, role: "toolResult", content: text, data: { role: "toolResult", toolCallId: id, toolName: name, content: [{ type: "text", text }], isError, timestamp: atT(), durationMs: 500 }, runId: "r1", createdAt: atT() });
const turnOf = (messages: any[]) => buildTurns({ messages, running: false, partial: "", tools: {}, approvals: [], notices: [], error: null, label: createLabeler([] as any, new Map()) } as any).at(-1)!;
const cardHtml = (turn: any) => {
  const { card } = workLayout(turn);
  return { card, html: renderToStaticMarkup(h(WorkCard as any, { card, task: turn.task, durationMs: 1000 })) };
};
const modelTitle = { id: "tt", name: "set_task_title", args: { doing: "正在接入 Meta 广告", done: "接好了 Meta 广告" } };

test("收尾：拒绝不计为失败——卡片写「你拒绝了 1 步」、不写「N 个失败」；模型起的标题也不显示成完成", () => {
  const turn = turnOf([
    uMsg("帮我把 Meta 广告接进来"),
    aMsg(null, [modelTitle, { id: "s1", name: "save_integration", args: { name: "Meta 广告" } }]),
    rMsg("tt", "set_task_title", "ok"),
    rMsg("s1", "save_integration", "用户拒绝了本次工具调用", true),
    aMsg("好，先不建。"),
  ]);
  const { card, html } = cardHtml(turn);
  assert.equal(card!.failed, 0);
  assert.equal(card!.declined, 1);
  assert.match(html, /你拒绝了 1 步/);
  assert.doesNotMatch(html, /个失败/);
  assert.match(html, /没继续：你拒绝了「/);
  assert.doesNotMatch(html, /接好了 Meta 广告/);
  // 底栏的计数也不算它
  assert.equal(runStatusCounts([{ status: "error", toolName: "save_integration", children: [], result: "用户拒绝了本次工具调用" }] as any, 0).failed, 0);
});

test("收尾：模型起的标题——集成建好但没连上写「还差一步」；接入步骤最终失败写「没做完」；别的步骤失败照旧只计数", () => {
  const saved = JSON.stringify({ saved: true, id: "integration_1", name: "Meta 广告", status: "draft", connected: false });
  const waiting = cardHtml(
    turnOf([
      uMsg("帮我把 Meta 广告接进来"),
      aMsg(null, [modelTitle, { id: "s1", name: "save_integration", args: { name: "Meta 广告" } }]),
      rMsg("tt", "set_task_title", "ok"),
      rMsg("s1", "save_integration", saved),
      aMsg("建好了，去连接填令牌。"),
    ]),
  );
  assert.match(waiting.html, /还差一步：连接「Meta 广告」/);
  assert.doesNotMatch(waiting.html, /接好了 Meta 广告/);

  const failed = cardHtml(
    turnOf([
      uMsg("帮我把 Meta 广告接进来"),
      aMsg(null, [modelTitle, { id: "s1", name: "save_integration", args: { name: "Meta 广告" } }]),
      rMsg("tt", "set_task_title", "ok"),
      rMsg("s1", "save_integration", "集成定义有问题：baseUrl 必须是 https", true),
      aMsg("没建成。"),
    ]),
  );
  assert.equal(failed.card!.failed, 1);
  assert.match(failed.html, /没做完：「/);
  assert.match(failed.html, /1 个失败/);

  // 不是接入的步骤最终失败：照旧用模型的标题，只计入「N 个失败」
  const other = cardHtml(
    turnOf([
      uMsg("查一下"),
      aMsg(null, [{ id: "tt", name: "set_task_title", args: { doing: "正在查", done: "查好了" } }, { id: "b1", name: "web_fetch", args: { url: "https://example.com" } }]),
      rMsg("tt", "set_task_title", "ok"),
      rMsg("b1", "web_fetch", "网页打不开", true),
      aMsg("网页打不开，先按已有的说。"),
    ]),
  );
  assert.match(other.html, /查好了/);
});

test("收尾：确认过期也是中性的——不算失败，标题「没继续：确认过期了」，回答下面给「重新提交」（与过期卡的「重新发起」同一句）", async () => {
  const { Transcript } = await import("../src/features/conversation/Transcript.tsx");
  const msgs = [
    uMsg("再建一个测试集成"),
    aMsg(null, [modelTitle, { id: "s1", name: "save_integration", args: { name: "Meta 测试" } }]),
    rMsg("tt", "set_task_title", "ok"),
    rMsg("s1", "save_integration", "审批超时未处理：确认卡在时限内没有人处理，这一步没有执行。", true),
    aMsg("确认已过期，刚才的内容还没保存。"),
  ];
  const { card, html } = cardHtml(turnOf(msgs));
  assert.equal(card!.failed, 0);
  assert.equal(card!.expired, 1);
  assert.match(html, /没继续：确认过期了/);
  assert.match(html, /1 步确认过期/);
  assert.doesNotMatch(html, /个失败/);
  assert.doesNotMatch(html, /接好了 Meta 广告/);
  assert.equal(runStatusCounts([{ status: "error", toolName: "save_integration", children: [], result: "审批超时未处理" }] as any, 0).failed, 0);
  const page = renderToStaticMarkup(
    h(Transcript as any, {
      turns: buildTurns({ messages: msgs, running: false, partial: "", tools: {}, approvals: [], notices: [], error: null, label: createLabeler([] as any, new Map()) } as any),
      agent: { id: "a", kind: "agent", name: "Kumi", data: { color: "blue", system: "kumi" } },
      canEdit: true,
      running: false,
      artifacts: { sessionArtifacts: [], byId: new Map(), inText: new Map(), orphans: [] },
      liveStepIds: new Set<string>(),
      approvalView: () => ({ source: null, label: "", timeoutSeconds: 300 }),
      onDecide: async () => {},
      onReconnect: () => {},
      onOpenArtifact: () => {},
      onSaveMessage: () => {},
      onAsk: () => {},
      variant: "page",
      runInfo: () => ({ status: "completed", durationMs: 1000, reasoningMs: 0 }),
    }),
  );
  assert.match(page, /data-next-step="重新提交" title="确认过期了：请用刚才的内容重新提交「保存「Meta 测试」」，我来确认。"/);
  assert.match(page, /确认过期，没有执行/);
  assert.doesNotMatch(page, /data-step-outcome="final"/);
});
