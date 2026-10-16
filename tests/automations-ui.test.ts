// 自动化的界面（src/features/automations/、确认卡 src/features/cards/bodies/AutomationCard.tsx、通知、⌘K、路由）：
// - 时间怎么说（每天 / 每周几 / 每月几号，和浏览器时区不同时带时区）、检查时间；状态与原因是人话（带实现细节的换成通用说法）；
// - 列表一行：图块、名字与做什么、时间与触发方式、最近一次、状态；暂停时原因写在行里；
// - 详情：做什么 / 时间 / 谁能看；能管的人有「立刻运行一次」（按条件的叫「立刻检查一次」）、暂停 / 恢复、⋯；不能管的只看；
// - 确认卡：时间（下次）、每次做、发给谁（存资产库）、会不会改投放；修改时名字、要求、时刻、存资产库可改；标题「新建自动化「…」」+「创建」；
// - 通知文字与去处；⌘K 按名字搜到；路由来回。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} };
const M = await import("../src/features/automations/model.ts");
const { AutomationRow } = await import("../src/features/automations/AutomationsPage.tsx");
const { AutomationDetailView } = await import("../src/features/automations/AutomationDetailPage.tsx");
const { AutomationCardView } = await import("../src/features/cards/bodies/AutomationCard.tsx");
const { summarizeApproval } = await import("../src/features/conversation/approvalSummary.ts");
const { notificationTarget, notificationText } = await import("../src/app/notifications.ts");
const { searchEverything, searchItems } = await import("../src/app/search.ts");
const { parseHash, toHash } = await import("../src/app/routes.ts");
const { assetRoute } = await import("../src/app/assetRoute.ts");
import type { AutomationCardData, AutomationDetail, AutomationListItem } from "../shared/automations.ts";

const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
const OTHER = TZ === "Asia/Shanghai" ? "UTC" : "Asia/Shanghai";
const item = (o: Partial<AutomationListItem> = {}): AutomationListItem => ({
  id: "automation_1",
  trigger: "time",
  title: "周一投放复盘",
  description: "算上周各渠道花费与 ROAS",
  status: "active",
  pausedReason: null,
  schedule: { freq: "weekly", days: [1], time: "10:00" },
  timezone: TZ,
  nextAt: Date.parse("2026-10-19T02:00:00Z"),
  last: null,
  createdBy: "u1",
  createdByName: "Nathan",
  mine: true,
  canManage: true,
  runNow: "self",
  recipients: 1,
  ...o,
});

test("时间：每天 / 每周几 / 每月几号；和浏览器时区不同时带时区；检查时间", () => {
  assert.equal(M.scheduleText({ freq: "daily", time: "09:00" }, TZ), "每天 09:00");
  assert.equal(M.scheduleText({ freq: "weekly", days: [1], time: "10:00" }, TZ), "每周一 10:00");
  assert.equal(M.scheduleText({ freq: "weekly", days: [1, 4], time: "10:00" }, TZ), "每周一、周四 10:00");
  assert.equal(M.scheduleText({ freq: "weekly", days: [1, 2, 3, 4, 5, 6, 7], time: "08:00" }, TZ), "每天 08:00");
  assert.equal(M.scheduleText({ freq: "monthly", days: [1, 15], time: "08:30" }, TZ), "每月 1、15 号 08:30");
  assert.equal(M.scheduleText({ freq: "daily", time: "09:00" }, OTHER), `每天 09:00（${OTHER}）`);
  assert.equal(M.checkText("daily@09:00", TZ), "每天 09:00 检查");
  assert.equal(M.checkText("hourly", TZ), "每小时检查");
  assert.equal(M.triggerText(item()), "按时间 · 发给我");
  assert.equal(M.triggerText(item({ recipients: 4 })), "按时间 · 发给 4 人");
  assert.equal(M.triggerText(item({ trigger: "condition", ontologyName: "公共本体" })), "按条件 · 公共本体");
});

