/** K-40：应用打不开时（地址连不上、迟迟加载不完）显示 Kumi 自己的状态「应用暂时打不开」+「重试」「新窗口打开」，不是浏览器的破图标 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppFrameError, probeApp } from "../src/components/AppFrame.tsx";

test("probeApp：连得上是 ok，网络错误或超时是 failed", async () => {
  assert.equal(await probeApp("https://a.example/", async () => new Response(null), 1000), "ok");
  assert.equal(await probeApp("https://a.example/", async () => { throw new TypeError("Failed to fetch"); }, 1000), "failed");
  assert.equal(await probeApp("https://a.example/", () => new Promise(() => {}), 30), "failed");
});

test("AppFrameError：说明 + 重试 + 新窗口打开（链接到应用地址）", () => {
  const html = renderToStaticMarkup(h(AppFrameError, { url: "https://a.example/", onRetry: () => {} }));
  assert.match(html, /应用暂时打不开/);
  assert.match(html, /重试/);
  assert.match(html, /<a[^>]*href="https:\/\/a\.example\/"[^>]*target="_blank"[^>]*>[\s\S]*新窗口打开/);
});

test("走查 s4c：预览暂停时是 Kumi 自己的说明页（不露出地址），可「重新打开预览」（请 Kumi 重启）与「重新检查」；请过之后写明在等新卡片", async () => {
  const { PreviewPaused, PREVIEW_HEARTBEAT_MS } = await import("../src/features/ui-host/PreviewLive.tsx");
  assert.ok(PREVIEW_HEARTBEAT_MS <= 60_000, "心跳不慢于每分钟一次");
  const recycled = renderToStaticMarkup(h(PreviewPaused, { reason: "recycled", onReopen: () => {}, onRecheck: () => {} }));
  assert.match(recycled, /预览已暂停/);
  assert.match(recycled, /被回收/);
  assert.match(recycled, />重新打开预览</);
  assert.match(recycled, />重新检查</);
  assert.doesNotMatch(recycled.replace(/<svg[\s\S]*?<\/svg>/g, ""), /workers\.dev|https?:/);
  assert.match(renderToStaticMarkup(h(PreviewPaused, { reason: "stopped", onReopen: () => {}, onRecheck: () => {} })), /预览服务停了/);
  const noAsk = renderToStaticMarkup(h(PreviewPaused, { reason: "stopped", onRecheck: () => {} }));
  assert.doesNotMatch(noAsk, /重新打开预览/, "这一轮还在跑时不给发消息的按钮");
  assert.match(renderToStaticMarkup(h(PreviewPaused, { reason: "recycled", onReopen: () => {}, onRecheck: () => {}, reopened: true })), /新的预览卡片/);
  assert.doesNotMatch(renderToStaticMarkup(h(PreviewPaused, { reason: "unavailable", onReopen: () => {}, onRecheck: () => {} })), /重新打开预览/);
});

test("稳定性 P1-2：回收提示如实——一直开着也会被回收，不说「空闲一段时间后」；恢复项目时按钮转圈且不能重复点；恢复了源码时请 Kumi 不要重写", async () => {
  const { PreviewPaused, reopenPreviewMessage } = await import("../src/features/ui-host/PreviewLive.tsx");
  for (const onReopen of [() => {}, undefined]) {
    const html = renderToStaticMarkup(h(PreviewPaused, { reason: "recycled", onReopen, onRecheck: () => {} }));
    assert.doesNotMatch(html, /空闲/);
    assert.match(html, /已被回收（运行时长有上限）/);
  }
  const busy = renderToStaticMarkup(h(PreviewPaused, { reason: "recycled", onReopen: () => {}, onRecheck: () => {}, reopening: true }));
  assert.match(busy, /<button[^>]*disabled=""[^>]*aria-busy="true"[^>]*>[\s\S]*?正在恢复项目…[\s\S]*?重新打开预览/);
  assert.match(reopenPreviewMessage(true), /快照恢复/);
  assert.match(reopenPreviewMessage(true), /不要重写代码/);
  assert.doesNotMatch(reopenPreviewMessage(false), /快照/);
});
