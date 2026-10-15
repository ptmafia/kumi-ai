// 自动化运行时 + 通知稳定性修复的界面（产品稳定性审查 I10、M10、M13、M14）：
// 「需要你处理」只有元信息、每行接管 / 删除；只有元信息的详情；通知文字（错过、补跑说明、接管 / 删除）；点不开的通知写清原因（已删除 / 无权限）。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} };
const { AttentionList } = await import("../src/features/automations/AutomationsPage.tsx");
const { RestrictedAutomationView } = await import("../src/features/automations/AutomationDetailPage.tsx");
const { notificationTarget, notificationText } = await import("../src/app/notifications.ts");
const { NotificationRow } = await import("../src/app/NotificationsPopover.tsx");
const M = await import("../src/features/automations/model.ts");
import type { AutomationAttention } from "../shared/automations.ts";

const att: AutomationAttention = { id: "automation_1", title: "每日投放日报", createdBy: "u2", createdByName: "林", pausedReason: { code: "viewer", message: "创建者现在只能查看，不能让 Kumi 运行，自动化暂停了" }, pausedAt: Date.parse("2026-10-14T09:00:00Z") };

test("「需要你处理」：名字（去详情）、创建人、暂停原因与时间；每行接管 / 删除（读屏名字带上是哪一个）", () => {
  const html = renderToStaticMarkup(h(AttentionList, { items: [att], onTakeover: () => {}, onDelete: () => {} }));
  assert.match(html, /需要你处理/);
  assert.match(html, /href="#\/automations\/automation_1"/);
  assert.match(html, /创建人 林/);
  assert.match(html, /暂停于/);
  assert.match(html, /创建者现在只能查看/);
  assert.match(html, /aria-label="接管「每日投放日报」"/);
  assert.match(html, /aria-label="删除「每日投放日报」"/);
});

test("只有元信息的详情：接管 / 删除；写明接管前看不到每次做什么", () => {
  const html = renderToStaticMarkup(h(RestrictedAutomationView, { d: { ...att, trigger: "time", status: "paused", restricted: true }, onTakeover: () => {}, onDelete: () => {} }));
  assert.match(html, /每日投放日报/);
  assert.match(html, /已暂停/);
  assert.match(html, /接管前看不到它每次做什么/);
  assert.match(html, />接管</);
  assert.match(html, />删除</);
  assert.doesNotMatch(html, /每次做</, "没有「每次做」那一行");
});

test("接管确认的说明：会发生什么、原创建人会收到通知并保留查看、接管后仍暂停", () => {
  assert.match(M.takeoverText("林"), /林会收到通知、保留查看/);
  assert.match(M.takeoverText(""), /仍是暂停的/);
  assert.match(M.orphanDeleteText("林"), /林会收到通知/);
});

test("通知文字：错过了一次；补跑完成带上「之前错过的 N 次没有补跑」；接管 / 删除；去处是自动化详情", () => {
  const base = { actorName: "", assetId: "automation_1", assetAvailable: true } as const;
  assert.equal(notificationText({ ...base, kind: "automation", data: { name: "日报", status: "missed", note: { message: "服务当时不在线，错过了这一次；超过 6 小时的不补跑" } } }), "自动化「日报」错过了一次：服务当时不在线，错过了这一次；超过 6 小时的不补跑");
  assert.equal(
    notificationText({ ...base, kind: "automation", data: { name: "日报", status: "done", summary: "ROAS 2.1", note: { message: "服务当时不在线，之前错过的 {n} 次没有补跑，只补了最近这一次", params: { n: 3 } } } }),
    "自动化「日报」完成了：ROAS 2.1 · 服务当时不在线，之前错过的 3 次没有补跑，只补了最近这一次",
  );
  assert.equal(notificationText({ ...base, kind: "automation", data: { name: "日报", status: "done", summary: "ROAS 2.1" } }), "自动化「日报」完成了：ROAS 2.1");
  assert.equal(notificationText({ ...base, kind: "automation_takeover", actorName: "Nathan", data: { name: "日报" } }), "Nathan 接管了你建的自动化「日报」，以后用对方的身份运行");
  assert.equal(notificationText({ ...base, kind: "automation_takeover", actorName: "Nathan", data: { name: "日报", deleted: true } }), "Nathan 删除了你建的自动化「日报」");
  assert.deepEqual(notificationTarget({ ...base, kind: "automation_takeover", data: {} }), { name: "automation", id: "automation_1" });
});

test("点不开的通知：现在看不到了写「无权限」，删了写「已删除」，都不能点", () => {
  const item = { id: "n1", kind: "share" as const, actorName: "Nathan", assetId: "folder_1", data: { name: "投放资料", assetKind: "folder" }, createdAt: Date.now(), read: true };
  const noAccess = renderToStaticMarkup(h(NotificationRow, { item: { ...item, assetAvailable: false, unavailable: "no_access" }, onOpen: () => {} }));
  assert.match(noAccess, /无权限/);
  assert.doesNotMatch(noAccess, /已删除/);
  assert.match(noAccess, / disabled=""/);
  const deleted = renderToStaticMarkup(h(NotificationRow, { item: { ...item, assetAvailable: false, unavailable: "deleted" }, onOpen: () => {} }));
  assert.match(deleted, /已删除/);
  const ok = renderToStaticMarkup(h(NotificationRow, { item: { ...item, assetAvailable: true }, onOpen: () => {} }));
  assert.doesNotMatch(ok, / disabled=""|无权限|已删除/);
});