test("状态与原因：人话；带实现细节的原因换成通用说法；最近一次的写法", () => {
  assert.deepEqual(M.statusOf(item()), { label: "运行中", tone: "ok", reason: "" });
  const paused = M.statusOf(item({ status: "paused", pausedReason: { message: "数据来源的授权过期了，重新连接后可恢复" } }));
  assert.equal(paused.label, "已暂停");
  assert.equal(paused.tone, "warn");
  assert.equal(paused.reason, "数据来源的授权过期了，重新连接后可恢复");
  assert.equal(M.statusOf(item({ status: "paused" })).tone, "neutral");
  assert.equal(M.statusOf(item({ status: "expired" })).label, "已结束");
  assert.equal(M.statusOf(item({ trigger: "condition", status: "expired" })).label, "已到期");
  // 检查出错的原文带字段名、路径：不露
  assert.equal(M.noteText({ message: "检查出错：{error}", params: { error: "fetch /v18.0/act_123/insights failed: OAuthException code 190" } }), "出了点问题，稍后会再试；一直不好就在对话里问 Kumi");
  const now = Date.parse("2026-10-14T03:00:00Z");
  assert.match(M.lastText(item({ last: null }), now).line, /还没运行过/);
  assert.match(M.lastText(item({ last: { at: now - 3600_000, status: "done", summary: "ROAS 2.1" } }), now).line, / · 已完成$/);
  assert.equal(M.lastText(item({ last: { at: now - 3600_000, status: "done", summary: "ROAS 2.1" } }), now).sub, "ROAS 2.1");
  assert.equal(M.lastText(item({ last: { at: now, status: "failed", note: { message: "服务重启打断了这次运行" } } }), now).tone, "warn");
  assert.match(M.lastText(item({ trigger: "condition", last: { at: now, status: "ok", count: 3 } }), now).line, / · 命中 3 个$/);
  assert.match(M.lastText(item({ trigger: "condition", last: { at: now, status: "ok", count: 0 } }), now).line, / · 没有新命中$/);
});

test("筛选与顺序：全部 / 我建的 / 运行中 / 已暂停；有问题的排在最前", () => {
  const xs = [item({ id: "a" }), item({ id: "b", mine: false }), item({ id: "c", status: "paused", pausedReason: { message: "x" } }), item({ id: "d", status: "expired" })];
  assert.deepEqual(M.filterItems(xs, "mine").map((x) => x.id), ["a", "c", "d"]);
  assert.deepEqual(M.filterItems(xs, "active").map((x) => x.id), ["a", "b"]);
  assert.deepEqual(M.filterItems(xs, "paused").map((x) => x.id), ["c", "d"]);
  assert.deepEqual(M.sortItems(xs).map((x) => x.id)[0], "c");
});

test("列表一行：链接到详情；名字、做什么、时间、触发方式、状态；暂停的原因写在行里", () => {
  const html = renderToStaticMarkup(h("ul", null, h(AutomationRow, { it: item() })));
  assert.match(html, /href="#\/automations\/automation_1"/);
  assert.match(html, /周一投放复盘/);
  assert.match(html, /算上周各渠道花费与 ROAS/);
  assert.match(html, /每周一 10:00/);
  assert.match(html, /按时间 · 发给我/);
  assert.match(html, />运行中</);
  const cond = renderToStaticMarkup(h("ul", null, h(AutomationRow, { it: item({ trigger: "condition", status: "paused", pausedReason: { message: "数据来源的授权过期了，重新连接后可恢复" }, check: "daily@09:00", schedule: undefined, ontologyName: "公共本体" }) })));
  assert.match(cond, /每天 09:00 检查/);
  assert.match(cond, /按条件 · 公共本体/);
  assert.match(cond, /已暂停/);
  assert.match(cond, /数据来源的授权过期了，重新连接后可恢复/);
  assert.match(cond, /bg-warn-bg text-warn-fg/, "按条件的图块用暖色");
});

const detail = (o: Partial<AutomationDetail> = {}): AutomationDetail => ({
  ...item(),
  def: { title: "周一投放复盘", instruction: "算上周各渠道花费与 ROAS\n给出下周预算建议", schedule: { freq: "weekly", days: [1], time: "10:00" }, timezone: TZ, recipients: ["u1", "u2"], recipientNames: [{ id: "u1", name: "Nathan" }, { id: "u2", name: "林夏" }], saveToLibrary: true, writes: false, startsAt: null, endsAt: null },
  runs: [
    { id: "r2", slotAt: Date.parse("2026-10-12T02:00:00Z"), startedAt: null, finishedAt: null, status: "running", manual: false, summary: "", recipients: [], assetId: null, assetName: null, sessionId: "s2", note: null, waiting: true },
    { id: "r1", slotAt: Date.parse("2026-10-05T02:00:00Z"), startedAt: null, finishedAt: null, status: "done", manual: true, summary: "上周 ROAS 2.1", recipients: [{ id: "u2", name: "林夏" }], assetId: "msg_1", assetName: "周一投放复盘 10/05", sessionId: "s1", note: null, waiting: false },
  ],
  visibility: "private",
  sharedWith: 1,
  canShare: true,
  ...o,
});
const view = (d: AutomationDetail) => renderToStaticMarkup(h(AutomationDetailView, { d, busy: null, onAct: () => {}, onDelete: () => {}, onShare: () => {} }));

