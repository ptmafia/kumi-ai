/**
 * 账号菜单的「外观」（docs/superpowers/specs/2026-10-26-dk-design.md §二）与跟着外观走的提示（Sonner）。
 * 本仓库不渲染 Radix 弹层（没有 jsdom），菜单结构按源码核对；切换逻辑在 tests/theme-client.test.ts 的 chooseTheme 里测。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { translate } from "../shared/i18n/index.ts";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("账号菜单：「外观」子菜单在「语言」之前，三项单选，存到账号、失败退回并提示", () => {
  const s = read("src/app/AccountMenu.tsx");
  const theme = s.indexOf("data-account-theme");
  assert.ok(theme > 0, "有 data-account-theme");
  assert.ok(theme < s.indexOf('{t("语言")}'), "外观在语言之前");
  for (const label of ["外观", "跟随系统", "浅色", "深色", "外观没有换成：{error}"]) assert.ok(s.includes(`"${label}"`), label);
  assert.match(s, /role="menuitemradio"[^>]*aria-checked=\{p === themeChoice\}/);
  assert.match(s, /chooseTheme\(/);
  assert.match(s, /patch\("\/auth\/theme", \{ theme: p \}\)/);
});

test("提示（Sonner）跟着外观走", () => {
  const s = read("src/components/ui/sonner.tsx");
  assert.match(s, /theme=\{useResolvedTheme\(\)\}/);
});

test("英文、日文有对应译文", () => {
  const want: Record<string, [string, string]> = {
    外观: ["Appearance", "外観"],
    跟随系统: ["System", "システムに合わせる"],
    浅色: ["Light", "ライト"],
    深色: ["Dark", "ダーク"],
  };
  for (const [zh, [en, ja]] of Object.entries(want)) {
    assert.equal(translate("en", zh), en);
    assert.equal(translate("ja", zh), ja);
  }
  assert.equal(translate("en", "外观没有换成：{error}", { error: "x" }), "Couldn't change the appearance: x");
  assert.equal(translate("ja", "外观没有换成：{error}", { error: "x" }), "外観を変更できませんでした：x");
});
