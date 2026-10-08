/**
 * 走查 K-17（后半）：点「用集成构建助手新建」不再先建一个空会话（侧栏会冒出空的「新会话」）；
 * 和首页一样，打开时只选中助手、把要说的话放进首页输入框，第一条消息发出时才建会话。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { assistantLanding } from "../src/features/connections/integrations/assistantEntry.ts";

test("assistantLanding：去首页并选中助手；有预填时放进首页草稿；不建会话", () => {
  assert.deepEqual(assistantLanding("w1", "agent_b"), { route: { name: "home", agentId: "agent_b" }, draft: null });
  assert.deepEqual(assistantLanding("w1", "agent_b", "给「Sheets」加一个动作"), {
    route: { name: "home", agentId: "agent_b" },
    draft: { key: "kumi-draft:w1:home", text: "给「Sheets」加一个动作" },
  });
});
