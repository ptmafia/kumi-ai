// Kumi 官方模块的入口（docs/superpowers/specs/2026-11-18-official-modules-design.md §4、静态稿 01）与草稿同步（§6.4）：
//   - 工作空间菜单「Kumi 自带」组只列开着的模块（带数量）；
//   - 输入框「+ → 创建」里有「新建落地页」「新建表单」：编辑者以上、模块开着才有；
//   - ⌘K 固定页面里有两个模块列表页（模块关掉的不出现），资产搜索覆盖两种新资产；
//   - 草稿同步：保存冲突（409）进 conflict，之后不再自动保存，重载后回到 saved。
import test from "node:test";
import assert from "node:assert/strict";
import { enabledModuleIds, exploreModuleCards, workspaceModuleItems } from "../src/features/modules/entries.ts";
import { buildOptionsFor } from "../src/features/home/kumiBuild.ts";
import { SEARCH_ASSET_KINDS, searchEverything } from "../src/app/search.ts";
import { draftReducer, initialDraft, shouldAutosave } from "../src/features/modules/draftMachine.ts";

const MODULES = [
  { id: "landing_page" as const, enabled: true, count: 3 },
  { id: "form" as const, enabled: false, count: 5 },
];

test("menu group hides disabled modules", () => {
  assert.deepEqual(workspaceModuleItems(MODULES), [{ id: "landing_page", label: "落地页", count: 3, route: { name: "landingPages" } }]);
  // 顺序跟注册表：落地页在前
  const both = workspaceModuleItems([
    { id: "form", enabled: true, count: 0 },
    { id: "landing_page", enabled: true, count: 1 },
  ]);
  assert.deepEqual(
    both.map((x) => [x.id, x.route.name]),
    [
      ["landing_page", "landingPages"],
      ["form", "forms"],
    ],
  );
  assert.deepEqual(workspaceModuleItems(null), [], "还没取到时不显示");
  assert.deepEqual(enabledModuleIds(MODULES), ["landing_page"]);
  // 全部应用「Kumi 自带」一节：同样只列开着的
  assert.deepEqual(
    exploreModuleCards(MODULES).map((c) => c.id),
    ["landing_page"],
  );
});

test("composer build options include landing_page and form for editors not viewers", () => {
  const on = ["landing_page", "form"] as const;
  const editor = buildOptionsFor("editor", on).map((o) => o.id);
  assert.ok(editor.includes("landing_page") && editor.includes("form"), editor.join());
  assert.deepEqual(
    buildOptionsFor("owner", on).map((o) => o.label).slice(0, 5),
    ["新建本体", "接入数据", "新建落地页", "新建表单", "新建应用"],
  );
  assert.deepEqual(buildOptionsFor("viewer", on), []);
  assert.deepEqual(buildOptionsFor("member", on), []);
  // 模块关掉：不出现
  assert.ok(!buildOptionsFor("editor", ["form"]).some((o) => o.id === "landing_page"));
  assert.ok(!buildOptionsFor("editor").some((o) => o.id === "form" || o.id === "landing_page"), "不给模块时没有");
});

test("search fixed pages include module lists", () => {
  const data = { resources: [] };
  const hit = searchEverything(data, "表单", { role: "member", modules: [{ id: "form", enabled: true, count: 2 }] });
  const page = hit.pages.find((p) => p.key === "module:form");
  assert.ok(page, JSON.stringify(hit.pages));
  assert.deepEqual(page!.route, { name: "forms" });
  assert.equal(page!.label, "表单");
  assert.ok(searchEverything(data, "落地页", { role: "member", modules: [{ id: "landing_page", enabled: true, count: 0 }] }).pages.some((p) => p.key === "module:landing_page"));
  // 关掉的模块不出现
  assert.ok(!searchEverything(data, "表单", { role: "member", modules: [{ id: "form", enabled: false, count: 2 }] }).pages.some((p) => p.key === "module:form"));
  // 资产搜索覆盖两种新资产
  assert.ok((SEARCH_ASSET_KINDS as readonly string[]).includes("form"));
  assert.ok((SEARCH_ASSET_KINDS as readonly string[]).includes("landing_page"));
});

test("useModuleDraft conflict status on 409", () => {
  let s = draftReducer(initialDraft<string>(), { type: "loaded", rev: 3, value: "a" });
  assert.equal(s.status, "saved");
  s = draftReducer(s, { type: "edit", value: "ab" });
  assert.equal(s.status, "dirty");
  assert.ok(shouldAutosave(s));
  s = draftReducer(s, { type: "saveStart" });
  assert.equal(s.status, "saving");
  // 保存途中又改了：保存成功后仍是 dirty（还要再存一次），修订号换成新的
  const during = draftReducer(s, { type: "edit", value: "abc" });
  const afterOk = draftReducer(during, { type: "saveOk", rev: 4, seq: s.seq });
  assert.equal(afterOk.status, "dirty");
  assert.equal(afterOk.rev, 4);
  // 正常保存成功
  const ok = draftReducer(s, { type: "saveOk", rev: 4, seq: s.seq });
  assert.equal(ok.status, "saved");
  assert.equal(ok.rev, 4);
  // 409：冲突，不再自动保存
  const conflict = draftReducer(s, { type: "saveFailed", status: 409 });
  assert.equal(conflict.status, "conflict");
  assert.equal(shouldAutosave(conflict), false);
  assert.equal(draftReducer(conflict, { type: "edit", value: "x" }).status, "conflict", "冲突后改动不再进自动保存");
  // 别的错误：回到 dirty（稍后重试），记下错误
  const failed = draftReducer(s, { type: "saveFailed", status: 500, error: "boom" });
  assert.equal(failed.status, "dirty");
  assert.equal(failed.error, "boom");
  // 重载：回到 saved，拿服务端的修订号
  const reloaded = draftReducer(conflict, { type: "loaded", rev: 9, value: "srv" });
  assert.equal(reloaded.status, "saved");
  assert.equal(reloaded.rev, 9);
  // AI 改了（module_edited）：编辑器没有未保存的改动时直接换上
  const adopted = draftReducer(ok, { type: "remote", rev: 5, value: "ai" });
  assert.equal(adopted.rev, 5);
  assert.equal(adopted.value, "ai");
  assert.equal(adopted.status, "saved");
});
