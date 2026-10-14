/**
 * 应用设置页的前端：路由与锚点、草稿与「有几处修改」、保存的请求体、名称校验、放宽 / 收紧谁能用要确认、版本说明、
 * 嵌入面板（托管地址不露域名、说明照事实写）、换图标入口。交互的真实操作见 scripts/app-settings-walkthrough.mjs。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHash, toHash } from "../src/app/routes.ts";
import { accessChange, changedFields, cleanDescription, draftOf, draftProblem, nameError, patchOf, previewIconUrl, unsavedLabel, versionTitle } from "../src/features/apps/settings/model.ts";
import { AppEmbedPanel } from "../src/features/apps/settings/AppEmbedPanel.tsx";
import { AppIconPicker } from "../src/features/apps/settings/AppIconPicker.tsx";
import { appIconDataUrl } from "../shared/app-icon-custom.ts";

test("路由：#/apps/<ref>/settings 与锚点 #sharing / #versions / #permissions 来回一致；不认识的锚点丢掉；应用页不受影响", () => {
  assert.deepEqual(parseHash("#/apps/res%3Aartifact_1/settings"), { name: "appSettings", ref: "res:artifact_1" });
  for (const section of ["sharing", "versions", "permissions"] as const) {
    const r = { name: "appSettings" as const, ref: "res:artifact_1" as const, section };
    assert.equal(toHash(r), `#/apps/res%3Aartifact_1/settings#${section}`);
    assert.deepEqual(parseHash(toHash(r)), r);
  }
  assert.deepEqual(parseHash("#/apps/res:artifact_1/settings#nope"), { name: "appSettings", ref: "res:artifact_1" });
  assert.deepEqual(parseHash("#/apps/store:l1/settings"), { name: "appSettings", ref: "store:l1" });
  assert.deepEqual(parseHash("#/apps/res:artifact_1"), { name: "app", ref: "res:artifact_1" });
  assert.deepEqual(parseHash("#/apps/mine"), { name: "apps", tab: "mine" });
});

const settings = (o: any = {}) =>
  ({
    detail: { ref: "res:a", name: "报名表", description: "报名登记", iconUrl: undefined, version: 3, versions: 3, installs: 2, ...o.detail },
    updatedAt: 100,
    icon: null,
    canManage: true,
    disabled: false,
    access: { mode: "private", visibility: "private", people: [], folder: null, ...o.access },
    dataTables: 1,
  }) as any;

test("草稿：改回原样不算修改；名称前后空白、介绍里的换行按服务端规则比较；数出几处修改", () => {
  const base = draftOf(settings());
  assert.deepEqual(changedFields(base, { ...base }), []);
  assert.deepEqual(changedFields(base, { ...base, name: " 报名表 " }), [], "只多了空白");
  assert.deepEqual(changedFields(base, { ...base, description: "报名登记\n" }), []);
  const d = { ...base, name: "活动报名", icon: { kind: "glyph", glyph: "star", color: "#3b5bdb" } as const, access: { mode: "workspace" as const, userIds: [] } };
  assert.deepEqual(changedFields(base, d), ["name", "icon", "access"]);
  assert.equal(unsavedLabel(3), "有 3 处修改还没保存");
  assert.equal(unsavedLabel(1), "有 1 处修改还没保存");
  const people = draftOf(settings({ access: { mode: "people", people: [{ userId: "u1", permission: "view" }, { userId: "u2", permission: "edit" }] } }));
  assert.deepEqual(changedFields(people, { ...people, access: { mode: "people", userIds: ["u2", "u1"] } }), [], "同一组人换了顺序不算");
  assert.deepEqual(changedFields(people, { ...people, access: { mode: "people", userIds: ["u1"] } }), ["access"]);
});

test("保存的请求体只带改了的字段，带 baseUpdatedAt；图标恢复默认发 null；改成所有人时带通知选项", () => {
  const base = draftOf(settings());
  assert.deepEqual(patchOf({ ...base, name: " 新名字 " }, ["name"], 100, true), { baseUpdatedAt: 100, name: "新名字" });
  assert.deepEqual(patchOf({ ...base, icon: { kind: "default" } }, ["icon"], 100, true), { baseUpdatedAt: 100, icon: null });
  assert.deepEqual(patchOf({ ...base, access: { mode: "workspace", userIds: [] } }, ["access"], 7, false), { baseUpdatedAt: 7, access: { mode: "workspace", notifyMembers: false } });
  assert.deepEqual(patchOf({ ...base, access: { mode: "people", userIds: ["u1"] } }, ["access"], 7, true), { baseUpdatedAt: 7, access: { mode: "people", userIds: ["u1"] } });
  assert.deepEqual(patchOf({ ...base, description: "a\n b" }, ["description"], 1, true), { baseUpdatedAt: 1, description: "a b" });
  assert.equal(cleanDescription("  x\t\ty "), "x y");
});

test("名称与草稿的问题（与服务端同一规则）：空、过长、带换行；指定的人一个没选；介绍过长", () => {
  assert.equal(nameError(""), "名称不能为空");
  assert.equal(nameError("   "), "名称不能为空");
  assert.equal(nameError("x".repeat(81)), "名称最多 80 个字符");
  assert.equal(nameError("两行\n"), null, "首尾的换行去掉后合法");
  assert.equal(nameError("两\n行"), "名称里不能有换行或控制字符");
  assert.equal(nameError("活动报名登记"), null);
  const base = draftOf(settings());
  assert.equal(draftProblem({ ...base, access: { mode: "people", userIds: [] } }, ["access"]), "请至少选一位同事");
  assert.equal(draftProblem({ ...base, description: "长".repeat(201) }, ["description"]), "一句话介绍最多 200 个字符");
  assert.equal(draftProblem({ ...base, name: "" }, ["name"]), "名称不能为空");
  assert.equal(draftProblem({ ...base, name: "好" }, ["name"]), null);
});

test("谁能用的变化：让更多人能用 = widen，让已经能用的人打不开 = narrow（两种都先确认）；同一档 = same", () => {
  assert.equal(accessChange("private", "workspace"), "widen");
  assert.equal(accessChange("private", "people"), "widen");
  assert.equal(accessChange("people", "workspace"), "widen");
  assert.equal(accessChange("workspace", "people"), "narrow");
  assert.equal(accessChange("workspace", "private"), "narrow");
  assert.equal(accessChange("people", "private"), "narrow");
  assert.equal(accessChange("people", "people"), "same");
});

test("图标预览：没动用现在的；恢复默认是首字；新选的内置图标与服务端生成的同一份 data URL", () => {
  assert.equal(previewIconUrl({ kind: "keep" }, "data:image/png;base64,AAA"), "data:image/png;base64,AAA");
  assert.equal(previewIconUrl({ kind: "default" }, "data:image/png;base64,AAA"), undefined);
  const choice = { kind: "glyph" as const, glyph: "megaphone", color: "#0f766e" };
  assert.equal(previewIconUrl(choice, undefined), appIconDataUrl(choice));
  assert.equal(previewIconUrl({ kind: "image", data: "data:image/webp;base64,BBB" }, undefined), "data:image/webp;base64,BBB");
});

test("版本标题：发布时写的改动说明 → 回到哪一版 → 发布时间", () => {
  assert.equal(versionTitle({ changes: "按业务模块分组", publishedAt: 1 }), "按业务模块分组");
  assert.equal(versionTitle({ note: "rollback:v2", publishedAt: 1 }), "回到 v2 的内容");
  assert.match(versionTitle({ publishedAt: Date.now() }), /^发布于 /);
});

test("嵌入面板：默认收起；展开后说明照事实写（公开页面、Kumi 功能只在 Kumi 里可用）；托管地址不露域名，复制给真实地址；自有域名照常显示代码", () => {
  const closed = renderToStaticMarkup(h(AppEmbedPanel, { url: "https://a-1-shop.apps.acme.com/", open: false, onToggle() {}, onCopy() {} }));
  assert.match(closed, /aria-expanded="false"/);
  assert.match(closed, /嵌入到其他网站/);
  assert.doesNotMatch(closed, /复制嵌入代码/);
  const own = renderToStaticMarkup(h(AppEmbedPanel, { url: "https://a-1-shop.apps.acme.com/", open: true, onToggle() {}, onCopy() {} }));
  assert.match(own, /不用登录，也不受「谁能用」限制/);
  assert.match(own, /没有连上 Kumi/);
  assert.match(own, /&lt;iframe src=&quot;https:\/\/a-1-shop\.apps\.acme\.com\/&quot;/);
  assert.match(own, />复制嵌入代码</);
  assert.match(own, />复制访问链接</);
  assert.doesNotMatch(own, /修改访问地址/, "不能编辑的人没有改地址");
  const copied: string[] = [];
  const vendor = renderToStaticMarkup(
    h(AppEmbedPanel, { url: "https://kumi-dispatch.administrator-828.workers.dev/a-1-weekly/", open: true, onToggle() {}, onCopy: (x: string) => copied.push(x), onChangeAddress() {} }),
  );
  assert.doesNotMatch(vendor, /workers\.dev/, "供应商域名不出现在界面上");
  assert.match(vendor, /Kumi 托管地址/);
  assert.match(vendor, /修改访问地址…/);
});

test("换图标入口：大图标是一个按钮（读屏名「更换图标」），下面写「点击更换」；没有「让 Kumi 画」", () => {
  const html = renderToStaticMarkup(h(AppIconPicker, { name: "报名表", iconUrl: undefined, draft: { kind: "keep" }, current: null, hasCustom: false, onChange() {} }));
  assert.match(html, /<button[^>]*aria-label="更换图标"/);
  assert.match(html, /点击更换/);
  assert.match(html, /data-app-icon="initial"/, "没有图标时画首字");
  assert.doesNotMatch(html, /让 Kumi 画/);
});