test("详情（按时间）：最近运行（等你确认 → 去确认；完成 → 摘要、发给谁、看报告）；做什么 / 时间 / 谁能看；能管的人有操作", () => {
  const html = view(detail());
  assert.match(html, /<h1[^>]*>周一投放复盘<\/h1>/);
  assert.match(html, /按时间 · 每周一 10:00 · 下次/);
  assert.match(html, />立刻运行一次</);
  assert.match(html, />暂停</);
  assert.match(html, /aria-label="更多操作"/);
  assert.match(html, />等你确认</);
  assert.match(html, /href="#\/c\/s2"[^>]*>去确认</);
  assert.match(html, /上周 ROAS 2.1/);
  assert.match(html, /发给 林夏/);
  assert.match(html, /href="#\/assets\/msg_1"[^>]*>看报告「周一投放复盘 10\/05」</);
  assert.match(html, />手动运行</);
  assert.match(html, /给出下周预算建议/);
  assert.match(html, /Nathan、林夏/);
  assert.match(html, /每次的结果都存一份/);
  assert.match(html, /只出报告，不改投放/);
  assert.match(html, /不过期/);
  assert.match(html, /你和分享给的 1 人/);
});

test("详情：不能管的人只看（没有运行 / 暂停 / ⋯）；暂停时运行按钮不可用并写原因；按条件的叫「立刻检查一次」、有本体链接与规则运行记录", () => {
  const ro = view(detail({ canManage: false }));
  assert.doesNotMatch(ro, /立刻运行一次|aria-label="更多操作"|>暂停</);
  const paused = view(detail({ status: "paused", pausedReason: { message: "连续 {n} 次没跑完，自动化暂停了；处理好原因后点「恢复」", params: { n: 3 } } }));
  assert.match(paused, /<button[^>]*disabled=""[^>]*title="已暂停：先恢复再运行"/);
  assert.match(paused, />恢复</);
  assert.match(paused, /role="note"[^>]*>连续 3 次没跑完，自动化暂停了；处理好原因后点「恢复」</);
  const cond = view(
    detail({
      id: "rule_1",
      trigger: "condition",
      description: "每天 09:00 检查：当出现 ROAS 连续 2 天低于 1 的广告活动时，通知我。",
      check: "daily@09:00",
      schedule: undefined,
      ontologyId: "onto_1",
      ontologyName: "公共本体",
      def: undefined,
      runs: undefined,
      ruleRuns: [{ id: "x", at: Date.parse("2026-10-14T01:00:00Z"), status: "ok", hits: 3, count: 3, objects: [{ oid: "o1", title: "老客召回 I" }], more: 2, baseline: false, notes: [], error: null, recipients: 1, sessionId: null, reviewIds: [], actions: [], cost: null }],
    }),
  );
  assert.match(cond, />立刻检查一次</);
  assert.match(cond, /按条件 · 每天 09:00 检查/);
  assert.match(cond, /href="#\/ontology\/onto_1\?rules=rule_1"/);
  assert.match(cond, /命中 3/);
  assert.match(cond, /已提醒 1 人/);
  assert.match(cond, /能看到「公共本体」的人/);
});

const card = (o: Partial<AutomationCardData> = {}): AutomationCardData => ({
  op: "create",
  title: "周一投放复盘",
  instruction: "算上周各渠道花费、ROAS 与环比",
  schedule: { freq: "weekly", days: [1], time: "10:00" },
  timezone: TZ,
  next: Date.parse("2026-10-19T02:00:00Z"),
  recipients: [{ id: "u1", name: "Nathan", me: true }, { id: "u2", name: "林夏", me: false }],
  saveToLibrary: true,
  writes: false,
  endsAt: null,
  ...o,
});

