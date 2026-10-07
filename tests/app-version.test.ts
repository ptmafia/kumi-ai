/**
 * F4 版本检查：构建时生成版本号（vite define __APP_VERSION__ + dist/client/version.json），
 * 服务端在每个 /api 响应上带 x-app-version；与本页面构建不同时提示一次"Studio 已更新"。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { computeAppVersion, versionJsonPlugin } from "../vite.config.ts";
import { APP_VERSION, UPDATE_TEXT, createVersionWatcher } from "../src/lib/appVersion.ts";

test("computeAppVersion：优先用环境变量 APP_VERSION，否则 package 版本 + 构建时间（36 进制）", () => {
  assert.equal(computeAppVersion({ APP_VERSION: "2026.10.07-abc" }, "1.0.0", 0), "2026.10.07-abc");
  assert.equal(computeAppVersion({}, "1.0.0", 36 ** 3), "1.0.0-1000");
  assert.equal(computeAppVersion({ APP_VERSION: "" }, "1.2.3", 35), "1.2.3-z");
});

test("versionJsonPlugin：构建时往客户端产物根目录写 version.json（{version}）", () => {
  const plugin = versionJsonPlugin("v-test") as any;
  const emitted: any[] = [];
  plugin.generateBundle.call({ emitFile: (f: any) => emitted.push(f) });
  assert.deepEqual(emitted, [{ type: "asset", fileName: "version.json", source: JSON.stringify({ version: "v-test" }) }]);
  assert.equal(plugin.apply, "build");
});

test("Node 测试与开发环境里没有注入版本号：APP_VERSION 是 dev", () => {
  assert.equal(APP_VERSION, "dev");
});

test("createVersionWatcher：响应头与本页面版本不同 → 只提示一次；头缺失、相同、或本页面是 dev 都不提示", () => {
  const got: string[] = [];
  const watch = createVersionWatcher("v1", (v) => got.push(v));
  watch(null);
  watch("v1");
  watch("v2");
  watch("v3");
  assert.deepEqual(got, ["v2"]);
  const dev: string[] = [];
  const watchDev = createVersionWatcher("dev", (v) => dev.push(v));
  watchDev("v2");
  assert.deepEqual(dev, []);
  assert.match(UPDATE_TEXT.message, /Studio 已更新/);
  assert.equal(UPDATE_TEXT.action, "刷新");
});
