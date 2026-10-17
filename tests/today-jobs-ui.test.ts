/**
 * 乔布斯评审（fix/jobs-today）的界面部分：
 *   - 首页「今天」的规则提醒：标题短、名字收进「看名单」（展开看，键盘可达）；
 *   - 批量确认卡：一张卡「暂停 2 个」、列出要暂停的（名字 + 编号尾号）、跳过的写原因；修改时可以取消勾选，参数跟着变；
 *   - 通知：来源写「你的提醒」不写「本体」；摘要里不露时区名（Asia/Shanghai）；
 *   - 规则抽屉的运行记录：一个数字 + 「看名单」，不铺名字墙。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { todayItem, type TodayData } from "../shared/today.ts";

const NOW = Date.now();
const objects = Array.from({ length: 14 }, (_, i) => ({ oid: `o${i}`, title: `【zt】活动 ${i + 1}` }));
const rule = todayItem({ kind: "rule", ruleId: "r1", ontologyId: "o1", title: "Meta 活动 ROAS 连续走低", typeName: "campaign", typeTitle: "广告活动", count: 14, objects, at: NOW - 3600_000 } as TodayData);

test("首页「今天」的规则提醒：标题只写结论，名字收进「看名单（14）」（<details>，键盘可达）", async () => {
  const { TodayRow } = await import("../src/features/home/Today.tsx");
  const html = renderToStaticMarkup(h(TodayRow, { item: rule, busy: false, onAct: () => {}, onDismiss: () => {}, onMute: () => {} }));
  assert.match(html, />14 个广告活动：Meta 活动 ROAS 连续走低</);
  assert.match(html, /<details[^>]*data-today-list/);
  assert.match(html, /<summary[^>]*>[^<]*看名单（14）/);
  assert.equal((html.match(/<li data-today-list-item/g) ?? []).length, 14);
  assert.match(html, /data-today-action="look"/);
  assert.match(html, /data-today-action="prepare_pause"/);
});

const batchPreview = (over: Record<string, unknown> = {}) =>
  ({
    component: "diff",
    data: {
      rows: [],
      ontologyAction: {
        name: "pause_campaign",
        title: "暂停广告活动",
        op: "update",
        typeTitle: "广告活动",
        object: null,
        linksAdded: [],
        linksRemoved: [],
        warnings: [],
        integration: { platform: "meta", name: "Meta Ads", standard: "meta.update_campaign_status" },
        batch: { objects: [{ oid: "a", title: "春季拉新 A", tail: "0001" }, { oid: "c", title: "春季拉新 A", tail: "0003" }], skipped: [{ oid: "b", title: "品牌词 B", message: "不满足前置条件：{rule}", params: { rule: "状态不是已暂停" } }] },
        ...over,
      },
    },
    impact: [],
    editable: ["/objects"],
    schema: { type: "object", properties: { objects: { type: "array", items: { type: "string" } } } },
    fields: {},
    warnings: [],
  }) as never;

test("批量确认卡：标题写动作和个数，按钮「暂停 2 个」；列出名字 + 编号尾号（同名的靠尾号分开），跳过的写原因", async () => {
  const { summarizeApproval } = await import("../src/features/conversation/approvalSummary.ts");
  const s = summarizeApproval("onto_pause_campaign", { objects: ["a", "c", "b"] }, [], batchPreview())!;
  assert.equal(s.title, "暂停广告活动 · 2 个广告活动");
  assert.equal(s.confirm, "暂停 2 个");
  assert.equal(s.confirmEdited, "按勾选的执行");
  const { PreviewPanel } = await import("../src/features/cards/PreviewPanel.tsx");
  const html = renderToStaticMarkup(h(PreviewPanel, { preview: batchPreview(), args: { objects: ["a", "c"] }, editing: false, onArgs: () => {} }));
  assert.match(html, /data-batch-objects/);
  assert.equal((html.match(/<li data-batch-object/g) ?? []).length, 2);
  assert.match(html, /春季拉新 A[\s\S]*…0001[\s\S]*春季拉新 A[\s\S]*…0003/);
  assert.match(html, /另有 1 个跳过了/);
  assert.match(html, /品牌词 B：不满足前置条件：状态不是已暂停/);
  assert.doesNotMatch(html, /role="checkbox"/, "不在修改时不出勾选框");
  // 修改：每行一个勾选框（默认勾上），取消勾选写回 /objects
  const editing = renderToStaticMarkup(h(PreviewPanel, { preview: batchPreview(), args: { objects: ["a"] }, editing: true, onArgs: () => {} }));
  assert.equal((editing.match(/role="checkbox"/g) ?? []).length, 2);
  assert.doesNotMatch(editing, /只能修改下面这些内容/, "批量卡没有别的可改项时不出空的「只能修改」说明");
  assert.equal((editing.match(/aria-checked="true"/g) ?? []).length, 1, "只有还在 objects 里的勾着");
  assert.match(editing, /aria-label="暂停「春季拉新 A（…0001）」"/, "同名的靠尾号区分，读屏也念得出");
  // 不满足前置条件的跳过原因写成句子，不露表达式（独立端口走查：「status != 'paused'」露在卡上）
  const pre = batchPreview({
    props: [{ name: "status", title: "状态", type: "single_select", options: [{ value: "paused", label: "已暂停" }] }],
    batch: { objects: [{ oid: "a", title: "春季拉新 A" }], skipped: [{ oid: "k", title: "夏季促销 K", message: "不满足前置条件：{condition}", params: { condition: "status != 'paused'" } }] },
  });
  const preHtml = renderToStaticMarkup(h(PreviewPanel, { preview: pre, args: { objects: ["a"] }, editing: false, onArgs: () => {} }));
  assert.match(preHtml, /夏季促销 K：只在状态不是 ?「?已暂停」?时才能执行/);
  assert.doesNotMatch(preHtml, /status != /);
  const { toggleBatchObject } = await import("../src/features/cards/PreviewPanel.tsx");
  assert.deepEqual(toggleBatchObject({ objects: ["a", "c"] }, ["a", "c"], "c", false), { objects: ["a"] });
  assert.deepEqual(toggleBatchObject({ objects: ["a"] }, ["a", "c"], "c", true), { objects: ["a", "c"] }, "按卡上的顺序放回");
});

test("通知：自动规则提醒的来源写「你的提醒」；自动化摘要里的时区名（Asia/Shanghai）不露出来", async () => {
  const { NotificationRow } = await import("../src/app/NotificationsPopover.tsx");
  const { notificationText } = await import("../src/app/notifications.ts");
  const ruleN = { id: "n1", kind: "ontology_rule", actorName: "", assetId: "onto_1", assetAvailable: true, read: false, createdAt: NOW, data: { name: "公共本体", assetKind: "ontology", ruleId: "r1", title: "ROAS 连续走低", typeTitle: "广告活动", count: 2, items: [{ oid: "a", title: "A" }, { oid: "b", title: "B" }] } } as never;
  const html = renderToStaticMarkup(h(NotificationRow, { item: ruleN, onOpen: () => {} }));
  assert.match(html, /你的提醒 · /);
  assert.doesNotMatch(html, /本体 · /);
  const auto = { kind: "automation", actorName: "", assetId: "automation_1", assetAvailable: true, data: { name: "每天采集外部信号", assetKind: "automation", status: "done", summary: "外部信号采集简报 · 2026/10/17 07:30（Asia/Shanghai）" } } as never;
  assert.equal(notificationText(auto), "自动化「每天采集外部信号」完成了：外部信号采集简报 · 2026/10/17 07:30");
});

test("规则抽屉的运行记录：一个数字 + 名单另外给（不铺名字墙）", async () => {
  const { runLine, runNames } = await import("../src/features/ontology/rulesModel.ts");
  const run = { id: "x", at: Date.now(), status: "ok", hits: 14, count: 14, objects: objects.slice(0, 10).map((o) => ({ oid: o.oid, title: o.title })), more: 4, baseline: false, notes: [], error: null, recipients: 1, sessionId: null, reviewIds: [], actions: [], cost: null } as never;
  assert.match(runLine(run), /· 提醒了 14 个$/);
  assert.doesNotMatch(runLine(run), /【zt】/);
  assert.deepEqual(runNames(run), { names: objects.slice(0, 10).map((o) => o.title), more: 4 });
  const { RuleRunNames } = await import("../src/features/ontology/RulesDrawer.tsx");
  const html = renderToStaticMarkup(h(RuleRunNames, { run }));
  assert.match(html, /<details[^>]*data-rule-run-names/);
  assert.match(html, /<summary[^>]*>[^<]*看名单/);
  assert.match(html, /还有 4 个/);
});
