import test from "node:test";
import assert from "node:assert/strict";
import {
  groupSessionsByDate,
  sessionBadges,
  shouldPoll,
  sessionMenuActions,
  sessionActionDisabledReason,
  sessionMenuReasons,
  DEBUG_PREFIX,
  activityChanged,
  pendingApprovalCount,
  nextPendingSession,
} from "../src/app/sessions.ts";
import { searchEverything } from "../src/app/search.ts";
import { createLatestGate } from "../src/app/gate.ts";
import { canEdit, isOwner } from "../src/app/permissions.ts";

const DAY = 86400000;
const NOW = new Date(2026, 8, 28, 15, 0, 0).getTime();
const s = (id: string, updatedAt: number, extra: Partial<any> = {}) =>
  ({ id, agentId: "a", name: id, archived: 0, createdAt: updatedAt, updatedAt, activeRun: null, ...extra }) as any;

test("groupSessionsByDate：今天 / 近 7 天 / 更早，组内按更新时间倒序，跳过已归档和空组", () => {
  const today0 = new Date(2026, 8, 28).getTime();
  const groups = groupSessionsByDate(
    [
      s("old", today0 - 10 * DAY),
      s("t1", today0 + 1000),
      s("w1", today0 - 2 * DAY),
      s("t2", today0 + 5000),
      s("arch", today0 + 9000, { archived: 1 }),
    ],
    NOW,
  );
  assert.deepEqual(
    groups.map((g) => [g.label, g.items.map((x) => x.id)]),
    [
      ["今天", ["t2", "t1"]],
      ["近 7 天", ["w1"]],
      ["更早", ["old"]],
    ],
  );
});

test("groupSessionsByDate：「近 7 天」包含 6 天前，不含 7 天前", () => {
  const today0 = new Date(2026, 8, 28).getTime();
  const g = groupSessionsByDate([s("d6", today0 - 6 * DAY + 1), s("d7", today0 - 7 * DAY + 1)], NOW);
  assert.deepEqual(g.map((x) => [x.label, x.items.map((i) => i.id)]), [["近 7 天", ["d6"]], ["更早", ["d7"]]]);
});

test("groupSessionsByDate 按 limit 截断总条数", () => {
  const many = Array.from({ length: 40 }, (_, i) => s("s" + i, NOW - i * 1000));
  assert.equal(groupSessionsByDate(many, NOW, 30).flatMap((g) => g.items).length, 30);
});

test("sessionBadges：运行中、待审批（看列表给的运行状态）、调试（看类型）", () => {
  assert.deepEqual(sessionBadges(s("a", 1, { activeRun: "r1", activeRunStatus: "awaiting_approval" })), { running: true, awaitingApproval: true, debug: false, unread: false });
  assert.deepEqual(sessionBadges(s("b", 1, { activeRun: "r2", activeRunStatus: "running" })), { running: true, awaitingApproval: false, debug: false, unread: false });
  assert.deepEqual(sessionBadges(s("c", 1, { name: "改过名的", kind: "debug" })), { running: false, awaitingApproval: false, debug: true, unread: false }, "调试看类型，不看名字");
  assert.equal(sessionBadges(s("e", 1, { name: DEBUG_PREFIX + "助手", kind: "conversation" })).debug, false);
  // 运行状态没给（刚开始运行、列表还没刷新）：只算运行中
  assert.deepEqual(sessionBadges(s("d", 1, { activeRun: "gone" })), { running: true, awaitingApproval: false, debug: false, unread: false });
});

test("shouldPoll：只有「当前没在看的会话」有运行时才轮询（看运行中的会话列表）", () => {
  assert.equal(shouldPoll([s("a", 1, { activeRun: "r" })], "a"), false);
  assert.equal(shouldPoll([s("a", 1, { activeRun: "r" })], null), true);
  assert.equal(shouldPoll([s("a", 1, { activeRun: "r" }), s("b", 1, { activeRun: "r2" })], "a"), true);
  assert.equal(shouldPoll([], null), false);
});

test("activityChanged：运行中的会话增减、运行换了、状态变了才算变化（这时再刷新「最近」）", () => {
  const a = [s("a", 1, { activeRun: "r1", activeRunStatus: "running" })];
  assert.equal(activityChanged(a, [s("a", 1, { activeRun: "r1", activeRunStatus: "running" })]), false);
  assert.equal(activityChanged(a, [s("a", 1, { activeRun: "r1", activeRunStatus: "awaiting_approval" })]), true);
  assert.equal(activityChanged(a, [s("a", 1, { activeRun: "r2", activeRunStatus: "running" })]), true);
  assert.equal(activityChanged(a, []), true);
  assert.equal(activityChanged([], []), false);
});

