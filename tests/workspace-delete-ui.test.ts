/** 「工作空间设置 → 数据与存储」底部的删除工作空间（src/features/settings/DeleteWorkspace.tsx）：只给所有者；弹窗写清会删掉什么、要输入名称才能删。 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DataPage } from "../src/features/settings/DataPage.tsx";
import { DeleteWorkspaceBody, deletedItems, nameMatches } from "../src/features/settings/DeleteWorkspace.tsx";

const page = (role: string, refresh: (() => Promise<void>) | undefined = async () => {}) =>
  renderToStaticMarkup(h(DataPage, { data: { workspace: { id: "w", name: "市场部", role }, settings: { allowPrivateIntegrations: false }, isPlatformAdmin: false } as any, refresh }));

test("只有所有者看得到「删除工作空间」：编辑者、成员、查看者都没有", () => {
  const owner = page("owner");
  assert.match(owner, /<section id="delete-workspace"/);
  assert.match(owner, /<h2[^>]*>删除工作空间<\/h2>/);
  assert.match(owner, /<button[^>]*>删除工作空间<\/button>/);
  assert.match(owner, /不能恢复/);
  for (const role of ["editor", "member", "viewer"]) assert.doesNotMatch(page(role), /delete-workspace|删除工作空间/, role);
});

test("弹窗正文：逐条写清会删掉什么，标签写明要输入的名称，输入框关联说明并自动获得焦点；服务端拒绝的原因用 alert 读出", () => {
  const html = renderToStaticMarkup(h(DeleteWorkspaceBody, { name: "市场部", typed: "", onType: () => {}, error: null, busy: false }));
  for (const s of deletedItems()) assert.ok(html.includes(s), s);
  assert.ok(deletedItems().some((s) => /凭据/.test(s)));
  assert.ok(deletedItems().some((s) => /会话/.test(s)));
  assert.match(html, /<label for="([^"]+)"[^>]*>输入工作空间名称确认<\/label>/);
  const id = html.match(/<label for="([^"]+)"/)![1];
  assert.match(html, new RegExp(`<input[^>]*id="${id}"`));
  const hint = html.match(/<p id="([^"]+)"[^>]*>请输入「市场部」<\/p>/)![1];
  assert.match(html, new RegExp(`aria-describedby="${hint}"`));
  assert.match(html, /autofocus|autoFocus/i);
  assert.doesNotMatch(html, /role="alert"/);
  const err = renderToStaticMarkup(h(DeleteWorkspaceBody, { name: "市场部", typed: "市场部", onType: () => {}, error: "删除失败：有 1 个会话正在运行", busy: true }));
  assert.match(err, /role="alert"[^>]*>删除失败：有 1 个会话正在运行/);
  assert.match(err, /<input[^>]*disabled/);
});

test("名称要完全一致：多一个空格、少一个字都不行", () => {
  assert.equal(nameMatches("市场部", "市场部"), true);
  assert.equal(nameMatches("市场部 ", "市场部"), false);
  assert.equal(nameMatches("市场", "市场部"), false);
  assert.equal(nameMatches("", ""), true);
});

test("弹窗：420 宽（size=sm），取消在左、删除（danger）在右，名称不一致或删除中不能点；删完切到服务端给的下一个工作空间并回首页", () => {
  const src = readFileSync(new URL("../src/features/settings/DeleteWorkspace.tsx", import.meta.url), "utf8");
  assert.match(src, /<DialogContent size="sm">/);
  assert.match(src, /<DialogBody>/);
  assert.match(src, /variant="secondary"[\s\S]*\{t\("取消"\)\}[\s\S]*variant="danger" disabled=\{busy \|\| !ok\}/);
  assert.match(src, /confirmName: typed/);
  assert.match(src, /setWorkspace\(r\.next\.id\)[\s\S]*await refresh\(\)[\s\S]*replaceRoute\(\{ name: "home" \}\)/);
  // 删除中不能关（Esc、遮罩、取消都走 close，busy 时直接返回）
  assert.match(src, /const close = \(\) => \{\s*if \(busy\) return;/);
});
