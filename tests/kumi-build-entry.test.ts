// 单一主助手批 2 S2-5：入口按钮（新建本体 / 新建场景本体 / 新建应用 / 接入数据 / 让 Kumi 完善）打开 Kumi 搭建模式。
// 回首页、输入框预填意图、记下「搭建意图」；第一条消息发出时 POST /sessions 带 build。没发消息就离开不建会话。
import test from "node:test";
import assert from "node:assert/strict";
import { BUILD_INTENT_TTL_MS, buildIntentKey, buildIntentNote, buildPrefill, kumiLanding, parseBuildIntent, sessionBuildBody } from "../src/features/home/kumiBuild.ts";

const NOW = 1_760_000_000_000;

test("kumiLanding：回首页（不点名 Agent），预填放进首页草稿；带搭建时记下意图", () => {
  const l = kumiLanding("ws_1", "  帮我新建一个本体 ", { kind: "ontology" }, NOW);
  assert.deepEqual(l.route, { name: "home" });
  assert.deepEqual(l.draft, { key: "kumi-draft:ws_1:home", text: "帮我新建一个本体" });
  assert.deepEqual(l.intent, { kind: "ontology", at: NOW, prefill: "帮我新建一个本体" });
  assert.equal(buildIntentKey("ws_1"), "kumi-build-intent:ws_1");
});

test("kumiLanding：没给预填时用这种搭建的默认预填；场景本体带 layer", () => {
  assert.equal(kumiLanding("w", "", { kind: "ontology" }, NOW).draft?.text, "帮我新建一个本体");
  const s = kumiLanding("w", "", { kind: "ontology", target: { layer: "scenario" } }, NOW);
  assert.equal(s.draft?.text, "帮我新建一个场景本体，用来分析");
  assert.deepEqual(s.intent, { kind: "ontology", target: { layer: "scenario" }, at: NOW, prefill: "帮我新建一个场景本体，用来分析" });
  assert.equal(kumiLanding("w", "", { kind: "app" }, NOW).draft?.text, "帮我新建一个应用");
  assert.equal(kumiLanding("w", "", { kind: "integration" }, NOW).draft?.text, "帮我接入数据：");
  assert.deepEqual(buildPrefill("integration"), "帮我接入数据：");
});

test("kumiLanding：只是提问（不搭建）时意图为 null（清掉旧的搭建意图）；没有文字时不写草稿", () => {
  const q = kumiLanding("w", "双 11 各渠道 ROAS", null, NOW);
  assert.equal(q.intent, null);
  assert.deepEqual(q.draft, { key: "kumi-draft:w:home", text: "双 11 各渠道 ROAS" });
  assert.equal(kumiLanding("w", "  ", null, NOW).draft, null);
});

test("target 里的空字段不带上", () => {
  const l = kumiLanding("w", "接着完善公共本体：", { kind: "ontology", target: { id: "core", name: " ", layer: "core" } }, NOW);
  assert.deepEqual(l.intent?.target, { id: "core", layer: "core" });
});

test("parseBuildIntent：认得的才用；过期（24 小时）、坏数据都当没有", () => {
  const raw = JSON.stringify({ kind: "app", at: NOW });
  assert.deepEqual(parseBuildIntent(raw, NOW + 1000), { kind: "app", at: NOW });
  assert.equal(parseBuildIntent(raw, NOW + BUILD_INTENT_TTL_MS + 1), null);
  assert.equal(parseBuildIntent(JSON.stringify({ kind: "rocket", at: NOW }), NOW), null);
  assert.equal(parseBuildIntent("{oops", NOW), null);
  assert.equal(parseBuildIntent(null, NOW), null);
  assert.deepEqual(parseBuildIntent(JSON.stringify({ kind: "ontology", target: { layer: "scenario", id: 3 }, at: NOW }), NOW), { kind: "ontology", target: { layer: "scenario" }, at: NOW });
});

test("sessionBuildBody：有意图时 POST /sessions 带 build（不带 at）；没有时什么都不带", () => {
  assert.deepEqual(sessionBuildBody({ kind: "ontology", target: { layer: "scenario" }, at: NOW }), { build: { kind: "ontology", target: { layer: "scenario" } } });
  assert.deepEqual(sessionBuildBody({ kind: "integration", at: NOW }), { build: { kind: "integration" } });
  assert.deepEqual(sessionBuildBody(null), {});
});

test("buildIntentNote：首页输入框上方那一行——动作 · 说明（按搭建类型）", () => {
  assert.equal(buildIntentNote({ kind: "ontology", at: NOW }), "新建本体 · 告诉 Kumi 你要分析什么，它会一步步问你");
  assert.equal(buildIntentNote({ kind: "ontology", target: { layer: "scenario" }, at: NOW }), "新建场景本体 · 告诉 Kumi 你要分析什么，它会一步步问你");
  assert.equal(buildIntentNote({ kind: "ontology", target: { id: "core", name: "公共本体" }, at: NOW }), "完善本体「公共本体」 · 告诉 Kumi 你要改什么，它会一步步问你");
  assert.equal(buildIntentNote({ kind: "ontology", target: { layer: "scenario", name: "达人营销" }, at: NOW }), "新建场景本体「达人营销」 · 告诉 Kumi 你要分析什么，它会一步步问你");
  assert.equal(buildIntentNote({ kind: "app", at: NOW }), "新建应用 · 告诉 Kumi 你要做什么，它会一步步问你");
  assert.equal(buildIntentNote({ kind: "integration", at: NOW }), "接入数据 · 告诉 Kumi 你要接哪个平台，它会一步步问你");
  assert.equal(buildIntentNote({ kind: "integration", target: { id: "i1", name: "Shopify" }, at: NOW }), "完善集成「Shopify」 · 告诉 Kumi 你要改什么，它会一步步问你");
});

test("接入 MCP / 创建技能：有自己的预填与说明行", () => {
  assert.equal(buildIntentNote({ kind: "mcp", at: NOW }), "接入 MCP · 告诉 Kumi 你要接哪个 MCP 服务，它会一步步问你");
  const l = kumiLanding("w", "", { kind: "skill" }, NOW);
  assert.deepEqual(l.draft, { key: "kumi-draft:w:home", text: "帮我把这套做法写成技能：" });
  assert.deepEqual(l.intent, { kind: "skill", at: NOW, prefill: "帮我把这套做法写成技能：" });
});
