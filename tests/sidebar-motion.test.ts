/**
 * 侧栏展开 / 收起的过渡（docs/ui-patterns.md「动效」）：外框宽度在 48px 与 252px 之间过渡（duration-panel、ease-standard），
 * 展开的侧栏固定 252px 宽、被外框裁切而不是被挤窄（文字不折行），图标栏与侧栏交叉淡入淡出。
 * 所有过渡类都带 motion-safe: 前缀：系统设置了「减少动态效果」时直接切换。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const { SidebarFrame, SIDEBAR_WIDTH, RAIL_WIDTH } = await import("../src/app/SidebarFrame.tsx");
const render = (collapsed: boolean) => renderToStaticMarkup(h(SidebarFrame, { collapsed, full: h("aside", null, "展开的侧栏"), rail: h("aside", null, "图标栏") }));
const classes = (html: string) => [...html.matchAll(/class="([^"]*)"/g)].flatMap((m) => m[1].split(/\s+/));

test("外框按状态给宽度，宽度过渡用 panel 时长与标准缓动；展开的侧栏固定宽度、外框裁切", () => {
  assert.equal(SIDEBAR_WIDTH, 252);
  assert.equal(RAIL_WIDTH, 48);
  const open = render(false);
  assert.match(open, /data-slot="sidebar-frame"[^>]*style="width:252px"/);
  assert.match(open, /展开的侧栏/);
  assert.doesNotMatch(open, /图标栏/, "静止时只挂当前那一个");
  assert.match(open, /data-slot="sidebar-full"[^>]*class="[^"]*w-\[252px\]/);
  const cls = classes(open);
  for (const c of ["overflow-hidden", "motion-safe:transition-[width]", "motion-safe:duration-panel", "motion-safe:ease-standard"]) assert.ok(cls.includes(c), c);
  const closed = render(true);
  assert.match(closed, /data-slot="sidebar-frame"[^>]*style="width:48px"/);
  assert.match(closed, /图标栏/);
  assert.doesNotMatch(closed, /展开的侧栏/);
});

test("减少动态效果：过渡、动画类全部带 motion-safe: 前缀，没有不受控的 transition / animate", () => {
  for (const html of [render(false), render(true)]) {
    const bare = classes(html).filter((c) => /^(transition|duration-|ease-|animate-|fade-|slide-)/.test(c));
    assert.deepEqual(bare, []);
  }
});
