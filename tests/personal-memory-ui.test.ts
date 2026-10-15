// 个人记忆的界面（静态渲染）：个性化页的来源说明、清空确认的说法、一条记忆的行（类别、来源链接、改 / 删按钮）、
// 会话里「已更新记忆」那一行、工具步骤名（个人记忆的 remember / forget_memory）、数据与存储里的工作空间开关（所有者 / 其他人）。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { clearConfirmText, memorySourceText, MemoryRow, WorkspaceMemorySwitch } from "../src/features/settings/PersonalizationPage.tsx";
import { MemoryNoticeLine, memoryNoticeText } from "../src/features/conversation/MemoryNotice.tsx";
import { createLabeler } from "../src/features/conversation/labels.ts";
import { personalMemoryEnabled } from "../src/features/settings/DataPage.tsx";
import { SETTINGS_LABEL } from "../src/features/settings/nav.ts";

const item = (over: Record<string, unknown> = {}) =>
  ({ id: "um_1", content: "用户的周报喜欢用表格", category: "preference", origin: "auto", confidence: 80, createdAt: 1, confirmedAt: Date.now(), source: { sessionId: "session_1", title: "投放周报" }, ...over }) as any;

test("设置分区名：个性化", () => {
  assert.equal(SETTINGS_LABEL.personalization, "个性化");
});

test("来源说明：来自哪段对话 / 已删除的对话 / 你修改过 / 你让 Kumi 记住的", () => {
  assert.equal(memorySourceText(item()), "来自「投放周报」");
  assert.equal(memorySourceText(item({ source: { deleted: true } })), "来自已删除的对话");
  assert.equal(memorySourceText(item({ origin: "user" })), "你修改过");
  assert.equal(memorySourceText(item({ origin: "agent", source: null })), "你在对话里让 Kumi 记住的");
  assert.equal(memorySourceText(item({ source: null })), "");
});

test("清空确认：写明条数、摘要也清掉、无法恢复", () => {
  assert.match(clearConfirmText(1), /^关于你的 1 条记忆会被删除，以往对话的摘要也会清掉，无法恢复/);
  assert.match(clearConfirmText(7), /7 条/);
});

test("一条记忆：类别、内容、来源是能点的链接、更新时间、改 / 删按钮；来源对话删了不是链接", () => {
  const html = renderToStaticMarkup(h(MemoryRow, { item: item(), onSaved() {}, onDelete() {} }));
  assert.match(html, /data-memory-item/);
  assert.match(html, /偏好/);
  assert.match(html, /用户的周报喜欢用表格/);
  assert.match(html, /<button[^>]*><span class="min-w-0 truncate">来自「投放周报」<\/span><\/button>/);
  assert.match(html, /更新于/);
  assert.match(html, /aria-label="修改这条记忆"/);
  assert.match(html, /aria-label="删除这条记忆"/);
  const gone = renderToStaticMarkup(h(MemoryRow, { item: item({ source: { deleted: true } }), onSaved() {}, onDelete() {} }));
  assert.match(gone, /<span>来自已删除的对话<\/span>/);
});

test("会话里「已更新记忆」：一行安静的状态 + 管理记忆", () => {
  assert.equal(memoryNoticeText(1), "已更新记忆（1 条）");
  assert.equal(memoryNoticeText(3), "已更新记忆（3 条）");
  const html = renderToStaticMarkup(h(MemoryNoticeLine, { count: 3, onManage() {} }));
  assert.match(html, /role="status"/);
  assert.match(html, /已更新记忆（3 条）/);
  assert.match(html, /<button[^>]*>管理记忆<\/button>/);
  // 走查 s6：贴着被裁掉的消息内容（表格表头）时看起来像压在内容上——做成有底色、有边框的独立小条，和上方内容隔开
  assert.match(html, /data-memory-notice[^>]*class="[^"]*\bmt-2\b/);
  assert.match(html, /class="[^"]*rounded-full[^"]*border[^"]*bg-surface/);
});

test("工具步骤名：个人记忆的 remember 用内容开头；forget_memory 删个人记忆写「删除记忆」、Agent 记忆仍是「停用记忆」", () => {
  const label = createLabeler([]);
  assert.equal(label("remember", { content: "用户希望用日语回复客户邮件" }).name, "记住「用户希望用日语回复客户邮件」");
  assert.equal(label("remember", { title: "时区", content: "东京" }).name, "保存「时区」");
  assert.equal(label("forget_memory", { id: "um_abc" }).name, "删除记忆");
  assert.equal(label("forget_memory", { id: "memory_abc" }).name, "停用记忆");
});

test("个人记忆的工作空间开关只在「个性化」里（一致性审查附录 A-7）：所有者的开关写明计入用量；数据与存储、Kumi 助手里不再有", () => {
  assert.equal(personalMemoryEnabled({} as any), true);
  assert.equal(personalMemoryEnabled({ personalMemory: { enabled: false } } as any), false);
  const html = renderToStaticMarkup(h(WorkspaceMemorySwitch, { enabled: true, busy: false, onChange() {} }));
  assert.match(html, /role="switch"[^>]*aria-checked="true"|aria-checked="true"[^>]*role="switch"/);
  assert.match(html, /计入用量（「记忆整理」）/);
  assert.match(html, /整个工作空间/);
});
