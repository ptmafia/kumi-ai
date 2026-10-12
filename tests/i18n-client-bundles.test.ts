// 浏览器里的译文是按语言分块的（src/lib/locale-en.ts / locale-ja.ts，见 src/lib/i18nDicts.ts）：新增模块时要和
// shared/i18n/locales/index.ts 一起加，漏了的话 node 测试全过、界面上却显示中文（单一主助手 S1-6 走查发现 assistant 模块漏了）。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MODULES } from "../shared/i18n/locales/index.ts";

test("前端的分语言字典包含 shared/i18n/locales/index.ts 的全部模块", () => {
  for (const lang of ["en", "ja"] as const) {
    const src = readFileSync(new URL(`../src/lib/locale-${lang}.ts`, import.meta.url), "utf8");
    const missing = MODULES.filter((m) => !src.includes(`/locales/${lang}/${m}.ts"`) || !new RegExp(`[,(]\\s*${m}\\s*[,)]`).test(src.slice(src.indexOf("Object.assign"))));
    assert.deepEqual(missing, [], lang);
  }
});
