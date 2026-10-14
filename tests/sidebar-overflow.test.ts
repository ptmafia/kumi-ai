import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// 侧栏不能横向滚动：截断的会话标题里不能放 sr-only（绝对定位，会被摆到整行未截断文字的末尾，撑出横向滚动），
// 滚动容器本身也禁止横向滚动作为兜底。浏览器实测：修复前 scrollWidth 654 / clientWidth 240，修复后相等。
test("侧栏最近会话：标题截断区里没有 sr-only，滚动容器禁止横向滚动", () => {
  const list = readFileSync(new URL("../src/app/SessionList.tsx", import.meta.url), "utf8");
  // 行文字是会话名，搭建标签在截断区外面（UX 审查 #10）
  const title = list.match(/<span className="min-w-0 flex-1 truncate"[^>]*>([\s\S]*?)<\/span>/);
  assert.ok(title, "找到会话标题的截断区");
  assert.doesNotMatch(title![1], /sr-only/);
  const sidebar = readFileSync(new URL("../src/app/Sidebar.tsx", import.meta.url), "utf8");
  assert.match(sidebar, /overflow-x-hidden overflow-y-auto/);
});
