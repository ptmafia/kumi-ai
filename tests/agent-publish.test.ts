/**
 * Agent 的「草稿 / 已发布」（走查 K-28 重做，统一规范）：发布是明确的操作——页头「发布」按钮 + 发布前检查 + 写清影响的确认；
 * 已发布后菜单里「改回草稿」+ 影响说明；「保存」只保存内容，「基本信息」里没有状态单选。
 * 实际行为：草稿只有对它有编辑权限的人（含管理权限与工作空间所有者）能用它开始会话（首页也只给他们显示）；
 * 发布后看得到它的成员都能用。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { STATUS_LABEL, draftFromConfig } from "../src/features/agents/model.ts";
import { canStartWith, publishBlockers, unpublishImpact } from "../src/features/agents/publish.ts";
import { EditorHeader } from "../src/features/agents/editor/EditorHeader.tsx";
import { BasicTab } from "../src/features/agents/editor/BasicSections.tsx";

const provider = { id: "p1", kind: "provider", name: "团队默认模型" } as any;
const agent = (o: any = {}) => ({ id: "a1", kind: "agent", name: "周报助手", permission: "manage", data: { prompt: "p", providerId: "p1", status: "draft", subAgentIds: [], ...o } }) as any;

test("状态叫「草稿 / 已发布」", () => {
  assert.deepEqual(STATUS_LABEL, { ready: "已发布", draft: "草稿" });
});

test("publishBlockers：没选模型、模型连接已删、有未保存的更改、名称或提示词为空都列出来；齐了返回空", () => {
  assert.deepEqual(publishBlockers(agent(), [provider], { dirty: false }), []);
  assert.deepEqual(publishBlockers(agent({ providerId: "demo" }), [provider], { dirty: false }), ["还没选模型：在「基本」里选一个模型连接"]);
  assert.deepEqual(publishBlockers(agent({ providerId: "gone" }), [provider], { dirty: false }), ["所选的模型连接已被删除：在「基本」里重新选择"]);
  assert.deepEqual(publishBlockers(agent(), [provider], { dirty: true }), ["有未保存的更改：先保存再发布"]);
  assert.deepEqual(publishBlockers({ ...agent({ prompt: " " }), name: "" }, [provider], { dirty: false }), ["名称为空", "「它负责做什么」为空"]);
});

test("unpublishImpact：写出把它当子 Agent 的父 Agent 数", () => {
  const parent = { id: "a2", kind: "agent", name: "总控", data: { subAgentIds: ["a1"] } } as any;
  assert.equal(unpublishImpact(agent({ status: "ready" }), [parent]).parents, 1);
  assert.equal(unpublishImpact(agent({ status: "ready" }), []).parents, 0);
});

test("canStartWith：已发布的看得到就能用；草稿要对它有编辑权限（含管理）", () => {
  assert.equal(canStartWith({ ...agent({ status: "ready" }), permission: "view" }), true);
  assert.equal(canStartWith({ ...agent(), permission: "edit" }), true);
  assert.equal(canStartWith(agent()), true);
  assert.equal(canStartWith({ ...agent(), permission: "view" }), false);
});

const header = (over: any = {}) =>
  renderToStaticMarkup(
    h(EditorHeader, { name: "周报助手", color: "blue", status: "draft", isNew: false, canEdit: true, savedAt: 1, saving: false, saveDisabledReason: null, onBack() {}, onSave() {}, copyLabel: "复制", onPublish() {}, onUnpublish() {}, ...over }),
  );

test("EditorHeader：草稿时页头有主按钮「发布」，保存是次要按钮；已发布时显示「已发布」、没有「发布」按钮", () => {
  const draft = header();
  assert.match(draft, />发布<\/button>/);
  assert.match(draft, /草稿/);
  const published = header({ status: "ready" });
  assert.doesNotMatch(published, />发布<\/button>/);
  assert.match(published, /已发布/);
});

test("BasicTab：没有状态单选（状态切换不再是表单字段）", () => {
  const form = { draft: draftFromConfig("周报助手", { prompt: "p" }), shown: {}, set() {}, touch() {} } as any;
  const html = renderToStaticMarkup(h(BasicTab, { form, readOnly: false, data: { resources: [], settings: {} } as any, agentId: "a" }));
  assert.doesNotMatch(html, /agent-status-label/);
});

test("worthAnnouncing：发布 / 改回草稿只改了状态，不弹「已载入别处保存的新版本」", async () => {
  const { worthAnnouncing } = await import("../src/features/agents/editor/saveFlow.ts");
  assert.equal(worthAnnouncing(["status"]), false);
  assert.equal(worthAnnouncing(["status", "prompt"]), true);
});
