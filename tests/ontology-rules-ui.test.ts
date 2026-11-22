// 自动规则的界面逻辑（本体 P1 N7）：没有规则时「自动规则」一行不出现；抽屉分组；状态、本月计数、运行记录一行；
// 确认卡的试跑 / 现在符合的 / 来源 / 收件人与请 Agent 分析写回参数；通知上的按钮；会话页头一行；确认卡静态渲染不出现表达式。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { groupRules, monthText, ruleStatus, rulesRowStatus, RULES_TITLE, runActionText, runLine, startAutoText, trialText } from "../src/features/ontology/rulesModel.ts";
import { translate } from "../shared/i18n/index.ts";
import { agentOn, backtestLine, currentLine, fireLine, recipientsOf, setAgent, setRecipients, sourcesLine } from "../src/features/cards/bodies/ontologyRuleModel.ts";
import { OntologyRuleView } from "../src/features/cards/bodies/OntologyRule.tsx";
import { ruleNoticeActions } from "../src/app/notifications.ts";
import { automationText } from "../src/features/conversation/AutomationLine.tsx";
import { sessionBadges } from "../src/app/sessions.ts";
import type { RuleListItem, RulePreviewData, RuleRunView } from "../shared/ontology/rules.ts";

const item = (o: Partial<RuleListItem>): RuleListItem => ({
  id: "r1",
  ontologyId: "o1",
  title: "ROAS 连续走低",
  sentence: "每天 09:00 检查：……",
  status: "active",
  snoozedUntil: null,
  expiresAt: null,
  pausedReason: null,
  createdBy: "u1",
  createdByName: "我",
  group: "mine",
  canManage: true,
  canTakeover: false,
  following: false,
  muted: false,
  mySnoozeUntil: null,
  notifyOnly: true,
  hasAuto: false,
  trial: null,
  limits: { agentRunsPerDay: 3, actionsPerRun: 5, actionsPerDay: 10 },
  updatedAt: 0,
  knobs: [],
  month: { notified: 0, agentRuns: 0, agentCost: 0, actions: 0 },
  todayFired: 0,
  lastRunAt: null,
  ...o,
});

test("概览「管理」：没有规则时这一行不出现；有规则写「N 条在运行 · 今天提醒 N 次」，有规则停了用提醒色写原因", () => {
  assert.equal(rulesRowStatus(null), null);
  assert.equal(rulesRowStatus([]), null);
  assert.deepEqual(rulesRowStatus([item({ todayFired: 1 }), item({ id: "r2" }), item({ id: "r3", status: "snoozed" })]), { text: "3 条在运行 · 今天提醒 1 次", warn: false });
  assert.deepEqual(rulesRowStatus([item({}), item({ id: "r2", status: "paused" })]), { text: "1 条在运行 · 1 条已暂停", warn: false }, "自己手动暂停的不算问题");
  const bad = rulesRowStatus([item({}), item({ id: "r2", status: "paused", pausedReason: { code: "failed", message: "检查出错：{error}", params: { error: "401" } } })]);
  assert.deepEqual(bad, { text: "1 条在运行 · 有规则停了：检查出错：401", warn: true });
});

test("抽屉分组：我建的、提醒我的、其他人的；空组不出现", () => {
  const g = groupRules([item({ id: "a", group: "others" }), item({ id: "b" }), item({ id: "c", group: "forMe" })]);
  assert.deepEqual(g.map((x) => [x.title, x.items.map((i) => i.id)]), [["我建的", ["b"]], ["提醒我的", ["c"]], ["其他人的", ["a"]]]);
  assert.deepEqual(groupRules([item({})]).map((x) => x.group), ["mine"]);
});

test("状态、本月计数、运行记录一行", () => {
  assert.equal(ruleStatus(item({})).text, "在运行");
  assert.match(ruleStatus(item({ status: "snoozed", snoozedUntil: Date.parse("2026-10-19T04:00:00Z") })).text, /^静默到 10\/19$/);
  assert.equal(ruleStatus(item({ status: "paused" })).text, "已暂停");
  assert.equal(ruleStatus(item({ status: "expired" })).tone, "warn");
  assert.equal(ruleStatus(item({ muted: true })).text, "在运行 · 不再提醒你");
  assert.equal(monthText({ notified: 14, agentRuns: 6, agentCost: 1.8, actions: 0 }), "本月：提醒 14 次 · 自动分析 6 次（约 $1.80）");
  const run = (o: Partial<RuleRunView>): RuleRunView => ({ id: "x", at: Date.now(), status: "ok", hits: 2, count: 0, objects: [], more: 0, baseline: false, notes: [], error: null, recipients: 0, sessionId: null, reviewIds: [], actions: [], cost: null, ...o });
  assert.match(runLine(run({ count: 1, objects: [{ oid: "c", title: "新品测试 C" }] })), /· 提醒了 1 个$/, "名字收进「看名单」");
  assert.match(runLine(run({ baseline: true, hits: 1 })), /第一次检查，只记下现在符合的 1 个，不补发通知$/);
  assert.match(runLine(run({ status: "skipped", notes: [{ message: "今天的检查次数用完了，1 小时后再查" }] })), /今天的检查次数用完了/);
});

