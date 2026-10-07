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
  memoryScopeOptionsKey,
  memorySourceLabel,
  memoryTogglePayload,
  toMemoryPayload,
  validateMemory,
} from "../src/features/connections/memory/memory.ts";
import { MemoryCard } from "../src/features/connections/memory/MemoryCard.tsx";
// MemoryDrawer.tsx 经 @/api 在模块顶层读 localStorage（同 tests/app-shell.test.ts 的做法）：
// 先垫一个空实现，再动态 import，让这行赶在 api.ts 求值之前执行。
(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };
const { MemoryDrawerFooter } = await import("../src/features/connections/memory/MemoryDrawer.tsx");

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
  assert.equal(validateMemory({ ...d, name: "x", content: "y", scope: "agent" }, []).agentId, "还没有 Agent，只能保存为「工作空间共享」");
  assert.equal(validateMemory({ ...d, name: "x", content: "y".repeat(10001) }, agents).content, "内容最多 10000 个字");
});

test("toMemoryPayload：编辑时保留 enabled 与 source（裁定 M3-12）；工作空间共享不带 agentId", () => {
  const body = toMemoryPayload({ ...memoryDraftFrom(memories[1], agents), content: "改过的口径" }, memories[1]);
  assert.deepEqual(body, { kind: "memory", name: "指标口径", data: { content: "改过的口径", scope: "agent", agentId: "a1", enabled: false, source: "agent" } });
  const fresh = toMemoryPayload({ name: " 新记忆 ", content: "c", scope: "workspace", agentId: "a1" }, null);
  assert.deepEqual(fresh.data, { content: "c", scope: "workspace", agentId: "", enabled: true, source: "manual" });
  assert.equal(fresh.name, "新记忆");
});

test("memoryTogglePayload：启停开关只改 enabled，其余取最新 GET 到的那一份——不把列表快照里的旧正文发回去（终审 M1，p1 场景 E）", () => {
  const latest = res("m1", "memory", "品牌背景（别处改过标题）", { content: "别处改成的新内容", scope: "workspace", agentId: "", enabled: true, source: "agent" });
  assert.deepEqual(memoryTogglePayload(latest, false), {
    kind: "memory",
    name: "品牌背景（别处改过标题）",
    data: { content: "别处改成的新内容", scope: "workspace", agentId: "", enabled: false, source: "agent" },
  });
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
  // 同一行卡片被网格拉成等高：底栏贴底，几张卡片的底栏才对齐（Task 14 遗留 1）
  assert.match(html, /<footer class="[^"]*\bmt-auto\b/);
});

test("MemoryCard（查看者）：没有开关和编辑删除，显示启用状态", () => {
  const html = card({ canEdit: false, enabled: false });
  assert.doesNotMatch(html, /role="switch"/);
  assert.doesNotMatch(html, /编辑 品牌背景|删除 品牌背景/);
  assert.match(html, />已停用</);
});

test("canSubmitMemory：没打开、预检 M9、忙碌中、没有改动都不能提交（F1，参照 canSubmitConnection）", () => {
  // 新建：还没有改动也能提交（点保存会走到字段校验，不能被这里拦住）
  assert.equal(canSubmitMemory({ open: true, deletedElsewhere: false, saving: false, hasMemory: false, dirty: false }), true);
  // 编辑已有记忆但没有改动：不能提交
  assert.equal(canSubmitMemory({ open: true, deletedElsewhere: false, saving: false, hasMemory: true, dirty: false }), false);
  // 编辑已有记忆且有改动：能提交
  assert.equal(canSubmitMemory({ open: true, deletedElsewhere: false, saving: false, hasMemory: true, dirty: true }), true);
  // 正在保存：即使有改动也不能再提交一次（防止 Enter 重复触发）
  assert.equal(canSubmitMemory({ open: true, deletedElsewhere: false, saving: true, hasMemory: true, dirty: true }), false);
  // 预检 M9：这条记忆已经在别处被删掉，不管有没有改动都不能提交
  assert.equal(canSubmitMemory({ open: true, deletedElsewhere: true, saving: false, hasMemory: true, dirty: true }), false);
  // F3：抽屉已关闭（含退场动画期间）时，哪怕是新建也不能再提交——不然会在 180ms 窗口内发出第二次请求
  assert.equal(
    canSubmitMemory({ open: false, deletedElsewhere: false, saving: false, hasMemory: false, dirty: false }),
    false,
    "抽屉已关闭（含退场动画期间）时不能提交",
  );
});

test("F1：保存按钮的禁用原因是可见文字，不能只靠 title 传达（违反 M3 全局约束）", () => {
  const disabled = renderToStaticMarkup(h(MemoryDrawerFooter, { saving: false, canSubmit: false, saveDisabledReason: "没有需要保存的更改", onCancel() {} }));
  // 可见文字：不在某个属性值里，是页面上能读到的文本节点
  assert.match(disabled, />没有需要保存的更改</);
  // title 可以保留作兜底（不要求删除），但不能是唯一的传达方式——上面那条可见文字断言已经守住这一点
  const enabled = renderToStaticMarkup(h(MemoryDrawerFooter, { saving: false, canSubmit: true, saveDisabledReason: null, onCancel() {} }));
  assert.doesNotMatch(enabled, /没有需要保存的更改/);
});

test("F2：memoryScopeOptionsKey 只在候选范围真的变化时才变——避免每次渲染都是新数组，把 effect 依赖带得每次都重跑", () => {
  const a = memoryFilterOptions(memories, agents);
  const b = memoryFilterOptions(memories, agents);
  assert.notEqual(a, b, "确认这确实是两个不同的数组引用（每次渲染都会重新算）");
  assert.equal(memoryScopeOptionsKey(a), memoryScopeOptionsKey(b), "内容一样时 key 要相等，effect 依赖才不会被这类引用变化触发");
  const fewer = memoryFilterOptions(memories.slice(0, 1), agents);
  assert.notEqual(memoryScopeOptionsKey(a), memoryScopeOptionsKey(fewer), "候选范围真的变了，key 也要跟着变");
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
