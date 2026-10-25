// 按需同步的界面逻辑（src/features/ontology/syncModel.ts、确认卡 SyncCard；设计 §5、§6）：
// 确认卡的几行（同步什么、回填、预计条数与容量、之后、连接、随时停；估不出 / 不限 / 会超过容量）；本体页一行的现状；每种状态的标签与按钮；通知文案与去向。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { translate } from "../shared/i18n/index.ts";
import { SYNC_ACTION_LABEL, syncActions, syncUserText, syncCardRows, syncRowStatus, syncState, syncRangeText, countText, actionLabel } from "../src/features/ontology/syncModel.ts";
import { SyncCardView } from "../src/features/cards/bodies/SyncCard.tsx";
import { notificationTarget, notificationText } from "../src/app/notifications.ts";
import type { SyncCardData } from "../shared/ontology/sync-card.ts";
import type { SyncView } from "../shared/ontology/sync.ts";

const card = (o: Partial<SyncCardData> = {}): SyncCardData => ({
  metric: "MER（扣退款）",
  items: [
    { type: "order", title: "订单", platforms: ["Shopify"], kind: "event", already: false },
    { type: "ad_spend_daily", title: "每日广告花费", platforms: ["Meta", "Google Ads"], kind: "event", already: false },
  ],
  from: "2025-09-25",
  months: 13,
  estimate: { rows: 32_000, used: 1200, limit: 500_000, percent: 0.0664, over: false, minutes: 6 },
  platforms: ["Shopify", "Meta", "Google Ads"],
  ...o,
});

test("确认卡：同步什么、回填、预计（条数、占套餐存储额度、用时）、之后、用谁的连接、谁能用、随时停", () => {
  const { rows, note, warnings } = syncCardRows(card());
  assert.deepEqual(rows.map((r) => r[0]), ["同步", "回填", "预计", "之后", "用谁的连接", "谁能用", "随时停"]);
  assert.equal(rows[0][1], "订单（Shopify）、每日广告花费（Meta、Google Ads）");
  assert.equal(rows[1][1], "从 2025/9/25 起（约 13 个月）；从最近的日期往前补，补好的部分先能用");
  assert.equal(rows[2][1], "约 32,000 条，占套餐存储额度的 7%（同步后 33,200 / 500,000 条） · 回填约 6 分钟");
  assert.equal(rows[3][1], "每小时更新最近 3 天，每天重新核对最近 35 天（退款、取消、平台回补）");
  assert.equal(rows[4][1], "你的 Shopify、Meta、Google Ads 连接");
  assert.equal(rows[5][1], "能用本体的成员都能用这些数据算");
  assert.equal(note, "邮箱、手机这类个人信息不存");
  assert.deepEqual(warnings, []);
});

test("确认卡：估不出条数、套餐不限、会超过容量、有一项已在同步", () => {
  assert.match(syncCardRows(card({ estimate: { rows: null, used: 10, limit: 50_000, percent: null, over: false, minutes: null } })).rows[2][1], /^条数开始同步后才知道；套餐存储额度已用 10 \/ 50,000 条$/);
  assert.equal(syncCardRows(card({ estimate: { rows: 900, used: 10, limit: null, percent: null, over: false, minutes: 1 } })).rows[2][1], "约 900 条（你的套餐不限存储条数） · 回填不到 1 分钟");
  const over = syncCardRows(card({ estimate: { rows: 60_000, used: 1000, limit: 50_000, percent: 1, over: true, minutes: 12 } }));
  assert.match(over.warnings[0], /会超过套餐存储额度/);
  const already = card({ items: [{ type: "order", title: "订单", platforms: ["Shopify"], kind: "event", already: true }, { type: "customer", title: "客户", platforms: ["Shopify"], kind: "entity", already: false }] });
  const r = syncCardRows(already).rows;
  assert.equal(r[0][1], "客户（Shopify）；订单 已在同步，不重复");
  assert.equal(r[3][1], "每天整体更新一次");
  // 静态渲染：几行都在，没有表达式与类型名
  const html = renderToStaticMarkup(h(SyncCardView, { data: card() }));
  assert.match(html, /要算「MER（扣退款）」，需要先把下面的数据同步到 Kumi。/);
  assert.match(html, /邮箱、手机这类个人信息不存/);
  assert.doesNotMatch(html, /ad_spend_daily/);
  assert.doesNotMatch(html, /本体对象/, "不用「本体对象」这个术语");
  assert.match(html, /<a [^>]*href="#\/ontology\/core\?open=sync"[^>]*>在「同步到 Kumi 的数据」里暂停/, "「随时停」能点，直接打开同步抽屉");
});

