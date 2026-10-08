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
