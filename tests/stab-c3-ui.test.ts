// 界面全量扫描（/tmp/stab-ui/report.md）第三批修复：键盘（I4）、点击目标（I7）、页头（I2）、⌘K（I3）等的组件与纯函数测试。
// 几何（量出来的命中区、toast 与保存栏、768 宽页头）在 scripts/stab-c3-walkthrough.mjs 里用真浏览器量。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };
const { rovingStop, rovingTarget } = await import("../src/lib/useRovingFocus.ts");
const { SessionList } = await import("../src/app/SessionList.tsx");
const { AppSidebarSection } = await import("../src/features/apps/AppSidebarSection.tsx");
const { buttonVariants } = await import("../src/components/ui/button.tsx");
const { cn } = await import("../src/lib/utils.ts");

const boot = (recentSessions: any[]) => ({ recentSessions, activeSessions: [], agentRuns7d: {}, resources: [], workspace: { id: "w", name: "工作空间", role: "owner" } }) as any;
const session = (id: string) => ({ id, agentId: "a", name: "会话 " + id, archived: 0, createdAt: 1, updatedAt: Date.now(), activeRun: null }) as any;
const noop = async () => {};
/** 按开标签顺序列出 tabindex（没写的记 null） */
const tabStops = (html: string, attr: string) => [...html.matchAll(new RegExp(`<[^>]*${attr}[^>]*>`, "g"))].map((m) => m[0].match(/tabindex="(-?\d+)"/)?.[1] ?? null);

test("I4 roving：↑↓ 在项之间移动、到头不循环，Home / End 到头尾；别的键不处理", () => {
  const ids = ["a", "b", "c"];
  assert.equal(rovingTarget(ids, "a", "ArrowDown"), "b");
  assert.equal(rovingTarget(ids, "c", "ArrowDown"), "c");
  assert.equal(rovingTarget(ids, "a", "ArrowUp"), "a");
  assert.equal(rovingTarget(ids, "b", "Home"), "a");
  assert.equal(rovingTarget(ids, "a", "End"), "c");
  assert.equal(rovingTarget(ids, "a", "Enter"), null);
  assert.equal(rovingTarget([], null, "ArrowDown"), null);
});

test("I4 roving：Tab 位落在最近获得焦点的项 > 正在看的那项 > 第一项；项被删掉后退回", () => {
  assert.equal(rovingStop(["a", "b"], null, null), "a");
  assert.equal(rovingStop(["a", "b"], null, "b"), "b");
  assert.equal(rovingStop(["a", "b"], "a", "b"), "a");
  assert.equal(rovingStop(["a", "b"], "gone", "b"), "b");
  assert.equal(rovingStop([], null, null), null);
});

test("I4 侧栏会话列表只占一个 Tab 位：正在看的会话 tabindex=0，其余 -1；「会话操作」不进 Tab 顺序，从行上用 Shift+F10 打开", () => {
  const html = renderToStaticMarkup(h(SessionList, { data: boot([session("s1"), session("s2"), session("s3")]), route: { name: "chat", sessionId: "s2" }, refresh: noop }));
  assert.deepEqual(tabStops(html, "data-roving-id"), ["-1", "0", "-1"]);
  assert.deepEqual(tabStops(html, 'aria-label="会话操作'), ["-1", "-1", "-1"]);
  assert.equal(html.match(/aria-keyshortcuts="Shift\+F10 ContextMenu"/g)?.length, 3);
  // 没在看任何会话：第一条是 Tab 位
  const home = renderToStaticMarkup(h(SessionList, { data: boot([session("s1"), session("s2")]), route: { name: "home" }, refresh: noop }));
  assert.deepEqual(tabStops(home, "data-roving-id"), ["0", "-1"]);
});

test("I4 侧栏固定的应用只占一个 Tab 位：正在看的应用 tabindex=0；⋯ 不进 Tab 顺序（Shift+F10 / 菜单键从行上打开）", () => {
  const html = renderToStaticMarkup(
    h(AppSidebarSection, {
      pinned: [
        { ref: "res:a", name: "周报助手", position: 0, available: true },
        { ref: "res:b", name: "看板", position: 1, available: true },
      ],
      route: { name: "app", ref: "res:b" },
      onPin() {},
      onUnpin() {},
      onReorder() {},
    } as any),
  );
  assert.deepEqual(tabStops(html, "data-roving-id"), ["-1", "0"]);
  assert.deepEqual(tabStops(html, 'aria-label="应用操作'), ["-1", "-1"]);
});

test("I7 基础按钮每个尺寸都带命中区（relative hit-area），调用方写 absolute 时以 absolute 为准", () => {
  for (const size of ["default", "sm", "lg", "icon", "icon-sm", "icon-lg"] as const) assert.match(buttonVariants({ size }), /(^| )relative hit-area /, size);
  const merged = cn(buttonVariants({ size: "icon-sm" }), "absolute right-0.5");
  assert.match(merged, /hit-area/);
  assert.doesNotMatch(merged, /(^| )relative( |$)/, "absolute 盖掉 relative");
});

test("I4 外壳：第一个可聚焦的是「跳到主内容」，平时视觉隐藏、获得键盘焦点时出现；主区可以接焦点（tabIndex=-1）", async () => {
  const { readFileSync } = await import("node:fs");
  const shell = readFileSync(new URL("../src/app/Shell.tsx", import.meta.url), "utf8");
  const body = shell.slice(shell.indexOf("return (\n    <div className={cn(\"flex h-dvh"));
  assert.ok(body.indexOf("data-skip-link") > 0 && body.indexOf("data-skip-link") < body.indexOf("<header"), "跳过链接在最前面");
  assert.match(body, /data-skip-link[\s\S]*?className="sr-only[^"]*focus-visible:not-sr-only/);
  assert.match(body, /<main ref=\{mainRef\} id="kumi-main" tabIndex=\{-1\}/);
});
