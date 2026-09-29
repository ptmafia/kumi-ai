import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  canSubmitMemory,
  filterMemories,
  memoryDraftFrom,
  memoryDrawerState,
  memoryFilterOptions,
  memoryScopeLabel,
  memorySourceLabel,
  toMemoryPayload,
  validateMemory,
} from "../src/features/connections/memory/memory.ts";
import { MemoryCard } from "../src/features/connections/memory/MemoryCard.tsx";

const res = (id: string, kind: string, name: string, data: any = {}) => ({ id, kind, name, data, workspaceId: "w", hasSecret: false, createdAt: 1, updatedAt: 2 }) as any;

const agents = [res("a1", "agent", "落地页诊断助手"), res("a2", "agent", "周报生成器")];
const memories = [
  res("m1", "memory", "品牌背景", { content: "我们是 B2B", scope: "workspace", agentId: "", enabled: true, source: "manual" }),
  res("m2", "memory", "指标口径", { content: "转化率 = 下单 / 访问", scope: "agent", agentId: "a1", enabled: false, source: "agent" }),
];

test("memoryFilterOptions：全部、工作空间共享、有记忆的各个 Agent（spec §10.6）", () => {
  assert.deepEqual(memoryFilterOptions(memories, agents), [
    { value: "all", label: "全部", count: 2 },
    { value: "workspace", label: "工作空间共享", count: 1 },
    { value: "agent:a1", label: "落地页诊断助手", count: 1 },
  ]);
});

test("filterMemories：按范围和关键词（标题 + 正文）", () => {
  assert.deepEqual(filterMemories(memories, "workspace", "").map((m) => m.id), ["m1"]);
  assert.deepEqual(filterMemories(memories, "agent:a1", "").map((m) => m.id), ["m2"]);
  assert.deepEqual(filterMemories(memories, "all", "下单").map((m) => m.id), ["m2"]);
});

test("memoryScopeLabel / memorySourceLabel", () => {
  assert.equal(memoryScopeLabel(memories[0], agents), "工作空间共享");
  assert.equal(memoryScopeLabel(memories[1], agents), "落地页诊断助手");
  assert.equal(memoryScopeLabel(res("m3", "memory", "x", { scope: "agent", agentId: "gone" }), agents), "Agent 专属");
  assert.equal(memorySourceLabel(memories[1]), "Agent 保存");
});

test("validateMemory：标题 ≤80、内容 1–10000、选 Agent 时 Agent 必须存在", () => {
  const d = memoryDraftFrom(null, agents);
  assert.equal(d.agentId, "a1");
  assert.deepEqual(Object.keys(validateMemory(d, agents)).sort(), ["content", "name"]);
  assert.deepEqual(validateMemory({ ...d, name: "x", content: "y", scope: "agent", agentId: "gone" }, agents), { agentId: "请选择一个 Agent" });
  assert.equal(validateMemory({ ...d, name: "x", content: "y", scope: "agent" }, []).agentId, "还没有 Agent，只能保存为工作空间共享");
  assert.equal(validateMemory({ ...d, name: "x", content: "y".repeat(10001) }, agents).content, "内容最多 10000 个字");
});

test("toMemoryPayload：编辑时保留 enabled 与 source（裁定 M3-12）；工作空间共享不带 agentId", () => {
  const body = toMemoryPayload({ ...memoryDraftFrom(memories[1], agents), content: "改过的口径" }, memories[1]);
  assert.deepEqual(body, { kind: "memory", name: "指标口径", data: { content: "改过的口径", scope: "agent", agentId: "a1", enabled: false, source: "agent" } });
  const fresh = toMemoryPayload({ name: " 新记忆 ", content: "c", scope: "workspace", agentId: "a1" }, null);
  assert.deepEqual(fresh.data, { content: "c", scope: "workspace", agentId: "", enabled: true, source: "manual" });
  assert.equal(fresh.name, "新记忆");
});

const card = (over: any = {}) =>
  renderToStaticMarkup(
    h(MemoryCard, {
      name: "品牌背景",
      content: "我们是 B2B",
      enabled: true,
      scopeLabel: "工作空间共享",
      sourceLabel: "手动添加",
      updatedAt: 1,
      canEdit: true,
      toggling: false,
      onToggle() {},
      onEdit() {},
      onDelete() {},
      ...over,
    }),
  );

test("MemoryCard（可编辑）：开关、编辑、删除；正文先按 6 行截断", () => {
  const html = card();
  assert.match(html, /role="switch"[^>]*aria-checked="true"/);
  assert.match(html, /aria-label="启用 品牌背景"/);
  assert.match(html, /aria-label="编辑 品牌背景"/);
  assert.match(html, /aria-label="删除 品牌背景"/);
  assert.match(html, /line-clamp-6/);
});

test("MemoryCard（查看者）：没有开关和编辑删除，显示启用状态", () => {
  const html = card({ canEdit: false, enabled: false });
  assert.doesNotMatch(html, /role="switch"/);
  assert.doesNotMatch(html, /编辑 品牌背景|删除 品牌背景/);
  assert.match(html, />已停用</);
});

test("canSubmitMemory：只读预检 M9、忙碌中、没有改动都不能提交（F1，参照 canSubmitConnection）", () => {
  // 新建：还没有改动也能提交（点保存会走到字段校验，不能被这里拦住）
  assert.equal(canSubmitMemory({ deletedElsewhere: false, saving: false, hasMemory: false, dirty: false }), true);
  // 编辑已有记忆但没有改动：不能提交
  assert.equal(canSubmitMemory({ deletedElsewhere: false, saving: false, hasMemory: true, dirty: false }), false);
  // 编辑已有记忆且有改动：能提交
  assert.equal(canSubmitMemory({ deletedElsewhere: false, saving: false, hasMemory: true, dirty: true }), true);
  // 正在保存：即使有改动也不能再提交一次（防止 Enter 重复触发）
  assert.equal(canSubmitMemory({ deletedElsewhere: false, saving: true, hasMemory: true, dirty: true }), false);
  // 预检 M9：这条记忆已经在别处被删掉，不管有没有改动都不能提交
  assert.equal(canSubmitMemory({ deletedElsewhere: true, saving: false, hasMemory: true, dirty: true }), false);
});

test("memoryDrawerState：预检 M9——抽屉打开时记下的记忆之后在别处被删掉，标题和保存原因都认得出，不会退回「添加记忆」", () => {
  const opened = memories[0];
  // 正常编辑：memory 还在
  assert.deepEqual(memoryDrawerState(opened, opened, false), { deletedElsewhere: false, title: "品牌背景", saveDisabledReason: "没有需要保存的更改" });
  assert.deepEqual(memoryDrawerState(opened, opened, true), { deletedElsewhere: false, title: "品牌背景", saveDisabledReason: null });
  // 在别处被删掉：memory 变成 null，但 original 还记得标题
  assert.deepEqual(memoryDrawerState(opened, null, false), { deletedElsewhere: true, title: "品牌背景", saveDisabledReason: "这条记忆已被删除，无法保存" });
  assert.deepEqual(memoryDrawerState(opened, null, true), { deletedElsewhere: true, title: "品牌背景", saveDisabledReason: "这条记忆已被删除，无法保存" });
  // 新建：original 一直是 null，不会被误判成"已删除"
  assert.deepEqual(memoryDrawerState(null, null, false), { deletedElsewhere: false, title: "添加记忆", saveDisabledReason: null });
});
