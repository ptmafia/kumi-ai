// 「做个表单 / 问卷 / 落地页」按意图走 Kumi 自带模块（docs/superpowers/specs/2026-11-18-official-modules-design.md §6.1）：
//   - 模块开着：表单 / 问卷 / 调查 / 留资 / 报名表 → form；落地页 / LP / landing page → landing_page（同时像应用时以模块为准）；
//   - 模块关着：照旧（表单归应用，落地页不算明确的搭建）；
//   - 系统提示词「搭建」一节按开关换措辞，不加长（整份系统提示词 ≤ 8,100 tokens 由 tests/kumi-ontology-scope.test.ts 守着）。
import test from "node:test";
import assert from "node:assert/strict";
import { BUILD_INTENT_SECTION, buildIntentHint, buildIntentSection, explicitBuildKind, startBuildDescription } from "../server/engine/build-modes.ts";
import { estimateTokens } from "../server/ontology/summary.ts";

const ON = { form: true, landing_page: true };
const OFF = { form: false, landing_page: false };

test("表单类说法：模块开着归 form，关着归应用", () => {
  for (const s of ["做个表单收集报名", "帮我做一个产品满意度问卷", "建一份用户调查", "做个留资表", "帮我做一个活动报名表", "Create a sign-up form for the webinar", "Build a customer survey", "アンケートを作って"]) {
    assert.equal(explicitBuildKind(s, ON), "form", s);
  }
  assert.equal(explicitBuildKind("帮我做一个收集达人报价的表单", OFF), "app");
  assert.equal(explicitBuildKind("Create a form where the team can log deals", OFF), "app");
  // 不给开关 = 默认都开着
  assert.equal(explicitBuildKind("做个表单"), "form");
  // 不是表单
  assert.equal(explicitBuildKind("帮我做个用户调查分析", ON), null);
  assert.equal(explicitBuildKind("这个表单的答卷导出一下", ON), null);
});

test("落地页类说法：模块开着归 landing_page，关着不算明确的搭建", () => {
  for (const s of ["给春季套装做个落地页", "帮我做一个 LP", "Build a landing page for our spring sale", "ランディングページを作って"]) {
    assert.equal(explicitBuildKind(s, ON), "landing_page", s);
  }
  assert.equal(explicitBuildKind("给春季套装做个落地页", OFF), null);
  // 既像表单又像落地页：落地页
  assert.equal(explicitBuildKind("做个留资落地页", ON), "landing_page");
  // 看板照旧是应用
  assert.equal(explicitBuildKind("做个看板，每周看各渠道 ROAS", ON), "app");
});

test("强提示：开着时第一步 start_build 进 form；查看者不能搭", () => {
  assert.match(buildIntentHint("做个满意度问卷", { role: "editor", modules: ON })!, /kind: "form"/);
  assert.match(buildIntentHint("做个报名表单", { role: "editor", modules: { form: false } })!, /kind: "app"/);
  assert.doesNotMatch(buildIntentHint("做个落地页", { role: "viewer", modules: ON }) ?? "", /调用 start_build（kind/);
});

test("提示词「搭建」一节：开着时有 form / landing_page 一行、应用那行不再举表单的例子；关着时照旧；不加长", () => {
  const on = buildIntentSection(ON);
  assert.match(on, /- form 表单 \/ landing_page 落地页/);
  assert.doesNotMatch(on, /收集达人报价的表单/);
  const off = buildIntentSection(OFF);
  assert.doesNotMatch(off, /landing_page/);
  assert.match(off, /收集达人报价的表单/);
  assert.equal(BUILD_INTENT_SECTION, on);
  // 与加模块之前（1,645）相比最多多 30：整份系统提示词还有约 47 的余量
  for (const s of [on, off, buildIntentSection({ form: false }), buildIntentSection({ landing_page: false })]) assert.ok(estimateTokens(s) <= 1675, `「搭建」一节 ${estimateTokens(s)} tokens`);
});

test("start_build 的说明只提开着的模块；表单关着时表单照旧举在 app 里", () => {
  const on = startBuildDescription(ON);
  assert.match(on, /form \/ landing_page = Kumi 自带/);
  assert.doesNotMatch(on, /app = [^；]*表单/);
  const off = startBuildDescription(OFF);
  assert.doesNotMatch(off, /landing_page|form =/);
  assert.match(off, /app = [^；]*表单/);
  const onlyLp = startBuildDescription({ form: false });
  assert.match(onlyLp, /landing_page = Kumi 自带的落地页/);
  assert.doesNotMatch(onlyLp, /form =/);
  assert.equal(startBuildDescription(), on, "不给 = 都开着");
});
