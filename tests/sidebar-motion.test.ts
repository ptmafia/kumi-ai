/**
 * 侧栏展开 / 收起（docs/ui-patterns.md「动效」；门槛 M09 动效只动 transform / opacity）：外框宽度在 64px 与 252px 之间直接切换（不过渡宽度），
 * 展开的侧栏固定 252px 宽、被外框裁切而不是被挤窄（文字不折行）；切换后进场的那一形态淡入并从左边滑入一点（opacity + transform，panel 时长；首次挂载不动）。
 * 所有动画类都带 motion-safe: 前缀：系统设置了「减少动态效果」时直接切换。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const { SidebarFrame, SIDEBAR_WIDTH, RAIL_WIDTH, SIDEBAR_ENTER } = await import("../src/app/SidebarFrame.tsx");
const render = (collapsed: boolean) => renderToStaticMarkup(h(SidebarFrame, { collapsed, full: h("aside", null, "展开的侧栏"), rail: h("aside", null, "图标栏") }));
const classes = (html: string) => [...html.matchAll(/class="([^"]*)"/g)].flatMap((m) => m[1].split(/\s+/));

test("外框按状态给宽度、不过渡宽度；进场的形态淡入 + 滑入（只动 opacity / transform）；展开的侧栏固定宽度、外框裁切", () => {
  assert.equal(SIDEBAR_WIDTH, 252);
  assert.equal(RAIL_WIDTH, 64, "图标下带一行小字（乔布斯评审 P2-11）");
  const open = render(false);
  assert.match(open, /data-slot="sidebar-frame"[^>]*style="width:252px"/);
  assert.match(open, /展开的侧栏/);
  assert.doesNotMatch(open, /图标栏/, "静止时只挂当前那一个");
  assert.match(open, /data-slot="sidebar-full"[^>]*class="[^"]*w-\[252px\]/);
  const cls = classes(open);
  assert.ok(cls.includes("overflow-hidden"));
  assert.ok(!cls.some((c) => /transition-\[width\]|transition-all/.test(c)), "外框不过渡宽度（M09）");
  // 进场动画只在切换之后给（首次挂载不动）；内容是 opacity + transform
  assert.ok(!cls.includes("motion-safe:animate-in"), "首次挂载不动");
  for (const c of ["motion-safe:animate-in", "motion-safe:fade-in-0", "motion-safe:slide-in-from-left-2", "motion-safe:duration-panel", "motion-safe:ease-standard"]) assert.ok(SIDEBAR_ENTER.split(" ").includes(c), c);
  const closed = render(true);
  assert.match(closed, /data-slot="sidebar-frame"[^>]*style="width:64px"/);
  assert.match(closed, /图标栏/);
  assert.doesNotMatch(closed, /展开的侧栏/);
});

test("减少动态效果：过渡、动画类全部带 motion-safe: 前缀，没有不受控的 transition / animate", () => {
  for (const html of [render(false), render(true)]) {
    const bare = classes(html).filter((c) => /^(transition|duration-|ease-|animate-|fade-|slide-)/.test(c));
    assert.deepEqual(bare, []);
  }
});