const preview: RulePreviewData = {
  op: "create",
  ontology: { id: "o1", name: "公共本体" },
  title: "ROAS 连续走低",
  sentence: { message: "rule::每天 {time} 检查：{when}，{then}。", params: { time: "09:00", when: { message: "rule::当出现{cond}的{type}时", params: { cond: "ROAS（平台口径）连续 3 天低于 1.5", type: { message: "{text}\u0001lower", params: { text: "广告活动" } } } }, then: { message: "rule::通知{who}", params: { who: { message: "rule::我" } } } } },
  knobs: [{ key: "where:0", label: { message: "{text}", params: { text: "ROAS（平台口径）" } }, value: 1.5, kind: "number" }],
  where: { text: "daysInRow('platform_roas', '<', 1.5) >= 3", knobs: [{ label: { message: "{text}", params: { text: "ROAS（平台口径）" } }, value: 1.5, pos: 26, len: 3 }] },
  backtest: { days: 30, count: 2, fires: [{ day: "2026-10-31", objects: [{ title: "春季拉新 A", owner: "Yuki" }], more: 0 }, { day: "2026-10-17", objects: [{ title: "春季拉新 A" }], more: 0 }] },
  current: { count: 1, titles: ["品牌词 B"], truncated: false },
  recipients: { canOthers: true, owner: false, hasOwner: true },
  agent: { id: "a1", name: "投放分析", on: false, perDay: 3, ask: "" },
  sources: { platforms: ["Meta", "Google Ads"], calls: 2 },
};

