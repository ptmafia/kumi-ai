/**
 * 模型连接页里「沿用来的模型」那一行（src/features/settings/providers/providerForm.ts inheritedRow；server/provider-inherit.ts）：
 * 人话说明来自哪个空间、Key 不在这里；不写服务商、协议、模型名；用不了时说清楚怎么办；只能设为默认或删除（不能编辑、测试、复制）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { inheritedRow, isInheritedResource } from "../src/features/settings/providers/providerForm.ts";
import type { Resource } from "../shared/types.ts";

const p = (available: boolean): Resource =>
  ({ id: "prv_1", workspaceId: "ws_n", kind: "provider", name: "「演示」在用的模型", data: { protocol: "inherit", model: "", inherited: { workspaceId: "ws_a", workspaceName: "演示", available } }, hasSecret: available, createdAt: 1, updatedAt: 1 }) as Resource;

test("认得出沿用来的连接", () => {
  assert.equal(isInheritedResource(p(true)), true);
  assert.equal(isInheritedResource({ ...p(true), data: { protocol: "openai", model: "x" } } as Resource), false);
});

test("可用：说明来自哪个空间、Key 留在那边；标签只有「可以用」，没有服务商 / 模型名", () => {
  const r = inheritedRow(p(true), { isDefault: true, owner: true, explicitDefault: true });
  assert.equal(r.description, "沿用「演示」在用的模型，Key 留在那边，这里只读");
  assert.deepEqual(r.pills.map((x) => x.label), ["默认模型", "可以用"]);
  assert.deepEqual(r.menu, ["delete"]);
  assert.doesNotMatch(JSON.stringify(r), /OpenAI|openrouter|deepseek|API Key 已保存/i);
});

test("用不了：说清楚原因和下一步；非所有者没有操作", () => {
  const r = inheritedRow(p(false), { isDefault: false, owner: true, explicitDefault: false });
  assert.equal(r.description, "「演示」那边已经不让这里用了（可能换了模型或你不再是那边的所有者）。删掉它，或在提示里重新沿用。");
  assert.deepEqual(r.pills.map((x) => x.label), ["用不了"]);
  assert.deepEqual(r.menu, ["default", "delete"]);
  assert.deepEqual(inheritedRow(p(true), { isDefault: false, owner: false, explicitDefault: false }).menu, []);
});