const view = (o: Partial<SyncView> = {}): SyncView => ({
  type: "order",
  title: "订单",
  platforms: ["Shopify"],
  kind: "event",
  status: "ready",
  windowFrom: "2025-09-25",
  coveredFrom: "2025-09-25",
  coveredTo: "2026-10-25",
  rows: 32_100,
  asOf: Date.UTC(2026, 9, 25, 1, 0),
  nextAt: Date.UTC(2026, 9, 25, 2, 0),
  etaSeconds: null,
  progress: { done: 396, total: 396 },
  ...o,
});

test("每种状态：标签、色调、一句话、按钮（成员没有按钮）", () => {
  const filling = view({ status: "backfilling", coveredFrom: "2026-08-01", progress: { done: 86, total: 396 }, etaSeconds: 300 });
  assert.deepEqual([syncState(filling).label, syncState(filling).tone, syncState(filling).detail], ["回填中", "info", "已回填 86 / 396 天，预计还要约 5 分钟"]);
  assert.deepEqual(syncActions(filling, true), { primary: null, more: ["pause", "stop"] });
  const ready = view();
  assert.equal(syncState(ready).label, "已同步");
  assert.match(syncState(ready).detail, /^数据截至 .+ · 下次更新 .+$/);
  assert.deepEqual(syncActions(ready, true), { primary: null, more: ["refresh", "pause", "stop"] });
  assert.equal(syncRangeText(ready), "2025/9/25 至 2026/10/25 · 32,100 条");
  // 点了「立即更新」、这次更新还没跑完：写「正在更新」，不给再点一次
  const updating = view({ updating: true });
  assert.deepEqual([syncState(updating).label, syncState(updating).tone], ["正在更新", "info"]);
  assert.match(syncState(updating).detail, /^正在取最新的数据 · 数据截至 /);
  assert.deepEqual(syncActions(updating, true), { primary: null, more: ["pause", "stop"] });
  const err = view({ status: "error", error: { code: "not_connected", message: "{platform} 的连接失效或还没连接（同步用的是 {name} 的连接）", params: { platform: "Shopify", name: "Aki" }, next: { kind: "connect", connectUrl: "#/connections/integrations?id=x" } } });
  assert.deepEqual([syncState(err).label, syncState(err).tone, syncState(err).detail], ["出错", "err", "Shopify 的连接失效或还没连接（同步用的是 Aki 的连接）。重新连好后会自动接着同步"]);
  // 连接失效：主按钮去连接；连好以后要能「重试」接着同步
  assert.deepEqual(syncActions(err, true), { primary: "connect", more: ["resume", "takeover", "stop"] });
  // 同步用的就是你自己的连接：不给「换成用我的连接」
  assert.deepEqual(syncActions({ ...err, syncUser: { id: "u1", name: "林夏", me: true } }, true), { primary: "connect", more: ["resume", "stop"] });
  assert.equal(syncUserText({ ...err, syncUser: { id: "u1", name: "林夏", me: true } }), "用你的连接");
  assert.equal(syncUserText({ ...err, syncUser: { id: "u2", name: "周岚" } }), "用 周岚 的连接");
  assert.deepEqual(syncActions(view({ status: "error", error: { code: "member_left", message: "x", next: { kind: "takeover" } } }), true).primary, "takeover");
  assert.deepEqual(syncActions(view({ status: "error", error: { code: "platform", message: "x", next: { kind: "retry" } } }), true).primary, "resume");
  assert.equal(actionLabel("resume", view({ status: "error" })), "重试");
  const quota = view({ status: "paused", pausedReason: "quota" });
  assert.equal(syncState(quota).tone, "warn");
  assert.deepEqual(syncActions(quota, true), { primary: "plan", more: ["resume", "stop"] });
  const paused = view({ status: "paused", pausedReason: "user", paused: { by: "林夏", at: Date.UTC(2026, 9, 25, 16, 12) } });
  assert.equal(actionLabel("resume", paused), "恢复");
  assert.match(syncState(paused).detail, /^林夏 .+ 暂停 · 已同步的数据照常能算，不再更新$/, "写明谁、什么时候暂停的");
  // 日文「暂停」是一時停止，不和「停止して削除」混
  assert.equal(SYNC_ACTION_LABEL.pause, "sync::暂停");
  assert.equal(translate("ja", SYNC_ACTION_LABEL.pause), "一時停止");
  assert.deepEqual(syncActions(paused, false), { primary: null, more: [] });
  assert.equal(countText(1234), "1,234");
});

