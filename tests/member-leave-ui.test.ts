// K-26 前端：移出成员的对话框说明会话归档、不转给接收人；成功提示带上归档数。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { HandoverDetails } from "../src/features/settings/members/RemoveMemberDialog.tsx";
import { removeSuccessText } from "../src/features/settings/members/members.ts";

const handover = { assets: { page: 1 }, total: 4, personalMemories: 0, conversations: 3, transferable: 1, apiKeys: 0, running: 0 };
test("对话框：会话数单独说明——归档、不转给接收人、谁都看不到", () => {
  const html = renderToStaticMarkup(h(HandoverDetails, { load: { status: "ready", handover }, name: "田中", candidates: [], transferTo: "", onPick: () => {} }));
  assert.match(html, /对方的 3 个会话会归档，不转给接收人/);
  assert.match(html, /田中 名下有 1 个资产/);
  const one = renderToStaticMarkup(h(HandoverDetails, { load: { status: "ready", handover: { ...handover, conversations: 1 } }, name: "田中", candidates: [], transferTo: "", onPick: () => {} }));
  assert.match(one, /对方的 1 个会话会归档/);
  const none = renderToStaticMarkup(h(HandoverDetails, { load: { status: "ready", handover: { ...handover, conversations: 0 } }, name: "田中", candidates: [], transferTo: "", onPick: () => {} }));
  assert.doesNotMatch(none, /归档/);
});

test("成功提示：带上归档的会话数", () => {
  assert.equal(removeSuccessText({ transferred: 2, revokedKeys: 0, archivedConversations: 3 }, "佐藤"), "已移除成员：2 个资产已转给 佐藤，3 个会话已归档");
  assert.equal(removeSuccessText({ transferred: 0, revokedKeys: 0, archivedConversations: 1 }, ""), "已移除成员：1 个会话已归档");
  assert.equal(removeSuccessText({ transferred: 1, revokedKeys: 0 }, "佐藤"), "已移除成员：1 个资产已转给 佐藤");
});