test("确认卡：时间（下次）、每次做、发给谁 + 存资产库、会不会改投放；修改时可改名字、要求、时刻、存资产库；标题与按钮", () => {
  const args = { title: "周一投放复盘", instruction: "算上周各渠道花费、ROAS 与环比", schedule: { freq: "weekly", days: [1], time: "10:00" }, save_to_library: true };
  const html = renderToStaticMarkup(h(AutomationCardView, { data: card(), args, editing: false, onArgs: () => {} }));
  assert.match(html, /每周一 10:00/);
  assert.match(html, /，下次 /);
  assert.match(html, /算上周各渠道花费、ROAS 与环比/);
  assert.match(html, /发给 你、林夏；同时存到资产库/);
  assert.match(html, /只出报告，不改投放/);
  const writes = renderToStaticMarkup(h(AutomationCardView, { data: card({ writes: true }), args: { ...args, save_to_library: false }, editing: false, onArgs: () => {} }));
  assert.match(writes, /要改投放时每次都停下等你确认/);
  assert.match(writes, /发给 你、林夏</);
  // 修改：改过的时刻跟着参数显示
  const editing = renderToStaticMarkup(h(AutomationCardView, { data: card(), args: { ...args, schedule: { ...args.schedule, time: "11:30" } }, editing: true, onArgs: () => {} }));
  assert.match(editing, /type="time"[^>]*value="11:30"/);
  assert.match(editing, /<textarea[^>]*>算上周各渠道花费、ROAS 与环比<\/textarea>/);
  assert.match(editing, /每次的结果同时存到资产库/);
  const preview = { component: "automation", data: card() as unknown as Record<string, unknown>, impact: [], editable: [], schema: {}, fields: {}, warnings: [] } as never;
  const s = summarizeApproval("create_automation", args, [], preview)!;
  assert.equal(s.title, "新建自动化「周一投放复盘」");
  assert.equal(s.confirm, "创建");
  assert.equal(summarizeApproval("update_automation", args, [], { ...(preview as object), data: card({ op: "update" }) } as never)!.confirm, "保存修改");
});

test("通知：完成写摘要、没跑成写原因（不露实现细节）、暂停写原因；点开去自动化详情", () => {
  const n = (kind: any, data: any) => ({ kind, actorName: "", assetId: "automation_1", assetAvailable: true, data: { name: "周一投放复盘", assetKind: "automation", ...data } });
  assert.equal(notificationText(n("automation", { status: "done", summary: "上周 ROAS 2.1" })), "自动化「周一投放复盘」完成了：上周 ROAS 2.1");
  assert.equal(notificationText(n("automation", { status: "skipped", note: { message: "今天的自动化运行次数用完了（每个工作空间每天 {n} 次），这次没有运行", params: { n: 50 } } })), "自动化「周一投放复盘」这次没有运行：今天的自动化运行次数用完了（每个工作空间每天 50 次），这次没有运行");
  assert.equal(notificationText(n("automation", { status: "failed", note: { message: "没能开始运行：{reason}", params: { reason: "ECONNREFUSED tool_x /srv/a.ts" } } })), "自动化「周一投放复盘」这次没跑完：出了点问题，稍后会再试；一直不好就在对话里问 Kumi");
  assert.equal(notificationText(n("automation_paused", { reason: "member_left", note: { message: "创建者已经离开工作空间，自动化暂停了" } })), "自动化「周一投放复盘」已暂停：创建者已经离开工作空间，自动化暂停了");
  assert.equal(notificationText(n("automation_paused", { reason: "expired" })), "自动化「周一投放复盘」已过有效期，不再运行");
  assert.deepEqual(notificationTarget(n("automation", { status: "done" })), { name: "automation", id: "automation_1" });
  assert.equal(notificationTarget({ ...n("automation", {}), assetAvailable: false }), null, "删掉了就不能点开");
});

