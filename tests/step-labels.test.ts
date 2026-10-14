/** K-35：步骤摘要里沙箱与应用相关的内置工具显示人话名（与 K-07 审批卡一致），不再是「工具 write、工具 publish_app」 */
import test from "node:test";
import assert from "node:assert/strict";
import { createLabeler } from "../src/features/conversation/labels.ts";

const label = createLabeler([]);

test("沙箱工具：执行命令（认得的命令写意图）、读取 / 写入 / 编辑文件（显示文件名）", () => {
  assert.deepEqual(label("bash", { command: "npm run build" }), { kind: "script", kindLabel: "执行环境", name: "构建应用" });
  assert.deepEqual(label("bash", { command: "./custom-tool --x" }), { kind: "script", kindLabel: "执行环境", name: "执行命令" });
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
  assert.equal(label("create_skill", {}).name, "新建技能");
});

test("确认卡标题按界面语言（N9a-2）：认得的工具（内置、本体、自动规则、本体动作）用界面上的步骤名，不用服务端存下的中文标签；认不出的照用服务端的", async () => {
  const { localApprovalLabel } = await import("../src/features/conversation/labels.ts");
  const o = { source: null, label: "保存本体变更" };
  assert.deepEqual(localApprovalLabel(o, "save_ontology", { changes: [{}] }, label), { source: null, label: "保存本体变更（1 条）" });
  assert.equal(localApprovalLabel({ source: null, label: "新建场景本体" }, "create_scenario", { name: "大促" }, label).label, "新建场景本体「大促」");
  assert.equal(localApprovalLabel({ source: null, label: "导入数据" }, "import_objects", {}, label).label, "导入数据");
  assert.equal(localApprovalLabel({ source: null, label: "建自动规则" }, "create_rule", { title: "ROAS 走低" }, label).label, "建自动规则「ROAS 走低」");
  // 子 Agent 转发的：来源照留，名字也换成界面语言
  assert.deepEqual(localApprovalLabel({ source: "投放助手", label: "打开本体动作" }, "enable_ontology_action", {}, label), { source: "投放助手", label: "打开本体动作" });
  // 本体动作：服务端写的是「本体动作 · 改预算」
  assert.equal(localApprovalLabel({ source: null, label: "本体动作 · 改预算" }, "onto_update_budget", { object: "x" }, label).label, "本体动作 · 改预算");
  assert.equal(localApprovalLabel({ source: null, label: "改预算" }, "onto_update_budget", {}, label).label, "改预算");
  // 认不出的（系统集成、MCP、自定义工具）：照用服务端的
  assert.deepEqual(localApprovalLabel({ source: null, label: "Ptengine · 查询" }, "int_abcdefgh12_query", {}, label), { source: null, label: "Ptengine · 查询" });
  assert.deepEqual(localApprovalLabel({ source: null, label: "x" }, undefined, {}, label), { source: null, label: "x" });
});

test("构建步骤名不露出技术标识（走查 8）：试算一律写「试算指标」，读取集成 / 取样写集成名", () => {
  assert.equal(label("preview_metric", { metric: "cost_per_engagement" }).name, "试算指标");
  assert.equal(label("preview_metric", { metric: { name: "cpe", title: "单次互动成本" } }).name, "试算指标");
  assert.equal(label("get_integration", { id: "integration_ee330124cd5343159f83fd12965b6fbf" }).name, "读取系统集成");
  const withInt = createLabeler([{ id: "integration_ee330124cd5343159f83fd12965b6fbf", kind: "integration", name: "Meta 广告", data: { slug: "meta-ads", actions: [] } } as never]);
  assert.equal(withInt("get_integration", { id: "integration_ee330124cd5343159f83fd12965b6fbf" }).name, "读取「Meta 广告」");
  assert.equal(withInt("sample_source", { integration: "meta-ads", action: "get_insights" }).name, "取样「Meta 广告」");
  assert.equal(label("sample_source", { action: "get_insights" }).name, "取样与画像");
});

test("确认卡标题的条数用确认卡清单里的条数（走查 11 G3：标题 14 条、正文 13 条——同一类型的新增与加属性合成一条、和草稿一样的去掉）", async () => {
  const { localApprovalLabel } = await import("../src/features/conversation/labels.ts");
  const o = { source: null, label: "保存本体变更" };
  const args = { changes: Array.from({ length: 14 }, () => ({})) };
  const preview = { component: "ontology_changes", data: { counts: { total: 13 } } };
  assert.equal(localApprovalLabel(o, "save_ontology", args, label, preview).label, "保存本体变更（13 条）");
  // 没有清单（预览失败）时照参数数
  assert.equal(localApprovalLabel(o, "save_ontology", args, label).label, "保存本体变更（14 条）");
});

test("读技能参考文件：写「查看「技能显示名」的参考说明」，不露技能标识和文件路径（走查 6a）", () => {
  const builtin = label("read_skill_file", { name: "ontology-builder", path: "references/definitions.md" });
  assert.deepEqual(builtin, { kind: "skill", kindLabel: "技能", name: "查看「新建本体」的参考说明" });
  const custom = createLabeler([{ id: "s1", kind: "skill", name: "landing-page-diagnosis", data: { title: "落地页诊断" } }] as any)("read_skill_file", { name: "landing-page-diagnosis", path: "references/checklist.md" });
  assert.deepEqual(custom, { kind: "skill", kindLabel: "技能", name: "查看「落地页诊断」的参考说明" });
  for (const x of [builtin, custom]) assert.doesNotMatch(x.name, /references|\.md|ontology-builder|landing-page/);
  assert.equal(label("read_skill_file", {}).name, "查看技能的参考说明");
});
