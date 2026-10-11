// Kumi 模型（计划 B1）在模型选择框里的样子：一条连接里每个托管模型一项，右侧标档位与「一次分析约 X 积分」，
// 套餐不含的档位置灰、写升级到哪个套餐能用（「入门版可用」，B11 起按服务端给的 requires）；选中后 providerId 与 model 一起改，换到自带 Key 的连接时模型清空。
import test from "node:test";
import assert from "node:assert/strict";
import { applyModelChoice, kumiModelHint, modelChoiceValue, providerOptions } from "../src/features/agents/runtime.ts";
import type { Resource } from "../shared/types";

const kumi = {
  id: "provider_kumi",
  kind: "provider",
  name: "Kumi 模型",
  hasSecret: true,
  createdAt: 1,
  data: {
    protocol: "kumi",
    model: "deepseek-flash",
    models: [
      { id: "deepseek-flash", label: "DeepSeek Flash", tier: "economy", estimate: 6, allowed: true, images: false },
      { id: "deepseek-v4-pro", label: "DeepSeek V4 Pro", tier: "standard", estimate: 21, allowed: false, images: false, requires: "starter" },
    ],
  },
} as unknown as Resource;
const own = { id: "provider_own", kind: "provider", name: "自己的", hasSecret: true, createdAt: 2, data: { protocol: "openai", model: "gpt-x", baseUrl: "https://x" } } as unknown as Resource;
const resources = [kumi, own];

test("选项：演示模型、Kumi 模型每个模型一项（默认那一项标工作空间默认）、自带 Key 的连接", () => {
  const opts = providerOptions(resources, "provider_kumi", null, "");
  assert.deepEqual(
    opts.map((o) => o.value),
    ["demo", "provider_kumi::deepseek-flash", "provider_kumi::deepseek-v4-pro", "provider_own"],
  );
  const flash = opts[1];
  assert.match(flash.label, /Kumi 模型 · DeepSeek Flash · 工作空间默认/);
  assert.equal(flash.hint, "经济 · 一次分析约 6 积分");
  assert.equal(flash.disabled, false);
  assert.equal(opts[2].hint, "入门版可用");
  assert.equal(opts[2].disabled, true);
  assert.equal(kumiModelHint({ id: "x", label: "X", tier: "premium", estimate: 60, allowed: true, images: true }), "高级 · 一次分析约 60 积分");
  // 免费邮箱的试用：高级档要付费的专业版；服务端没给 requires 时（没有更高的公开套餐含这一档）写「当前套餐不可用」
  assert.equal(kumiModelHint({ id: "x", label: "X", tier: "premium", estimate: 60, allowed: false, images: true, requires: "pro" }), "专业版可用");
  assert.equal(kumiModelHint({ id: "x", label: "X", tier: "flagship", estimate: 110, allowed: false, images: true }), "当前套餐不可用");
});

test("当前值：Kumi 连接 + 空模型 = 连接的默认模型；选了不在列表里的模型留占位", () => {
  assert.equal(modelChoiceValue(resources, "provider_kumi", ""), "provider_kumi::deepseek-flash");
  assert.equal(modelChoiceValue(resources, "provider_kumi", "deepseek-v4-pro"), "provider_kumi::deepseek-v4-pro");
  assert.equal(modelChoiceValue(resources, "provider_own", "whatever"), "provider_own");
  const opts = providerOptions(resources, "provider_kumi", null, "gone-model");
  assert.equal(opts.at(-1)!.value, "provider_kumi::gone-model");
  assert.match(opts.at(-1)!.label, /暂时不可用/);
});

test("选中：Kumi 模型一起改 providerId 与 model；换到别的连接模型清空，同一条连接保留", () => {
  assert.deepEqual(applyModelChoice("provider_kumi::deepseek-v4-pro", { providerId: "provider_own", model: "gpt-x" }), { providerId: "provider_kumi", model: "deepseek-v4-pro" });
  assert.deepEqual(applyModelChoice("provider_own", { providerId: "provider_kumi", model: "deepseek-flash" }), { providerId: "provider_own", model: "" });
  assert.deepEqual(applyModelChoice("provider_own", { providerId: "provider_own", model: "gpt-y" }), { providerId: "provider_own", model: "gpt-y" });
  assert.deepEqual(applyModelChoice("demo", { providerId: "provider_kumi", model: "deepseek-flash" }), { providerId: "demo", model: "" });
});