test("运行身份：改别人的自动化时确认卡写「保存后将改为以你的身份运行」；在卡上修改时写条件句；自己的不写；通知写谁改的、去哪；不能立刻运行的人没有按钮", () => {
  const args = { title: "周一投放复盘", instruction: "x", schedule: { freq: "weekly", days: [1], time: "10:00" } };
  const sw = renderToStaticMarkup(h(AutomationCardView, { data: card({ op: "update", runAs: { fromName: "林夏", switches: true } }), args, editing: false, onArgs: () => {} }));
  assert.match(sw, /data-run-as-notice="switches"/);
  assert.match(sw, /保存后将改为以你的身份运行，原创建者会收到通知/);
  assert.match(sw, /现在以「林夏」的身份运行/);
  const ed = renderToStaticMarkup(h(AutomationCardView, { data: card({ op: "update", runAs: { fromName: "林夏", switches: false } }), args, editing: true, onArgs: () => {} }));
  assert.match(ed, /改了每次做什么或结果发给谁的话，保存后将改为以你的身份运行/);
  assert.doesNotMatch(renderToStaticMarkup(h(AutomationCardView, { data: card({ op: "update", runAs: { fromName: "林夏", switches: false } }), args, editing: false, onArgs: () => {} })), /data-run-as-notice/, "只改名字：不写");
  assert.doesNotMatch(renderToStaticMarkup(h(AutomationCardView, { data: card({ op: "update" }), args, editing: true, onArgs: () => {} })), /data-run-as-notice/, "自己的：不写");
  const n = (data: any) => ({ kind: "run_as_changed" as any, actorName: "王磊", assetId: "automation_1", assetAvailable: true, data: { name: "周一投放复盘", assetKind: "automation", ...data } });
  assert.equal(notificationText(n({ via: "edit" })), "你的自动化「周一投放复盘」已被 王磊 修改，之后以 王磊 的身份运行");
  assert.equal(notificationText(n({ via: "run" })), "王磊 接管了你的自动化「周一投放复盘」，之后以 王磊 的身份运行");
  assert.deepEqual(notificationTarget(n({ via: "edit" })), { name: "automation", id: "automation_1" });
  const rule = { ...n({ via: "edit", ruleId: "rule_1", title: "ROAS 预警", assetKind: "ontology" }), assetId: "onto_1" };
  assert.equal(notificationText(rule), "你的自动规则「ROAS 预警」已被 王磊 修改，之后以 王磊 的身份运行");
  assert.deepEqual(notificationTarget(rule), { name: "ontologyScene", id: "onto_1", rules: "rule_1" });
  // 立刻运行：运行身份本人、所有者（先确认）有按钮；别的编辑者没有；详情写「运行身份」
  assert.match(view({ ...item(), runNow: "self" } as AutomationDetail), /立刻运行一次/);
  assert.match(view({ ...item({ mine: false }), runNow: "takeover" } as AutomationDetail), /立刻运行一次/);
  const none = view({ ...item({ mine: false }), runNow: "none" } as AutomationDetail);
  assert.doesNotMatch(none, /立刻运行一次/);
  assert.match(none, /运行身份/);
  assert.match(M.runAsTakeoverText("林夏", false), /立刻运行会改为以你的身份运行.*林夏会收到通知/);
});

test("⌘K：「自动化」页面能直达；有搜索词时按名字 / 做什么搜到自动化（按条件的用雷达图标的那一类）", () => {
  const data = { resources: [] } as never;
  const local = searchEverything(data, "定时", { role: "member" });
  assert.ok(local.pages.some((p) => p.key === "automations"));
  const autos = [{ id: "automation_1", title: "周一投放复盘", description: "上周各渠道", trigger: "time" as const }, { id: "rule_1", title: "Meta 投放盯盘", description: "ROAS 连续 2 天低于 1", trigger: "condition" as const }];
  const items = searchItems("盯盘", searchEverything(data, "盯盘", { role: "member" }), { items: [] }, [], autos);
  const hit = items.find((x) => x.group === "automations")!;
  assert.equal(hit.label, "Meta 投放盯盘");
  assert.equal(hit.kind, "automation_condition");
  assert.deepEqual(hit.route, { name: "automation", id: "rule_1" });
  assert.equal(searchItems("", searchEverything(data, "", { role: "member" }), null, [], autos).filter((x) => x.group === "automations").length, 0, "没有搜索词时不列");
});

test("路由：#/automations[?tab=]、#/automations/<id> 来回；资产库里点自动化去详情", () => {
  for (const r of [{ name: "automations" }, { name: "automations", tab: "paused" }, { name: "automation", id: "rule_abc" }, { name: "automation", id: "automation_1" }] as const) assert.deepEqual(parseHash(toHash(r as never)), r);
  assert.deepEqual(parseHash("#/automations?tab=bogus"), { name: "automations" });
  assert.deepEqual(assetRoute("automation", "automation_1"), { name: "automation", id: "automation_1" });
});