test("本体页一行：没有同步的不显示；回填中、要处理、都已更新", () => {
  assert.equal(syncRowStatus([]), null);
  assert.deepEqual(syncRowStatus([view(), view({ type: "c", status: "backfilling" })]), { text: "2 类数据 · 1 类回填中", warn: false });
  assert.deepEqual(syncRowStatus([view(), view({ type: "c", status: "error" })]), { text: "2 类数据 · 1 类要处理", warn: true });
  assert.deepEqual(syncRowStatus([view()]), { text: "1 类数据 · 都已更新", warn: false });
});

test("通知：回填完 / 出错 / 暂停的文案；点开去公共本体并打开同步抽屉", () => {
  const n = (data: Record<string, unknown>) => ({ kind: "ontology_sync" as const, actorName: "", data: data as never, assetId: "onto_1", assetAvailable: true });
  assert.equal(notificationText(n({ status: "done", title: "订单" })), "「订单」已同步到 Kumi，可以接着问了");
  assert.equal(notificationText(n({ status: "failed", title: "订单", note: { message: "平台连续 {n} 次没响应，同步已暂停", params: { n: 3 } } })), "「订单」同步出错：平台连续 3 次没响应，同步已暂停");
  assert.deepEqual(notificationTarget(n({ status: "done" })), { name: "ontologyCore", open: "sync" });
  // 回填完、Kumi 已在原对话里接着回答：写明已经答了，点开去那个对话
  const cont = n({ status: "done", title: "订单、每日广告花费", sessionId: "sess_1", continued: true });
  assert.equal(notificationText(cont), "「订单、每日广告花费」已同步完，Kumi 已在原来的对话里接着回答");
  assert.deepEqual(notificationTarget(cont), { name: "chat", sessionId: "sess_1" });
  assert.deepEqual(notificationTarget(n({ status: "failed", sessionId: "sess_1" })), { name: "ontologyCore", open: "sync" }, "出错、暂停的仍去同步抽屉");
});

test("卡片出处：读同步数据的指标写「已同步 · 含 X」，「怎么算的」写同步到 Kumi 的数据与截至时间", async () => {
  const { metricSourceOf } = await import("../server/engine/cards/sources.ts");
  const { sourceLabel: sourceText } = await import("../src/features/cards/sources.ts");
  const { dataText } = await import("../src/features/cards/explain.ts");
  const value = { metric: { name: "mer", summary: "x" }, provenance: { title: "MER（扣退款）", perspective: "ours", version: 1, scope: "core", mode: "stored", synced: true, asOf: Date.UTC(2026, 9, 25, 1), platforms: ["Shopify", "Meta"] }, rows: [], total: { value: 1 } };
  const m = metricSourceOf(value)!;
  assert.equal(m.synced, true);
  assert.equal(sourceText({ stepId: "s", label: "x", metric: m } as never, "zh"), "MER（扣退款） · 自有口径 · 已同步 · 含 Shopify、Meta");
  assert.match(dataText(m as never, "zh").text, /^同步到 Kumi 的 Shopify、Meta 数据 · 截至 /);
});

