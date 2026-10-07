/**
 * F7 自动重试策略：连接失败页自动重试（退避 + online 立即重试）、项目预览轮询只在明确的服务端结论时才判失败、
 * 用户消息图片取不到时 4xx 不重试、其余有上限地退避重试。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { backoffDelay, createAutoRetry } from "../src/lib/backoff.ts";
import { isTransientError } from "../src/lib/apiClient.ts";
import { nextPollDelay } from "../src/features/assets/previewPoll.ts";
import { IMAGE_MAX_RETRIES, imageRetryDelay } from "../src/features/conversation/useEntryImages.ts";
import { OFFLINE_TEXT, OfflineScreen } from "../src/app/StatusScreens.tsx";

test("backoffDelay：可指定起点与上限", () => {
  assert.equal(backoffDelay(0, () => 1, 2000, 30_000), 2000);
  assert.equal(backoffDelay(5, () => 1, 2000, 30_000), 30_000);
  assert.equal(backoffDelay(1, () => 0, 2000, 30_000), 2000);
});

test("createAutoRetry：按退避间隔自动重试；now() 立即重试并重排下一次；stop 之后不再重试", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let runs = 0;
  const r = createAutoRetry(async () => void runs++, { delay: (n) => (n + 1) * 1000 });
  r.start();
  t.mock.timers.tick(999);
  assert.equal(runs, 0);
  t.mock.timers.tick(1);
  assert.equal(runs, 1);
  await Promise.resolve();
  await Promise.resolve();
  t.mock.timers.tick(2000);
  assert.equal(runs, 2, "第二次间隔更长");
  await Promise.resolve();
  await Promise.resolve();
  r.now();
  assert.equal(runs, 3, "网络恢复：立即重试");
  await Promise.resolve();
  await Promise.resolve();
  r.stop();
  t.mock.timers.tick(60_000);
  assert.equal(runs, 3);
});

test("createAutoRetry：上一次还没结束时 now() 不会并发再跑一次", async () => {
  let runs = 0;
  let release!: () => void;
  const r = createAutoRetry(() => {
    runs++;
    return new Promise<void>((res) => (release = res));
  });
  r.now();
  r.now();
  assert.equal(runs, 1);
  release();
  r.stop();
});

test("isTransientError：网络错误、超时、5xx、429、408 是暂时的；其余 4xx 是明确的结论", () => {
  assert.equal(isTransientError(new Error("网络")), true);
  assert.equal(isTransientError(Object.assign(new Error("x"), { timeout: true })), true);
  assert.equal(isTransientError(Object.assign(new Error("x"), { status: 503 })), true);
  assert.equal(isTransientError(Object.assign(new Error("x"), { status: 429 })), true);
  assert.equal(isTransientError(Object.assign(new Error("x"), { status: 408 })), true);
  assert.equal(isTransientError(Object.assign(new Error("x"), { status: 404 })), false);
  assert.equal(isTransientError(Object.assign(new Error("x"), { status: 400 })), false);
});

test("nextPollDelay：启动中 2 秒、就绪后 60 秒；暂时失败后按退避更快重试，不超过正常间隔的上限", () => {
  assert.equal(nextPollDelay("starting", 0), 2000);
  assert.equal(nextPollDelay("ready", 0), 60_000);
  assert.equal(nextPollDelay("idle", 0), null);
  assert.equal(nextPollDelay("failed", 0), null);
  const d1 = nextPollDelay("ready", 1, () => 1)!;
  const d3 = nextPollDelay("ready", 3, () => 1)!;
  assert.ok(d1 < d3 && d3 <= 30_000);
  assert.ok(nextPollDelay("starting", 1, () => 1)! >= 2000);
});

test("imageRetryDelay：4xx 不重试；网络错误与 5xx 退避重试，最多 IMAGE_MAX_RETRIES 次", () => {
  assert.equal(imageRetryDelay(404, 0), null);
  assert.equal(imageRetryDelay(403, 0), null);
  assert.ok(imageRetryDelay(undefined, 0)! > 0);
  assert.ok(imageRetryDelay(502, 1)! > 0);
  assert.equal(imageRetryDelay(502, IMAGE_MAX_RETRIES), null);
});

test("连接失败页（SaaS）：「无法连接 Studio 服务」「请检查网络，正在自动重试…」，附原因与「立即重试」", () => {
  const html = renderToStaticMarkup(h(OfflineScreen, { error: "服务暂时不可用，请稍后重试", onRetry: async () => {} }));
  assert.match(html, new RegExp(OFFLINE_TEXT.title));
  assert.equal(OFFLINE_TEXT.title, "无法连接 Studio 服务");
  assert.match(html, /请检查网络，正在自动重试…/);
  assert.match(html, /服务暂时不可用/);
  assert.match(html, />立即重试<\/button>/);
  assert.doesNotMatch(html, /本地服务/);
});