test("等你处理：数量与「点了去哪」都看运行中会话的运行状态", () => {
  const active = [
    s("old", 1, { activeRun: "r1", activeRunStatus: "awaiting_approval" }),
    s("new", 5, { activeRun: "r2", activeRunStatus: "awaiting_approval" }),
    s("run", 9, { activeRun: "r3", activeRunStatus: "running" }),
  ];
  assert.equal(pendingApprovalCount(active), 2);
  assert.equal(nextPendingSession(active)?.id, "new");
  assert.equal(nextPendingSession([]), null);
});

test("sessionMenuActions：查看者没有操作；导出 JSON 只给编辑者以上（一致性审查附录 A-23）；已归档的显示取消归档", () => {
  assert.deepEqual(sessionMenuActions(s("a", 1), "viewer"), []);
  assert.deepEqual(sessionMenuActions(s("a", 1), "member"), ["rename", "archive", "delete"]);
  assert.deepEqual(sessionMenuActions(s("a", 1), "editor"), ["rename", "export", "archive", "delete"]);
  assert.deepEqual(sessionMenuActions(s("a", 1, { archived: 1 }), "owner"), ["rename", "export", "unarchive", "delete"]);
});

test("sessionActionDisabledReason：运行中不能归档或删除，其它操作不受影响", () => {
  const running = s("a", 1, { activeRun: "r" });
  assert.match(sessionActionDisabledReason("archive", running) ?? "", /运行/);
  assert.match(sessionActionDisabledReason("delete", running) ?? "", /运行/);
  assert.equal(sessionActionDisabledReason("rename", running), null);
  assert.equal(sessionActionDisabledReason("delete", s("b", 1)), null);
});

test("sessionMenuReasons：同一句禁用原因只在最后一个用到它的项下面写一次，前面的项指向那一行（M3 验收，预检 M6）", () => {
  const running = s("a", 1, { activeRun: "r" });
  const why = "会话正在运行，请先停止运行";
  assert.deepEqual(sessionMenuReasons(["rename", "export", "archive", "delete"], running), [
    { action: "rename", reason: null, noteUnder: null },
    { action: "export", reason: null, noteUnder: null },
    { action: "archive", reason: why, noteUnder: "delete" },
    { action: "delete", reason: why, noteUnder: "delete" },
  ]);
  // 菜单里只剩一个禁用项时，原因就写在它下面
  assert.deepEqual(
    sessionMenuReasons(["export", "archive"], running).map((r) => r.noteUnder),
    [null, "archive"],
  );
  // 不在运行：都没有原因
  assert.ok(sessionMenuReasons(["rename", "export", "archive", "delete"], s("b", 1)).every((r) => r.reason === null && r.noteUnder === null));
});

test("searchEverything：不区分大小写；Agent 按名称或描述匹配（会话走服务端搜索，见 search-dialog.test.ts）", () => {
  const data = {
    resources: [
      { id: "a1", kind: "agent", name: "Landing 助手", data: { description: "", status: "ready" } },
      { id: "a2", kind: "agent", name: "周报生成器", data: { description: "汇总落地页数据", status: "ready" } },
      { id: "t1", kind: "tool", name: "落地页工具", data: {} },
    ],
  } as any;
  assert.deepEqual(searchEverything(data, "落地页").agents.map((x) => x.id), ["a2"]);
  assert.deepEqual(searchEverything(data, "landing").agents.map((x) => x.id), ["a1"]);
});

test("searchEverything：空查询给 Agent（最多 6 个）；草稿只列我能编辑的", () => {
  const data = { resources: Array.from({ length: 9 }, (_, i) => ({ id: "a" + i, kind: "agent", name: "A" + i, data: { status: "ready" } })) } as any;
  assert.equal(searchEverything(data, "  ").agents.length, 6);
  // 草稿只列我能编辑的（发布规范）：只能查看的看不到草稿
  const drafts = { resources: [{ id: "d1", kind: "agent", name: "D1", permission: "view", data: {} }, { id: "d2", kind: "agent", name: "D2", permission: "edit", data: {} }] } as any;
  assert.deepEqual(searchEverything(drafts, "").agents.map((x) => x.id), ["d2"]);
});

test("createLatestGate：只有最后一次 begin 的 token 是最新的（防止切换工作空间后旧响应覆盖新数据）", () => {
  const g = createLatestGate();
  const t1 = g.begin();
  const t2 = g.begin();
  assert.equal(g.isLatest(t1), false);
  assert.equal(g.isLatest(t2), true);
});

test("permissions", () => {
  assert.equal(canEdit("viewer"), false);
  assert.equal(canEdit("editor"), true);
  assert.equal(isOwner("editor"), false);
  assert.equal(isOwner("owner"), true);
});
