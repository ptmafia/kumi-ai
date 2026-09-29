import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createLeaveGuards } from "../src/app/leaveGuard.ts";
import { UnsavedBar } from "../src/features/agents/editor/UnsavedBar.tsx";

test("leaveGuard：没有注册拦截时直接离开", () => {
  const g = createLeaveGuards();
  let left = 0;
  assert.equal(g.isBlocked(), false);
  assert.equal(g.request(() => left++), true);
  assert.equal(left, 1);
});

test("leaveGuard：有未保存更改时拦下并交给页面确认；页面放弃更改后调用 leave 才真正离开", () => {
  const g = createLeaveGuards();
  let dirty = true;
  // 用类型断言初始化：写成 `let asked: … = null` 的话，TS 会把后面的 asked 收窄成 null，asked!() 报错
  let asked = null as (() => void) | null;
  let left = 0;
  g.set({ isBlocking: () => dirty, ask: (leave) => (asked = leave) });
  assert.equal(g.isBlocked(), true);
  assert.equal(g.request(() => left++), false);
  assert.equal(left, 0, "确认之前不能离开");
  dirty = false;
  asked!();
  assert.equal(left, 1);
  assert.equal(g.isBlocked(), false);
});

test("leaveGuard：isBlocking 为 false（没有改动或已经放弃）时放行", () => {
  const g = createLeaveGuards();
  let asked = 0;
  g.set({ isBlocking: () => false, ask: () => asked++ });
  let left = 0;
  assert.equal(g.request(() => left++), true);
  assert.equal(left, 1);
  assert.equal(asked, 0);
});

test("leaveGuard：取消注册只移除自己，不会清掉后注册的页面", () => {
  const g = createLeaveGuards();
  const off1 = g.set({ isBlocking: () => true, ask: () => {} });
  const off2 = g.set({ isBlocking: () => true, ask: () => {} });
  off1();
  assert.equal(g.isBlocked(), true);
  off2();
  assert.equal(g.isBlocked(), false);
});

test("接入点（Review Focus 1）：go、hashchange、切换 / 新建工作空间、退出登录都经过离开拦截", () => {
  const read = (p: string) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
  const route = read("src/app/useRoute.ts");
  assert.match(route, /requestLeave\(\(\) => \{\s*location\.hash = hash;/, "go() 要经过 requestLeave");
  assert.match(route, /if \(isLeaveBlocked\(\)\) \{/, "hashchange 要检查 isLeaveBlocked");
  assert.equal((read("src/app/WorkspaceMenu.tsx").match(/requestLeave\(/g) ?? []).length, 2, "切换和新建工作空间两处");
  assert.match(read("src/app/UserMenu.tsx"), /requestLeave\(\(\) => void signOut\(\)\)/);
});

test("UnsavedBar：墨色浮条；写明调试仍在用旧配置；主按钮文字可以是「保存并重试」", () => {
  const html = renderToStaticMarkup(h(UnsavedBar, { note: "调试仍在用旧配置", primaryLabel: "保存并重试", saving: false, onDiscard() {}, onSave() {} }));
  assert.match(html, /有未保存的更改 · 调试仍在用旧配置/);
  assert.match(html, />放弃<\/button>/);
  assert.match(html, />保存并重试<\/button>/);
  // 浮条本身是墨色：排除掉幽灵按钮的 hover:bg-ink-inverse/10
  assert.match(html, /class="[^"]*\sbg-ink\s/);
  assert.match(html, /shadow-pop/);
  // 浏览器脚本用 getByRole("status", { name: "未保存的更改" }) 定位浮条上的按钮
  assert.match(html, /role="status"[^>]*aria-label="未保存的更改"/);
  const plain = renderToStaticMarkup(h(UnsavedBar, { note: null, primaryLabel: "保存", saving: false, onDiscard() {}, onSave() {} }));
  assert.match(plain, />有未保存的更改</);
});
