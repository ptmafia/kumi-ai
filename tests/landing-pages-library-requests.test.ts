// 编辑器库组件目录的请求排队（src/features/landing-pages/editor/libraryRequests.ts）：
// 编辑器在打开过程中（会话还没就位）就问「要 kumi-form」，以前这次请求被丢掉、之后不再问，含 Kumi 表单区块的页面预览一直转圈。
import test from "node:test";
import assert from "node:assert/strict";

const { createLibraryRequests, exportErrorText } = await import("../src/features/landing-pages/editor/libraryRequests.ts");

test("requests before the session is ready are kept and delivered once ready", () => {
  const q = createLibraryRequests();
  // 打开过程中：先记着，不去取
  assert.deepEqual(q.want(["kumi-form"], false), []);
  // 就位后补上，只交一次
  const waiting = q.takeWaiting();
  assert.deepEqual(waiting, ["kumi-form"]);
  assert.deepEqual(q.want(waiting, true), ["kumi-form"]);
  assert.deepEqual(q.takeWaiting(), []);
  // 同一份会话里问过的不再取；取失败后可以再问
  assert.deepEqual(q.want(["kumi-form", "lp_component_a"], true), ["lp_component_a"]);
  q.forget(["lp_component_a"]);
  assert.deepEqual(q.want(["lp_component_a"], true), ["lp_component_a"]);
  // 换了文档：全部重来
  q.reset();
  assert.deepEqual(q.want(["kumi-form"], true), ["kumi-form"]);
});

test("export errors that are not Error objects still produce text", () => {
  assert.equal(exportErrorText(new Error("boom")), "boom");
  // core 抛的是结构化对象：以前读 .message 得到 undefined，预览停在转圈
  assert.equal(exportErrorText({ code: "COMPONENT_UNKNOWN", params: { component: "lib" } }), "COMPONENT_UNKNOWN");
  assert.equal(exportErrorText({ code: "X", message: "说明" }), "说明");
  assert.ok(exportErrorText(undefined).length > 0);
});