test("确认卡：试跑「会提醒 2 次」与每次是谁、现在符合的不补发、数据来源", () => {
  assert.deepEqual(backtestLine(preview.backtest), { text: "按过去 30 天的数据，这条规则会提醒 2 次：", failed: false });
  assert.match(fireLine((preview.backtest as unknown as { fires: never[] }).fires[0]), /春季拉新 A（负责人 Yuki）$/);
  assert.equal(backtestLine({ days: 30, count: 0, fires: [] })!.text, "按过去 30 天的数据，这条规则一次也不会提醒");
  assert.equal(backtestLine({ failed: { message: "试跑没能完成：{reason}", params: { reason: "限流" } } })!.failed, true);
  assert.equal(currentLine(preview.current), "现在符合的 1 个不会再补发通知：品牌词 B");
  assert.equal(sourcesLine(preview.sources), "实时查询 Meta、Google Ads · 每次检查约 2 次调用");
  assert.equal(sourcesLine({ native: true }), "读 Kumi 里的数据，不调用广告平台");
  const html = renderToStaticMarkup(h(OntologyRuleView, { data: preview, args: {}, editing: false, onArgs: () => {} }));
  const plain = html.replace(/<[^>]+>/g, "");
  assert.match(plain, /每天 09:00 检查：当出现 ROAS（平台口径）连续 3 天低于 1.5 的广告活动时，通知我。/);
  assert.match(html, /会提醒 2 次/);
  // 条件表达式只在折叠的「技术细节」里（Task 17）：主视图里不出现
  const tech = /<details data-rule-tech[\s\S]*?<\/details>/.exec(html)?.[0] ?? "";
  assert.match(tech, /daysInRow\(&#x27;platform_roas&#x27;/, "技术细节里有条件表达式");
  assert.doesNotMatch(html.replace(tech, ""), /daysInRow|platform_roas|where/, "主视图里不出现表达式与标识");
  const auto = renderToStaticMarkup(h(OntologyRuleView, { data: { ...preview, auto: { platforms: ["Meta"], actions: ["暂停广告活动"] } }, args: {}, editing: false, onArgs: () => {} }));
  assert.match(auto, /会在没有人确认的情况下改 Meta 里的设置/);
  assert.doesNotMatch(auto, /先试运行/, "不在试运行时不写");
  const trial = renderToStaticMarkup(h(OntologyRuleView, { data: { ...preview, auto: { platforms: ["Meta"], actions: ["暂停广告活动"], trial: true } }, args: {}, editing: false, onArgs: () => {} }));
  assert.match(trial, /先试运行：命中时准备好等你确认/);
});

test("试运行（设计 2026-11-01）：状态写「试运行中」；本来会自动执行几次；开始自动执行的说明写清上限、能撤回；运行记录里标出试运行", () => {
  assert.equal(ruleStatus(item({ trial: { wouldAuto: 0 }, expiresAt: Date.parse("2027-01-30T00:00:00Z") })).text, "试运行中");
  assert.match(trialText({ wouldAuto: 0 }), /命中时先准备好等你确认/);
  assert.match(trialText({ wouldAuto: 3 }), /本来会自动执行 3 次/);
  assert.match(startAutoText({ agentRunsPerDay: 3, actionsPerRun: 5, actionsPerDay: 10 }), /每次最多 5 个、每天最多 10 次.*撤回/);
  assert.equal(runActionText({ title: "春季拉新 A", actionTitle: "暂停广告活动", status: "prepared", trial: true }), "暂停广告活动「春季拉新 A」· 准备好等确认（试运行，本来会自动执行）");
  assert.equal(runActionText({ title: "春季拉新 A", actionTitle: "暂停广告活动", status: "done" }), "暂停广告活动「春季拉新 A」· 已执行");
  for (const l of ["en", "ja"] as const) assert.doesNotMatch(translate(l, "rule::自动执行「{action}」（试运行中：先准备好等你确认）", { action: "X" }), /试运行/, `${l} 有译文`);
});

test("确认卡「修改」：收件人与请 Agent 分析写回参数 then，其余响应不动", () => {
  const args = { when: {}, then: [{ notify: ["creator"] }, { action: "pause", mode: "prepare" }] };
  assert.equal(recipientsOf(args), "creator");
  const owner = setRecipients(args, "owner");
  assert.deepEqual(owner.then, [{ notify: ["owner"] }, { action: "pause", mode: "prepare" }]);
  assert.equal(recipientsOf(owner), "owner");
  const withAgent = setAgent(owner, { id: "a1", ask: "" }, true);
  assert.equal(agentOn(withAgent, "a1"), true);
  assert.deepEqual((withAgent.then as unknown[]).at(-1), { agent: "a1", ask: "看看原因，给出建议" });
  assert.equal(agentOn(setAgent(withAgent, { id: "a1", ask: "" }, false), "a1"), false);
});

test("通知上的按钮：提醒有「看看」「静默 7 天」「不再提醒我」；到期提醒有「续期」；会话页头一行；侧栏标记", () => {
  assert.deepEqual(ruleNoticeActions({ kind: "ontology_rule", data: { ruleId: "r1" }, assetAvailable: true } as never), ["open", "snooze", "mute"]);
  assert.deepEqual(ruleNoticeActions({ kind: "ontology_rule_paused", data: { ruleId: "r1", reason: "expiring" }, assetAvailable: true } as never), ["open", "renew"]);
  assert.deepEqual(ruleNoticeActions({ kind: "ontology_rule_paused", data: { ruleId: "r1", reason: "failed" }, assetAvailable: true } as never), []);
  assert.deepEqual(ruleNoticeActions({ kind: "share", data: {}, assetAvailable: true } as never), []);
  assert.equal(automationText({ ruleId: "r1", ontologyId: "o1", title: "ROAS 连续走低", status: "active", canManage: true, why: { count: 3, titles: ["A", "B"] } }), "由自动规则「ROAS 连续走低」建立 · 这次 3 个：A、B等");
  assert.equal(automationText({ ruleId: "r1", ontologyId: "o1", title: "X", status: "active", canManage: true, why: null }), "由自动规则「X」建立");
  const s = { id: "s", agentId: "a", name: "n", archived: false, activeRun: null, createdAt: 0, updatedAt: 0, kind: "automation" } as never;
  assert.equal(sessionBadges(s).automation, true);
  assert.equal("automation" in sessionBadges({ ...(s as object), kind: "conversation" } as never), false);
});

test("抽屉与「管理」一行的标题是一组规则：英文用复数 Automated rules，日文「自動ルール」，不和单条的「自动规则」共用一个键", () => {
  assert.equal(translate("en", RULES_TITLE), "Automated rules");
  assert.equal(translate("ja", RULES_TITLE), "自動ルール");
  assert.equal(translate("zh", RULES_TITLE), "自动规则");
  assert.notEqual(RULES_TITLE, "自动规则");
});