test("卡片：同步数据还在回填时，卡片下面写明只含哪天以后", async () => {
  const { metricSourceOf } = await import("../server/engine/cards/sources.ts");
  const { sourceNotes } = await import("../src/features/cards/sources.ts");
  const value = { metric: { name: "mer" }, provenance: { title: "MER（扣退款）", perspective: "ours", version: 1, scope: "core", mode: "stored", synced: true, platforms: ["Shopify"] }, sync: { status: "backfilling", coveredFrom: "2026-08-01", through: "2026-10-25", etaSeconds: 300, types: ["订单"] }, rows: [], total: { value: 1 } };
  const m = metricSourceOf(value)!;
  assert.deepEqual(m.syncPartial, { from: "2026-08-01", backfilling: true, etaSeconds: 300, to: "2026-10-25" });
  const notes = sourceNotes([{ stepId: "s", label: "x", metric: m } as never], "zh");
  assert.ok(notes.some((n) => /还在同步历史数据：这次只算了 .*8.*1.*–.*10.*25.*，预计还要约 5 分钟/.test(n)), JSON.stringify(notes));
  const { syncingSources } = await import("../src/features/cards/explain.ts");
  assert.equal(syncingSources([{ stepId: "s", label: "x", metric: m } as never]), true, "卡片出处的提醒写「回填中」，不写「没取全」");
});

test("卡片：归因没对上的订单写明笔数与金额", async () => {
  const { metricSourceOf } = await import("../server/engine/cards/sources.ts");
  const { sourceNotes } = await import("../src/features/cards/sources.ts");
  const value = { metric: { name: "roas" }, provenance: { title: "ROAS（自有口径）", perspective: "ours", version: 1, scope: "core", mode: "stored", synced: true, platforms: ["Shopify", "Meta"] }, attribution: { unmatched: 3, ambiguous: 2, unmatchedAmount: 330, currency: "CNY", type: "订单", target: "广告活动" }, rows: [], total: { value: 1 } };
  const m = metricSourceOf(value)!;
  const notes = sourceNotes([{ stepId: "s", label: "x", metric: m } as never], "zh");
  assert.ok(notes.some((n) => /3 笔订单（.*330.*）没对上广告活动，不算进分子/.test(n)), JSON.stringify(notes));
  assert.ok(notes.some((n) => /2 笔订单的活动参数对上了不止一个广告活动/.test(n)), JSON.stringify(notes));
});

test("抽屉：回填进度条按比例填充（墨靛实心、只动 transform）", async () => {
  const { SyncItem } = await import("../src/features/ontology/SyncDrawer.tsx");
  const html = renderToStaticMarkup(h(SyncItem, { v: view({ status: "backfilling", progress: { done: 80, total: 366 }, etaSeconds: 120 }), canManage: true, onChanged: () => {} }));
  assert.match(html, /data-sync-progress-fill[^>]*class="[^"]*bg-accent-ink/);
  assert.match(html, /transform:\s*scaleX\(0\.2[12]/);
  assert.match(html, /aria-valuenow="80"/);
});

test("回填完接着回答的那条消息：不画成用户气泡，画成居中的系统提示", async () => {
  const { buildSyncDoneMessage } = await import("../shared/sync-done.ts");
  const { splitUserContent } = await import("../shared/references.ts");
  const { buildTurns } = await import("../src/features/conversation/model.ts");
  const { SyncDoneNote } = await import("../src/features/conversation/SyncDoneNote.tsx");
  const content = buildSyncDoneMessage("数据同步完成了（订单、每日广告花费），按完整数据接着回答：「过去 12 个月 MER」", { types: ["订单", "每日广告花费"] });
  assert.deepEqual(splitUserContent(content).syncDone, { types: ["订单", "每日广告花费"] });
  const turns = buildTurns({
    messages: [{ id: "u1", role: "user", content, data: { role: "user", content }, runId: "r1", createdAt: 1 }] as any,
    running: false,
    partial: "",
    tools: {},
    approvals: [],
    notices: [],
    error: null,
    label: (() => ({ name: "x", kind: "tool" })) as any,
  });
  assert.deepEqual(turns[0].user!.syncDone, { types: ["订单", "每日广告花费"] });
  const html = renderToStaticMarkup(h(SyncDoneNote, { info: turns[0].user!.syncDone! }));
  assert.match(html, /订单、每日广告花费已同步完 · Kumi 按完整数据接着回答/);
  assert.match(html, /data-sync-done/);
  assert.doesNotMatch(html, /按完整数据接着回答：「/, "给模型的话不显示");
});

