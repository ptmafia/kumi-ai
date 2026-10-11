// 会话消息里的站内链接（走查 8：助手给的 `#/connections/...` 是代码格式，点不了）：行内代码里的站内地址渲染成链接；
// 去集成页的链接带上 back（当前地址），集成抽屉里能「回到对话」。
import test from "node:test";
import assert from "node:assert/strict";
import { inAppCodeHref, withBack } from "../src/features/conversation/inAppLink.ts";

test("行内代码只认站内地址", () => {
  assert.equal(inAppCodeHref("#/connections/integrations?id=integration_dfb0f5"), "#/connections/integrations?id=integration_dfb0f5");
  assert.equal(inAppCodeHref("  #/ontology/core  "), "#/ontology/core");
  assert.equal(inAppCodeHref("ads_read"), null);
  assert.equal(inAppCodeHref("#/a b"), null);
  assert.equal(inAppCodeHref("https://evil.example"), null);
  assert.equal(inAppCodeHref("#/" + "x".repeat(400)), null);
});

test("去集成页的站内链接带 back；别的链接、已经带 back 的不动", () => {
  assert.equal(withBack("#/connections/integrations?id=i1", "#/c/s1"), "#/connections/integrations?id=i1&back=%23%2Fc%2Fs1");
  assert.equal(withBack("#/connections/integrations", "#/c/s1"), "#/connections/integrations?back=%23%2Fc%2Fs1");
  assert.equal(withBack("#/connections/integrations?id=i1&back=%23%2F", "#/c/s1"), "#/connections/integrations?id=i1&back=%23%2F");
  assert.equal(withBack("#/ontology/core", "#/c/s1"), "#/ontology/core");
  assert.equal(withBack("https://x.example", "#/c/s1"), "https://x.example");
  // 已经在集成页：不带
  assert.equal(withBack("#/connections/integrations?id=i1", "#/connections/integrations"), "#/connections/integrations?id=i1");
});
