/** K-34：分享对话框按类型换词（应用「可以使用 / 可以修改」、Agent「可以使用 / 可以编辑」）；「分享目录时…」只在目录上说；成员改动与链接的生效方式分开写 */
import test from "node:test";
import assert from "node:assert/strict";
import { shareWords, membersDirty } from "../src/features/assets/ShareDialog.tsx";

test("shareWords：应用、Agent、其余类型的权限与工作空间成员选项", () => {
  const app = shareWords("app");
  assert.equal(app.permission.view, "可以使用");
  assert.equal(app.permission.edit, "可以修改");
  assert.equal(app.visibility.view, "工作空间成员都可以使用");
  assert.equal(app.visibility.edit, "工作空间成员都可以修改");
  assert.doesNotMatch(app.description, /分享目录时/);
  const agent = shareWords("agent");
  assert.equal(agent.permission.view, "可以使用");
  assert.equal(agent.permission.edit, "可以编辑");
  const page = shareWords("page");
  assert.equal(page.permission.view, "可查看");
  assert.equal(page.visibility.view, "工作空间成员都可以查看");
  assert.match(shareWords("folder").description, /分享目录时，目录里的内容一起分享/);
});

test("membersDirty：成员或工作空间可见性改了才算有改动（「保存成员设置」才可点）", () => {
  const base = { visibility: "private", grants: [{ userId: "a", permission: "view" }] } as any;
  assert.equal(membersDirty(base, { ...base }), false);
  assert.equal(membersDirty(base, { ...base, visibility: "view" }), true);
  assert.equal(membersDirty(base, { ...base, grants: [{ userId: "a", permission: "edit" }] }), true);
  assert.equal(membersDirty(base, { ...base, grants: [] }), true);
});

import { readFileSync } from "node:fs";
const { shareFooter, publicLinkConfirm } = await import("../src/features/assets/ShareDialog.tsx");

test("分享设置分「成员」「链接」两个页签：成员页签有「保存」（没改时不可点、左边是「关闭」），链接页签只有「关闭」（用户决定 2026-10-09）", () => {
  assert.deepEqual(shareFooter("members", false), { secondary: "关闭", save: true, saveEnabled: false });
  assert.deepEqual(shareFooter("members", true), { secondary: "取消", save: true, saveEnabled: true });
  assert.deepEqual(shareFooter("links", false), { secondary: "关闭", save: false, saveEnabled: false });
  // 成员改了没保存、切到链接页签：仍然只有「关闭」，关闭时由放弃更改的确认兜住
  assert.deepEqual(shareFooter("links", true), { secondary: "关闭", save: false, saveEnabled: false });
  const src = readFileSync(new URL("../src/features/assets/ShareDialog.tsx", import.meta.url), "utf8");
  assert.match(src, /<TabsTrigger value="members"/);
  assert.match(src, /<TabsTrigger value="links"/);
  assert.match(src, /这里的改动立即生效/);
});

test("创建公开链接先确认：写清谁能看到、怎么撤销", () => {
  const c = publicLinkConfirm("Q3 复盘");
  assert.equal(c.title, "创建公开链接？");
  assert.match(c.description, /任何人.*无需登录/);
  assert.match(c.description, /Q3 复盘/);
  assert.match(c.description, /撤销/);
  assert.equal(c.confirmLabel, "创建公开链接");
});
