// 自动规则的响应在界面上（本体 P1 N6，模型层）：通知写这次做了什么；automation 会话里的说明是 rule_note（自动执行过的对象可撤回）；
// 挂起的确认（没有运行在等）和运行里的确认卡一样出现在最后一轮。
import test from "node:test";
import assert from "node:assert/strict";
import { notificationText, type NotificationItem } from "../src/app/notifications.ts";
import { buildTurns } from "../src/features/conversation/model.ts";
import { createLabeler } from "../src/features/conversation/labels.ts";
import { RULE_NOTE_TYPE } from "../shared/ontology/rules.ts";
import type { ChatMessage } from "../shared/types";

const n = (o: Partial<NotificationItem>): NotificationItem => ({ id: "n", kind: "ontology_rule", actorName: "", assetId: "ontology_1", assetAvailable: true, data: {}, createdAt: 0, read: false, ...o });
const items = [{ oid: "o1", title: "春季拉新 A" }, { oid: "o2", title: "品牌词 B" }];

test("通知：准备了几个等确认、自动执行了几个、提交评审、请了 Agent 分析；准备的过期了写「已过期，没有执行」", () => {
  const base = { title: "ROAS 连续走低", typeTitle: "广告活动", count: 2, items };
  assert.equal(notificationText(n({ data: { ...base, response: { prepared: 2, action: "暂停广告活动" } } })), "ROAS 连续走低 · 2 个广告活动：春季拉新 A、品牌词 B · 准备了 2 个「暂停广告活动」，去确认");
  assert.equal(notificationText(n({ data: { ...base, response: { done: 2, action: "暂停广告活动" } } })), "ROAS 连续走低 · 2 个广告活动：春季拉新 A、品牌词 B · 已自动执行 2 个「暂停广告活动」");
  assert.equal(notificationText(n({ data: { ...base, response: { prepared: 1, action: "暂停广告活动", expired: true } } })), "ROAS 连续走低 · 2 个广告活动：春季拉新 A、品牌词 B · 准备的动作已过期，没有执行");
  assert.equal(notificationText(n({ data: { ...base, response: { review: 1, analysis: true } } })), "ROAS 连续走低 · 2 个广告活动：春季拉新 A、品牌词 B · 已提交 1 个评审 · 已请 Agent 分析");
  // 没有响应：和原来一样
  assert.equal(notificationText(n({ data: base })), "ROAS 连续走低 · 2 个广告活动：春季拉新 A、品牌词 B");
});

const label = createLabeler([] as never, new Map());
const empty = { running: false, partial: "", tools: {}, approvals: [], notices: [], error: null, label };
const note = (id: string, content: string, details: unknown): ChatMessage => ({ id, role: "custom", content, data: { role: "custom", customType: RULE_NOTE_TYPE, content, display: true, details, timestamp: 1 }, createdAt: 1 }) as unknown as ChatMessage;

test("会话：自动规则的说明是 rule_note，自动执行过的对象带撤回；挂起的确认在不运行时也出现在最后一轮", () => {
  const messages = [note("m1", "自动规则「ROAS 连续走低」：\n已自动执行：暂停广告活动「春季拉新 A」", { ruleId: "rule_1", runId: "rrun_1", undo: [{ oid: "o1", title: "春季拉新 A", actionTitle: "暂停广告活动" }] }), note("m2", "已执行：暂停广告活动「品牌词 B」", { ruleId: "rule_1", runId: "rrun_1" })];
  const approvals = [{ actionId: "act_1", name: "本体动作 · 暂停广告活动", tool: "onto_pause_campaign", agentId: "agent_1", args: { object: "o2" }, expiresAt: 2_000_000 }];
  const turns = buildTurns({ ...empty, messages, approvals });
  assert.equal(turns.length, 1);
  const kinds = turns[0].items.map((i) => i.type);
  assert.deepEqual(kinds, ["rule_note", "rule_note", "approvals"]);
  const first = turns[0].items[0];
  assert.ok(first.type === "rule_note");
  if (first.type === "rule_note") {
    assert.equal(first.ruleId, "rule_1");
    assert.equal(first.runId, "rrun_1");
    assert.deepEqual(first.undo, [{ oid: "o1", title: "春季拉新 A", actionTitle: "暂停广告活动" }]);
  }
  const second = turns[0].items[1];
  assert.ok(second.type === "rule_note" && second.undo === undefined);
  // 结构化的说明（N9a-2）：details.text 原样带到界面，按界面语言显示
  const m = { message: "已执行：{item}", params: { item: { message: "{action}「{object}」", params: { action: "暂停广告活动", object: "品牌词 B" } } } };
  const [t3] = buildTurns({ ...empty, messages: [note("m3", "已执行：暂停广告活动「品牌词 B」", { ruleId: "rule_1", runId: "rrun_1", text: m })], approvals: [] });
  const third = t3.items[0];
  assert.ok(third.type === "rule_note" && JSON.stringify(third.msg) === JSON.stringify(m));
});
