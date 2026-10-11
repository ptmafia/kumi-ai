// 自动规则通知的文案与去处（本体 P1 N5）：「标题 · N 个类型：名字」最多列 3 个；暂停带原因句子；点开去会话或本体概览（?rules=）。
import test from "node:test";
import assert from "node:assert/strict";
import { notificationTarget, notificationText, type NotificationItem } from "../src/app/notifications.ts";
import { parseHash, toHash } from "../src/app/routes.ts";

const n = (o: Partial<NotificationItem>): NotificationItem => ({ id: "n", kind: "ontology_rule", actorName: "", assetId: "ontology_1", assetAvailable: true, data: {}, createdAt: 0, read: false, ...o });

test("ontology_rule：标题 · N 个类型：名字；超过 3 个写「等」；没有类型（整体指标）只写名字", () => {
  const items = (k: number) => Array.from({ length: k }, (_, i) => ({ oid: "o" + i, title: "活动" + (i + 1) }));
  assert.equal(notificationText(n({ data: { title: "ROAS 连续走低", typeTitle: "广告活动", count: 2, items: items(2) } })), "ROAS 连续走低 · 2 个广告活动：活动1、活动2");
  assert.equal(notificationText(n({ data: { title: "T", typeTitle: "广告活动", count: 7, items: items(7) } })), "T · 7 个广告活动：活动1、活动2、活动3 等");
  assert.equal(notificationText(n({ data: { title: "花费超了", count: 1, items: [{ oid: "metric:spend", title: "花费" }] } })), "花费超了：花费");
  assert.equal(notificationText(n({ data: { title: "T" } })), "自动规则「T」有新的提醒");
});

test("ontology_rule_paused：原因句子、到期、快到期", () => {
  assert.equal(notificationText(n({ kind: "ontology_rule_paused", data: { title: "T", reason: "failed", note: { message: "检查出错：{error}", params: { error: "401" } } } })), "自动规则「T」已暂停：检查出错：401");
  assert.equal(notificationText(n({ kind: "ontology_rule_paused", data: { title: "T", reason: "expired" } })), "自动规则「T」已到期，续期后接着运行");
  assert.equal(notificationText(n({ kind: "ontology_rule_paused", data: { title: "T", reason: "expiring" } })), "自动规则「T」7 天后到期，续期后接着运行");
});

test("点开：有会话去会话；否则去本体概览并带 ?rules=，地址来回一致", () => {
  assert.deepEqual(notificationTarget(n({ data: { ruleId: "rule_1", sessionId: "s1" } })), { name: "chat", sessionId: "s1" });
  const r = notificationTarget(n({ data: { ruleId: "rule_1" } }))!;
  assert.deepEqual(r, { name: "ontologyScene", id: "ontology_1", rules: "rule_1" });
  const hash = toHash(r);
  assert.equal(hash, "#/ontology/ontology_1?rules=rule_1");
  assert.deepEqual(parseHash(hash), r);
});