test("要先同步的那一步：后面出了同步确认卡时写中性的「要先同步数据」，不写「没成功，换了做法」、不算失败", async () => {
  const { failureOutcomes } = await import("../src/features/conversation/workLayout.ts");
  const steps = [
    { id: "m", toolName: "compute_metric", name: "算 MER", status: "error", children: [] },
    { id: "s", toolName: "sync_data", name: "同步数据到 Kumi", status: "awaiting", children: [] },
  ] as any[];
  assert.equal(failureOutcomes(steps, true).get("m"), "needs_sync");
  assert.equal(failureOutcomes(steps, false).get("m"), "needs_sync");
  // 后面没有同步确认卡的照旧
  assert.equal(failureOutcomes([steps[0]], false).get("m"), "final");
  const { OUTCOME_LABEL } = await import("../src/features/conversation/WorkCard.tsx");
  assert.equal(OUTCOME_LABEL.needs_sync(), "要先同步数据");
});

test("对话里的回填进度：几类合成一句、整体预计取最慢的一类、用时写「已用」、数字格式和抽屉一致", async () => {
  const { progressText } = await import("../src/features/conversation/toolProgress.ts");
  const p = { since: 0, at: 0, items: [{ platform: "订单", kind: "sync", done: 0, total: 366 }, { platform: "每日广告花费", kind: "sync", done: 80, total: 366, seconds: 60 }] } as any;
  assert.equal(progressText(p, 1000), "正在同步订单、每日广告花费 · 已回填 40 / 366 天 · 预计还要约 1 分钟 · 已用 1 秒");
  const one = { since: 0, at: 0, items: [{ platform: "订单", kind: "sync", done: 80, total: 366 }] } as any;
  assert.equal(progressText(one, 61_000), "正在同步订单 · 已回填 80 / 366 天 · 已用 1 分 01 秒");
});

test("本体摘要与数据状态标签：有同步到 Kumi 的类型时不再说「不保存副本」", async () => {
  const { readFileSync } = await import("node:fs");
  const { ontologySummary, say } = await import("../shared/ontology/readable.ts");
  const { dataModeOf } = await import("../src/features/ontology/contentModel.ts");
  const dtc = JSON.parse(readFileSync(new URL("./fixtures/ontology/dtc-core.json", import.meta.url), "utf8"));
  const live = { ...dtc, types: dtc.types.filter((x: any) => x.origin === "source") };
  const text = (o?: any) => ontologySummary(live, null, o).map((p: any) => say(p)).join("");
  assert.match(text(), /都是实时查询，不保存副本/);
  const synced = text({ synced: ["订单", "每日广告花费"] });
  assert.doesNotMatch(synced, /不保存副本/);
  assert.match(synced, /订单、每日广告花费已同步到 Kumi，其余实时查询/);
  assert.equal(dataModeOf(live).label, "只实时查询");
  const m = dataModeOf(live, null, { synced: true });
  assert.equal(m.label, "实时查询 + 同步到 Kumi");
  assert.doesNotMatch(m.hint, /不保存/);
});

test("对话里的回填状态条：这一轮确认过同步、还在回填时挂在回答下面，写进度与预计；回填完就不显示", async () => {
  const { syncFollowTypes, syncFollowText } = await import("../src/features/ontology/syncModel.ts");
  const result = JSON.stringify({ status: "backfilling", types: [{ type: "order", title: "订单" }, { type: "ad_spend_daily", title: "每日广告花费" }], next: "x" });
  const steps = [
    { id: "m", toolName: "compute_metric", status: "error", result: "x", children: [] },
    { id: "s", toolName: "sync_data", status: "done", result, children: [] },
  ] as any[];
  assert.deepEqual(syncFollowTypes(steps), ["order", "ad_spend_daily"]);
  assert.deepEqual(syncFollowTypes([{ ...steps[1], result: JSON.stringify({ status: "ready", types: [{ type: "order" }] }) }] as any[]), [], "这一步里已经同步完：不挂");
  const views = [view({ type: "order", status: "backfilling", progress: { done: 80, total: 366 }, etaSeconds: 30 }), view({ type: "ad_spend_daily", title: "每日广告花费", status: "backfilling", progress: { done: 120, total: 366 }, etaSeconds: 200 }), view({ type: "customer", title: "客户", status: "backfilling" })];
  assert.equal(syncFollowText(views, ["order", "ad_spend_daily"]), "订单、每日广告花费回填中 · 已回填 100 / 366 天 · 预计还要约 3 分钟");
  assert.equal(syncFollowText([view({ type: "order" }), view({ type: "ad_spend_daily" })], ["order", "ad_spend_daily"]), null, "都回填完：不显示");
});
