// 计费 B3：积分用完时会话输入框上方的提示条（设计 3.5）——所有者有「购买积分」「升级」，其他人只写「已通知所有者」；
// 通知的三档句子见 billing-contract。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CreditsBar } from "../src/features/conversation/CreditsBar.tsx";

test("所有者：一句话 + 「购买积分」「升级」两个按钮", () => {
  const html = renderToStaticMarkup(h(CreditsBar, { owner: true }));
  assert.match(html, /data-credits-bar/);
  assert.match(html, /本周期积分已用完，Kumi 模型暂停接新问题/);
  assert.match(html, /data-credits-buy[^>]*>购买积分</);
  assert.match(html, /data-credits-upgrade[^>]*>升级</);
  assert.doesNotMatch(html, /已通知所有者/);
});

test("其他角色：一句话 +「已通知所有者」，没有按钮", () => {
  const html = renderToStaticMarkup(h(CreditsBar, { owner: false }));
  assert.match(html, /本周期积分已用完，Kumi 模型暂停接新问题/);
  assert.match(html, /已通知所有者/);
  assert.doesNotMatch(html, /<button/);
});
