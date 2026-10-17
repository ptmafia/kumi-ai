/**
 * 走查 K-03、K-04、K-05（docs/product-review/2026-10-08-kumi-walkthrough.md）：从「加了模型」到「第一个真实回答」。
 * - 新建 Agent 默认用工作空间默认模型（没设就用第一个有密钥的模型连接，都没有才是演示）；
 * - 测试成功后「让 Agent 用它」：候选是我能编辑的 Agent，默认勾上还在用演示模型（或连接已被删）的；
 * - 「还没有接模型」提示：所有者的「添加模型连接」直接打开添加表单（NoModelBanner 链到 #/settings/models?add=1）。
 */
import test from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { pickDefaultProvider } from "../shared/default-model.ts";
import { newAgentDraft } from "../src/features/agents/model.ts";
import { applyModelCandidates } from "../src/features/settings/providers/applyModel.ts";
import { testSuccessText } from "../src/features/settings/providers/providerForm.ts";
import { noModelBanner } from "../src/features/settings/providers/copyModel.ts";
import { parseHash, toHash } from "../src/app/routes.ts";

const provider = (id: string, createdAt: number, hasSecret = true) => ({ id, kind: "provider", name: id, hasSecret, createdAt, data: { model: `${id}-model` } }) as any;
const agent = (id: string, providerId: string, permission = "manage") => ({ id, kind: "agent", name: id, permission, createdAt: 1, data: { providerId } }) as any;

test("pickDefaultProvider：设了默认就用默认；没设（或已删）用最早建的、有密钥的连接；都没有返回 null", () => {
  const list = [provider("p_new", 30), provider("p_nokey", 10, false), provider("p_old", 20)];
  assert.equal(pickDefaultProvider(list, "p_new")?.id, "p_new");
  assert.equal(pickDefaultProvider(list, "p_deleted")?.id, "p_old");
  assert.equal(pickDefaultProvider(list, null)?.id, "p_old");
  assert.equal(pickDefaultProvider([provider("p_nokey", 10, false)], null), null);
  assert.equal(pickDefaultProvider([], null), null);
});

test("newAgentDraft：有可用的模型连接时新 Agent 默认用工作空间默认模型，没有才是演示", () => {
  assert.equal(newAgentDraft().providerId, "demo");
  const resources = [provider("p1", 1), provider("p2", 2)];
  assert.equal(newAgentDraft({ resources, defaultProviderId: null }).providerId, "p1");
  assert.equal(newAgentDraft({ resources, defaultProviderId: "p2" }).providerId, "p2");
  assert.equal(newAgentDraft({ resources: [], defaultProviderId: null }).providerId, "demo");
});

test("applyModelCandidates：只列我能编辑、还没用这个连接的 Agent；默认勾上用演示模型或连接已被删的", () => {
  const resources = [
    provider("p1", 1),
    provider("p2", 2),
    agent("demo_agent", "demo"),
    agent("gone_agent", "p_deleted", "edit"),
    agent("p2_agent", "p2"),
    agent("p1_agent", "p1"),
    agent("readonly_agent", "demo", "view"),
  ];
  const list = applyModelCandidates(resources, "p1");
  assert.deepEqual(
    list.map((x) => [x.agent.id, x.checked]),
    [
      ["demo_agent", true],
      ["gone_agent", true],
      ["p2_agent", false],
    ],
  );
});

test("testSuccessText：成功提示不再是模型回复原文", () => {
  assert.equal(testSuccessText("## Summary Conversion rate dropped…"), "连接成功，模型可以正常回答");
});

test("「还没有可用的模型」提示：所有者的「接上模型」直接打开添加表单", () => {
  assert.deepEqual(noModelBanner({ demoModel: true, role: "owner" })?.actions.map((a) => a.kind), ["add"]);
  assert.equal(toHash({ name: "settings", tab: "models", add: true }), "#/settings/models?add=1");
  assert.match(readFileSync(new URL("../src/features/settings/providers/NoModelBanner.tsx", import.meta.url), "utf8"), /toHash\(\{ name: "settings", tab: "models", add: true \}\)/);
});

test("路由：Agent 编辑页带页签与聚焦、模型连接页带「打开添加表单」，来回一致", () => {
  assert.deepEqual(parseHash("#/agents/a1?tab=basic&focus=model"), { name: "agent", agentId: "a1", tab: "basic", focus: "model" });
  assert.deepEqual(parseHash("#/agents/a1?tab=advanced"), { name: "agent", agentId: "a1", tab: "advanced" });
  assert.deepEqual(parseHash("#/agents/a1?tab=bogus&focus=x"), { name: "agent", agentId: "a1" });
  assert.equal(toHash({ name: "agent", agentId: "a1", tab: "basic", focus: "model" }), "#/agents/a1?tab=basic&focus=model");
  assert.equal(toHash({ name: "agent", agentId: "new" }), "#/agents/new");
  assert.deepEqual(parseHash("#/settings/models?add=1"), { name: "settings", tab: "models", add: true });
  assert.equal(toHash({ name: "settings", tab: "models", add: true }), "#/settings/models?add=1");
  assert.equal(toHash({ name: "settings", tab: "models" }), "#/settings/models");
});
