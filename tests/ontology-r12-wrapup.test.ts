// 走查 12 建议：场景已经绑定了 Agent，构建助手收尾还提示「发布后去绑定」。收尾的话按实际绑定状态说。
import test from "node:test";
import assert from "node:assert/strict";
import { wrapUpText } from "../server/ontology/build/links.ts";

const o = { id: "ontology_x", layer: "scenario" as const };

test("还没绑定：照旧引导绑定到 Agent", () => {
  assert.match(wrapUpText(o), /绑定到 Agent/);
  assert.match(wrapUpText(o, { bound: [] }), /发布后请用户点「绑定到 Agent」/);
});

test("已经绑定：不再叫用户去绑定，写明发布后直接问那个 Agent", () => {
  const s = wrapUpText(o, { bound: ["走查 12 · 会员积分助手"] });
  assert.match(s, /已经绑定了 Agent「走查 12 · 会员积分助手」/);
  assert.match(s, /不要再叫用户去绑定/);
  assert.doesNotMatch(s, /\?open=bind/);
  assert.match(s, /\?open=publish/);
  const same = wrapUpText(o, { bound: ["A"], upToDate: true });
  assert.doesNotMatch(same, /\?open=(bind|publish)/);
  assert.match(same, /不要叫用户去发布/);
});
