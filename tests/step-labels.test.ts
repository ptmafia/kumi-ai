/** K-35：步骤摘要里沙箱与应用相关的内置工具显示人话名（与 K-07 审批卡一致），不再是「工具 write、工具 publish_app」 */
import test from "node:test";
import assert from "node:assert/strict";
import { createLabeler } from "../src/features/conversation/labels.ts";

const label = createLabeler([]);

test("沙箱工具：执行命令、读取 / 写入 / 编辑文件（显示文件名）", () => {
  assert.deepEqual(label("bash", { command: "npm run build" }), { kind: "script", kindLabel: "执行环境", name: "执行命令" });
  assert.deepEqual(label("write", { path: "/home/user/projects/demo/src/main.ts" }), { kind: "script", kindLabel: "执行环境", name: "写入 main.ts" });
  assert.deepEqual(label("read", { path: "dist/index.html" }), { kind: "script", kindLabel: "执行环境", name: "读取 index.html" });
  assert.deepEqual(label("edit", { path: "a/b.css" }), { kind: "script", kindLabel: "执行环境", name: "编辑 b.css" });
  assert.equal(label("write", {}).name, "写入文件");
});

test("应用与资产：发布应用用显示名、预览、打开源码、保存到资产库、创建技能", () => {
  assert.deepEqual(label("publish_app", { name: "event-signup", title: "活动报名登记" }), { kind: "artifact", kindLabel: "应用", name: "发布「活动报名登记」" });
  assert.equal(label("publish_app", { name: "event-signup" }).name, "发布「event-signup」");
  assert.equal(label("publish_app", { appId: "x" }).name, "发布新版本");
  assert.equal(label("preview_app", {}).name, "预览应用");
  assert.equal(label("open_app_project", {}).name, "打开应用源码");
  assert.equal(label("save_asset", { path: "/x/report.html" }).name, "保存「report.html」到资产库");
  assert.equal(label("create_skill", {}).name, "创建技能");
});

test("构建步骤名不露出技术标识（走查 8）：试算写指标标题或「试算指标」，读取集成 / 取样写集成名", () => {
  assert.equal(label("preview_metric", { metric: "cost_per_engagement" }).name, "试算指标");
  assert.equal(label("preview_metric", { metric: { name: "cpe", title: "单次互动成本" } }).name, "试算「单次互动成本」");
  assert.equal(label("get_integration", { id: "integration_ee330124cd5343159f83fd12965b6fbf" }).name, "读取系统集成");
  const withInt = createLabeler([{ id: "integration_ee330124cd5343159f83fd12965b6fbf", kind: "integration", name: "Meta 广告", data: { slug: "meta-ads", actions: [] } } as never]);
  assert.equal(withInt("get_integration", { id: "integration_ee330124cd5343159f83fd12965b6fbf" }).name, "读取「Meta 广告」");
  assert.equal(withInt("sample_source", { integration: "meta-ads", action: "get_insights" }).name, "取样「Meta 广告」");
  assert.equal(label("sample_source", { action: "get_insights" }).name, "取样与画像");
});
