/**
 * 首页「今天」进对话（乔布斯评审 P0-1 / P0-5 / P1-1，fix/jobs-today）：脚本化的假模型 + 假 Meta + DTC 公共本体（带暂停 / 恢复动作）。
 *   - 规则提醒连同对象编号存下来；「准备暂停」：用户气泡是一句短话，系统先取「今天」那一条（today_brief），再按编号调一次批量暂停——
 *     一张确认卡列出要暂停的（已经暂停的跳过并写明），点一次允许，平台上逐个暂停；全程不问编号、不让人贴编号；
 *   - 「看看」：开对话直接出名单表（对象名 + 这次的数，数字引用结果、卡片核对通过），回答下面有「准备暂停」的按钮；
 *   - 问「今天有什么要注意的」：系统先取首页同一份结果，句子和首页一字不差；问具体指标的照原路径；
 *   - 模型自己用 objects 批量调：一张卡、跳过不满足条件的；拒绝时平台上什么都不改。
 * sqlite / pg 都跑。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { startFakePlatforms, seedDouble11, metaCampaignId, FAKE_IDS } from "./helpers/fake-ad-platforms.ts";
import { publishDtcCore } from "./helpers/ontology-live.ts";
import { STANDARD_WRITE_ACTIONS } from "../shared/ontology/standard-actions.ts";

await setupTestDb("today-chat");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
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
const { Memberships, Notifications, OntoRules, Events } = await import("../server/db/entities.ts");
const { addResource } = await import("../server/store.ts");
const { adActions } = await import("../server/ontology/packs/ads.ts");
const { txOf } = await import("../server/ontology/packs/build.ts");
const { objectId } = await import("../shared/ontology/ids.ts");
const { refreshUser } = await import("../server/today/service.ts");
const { todayView } = await import("../shared/today.ts");
const { translate } = await import("../shared/i18n/index.ts");
const { invalidateLiveCache } = await import("../server/ontology/live-cache.ts");
type Ctx = import("../server/store.ts").Context;

const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneByOrFail({ workspaceId: ws, role: "owner" });
const owner: Ctx = { workspaceId: ws, userId: ownerRow.userId, role: "owner" };

// 集成：标准读动作 + Meta 的标准写动作
const defs = fake.integrations();
const writes = STANDARD_WRITE_ACTIONS.filter((a) => a.platform === "meta").map((a) => ({ name: a.name, title: a.name, description: "", method: a.method, path: a.path, input: a.input, effect: "write" }));
await addResource(owner, "integration", defs.meta.name, { ...defs.meta.data, actions: [...(defs.meta.data.actions as unknown[]), ...writes] }, defs.meta.secret);
for (const p of ["shopify", "ga4", "google_ads"] as const) await addResource(owner, "integration", defs[p].name, defs[p].data, defs[p].secret);
const coreId = await publishDtcCore(owner, (def) => {
  const campaign = def.types.find((x) => x.name === "campaign")!;
  campaign.properties.push({ name: "account_id", title: "所属账户编号", type: "identifier" }, { name: "daily_budget", title: "日预算", type: "currency" });
  const [meta] = campaign.sources!;
  meta.input.fields = "id,account_id,name,status,daily_budget";
  Object.assign(meta.map, { account_id: "/account_id", daily_budget: { path: "/daily_budget", scale: 0.01 } });
  def.actions = adActions(txOf("zh"), "meta");
});
seedDouble11(fake);
for (const c of fake.meta.campaigns) Object.assign(c, { account_id: FAKE_IDS.metaAccount.slice(4), daily_budget: "50000" });
// m2 本来就暂停了
fake.meta.campaigns.find((c) => c.id === metaCampaignId("m2"))!.status = "PAUSED";
const oid = (id: string) => objectId(ws, "campaign", `meta|${metaCampaignId(id)}`);

const p = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "kumi-today", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(p.status, 201, p.text);
const kumiTurn = (i: ScriptInput) => /你是 Kumi/.test(i.system);
const jsonOf = (c: string) => JSON.parse(c.slice(c.indexOf("{")));
const posts = () => fake.callsOf("meta").filter((c) => c.method === "POST");

// 一条规则提醒：3 个广告活动（带编号与这次的数）
const now = Date.now();
await repo(OntoRules).insert({ id: "r_jobs", workspaceId: ws, ontologyId: coreId, createdBy: owner.userId, title: "Meta 活动 ROAS 连续走低", when: JSON.stringify({ type: "campaign", where: "metric('platform_roas', 'yesterday') < 1" }), check: "daily@09:00", then: "[]", limits: "{}", status: "active", snoozedUntil: null, expiresAt: null, pausedReason: null, failures: 0, followers: "[]", muted: "[]", snoozes: "{}", nextCheckAt: now + 3_600_000, lastCheckAt: null, createdAt: now, updatedAt: now });
const items = [
  { oid: oid("m1"), title: "双11 Meta m1", values: { "metric:platform_roas@yesterday": 0.81, "metric:spend@yesterday": 120.5 } },
  { oid: oid("m2"), title: "双11 Meta m2", values: { "metric:platform_roas@yesterday": 0.5, "metric:spend@yesterday": 80 } },
  { oid: oid("m3"), title: "双11 Meta m3", values: { "metric:platform_roas@yesterday": 0.92, "metric:spend@yesterday": 64.25 } },
];
await repo(Notifications).insert({ id: "ntf_jobs", workspaceId: ws, userId: owner.userId, kind: "ontology_rule", actorId: "system", assetId: coreId, data: JSON.stringify({ name: "公共本体", assetKind: "ontology", ruleId: "r_jobs", runId: "rr1", title: "Meta 活动 ROAS 连续走低", typeTitle: "广告活动", event: "enter", count: 3, items }), createdAt: now - 3_600_000, readAt: null });
await refreshUser(owner, { now, full: false });

const home = await app.request("/home/today");
assert.equal(home.status, 200, home.text);
const ruleItem = home.body.items.find((x: any) => x.kind === "rule");
assert.ok(ruleItem, JSON.stringify(home.body));
const zh = todayView(ruleItem, { tr: (s, q) => translate("zh", s, q), locale: "zh", now });
const promptOf = (id: string) => (zh.actions.find((a) => a.id === id) as any).prompt as string;

async function ask(input: string, script: (i: ScriptInput, n: number) => any) {
  const seen: ScriptInput[] = [];
  model.setScript("kumi-today", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    seen.push(i);
    return script(i, seen.length - 1);
  });
  invalidateLiveCache(ws);
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  return { seen, sid, runId: r.body.runId as string };
}

test("规则提醒连同对象编号与这次的数存进「今天」；按钮带上这一条，发给 Kumi 的是不带名单的短句", () => {
  assert.deepEqual(ruleItem.data.objects.map((x: any) => x.oid), [oid("m1"), oid("m2"), oid("m3")]);
  assert.equal(ruleItem.data.objects[0].values["metric:platform_roas@yesterday"], 0.81);
  assert.equal(promptOf("prepare_pause"), "准备暂停「Meta 活动 ROAS 连续走低」提醒的 3 个广告活动");
  assert.equal(promptOf("look"), "看看「Meta 活动 ROAS 连续走低」提醒的 3 个广告活动");
});

test("「准备暂停」：系统先取「今天」那一条、再按编号一次批量暂停——一张确认卡（已经暂停的跳过并写明），点一次允许，平台上逐个暂停；不问编号", async () => {
  fake.reset();
  const { seen, sid, runId } = await ask(promptOf("prepare_pause"), (i) => ({ text: "暂停好了 2 个；m2 本来就是暂停的，跳过了。" }));
  const w = await app.waitRun(runId, (r) => r.status === "awaiting_approval" || r.status !== "running");
  assert.equal(w.status, "awaiting_approval", JSON.stringify(w).slice(0, 800));
  assert.equal(seen.length, 0, "确认卡出来之前没有问模型（系统代答两轮）");
  const a = w.actions[0];
  assert.equal(a.name, "本体动作 · 暂停广告活动");
  const batch = a.preview.data.ontologyAction.batch;
  assert.deepEqual(batch.objects.map((x: any) => x.title), ["双11 Meta m1", "双11 Meta m3"]);
  assert.equal(batch.objects[0].tail, metaCampaignId("m1").slice(-4), "编号尾号区分同名的");
  assert.deepEqual(batch.skipped.map((x: any) => x.title), ["双11 Meta m2"]);
  assert.deepEqual(a.preview.editable, ["/objects"], "可以取消勾选");
  assert.equal(posts().length, 0, "确认前不调平台");
  const d = await app.request(`/actions/${a.id}/decision`, "POST", { approved: true });
  assert.equal(d.status, 200, d.text);
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  assert.deepEqual(posts().map((c) => c.path).sort(), [`/meta/v21.0/${metaCampaignId("m1")}`, `/meta/v21.0/${metaCampaignId("m3")}`].sort());
  assert.equal(fake.meta.campaigns.find((c) => c.id === metaCampaignId("m3"))!.status, "PAUSED");
  // 模型这时才第一次被问到：前面是系统做的两步（today_brief、批量暂停），结果里是做成了几个、跳过了谁
  assert.equal(seen.length, 1);
  assert.equal(seen[0].toolResults.length, 2);
  const out = jsonOf(seen[0].toolResults[1].content);
  assert.equal(out.batch, true);
  assert.deepEqual(out.done.map((x: any) => x.title), ["双11 Meta m1", "双11 Meta m3"]);
  assert.deepEqual(out.skipped.map((x: any) => x.title), ["双11 Meta m2"]);
  assert.match(JSON.stringify(seen[0].messages), /准备暂停/, "隐藏提示说明是首页点进来的");
  // 用户气泡就是那句短话
  const detail = (await app.request(`/sessions/${sid}`)).body;
  const user = detail.messages.find((m: any) => m.role === "user");
  assert.match(JSON.stringify(user.data?.content ?? user.content), /准备暂停「Meta 活动 ROAS 连续走低」提醒的 3 个广告活动/);
  assert.doesNotMatch(JSON.stringify(detail.messages), /Campaign ID|贴给我|活动编号.*给我/);
});

test("「看看」：开对话直接出名单表（数字引用结果、核对通过），回答下面给「准备暂停」；模型不再重算", async () => {
  const { seen, runId, sid } = await ask(promptOf("look"), () => ({ text: "3 个活动昨天 ROAS 都低于 1，m2 最低（0.5）。" }));
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  assert.equal(seen[0].toolResults.length, 2, "模型第一次被问到时名单表已经出来了");
  const detail = (await app.request(`/sessions/${sid}`)).body;
  const card = detail.messages.find((m: any) => m.role === "toolResult" && m.data?.toolName === "show_card");
  assert.equal(card.data.details.kind, "card");
  assert.equal(card.data.details.card.type, "table");
  assert.equal(card.data.details.verification.status, "verified", JSON.stringify(card.data.details.verification));
  assert.deepEqual(card.data.details.card.data.columns.map((c: any) => c.label), ["广告活动", "ROAS（昨天）", "花费（昨天）"]);
  assert.equal(card.data.details.card.data.rows.length, 3);
  const ev = await repo(Events).find({ where: { workspaceId: ws, runId, type: "fast_answer" } });
  assert.equal(ev.length, 1);
  assert.deepEqual(JSON.parse(ev[0].data).nextSteps, [{ label: "准备暂停", prompt: promptOf("prepare_pause") }]);
});

test("已达成目标的「看看」：系统先取首页同一份结果（目标进度），模型第一次被问到时就拿着它，不再重算、不再查背景（r14：78 秒 → 一轮）", async () => {
  // 首页「今天」里加一条已达成的目标（检测结果直接写进这个人的那一行）
  const { HomeToday } = await import("../server/db/entities.ts");
  const { todayItem } = await import("../shared/today.ts");
  const row = await repo(HomeToday).findOneByOrFail({ workspaceId: ws, userId: owner.userId });
  const goal = todayItem({ kind: "goal", ontologyId: coreId, goal: "10 月 Meta ROAS 目标 2.5", metric: "ROAS（平台口径）", status: "met", direction: "at_least", target: 2.5, actual: 2.73, projected: 2.7, daysLeft: 12, format: "ratio", at: now });
  await repo(HomeToday).update({ workspaceId: ws, userId: owner.userId }, { items: JSON.stringify([...JSON.parse(row.items), goal]) });
  try {
    const look = todayView(goal, { tr: (s, q) => translate("zh", s, q), locale: "zh", now }).actions[0] as any;
    const { seen, runId } = await ask(look.prompt, () => ({ text: "10 月 Meta 的 ROAS 2.73，已达成目标 2.50。" }));
    const done = await app.waitRun(runId);
    assert.equal(done.status, "completed", done.error);
    assert.equal(seen.length, 1, "只问了模型一次");
    assert.equal(seen[0].toolResults.length, 1, "模型第一次被问到时目标进度已经取好了");
    const brief = jsonOf(seen[0].toolResults[0].content);
    assert.equal(brief.items.length, 1);
    assert.equal(brief.items[0].kind, "goal");
    assert.equal(brief.items[0].sentence, "ROAS 2.73，已达成目标 2.50", "和首页同一句");
    assert.equal(brief.items[0].data.actual, 2.73);
    const hidden = JSON.stringify(seen[0].messages);
    assert.match(hidden, /目标/);
    assert.doesNotMatch(hidden, /名单表格展示给用户了/, "目标没有名单表，提示不说出过表");
  } finally {
    await repo(HomeToday).update({ workspaceId: ws, userId: owner.userId }, { items: row.items });
  }
});

test("问「今天有什么要注意的」：系统先取首页同一份结果，句子一字不差；问具体指标的照原路径", async () => {
  const { seen, runId } = await ask("今天有什么要注意的？", () => ({ text: "今天最要注意的是：3 个广告活动：Meta 活动 ROAS 连续走低。" }));
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  assert.equal(seen[0].toolResults.length, 1);
  const brief = jsonOf(seen[0].toolResults[0].content);
  const homeTitles = home.body.items.map((x: any) => todayView(x, { tr: (s, q) => translate("zh", s, q), locale: "zh", now }).title);
  assert.deepEqual(brief.items.map((x: any) => x.sentence), homeTitles, "和首页同一份、同样的句子");
  assert.match(JSON.stringify(seen[0].messages), /不要拿今天到现在的数和昨天全天比/);
  // 问具体指标：不走「今天」
  const other = await ask("昨天 Meta 花了多少", () => ({ text: "好" }));
  await app.waitRun(other.runId);
  assert.ok(!other.seen[0].toolResults.some((r) => /今天/.test(r.content) && /sentence/.test(r.content)), "没有代答 today_brief");
});

// 验收前真实复测 r14 P0-3：对话里「准备暂停」，状态只取到一部分，模型据此说「3 个都已暂停，无需暂停」、没出确认卡。
// 暂停前服务端按编号实时核对每一个：取不到状态的标「状态未知」也列进确认卡，让人确认；仍在投的照常列；工具说明叫模型别凭先前读到的状态跳过
test("r14 P0-3：批量暂停时这次取不到状态——不跳过、不拒绝，列进确认卡并标「状态未知」；确认后逐个暂停", async () => {
  fake.reset();
  for (const c of fake.meta.campaigns) if (c.id !== metaCampaignId("m2")) c.status = "ACTIVE";
  const three = [oid("m1"), oid("m2"), oid("m3")];
  const { seen, runId } = await ask("把上周 ROAS 最差的 3 个广告活动准备暂停，先给我确认", (i) => {
    // r14 原文的查询参数（run_36d8e645…）
    if (i.toolResults.length === 0) return { calls: [{ id: "c_q", name: "query_objects", args: { type: "campaign", where: { _oid: { in: three } }, select: ["name", "status", "daily_budget", "external_id", "account"] } }] };
    if (i.toolResults.length === 1) {
      // 接着读状态的请求都失败（平台慢 / 出错）：只有写请求能过
      fake.fail.meta = { status: 500, match: (c) => c.method === "GET" && /\/campaigns/.test(c.path) };
      return { calls: [{ id: "c_p", name: "onto_pause_campaign", args: { objects: three } }] };
    }
    return { text: "好了。" };
  });
  try {
    const w = await app.waitRun(runId, (r) => r.status === "awaiting_approval" || r.status !== "running");
    assert.equal(w.status, "awaiting_approval", JSON.stringify(w).slice(0, 1200));
    const desc = String(seen[0].toolDefs.find((t: any) => (t.function?.name ?? t.name) === "onto_pause_campaign")?.function?.description ?? "");
    assert.match(desc, /按编号逐个实时核对/, "工具说明：服务端执行前按编号实时核对");
    const batch = w.actions[0].preview.data.ontologyAction.batch;
    assert.deepEqual(batch.objects.map((x: any) => x.oid), three, JSON.stringify(batch));
    assert.ok(batch.objects.every((x: any) => x.unknown === true), JSON.stringify(batch.objects));
    assert.deepEqual(batch.skipped, []);
    const d = await app.request(`/actions/${w.actions[0].id}/decision`, "POST", { approved: true });
    assert.equal(d.status, 200, d.text);
    const done = await app.waitRun(runId);
    assert.equal(done.status, "completed", done.error);
    assert.equal(posts().length, 3, "确认后逐个暂停（状态未知的也按用户确认执行）");
  } finally {
    delete fake.fail.meta;
  }
});

test("模型自己用 objects 批量调：一张卡、跳过不满足条件的；拒绝时平台上什么都不改", async () => {
  fake.reset();
  for (const c of fake.meta.campaigns) if (c.id !== metaCampaignId("m2")) c.status = "ACTIVE";
  const { runId } = await ask("把 m4 和 m2 都停了", (i) => (i.toolResults.length === 0 ? { calls: [{ id: "c_b", name: "onto_pause_campaign", args: { objects: [oid("m4"), oid("m2")] } }] } : { text: "好的，没有暂停。" }));
  const w = await app.waitRun(runId, (r) => r.status === "awaiting_approval" || r.status !== "running");
  assert.equal(w.status, "awaiting_approval");
  const batch = w.actions[0].preview.data.ontologyAction.batch;
  assert.deepEqual(batch.objects.map((x: any) => x.title), ["双11 Meta m4"]);
  assert.deepEqual(batch.skipped.map((x: any) => x.title), ["双11 Meta m2"]);
  await app.request(`/actions/${w.actions[0].id}/decision`, "POST", { approved: false });
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  assert.equal(posts().length, 0);
});

// pause-no-action（docs/product-review/pause-no-action/）：r14 原句「准备暂停，先给我确认」约一半次数只出名单卡、把暂停做成下一步按钮，
// 没调用暂停动作——根因是几处给模型的说明互相打架（说明里「每个对象各调一次」与动作工具的 objects 批量；库存提醒叫它「建议暂停（要用户确认）」）。
test("pause-no-action：说明不再互相打架——「准备暂停 / 先给我确认」同一次回答里直接调写工具（确认卡就是确认），不再说「每个对象各调一次」；库存提醒不叫它只「建议」", async () => {
  const { KUMI_PROMPT } = await import("../server/engine/kumi.ts");
  const line = KUMI_PROMPT.split("\n").find((l) => l.includes("改外部平台"))!;
  assert.doesNotMatch(line, /每个对象各调一次/, "不与动作工具的 objects 批量说法冲突");
  assert.match(line, /确认后再执行时[\s\S]*确认卡就是给他过目和确认的那一步/, "用户要先确认时确认卡就是确认");
  assert.doesNotMatch(line, /准备暂停|先给我确认/, "不照抄测试原句当例子（fix/generalize-check）");
  assert.match(line, /下一步按钮/, "不把写操作做成下一步按钮");
  const attach = (await import("node:fs")).readFileSync(new URL("../server/ontology/context/attach.ts", import.meta.url), "utf8");
  const ctxTools = (await import("node:fs")).readFileSync(new URL("../server/ontology/context/tools.ts", import.meta.url), "utf8");
  for (const src of [attach, ctxTools]) assert.doesNotMatch(src, /pausing needs the user's confirmation/, "库存提醒不再叫它只建议暂停、等用户确认");
});

// pause-no-action：拒绝后模型说「系统拦下了」、又提议再试——拒绝带理由时工具结果只有理由（「Tool call blocked: 不要这样做」），看不出是用户拒绝的
test("pause-no-action：确认卡上拒绝（带理由）——工具结果写明是用户拒绝、没执行、到此为止；界面仍认成「你拒绝了」", async () => {
  fake.reset();
  for (const c of fake.meta.campaigns) if (c.id !== metaCampaignId("m2")) c.status = "ACTIVE";
  const { seen, runId } = await ask("把 m1 和 m3 准备暂停，先给我确认", (i) => (i.toolResults.length === 0 ? { calls: [{ id: "c_r", name: "onto_pause_campaign", args: { objects: [oid("m1"), oid("m3")] } }] } : { text: "你没有确认，没有暂停。" }));
  const w = await app.waitRun(runId, (r) => r.status === "awaiting_approval" || r.status !== "running");
  assert.equal(w.status, "awaiting_approval");
  const d = await app.request(`/actions/${w.actions[0].id}/decision`, "POST", { approved: false, reason: "不要这样做" });
  assert.equal(d.status, 200, d.text);
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  assert.equal(posts().length, 0);
  const res = seen[1].toolResults[0].content;
  assert.match(res, /用户拒绝了本次工具调用/, res);
  assert.match(res, /不要这样做/, "用户的理由照带");
  assert.match(res, /没有执行/);
  assert.match(res, /不要再调用/);
  assert.match(res, /不是被系统拦下/);
  const { toolFailure } = await import("../shared/tool-error.ts");
  assert.deepEqual(toolFailure(res), { kind: "denied" }, "步骤行仍是「你拒绝了」");
});

// pause-no-action：query_objects 按编号读 3 个广告活动也整页翻（r14：20 秒到时、3 条都回来仍标 truncated）——最近取到过的对象按主键下推，取全了不标不全
test("pause-no-action：query_objects 按编号读——最近取到过的按主键下推（不整页翻），要的都取回来了不标 truncated", async () => {
  fake.reset();
  // 先取一次全部广告活动（记下编号 → 主键；对话里 compute_metric 取活动名时同样会记下）
  const first = await ask("列出广告活动", (i) => (i.toolResults.length === 0 ? { calls: [{ id: "c_all", name: "query_objects", args: { type: "campaign" } }] } : { text: "好" }));
  assert.equal((await app.waitRun(first.runId)).status, "completed");
  fake.reset();
  const three = [oid("m1"), oid("m2"), oid("m3")];
  // r14 原文的查询参数
  const { seen, runId } = await ask("这 3 个现在什么状态", (i) => (i.toolResults.length === 0 ? { calls: [{ id: "c_q", name: "query_objects", args: { type: "campaign", where: { _oid: { in: three } }, select: ["name", "status", "daily_budget"] } }] } : { text: "好" }));
  assert.equal((await app.waitRun(runId)).status, "completed");
  const out = jsonOf(seen[1].toolResults[0].content);
  assert.deepEqual(out.rows.map((r: any) => r._oid).sort(), [...three].sort());
  assert.equal(out.truncated, false);
  const gets = fake.callsOf("meta").filter((c) => c.method === "GET" && /\/campaigns$/.test(c.path));
  assert.ok(gets.length >= 1, JSON.stringify(fake.callsOf("meta").map((c) => c.path)));
  for (const g of gets) assert.match(String((g as any).query?.filtering ?? ""), /IN/, "按主键下推（filtering id IN），不整页翻：" + JSON.stringify(g));
});
