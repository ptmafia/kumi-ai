// 「缺什么连什么」的界面一侧（计划 M2-2）：下一步 add_actions 能被认出、按钮文字、两种预填——
// 缺集成时复用 integrationPrefill（平台标识 + 数据包要的标准读动作），集成已有只缺动作时在这个集成上补（开头同「让 AI 接着完善」）。
import test from "node:test";
import assert from "node:assert/strict";
import { buildPrefill, nextLabel } from "../src/features/ontology/metricsModel.ts";
import { addActionsPrefill, integrationPrefill } from "../src/features/ontology/model.ts";
import { refinePrompt } from "../src/features/connections/integrations/model.ts";
import { isStepNext, nextsInResult, nextTrailer } from "../shared/ontology/step-next.ts";
import { applyPack } from "../server/ontology/packs/index.ts";

test("add_actions：字段齐全才认；空动作列表、没有集成 id 的不认；能经工具结果末尾的 [next] 行带给会话步骤", () => {
  const n = { kind: "add_actions", integrationId: "integration_1", integration: "meta-ads", name: "Meta", platform: "meta", actions: ["get_insights"] };
  assert.equal(isStepNext(n), true);
  assert.equal(isStepNext({ ...n, actions: [] }), false);
  assert.equal(isStepNext({ ...n, integrationId: "" }), false);
  assert.equal(isStepNext({ kind: "build_integration", integration: "shopify", actions: ["list_orders"] }), true);
  assert.equal(isStepNext({ kind: "build_integration", integration: "shopify", actions: "list_orders" }), false);
  assert.deepEqual(nextsInResult("出错了" + nextTrailer([n])), [n]);
});

test("按钮文字：缺集成「接入数据」，只缺动作「让 Kumi 补上」（批 2 S2-5：都打开 Kumi 的接入数据搭建）", () => {
  assert.equal(nextLabel({ kind: "build_integration", integration: "shopify" }), "接入数据");
  assert.equal(nextLabel({ kind: "add_actions", integrationId: "i1", integration: "meta-ads", actions: ["get_insights"] }), "让 Kumi 补上");
});

test("预填：缺集成时就是 integrationPrefill（数据包给的动作）；只缺动作时开头同「让 AI 接着完善」、写明在这个集成上补", () => {
  const miss = applyPack("shopify", null, {}).problems[0].next as { kind: "build_integration"; integration: string; actions: string[] };
  assert.equal(buildPrefill(miss, null, null), integrationPrefill([{ slug: "shopify", actions: ["count_orders", "get_product_inventory", "get_shop", "list_customers", "list_orders", "list_product_variants", "list_products"] }]));
  assert.equal(buildPrefill(miss, null, null), "接入 shopify，给本体用：按标准读动作 count_orders、get_product_inventory、get_shop、list_customers、list_orders、list_product_variants、list_products 建");
  const text = addActionsPrefill({ integrationId: "integration_9", integration: "fb-xyz", name: "我们的脸书", actions: ["get_insights", "list_campaigns"] });
  assert.ok(text.startsWith(refinePrompt({ id: "integration_9", name: "我们的脸书" })));
  assert.match(text, /get_insights、list_campaigns/);
  assert.match(text, /不另建集成/);
});
