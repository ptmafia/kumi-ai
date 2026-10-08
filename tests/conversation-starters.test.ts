/** 走查 K-17：会话还没有消息时，把 Agent 的开场问题显示出来（应用 / 集成构建助手都有开场问题），点了填进输入框。 */
import test from "node:test";
import assert from "node:assert/strict";
import { emptySessionStarters } from "../src/features/conversation/starters.ts";

const a = (starters: string[]) => ({ id: "x", kind: "agent", name: "x", data: { starters } }) as any;

test("emptySessionStarters：能发消息时给最多 4 条开场问题；查看者、已归档、没有开场问题时不给", () => {
  const agent = a(["接入 Google Sheets", " ", "接入 Slack", "c", "d", "e"]);
  assert.deepEqual(emptySessionStarters(agent, { canEdit: true, archived: false }), ["接入 Google Sheets", "接入 Slack", "c", "d"]);
  assert.deepEqual(emptySessionStarters(agent, { canEdit: false, archived: false }), []);
  assert.deepEqual(emptySessionStarters(agent, { canEdit: true, archived: true }), []);
  assert.deepEqual(emptySessionStarters(undefined, { canEdit: true, archived: false }), []);
});

