/** 资产库前端逻辑（docs/superpowers/specs/2026-10-07-asset-model-design.md §4）：列表请求、打开方式、删除文案；分享对话框与列表页的渲染。 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { browsing, deleteCopy, itemMeta, listPath, openRoute, LIBRARY_KINDS } from "../src/features/assets/library.ts";

const item = (o: any) => ({ id: "a1", kind: "page", name: "方案", description: "", ownerId: "u", ownerName: "张三", visibility: "private", parentId: null, summary: {}, size: 0, permission: "manage", createdAt: 1, updatedAt: 1, deletedAt: null, ...o });

test("listPath：浏览目录按 parentId；搜索与「我的 / 共享 / 回收站」不分目录；类型可以叠加；没选类型时限定资产库类型", () => {
  const all = new URLSearchParams(listPath({ scope: "all", kind: "all", q: "" }).split("?")[1]);
  assert.equal(all.get("kind"), LIBRARY_KINDS.join(","));
  assert.equal(all.get("parentId"), null);
  assert.ok(!LIBRARY_KINDS.includes("memory") && !LIBRARY_KINDS.includes("provider"), "记忆、模型连接不进资产库");
  const inFolder = new URLSearchParams(listPath({ folderId: "f1", scope: "all", kind: "file", q: "" }).split("?")[1]);
  assert.equal(inFolder.get("parentId"), "f1");
  assert.equal(inFolder.get("kind"), "file");
  const search = new URLSearchParams(listPath({ folderId: "f1", scope: "all", kind: "all", q: " 报告 " }).split("?")[1]);
  assert.equal(search.get("q"), "报告");
  assert.equal(search.get("parentId"), null, "搜索看全部");
  const trash = new URLSearchParams(listPath({ folderId: "f1", scope: "trash", kind: "all", q: "" }).split("?")[1]);
  assert.equal(trash.get("scope"), "trash");
  assert.equal(trash.get("parentId"), null);
  assert.equal(browsing({ scope: "all", q: "" }), true);
  assert.equal(browsing({ scope: "mine", q: "" }), false);
});

test("openRoute：目录进目录、应用进应用页、会话进会话、Agent 进编辑器，其余进资产详情", () => {
  assert.deepEqual(openRoute({ id: "f", kind: "folder" }), { name: "assets", folderId: "f" });
  assert.deepEqual(openRoute({ id: "x", kind: "app" }), { name: "app", ref: "res:x" });
  assert.deepEqual(openRoute({ id: "s", kind: "conversation" }), { name: "chat", sessionId: "s" });
  assert.deepEqual(openRoute({ id: "g", kind: "agent" }), { name: "agent", agentId: "g" });
  assert.deepEqual(openRoute({ id: "m", kind: "message" }), { name: "asset", assetId: "m" });
  assert.deepEqual(openRoute({ id: "t", kind: "table" }), { name: "asset", assetId: "t" });
});

test("删除文案：可恢复的类型进回收站（目录说明连同内容）；应用说明先下线；回收站里是彻底删除", () => {
  assert.equal(deleteCopy(item({ kind: "page" })).confirmLabel, "移到回收站");
  assert.match(deleteCopy(item({ kind: "folder" })).description, /目录里的内容一起/);
  assert.match(deleteCopy(item({ kind: "app" })).description, /先下线/);
  assert.equal(deleteCopy(item({ kind: "agent" })).confirmLabel, "确认删除");
  assert.equal(deleteCopy(item({ kind: "page", deletedAt: 5 })).confirmLabel, "彻底删除");
});

test("itemMeta：类型 + 文件名 / 行数 / 下线状态", () => {
  assert.equal(itemMeta(item({ kind: "file", summary: { fileName: "a.pdf" } })), "文件 · a.pdf");
  assert.equal(itemMeta(item({ kind: "table", summary: { rows: 3 } })), "数据表 · 3 行");
  assert.equal(itemMeta(item({ kind: "app", summary: { unpublishedAt: 1 } })), "应用 · 已下线");
  assert.equal(itemMeta(item({ kind: "message" })), "消息");
});

test("AssistantText：给了 onSave 才显示「存到资产库」", async () => {
  const { AssistantText } = await import("../src/features/conversation/Messages.tsx");
  const base = { markdown: "你好", streaming: false, createdAt: 1, showTokens: false };
  assert.match(renderToStaticMarkup(h(AssistantText, { ...base, onSave: () => {} })), /aria-label="存到资产库"/);
  assert.doesNotMatch(renderToStaticMarkup(h(AssistantText, base)), /存到资产库/);
});
