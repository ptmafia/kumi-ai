/**
 * F3 错误边界：根边界（刷新）、侧栏边界、会话里逐条消息的边界（一条渲染出错只换掉这一条），
 * 以及全局 error / unhandledrejection 的上报入口。服务端渲染不走错误边界，所以和 app-shell.test.ts 一样
 * 直接实例化组件、设置 state 后调用 render() 看兜底界面。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BOUNDARY_TEXT, Boundary, MessageFallback, RootCrash, SidebarFallback } from "../src/components/Boundary.tsx";
import { installGlobalErrorHandlers, reportError, setErrorReporter } from "../src/lib/errorReporting.ts";
import { rawTextOf } from "../src/features/conversation/Transcript.tsx";

test("Boundary：出错时渲染 fallback(error, reset)，resetKey 变了就重置", () => {
  const b = new Boundary({ source: "t", fallback: (e: Error) => h("p", null, "坏了：" + e.message), children: h("p", null, "正常") });
  assert.match(renderToStaticMarkup(h("div", null, b.render())), /正常/);
  b.state = { resetKey: undefined, error: new Error("x") };
  assert.match(renderToStaticMarkup(h("div", null, b.render())), /坏了：x/);
  assert.deepEqual(Boundary.getDerivedStateFromProps({ resetKey: "b" } as any, { resetKey: "a", error: new Error("x") }), { resetKey: "b", error: null });
  assert.equal(Boundary.getDerivedStateFromProps({ resetKey: "a" } as any, { resetKey: "a", error: new Error("x") }), null);
});

test("Boundary：componentDidCatch 交给 reportError，带上来源", () => {
  const got: any[] = [];
  const restore = setErrorReporter((error, ctx) => got.push({ error, ctx }));
  try {
    const b = new Boundary({ source: "message", fallback: () => null, children: null });
    b.componentDidCatch(new Error("渲染失败"), { componentStack: "at X" } as any);
    assert.equal(got.length, 1);
    assert.equal(got[0].error.message, "渲染失败");
    assert.equal(got[0].ctx.source, "message");
  } finally {
    restore();
  }
});

test("根边界兜底：整页提示 + 「刷新」按钮", () => {
  const html = renderToStaticMarkup(h(RootCrash, { error: new Error("boom") }));
  assert.match(html, new RegExp(BOUNDARY_TEXT.root.title));
  assert.match(html, />刷新<\/button>/);
  assert.match(html, /boom/);
});

test("侧栏兜底：保留侧栏宽度，给「重试」", () => {
  const html = renderToStaticMarkup(h(SidebarFallback, { onRetry() {} }));
  assert.match(html, /<aside/);
  assert.match(html, new RegExp(BOUNDARY_TEXT.sidebar.title));
  assert.match(html, />重试<\/button>/);
});

test("消息兜底：「这条消息无法显示」+ 原文放在 <pre> 里（转义），其余消息不受影响", () => {
  const html = renderToStaticMarkup(h(MessageFallback, { raw: "| 坏 | 表格 <script>" }));
  assert.match(html, /这条消息无法显示/);
  assert.match(html, /<pre[^>]*>\| 坏 \| 表格 &lt;script&gt;<\/pre>/);
});

test("rawTextOf：各类条目给出可读的原文（兜底时显示）", () => {
  assert.equal(rawTextOf({ type: "text", id: "t", markdown: "# 标题", streaming: false, createdAt: 0 }), "# 标题");
  assert.equal(rawTextOf({ type: "notice", id: "n", tone: "info", text: "提示" }), "提示");
  assert.equal(rawTextOf({ type: "error", id: "e", message: "错了" }), "错了");
  assert.match(rawTextOf({ type: "steps", id: "s", steps: [{ name: "查数据", argsSummary: "range: 7d" } as any] }), /查数据.*range: 7d/);
  assert.match(rawTextOf({ type: "approvals", id: "a", approvals: [{ actionId: "x", name: "改出价", agentId: "g", args: { a: 1 } }] }), /改出价/);
});

test("全局错误：window error / unhandledrejection 都交给 reportError；卸载后不再上报", () => {
  const got: any[] = [];
  const restore = setErrorReporter((error, ctx) => got.push({ error, ctx }));
  const target = new EventTarget();
  try {
    const off = installGlobalErrorHandlers(target);
    const err = Object.assign(new Event("error"), { error: new Error("脚本错误"), message: "脚本错误" });
    target.dispatchEvent(err);
    const rej = Object.assign(new Event("unhandledrejection"), { reason: new Error("没接住的 Promise") });
    target.dispatchEvent(rej);
    off();
    target.dispatchEvent(err);
    assert.deepEqual(
      got.map((g) => [g.ctx.source, g.error.message]),
      [
        ["window.error", "脚本错误"],
        ["unhandledrejection", "没接住的 Promise"],
      ],
    );
  } finally {
    restore();
  }
});

test("reportError：默认写 console.error，不抛错", (t) => {
  const err = t.mock.method(console, "error", () => {});
  reportError(new Error("x"), { source: "test" });
  assert.equal(err.mock.callCount(), 1);
});
